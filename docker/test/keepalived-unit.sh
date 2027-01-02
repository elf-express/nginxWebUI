#!/bin/sh
# Unit tests of the keepalived launcher (docker/keepalived/nwu-keepalived.sh) inside the built image (E-956).
#   image_has_tools                   keepalived runs, and arping is the iputils one (not the busybox applet)
#   script_is_executable              /usr/local/bin/nwu-keepalived.sh is in the image and executable
#   script_unknown_subcommand_exits_2 an unknown or missing subcommand exits 2
#   run_writes_host_json              host.json lists the IPv4 addresses, without lo
#   run_rewrites_host_json            host.json is written again every 10 seconds
#   run_removes_stale_state_on_start  a restarted container drops the old state.json, temp and pid files, and active.json (even a
#                                     damaged one) when its VIP is gone or is the one keepalived starts with
#   run_starts_on_conf                keepalived starts once keepalived.conf appears, and again (not at once) after a crash; active.json
#                                     stays when it cannot be written for that start
#   run_reloads_in_place              changed content -> one HUP to the same process, not before active.json is written; same content
#                                     -> nothing; a reload is no transition, so it adds no event
#   run_stops_on_removal              keepalived.conf removed -> keepalived stopped; it can start again later. A VIP that was left for
#                                     a start is still watched when the file is removed or TERM comes right before that start
#   run_removal_waits_for_vip_release not stopped, and no start with another VIP, as long as the VIP is on an interface;
#                                     a container that was killed in between still knows about it
#   run_keeps_active_until_stopped    active.json stays until the last notify process ended, and no new start before that
#   run_reload_keeps_old_version      active.json keeps every version the running keepalived has loaded
#   run_term_stops_keepalived_first   TERM -> keepalived stopped and VIP released, then the launcher exits
#   check_fresh_running_0             heartbeat within 10 seconds and nginx running -> 0; nothing is written
#   check_stale_1                     heartbeat of 11 seconds ago, or too far in the future -> 1
#   check_nginx_false_1               nginx is not exactly true -> 1
#   check_missing_1                   no heartbeat.json, or a damaged one -> 1
#   notify_writes_state_and_event     one state.json and one event per transition; STOP and DELETED count as FAULT; an unknown
#                                     state writes nothing; a damaged state.json is no previous state; messages are in the
#                                     container log
#   notify_two_transitions_two_events "from" is the state before; the sequence goes on after a restart, and a lost or damaged
#                                     counter never overwrites an event
#   notify_same_ms_two_events         same millisecond -> separate files with increasing sequence, also with many at the same time
#   notify_after_conf_removed_has_vip the STOP that follows the removal of keepalived.conf still has the VIP and address
#   notify_after_repair_keeps_old_address a late callback of the config before a reload has the VIP and address of that config;
#                                     null once active.json is gone
#   health_ok_0                       launcher running and host.json within 30 seconds -> 0
#   health_stale_host_1               host.json too old, missing or damaged, or no launcher (a zombie is none) -> 1
#   probe_in_use_true                 somebody answers -> inUse true; at most 4 at the same time, and they do not hold up the launcher
#   probe_free_false                  nobody answers -> inUse false; unclear output -> no answer; a restart drops the unfinished one
#   probe_unsafe_input_ignored        a bad ip, interface, id or file -> no arping and no answer, the request is removed
#   release_writes_receipt_after_vip_gone release.req is answered with released.json once keepalived.conf is removed, keepalived and its
#                                     callbacks have ended and the VIP is gone; written once per request, again when it is lost, damaged
#                                     or for another request; an unusable request gets none and is logged once
#   release_held_writes_nothing       keepalived has ended: no receipt while the VIP is on an interface (left there, or there again) or ip fails
#   release_restart_still_held_no_receipt a restart with the VIP still on an interface -> no receipt, with or without active.json
#   release_restart_invalidates_old_receipt a restart removes a receipt that is already there, and the VIP is still held -> no new one
#   release_restart_released_reconfirms after a restart the request that is still there is checked and answered again
#   release_no_request_no_receipt     stopped without a request -> no receipt
# Only with NWU_REPO_CHECKS=1 (not in CI: they compare with origin/dev, which a checkout does not always have; they need git,
# docker compose and jq on the host):
#   compose_default_has_keepalived      without a profile there is the service keepalived, with the image of nginxwebui
#   compose_other_config_unchanged      without a profile, docker compose sees the same as on origin/dev apart from keepalived; with
#                                       the profiles ha and security only the "profiles" of keepalived may differ
#   compose_existing_services_untouched no line of docker-compose.yml on origin/dev was changed or removed, except profiles: ["ha"]
# The run_*, check_*, notify_*, health_*, probe_* and release_* cases each have their own container with fakes first in PATH (/fake) and
# /ha as the data directory; most are started like the compose service (tini, then "run"). They mostly wait, so they run at the
# same time, in three groups.
# Prints "ok <name>" or "FAIL <name>" (reason indented below) per case, then "passed=N failed=M"; exits 1 on any failure.
# Usage: [NWU_REPO_CHECKS=1] sh docker/test/keepalived-unit.sh <image>
set -u
export MSYS_NO_PATHCONV=1
IMAGE="${1:?usage: keepalived-unit.sh <image>}"
SCRIPT=/usr/local/bin/nwu-keepalived.sh
ROOT="$(cd "$(dirname "$0")/../.." && pwd)" || exit 1
PASS_N=0
FAIL_N=0
W="$(mktemp -d)" || exit 1
BOX_PREFIX="e956-unit-$$-"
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
# Logs start/HUP with the VIP of the loaded file, then TERM and exit, to /fake/log; its VIP is a line in /fake/vip for the fake
# ip. Like the real one it only ever removes the VIP of its own config: another address that was left there stays.
# Refuses to start when a pid file is left over, as the real one does when that pid is alive.
#   /fake/seen           what active.json held at each start and HUP
#   /fake/start-times    uptime in seconds at each start
#   /fake/stuck-vip      (switch) the VIP is not removed at exit
#   /fake/late-release   (switch) the VIP goes away 1 second after the exit
#   /fake/notify-stop    (switch) at TERM it forks the notify command of its config for STOP, which only starts 2 seconds later
cat > "$W/fake/keepalived" <<'EOF'
#!/bin/sh
conf=""
while [ $# -gt 0 ]; do [ "$1" = -f ] && conf="${2:-}"; shift; done
pidfile=/run/keepalived/keepalived.pid
ev() { echo "$*" >> /fake/log; }
load() {
  echo "$(cat /ha/active.json)" >> /fake/seen
  cp "$conf" /fake/loaded
  [ -z "$vip" ] || /fake/del-vip "$vip"
  vip="$(awk '$1 == "virtual_ipaddress" { getline; print $1; exit }' "$conf")"
  /fake/del-vip "$vip"
  echo "2: eth0    inet $vip scope global secondary eth0\       valid_lft forever preferred_lft forever" >> /fake/vip
  ev "$1 $vip"
}
stop() {
  ev TERM
  if [ -e /fake/notify-stop ]; then
    command="$(sed -n 's/^ *notify "\(.*\)"$/\1/p' /fake/loaded)"
    (sleep 2; exec $command INSTANCE VI_1 STOP 150) &
  fi
  kill "$idle"
  sleep 1
  if [ -e /fake/late-release ]; then
    sh -c 'sleep 1; /fake/del-vip "$1"; echo released >> /fake/log' sh "$vip" &
  elif [ ! -e /fake/stuck-vip ]; then
    /fake/del-vip "$vip"
  fi
  rm -f "$pidfile"
  ev exit
  exit 0
}
if [ -e "$pidfile" ]; then ev "refused: stale pid file"; exit 1; fi
mkdir -p "${pidfile%/*}"
echo $$ > "$pidfile"
idle=""
vip=""
trap 'load HUP' HUP
trap stop TERM
cut -d. -f1 /proc/uptime >> /fake/start-times
load start
while :; do sleep 1 & idle=$!; wait "$idle"; done
EOF
cat > "$W/fake/ip" <<'EOF'
#!/bin/sh
[ "$*" = "-4 -o addr" ] || { echo "fake ip: unexpected arguments: $*" >&2; exit 1; }
cat /fake/addrs /fake/vip
EOF
: > "$W/fake/vip"
cat > "$W/fake/del-vip" <<'EOF'
#!/bin/sh
grep -vF " $1 " /fake/vip > /fake/vip.new
mv -f /fake/vip.new /fake/vip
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
# date +%s%3N gives the content of /fake/now while that file exists; everything else is the real date.
cat > "$W/fake/date" <<'EOF'
#!/bin/sh
if [ "$*" = +%s%3N ] && [ -e /fake/now ]; then cat /fake/now; else exec /bin/date "$@"; fi
EOF
# Output and exit codes as seen from the real iputils arping. The arguments go to /fake/arping.log; it does not end while
# /fake/arping-hold exists. .60 answers; .61 and .62 give an exit code and an output that do not fit together.
# /fake/arping-running has a file for each one that runs, /fake/arping-peak how many these were at each start.
cat > "$W/fake/arping" <<'EOF'
#!/bin/sh
mkdir -p /fake/arping-running
: > "/fake/arping-running/$$"
trap 'rm -f "/fake/arping-running/$$"' EXIT
ls /fake/arping-running | wc -l >> /fake/arping-peak
echo "$*" >> /fake/arping.log
while [ -e /fake/arping-hold ]; do sleep 0.2; done
received() { echo "ARPING from 0.0.0.0"; echo "Sent 3 probes (3 broadcast(s))"; echo "Received $1 response(s)"; }
case "$*" in
  *' -I lo '*) echo 'Interface "lo" is not ARPable'; exit 0 ;;
  *' -I nope0 '*) echo 'arping: Device nope0 not available.' >&2; exit 2 ;;
  *' 198.18.56.60') received 1; exit 1 ;;
  *' 198.18.56.61') received 0; exit 1 ;;
  *' 198.18.56.62') received 1; exit 0 ;;
