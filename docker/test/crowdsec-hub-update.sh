#!/bin/sh
# Daily CrowdSec hub update check (E-981): docker/crowdsec/nwu-hub-update.sh and the build files it reads.
# Tests are split into groups. A group owns its containers, volumes and networks and never depends on another group, so
# groups run side by side (HUT_JOBS at a time, default 2), each into its own log; the logs are printed at the end.
#   build     hub_items_list         /nwu/hub-items.txt equals the list computed from cscli
#             hub_built_at           /nwu/hub-built-at is an ISO 8601 UTC time between the hub download and now
#             crs_version_env        CRS_VERSION is in the container environment
#   schedule  slot_offset            daily = UTC 19:00 + slot minutes + jitter seconds: today's when that is still ahead and
#                                    nothing was checked since today's 19:00, else tomorrow's
#             slot_fallback          anything but an integer from 0 to 120 in a regular hub-slot file counts as 0
#             startup_catchup        a missing, unreadable or older than 24 h last check is caught up after the start
#   start     started_in_background  nwu-start.sh starts exactly one `run` process next to crowdsec
# Nothing here reaches crowdsec.net: containers have no network, or only an internal one with an offline hub sample.
# Usage: sh docker/test/crowdsec-hub-update.sh <nginxwebui-crowdsec image> [group...]
set -u
export MSYS_NO_PATHCONV=1
CS_IMAGE="${1:?usage: crowdsec-hub-update.sh <crowdsec image> [group...]}"
shift
ALL_GROUPS="build schedule start"
JOBS="${HUT_JOBS:-2}"
case "$JOBS" in ''|*[!0-9]*|0) echo "HUT_JOBS must be a positive integer" >&2; exit 2 ;; esac

# tests_of <group> : the tests a group has to report; one it does not report counts as failed
tests_of() {
  case "$1" in
    build) echo "hub_items_list hub_built_at crs_version_env" ;;
    schedule) echo "slot_offset slot_fallback startup_catchup" ;;
    start) echo "started_in_background" ;;
    *) return 1 ;;
  esac
}

[ "$#" -gt 0 ] || set -- $ALL_GROUPS
for g in "$@"; do
  tests_of "$g" >/dev/null || { echo "unknown group '$g' (groups: $ALL_GROUPS)" >&2; exit 2; }
done

LOGS="$(mktemp -d)" || exit 1
PIDS=""
stop_all() {
  for p in $PIDS; do kill "$p" 2>/dev/null; done
  wait
  rm -rf "$LOGS"
}
trap stop_all EXIT
trap 'exit 130' INT TERM

# ---- helpers for the groups (each group runs in its own subshell with C set to its container name) ----

pass() { echo "PASS [$1] $2"; }
fail() { echo "FAIL [$1] $2"; }

# A test collects its problems with bad/eq and ends with verdict.
BAD=""
bad() { BAD="${BAD:+$BAD; }$1"; }
# eq <what> <got> <want>
eq() { [ "$2" = "$3" ] || bad "$1 is '$2', expected '$3'"; }
# verdict <test> <text when passed>
verdict() {
  if [ -z "$BAD" ]; then pass "$1" "$2"; else fail "$1" "$(printf '%s' "$BAD" | tr '\n' ' ' | cut -c1-600)"; fi
  BAD=""
}

x() { docker exec "$C" /bin/bash -c "$1"; }

group_cleanup() {
  C="nwui-e981-hut-$GRP-$$"   # group midway points C at another container for a while
  docker rm -f -v "$C-peek" "$C-2" "$C-3" "$C" "$C-hub" "$C-tool" "$C-probe" >/dev/null 2>&1
  docker image rm "$C-img2" "$C-img" >/dev/null 2>&1
  docker volume rm "$C-waf" "$C-sample" >/dev/null 2>&1
  docker network rm "$C-net" >/dev/null 2>&1
}

