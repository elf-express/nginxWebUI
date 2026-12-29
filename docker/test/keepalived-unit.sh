#!/bin/sh
# Unit tests of the keepalived launcher (docker/keepalived/nwu-keepalived.sh) inside the built image (E-956).
#   image_has_tools                   keepalived runs, and arping is the iputils one (not the busybox applet)
#   script_is_executable              /usr/local/bin/nwu-keepalived.sh is in the image and executable
#   script_unknown_subcommand_exits_2 an unknown or missing subcommand exits 2
#   run_writes_host_json              host.json lists the IPv4 addresses, without lo
#   run_rewrites_host_json            host.json is written again every 10 seconds
#   run_removes_stale_state_on_start  a restarted container drops the old state.json, active.json and pid files
#   run_starts_on_conf                keepalived starts once keepalived.conf appears, and again (not at once) after a crash
#   run_reloads_in_place              changed content -> one HUP to the same process; same content -> nothing
#   run_stops_on_removal              keepalived.conf removed -> keepalived stopped; it can start again later
#   run_removal_waits_for_vip_release not stopped as long as the VIP is on an interface
#   run_keeps_active_until_stopped    active.json stays until the last notify process ended, and no new start before that
#   run_reload_keeps_old_version      active.json keeps every version the running keepalived has loaded
#   run_term_stops_keepalived_first   TERM -> keepalived stopped and VIP released, then the launcher exits
# The run_* cases each have their own container, started like the compose service (tini, then "run"), with a fake keepalived
# and a fake ip first in PATH (/fake) and /ha as the data directory. They mostly wait, so they run at the same time.
# Prints "ok <name>" or "FAIL <name>" (reason indented below) per case, then "passed=N failed=M"; exits 1 on any failure.
# Usage: sh docker/test/keepalived-unit.sh <image>
set -u
export MSYS_NO_PATHCONV=1
IMAGE="${1:?usage: keepalived-unit.sh <image>}"
SCRIPT=/usr/local/bin/nwu-keepalived.sh
PASS_N=0
FAIL_N=0
W="$(mktemp -d)" || exit 1
BOX_PREFIX=e956-unit-
cleanup() {
  for c in $(docker ps -aq --filter "name=$BOX_PREFIX"); do docker rm -f -v "$c" >/dev/null 2>&1; done
  rm -rf "$W"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# report <case> <exit code> <output>
report() {
  if [ "$2" -eq 0 ]; then
    PASS_N=$((PASS_N + 1)); echo "ok $1"
  else
    FAIL_N=$((FAIL_N + 1)); echo "FAIL $1"; printf '%s\n' "$3" | sed 's/^/  /'
  fi
}
# t <case function> : runs one case in a subshell; a case prints why it failed and returns non-zero ("set -e" is off)
t() { out="$("$1" 2>&1)"; report "$1" "$?" "$out"; }
# t_parallel <case function...> : runs the cases at the same time, reports them in the given order
t_parallel() {
  for c in "$@"; do ( "$c" > "$W/$c.out" 2>&1; echo "$?" > "$W/$c.rc" ) & done
  wait
  for c in "$@"; do report "$c" "$(cat "$W/$c.rc")" "$(cat "$W/$c.out")"; done
}
# img <shell code> : runs it in a throwaway container of the image
img() { docker run --rm --network none --entrypoint sh "$IMAGE" -c "$1"; }

# Alpine's busybox already ships an arping applet, so finding "arping" alone would prove nothing.
image_has_tools() {
  rc=0
  v="$(img 'keepalived --version' 2>&1)" || { echo "keepalived --version failed: $v"; rc=1; }
  v="$(img 'arping -V' 2>&1)"
  case "$v" in
    *iputils*) ;;
    *) echo "arping is not from iputils: $(echo "$v" | head -n 1)"; rc=1 ;;
  esac
  return "$rc"
}

script_is_executable() {
  img "test -f $SCRIPT && test -x $SCRIPT" || { echo "$SCRIPT is missing or not executable"; return 1; }
}