esac
received 0
EOF
# The real awk. When it has read /ha/keepalived.conf (the launcher does that right before it starts keepalived although a VIP is
# left), the commands in /fake/on-parse are run, once: the file is renamed to /fake/parsed.
cat > "$W/fake/awk" <<'EOF'
#!/bin/sh
for last in "$@"; do :; done
if [ "$last" != /ha/keepalived.conf ] || [ ! -e /fake/on-parse ]; then exec /usr/bin/awk "$@"; fi
/usr/bin/awk "$@"
code=$?
mv /fake/on-parse /fake/parsed
sh /fake/parsed >/dev/null 2>&1
exit "$code"
EOF
for f in keepalived ip del-vip nwu-keepalived.sh date arping awk; do chmod +x "$W/fake/$f"; done

# ---- run: helpers (BOX = the container of the case) ----
ACTIVE_A='"verA":{"vip":"198.18.56.100","address":"198.18.56.11"}'
ACTIVE_B='"verB":{"vip":"198.18.56.101","address":"198.18.56.11"}'
START_A='start 198.18.56.100/24;'
VALUES_A='"vip":"198.18.56.100","address":"198.18.56.11"'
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
# create_box <command...> : creates the container BOX, not started yet, with the fakes in it
create_box() {
  docker create --name "$BOX" --network none -e NWU_HA_DIR=/ha \
    -e PATH=/fake:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    --entrypoint tini "$IMAGE" -- "$@" >/dev/null || return 1
  docker cp "$(native "$W/fake")" "$BOX:/" >/dev/null 2>&1 || { echo "docker cp failed"; return 1; }
}
# idle <case> : a container without the launcher, for the subcommands that do not need it
idle() {
  BOX="$BOX_PREFIX$1"
  create_box sleep 600 && docker start "$BOX" >/dev/null && x 'mkdir /ha'
}
# up <case> : starts the launcher and waits for its first host.json
# containerd sometimes hands its own ignored SIGHUP down to a new container. A POSIX shell cannot trap a signal that was ignored
# when it started, so the fake keepalived would never see a HUP (the real one resets it): such a container is made again.
up() {
  BOX="$BOX_PREFIX$1"
  tries=0
  while :; do
    create_box "$SCRIPT" run || return 1
    docker start "$BOX" >/dev/null || return 1
    ignored="$(x 'sed -n "s/^SigIgn:[^0-9a-f]*//p" /proc/1/status' 2>/dev/null)"
    # HUP is signal 1, the lowest bit of the hexadecimal mask
    case "$ignored" in *[13579bdf]) ;; *) break ;; esac
    tries=$((tries + 1))
    [ "$tries" -le 10 ] || { echo "the container still starts with SIGHUP ignored after 10 retries (SigIgn $ignored)"; return 1; }
    docker rm -f -v "$BOX" >/dev/null || return 1
  done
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
# cp_in <text> <path> : writes a file into the container, also while it is down
cp_in() {
  printf '%s' "$1" > "$W/$BOX.in"
  docker cp "$(native "$W/$BOX.in")" "$BOX:$2" >/dev/null 2>&1 || { echo "docker cp to $2 failed"; return 1; }
}
# logged <pattern> [count] : waits up to 10 seconds until the container log has at least <count> (1) matching lines
logged() {
  left=20
  while [ "$(docker logs "$BOX" 2>&1 | grep -c "$1")" -lt "${2:-1}" ]; do
    left=$((left - 1))
    [ "$left" -gt 0 ] || { echo "not logged ${2:-1} time(s): $1"; diag; return 1; }
    sleep 0.5
  done
}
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
  # .event-seq and .lock are no temp files; .lock would come back with another mode
  x 'mkdir -p /ha/probe && cd /ha && for f in .event ..event-seq .state.json .host.json .active.json probe/.a.res; do echo x > "$f.99999"; done
    echo x > probe/.a.taken; echo 00000041 > .event-seq; chmod 600 .lock' || { echo "setup failed"; return 1; }
  # killed while it holds the VIP, same config: keepalived gets the VIP back
  x 'echo "{\"time\":1,\"state\":\"MASTER\"}" > /ha/state.json; test -e /run/keepalived/keepalived.pid && grep -q 198.18.56.100 /fake/vip' \
    || { echo "setup failed"; return 1; }
  docker kill "$BOX" >/dev/null && docker start "$BOX" >/dev/null || return 1
  wait_for 15 "keepalived started again with the same VIP" '[ "$(grep -c start /fake/log)" -ge 2 ]' || return 1
  same "events with the same VIP" "$START_A$START_A" "$(events)" || return 1
  same "active.json with the same VIP" "{$ACTIVE_A}" "$(active)" || return 1
  x 'test ! -e /ha/state.json' || { echo "state.json of the previous run is still there"; return 1; }
  same "temp files of the previous run" "" "$(x 'find /ha -name "*.99999" -o -name "*.taken" | sort' | tr '\n' ' ')" || return 1
  same "mode of .lock and content of .event-seq" "600 00000041" "$(x 'echo "$(stat -c %a /ha/.lock) $(cat /ha/.event-seq)"')" || return 1
  # killed, the VIP is gone and the config has another one
  docker kill "$BOX" >/dev/null && cp_in '' /fake/vip && cp_in "$(conf verB 198.18.56.101)" /ha/keepalived.conf || return 1
  docker start "$BOX" >/dev/null || return 1
  wait_for 15 "keepalived started with another VIP" 'grep -q "start 198.18.56.101" /fake/log' || return 1
  same "events with another VIP" "$START_A${START_A}start 198.18.56.101/24;" "$(events)" || return 1
  same "active.json with another VIP" "{$ACTIVE_B}" "$(active)" || return 1
  # a damaged active.json is reported, not executed, and does not keep keepalived from starting
  docker kill "$BOX" >/dev/null && cp_in '' /fake/vip && cp_in '{"verB":{"vip":"$(touch /fake/executed)","addr' /ha/active.json || return 1
  docker start "$BOX" >/dev/null || return 1
  wait_for 15 "keepalived started with a damaged active.json" '[ "$(grep -c "start 198.18.56.101" /fake/log)" -ge 2 ]' || return 1
  logged 'active\.json.*damaged' || return 1
  same "active.json after a damaged one" "{$ACTIVE_B}" "$(active)" || return 1
  x 'test ! -e /fake/executed' || { echo "text of active.json was executed"; return 1; }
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
  x 'grep -q 198.18.56.100 /fake/vip' || { echo "setup failed: the VIP is gone"; return 1; }
  wait_for 20 "keepalived started again after a crash" '[ "$(grep -c start /fake/log)" -ge 2 ]' || return 1
  same "events after the crash" "$START_A$START_A" "$(events)" || return 1
  gap="$(x 'cat /fake/start-times' | tr '\n' ' ' | { read -r a b; echo $((b - a)); })"
  [ "$gap" -ge 3 ] || { echo "started again $gap seconds after the first start"; return 1; }
  # a second crash, and active.json can be removed but not written: a directory is in the way of the launcher's temp file
  launcher="$(x 'pgrep -f "^/bin/sh [^ ]*nwu-keepalived.sh run"' | sort -n | head -n 1)"
  x "mkdir /ha/.active.json.$launcher && kill -9 \"\$(cat /run/keepalived/keepalived.pid)\"" || { echo "setup failed"; return 1; }
  sleep 10
  same "active.json while it cannot be written" "{$ACTIVE_A}" "$(active)" || return 1
  same "events while active.json cannot be written" "$START_A$START_A" "$(events)" || return 1
  for text in 'cannot write .*active\.json' '198\.18\.56\.100 is still' '198\.18\.56\.100 is left'; do
    # the first crash had the last two as well
    case "$text" in cannot*) times=1 ;; *) times=2 ;; esac
    same "how often '$text' was logged" "$times" "$(docker logs "$BOX" 2>&1 | grep -c "$text")" || return 1
  done
  x "rmdir /ha/.active.json.$launcher"
  wait_for 10 "keepalived started once active.json can be written" '[ "$(grep -c start /fake/log)" -ge 3 ]' || return 1
  same "active.json after that start" "{$ACTIVE_A}" "$(active)" || return 1
}

