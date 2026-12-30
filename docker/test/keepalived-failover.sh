#!/bin/sh
# Failover drill with the real keepalived: two containers of the built image on one docker network share a VIP (E-956).
#   step 1  the VIP is on A, which has the higher priority
#   step 2  nginx of A is reported as stopped -> the VIP is on B within 30 seconds
#   step 3  nginx of A is reported as running again -> the VIP is back on A
#   step 4  keepalived.conf is removed on both -> no VIP, no keepalived process and no active.json on either
# In every step the VIP has to be on eth0 of the expected container and nowhere on the other one, for 3 seconds in a row. The
# seconds that are printed count from the change to the start of that time.
# Both containers get a heartbeat every 2 seconds all the time; only the "nginx" value of A is switched. A heartbeat that stops
# would move the VIP as well, so each look at a container also checks it, and the drill fails when it is late.
# Prints "ok step N: ..." per step, then "passed=4 failed=0". At the first failure: "FAIL step N: ...", the addresses and the
# end of the log of both containers, and exit 1; the steps after it are not run.
# Not in CI. Needs the subnet 198.18.56.0/24 to be free.
# Usage: [NWU_CONF_DIR=<dir>] sh docker/test/keepalived-failover.sh <image>
#   NWU_CONF_DIR  use <dir>/a/keepalived.conf and <dir>/b/keepalived.conf instead of the ones written here. They have to fit
#                 this network: A 198.18.56.11 with the higher priority and without nopreempt, B 198.18.56.12,
#                 VIP 198.18.56.100, interface eth0. They have to call "check" and "notify <version>" of the launcher and to
#                 set unicast_src_ip: without version, VIP and unicast_src_ip there is no active.json, and step 1 fails.
#                 Names, version and priority numbers are free.
set -u
export MSYS_NO_PATHCONV=1
IMAGE="${1:?usage: keepalived-failover.sh <image>}"
CONF_DIR="${NWU_CONF_DIR:-}"
SCRIPT=/usr/local/bin/nwu-keepalived.sh
HA=/home/nginxWebUI/ha
SUBNET=198.18.56.0/24
IP_A=198.18.56.11
IP_B=198.18.56.12
VIP=198.18.56.100
# seconds: for a step, without a change before a step counts, and of a heartbeat until it is late ("check" allows 10)
LIMIT=30
STABLE=3
HEARTBEAT_LATE=8
PASS_N=0
STEP=0
NAME="e956-drill-$$"

cleanup() {
  # a second signal must not end this halfway
  trap '' HUP INT PIPE TERM
  docker rm -f -v "$NAME-a" "$NAME-b" >/dev/null 2>&1
  docker network rm "$NAME" >/dev/null 2>&1
}
trap cleanup EXIT
# PIPE: nobody reads the output any more (a lost SSH session, "| head"); without a trap the shell would end without cleanup
trap 'exit 130' HUP INT PIPE TERM

die() { echo "$*" >&2; exit 1; }

# box <a|b> <command...> : runs it in that container
box() { box_name="$NAME-$1"; shift; docker exec "$box_name" "$@"; }
# put <a|b> <path> : stdin -> file in that container, through a temp file in the same directory
put() { docker exec -i "$NAME-$1" sh -c 'cat > "$1.tmp" && mv -f "$1.tmp" "$1"' sh "$2"; }

fail() {
  echo "FAIL step $STEP: $*"
  for side in a b; do
    echo "---- $side: addresses"
    box "$side" ip -4 -o addr 2>&1
    echo "---- $side: container log"
    docker logs "$NAME-$side" 2>&1 | tail -n 25
  done
  echo "passed=$PASS_N failed=1"
  exit 1
}

# conf <a|b> : the config of that side
conf() {
  if [ -n "$CONF_DIR" ]; then cat "$CONF_DIR/$1/keepalived.conf"; return; fi
  case "$1" in
    a) self="$IP_A"; peer="$IP_B"; priority=150 ;;
    b) self="$IP_B"; peer="$IP_A"; priority=100 ;;
  esac
  cat <<EOF
global_defs {
  router_id drill_$1
  script_user root
  enable_script_security
}
vrrp_script chk_nwu {
  script "$SCRIPT check"
  interval 2
  fall 2
  rise 2
}
vrrp_instance VI_1 {
  state BACKUP
  interface eth0
  virtual_router_id 56
  priority $priority
  advert_int 1
  unicast_src_ip $self
  unicast_peer {
    $peer
  }
  authentication {
    auth_type PASS
    auth_pass drill056
  }
  virtual_ipaddress {
    $VIP/24 dev eth0
  }
  track_script {
    chk_nwu
  }
  notify "$SCRIPT notify drill-$1"
}
EOF
}