# Run by path, not with "sh $SCRIPT": busybox sh also exits 2 when the file is missing.
script_unknown_subcommand_exits_2() {
  rc=0
  for arg in bogus ''; do
    img "$SCRIPT $arg"; code=$?
    [ "$code" -eq 2 ] || { echo "argument '$arg': exit $code, expected 2"; rc=1; }
  done
  return "$rc"
}

# ---- run: fakes ----
mkdir "$W/fake"
# Logs start/HUP with the VIP of the loaded file, then TERM and exit, to /fake/log; keeps the VIP in /fake/vip for the fake ip.
# Refuses to start when a pid file is left over, as the real one does when that pid is alive.
#   /fake/seen           what active.json held at each start and HUP
#   /fake/start-times    uptime in seconds at each start
#   /fake/stuck-vip      (switch) the VIP is not removed at exit
#   /fake/late-release   (switch) the VIP goes away 1 second after the exit
cat > "$W/fake/keepalived" <<'EOF'
#!/bin/sh
conf=""
while [ $# -gt 0 ]; do [ "$1" = -f ] && conf="${2:-}"; shift; done
pidfile=/run/keepalived/keepalived.pid
ev() { echo "$*" >> /fake/log; }
load() {
  echo "$(cat /ha/active.json)" >> /fake/seen
  cp "$conf" /fake/loaded
  vip="$(awk '$1 == "virtual_ipaddress" { getline; print $1; exit }' "$conf")"
  echo "2: eth0    inet $vip scope global secondary eth0\       valid_lft forever preferred_lft forever" > /fake/vip
  ev "$1 $vip"
}
stop() {
  ev TERM
  kill "$idle"
  sleep 1
  if [ -e /fake/late-release ]; then
    sh -c 'sleep 1; rm -f /fake/vip; echo released >> /fake/log' &
  elif [ ! -e /fake/stuck-vip ]; then
    rm -f /fake/vip
  fi
  rm -f "$pidfile"
  ev exit
  exit 0
}
if [ -e "$pidfile" ]; then ev "refused: stale pid file"; exit 1; fi
mkdir -p "${pidfile%/*}"
echo $$ > "$pidfile"
idle=""
trap 'load HUP' HUP
trap stop TERM
cut -d. -f1 /proc/uptime >> /fake/start-times
load start
while :; do sleep 1 & idle=$!; wait "$idle"; done
EOF
cat > "$W/fake/ip" <<'EOF'
#!/bin/sh
[ "$*" = "-4 -o addr" ] || { echo "fake ip: unexpected arguments: $*" >&2; exit 1; }
cat /fake/addrs
[ ! -e /fake/vip ] || cat /fake/vip
EOF
# A notify callback that keeps running until /fake/notify-done exists; named like the launcher, as a real callback is.
cat > "$W/fake/nwu-keepalived.sh" <<'EOF'
#!/bin/sh
until [ -e /fake/notify-done ]; do sleep 0.2; done
EOF
cat > "$W/fake/addrs" <<'EOF'
1: lo    inet 127.0.0.1/8 scope host lo\       valid_lft forever preferred_lft forever
2: eth0    inet 198.18.56.11/24 brd 198.18.56.255 scope global eth0\       valid_lft forever preferred_lft forever
3: eth1    inet 198.18.56.201/28 brd 198.18.56.207 scope global eth1\       valid_lft forever preferred_lft forever
EOF
chmod +x "$W/fake/keepalived" "$W/fake/ip" "$W/fake/nwu-keepalived.sh"

# ---- run: helpers (BOX = the container of the case) ----
ACTIVE_A='"verA":{"vip":"198.18.56.100","address":"198.18.56.11"}'
ACTIVE_B='"verB":{"vip":"198.18.56.101","address":"198.18.56.11"}'
START_A='start 198.18.56.100/24;'
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi; }
x() { docker exec "$BOX" sh -c "$1"; }
diag() {
  echo "events: $(x 'cat /fake/log' 2>/dev/null | tr '\n' ';')"
  echo "container log:"; docker logs "$BOX" 2>&1 | tail -n 5
}
# same <what> <expected> <actual>
same() { [ "$2" = "$3" ] || { echo "$1:"; echo "  expected $2"; echo "  actual   $3"; diag; return 1; }; }
# wait_for <seconds> <what> <shell code> : until the code succeeds in the container; gives up at once when the container is down
wait_for() {
  left=$(($1 * 2))
  until x "$3" >/dev/null 2>&1; do
    left=$((left - 1))
    if [ "$left" -le 0 ] || [ "$(docker inspect -f '{{.State.Running}}' "$BOX")" != true ]; then
      echo "did not happen: $2"; diag; return 1
    fi
    sleep 0.5
  done
}
# up <case> : starts the launcher and waits for its first host.json
up() {
  BOX="$BOX_PREFIX$1"
  docker create --name "$BOX" --network none -e NWU_HA_DIR=/ha \
    -e PATH=/fake:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    --entrypoint tini "$IMAGE" -- "$SCRIPT" run >/dev/null || return 1
  docker cp "$(native "$W/fake")" "$BOX:/" >/dev/null 2>&1 || { echo "docker cp failed"; return 1; }
  docker start "$BOX" >/dev/null || return 1
  wait_for 15 "host.json written after the start" 'test -s /ha/host.json'
}
# conf <version> <vip> [priority] : a config as nginxWebUI writes it; the comment would show up as a file if it were executed
conf() {
  cat <<EOF
# \$(touch /fake/executed) \`touch /fake/executed\`
global_defs {
  router_id nwu
  script_user root
}
vrrp_script chk_nwu {
  script "/usr/local/bin/nwu-keepalived.sh check"
  interval 2
  fall 2
  rise 2
}
vrrp_instance VI_1 {
  state BACKUP
  interface eth0
  virtual_router_id 57
  priority ${3:-150}
  advert_int 1
  unicast_src_ip 198.18.56.11
  unicast_peer {
    198.18.56.12
  }
  virtual_ipaddress {
    $2/24 dev eth0
  }
  track_script {
    chk_nwu
  }
  notify "/usr/local/bin/nwu-keepalived.sh notify $1"
}
EOF
}
# put_conf : stdin -> keepalived.conf, through a rename as nginxWebUI does it
put_conf() { docker exec -i "$BOX" sh -c 'cat > /ha/.conf.tmp && mv -f /ha/.conf.tmp /ha/keepalived.conf'; }
events() { x 'cat /fake/log 2>/dev/null' | tr '\n' ';'; }
active() { x 'cat /ha/active.json 2>/dev/null'; }
host_json() { x 'cat /ha/host.json' | sed 's/"time":[0-9]\{13\},/"time":T,/'; }
host_time() { x 'cat /ha/host.json' | sed 's/.*"time":\([0-9]*\).*/\1/'; }
# start_a <case> : up, then config A and wait for its start
start_a() {
  up "$1" || return 1
  conf verA 198.18.56.100 | put_conf
  wait_for 10 "keepalived started" 'grep -q start /fake/log'
}