run_reloads_in_place() {
  start_a run_reloads_in_place || return 1
  exits 0 "a transition before the reload" notify verA INSTANCE VI_1 MASTER 150 || return 1
  before="$(event_files)"
  same "events before the reload" "00000001 {\"time\":T,\"from\":null,\"to\":\"MASTER\",$VALUES_A}" "$before" || return 1
  conf verA 198.18.56.100 | put_conf
  sleep 3
  same "events after writing the same content" "$START_A" "$(events)" || return 1
  # a lock that cannot be opened keeps active.json from being written: no reload until it can be
  x 'rm -f /ha/.lock && mkdir /ha/.lock' || return 1
  conf verA 198.18.56.100 140 | put_conf
  sleep 3
  same "events while active.json cannot be written" "$START_A" "$(events)" || return 1
  logged 'cannot write .*active\.json' || return 1
  x 'rmdir /ha/.lock' || return 1
  wait_for 10 "reload" 'grep -q HUP /fake/log' || return 1
  sleep 3
  same events "${START_A}HUP 198.18.56.100/24;" "$(events)" || return 1
  same "files in events/ after the reload" "$before" "$(event_files)" || return 1
  same "state.json after the reload" '{"time":T,"state":"MASTER"}' "$(state)" || return 1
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
  # killed with the VIP left, and keepalived.conf is removed right before keepalived starts: the VIP still counts
  so_far="${START_A}TERM;exit;start 198.18.56.101/24;"
  x 'echo "rm /ha/keepalived.conf" > /fake/on-parse'
  docker kill "$BOX" >/dev/null && docker start "$BOX" >/dev/null || return 1
  wait_for 15 "keepalived.conf removed right before the start" 'test -e /fake/parsed && test ! -e /ha/keepalived.conf' || return 1
  logged '198\.18\.56\.101 is still' || return 1
  conf verA 198.18.56.100 | put_conf
  sleep 3
  same "events while the VIP is left" "$so_far" "$(events)" || return 1
  same "active.json while the VIP is left" "{$ACTIVE_B}" "$(active)" || return 1
  # TERM right before the start: the launcher only ends once the VIP is gone
  x 'rm /ha/keepalived.conf; sleep 1; rm /fake/parsed; echo "kill -TERM 1; sleep 1" > /fake/on-parse'
  conf verB 198.18.56.101 | put_conf
  wait_for 10 "TERM right before the start" 'test -e /fake/parsed' || return 1
  sleep 4
  same "container is running after TERM" true "$(docker inspect -f '{{.State.Running}}' "$BOX")" || return 1
  same "events after TERM" "$so_far" "$(events)" || return 1
  same "active.json after TERM" "{$ACTIVE_B}" "$(active)" || return 1
  same "how often the VIP was reported" 1 "$(docker logs "$BOX" 2>&1 | grep -c '198\.18\.56\.101 is still')" || return 1
  x '/fake/del-vip 198.18.56.101/24'
  logged 'nwu-keepalived: stopped' || return 1
  sleep 1
  same "state of the container" "false 0" "$(docker inspect -f '{{.State.Running}} {{.State.ExitCode}}' "$BOX")" || return 1
}

