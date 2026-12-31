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
#   update    update_changed_reloads a newer appsec-virtual-patching is installed with one SIGHUP and its new rule blocks
#             crs_untouched          a newer crs in the hub changes neither the CRS items nor a file below crs/
#             crs_indirect_skipped   http-cve is not upgraded once it depends on crs through appsec-crs-inband
#             update_no_change       a second update finds nothing: changed false, no SIGHUP
#   share     status_file_safe       a symlink in place of hub-update.json is replaced, not read and not followed
#             reload_lock_shared     `once` and a WAF apply both wait for /var/run/nwu-reload.lock
# Nothing here reaches crowdsec.net: containers have no network, or only an internal one with an offline hub sample.
# Usage: sh docker/test/crowdsec-hub-update.sh <nginxwebui-crowdsec image> [group...]
set -u
export MSYS_NO_PATHCONV=1
CS_IMAGE="${1:?usage: crowdsec-hub-update.sh <crowdsec image> [group...]}"
shift
ALL_GROUPS="build schedule start update share"
JOBS="${HUT_JOBS:-2}"
case "$JOBS" in ''|*[!0-9]*|0) echo "HUT_JOBS must be a positive integer" >&2; exit 2 ;; esac

# tests_of <group> : the tests a group has to report; one it does not report counts as failed
tests_of() {
  case "$1" in
    build) echo "hub_items_list hub_built_at crs_version_env" ;;
    schedule) echo "slot_offset slot_fallback startup_catchup" ;;
    start) echo "started_in_background" ;;
    update) echo "update_changed_reloads crs_untouched crs_indirect_skipped update_no_change" ;;
    share) echo "status_file_safe reload_lock_shared" ;;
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