# ---- run: cases ----
run_writes_host_json() {
  up run_writes_host_json || return 1
  same host.json '{"time":T,"interfaces":[{"name":"eth0","address":"198.18.56.11","prefix":24},{"name":"eth1","address":"198.18.56.201","prefix":28}]}' "$(host_json)" || return 1
  age=$(($(x 'date +%s') - $(host_time) / 1000))
  [ "$age" -ge 0 ] && [ "$age" -le 15 ] || { echo "time is $age seconds old"; return 1; }
}

run_rewrites_host_json() {
  up run_rewrites_host_json || return 1
  t1="$(host_time)"
  x 'sed -i "/eth1/d" /fake/addrs'
  wait_for 16 "host.json written again" "! grep -q $t1 /ha/host.json" || return 1
  t2="$(host_time)"
  same host.json '{"time":T,"interfaces":[{"name":"eth0","address":"198.18.56.11","prefix":24}]}' "$(host_json)" || return 1
  [ $((t2 - t1)) -ge 9000 ] && [ $((t2 - t1)) -le 13000 ] || { echo "rewritten after $((t2 - t1)) ms, expected 10 seconds"; return 1; }
}

run_removes_stale_state_on_start() {
  start_a run_removes_stale_state_on_start || return 1
  x 'echo "{\"time\":1,\"state\":\"MASTER\"}" > /ha/state.json; test -e /run/keepalived/keepalived.pid' || { echo "setup failed"; return 1; }
  docker kill "$BOX" >/dev/null || return 1
  conf verB 198.18.56.101 > "$W/stale.conf"
  docker cp "$(native "$W/stale.conf")" "$BOX:/ha/keepalived.conf" >/dev/null 2>&1 || return 1
  docker start "$BOX" >/dev/null || return 1
  wait_for 15 "keepalived started after the restart" 'grep -q "start 198.18.56.101" /fake/log' || return 1
  same events "${START_A}start 198.18.56.101/24;" "$(events)" || return 1
  same active.json "{$ACTIVE_B}" "$(active)" || return 1
  x 'test ! -e /ha/state.json' || { echo "state.json of the previous run is still there"; return 1; }
}