# start <a|b> <address> : the container like the compose service, but on the network of the drill, with its heartbeat
start() {
  docker run -d --name "$NAME-$1" --network "$NAME" --ip "$2" \
    --cap-add NET_ADMIN --cap-add NET_BROADCAST --cap-add NET_RAW \
    --entrypoint tini "$IMAGE" -- "$SCRIPT" run >/dev/null || die "cannot start container $1 from image $IMAGE"
  box "$1" mkdir -p /drill "$HA" || die "cannot prepare container $1"
  # /drill/nginx holds the "nginx" value to report
  echo true | put "$1" /drill/nginx || die "cannot prepare container $1"
  put "$1" /drill/heartbeat <<'EOF' || die "cannot prepare container $1"
while :; do
  echo "{\"time\":$(date +%s)000,\"nginx\":$(cat /drill/nginx)}" > "$1/.heartbeat.tmp" &&
    mv -f "$1/.heartbeat.tmp" "$1/heartbeat.json"
  sleep 2
done
EOF
  # Prints "<interfaces with the VIP> <nginx in the heartbeat> <its age in seconds> <keepalived runs> <active.json exists>".
  # The address is compared as a whole. Anything that cannot be read is an error, never a "no".
  put "$1" /drill/look <<'EOF' || die "cannot prepare container $1"
addrs="$(ip -4 -o addr)" || exit 1
on="$(printf '%s\n' "$addrs" | awk -v vip="$2" '
  { split($4, a, "/"); if (a[1] == vip) { sub(/@.*/, "", $2); list = list (list == "" ? "" : ",") $2 } }
  END { print (list == "" ? "none" : list) }
')" || exit 1
heartbeat="$(cat "$1/heartbeat.json")" || exit 1
time="$(echo "$heartbeat" | sed -n 's/^{"time":\([0-9]*\)000,"nginx":[a-z]*}$/\1/p')"
nginx="$(echo "$heartbeat" | sed -n 's/^{"time":[0-9]*,"nginx":\([a-z]*\)}$/\1/p')"
[ -n "$time" ] && [ -n "$nginx" ] || { echo "unusable heartbeat: $heartbeat" >&2; exit 1; }
pgrep '^keepalived' >/dev/null
case "$?" in 0) runs=yes ;; 1) runs=no ;; *) exit 1 ;; esac
if [ -e "$1/active.json" ]; then active=yes; else active=no; fi
echo "$on $nginx $(($(date +%s) - time)) $runs $active"
EOF
  docker exec -d "$NAME-$1" sh /drill/heartbeat "$HA" || die "cannot start the heartbeat of container $1"
  tries=0
  until box "$1" test -s "$HA/heartbeat.json"; do
    tries=$((tries + 1))
    [ "$tries" -lt 20 ] || die "no heartbeat in container $1"
    sleep 0.5
  done
}

# look <a|b> <VIP on: eth0|none> <nginx> <keepalived runs and active.json exists: yes|no> : 0 when it is all like that. The
# drill fails at once when the container cannot be read or its heartbeat is late, because the VIP then proves nothing.
look() {
  out="$(box "$1" sh /drill/look "$HA" "$VIP" 2>&1)" || fail "cannot look into container $1: $out"
  read -r l_on l_nginx l_age l_runs l_active <<EOF
$out
EOF
  [ "$l_age" -le "$HEARTBEAT_LATE" ] || fail "the heartbeat of $1 stopped, the last one is $l_age seconds old"
  seen="$seen; $1: VIP on $l_on, nginx $l_nginx, keepalived runs: $l_runs, active.json: $l_active"
  [ "$l_on $l_nginx $l_runs $l_active" = "$2 $3 $4 $4" ]
}

# begin <step> : the seconds of the step count from here
begin() { STEP="$1"; began="$(date +%s)"; }

# expect <what> <VIP on A> <VIP on B> <nginx of A> <keepalived runs> : waits for it, see look
expect() {
  since=""
  while :; do
    seen=""
    good=1
    look a "$2" "$4" "$5" || good=0
    look b "$3" true "$5" || good=0
    took=$(($(date +%s) - began))
    if [ "$good" -eq 0 ]; then
      since=""
      [ "$took" -lt "$LIMIT" ] || fail "$1: did not happen within ${LIMIT}s (last seen${seen#;})"
    else
      since="${since:-$took}"
      [ "$since" -le "$LIMIT" ] || fail "$1: only after ${since}s, the limit is ${LIMIT}s"
      [ $((took - since)) -lt "$STABLE" ] || break
    fi
    sleep 0.5
  done
  PASS_N=$((PASS_N + 1))
  echo "ok step $STEP: $1 in ${since}s"
}

if [ -n "$CONF_DIR" ]; then
  for side in a b; do
    [ -s "$CONF_DIR/$side/keepalived.conf" ] || die "NWU_CONF_DIR is set, but $CONF_DIR/$side/keepalived.conf is missing or empty"
  done
fi
out="$(docker network create --subnet "$SUBNET" "$NAME" 2>&1)" ||
  die "cannot create a docker network with $SUBNET, the only subnet this drill may use; is it taken by another one? docker: $out"
start a "$IP_A"
start b "$IP_B"

begin 1
for side in a b; do
  conf "$side" | put "$side" "$HA/keepalived.conf" || fail "cannot write keepalived.conf of $side"
done
expect "VIP is on A" eth0 none true yes

begin 2
echo false | put a /drill/nginx || fail "cannot switch nginx of a"
expect "VIP moved to B" none eth0 false yes

begin 3
echo true | put a /drill/nginx || fail "cannot switch nginx of a"
expect "VIP moved back to A" eth0 none true yes

begin 4
for side in a b; do
  box "$side" rm "$HA/keepalived.conf" || fail "cannot remove keepalived.conf of $side"
done
expect "VIP is on neither, keepalived stopped" none none true no

echo "passed=$PASS_N failed=0"