# Offline hub sample, for the groups that run an update:
#   hub_sample            volume $C-sample with the image's own hub index as branch $HUB_BRANCH, in which every installed
#                         item is up to date (newer versions than the installed ones have no content in the image)
#   hub_publish <type> <name> <version>          stdin becomes the content of that new version (also for a new item)
#   hub_bump <type> <name> <version> [yq expr]   publishes the installed file, changed by the expression, as that version
#   hub_index <yq expression>                    edits the sample index, e.g. to add a dependency
#   hub_serve             serves the sample on the internal network $C-net as http://$C-hub/ and waits until it answers
#   hub_sent <path>       that file of the sample was requested from the server
#   hub_point <container> makes cscli in that container (attached to $C-net) use the sample
HUB_BRANCH=nwu-sample
tool() { docker exec "$C-tool" /bin/bash -c "$1"; }
hub_sample() {
  docker volume create "$C-sample" >/dev/null \
    && docker run -d --name "$C-tool" --network none -v "$C-sample:/sample" -e B="/sample/$HUB_BRANCH" \
      --entrypoint /bin/sleep "$CS_IMAGE" 900 >/dev/null \
    && tool 'set -e
      mkdir -p "$B"
      cp /etc/crowdsec/hub/.index.json "$B/.index.json"
      for t in $(yq -p=json -oy -r "keys | .[]" "$B/.index.json"); do
        export t
        cscli "$t" list -o json 2>/dev/null \
          | yq -p=json -oy -r ".[strenv(t)][] | select(.status == \"*update-available*\") | .name + \" \" + .local_version" \
          | while read -r n v; do
              n="$n" v="$v" yq -i -p=json -o=json ".[strenv(t)][strenv(n)].version = strenv(v)" "$B/.index.json"
            done
      done'
}
hub_publish() {
  docker exec -i -e t="$1" -e n="$2" -e v="$3" "$C-tool" /bin/bash -c 'set -e
    p="$(yq -p=json -oy -r ".[strenv(t)][strenv(n)].path // \"\"" "$B/.index.json")"
    [ -n "$p" ] || p="$t/$n.yaml"
    mkdir -p "$B/$(dirname "$p")"
    cat > "$B/$p"
    [ -s "$B/$p" ] || { echo "no content for $t $n" >&2; exit 1; }
    d="$(sha256sum "$B/$p" | cut -d" " -f1)"
    export p d
    yq -i -p=json -o=json ".[strenv(t)][strenv(n)].path = strenv(p) | .[strenv(t)][strenv(n)].version = strenv(v)
      | .[strenv(t)][strenv(n)].versions[strenv(v)].digest = strenv(d)" "$B/.index.json"'
}
hub_bump() {
  docker exec -e t="$1" -e n="$2" -e v="$3" -e E="${4:-}" "$C-tool" /bin/bash -c 'set -e
    f="/etc/crowdsec/hub/$(yq -p=json -oy -r ".[strenv(t)][strenv(n)].path" "$B/.index.json")"
    if [ -n "$E" ]; then yq -oy "$E" "$f"; else cat "$f"; fi
    printf "\n# sample version %s\n" "$v"' | hub_publish "$1" "$2" "$3"
}
hub_index() {
  docker exec -e E="$1" "$C-tool" /bin/bash -c 'yq -i -p=json -o=json "$E" "$B/.index.json"'
}
# The server is the busybox nc of the crowdsec image (no httpd in there, and no other image is used): it starts the script
# below once per connection, with the connection as stdin and stdout.
hub_serve() {
  docker network create --internal "$C-net" >/dev/null \
    && docker run -d --name "$C-hub" --network "$C-net" -v "$C-sample:/sample:ro" --entrypoint /bin/sleep "$CS_IMAGE" 900 >/dev/null \
    && docker exec -i "$C-hub" /bin/bash -c 'cat > /srv-http && chmod 755 /srv-http' <<'EOF' || return 1
#!/bin/bash
# answers one HTTP request with a file below /sample
head() { printf 'HTTP/1.1 %s\r\nContent-Type: application/octet-stream\r\nContent-Length: %s\r\nConnection: close\r\n\r\n' "$1" "$2"; }
read -r -t 10 method target _ || exit 0
# the whole request has to be read, closing with unread data would reset the connection
while IFS= read -r -t 10 line && [ -n "${line%$'\r'}" ]; do :; done
file="/sample${target%%\?*}"
echo "${target%%\?*}" >> /tmp/requested
case "$method" in GET|HEAD) ;; *) head "405 Method Not Allowed" 0; exit 0 ;; esac
case "$target" in *..*|*%*|[!/]*|'') head "400 Bad Request" 0; exit 0 ;; esac
[ -f "$file" ] || { head "404 Not Found" 0; exit 0; }
head "200 OK" "$(stat -c %s "$file")"
[ "$method" = HEAD ] || cat "$file"
EOF
  docker exec -d "$C-hub" nc -lk -p 80 -e /srv-http
  i=0
  while [ "$i" -lt 20 ]; do
    docker exec -e B="$HUB_BRANCH" "$C-hub" /bin/bash -c \
      'wget -q -O - "http://127.0.0.1/$B/.index.json" 2>/dev/null | cmp -s - "/sample/$B/.index.json"' && return 0
    i=$((i + 1)); sleep 0.5
  done
  echo "the hub sample server does not answer"
  return 1
}
hub_sent() { docker exec "$C-hub" grep -qxF "/$HUB_BRANCH/$1" /tmp/requested; }
hub_point() {
  docker exec -e BR="$HUB_BRANCH" -e U="http://$C-hub/%s/%s" "$1" /bin/bash -c \
    'yq -i -p=yaml -oy ".cscli.hub_branch = strenv(BR) | .cscli.__hub_url_template__ = strenv(U)" /etc/crowdsec/config.yaml.local'
}

# Helpers for the groups that run `once` in a started crowdsec:
SAMPLE_V=99.0            # version of everything the sample publishes
BUILT=2026-11-05         # hub-built-at is set to that day, so it differs from the day of the test
KEY=nwu-hut-bouncer-key
STUB=""
ONCE_OUT=""