run_removal_waits_for_vip_release() {
  start_a run_removal_waits_for_vip_release || return 1
  still='198\.18\.56\.100.*still'
  stopped="${START_A}TERM;exit;"
  x 'touch /fake/stuck-vip; rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  sleep 3
  same "active.json while the VIP is still there" "{$ACTIVE_A}" "$(active)" || return 1
  logged "$still" || return 1
  conf verB 198.18.56.101 | put_conf
  sleep 3
  same "events with another VIP in a new config" "$stopped" "$(events)" || return 1
  same "active.json with another VIP in a new config" "{$ACTIVE_A}" "$(active)" || return 1
  # the container is killed: first with the other VIP in keepalived.conf, then without the file
  docker kill "$BOX" >/dev/null && docker start "$BOX" >/dev/null || return 1
  logged "$still" 2 || return 1
  sleep 2
  same "events after a restart with another VIP" "$stopped" "$(events)" || return 1
  same "active.json after a restart with another VIP" "{$ACTIVE_A}" "$(active)" || return 1
  x 'rm /ha/keepalived.conf'
  docker kill "$BOX" >/dev/null && docker start "$BOX" >/dev/null || return 1
  logged "$still" 3 || return 1
  sleep 2
  same "active.json after a restart without a config" "{$ACTIVE_A}" "$(active)" || return 1
  x '/fake/del-vip 198.18.56.100/24'
  wait_for 10 "active.json removed once the VIP is gone" 'test ! -e /ha/active.json' || return 1
  same events "$stopped" "$(events)" || return 1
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
  logged 'waiting for .*callback' || return 1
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
  # its VIP still counts: not stopped as long as it is on an interface
  x 'touch /fake/stuck-vip; rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  logged '198\.18\.56\.102.*still' || return 1
  sleep 2
  same "active.json while the unrecorded VIP is still there" "{$ACTIVE_A,$ACTIVE_B}" "$(active)" || return 1
  x '/fake/del-vip 198.18.56.102/24'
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

# ---- check, notify, health, probe: helpers ----
nwu() { docker exec "$BOX" "$SCRIPT" "$@"; }
# exits <exit code> <what> <subcommand...>
exits() {
  want="$1"; what="$2"; shift 2
  said="$(nwu "$@" 2>&1)"; code=$?
  [ "$code" -eq "$want" ] || { echo "$what: '$*' exited $code, expected $want"; echo "$said"; diag; return 1; }
}
# silent <args> : "notify" as keepalived starts it, with nothing but /dev/null
silent() { docker exec "$BOX" sh -c 'exec "$0" notify "$@" < /dev/null > /dev/null 2>&1' "$SCRIPT" "$@"; }
# beat <age in seconds> <value of nginx> : heartbeat.json; a negative age is in the future
beat() { x "echo '{\"time\":'\$((\$(date +%s) - $1))'000,\"nginx\":$2}' > /ha/heartbeat.json"; }
# host_aged <seconds> : a host.json of that age
host_aged() { x "echo '{\"time\":'\$((\$(date +%s) - $1))'000,\"interfaces\":[]}' > /ha/host.json"; }
state() { x 'cat /ha/state.json' | sed 's/"time":[0-9]\{13\},/"time":T,/'; }
# event_files : every file in events/ by name, as "<sequence> <content>"; T stands for a time that is the one in the file name
event_files() {
  x 'cd /ha/events && for f in $(ls -A); do
    echo "$f" | grep -Eq "^[0-9]{13}-[0-9]{8}\.json$" || echo "unexpected name: $f"
    rest="${f#*-}"
    echo "${rest%.json} $(sed "s/\"time\":${f%%-*},/\"time\":T,/" "$f")"
  done'
}
# chained : reads event_files; the sequences are 1, 2, 3... and every "from" is the "to" before it
chained() {
  awk '
    BEGIN { last = "null"; bad = 0 }
    {
      from = to = $0
      sub(/.*"from":/, "", from); sub(/,.*/, "", from)
      sub(/.*"to":/, "", to); sub(/,.*/, "", to)
      if ($1 + 0 != NR || from != last) { print "not in line with the event before: " $0; bad = 1 }
      last = to
    }
    END { exit bad }
  '
}
# put_req <id> <text> : a probe request, through a rename as nginxWebUI does it
put_req() {
  printf '%s' "$2" | docker exec -i "$BOX" sh -c 'cat > /ha/probe/.tmp && mv -f /ha/probe/.tmp "/ha/probe/$1.req"' sh "$1"
}
req() { echo "{\"ip\":\"$1\",\"interface\":\"$2\"}"; }
res() { x "cat /ha/probe/$1.res"; }
# answered <id> : waits for the answer
answered() { wait_for 15 "answer to probe $1" "test -e /ha/probe/$1.res"; }
# only_answers <expected files> : waits until nothing but answers is left in probe/, then compares their names
only_answers() {
  wait_for 15 "requests removed" 'test -z "$(ls -A /ha/probe | grep -v "\.res$")"' || return 1
  same "files in probe/" "$1" "$(x 'ls -A /ha/probe' | tr '\n' ' ')"
}

# ---- check, notify, health, probe: cases ----
# Every case that expects a failure first shows that the same setup succeeds without the fault.
check_fresh_running_0() {
  idle check_fresh_running_0 || return 1
  beat 0 true
  before="$(x 'find /ha | sort; cat /ha/heartbeat.json')"
  exits 0 "heartbeat of now" check || return 1
  same "files after the check" "$before" "$(x 'find /ha | sort; cat /ha/heartbeat.json')" || return 1
  beat 7 true
  exits 0 "heartbeat of 7 seconds ago" check || return 1
  beat -5 true
  exits 0 "heartbeat 5 seconds ahead" check || return 1
  x 'printf "{\n  \"nginx\" : true,\n  \"time\" : %s000\n}\n" "$(date +%s)" > /ha/heartbeat.json'
  exits 0 "the same JSON, written differently" check || return 1
}

check_stale_1() {
  idle check_stale_1 || return 1
  beat 0 true
  exits 0 "heartbeat of now" check || return 1
  beat 11 true
  exits 1 "heartbeat of 11 seconds ago" check || return 1
  beat -20 true
  exits 1 "heartbeat 20 seconds ahead" check || return 1
}

check_nginx_false_1() {
  idle check_nginx_false_1 || return 1
  beat 0 true
  exits 0 "nginx is running" check || return 1
  beat 0 false
  exits 1 "nginx is not running" check || return 1
  beat 0 '"true"'
  exits 1 "nginx is a string" check || return 1
  x 'echo "{\"time\":$(date +%s)000}" > /ha/heartbeat.json'
  exits 1 "nginx is not there" check || return 1
}

check_missing_1() {
  idle check_missing_1 || return 1
  beat 0 true
  exits 0 "heartbeat is there" check || return 1
  x 'rm /ha/heartbeat.json'
  exits 1 "no heartbeat.json" check || return 1
  x ': > /ha/heartbeat.json'
  exits 1 "empty heartbeat.json" check || return 1
  x 'echo "{\"nginx\":true,\"time\":$(date +%s)" > /ha/heartbeat.json'
  exits 1 "heartbeat.json cut off" check || return 1
}