# idle_container : $C runs only `sleep`, without crowdsec and without a network
idle_container() {
  docker run -d --name "$C" --network none --entrypoint /bin/sleep "$CS_IMAGE" 900 >/dev/null
}

# wait_lapi : waits up to 120s for LAPI in $C
wait_lapi() {
  i=0
  while [ "$i" -lt 60 ]; do
    x 'cscli lapi status' >/dev/null 2>&1 && return 0
    i=$((i + 1)); sleep 2
  done
  docker logs "$C" 2>&1 | tail -30
  return 1
}

# ---- group build ----

group_build() {
  idle_container || return 1

  # Expected list, computed another way than the build does: every installed collection except appsec-crs, then the
  # installed parsers that `cscli parsers inspect` does not place in any installed collection.
  want="$(x 'cols="$(cscli collections list -o json 2>/dev/null | yq -p=json -oy -r ".collections[].name")"
    echo "$cols" | grep -vx crowdsecurity/appsec-crs | sed "s/^/collections /"
    for p in $(cscli parsers list -o json 2>/dev/null | yq -p=json -oy -r ".parsers[].name"); do
      up="$(cscli parsers inspect "$p" -o json --no-metrics 2>/dev/null | yq -p=json -oy -r ".belongs_to_collections[]")"
      echo "$up" | grep -qxF "$cols" || echo "parsers $p"
    done' 2>/dev/null)"
  got="$(x 'cat /nwu/hub-items.txt' 2>&1)"
  eq hub-items.txt "$got" "$want"
  # the expected list itself must be a real one
  for l in "collections crowdsecurity/appsec-virtual-patching" "parsers crowdsecurity/docker-logs"; do
    echo "$want" | grep -qx "$l" || bad "expected list lacks '$l'"
  done
  if echo "$got" | grep -q 'appsec-crs'; then bad "appsec-crs is listed"; fi
  verdict hub_items_list "$(echo "$got" | grep -c '^collections ') collections, $(echo "$got" | grep -c '^parsers ') parsers"

  built="$(x 'cat /nwu/hub-built-at' 2>&1)"
  if echo "$built" | grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'; then
    x "b=\$(date -u -d '$built' +%s) && [ \"\$b\" -ge \"\$(stat -c %Y /etc/crowdsec/hub/.index.json)\" ] && [ \"\$b\" -le \"\$(date +%s)\" ]" \
      || bad "'$built' is not between the hub download and now"
  else
    bad "hub-built-at is '$built', expected YYYY-MM-DDThh:mm:ssZ"
  fi
  verdict hub_built_at "$built"

  crs="$(x 'printenv CRS_VERSION')"
  eq CRS_VERSION "$crs" 4.0.0-rc1
  verdict crs_version_env "$crs"
}

# ---- group schedule ----

NOON=1798718400   # 2026-12-31T12:00:00Z
D19=1798743600    # 2026-12-31T19:00:00Z

# sched <now> <jitter> <ready> : runs `next`, sets OUT, STARTUP and DAILY. An empty jitter leaves it to the script.
sched() {
  OUT="$(docker exec -e NWU_HUB_NOW="$1" -e NWU_HUB_JITTER="$2" "$C" /bin/bash /nwu/nwu-hub-update.sh next "$3" 2>"$LOGS/schedule.err")"
  STARTUP="$(echo "$OUT" | sed -n 's/^startup //p')"
  DAILY="$(echo "$OUT" | sed -n 's/^daily //p')"
  [ -n "$STARTUP" ] || STARTUP="missing ($(tail -n 1 "$LOGS/schedule.err"))"
  [ -n "$DAILY" ] || DAILY="missing ($(tail -n 1 "$LOGS/schedule.err"))"
}
set_slot() { x "rm -f /nwu-waf/hub-slot; printf '%s\n' '$1' > /nwu-waf/hub-slot"; }
# checked_at <epoch> : a result file whose last check was at that time
checked_at() {
  x "printf '{\"checkedAt\":\"%s\",\"result\":\"ok\",\"reason\":\"\",\"changed\":false}\n' \"\$(date -u -d @$1 +%Y-%m-%dT%H:%M:%SZ)\" > /nwu-waf/hub-update.json"
}