# crowdsec_up : starts $C on $C-net with crowdsec, waits until LAPI and AppSec answer and points cscli at the sample.
# With $STUB set (stub_snapshot) that file is nwu-hub-snapshot.sh from the first start on.
crowdsec_up() {
  docker volume create "$C-waf" >/dev/null
  docker create --name "$C" --network "$C-net" -e DISABLE_ONLINE_API=true -e NWU_WAF_POLL=1 -e BOUNCER_KEY_hut="$KEY" \
    -v "$C-waf:/nwu-waf" -v /var/lib/crowdsec/data "$CS_IMAGE" >/dev/null || return 1
  [ -z "$STUB" ] || docker cp "$STUB" "$C:/nwu/nwu-hub-snapshot.sh" >/dev/null || return 1
  docker start "$C" >/dev/null || return 1
  wait_lapi || return 1
  i=0
  while [ "$(appsec /)" != 200 ]; do
    i=$((i + 1)); [ "$i" -lt 30 ] || { echo "AppSec does not answer 200: '$(appsec /)'"; return 1; }
    sleep 1
  done
  hub_point "$C" && x "echo ${BUILT}T06:07:08Z > /nwu/hub-built-at"
}
# appsec <uri> : HTTP status AppSec gives a request for that URI (200 = let through, 403 = blocked)
appsec() {
  x "exec 3<>/dev/tcp/127.0.0.1/7422 && printf 'GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nX-Crowdsec-Appsec-Ip: 192.0.2.10\r\nX-Crowdsec-Appsec-Uri: %s\r\nX-Crowdsec-Appsec-Host: example.com\r\nX-Crowdsec-Appsec-Verb: GET\r\nX-Crowdsec-Appsec-User-Agent: Mozilla/5.0\r\nX-Crowdsec-Appsec-Api-Key: $KEY\r\n\r\n' '$1' >&3 && timeout 5 head -n 1 <&3 | cut -d ' ' -f 2" 2>/dev/null
}
# hups : number of SIGHUPs crowdsec has logged since the container was created
hups() { docker logs "$C" 2>&1 | grep -c 'SIGHUP received, reloading'; }
# item <type> <name> <yq expression> : reads `cscli <type> inspect`
item() { x "cscli $1 inspect $2 -o json --no-metrics 2>/dev/null | yq -p=json -oy -r '$3'" 2>/dev/null; }
# once : runs one update; sets ONCE_RC, ONCE_OUT (stdout and stderr) and T0/T1, the container's time before and after
once() {
  T0="$(x 'date +%s')"
  ONCE_OUT="$(docker exec "$C" /usr/bin/timeout 180 /bin/bash /nwu/nwu-hub-update.sh once 2>&1)"
  ONCE_RC=$?
  T1="$(x 'date +%s')"
}
res() { x "yq -p=json -oy -r '$1' /nwu-waf/hub-update.json" 2>/dev/null; }
# once_ok : the last `once` succeeded; without that, finding something unchanged proves nothing
once_ok() {
  [ "$ONCE_RC" = 0 ] && [ "$(res .result)" = ok ] && return 0
  bad "once did not succeed (exit $ONCE_RC, result '$(res .result)' '$(res .reason)'): $(echo "$ONCE_OUT" | tail -n 2)"
  return 1
}
# check_once <true|false> <YYYY-MM-DD|today> : the last `once` succeeded, its result file has exactly the six keys of the
# Spec with that `changed` and `rulesChangedAt`, and neither the marker nor the backup is left
check_once() {
  once_ok || return 1
  check_result "" "$1" checkedAt "$2"
  eq "left of the update" "$(left)" ""
}
# check_failed <reason> <lastSuccessAt|null> <rulesChangedAt> : the result file says failed for that reason, and neither the
# marker nor the backup is left
check_failed() {
  if [ "$(res .result) $(res .reason)" != "failed $1" ]; then
    bad "result is '$(res .result)' '$(res .reason)', expected 'failed' '$1' (last line of once: $(echo "$ONCE_OUT" | tail -n 1))"
    return 1
  fi
  check_result "$1" false "$2" "$3"
  eq "left of the update" "$(left)" ""
}
# check_result <reason> <changed> <lastSuccessAt|checkedAt|null> <rulesChangedAt|today> : the result file apart from `result`
check_result() {
  x 'test -f /nwu-waf/hub-update.json && test ! -L /nwu-waf/hub-update.json' || bad "hub-update.json is not a regular file"
  eq "keys of hub-update.json" "$(res 'keys | sort | join(",")')" changed,checkedAt,lastSuccessAt,reason,result,rulesChangedAt
  eq "reason" "$(res '(.reason | tag) + .reason')" "!!str$1"
  eq "changed" "$(res '(.changed | tag) + " " + (.changed | tostring)')" "!!bool $2"
  at="$(res .checkedAt)"
  if echo "$at" | grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'; then
    x "c=\$(date -u -d '$at' +%s) && [ \"\$c\" -ge $T0 ] && [ \"\$c\" -le $T1 ]" || bad "checkedAt '$at' is not the time of this check"
  else
    bad "checkedAt is '$at', expected YYYY-MM-DDThh:mm:ssZ"
  fi
  case "$3" in
    checkedAt) eq "lastSuccessAt" "$(res .lastSuccessAt)" "$at" ;;
    null) eq "type of lastSuccessAt" "$(res '.lastSuccessAt | tag')" '!!null' ;;
    *) eq "lastSuccessAt" "$(res .lastSuccessAt)" "$3" ;;
  esac
  day="$4"; [ "$day" != today ] || day="${at%%T*}"
  eq "rulesChangedAt" "$(res .rulesChangedAt)" "$day"
}
# left : marker and backup files in the data volume
left() { x 'cd /var/lib/crowdsec/data && find . -name updating -o -path "./nwu-hub-pending/*" | head -n 3'; }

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