notify_writes_state_and_event() {
  idle notify_writes_state_and_event && cp_in "{$ACTIVE_A}" /ha/active.json || return 1
  # started with a strict umask: nginxWebUI in the other container still has to be able to read the files
  docker exec "$BOX" sh -c 'umask 177; exec "$0" notify verA INSTANCE VI_1 BACKUP 150' "$SCRIPT" || { echo "notify BACKUP failed"; return 1; }
  same state.json '{"time":T,"state":"BACKUP"}' "$(state)" || return 1
  first="00000001 {\"time\":T,\"from\":null,\"to\":\"BACKUP\",$VALUES_A}"
  same events "$first" "$(event_files)" || return 1
  age=$(($(x 'date +%s') - $(x 'ls /ha/events' | cut -c1-10)))
  [ "$age" -ge 0 ] && [ "$age" -le 15 ] || { echo "the event is $age seconds old"; return 1; }
  same "modes of events/, the event and state.json" "755 644 644 " "$(x 'stat -c %a /ha/events /ha/events/* /ha/state.json' | tr '\n' ' ')" || return 1
  same "visible files" "active.json events state.json " "$(x 'ls /ha' | tr '\n' ' ')" || return 1
  # not a state: nothing changes
  for arg in BOGUS master ''; do
    if silent verA INSTANCE VI_1 "$arg" 150; then echo "state '$arg' was accepted"; return 1; fi
    logged "state '$arg'" || return 1
  done
  # without root the container log cannot be opened: the message stays on stderr, without an error of its own
  said="$(docker exec -u 65534 "$BOX" "$SCRIPT" notify verA INSTANCE VI_1 BOGUS 150 2>&1)"
  same "message without root" "nwu-keepalived: notify: unknown state 'BOGUS', nothing is recorded" "$said" || return 1
  same "state.json after unknown states" '{"time":T,"state":"BACKUP"}' "$(state)" || return 1
  same "events after unknown states" "$first" "$(event_files)" || return 1
  # what keepalived sends when it stops, or when an instance is gone after a reload
  exits 0 "keepalived stops" notify verA INSTANCE VI_1 STOP 150 || return 1
  same "state.json after STOP" '{"time":T,"state":"FAULT"}' "$(state)" || return 1
  exits 0 "back to MASTER" notify verA INSTANCE VI_1 MASTER 150 || return 1
  exits 0 "the instance is gone" notify verA INSTANCE VI_1 DELETED 150 || return 1
  same "state.json after DELETED" '{"time":T,"state":"FAULT"}' "$(state)" || return 1
  x 'echo "{\"time\":1,\"state\":\"MASTER" > /ha/state.json'
  same "messages about state.json so far" 0 "$(docker logs "$BOX" 2>&1 | grep -c 'state\.json')" || return 1
  silent verA INSTANCE VI_1 BACKUP 150 || { echo "notify failed with a damaged state.json"; diag; return 1; }
  logged 'state\.json' || return 1
  same events "$first
00000002 {\"time\":T,\"from\":\"BACKUP\",\"to\":\"FAULT\",$VALUES_A}
00000003 {\"time\":T,\"from\":\"FAULT\",\"to\":\"MASTER\",$VALUES_A}
00000004 {\"time\":T,\"from\":\"MASTER\",\"to\":\"FAULT\",$VALUES_A}
00000005 {\"time\":T,\"from\":null,\"to\":\"BACKUP\",$VALUES_A}" "$(event_files)" || return 1
  same state.json '{"time":T,"state":"BACKUP"}' "$(state)" || return 1
}

notify_two_transitions_two_events() {
  idle notify_two_transitions_two_events && cp_in "{$ACTIVE_A}" /ha/active.json || return 1
  exits 0 "first transition" notify verA INSTANCE VI_1 MASTER 150 || return 1
  exits 0 "second transition" notify verA INSTANCE VI_1 BACKUP 150 || return 1
  same events "00000001 {\"time\":T,\"from\":null,\"to\":\"MASTER\",$VALUES_A}
00000002 {\"time\":T,\"from\":\"MASTER\",\"to\":\"BACKUP\",$VALUES_A}" "$(event_files)" || return 1
  # nginxWebUI has handled both, then the container restarts: the sequence goes on
  x 'rm /ha/events/*'
  docker restart -t 1 "$BOX" >/dev/null || return 1
  exits 0 "transition after a restart" notify verA INSTANCE VI_1 MASTER 150 || return 1
  third="00000003 {\"time\":T,\"from\":\"BACKUP\",\"to\":\"MASTER\",$VALUES_A}"
  same "events after a restart" "$third" "$(event_files)" || return 1
  # the counter is a hidden file: lost, then damaged, while the clock stands still
  x 'ls /ha/events | cut -c1-13 > /fake/now; find /ha -maxdepth 1 -type f -name ".*" -delete'
  exits 0 "transition without the counter" notify verA INSTANCE VI_1 BACKUP 150 || return 1
  x 'for f in $(find /ha -maxdepth 1 -type f -name ".*"); do echo "0 \$(touch /fake/executed)" > "$f"; done'
  exits 0 "transition with a damaged counter" notify verA INSTANCE VI_1 MASTER 150 || return 1
  same "events after the counter was lost and damaged" "$third
00000004 {\"time\":T,\"from\":\"MASTER\",\"to\":\"BACKUP\",$VALUES_A}
00000005 {\"time\":T,\"from\":\"BACKUP\",\"to\":\"MASTER\",$VALUES_A}" "$(event_files)" || return 1
  x 'test ! -e /fake/executed' || { echo "text of the counter was executed"; return 1; }
}

notify_same_ms_two_events() {
  idle notify_same_ms_two_events && cp_in "{$ACTIVE_A}" /ha/active.json && cp_in 1798556376123 /fake/now || return 1
  exits 0 "first transition" notify verA INSTANCE VI_1 MASTER 150 || return 1
  exits 0 "second transition" notify verA INSTANCE VI_1 BACKUP 150 || return 1
  same "files in events/" "1798556376123-00000001.json 1798556376123-00000002.json " "$(x 'ls -A /ha/events' | tr '\n' ' ')" || return 1
  same events "00000001 {\"time\":T,\"from\":null,\"to\":\"MASTER\",$VALUES_A}
00000002 {\"time\":T,\"from\":\"MASTER\",\"to\":\"BACKUP\",$VALUES_A}" "$(event_files)" || return 1
  # 24 callbacks at the same time, in any order: none is lost and each one continues from the one before
  x "for i in 1 2 3 4 5 6 7 8; do for s in MASTER BACKUP FAULT; do $SCRIPT notify verA INSTANCE VI_1 \$s 150 & done; done; wait" \
    || { echo "the callbacks failed"; return 1; }
  all="$(event_files)"
  printf '%s\n' "$all" | chained || { diag; return 1; }
  for s in MASTER:9 BACKUP:9 FAULT:8; do
    same "events to ${s%:*}" "${s#*:}" "$(printf '%s\n' "$all" | grep -c "\"to\":\"${s%:*}\",$VALUES_A}\$")" || return 1
  done
  last="$(printf '%s\n' "$all" | tail -n 1 | sed 's/.*"to":"\([A-Z]*\)".*/\1/')"
  same "state.json after the last one" "{\"time\":T,\"state\":\"$last\"}" "$(state)" || return 1
}

notify_after_conf_removed_has_vip() {
  start_a notify_after_conf_removed_has_vip || return 1
  exits 0 "keepalived gets the VIP" notify verA INSTANCE VI_1 MASTER 150 || return 1
  x 'touch /fake/notify-stop; rm /ha/keepalived.conf'
  wait_for 15 "active.json removed after the last callback" 'test ! -e /ha/active.json' || return 1
  same "keepalived events" "${START_A}TERM;exit;" "$(events)" || return 1
  same events "00000001 {\"time\":T,\"from\":null,\"to\":\"MASTER\",$VALUES_A}
00000002 {\"time\":T,\"from\":\"MASTER\",\"to\":\"FAULT\",$VALUES_A}" "$(event_files)" || return 1
  same state.json '{"time":T,"state":"FAULT"}' "$(state)" || return 1
}

notify_after_repair_keeps_old_address() {
  start_a notify_after_repair_keeps_old_address || return 1
  active_ab="{$ACTIVE_A,\"verB\":{\"vip\":\"198.18.56.101\",\"address\":\"198.18.56.21\"}}"
  conf verB 198.18.56.101 | sed 's/unicast_src_ip .*/unicast_src_ip 198.18.56.21/' | put_conf
  wait_for 10 "reload" 'grep -q HUP /fake/log' || return 1
  # the launcher has gone round a few times before the callback of the config before starts
  sleep 3
  exits 0 "late callback of A" notify verA INSTANCE VI_1 MASTER 150 || return 1
  exits 0 "callback of B" notify verB INSTANCE VI_1 BACKUP 150 || return 1
  events_ab="00000001 {\"time\":T,\"from\":null,\"to\":\"MASTER\",$VALUES_A}
00000002 {\"time\":T,\"from\":\"MASTER\",\"to\":\"BACKUP\",\"vip\":\"198.18.56.101\",\"address\":\"198.18.56.21\"}"
  same events "$events_ab" "$(event_files)" || return 1
  same "active.json after the callbacks" "$active_ab" "$(active)" || return 1
  # stopped, but a callback is still running: both versions stay, and go once it has ended
  docker exec -d "$BOX" /fake/nwu-keepalived.sh notify verA INSTANCE VI_1 STOP 150
  wait_for 5 "callback running" 'pgrep -f "/fake/nwu-keepalived.s[h] notify"' || return 1
  x 'rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  sleep 2
  same "active.json while a callback runs" "$active_ab" "$(active)" || return 1
  x 'touch /fake/notify-done'
  wait_for 10 "active.json removed" 'test ! -e /ha/active.json' || return 1
  # nothing is known about the version any more: the transition is still recorded
  same "messages about verB so far" 0 "$(docker logs "$BOX" 2>&1 | grep -c verB)" || return 1
  silent verB INSTANCE VI_1 STOP 150 || { echo "notify failed with an unknown version"; diag; return 1; }
  logged 'verB.*active\.json' || return 1
  same "events with an unknown version" "$events_ab
00000003 {\"time\":T,\"from\":\"BACKUP\",\"to\":\"FAULT\",\"vip\":null,\"address\":null}" "$(event_files)" || return 1
  same state.json '{"time":T,"state":"FAULT"}' "$(state)" || return 1
}

health_ok_0() {
  up health_ok_0 || return 1
  exits 0 "launcher running" health || return 1
  host_aged 25
  exits 0 "host.json of 25 seconds ago" health || return 1
}

health_stale_host_1() {
  up health_stale_host_1 || return 1
  exits 0 "launcher running" health || return 1
  # the fake ip fails from here on, so the launcher does not write host.json again
  x 'rm /fake/addrs'
  sleep 1
  host_aged 0
  exits 0 "fresh host.json" health || return 1
  host_aged 31
  exits 1 "host.json of 31 seconds ago" health || return 1
  x 'echo "{\"time\":" > /ha/host.json'
  exits 1 "damaged host.json" health || return 1
  x 'rm /ha/host.json'
  exits 1 "no host.json" health || return 1
  # tini has the launcher in its own command line, and nobody reaps the launcher once it is killed
  BOX="${BOX_PREFIX}health_zombie"
  create_box sh -c "$SCRIPT run & exec sleep 600" && docker start "$BOX" >/dev/null || return 1
  wait_for 15 "host.json written" 'test -s /ha/host.json' || return 1
  exits 0 "launcher running below another process" health || return 1
  x 'pkill -9 -f "^/bin/sh [^ ]*nwu-keepalived.sh run"'
  x 'grep -q "^State:[^A-Z]*Z" /proc/[0-9]*/status' || { echo "setup failed: the launcher is not a zombie"; return 1; }
  host_aged 0
  exits 1 "the launcher was killed" health || return 1
}

probe_in_use_true() {
  up probe_in_use_true && x 'mkdir -p /ha/probe' || return 1
  put_req used "$(req 198.18.56.60 eth0)"
  answered used || return 1
  same used.res '{"inUse":true}' "$(res used)" || return 1
  only_answers "used.res " || return 1
  same "arping calls" "-D -c 3 -w 4 -I eth0 198.18.56.60" "$(x 'cat /fake/arping.log')" || return 1
  # six probes that do not end: exactly 4 are started, and the launcher goes on with everything else
  x 'touch /fake/arping-hold; rm /fake/arping.log'
  for i in 1 2 3 4 5 6; do put_req "slow$i" "$(req "198.18.56.5$i" eth0)"; done
  wait_for 10 "4 slow probes started" '[ "$(ls /fake/arping-running | wc -l)" -ge 4 ]' || return 1
  t1="$(host_time)"
  conf verA 198.18.56.100 | put_conf
  wait_for 10 "keepalived started during the probes" 'grep -q start /fake/log' || return 1
  wait_for 16 "host.json written again during the probes" "! grep -q $t1 /ha/host.json" || return 1
  same "probes that are running" 4 "$(x 'ls /fake/arping-running | wc -l')" || return 1
  same "answers during the probes" "used.res " "$(x 'cd /ha/probe && ls *.res' | tr '\n' ' ')" || return 1
  x 'rm /fake/arping-hold'
  for i in 1 2 3 4 5 6; do
    answered "slow$i" || return 1
    same "slow$i.res" '{"inUse":false}' "$(res "slow$i")" || return 1
  done
  only_answers "slow1.res slow2.res slow3.res slow4.res slow5.res slow6.res used.res " || return 1
  same "most probes at the same time" 4 "$(x 'sort -n /fake/arping-peak | tail -n 1')" || return 1
  same "addresses asked for, once each" "51 52 53 54 55 56 " "$(x 'sed "s/.*\.//" /fake/arping.log | sort' | tr '\n' ' ')" || return 1
}

probe_free_false() {
  up probe_free_false && x 'mkdir -p /ha/probe' || return 1
  put_req free "$(req 198.18.56.50 eth0)"
  answered free || return 1
  same free.res '{"inUse":false}' "$(res free)" || return 1
  # exit code 0 or 1 alone says nothing
  put_req lo "$(req 198.18.56.50 lo)"
  put_req nodevice "$(req 198.18.56.50 nope0)"
  put_req code1 "$(req 198.18.56.61 eth0)"
  put_req code0 "$(req 198.18.56.62 eth0)"
  for id in lo nodevice code1 code0; do logged "probe $id:" || return 1; done
  only_answers "free.res " || return 1
  # stopped in the middle of a probe: that one is dropped, a request that was not started yet is answered
  x 'touch /fake/arping-hold'
  put_req half "$(req 198.18.56.51 eth0)"
  wait_for 10 "probe started" 'grep -q "198\.18\.56\.51" /fake/arping.log' || return 1
  docker stop "$BOX" >/dev/null || return 1
  same "exit code of the container" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$BOX")" || return 1
  cp_in "$(req 198.18.56.52 eth0)" /ha/probe/later.req && docker start "$BOX" >/dev/null && x 'rm /fake/arping-hold' || return 1
  answered later || return 1
  same later.res '{"inUse":false}' "$(res later)" || return 1
  only_answers "free.res later.res " || return 1
}

probe_unsafe_input_ignored() {
  up probe_unsafe_input_ignored && x 'mkdir -p /ha/probe' || return 1
  good="$(req 198.18.56.50 eth0)"
  n=0
  for ip in '1.2.3.4;id' '198.18. 56.50' '198.18.56.50 ' '$(touch /fake/executed)' 198.18.56.256 198.18.56 '::1' -h ''; do
    n=$((n + 1)); put_req "ip$n" "$(req "$ip" eth0)" || return 1
  done
  for interface in 'eth0;id' 'eth 0' 'eth0 ' '`touch /fake/executed`' ../eth0 abcdefghijklmnop ''; do
    n=$((n + 1)); put_req "interface$n" "$(req 198.18.56.50 "$interface")" || return 1
  done
  put_req newline '{"ip":"198.18.56.50
198.18.56.51","interface":"eth0"}' || return 1
  put_req nointerface '{"ip":"198.18.56.50"}' || return 1
  put_req notjson '198.18.56.50 eth0' || return 1
  put_req large "{\"ip\":\"198.18.56.50\",$(printf '%5000s' '')\"interface\":\"eth0\"}" || return 1
  for id in 'a b' 'a;id' 'a.b' '$(touch executed)' "$(printf '%065d' 1)"; do put_req "$id" "$good" || return 1; done
  cp_in "$good" /fake/target.json && x 'ln -s /fake/target.json /ha/probe/link.req' || return 1
  # the launcher is still well: a good request with the longest id is answered
  longest="$(printf '%064d' 1)"
  put_req "$longest" "$good" || return 1
  answered "$longest" || return 1
  only_answers "$longest.res " || return 1
  same "arping calls" "-D -c 3 -w 4 -I eth0 198.18.56.50" "$(x 'cat /fake/arping.log')" || return 1
  logged 'probe ip1:' && logged 'probe link:' || return 1
  x 'test -z "$(find / -xdev -name executed 2>/dev/null)"' || { echo "text of a request was executed"; return 1; }
  x 'test -s /fake/target.json' || { echo "the target of the symbolic link was removed"; return 1; }
}

# ---- release: helpers ----
# The clock of these cases (/fake/now) stands still on a whole second, as busybox gives it; the requests are of the same second.
CLOCK_1=1798556376000
CLOCK_2=1798556380000
REQUESTED=1798556376123
REQUESTED_LATER=1798556385123
# put_release_text : stdin -> release.req, through a rename as nginxWebUI does it
put_release_text() { docker exec -i "$BOX" sh -c 'cat > /ha/.release.tmp && mv -f /ha/.release.tmp /ha/release.req'; }
release_text() { echo "{\"id\":\"$1\",\"vip\":\"$2\",\"time\":${3:-$REQUESTED}}"; }
# put_release <id> <vip> [time]
put_release() { release_text "$@" | put_release_text; }
receipt() { echo "{\"id\":\"$1\",\"vip\":\"$2\",\"time\":$3,\"held\":false}"; }
# receipt_is <what> <id> <vip> <time> : waits until released.json is exactly that receipt
receipt_is() {
  wait_for 10 "$1" "grep -qxF '$(receipt "$2" "$3" "$4")' /ha/released.json" && return
  echo "expected $(receipt "$2" "$3" "$4")"
  echo "actual   $(x 'cat /ha/released.json' 2>&1)"
  return 1
}
# no_receipt <when> : also fails when the container is down
no_receipt() {
  x 'test ! -e /ha/released.json' && return
  echo "$1: there is a receipt, or the container is down: $(x 'cat /ha/released.json' 2>&1)"
  diag
  return 1
}
# restart : kills the container and starts it again; returns when the launcher is in its first round
restart() {
  x 'echo x > /ha/state.json; rm -f /ha/host.json' && docker kill "$BOX" >/dev/null && docker start "$BOX" >/dev/null || return 1
  wait_for 15 "first round after the restart" 'test -s /ha/host.json && test ! -e /ha/state.json'
}

# ---- release: cases ----
release_writes_receipt_after_vip_gone() {
  up release_writes_receipt_after_vip_gone && cp_in "$CLOCK_1" /fake/now || return 1
  # keepalived.conf is there but keepalived cannot start: it is stopped and the VIP of the request is nowhere, still no receipt
  x 'rm -f /ha/.lock && mkdir /ha/.lock' || return 1
  conf verA 198.18.56.100 | put_conf
  logged 'cannot write .*active\.json' && put_release rel-0 198.18.56.99 || return 1
  sleep 3
  no_receipt "keepalived.conf waits for its start" || return 1
  same "events before the start" "" "$(events)" || return 1
  x 'rmdir /ha/.lock'
  wait_for 10 "keepalived started" 'grep -q start /fake/log' || return 1
  sleep 3
  no_receipt "keepalived runs, the VIP of the request is on no interface" || return 1
  # stopping: keepalived has ended and its VIP is gone, but a callback runs until this case lets it end
  put_release rel-1 198.18.56.100 || return 1
  docker exec -d "$BOX" /fake/nwu-keepalived.sh notify verA INSTANCE VI_1 FAULT 150
  wait_for 5 "callback running" 'pgrep -f "/fake/nwu-keepalived.s[h] notify"' || return 1
  x 'touch /fake/late-release; rm /ha/keepalived.conf'
  wait_for 10 "VIP gone after keepalived ended" 'grep -q released /fake/log && ! grep -q 198.18.56.100 /fake/vip' || return 1
  logged 'waiting for .*callback' || return 1
  sleep 3
  no_receipt "a callback is still running" || return 1
  same "active.json while a callback runs" "{$ACTIVE_A}" "$(active)" || return 1
  x 'touch /fake/notify-done'
  # the receipt must not look older than the request of the same second
  receipt_is "receipt once the VIP is gone" rel-1 198.18.56.100 "$REQUESTED" || return 1
  same events "${START_A}TERM;exit;released;" "$(events)" || return 1
  same "release.req after the receipt" "$(release_text rel-1 198.18.56.100)" "$(x 'cat /ha/release.req')" || return 1
  # not written again every round: that would give it the new time
  cp_in "$CLOCK_2" /fake/now || return 1
  sleep 3
  same "receipt a few rounds later" "$(receipt rel-1 198.18.56.100 "$REQUESTED")" "$(x 'cat /ha/released.json')" || return 1
  x 'rm /ha/released.json'
  receipt_is "lost receipt written again" rel-1 198.18.56.100 "$CLOCK_2" || return 1
  # another request; an address that only begins like the VIP is not the VIP
  x 'echo "2: eth0    inet 198.18.56.100/24 scope global secondary eth0" >> /fake/vip'
  put_release rel-2 198.18.56.10
  receipt_is "receipt for another id" rel-2 198.18.56.10 "$CLOCK_2" || return 1
  put_release rel-2 198.18.56.99
  receipt_is "receipt for another VIP" rel-2 198.18.56.99 "$CLOCK_2" || return 1
  put_release rel-2 198.18.56.99 "$REQUESTED_LATER"
  receipt_is "receipt for the same id and VIP, requested later" rel-2 198.18.56.99 "$REQUESTED_LATER" || return 1
  cp_in "$(receipt rel-2 198.18.56.99 "$REQUESTED_LATER" | sed 's/false/true/')" /ha/released.json || return 1
  receipt_is "receipt with held true replaced" rel-2 198.18.56.99 "$REQUESTED_LATER" || return 1
  cp_in '{"id":"rel-2","vip":"198.18.56.99","time":' /ha/released.json || return 1
  receipt_is "damaged receipt replaced" rel-2 198.18.56.99 "$REQUESTED_LATER" || return 1
  # requests that cannot be used: the receipt stays as it is, and each of them is logged once, not every round
  n=0
  for bad in "$(release_text '' 198.18.56.98)" "$(release_text a_b 198.18.56.98)" "$(release_text "$(printf '%065d' 1)" 198.18.56.98)" \
    "$(release_text '$(touch /fake/executed)' 198.18.56.98)" "$(release_text rel-3 198.18.56.256)" "$(release_text rel-3 '198.18.56.98;id')" \
    '{"id":"rel-3","vip":"198.18.56.98"}' '{"id":"rel-3","vip":"198.18.56.98","time":1}' 'rel-3 198.18.56.98' \
    "{\"id\":\"rel-3\",$(printf '%5000s' '')\"vip\":\"198.18.56.98\",\"time\":$REQUESTED}"; do
    printf '%s\n' "$bad" | put_release_text || return 1
    n=$((n + 1))
    logged 'release\.req.*refused' "$n" || { echo "the request was: $(printf '%.200s' "$bad")"; return 1; }
  done
  sleep 3
  same "receipt after unusable requests" "$(receipt rel-2 198.18.56.99 "$REQUESTED_LATER")" "$(x 'cat /ha/released.json')" || return 1
  same "how often release.req was refused in the log" "$n" "$(docker logs "$BOX" 2>&1 | grep -c 'release\.req.*refused')" || return 1
  same "text of an unsafe id in the log" 0 "$(docker logs "$BOX" 2>&1 | grep -c 'touch')" || return 1
  x 'test ! -e /fake/executed' || { echo "text of a request was executed"; return 1; }
  # the launcher is still well: a good request with the longest id is answered
  longest="$(printf '%064d' 1)"
  put_release "$longest" 198.18.56.98
  receipt_is "receipt for the longest id" "$longest" 198.18.56.98 "$CLOCK_2" || return 1
}

release_held_writes_nothing() {
  start_a release_held_writes_nothing && put_release rel-1 198.18.56.100 || return 1
  x 'touch /fake/stuck-vip; rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  logged '198\.18\.56\.100.*still' || return 1
  sleep 3
  no_receipt "the VIP was left by keepalived" || return 1
  # everything about keepalived is over, and the VIP is on an interface again, here on a point-to-point link
  x 'rm /ha/release.req; /fake/del-vip 198.18.56.100/24'
  wait_for 10 "active.json removed once the VIP is gone" 'test ! -e /ha/active.json' || return 1
  x 'echo "4: ppp0    inet 198.18.56.100 peer 198.18.57.1/32 scope global ppp0" >> /fake/vip'
  put_release rel-2 198.18.56.100 || return 1
  sleep 4
  no_receipt "the VIP is on an interface" || return 1
  # ip fails: nothing is known about the VIP, although it is not in the output
  x 'mv /fake/addrs /fake/addrs.off; sleep 2; /fake/del-vip 198.18.56.100'
  x '! ip -4 -o addr >/dev/null 2>&1 && ! grep -q 198.18.56.100 /fake/vip' || { echo "setup failed"; return 1; }
  sleep 4
  no_receipt "ip fails" || return 1
}

release_restart_still_held_no_receipt() {
  start_a release_restart_still_held_no_receipt && put_release rel-1 198.18.56.100 || return 1
  x 'touch /fake/stuck-vip; rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  logged '198\.18\.56\.100.*still' || return 1
  restart || return 1
  sleep 3
  no_receipt "after a restart with active.json" || return 1
  same "active.json after the restart" "{$ACTIVE_A}" "$(active)" || return 1
  # without active.json only the request names the VIP
  x 'rm /ha/active.json' && restart || return 1
  sleep 3
  no_receipt "after a restart without active.json" || return 1
  x 'grep -q 198.18.56.100/24 /fake/vip && test -e /ha/release.req' || { echo "the VIP or the request is gone"; return 1; }
}

release_restart_invalidates_old_receipt() {
  up release_restart_invalidates_old_receipt || return 1
  x 'echo "2: eth0    inet 198.18.56.100/24 scope global secondary eth0" >> /fake/vip; echo x > /ha/.released.json.99999'
  cp_in "$(receipt rel-1 198.18.56.100 "$REQUESTED")" /ha/released.json && put_release rel-1 198.18.56.100 || return 1
  x 'test -s /ha/released.json' || { echo "setup failed: no old receipt"; return 1; }
  restart || return 1
  no_receipt "after the restart" || return 1
  sleep 3
  no_receipt "a few rounds after the restart" || return 1
  x 'test ! -e /ha/.released.json.99999' || { echo "the temp file of the previous run is still there"; return 1; }
  same "release.req after the restart" "$(release_text rel-1 198.18.56.100)" "$(x 'cat /ha/release.req')" || return 1
}

release_restart_released_reconfirms() {
  start_a release_restart_released_reconfirms && cp_in "$CLOCK_1" /fake/now && put_release rel-1 198.18.56.100 || return 1
  # killed while the VIP is still there; it goes away after the restart
  x 'touch /fake/stuck-vip; rm /ha/keepalived.conf'
  wait_for 10 "keepalived stopped" 'grep -q exit /fake/log' || return 1
  restart || return 1
  sleep 2
  no_receipt "the VIP is still there after the restart" || return 1
  x '/fake/del-vip 198.18.56.100/24'
  receipt_is "late receipt" rel-1 198.18.56.100 "$REQUESTED" || return 1
  # restarted with the VIP gone: the new time shows that the receipt is a new one
  cp_in "$CLOCK_2" /fake/now && restart || return 1
  receipt_is "new receipt after a restart" rel-1 198.18.56.100 "$CLOCK_2" || return 1
}

release_no_request_no_receipt() {
  start_a release_no_request_no_receipt || return 1
  x 'rm /ha/keepalived.conf'
  wait_for 10 "active.json removed" 'test ! -e /ha/active.json' || return 1
  same events "${START_A}TERM;exit;" "$(events)" || return 1
  sleep 4
  no_receipt "stopped without a request" || return 1
}

# ---- compose: helpers ----
# compose_config <output file> <docker compose arguments...> : the resolved config, for the project directory docker/.
# It does not depend on docker/.env or on a profile set in the environment. The version is not the default one, so that an image
# with a fixed tag is noticed.
compose_config() {
  to="$1"; shift
  : > "$W/empty.env"
  ( cd "$ROOT" && unset COMPOSE_PROFILES &&
    POSTGRES_PASSWORD=x NGINX_WEBUI_VERSION=0.0.0-unit \
      docker compose --env-file "$(native "$W/empty.env")" --project-directory docker "$@" ) > "$to" 2> "$to.err" ||
    { echo "docker compose $* failed:"; cat "$to.err"; return 1; }
  [ -s "$to" ] || { echo "docker compose $*: no output"; return 1; }
}
# keepalived_has <jq filter on the service> <expected JSON>
keepalived_has() {
  actual="$(jq -c ".services.keepalived | $1" "$W/default.json" 2>&1)"
  [ "$actual" = "$2" ] || { echo "keepalived, $1:"; echo "  expected $2"; echo "  actual   $actual"; return 1; }
}

compose_default_has_keepalived() {
  command -v jq >/dev/null 2>&1 || { echo "jq is needed for this case"; return 1; }
  compose_config "$W/default.json" -f docker/docker-compose.yml config --format json || return 1
  jq -e '.services.keepalived' "$W/default.json" >/dev/null || { echo "no service keepalived without a profile"; return 1; }
  image="$(jq -ce '.services.nginxwebui.image' "$W/default.json")" || { echo "nginxwebui has no image"; return 1; }
  rc=0
  keepalived_has .profiles null || rc=1
  keepalived_has .image "$image" || rc=1
  keepalived_has .network_mode '"host"' || rc=1
  keepalived_has '.cap_add // [] | sort' '["NET_ADMIN","NET_BROADCAST","NET_RAW"]' || rc=1
  keepalived_has '.volumes // [] | map([.type, .source, .target, .read_only // false])' \
    '[["volume","nginxwebui_data","/home/nginxWebUI",false]]' || rc=1
  keepalived_has .entrypoint "[\"tini\",\"--\",\"$SCRIPT\",\"run\"]" || rc=1
  keepalived_has .restart '"unless-stopped"' || rc=1
  keepalived_has .healthcheck.test "[\"CMD\",\"$SCRIPT\",\"health\"]" || rc=1
  return "$rc"
}

# same_as_dev <name> <jq filter that removes what may differ> <docker compose arguments...> : compares the resolved config with the
# one of $W/compose-dev.yml
same_as_dev() {
  name="$1"; filter="$2"; shift 2
  compose_config "$W/$name-dev.json" -f "$(native "$W/compose-dev.yml")" "$@" config --format json || return 1
  compose_config "$W/$name-now.json" -f docker/docker-compose.yml "$@" config --format json || return 1
  for side in dev now; do
    jq -S "$filter" "$W/$name-$side.json" > "$W/$name-$side.cmp" || { echo "jq failed"; return 1; }
  done
  diff "$W/$name-dev.cmp" "$W/$name-now.cmp"
}

compose_other_config_unchanged() {
  command -v jq >/dev/null 2>&1 || { echo "jq is needed for this case"; return 1; }
  git -C "$ROOT" show origin/dev:docker/docker-compose.yml > "$W/compose-dev.yml" || { echo "git show failed"; return 1; }
  rc=0
  same_as_dev default 'del(.services.keepalived)' ||
    { echo "the config without a profile differs from origin/dev in more than keepalived"; rc=1; }
  same_as_dev all 'del(.services.keepalived.profiles)' --profile ha --profile security ||
    { echo "the config with ha and security differs from origin/dev in more than the profiles of keepalived"; rc=1; }
  return "$rc"
}

# Only lines after the first "@@" are content; "--- a/..." comes before it. keepalived starts by default, so its profiles line may go.
compose_existing_services_untouched() {
  git -C "$ROOT" diff --no-color --no-ext-diff origin/dev -- docker/docker-compose.yml > "$W/compose.diff" ||
    { echo "git diff failed"; return 1; }
  removed="$(awk '/^@@/ { content = 1 } content && /^-/ && !/^- *profiles: \["ha"\]$/' "$W/compose.diff")" || { echo "awk failed"; return 1; }
  [ -z "$removed" ] || { echo "lines of origin/dev that were changed or removed:"; echo "$removed"; return 1; }
}

docker run --rm --network none --entrypoint true "$IMAGE" || { echo "cannot run image $IMAGE" >&2; exit 1; }

t image_has_tools
t script_is_executable
t script_unknown_subcommand_exits_2
t_parallel run_writes_host_json run_rewrites_host_json run_removes_stale_state_on_start run_starts_on_conf \
  run_reloads_in_place run_stops_on_removal run_removal_waits_for_vip_release run_keeps_active_until_stopped \
  run_reload_keeps_old_version run_term_stops_keepalived_first
t_parallel check_fresh_running_0 check_stale_1 check_nginx_false_1 check_missing_1 \
  notify_writes_state_and_event notify_two_transitions_two_events notify_same_ms_two_events \
  notify_after_conf_removed_has_vip notify_after_repair_keeps_old_address health_ok_0 health_stale_host_1 \
  probe_in_use_true probe_free_false probe_unsafe_input_ignored
t_parallel release_writes_receipt_after_vip_gone release_held_writes_nothing release_restart_still_held_no_receipt \
  release_restart_invalidates_old_receipt release_restart_released_reconfirms release_no_request_no_receipt
if [ "${NWU_REPO_CHECKS:-}" = 1 ]; then
  t compose_default_has_keepalived
  t compose_other_config_unchanged
  t compose_existing_services_untouched
else
  echo "skipped 3 compose_* cases (NWU_REPO_CHECKS is not 1)"
fi

echo "passed=$PASS_N failed=$FAIL_N"
[ "$FAIL_N" -eq 0 ]