group_schedule() {
  idle_container && x 'mkdir -p /nwu-waf' || return 1

  # 12:00 UTC; the primary has slot 0, the backup slot 60
  set_slot 0;  sched "$NOON" 0 "$NOON";   eq "daily (slot 0, jitter 0)" "$DAILY" "$D19"
  eq "output of next" "$OUT" "startup $((NOON + 900))
daily $D19"
  set_slot 0;  sched "$NOON" 600 "$NOON"; eq "daily (slot 0, jitter 600)" "$DAILY" "$((D19 + 600))"
  set_slot 60; sched "$NOON" 0 "$NOON";   eq "daily (slot 60, jitter 0), 3000 s after slot 0 with 600" "$DAILY" "$((D19 + 600 + 3000))"
  set_slot 60; sched "$NOON" 600 "$NOON"; eq "daily (slot 60, jitter 600), 4200 s after slot 0 with 0" "$DAILY" "$((D19 + 4200))"
  # a time that is not strictly ahead is over, so an update that ends at once is not repeated
  set_slot 0;  sched "$D19" 0 "$D19";     eq "daily at 19:00:00" "$DAILY" "$((D19 + 86400))"
  # 19:30, slot 60: a restart between 19:00 and today's time keeps today's update unless it was already done
  half=$((D19 + 1800))
  set_slot 60
  sched "$half" 0 "$half"; eq "daily at 19:30, slot 60, never checked" "$DAILY" "$((D19 + 3600))"
  checked_at $((half - 23 * 3600))
  sched "$half" 0 "$half"; eq "daily at 19:30, slot 60, checked 23 h ago" "$DAILY" "$((D19 + 3600))"
  checked_at $((D19 + 600))
  sched "$half" 0 "$half"; eq "daily at 19:30, slot 60, checked at 19:10" "$DAILY" "$((D19 + 3600 + 86400))"
  x 'rm -f /nwu-waf/hub-update.json'
  set_slot 0
  # without an override the jitter is random within 0-600 s
  sched "$NOON" "" "$NOON"
  case "$DAILY" in
    *[!0-9]*) bad "daily without a jitter override is '$DAILY'" ;;
    *) { [ "$DAILY" -ge "$D19" ] && [ "$DAILY" -le "$((D19 + 600))" ]; } || bad "random jitter is $((DAILY - D19)) s" ;;
  esac
  x '/bin/bash /nwu/nwu-hub-update.sh bogus' >/dev/null 2>&1; eq "exit code of an unknown subcommand" "$?" 2
  x '/bin/bash /nwu/nwu-hub-update.sh next soon' >/dev/null 2>&1; eq "exit code of next without an epoch" "$?" 2
  verdict slot_offset "19:00 UTC + slot + jitter once a day, primary and backup 3000 to 4200 s apart"

  for s in abc 121 -1 ''; do
    set_slot "$s"; sched "$NOON" 0 "$NOON"; eq "daily with hub-slot '$s'" "$DAILY" "$D19"
  done
  x ': > /nwu-waf/hub-slot';     sched "$NOON" 0 "$NOON"; eq "daily with an empty hub-slot" "$DAILY" "$D19"
  x 'rm -f /nwu-waf/hub-slot';   sched "$NOON" 0 "$NOON"; eq "daily without hub-slot" "$DAILY" "$D19"
  x 'echo 60 > /tmp/slot60; ln -s /tmp/slot60 /nwu-waf/hub-slot'
  sched "$NOON" 0 "$NOON"; eq "daily with a symlink to 60" "$DAILY" "$D19"
  set_slot 120; sched "$NOON" 0 "$NOON"; eq "daily with slot 120" "$DAILY" "$((D19 + 7200))"
  verdict slot_fallback "invalid, missing and symlinked hub-slot count as 0, 120 adds 7200 s"

  # LAPI was ready 60 s before "now": the delay counts from there
  ready=$((NOON - 60))
  set_slot 0
  x 'rm -f /nwu-waf/hub-update.json'
  sched "$NOON" 0 "$ready"; eq "startup without a result file" "$STARTUP" "$((ready + 900))"
  set_slot 60
  sched "$NOON" 0 "$ready"; eq "startup without a result file, slot 60" "$STARTUP" "$((ready + 4500))"
  set_slot 0
  checked_at $((NOON - 25 * 3600)); sched "$NOON" 0 "$ready"; eq "startup, checked 25 h ago" "$STARTUP" "$((ready + 900))"
  checked_at $((NOON - 3600));      sched "$NOON" 0 "$ready"; eq "startup, checked 1 h ago" "$STARTUP" none
  x 'mv /nwu-waf/hub-update.json /tmp/result; ln -s /tmp/result /nwu-waf/hub-update.json'
  sched "$NOON" 0 "$ready"; eq "startup with a symlinked result file" "$STARTUP" "$((ready + 900))"
  x 'rm -f /nwu-waf/hub-update.json; echo "{broken" > /nwu-waf/hub-update.json'
  sched "$NOON" 0 "$ready"; eq "startup with a broken result file" "$STARTUP" "$((ready + 900))"
  verdict startup_catchup "ready + 900 s + slot when no check within 24 h is known, else none"
}