# ---- group update ----

# The sample of the plan: appsec-virtual-patching with one more rule, crs with other content and one more data file, http-cve
# with an indirect dependency on crs (through appsec-crs-inband). Every new version can really be installed from the sample.
NEW_RULE=crowdsecurity/vpatch-nwu-sample
vpatch_sample() {
  hub_sample || return 1
  hub_publish appsec-rules "$NEW_RULE" "$SAMPLE_V" <<'EOF' || return 1
name: crowdsecurity/vpatch-nwu-sample
description: "Rule that only exists in the test sample"
rules:
  - zones:
    - URI
    transform:
    - lowercase
    match:
      type: contains
      value: /nwu-sample-probe
labels:
  type: exploit
  service: http
  confidence: 3
  spoofable: 0
  behavior: "http:exploit"
  label: "nginxWebUI sample rule"
EOF
  hub_index ".collections[\"crowdsecurity/appsec-virtual-patching\"].\"appsec-rules\" += [\"$NEW_RULE\"]" \
    && hub_bump collections crowdsecurity/appsec-virtual-patching "$SAMPLE_V" ".\"appsec-rules\" += [\"$NEW_RULE\"]"
}
update_sample() {
  vpatch_sample \
    && tool 'echo "# sample CRS data" > "$B/nwu-sample-crs.conf"' \
    && hub_bump appsec-rules crowdsecurity/crs "$SAMPLE_V" \
      ".data = [{\"source_url\": \"http://$C-hub/$HUB_BRANCH/nwu-sample-crs.conf\", \"dest_file\": \"crs/nwu-sample.conf\", \"type\": \"string\"}]" \
    && hub_index '.collections["crowdsecurity/http-cve"].collections = ["crowdsecurity/appsec-crs-inband"]' \
    && hub_bump collections crowdsecurity/http-cve "$SAMPLE_V" '.collections = ["crowdsecurity/appsec-crs-inband"]'
}
# crs_state : version, hash and links of the CRS items, then every file below crs/ with its hash
crs_state() {
  item appsec-rules crowdsecurity/crs '.local_version + " " + .local_hash'
  x 'for f in /etc/crowdsec/appsec-rules/crs.yaml /etc/crowdsec/appsec-configs/crs.yaml; do readlink "$f"; sha256sum "$f"; done
    cd /var/lib/crowdsec/data && find -L crs -type f -exec sha256sum {} + | sort -k 2' 2>&1
}
# cve_state : version, link and hash of http-cve
cve_state() {
  item collections crowdsecurity/http-cve '.local_version + " " + .local_hash'
  x 'readlink /etc/crowdsec/collections/http-cve.yaml; sha256sum /etc/crowdsec/collections/http-cve.yaml' 2>&1
}