run_starts_on_conf() {
  up run_starts_on_conf || return 1
  sleep 2
  same "events before keepalived.conf exists" "" "$(events)" || return 1
  conf verA 198.18.56.100 | put_conf
  wait_for 10 "keepalived started" 'grep -q start /fake/log' || return 1
  same events "$START_A" "$(events)" || return 1
  same "active.json at the start" "{$ACTIVE_A}" "$(x 'cat /fake/seen')" || return 1
  x 'test ! -e /fake/executed' || { echo "text of keepalived.conf was executed"; return 1; }
  x 'kill -9 "$(cat /run/keepalived/keepalived.pid)"'
  wait_for 20 "keepalived started again after a crash" '[ "$(grep -c start /fake/log)" -ge 2 ]' || return 1
  same "events after the crash" "$START_A$START_A" "$(events)" || return 1
  gap="$(x 'cat /fake/start-times' | tr '\n' ' ' | { read -r a b; echo $((b - a)); })"
  [ "$gap" -ge 3 ] || { echo "started again $gap seconds after the first start"; return 1; }
}

run_reloads_in_place() {
  start_a run_reloads_in_place || return 1
  sleep 1
  conf verA 198.18.56.100 | put_conf
  sleep 3
  same "events after writing the same content" "$START_A" "$(events)" || return 1
  before="$(x 'ls /ha/events 2>/dev/null')"
  conf verA 198.18.56.100 140 | put_conf
  wait_for 10 "reload" 'grep -q HUP /fake/log' || return 1
  sleep 3
  same events "${START_A}HUP 198.18.56.100/24;" "$(events)" || return 1
  same "files in events/" "$before" "$(x 'ls /ha/events 2>/dev/null')" || return 1
  same active.json "{$ACTIVE_A}" "$(active)" || return 1
  x 'grep -q "priority 140" /fake/loaded' || { echo "the reload did not load the new content"; return 1; }
}

run_stops_on_removal() {
  start_a run_stops_on_removal || return 1
  x 'rm /ha/keepalived.conf'
  wait_for 10 "active.json removed" 'test ! -e /ha/active.json' || return 1
  sleep 2
  same events "${START_A}TERM;exit;" "$(events)" || return 1
  conf verB 198.18.56.101 | put_conf
  wait_for 10 "started again with a new config" 'grep -q "start 198.18.56.101" /fake/log' || return 1
  same active.json "{$ACTIVE_B}" "$(active)" || return 1
}

run_removal_waits_for_vip_release() {
  start_a run_removal_waits_for_vip_release || return 1
  x 'touch /fake/stuck-vip; rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  sleep 3
  same "active.json while the VIP is still there" "{$ACTIVE_A}" "$(active)" || return 1
  docker logs "$BOX" 2>&1 | grep -q '198\.18\.56\.100.*still' || { echo "nothing logged about the VIP that is still there"; diag; return 1; }
  x 'rm /fake/vip'
  wait_for 10 "active.json removed once the VIP is gone" 'test ! -e /ha/active.json' || return 1
  same events "${START_A}TERM;exit;" "$(events)" || return 1
}