# ---- group start ----

group_start() {
  docker volume create "$C-waf" >/dev/null
  docker run -d --name "$C" --network none -e DISABLE_ONLINE_API=true -v "$C-waf:/nwu-waf" -v /var/lib/crowdsec/data \
    "$CS_IMAGE" >/dev/null || return 1
  wait_lapi || return 1
  # LAPI is up, so the script has left its own wait and sleeps until the first update. A subshell it forks shows the same
  # command line for a moment, hence a few tries.
  n=0
  for i in 1 2 3 4; do
    sleep 3
    n="$(docker exec "$C" pgrep -f '^/bin/bash /nwu/nwu-hub-update\.sh run$' | grep -c .)"
    [ "$n" = 1 ] && break
  done
  eq "number of 'nwu-hub-update.sh run' processes" "$n" 1
  eq "crowdsec running" "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$C")" "true 0"
  verdict started_in_background "one run process, crowdsec is up"
}

# ---- runner ----

# run_group <group> : runs in a subshell, writes $LOGS/<group>.log and, last, $LOGS/<group>.done
run_group() {
  GRP="$1"   # the EXIT trap runs after this function, where $1 is an argument of the script
  C="nwui-e981-hut-$GRP-$$"
  trap 'group_cleanup; : > "$LOGS/$GRP.done"' EXIT
  trap 'exit 143' INT TERM
  "group_$GRP" || echo "group $GRP stopped early"
}

started=0
for g in "$@"; do
  while [ $((started - $(ls "$LOGS" | grep -c '\.done$'))) -ge "$JOBS" ]; do sleep 1; done
  ( run_group "$g" ) > "$LOGS/$g.log" 2>&1 &
  PIDS="$PIDS $!"
  started=$((started + 1))
done
wait
PIDS=""

PASS_N=0
FAIL_N=0
for g in "$@"; do
  echo "-- $g"
  cat "$LOGS/$g.log"
  for t in $(tests_of "$g"); do
    if grep -q "^PASS \[$t\]" "$LOGS/$g.log"; then
      PASS_N=$((PASS_N + 1))
    else
      FAIL_N=$((FAIL_N + 1))
      grep -q "^FAIL \[$t\]" "$LOGS/$g.log" || fail "$t" "not reported, group $g stopped early"
    fi
  done
done
echo "== $PASS_N passed, $FAIL_N failed"
[ "$FAIL_N" -eq 0 ]