group_update() {
  update_sample && hub_serve && crowdsec_up || return 1

  vp0="$(item collections crowdsecurity/appsec-virtual-patching .local_version)"
  crs0="$(crs_state)"
  cve0="$(cve_state)"
  hup0="$(hups)"
  probe0="$(appsec /nwu-sample-probe)"
  once

  check_once true today
  [ -n "$vp0" ] && [ "$vp0" != "$SAMPLE_V" ] || bad "version before the update is '$vp0'"
  eq "appsec-virtual-patching" "$(item collections crowdsecurity/appsec-virtual-patching .local_version)" "$SAMPLE_V"
  eq "new rule (version, installed)" "$(item appsec-rules "$NEW_RULE" '.local_version + " " + (.installed | tostring)')" "$SAMPLE_V true"
  hup1="$(hups)"
  eq "SIGHUPs" "$hup1" "$((hup0 + 1))"
  echo "$ONCE_OUT" | grep -q 'nwu-hub: reloading' || bad "no 'nwu-hub: reloading' line"
  # the reload is only worth something when the running WAF uses the new rule
  eq "WAF status for the new rule's URI before, after" "$probe0 $(appsec /nwu-sample-probe)" "200 403"
  eq "container" "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$C")" "true 0"
  verdict update_changed_reloads "appsec-virtual-patching $vp0 -> $SAMPLE_V, one SIGHUP, the new rule blocks"

  if once_ok; then
    # the sample must really offer a newer crs: cscli sees it here, and in a container of its own the upgrade installs it
    eq "crs offered by the hub (version, up to date)" \
      "$(item appsec-rules crowdsecurity/crs '.version + " " + (.up_to_date | tostring)')" "$SAMPLE_V false"
    docker run -d --name "$C-probe" --network "$C-net" --entrypoint /bin/sleep "$CS_IMAGE" 900 >/dev/null
    hub_point "$C-probe"
    got="$(docker exec "$C-probe" /bin/bash -c '{ cscli hub update && cscli appsec-rules upgrade crowdsecurity/crs; } >/tmp/out 2>&1 || tail -n 2 /tmp/out
      cscli appsec-rules inspect crowdsecurity/crs -o json --no-metrics 2>/dev/null | yq -p=json -oy -r .local_version
      ls /var/lib/crowdsec/data/crs' 2>&1)"
    eq "crs after a direct upgrade in another container" "$got" "$SAMPLE_V
nwu-sample.conf"
    [ "$(echo "$crs0" | grep -c '  crs/')" -ge 10 ] || bad "fewer than 10 files below crs/ before the update"
    crs1="$(crs_state)"
    [ "$crs1" = "$crs0" ] || bad "CRS changed: '$(echo "$crs1" | grep -vxF "$crs0" | head -n 3)' was not there before"
  fi
  verdict crs_untouched "$(echo "$crs0" | head -n 1 | cut -c1-20)..., $(echo "$crs0" | grep -c '  crs/') files, $SAMPLE_V not installed"

  if once_ok; then
    eq "http-cve offered by the hub" "$(item collections crowdsecurity/http-cve .version)" "$SAMPLE_V"
    eq "http-cve" "$(cve_state)" "$cve0"
    eq "appsec-crs-inband installed" "$(item collections crowdsecurity/appsec-crs-inband .installed)" false
    eq "appsec-virtual-patching" "$(item collections crowdsecurity/appsec-virtual-patching .local_version)" "$SAMPLE_V"
    # nginx -> base-http-scenarios -> http-cve, so these two depend on crs as well; nothing else does
    eq "skipped items" "$(echo "$ONCE_OUT" | sed -n 's/^.*nwu-hub: skip \([^ ]*\).*$/\1/p' | sort -u | tr '\n' ' ')" \
      "crowdsecurity/base-http-scenarios crowdsecurity/http-cve crowdsecurity/nginx "
  fi
  verdict crs_indirect_skipped "http-cve and the two collections that contain it are skipped, appsec-virtual-patching is not"

  # an earlier date shows that rulesChangedAt is kept and not written anew
  x 'f=/nwu-waf/hub-update.json; yq -p=json -o=json ".rulesChangedAt = \"2026-12-01\"" "$f" > /tmp/edited && cat /tmp/edited > "$f"' 2>/dev/null
  once
  check_once false 2026-12-01
  [ "$hup1" -gt "$hup0" ] || bad "no SIGHUP was counted for the first update either"
  eq "SIGHUPs" "$(hups)" "$hup1"
  eq "appsec-virtual-patching" "$(item collections crowdsecurity/appsec-virtual-patching .local_version)" "$SAMPLE_V"
  verdict update_no_change "changed false, no SIGHUP, rulesChangedAt kept"
}

# ---- group share ----