run_keeps_active_until_stopped() {
  start_a run_keeps_active_until_stopped || return 1
  docker exec -d "$BOX" /fake/nwu-keepalived.sh notify verA INSTANCE VI_1 FAULT 150
  wait_for 5 "callback running" 'pgrep -f "/fake/nwu-keepalived.s[h] notify"' || return 1
  same "active.json while running" "{$ACTIVE_A}" "$(active)" || return 1
  x 'rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  sleep 2
  same "active.json while a callback runs" "{$ACTIVE_A}" "$(active)" || return 1
  conf verB 198.18.56.101 | put_conf
  sleep 3
  same "events while a callback runs" "${START_A}TERM;exit;" "$(events)" || return 1
  same "active.json while a callback runs and a new config waits" "{$ACTIVE_A}" "$(active)" || return 1
  x 'touch /fake/notify-done'
  wait_for 10 "started with the new config" 'grep -q "start 198.18.56.101" /fake/log' || return 1
  same "active.json at each start" "{$ACTIVE_A};{$ACTIVE_B};" "$(x 'cat /fake/seen' | tr '\n' ';')" || return 1
}

run_reload_keeps_old_version() {
  start_a run_reload_keeps_old_version || return 1
  sleep 1
  conf verB 198.18.56.101 | put_conf
  wait_for 10 "reload" 'grep -q HUP /fake/log' || return 1
  sleep 2
  same "active.json after A->B" "{$ACTIVE_A,$ACTIVE_B}" "$(active)" || return 1
  # no unicast_src_ip: reloaded all the same, but nothing is recorded for it
  conf verC 198.18.56.102 | grep -v unicast_src_ip | put_conf
  wait_for 10 "second reload" 'grep -q "HUP 198.18.56.102" /fake/log' || return 1
  same events "${START_A}HUP 198.18.56.101/24;HUP 198.18.56.102/24;" "$(events)" || return 1
  same "active.json seen at the start and at each reload" "{$ACTIVE_A};{$ACTIVE_A,$ACTIVE_B};{$ACTIVE_A,$ACTIVE_B};" \
    "$(x 'cat /fake/seen' | tr '\n' ';')" || return 1
  x 'rm /ha/keepalived.conf'
  wait_for 10 "active.json removed after the stop" 'test ! -e /ha/active.json' || return 1
}

# The VIP goes away 1 second after keepalived ended: "released" is only logged when the launcher kept the container up for it.
run_term_stops_keepalived_first() {
  start_a run_term_stops_keepalived_first || return 1
  x 'touch /fake/late-release'
  docker stop "$BOX" >/dev/null || return 1
  same "exit code of the container" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$BOX")" || return 1
  mkdir "$W/term"
  docker cp "$BOX:/fake/log" "$(native "$W/term")" >/dev/null 2>&1 && docker cp "$BOX:/ha" "$(native "$W/term")" >/dev/null 2>&1 || { echo "docker cp failed"; return 1; }
  same events "${START_A}TERM;exit;released;" "$(tr '\n' ';' < "$W/term/log")" || return 1
  [ ! -e "$W/term/ha/active.json" ] || { echo "active.json is still there"; return 1; }
}

docker run --rm --network none --entrypoint true "$IMAGE" || { echo "cannot run image $IMAGE" >&2; exit 1; }

t image_has_tools
t script_is_executable
t script_unknown_subcommand_exits_2
t_parallel run_writes_host_json run_rewrites_host_json run_removes_stale_state_on_start run_starts_on_conf \
  run_reloads_in_place run_stops_on_removal run_removal_waits_for_vip_release run_keeps_active_until_stopped \
  run_reload_keeps_old_version run_term_stops_keepalived_first

echo "passed=$PASS_N failed=$FAIL_N"
[ "$FAIL_N" -eq 0 ]