group_share() {
  # nothing newer in the sample: these tests are about the shared volume and the lock
  hub_sample && hub_serve && crowdsec_up || return 1

  # the victim looks like a result file; reading through the symlink would show up as rulesChangedAt 2020-01-02
  x 'echo "{\"checkedAt\":\"2020-01-02T03:04:05Z\",\"result\":\"ok\",\"reason\":\"\",\"changed\":true,\"lastSuccessAt\":\"2020-01-02T03:04:05Z\",\"rulesChangedAt\":\"2020-01-02\"}" > /tmp/nwu-victim
    rm -f /nwu-waf/hub-update.json; ln -s /tmp/nwu-victim /nwu-waf/hub-update.json'
  victim='stat -c "%i %a %Y %s" /tmp/nwu-victim; sha256sum /tmp/nwu-victim'
  victim0="$(x "$victim" 2>&1)"
  once
  check_once false "$BUILT"
  eq "victim" "$(x "$victim" 2>&1)" "$victim0"
  verdict status_file_safe "symlinked hub-update.json replaced, neither read nor followed"

  # The holder looks at the moment before it lets the lock go whether anybody went ahead without it.
  docker exec -i "$C" /bin/bash -c 'cat > /tmp/hold.sh' <<'EOF'
: > /tmp/held
sleep 15
{
  [ ! -e /tmp/once.rc ] || echo "once ended"
  [ ! -e /nwu-waf/hub-update.json ] || echo "once wrote its result"
  [ -z "$(ls -A /var/lib/crowdsec/data/nwu-hub-pending 2>/dev/null)" ] || echo "once made its backup"
  ! grep -q '"id":"2001"' /nwu-waf/result.json 2>/dev/null || echo "the watcher wrote its result"
  cmp -s /tmp/active.yaml /etc/crowdsec/appsec-configs/nwu-custom.yaml || echo "the watcher replaced the active config"
} > /tmp/early
: > /tmp/released
EOF
  docker exec -i "$C" /bin/bash -c 'cat > /tmp/trigger.sh' <<'EOF'
sed 's#^outofband_rules:#on_load:\n - apply:\n   - RemoveInBandRuleByName("crowdsecurity/vpatch-git-config")\noutofband_rules:#' \
  /nwu/nwu-custom.default.yaml > /nwu-waf/custom.yaml && echo 2001 > /nwu-waf/request
/bin/bash /nwu/nwu-hub-update.sh once > /tmp/once.log 2>&1
echo $? > /tmp/once.rc
EOF
  x 'rm -f /nwu-waf/hub-update.json; cp /etc/crowdsec/appsec-configs/nwu-custom.yaml /tmp/active.yaml'
  docker exec -d "$C" flock /var/run/nwu-reload.lock /bin/bash /tmp/hold.sh
  i=0
  while ! x 'test -e /tmp/held'; do i=$((i + 1)); [ "$i" -lt 20 ] || { bad "the test did not get the lock"; break; }; sleep 0.5; done
  T0="$(x 'date +%s')"
  docker exec -d "$C" /bin/bash /tmp/trigger.sh
  i=0
  while ! x 'test -e /tmp/released'; do i=$((i + 1)); [ "$i" -lt 30 ] || { bad "the lock was not released"; break; }; sleep 1; done
  early="$(x 'cat /tmp/early' 2>&1)"
  [ -z "$early" ] || bad "while the lock was held: $(echo "$early" | tr '\n' ',')"
  released="$(x 'date +%s')"
  while ! x 'test -e /tmp/once.rc && grep -q "\"id\":\"2001\"" /nwu-waf/result.json' 2>/dev/null; do
    [ "$(($(x 'date +%s') - released))" -lt 60 ] || { bad "not both were done 60 s after the release"; break; }
    sleep 1
  done
  T1="$(x 'date +%s')"
  ONCE_RC="$(x 'cat /tmp/once.rc' 2>/dev/null)"
  ONCE_OUT="$(x 'cat /tmp/once.log' 2>&1)"
  check_once false "$BUILT"
  eq "WAF apply" "$(x "yq -p=json -oy -r '.id + \" \" + .status' /nwu-waf/result.json" 2>/dev/null)" "2001 ok"
  x 'grep -q vpatch-git-config /etc/crowdsec/appsec-configs/nwu-custom.yaml' || bad "the WAF config was not applied"
  verdict reload_lock_shared "once and the WAF apply waited 15 s for the lock and were both done $((T1 - released)) s after it"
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
