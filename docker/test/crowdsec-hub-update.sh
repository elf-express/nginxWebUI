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
#             crs_untouched          a newer crs in the hub changes neither the CRS items nor a file below crs/, and an update
#                                    that changes a CRS item in spite of that fails and puts it back
#             crs_indirect_skipped   http-cve is not upgraded once it depends on crs through appsec-crs-inband
#             update_no_change       a second update finds nothing: changed false, no SIGHUP
#   share     status_file_safe       a symlink in place of hub-update.json is replaced, not read and not followed
#             reload_lock_shared     `once` and a WAF apply both wait for /var/run/nwu-reload.lock
#   restart   no_change_restart_not_restarted  a restart after an update without changes is not reported as an interrupted one
#             unreachable_keeps_rules          without a network, and with a cscli that never gets an answer: `unreachable`, same
#                                             rules, LAPI and AppSec answer, the lock is free
#   invalid   config_invalid_restores          rules that `crowdsec -t` refuses are taken back without a SIGHUP
#   badhash   upgrade_failed_restores          a later item that cannot be upgraded, or hangs, takes the earlier ones back as well
#   killed    first_reload_exit_recovered      crowdsec dies in the reload of the first update: the next start has the old rules
#   midway    recover_midway_fail_blocks_start a recovery that fails half way stops the container and can be run again
#   otherimage recover_other_image_stops       an image that cannot undo another image's update does not start crowdsec, nor does
#                                             the right image when a part of the backup is gone
#   catalog   catalog_follows_update  the rule catalog has the new rule and a newer generatedAt after an update, and keeps them
#   hook      snapshot_hook           an update calls nwu-hub-snapshot.sh save and commit once, a check without changes and a
#                                     refused update do not
#                                     (and: when the refused update cannot be taken back completely, the reason is reload_failed,
#                                     also for the next check, which leaves the marker and the backup alone)
#   savefail  save_fail_restores      a snapshot that cannot be saved takes the update back: `reload_failed`
#   catold    candidate_never_survives_catalog_old    the catalog cannot be published, an older snapshot is there
#   catfirst  candidate_never_survives_catalog_first  the same without an older snapshot
#   killold   candidate_never_survives_kill_old       killed after commit, before the marker goes, an older snapshot is there
#   killfirst candidate_never_survives_kill_first     the same without an older snapshot
# The last six use a stand-in for nwu-hub-snapshot.sh (E-986).
# Nothing here reaches crowdsec.net: containers have no network, or only an internal one with an offline hub sample.
# Usage: sh docker/test/crowdsec-hub-update.sh <nginxwebui-crowdsec image> [group...]
set -u
export MSYS_NO_PATHCONV=1
CS_IMAGE="${1:?usage: crowdsec-hub-update.sh <crowdsec image> [group...]}"
shift
ALL_GROUPS="build schedule start update share restart invalid badhash killed midway otherimage
  catalog hook savefail catold catfirst killold killfirst"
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
    restart) echo "no_change_restart_not_restarted unreachable_keeps_rules" ;;
    invalid) echo "config_invalid_restores" ;;
    badhash) echo "upgrade_failed_restores" ;;
    killed) echo "first_reload_exit_recovered" ;;
    midway) echo "recover_midway_fail_blocks_start" ;;
    otherimage) echo "recover_other_image_stops" ;;
    catalog) echo "catalog_follows_update" ;;
    hook) echo "snapshot_hook" ;;
    savefail) echo "save_fail_restores" ;;
    catold) echo "candidate_never_survives_catalog_old" ;;
    catfirst) echo "candidate_never_survives_catalog_first" ;;
    killold) echo "candidate_never_survives_kill_old" ;;
    killfirst) echo "candidate_never_survives_kill_first" ;;
    *) return 1 ;;
  esac
}

[ "$#" -gt 0 ] || set -- $ALL_GROUPS
for g in "$@"; do
  tests_of "$g" >/dev/null || { echo "unknown group '$g' (groups: $ALL_GROUPS)" >&2; exit 2; }
done

LOGS="$(mktemp -d)" || exit 1
PIDS=""
SINGLE_TAG="nwui-e981-hut-single-$$"
stop_all() {
  for p in $PIDS; do kill "$p" 2>/dev/null; done
  wait
  docker rm -f "$SINGLE_TAG" >/dev/null 2>&1
  docker image rm "$SINGLE_TAG" >/dev/null 2>&1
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

# diagnose : for a group with a test that did not pass, what its crowdsec containers looked like, before they are removed. No
# passwords or keys. The lines are indented, so nothing in them counts as a result.
diagnose() {
  for t in $(tests_of "$GRP"); do
    grep -q "^PASS \[$t\]" "$LOGS/$GRP.log" && continue
    base="nwui-e981-hut-$GRP-$$"
    for c in "$base" "$base-2" "$base-3"; do
      state="$(docker inspect -f '{{.State.Status}}, exit code {{.State.ExitCode}}' "$c" 2>/dev/null)" || continue
      echo "$c: $state"
      docker exec "$c" /usr/bin/timeout 10 /bin/bash -c 'ps -o pid,ppid,args
        for f in /proc/[0-9]*/fd/*; do
          [ "$(readlink "$f")" = /var/run/nwu-reload.lock ] || [ "$(readlink "$f")" = /run/nwu-reload.lock ] && echo "has the lock file open: $f"
        done
        ls -lA /var/lib/crowdsec/data/nwu-hub-pending /nwu-waf
        head -c 600 /nwu-waf/hub-update.json /nwu-waf/result.json' 2>&1
      docker logs --tail 40 "$c" 2>&1
    done | sed -E -e "s/$KEY/<masked>/g" \
      -e 's/(([Pp]assword|[Pp]asswd|[Tt]oken|[Ss]ecret|[Aa]pi_?-?[Kk]ey|BOUNCER_KEY_[a-z]*)["]?[=: ]+)[^ ,]+/\1<masked>/g' -e 's/^/    | /' | cut -c1-300
    return 0
  done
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
# once [docker exec option...] : runs one update; sets ONCE_RC, ONCE_OUT (stdout and stderr) and T0/T1, the container's time
# before and after
once() {
  T0="$(x 'date +%s')"
  ONCE_OUT="$(docker exec "$@" "$C" /usr/bin/timeout "${ONCE_MAX:-180}" /bin/bash /nwu/nwu-hub-update.sh once 2>&1)"
  ONCE_RC=$?
  echo "    once: exit $ONCE_RC"
  T1="$(x 'date +%s')"
}
# once_with <cscli arguments> <command> : `once` with a stand-in for cscli that runs that command first when it is called with those
# arguments; every other call, and that one afterwards, goes to the real cscli. Calls are listed in /tmp/standin/calls.
HANG='trap "" TERM; echo $$ > /tmp/standin/pid; exec sleep 100'   # no answer, and SIGTERM does not end it
once_with() {
  x 'rm -rf /tmp/standin && mkdir /tmp/standin && cat > /tmp/standin/cscli <<"EOF" && chmod 755 /tmp/standin/cscli
#!/bin/bash
echo "$*" >> /tmp/standin/calls
if [ "$*" = "$STANDIN_AT" ]; then eval "$STANDIN_DO"; fi
PATH="${PATH#/tmp/standin:}" exec cscli "$@"
EOF' || bad "the stand-in for cscli could not be made"
  ONCE_MAX=90
  once -e "PATH=/tmp/standin:$(x 'echo "$PATH"')" -e "STANDIN_AT=$1" -e "STANDIN_DO=$2" -e NWU_HUB_CSCLI_MAX=15
  ONCE_MAX=""
  x "grep -qxF '$1' /tmp/standin/calls" || bad "cscli $1 was never called"
}
# hung_ended : the cscli that did not answer was ended by `once` and not by the 90 s of the test, and nothing of it is left
hung_ended() {
  eq "exit code of once with a cscli that hangs" "$ONCE_RC" 1
  echo "$ONCE_OUT" | grep -q 'did not finish within 15 s' || bad "once does not say that cscli did not finish"
  x 'test -s /tmp/standin/pid' || bad "the cscli that hangs was never there"
  # nobody may collect what is left of a killed process, so a zombie counts as ended
  if x 'grep -q "^State:[[:space:]]*[^ZX[:space:]]" "/proc/$(cat /tmp/standin/pid)/status"' 2>/dev/null; then bad "the cscli that hangs is still running"; fi
}
res() { x "yq -p=json -oy -r '$1' /nwu-waf/hub-update.json" 2>/dev/null; }
# once_ok : the last `once` succeeded; without that, finding something unchanged proves nothing
once_ok() {
  [ "$ONCE_RC" = 0 ] && [ "$(res .result)" = ok ] && return 0
  bad "once did not succeed (exit $ONCE_RC, result '$(res .result)' '$(res .reason)'): $(echo "$ONCE_OUT" | tail -n 2)"
  return 1
}
# lock_free <after what> : the test itself gets the lock /var/run/nwu-reload.lock, which a holder may still need a moment to let
# go. A lock that stays held (timeout, exit code 124) and a check that does not work are reported as what they are.
lock_free() {
  x 'timeout 5 flock /var/run/nwu-reload.lock true'
  lock_rc=$?
  echo "    lock check after $1: exit $lock_rc"
  case "$lock_rc" in
    0) ;;
    124) bad "the lock is still held 5 s after $1 (exit $lock_rc)" ;;
    *) bad "the lock check itself failed after $1 (exit $lock_rc)" ;;
  esac
}
# check_once <true|false> <YYYY-MM-DD|today> : the last `once` succeeded, its result file has exactly the six keys of the
# Spec with that `changed` and `rulesChangedAt`, and neither the marker nor the backup is left
check_once() {
  once_ok || return 1
  check_result "" "$1" checkedAt "$2"
  eq "left of the update" "$(left)" ""
  lock_free "an update that worked"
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
  # `crowdsec -t` leaves its notification plugins behind when it refuses the rules; they must not keep the lock
  lock_free "an update that failed"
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
  CRS_NOTE="$(echo "$crs0" | head -n 1 | cut -c1-20)..., $(echo "$crs0" | grep -c '  crs/') files, $SAMPLE_V not installed"
  CRS_BAD="$BAD"; BAD=""   # crs_untouched has a second half, at the end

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

  # The other half of crs_untouched: when an update changes a CRS item in spite of all, it fails and the item is put back.
  if once_ok; then
    seed_result
    crs1="$(crs_state)"
    once_with "collections upgrade crowdsecurity/appsec-virtual-patching" \
      'echo "# changed by the test" >> /etc/crowdsec/hub/appsec-rules/crowdsecurity/crs.yaml'
    eq "exit code of once when a CRS item changes" "$ONCE_RC" 1
    check_failed upgrade_failed "$SEED_AT" "$SEED_DAY"
    [ "$(crs_state)" = "$crs1" ] || bad "the changed CRS item was not put back"
    eq "SIGHUPs when a CRS item changes" "$(hups)" "$hup1"
  fi
  BAD="$CRS_BAD${CRS_BAD:+${BAD:+; }}$BAD"
  verdict crs_untouched "$CRS_NOTE; a changed CRS item is put back"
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
  lock_free "a WAF config that was applied"

  # A WAF config that crowdsec refuses: the processes that `crowdsec -t` leaves behind then must not keep the lock, or the next
  # apply and the next update would wait for ever.
  x 'printf "name: nginxwebui/custom\ninband_rules: [\n" > /nwu-waf/custom.yaml
    echo 2003 > /nwu-waf/.request.new && mv /nwu-waf/.request.new /nwu-waf/request' || bad "the bad WAF request could not be made"
  n=0
  while ! x 'grep -q "\"id\":\"2003\"" /nwu-waf/result.json' 2>/dev/null && [ "$n" -lt 30 ]; do n=$((n + 1)); sleep 1; done
  eq "WAF apply of a bad config" "$(x "yq -p=json -oy -r '.id + \" \" + .status' /nwu-waf/result.json" 2>/dev/null)" "2003 failed"
  docker logs "$C" 2>&1 | grep -q 'nwu-waf: config test failed, previous config restored' || bad "it was not crowdsec -t that refused the bad WAF config"
  lock_free "a WAF config that was refused"
  verdict reload_lock_shared "once and the WAF apply waited 15 s for the lock and were both done $((T1 - released)) s after it"
}

# ---- groups restart, invalid, badhash, killed, midway, otherimage: failed and interrupted updates ----

# candidate_sample : the update that has to be taken back. It changes all three things a backup holds: hub files and one more
# link (vpatch_sample), and data files, through a new version of an installed scenario. That version brings
#   $CAND_DATA   other content for the file it already has (a link into /staging until then)
#   $NEW_DATA    a file that did not exist before; the only one that has to be gone afterwards
#   $KEPT_FILE, $KEPT_LINK  files that no installed item had, but whose names exist already: a file, and a link to $UNRELATED
CAND_DATA=bad_user_agents.regex.txt
CAND_LINE=nwu-sample-agent
NEW_DATA=nwu-sample-new.txt
KEPT_FILE=nwu-sample-kept-file.txt
KEPT_LINK=nwu-sample-kept-link.txt
UNRELATED=nwu-sample-unrelated.txt      # in no item at all
DURING="nwu-sample-during.txt crs/nwu-sample-during.txt"   # in no item either, and made while the update runs
candidate_sample() {
  url="http://$C-hub/$HUB_BRANCH"
  more=""
  for f in $NEW_DATA $KEPT_FILE $KEPT_LINK; do
    more="$more${more:+, }{\"source_url\": \"$url/$f\", \"dest_file\": \"$f\", \"type\": \"string\"}"
  done
  vpatch_sample \
    && tool "sed '\$a $CAND_LINE' /staging/var/lib/crowdsec/data/$CAND_DATA > \"\$B/$CAND_DATA\"
      for f in $NEW_DATA $KEPT_FILE $KEPT_LINK; do echo \"candidate \$f\" > \"\$B/\$f\"; done" \
    && hub_bump scenarios crowdsecurity/http-bad-user-agent "$SAMPLE_V" \
      ".data[0].source_url = \"$url/$CAND_DATA\" | .data += [$more]" \
    && hub_bump collections crowdsecurity/base-http-scenarios "$SAMPLE_V"
}
# crowdsec_old_data : crowdsec_up, then the files the candidate must not take away. cscli downloads a data file only when there
# is none or when it is older than 7 days, so those that it has to replace are made old.
GUARDED=""
crowdsec_old_data() {
  crowdsec_up || return 1
  GUARDED="$KEPT_FILE $KEPT_LINK $UNRELATED"
  x "cd /var/lib/crowdsec/data && echo 'kept from before' > $KEPT_FILE && echo 'nobody owns this' > $UNRELATED \
    && ln -s $UNRELATED $KEPT_LINK && touch -d 2020-01-01 $CAND_DATA $KEPT_FILE $UNRELATED"
}
# make_during : waits in the background for the marker, so for the end of the backup, and then makes the files $DURING
make_during() {
  docker exec -d "$C" /bin/bash -c "cd /var/lib/crowdsec/data || exit 1
    for i in {1..3600}; do
      if [ -e $MARKER ]; then
        for f in $DURING; do echo \"made during the update\" > \"\$f\"; done
        exit 0
      fi
      sleep 0.05
    done"
}

# seed_result : an earlier, successful check with dates of its own, so keeping them can be told from writing new ones
SEED_AT=2026-12-20T19:05:00Z
SEED_DAY=2026-12-01
seed_result() {
  x "echo '{\"checkedAt\":\"$SEED_AT\",\"result\":\"ok\",\"reason\":\"\",\"changed\":false,\"lastSuccessAt\":\"$SEED_AT\",\"rulesChangedAt\":\"$SEED_DAY\"}' > /nwu-waf/hub-update.json"
}

# state : what the rules in $C consist of, one line each: every file in the hub directory with its hash, every link with its
# target, every data file in $DATA_FILES with its hash and its form (a link with its target, or a file), every file below crs/
state() {
  docker exec -e D="$DATA_FILES" "$C" /bin/bash -c 'cd /etc/crowdsec || exit 1
    find hub -type f -exec sha256sum {} + | sort -k 2
    find hub parsers scenarios postoverflows contexts appsec-configs appsec-rules collections -type l | sort \
      | while read -r l; do echo "link $l -> $(readlink "$l")"; done
    cd /var/lib/crowdsec/data || exit 1
    for f in $D; do
      if [ -L "$f" ]; then form="link to $(readlink "$f")"; else form="$(stat -c %F "$f")"; fi
      echo "data $f $(sha256sum < "$f" | cut -d " " -f 1) $form"
    done
    echo "link crs -> $(readlink crs)"
    find -L crs -type f ! -path crs/nwu-sample-during.txt -exec sha256sum {} + | sort -k 2' 2>&1
}
# remember : keeps the state before the update. $DATA_FILES are the data files of the installed items, without the CRS ones, and
# those of crowdsec_old_data.
remember() {
  DATA_FILES="$(x 'cd /etc/crowdsec && find parsers scenarios postoverflows contexts appsec-configs appsec-rules collections -type l \
    -exec yq -N -p=yaml -oy -r ".data[].dest_file" {} + | grep -v "^crs/" | sort -u' 2>/dev/null) $GUARDED"
  state > "$LOGS/$GRP.before"
  # an empty or broken list would be equal to itself afterwards
  [ "$(grep -c '^[0-9a-f]\{64\}  hub/' "$LOGS/$GRP.before")" -ge 200 ] || bad "fewer than 200 hub files before the update"
  [ "$(grep -c '^link .* -> /etc/crowdsec/hub/' "$LOGS/$GRP.before")" -ge 200 ] || bad "fewer than 200 links before the update"
  [ "$(grep -c '^[0-9a-f]\{64\}  crs/' "$LOGS/$GRP.before")" -ge 10 ] || bad "fewer than 10 files below crs/ before the update"
  grep -q "^data $CAND_DATA [0-9a-f]\{64\} link to /staging/" "$LOGS/$GRP.before" || bad "$CAND_DATA is not a link before the update"
}
# same_state : the rules are those of `remember` again. After a candidate also: its new data file is gone, and the files that
# came up while it was being installed are still there.
same_state() {
  state > "$LOGS/$GRP.after"
  cmp -s "$LOGS/$GRP.before" "$LOGS/$GRP.after" \
    || bad "rules differ from before the update: $({ grep -vxFf "$LOGS/$GRP.before" "$LOGS/$GRP.after" | sed 's/^/now /'
    grep -vxFf "$LOGS/$GRP.after" "$LOGS/$GRP.before" | sed 's/^/before /'; } | cut -c1-150 | head -n 4)"
  [ -n "$GUARDED" ] || return 0
  eq "$NEW_DATA, which only the candidate has," \
    "$(x "cd /var/lib/crowdsec/data && if [ -e $NEW_DATA ] || [ -L $NEW_DATA ]; then echo there; else echo gone; fi" 2>&1)" gone
  for f in $DURING; do eq "$f" "$(x "cat /var/lib/crowdsec/data/$f" 2>&1)" "made during the update"; done
}
running() { [ "$(docker inspect -f '{{.State.Running}}' "$1")" = true ]; }
# serving : LAPI and AppSec of $C answer within 60 s
serving() {
  i=0
  while [ "$i" -lt 60 ] && running "$C"; do
    x 'cscli lapi status' >/dev/null 2>&1 && [ "$(appsec /)" = 200 ] && return 0
    i=$((i + 1)); sleep 1
  done
  bad "LAPI and AppSec do not answer: $(docker logs "$C" 2>&1 | tail -n 2)"
  return 1
}

group_restart() {
  # nothing newer in the sample
  hub_sample && hub_serve && crowdsec_up || return 1

  once
  check_once false "$BUILT"
  result0="$(x 'cat /nwu-waf/hub-update.json' 2>&1)"
  started0="$(docker inspect -f '{{.State.StartedAt}}' "$C")"
  docker restart "$C" >/dev/null
  serving
  [ "$(docker inspect -f '{{.State.StartedAt}}' "$C")" != "$started0" ] || bad "the container was not restarted"
  eq "hub-update.json after the restart" "$(x 'cat /nwu-waf/hub-update.json' 2>&1)" "$result0"
  eq "left after the restart" "$(left)" ""
  verdict no_change_restart_not_restarted "still ok after the restart, no marker"

  seed_result
  remember
  reach="wget -q -T 5 -O /dev/null http://$C-hub/$HUB_BRANCH/.index.json"
  x "$reach" 2>/dev/null || bad "the hub sample was not reachable before either"
  vp0="$(item collections crowdsecurity/appsec-virtual-patching .local_version)"
  hup0="$(hups)"
  docker network disconnect "$C-net" "$C"
  if x "$reach" 2>/dev/null; then bad "the hub sample is still reachable"; fi
  once
  eq "exit code of once" "$ONCE_RC" 1
  check_failed unreachable "$SEED_AT" "$SEED_DAY"
  same_state
  [ -n "$vp0" ] || bad "no version of appsec-virtual-patching before the update"
  eq "appsec-virtual-patching" "$(item collections crowdsecurity/appsec-virtual-patching .local_version)" "$vp0"
  eq "SIGHUPs" "$(hups)" "$hup0"
  serving

  # An answer that never comes: cscli has no time limit of its own for the version it asks version.crowdsec.net for first.
  seed_result
  once_with "hub update" "$HANG"
  hung_ended
  check_failed unreachable "$SEED_AT" "$SEED_DAY"
  same_state
  eq "SIGHUPs after a cscli that hangs" "$(hups)" "$hup0"
  serving
  verdict unreachable_keeps_rules "failed/unreachable without a network and without an answer, same rules and dates, LAPI and AppSec answer"
}

# taken_back <reason> : after `once` with a candidate that has to fail before the reload
taken_back() {
  eq "exit code of once" "$ONCE_RC" 1
  check_failed "$1" "$SEED_AT" "$SEED_DAY"
  # the candidate was really on its way in, otherwise unchanged rules prove nothing
  for f in collections/crowdsecurity/appsec-virtual-patching.yaml "appsec-rules/$NEW_RULE.yaml" \
    "$CAND_DATA" "$NEW_DATA" "$KEPT_FILE" "$KEPT_LINK"; do
    hub_sent "$f" || bad "$f was never downloaded"
  done
  same_state
  eq "appsec-virtual-patching" "$(item collections crowdsecurity/appsec-virtual-patching .local_version)" "$vp0"
  eq "SIGHUPs" "$(hups)" "$hup0"
  serving
  eq "WAF status for the new rule's URI" "$(appsec /nwu-sample-probe)" 200
}
# before_failure : crowdsec with the sample, an earlier result, and the state to come back to
before_failure() {
  hub_serve && crowdsec_old_data && seed_result || return 1
  remember
  vp0="$(item collections crowdsecurity/appsec-virtual-patching .local_version)"
  [ -n "$vp0" ] && [ "$vp0" != "$SAMPLE_V" ] || bad "version before the update is '$vp0'"
  hup0="$(hups)"
  make_during
}

BROKEN_RULE=crowdsecurity/vpatch-git-config
group_invalid() {
  candidate_sample && hub_bump appsec-rules "$BROKEN_RULE" "$SAMPLE_V" '.rules[0].match.type = "nwu-no-such-match"' \
    && before_failure || return 1
  once
  hub_sent "appsec-rules/$BROKEN_RULE.yaml" || bad "the broken rule was never downloaded"
  taken_back config_invalid
  verdict config_invalid_restores "failed/config_invalid, everything as before, no SIGHUP"
}

# linux comes after appsec-virtual-patching and base-http-scenarios in hub-items.txt
group_badhash() {
  candidate_sample && hub_bump collections crowdsecurity/linux "$SAMPLE_V" \
    && hub_index ".collections[\"crowdsecurity/linux\"].versions[\"$SAMPLE_V\"].digest = \"$(printf '%064d' 0)\"" \
    && before_failure || return 1
  once
  hub_sent collections/crowdsecurity/linux.yaml || bad "the item with the wrong digest was never downloaded"
  taken_back upgrade_failed

  # the same when the later item gets no answer at all
  seed_result
  docker exec "$C-hub" /bin/bash -c ': > /tmp/requested' || bad "the list of downloads could not be emptied"
  once_with "collections upgrade crowdsecurity/linux" "$HANG"
  hung_ended
  eq "first and last upgrade of that update" "$(x 'grep " upgrade " /tmp/standin/calls | sed -n "1p;\$p" | cut -d " " -f 3 | tr "\n" " "')" \
    "crowdsecurity/appsec-virtual-patching crowdsecurity/linux "
  taken_back upgrade_failed
  verdict upgrade_failed_restores "failed/upgrade_failed for a wrong digest and for no answer, the earlier items are as before too, no SIGHUP"
}

# dead_cat <container> <path>, dead_link <container> <path> : content and target of a file or link in a stopped container
dead_cat() { docker cp -L "$1:$2" - 2>/dev/null | tar -xO 2>/dev/null; }
dead_link() { docker cp "$1:$2" - 2>/dev/null | tar -tv 2>/dev/null | sed -n 's/^.* -> //p'; }
VP_FILE=/etc/crowdsec/hub/collections/crowdsecurity/appsec-virtual-patching.yaml
NEW_LINK=/etc/crowdsec/appsec-rules/vpatch-nwu-sample.yaml
NEW_TARGET=/etc/crowdsec/hub/appsec-rules/crowdsecurity/vpatch-nwu-sample.yaml
MARKER=/var/lib/crowdsec/data/nwu-hub-pending/updating

# single_image <group...> : the groups killed and otherimage are about an image without the parts of E-986. The main process
# calls this once before the groups start and sets $SINGLE_IMAGE for both: $CS_IMAGE itself when it does not have those parts,
# else one image without them, which stop_all removes. $SINGLE_IMAGE stays empty when that fails.
SINGLE_IMAGE=""
single_image() {
  case " $* " in *" killed "*|*" otherimage "*) ;; *) return 0 ;; esac
  docker run --rm --name "$SINGLE_TAG" --network none --entrypoint /bin/bash "$CS_IMAGE" -c \
    'if [ -e /nwu/nwu-hub-snapshot.sh ] || [ -e /nwu/hub-image ]; then exit 3; fi'
  case $? in
    0) SINGLE_IMAGE="$CS_IMAGE" ;;
    3)
      docker build -q --network none -t "$SINGLE_TAG" - >/dev/null <<EOF && SINGLE_IMAGE="$SINGLE_TAG" ;;
FROM $CS_IMAGE
RUN rm -rf /nwu/nwu-hub-snapshot.sh /nwu/hub-image
EOF
  esac
}
use_single_image() {
  [ -n "$SINGLE_IMAGE" ] || { echo "there is no image without the parts of E-986"; return 1; }
  CS_IMAGE="$SINGLE_IMAGE"
}

# killed_in_reload : the first update ever in new volumes, killed at the moment it says that it reloads crowdsec. The output
# of `once` is read line by line here, so the kill follows the line at once; the wait after the SIGHUP (at least 3 s, longer
# with NWU_WAF_RELOAD_MIN) is what it has to hit. What the stopped container holds is checked before anything builds on it.
killed_in_reload() {
  candidate_sample && hub_serve && crowdsec_old_data || return 1
  eq "result file before the first update" "$(x 'ls /nwu-waf/hub-update.json' 2>/dev/null)" ""
  remember
  make_during
  docker exec -e NWU_WAF_RELOAD_MIN=20 "$C" /usr/bin/timeout 180 /bin/bash /nwu/nwu-hub-update.sh once 2>&1 \
    | while IFS= read -r line; do
        case "$line" in *'nwu-hub: reloading'*) docker kill "$C" </dev/null >/dev/null ;; esac
        printf '%s\n' "$line"
      done > "$LOGS/$GRP.once"
  ONCE_OUT="$(cat "$LOGS/$GRP.once")"
  eq "container after the kill (last line of once: $(echo "$ONCE_OUT" | tail -n 1))" \
    "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$C")" "exited 137"
  eq "end of the installed appsec-virtual-patching" "$(dead_cat "$C" "$VP_FILE" | tail -n 1)" "# sample version $SAMPLE_V"
  eq "link of the new rule" "$(dead_link "$C" "$NEW_LINK")" "$NEW_TARGET"
  eq "end of $CAND_DATA" "$(dead_cat "$C" "/var/lib/crowdsec/data/$CAND_DATA" | tail -n 1)" "$CAND_LINE"
  for f in $NEW_DATA $KEPT_FILE $KEPT_LINK; do
    eq "$f at the kill" "$(dead_cat "$C" "/var/lib/crowdsec/data/$f")" "candidate $f"
  done
  eq "marker" "$(dead_cat "$C" "$MARKER")" "${BUILT}T06:07:08Z"
  return 0
}

group_killed() {
  use_single_image && killed_in_reload || return 1
  # everything below is about the start after a kill that hit the right moment
  if [ -z "$BAD" ]; then
    x0="$(docker logs "$C" 2>&1 | grep -c '')"
    T0="$(date +%s)"
    docker start "$C" >/dev/null
    serving
    T1="$(date +%s)"
    check_failed restarted null "$BUILT"
    same_state
    eq "WAF status for the new rule's URI" "$(appsec /nwu-sample-probe)" 200
    if x 'test -e /nwu/nwu-hub-snapshot.sh'; then bad "this test is for an image without nwu-hub-snapshot.sh"; fi
    docker logs "$C" 2>&1 | tail -n "+$((x0 + 1))" | grep -qx 'nwu-hub: restore skipped, no snapshot script' \
      || bad "no 'nwu-hub: restore skipped, no snapshot script' line in the log of the start"
  fi
  verdict first_reload_exit_recovered "the start after the kill has the old rules, failed/restarted, no marker"
}

# log_after <container> <lines> : its log without the first <lines> lines, which are from earlier starts
log_after() { docker logs "$1" 2>&1 | tail -n "+$(($2 + 1))"; }
# started <container> <lines> : /docker_start.sh was reached; it prints this line on every start, before it executes crowdsec
started() { log_after "$1" "$2" | grep -q 'Check if lapi needs to register an additional agent'; }
# pending : every file and link in the backup folder of $C, which is stopped
pending() {
  docker run --rm --name "$C-peek" --network none --volumes-from "$C" --entrypoint /bin/bash "$CS_IMAGE" -c \
    'cd /var/lib/crowdsec/data/nwu-hub-pending || exit 1
    find . -type f -exec sha256sum {} +
    find . -type l | while read -r l; do echo "$l -> $(readlink "$l")"; done' 2>/dev/null | sort
}
# stops <container> [lines] : the start of that container on the volumes of $C ends with exit code 1 before crowdsec runs, says
# why, and leaves the marker and the backup ($LOGS/$GRP.pending) as they are. [lines] is the length of its log before that start.
stops() {
  n0="${2:-0}"
  started "$C" 0 || bad "the line that shows a start of crowdsec is missing in a normal start too"
  i=0
  while running "$1" && ! started "$1" "$n0" && [ "$i" -lt 60 ]; do i=$((i + 1)); sleep 1; done
  eq "container $1" "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$1")" "exited 1"
  if started "$1" "$n0"; then bad "crowdsec was started"; fi
  log_after "$1" "$n0" | grep -q '^nwu-hub: ' || bad "no 'nwu-hub: ' line says why"
  # a container that went on is of no use any more and must not change the volumes under the checks
  docker stop -t 2 "$1" >/dev/null
  eq "marker afterwards" "$(dead_cat "$1" "$MARKER")" "${BUILT}T06:07:08Z"
  pending > "$LOGS/$GRP.pending2"
  lost="$(grep -vxFf "$LOGS/$GRP.pending2" "$LOGS/$GRP.pending")"
  [ -z "$lost" ] || bad "lost from the backup: $(echo "$lost" | head -n 2)"
}
backup_kept() {
  pending > "$LOGS/$GRP.pending"
  grep -qv '  \./updating$' "$LOGS/$GRP.pending" || bad "there is no backup besides the marker"
}

# stops_without <command> : runs that command in the backup folder of $C, which is stopped, and then starts $C again
stops_without() {
  docker run --rm --name "$C-peek" --network none --volumes-from "$C" --entrypoint /bin/bash "$CS_IMAGE" -c \
    "cd /var/lib/crowdsec/data/nwu-hub-pending && $1" || bad "could not run '$1' on the backup"
  pending > "$LOGS/$GRP.pending"
  x0="$(docker logs "$C" 2>&1 | grep -c '')"
  docker start "$C" >/dev/null || bad "the killed container could not be started again"
  stops "$C" "$x0"
}

group_midway() {
  killed_in_reload && backup_kept || return 1
  if [ -z "$BAD" ]; then
    # The environment of a container cannot be changed, so the killed one is saved as an image: it keeps the candidate in
    # its layer, and the volumes come along with --volumes-from.
    docker commit "$C" "$C-img" >/dev/null \
      && docker run -d --name "$C-2" --network "$C-net" --volumes-from "$C" -e NWU_HUB_FAIL_AT=recover-links "$C-img" >/dev/null \
      || { bad "the killed container could not be started again as an image"; verdict recover_midway_fail_blocks_start; return 0; }
    stops "$C-2"
    docker logs "$C-2" 2>&1 | grep -qx 'nwu-hub: failing at recover-links' || bad "no 'nwu-hub: failing at recover-links' line"
    # it did stop half way: the hub directory is back, the links are not
    vp="$(dead_cat "$C-2" "$VP_FILE" | tail -n 1)"
    if [ -z "$vp" ] || [ "$vp" = "# sample version $SAMPLE_V" ]; then bad "the hub directory was not put back before the failure"; fi
    eq "link of the new rule after the failure" "$(dead_link "$C-2" "$NEW_LINK")" "$NEW_TARGET"
  fi
  if [ -z "$BAD" ]; then
    T0="$(date +%s)"
    docker commit "$C-2" "$C-img2" >/dev/null \
      && docker run -d --name "$C-3" --network "$C-net" --volumes-from "$C" -e NWU_HUB_FAIL_AT= "$C-img2" >/dev/null \
      || bad "the container that failed could not be started again as an image"
    # the hub in this container is the old one from the start, so it no longer tells what the candidate brought
    C="$C-3"
    serving
    T1="$(date +%s)"
    check_failed restarted null "$BUILT"
    same_state
  fi
  verdict recover_midway_fail_blocks_start "exit 1 with marker and backup kept, the next start recovers"
}

group_otherimage() {
  use_single_image && killed_in_reload && backup_kept || return 1
  docker build -q --network none -t "$C-img" - >/dev/null <<EOF || return 1
FROM $CS_IMAGE
RUN echo 2026-11-06T06:07:08Z > /nwu/hub-built-at
EOF
  eq "hub-built-at and hub-image of the other image" \
    "$(docker run --rm --name "$C-peek" --network none --entrypoint /bin/bash "$C-img" -c 'cat /nwu/hub-built-at; ls -d /nwu/hub-image 2>/dev/null')" \
    2026-11-06T06:07:08Z
  if [ -z "$BAD" ]; then
    docker run -d --name "$C-2" --network "$C-net" --volumes-from "$C" -e DISABLE_ONLINE_API=true "$C-img" >/dev/null || return 1
    stops "$C-2"
  fi
  # The right image, but a part of the backup is missing, so the old rules cannot be put back and checked: first only data/,
  # which says what files there were before the update, then everything but the marker.
  if [ -z "$BAD" ]; then
    stops_without 'test -d data && rm -rf data'
    grep -q '  \./hub/' "$LOGS/$GRP.pending" || bad "the rest of the backup was not there"
  fi
  if [ -z "$BAD" ]; then
    stops_without 'find . -mindepth 1 -maxdepth 1 ! -name updating -exec rm -rf {} +'
    eq "files in the backup folder" "$(grep -c '' "$LOGS/$GRP.pending")" 1
  fi
  verdict recover_other_image_stops "exit 1 before crowdsec, marker and backup kept; the same without data/ and with only the marker"
}

# ---- groups catalog, hook, savefail, catold, catfirst, killold, killfirst: rule catalog and snapshot slot ----

# The shared catalog (/nwu-waf/catalog, read by nginxWebUI) and the image's own one, which nwu-start.sh copies there.
# new_rule_listed : how often the new rule is in vpatch.json of the one and of the other, e.g. "1 1"
new_rule_listed() {
  echo $(for d in /nwu-waf/catalog /nwu/catalog; do
    x "yq -p=json -oy -r '[.[] | select(.name == \"$NEW_RULE\")] | length' $d/vpatch.json" 2>/dev/null || echo unreadable
  done)
}
# catalogs : every file in both catalogs with its form and hash
catalogs() {
  x 'for d in /nwu-waf/catalog /nwu/catalog; do
      cd "$d" || continue
      for f in $(ls -A); do echo "$d/$f $(stat -c %F "$f") $(sha256sum < "$f" 2>&1 | cut -d " " -f 1)"; done
    done' 2>&1
}
# generated : generatedAt of the shared catalog as epoch seconds
generated() { x 'at="$(yq -p=json -oy -r .generatedAt /nwu-waf/catalog/meta.json)" && [ -n "$at" ] && date -u -d "$at" +%s' 2>/dev/null; }
# meta_last : nginxWebUI looks for a newer generatedAt, so meta.json must not be there before the files it stands for
meta_last() {
  x 'cd /nwu-waf/catalog && test -f meta.json && ! test vpatch.json -nt meta.json && ! test crs.tsv -nt meta.json' \
    || bad "$1: meta.json was not written last"
}

group_catalog() {
  vpatch_sample && hub_serve && crowdsec_up || return 1

  rules='yq -p=json -oy -r length /nwu-waf/catalog/vpatch.json'
  n0="$(x "$rules" 2>/dev/null)"
  g0="$(generated)"
  crs0="$(x 'sha256sum < /nwu-waf/catalog/crs.tsv' 2>&1)"
  eq "new rule in the catalogs before the update" "$(new_rule_listed)" "0 0"
  once
  check_once true today
  eq "new rule in the shared and the image's catalog" "$(new_rule_listed)" "1 1"
  eq "rules in vpatch.json" "$(x "$rules" 2>/dev/null)" "$((n0 + 1))"
  g1="$(generated)"
  { [ "$g1" -gt "$g0" ] && [ "$g1" -ge "$T0" ] && [ "$g1" -le "$T1" ]; } 2>/dev/null \
    || bad "generatedAt is '$g1' (before: '$g0'), not a time during the update ($T0 to $T1)"
  eq "crs.tsv" "$(x 'sha256sum < /nwu-waf/catalog/crs.tsv' 2>&1)" "$crs0"
  eq "files in the shared catalog" "$(x 'echo $(ls -A /nwu-waf/catalog)')" "crs.tsv meta.json vpatch.json"
  meta_last "after the update"

  if [ -z "$BAD" ]; then
    cats1="$(catalogs)"
    sleep 2   # generatedAt has whole seconds: a catalog written again would get another one
    once
    check_once false today
    eq "catalogs after a check without changes" "$(catalogs)" "$cats1"

    docker restart "$C" >/dev/null
    serving
    eq "new rule in the catalogs after a restart" "$(new_rule_listed)" "1 1"
    g2="$(generated)"
    [ "$g2" -ge "$g1" ] 2>/dev/null || bad "generatedAt is '$g2' after a restart, older than '$g1'"
    meta_last "after a restart"
  fi
  verdict catalog_follows_update "the new rule is listed, generatedAt is newer; the same after a check without changes and a restart"
}

# stub_snapshot : from now on crowdsec_up puts a stand-in for nwu-hub-snapshot.sh (E-986) into the container before it starts.
# It keeps the interface: save writes only nwu-hub.next/, commit makes that nwu-hub/, discard deletes nwu-hub.next/, restore
# reads only nwu-hub/ and refuses while the marker is there. A snapshot holds the installed appsec-virtual-patching, the list
# of rule links and the time, so any two snapshots differ. Every call is one line in $CALLS, with " updating" behind it when
# the marker was there. While $SAVE_FAILS exists, save stops half way.
CALLS=/tmp/nwu-snapshot-calls
SAVE_FAILS=/tmp/nwu-snapshot-fails
stub_snapshot() {
  STUB="$LOGS/$GRP.snapshot.sh"
  cat > "$STUB" <<'EOF' && chmod 755 "$STUB"
#!/bin/bash
cd /var/lib/crowdsec/data || exit 1
m=""
[ ! -e nwu-hub-pending/updating ] || m=" updating"
echo "${1:-}$m" >> /tmp/nwu-snapshot-calls
case "${1:-}" in
  save)
    rm -rf nwu-hub.next && mkdir -p nwu-hub.next/hub || exit 1
    cp /etc/crowdsec/hub/collections/crowdsecurity/appsec-virtual-patching.yaml nwu-hub.next/hub/ || exit 1
    [ ! -e /tmp/nwu-snapshot-fails ] || { echo "snapshot stand-in: save fails" >&2; exit 1; }
    ls /etc/crowdsec/appsec-rules > nwu-hub.next/links.txt && date +%s.%N > nwu-hub.next/saved-at ;;
  commit) [ -d nwu-hub.next ] && rm -rf nwu-hub && mv nwu-hub.next nwu-hub ;;
  discard) rm -rf nwu-hub.next ;;
  restore)
    [ -z "$m" ] || { echo "snapshot stand-in: restore refused, an update is unfinished" >&2; exit 1; }
    [ ! -d nwu-hub ] || cat nwu-hub/links.txt nwu-hub/saved-at > /dev/null ;;
  *) exit 2 ;;
esac
EOF
}
# saves : the calls of save and commit so far, e.g. "save updating,commit updating,"; forget_calls starts anew
saves() { x "grep -E '^(save|commit)' $CALLS | tr '\n' ','" 2>/dev/null; }
forget_calls() { x ": > $CALLS"; }
# snapshot : every file of nwu-hub/ with its hash, or "none"; a left nwu-hub.next is a line of its own
snapshot() {
  x 'cd /var/lib/crowdsec/data || exit 1
    ls -d nwu-hub.next 2>/dev/null
    if [ ! -e nwu-hub ]; then echo none; else find nwu-hub -type f -exec sha256sum {} + | sort -k 2; fi' 2>&1
}
# snapshot_end : the last line of appsec-virtual-patching in nwu-hub/, "# sample version ..." when that is the candidate
snapshot_end() { x 'tail -n 1 /var/lib/crowdsec/data/nwu-hub/hub/appsec-virtual-patching.yaml' 2>&1; }

group_hook() {
  stub_snapshot && vpatch_sample && hub_serve && crowdsec_up && forget_calls || return 1

  once
  check_once true today
  # commit has to come before the marker goes: a crash in between would leave new rules without their snapshot
  eq "calls in an update" "$(saves)" "save updating,commit updating,"
  eq "end of the saved appsec-virtual-patching" "$(snapshot_end)" "# sample version $SAMPLE_V"
  if [ -z "$BAD" ]; then
    snap1="$(snapshot)"
    forget_calls
    once
    check_once false today
    eq "calls in a check without changes" "$(saves)" ""
    ok_at="$(res .lastSuccessAt)"
    day="$(res .rulesChangedAt)"

    hub_bump appsec-rules "$BROKEN_RULE" "$SAMPLE_V" '.rules[0].match.type = "nwu-no-such-match"' || bad "the broken rule could not be published"
    forget_calls
    once
    hub_sent "appsec-rules/$BROKEN_RULE.yaml" || bad "the broken rule was never downloaded"
    eq "exit code of once with a broken rule" "$ONCE_RC" 1
    check_failed config_invalid "$ok_at" "$day"
    eq "calls in an update that is refused" "$(saves)" ""
    eq "snapshot afterwards" "$(snapshot)" "$snap1"

    # The same again while the shared catalog cannot be written: now the old rules cannot be put back completely, and that is
    # what the result has to say (reload_failed), not what went wrong first (config_invalid).
    x 'cd /nwu-waf/catalog && mv crs.tsv /tmp/crs.tsv.kept && mkdir crs.tsv' || bad "the catalog fault could not be made"
    forget_calls
    once
    echo "$ONCE_OUT" | grep -qF 'nwu-hub: update failed (config_invalid)' || bad "the first failure of the last once was not config_invalid"
    eq "exit code of once when it cannot put everything back" "$ONCE_RC" 1
    lock_free "an update that could not be put back"
    eq "result then" "$(res .result)" failed
    check_result reload_failed false "$ok_at" "$day"
    eq "marker then" "$(x "cat $MARKER" 2>&1)" "${BUILT}T06:07:08Z"
    x 'cd /var/lib/crowdsec/data/nwu-hub-pending && test -s links.txt && test -d data && test -n "$(ls -A hub)"' \
      || bad "the backup is gone although the old rules are not back"
    eq "calls then" "$(saves)" ""
    eq "snapshot then" "$(snapshot)" "$snap1"

    # Until the next start has put the rest back, nobody may make crowdsec load what is there: the watcher has to refuse a WAF
    # request, although nothing is wrong with it (reload_lock_shared shows that it applies one at any other time).
    hups1="$(hups)"
    pending1="$(x 'cd /var/lib/crowdsec/data/nwu-hub-pending && find . -type f -exec sha256sum {} + | sort -k 2')"
    active='sha256sum < /etc/crowdsec/appsec-configs/nwu-custom.yaml'
    active1="$(x "$active")"
    x 'cp /etc/crowdsec/appsec-configs/nwu-custom.yaml /nwu-waf/custom.yaml && echo "# nwu-sample 2002" >> /nwu-waf/custom.yaml
      echo 2002 > /nwu-waf/.request.new && mv /nwu-waf/.request.new /nwu-waf/request' || bad "the WAF request could not be made"
    n=0
    while ! x 'grep -q "\"id\":\"2002\"" /nwu-waf/result.json && grep -qx 2002 /nwu-waf/processed' 2>/dev/null && [ "$n" -lt 30 ]; do
      n=$((n + 1)); sleep 1
    done
    eq "WAF request during an unfinished update" "$(x "yq -p=json -oy -r '.id + \" \" + .status' /nwu-waf/result.json" 2>/dev/null)" "2002 failed"
    x 'grep -q "hub update did not finish" /nwu-waf/result.json' || bad "the WAF request did not fail because of the unfinished update"
    sleep 2   # a SIGHUP sent in spite of that would be in the log by now
    eq "SIGHUPs for that WAF request" "$(($(hups) - hups1))" 0
    eq "active WAF config after that request" "$(x "$active")" "$active1"
    eq "backup after that request" "$(x 'cd /var/lib/crowdsec/data/nwu-hub-pending && find . -type f -exec sha256sum {} + | sort -k 2')" "$pending1"
    eq "marker after that request" "$(x "cat $MARKER" 2>&1)" "${BUILT}T06:07:08Z"

    # The next check does nothing but say so: an `ok` from before must not stay, and the marker and the backup have to.
    seed_result
    once
    eq "exit code of once with the marker of an earlier update" "$ONCE_RC" 1
    eq "result with that marker" "$(res .result)" failed
    check_result reload_failed false "$SEED_AT" "$SEED_DAY"
    eq "backup after that check" "$(x 'cd /var/lib/crowdsec/data/nwu-hub-pending && find . -type f -exec sha256sum {} + | sort -k 2')" "$pending1"
    eq "marker after that check" "$(x "cat $MARKER" 2>&1)" "${BUILT}T06:07:08Z"
    eq "SIGHUPs for that check" "$(($(hups) - hups1))" 0
    lock_free "a check that was refused"
  fi
  verdict snapshot_hook "one save and one commit in an update, none without changes and none for config_invalid; an unfinished rollback is reload_failed"
}

# slot_before <old|first> : crowdsec with the stand-in and a candidate in the sample. With `old` there is an earlier result
# and a snapshot of the present rules; with `first` there is neither. Sets what has to be there again in the end.
slot_before() {
  stub_snapshot && candidate_sample && before_failure || return 1
  if [ "$1" = old ]; then
    x '/bin/bash /nwu/nwu-hub-snapshot.sh save && /bin/bash /nwu/nwu-hub-snapshot.sh commit' || return 1
    ok0="$SEED_AT"; day0="$SEED_DAY"
  else
    x 'rm -f /nwu-waf/hub-update.json'
    ok0=null; day0="$BUILT"
  fi
  forget_calls
  snap0="$(snapshot)"
  # three files, or the word none
  eq "lines of the snapshot before the update" "$(echo "$snap0" | grep -c '  nwu-hub/') $(echo "$snap0" | grep -cx none)" \
    "$([ "$1" = old ] && echo "3 0" || echo "0 1")"
  cats0="$(catalogs)"
  result0="$(x 'cat /nwu-waf/hub-update.json' 2>/dev/null)"
  eq "new rule in the catalogs before the update" "$(new_rule_listed)" "0 0"
}
# as_before <when> : nothing of the candidate is left. The catalogs are compared without meta.json, whose generatedAt changes
# when they are generated again.
as_before() {
  serving
  same_state
  eq "appsec-virtual-patching $1" "$(item collections crowdsecurity/appsec-virtual-patching .local_version)" "$vp0"
  eq "snapshot $1" "$(snapshot)" "$snap0"
  eq "new rule in the catalogs $1" "$(new_rule_listed)" "0 0"
  eq "catalogs $1" "$(catalogs | grep -v '/meta\.json ')" "$(echo "$cats0" | grep -v '/meta\.json ')"
  eq "WAF status for the new rule's URI $1" "$(appsec /nwu-sample-probe)" 200
}

group_savefail() {
  slot_before old || return 1
  meta='cat /nwu-waf/catalog/meta.json'
  meta0="$(x "$meta" 2>&1)"
  x ": > $SAVE_FAILS"
  once
  eq "exit code of once" "$ONCE_RC" 1
  eq "calls" "$(saves)" "save updating,"
  check_failed reload_failed "$SEED_AT" "$SEED_DAY"
  if [ -z "$BAD" ]; then
    eq "SIGHUPs (one for the candidate, one for the rules put back)" "$(hups)" "$((hup0 + 2))"
    as_before "after the failure"
    eq "meta.json after the failure" "$(x "$meta" 2>&1)" "$meta0"
    docker restart "$C" >/dev/null
    as_before "after a restart"
    eq "meta.json after a restart" "$(x "$meta" 2>&1)" "$meta0"
    eq "result after a restart" "$(res .result)" failed
    eq "left after a restart" "$(left)" ""
  fi
  verdict save_fail_restores "failed/reload_failed, rules, snapshot and catalog as before, after a restart too"
}

# start_after <docker command> : starts $C again after a broken update; the start has to take the candidate back
start_after() {
  T0="$(date +%s)"
  docker "$1" "$C" >/dev/null
  serving
  T1="$(date +%s)"
  check_failed restarted "$ok0" "$day0"
  as_before "after the start"
}

# catalog_fault <test> <old|first> : the shared catalog cannot be written after `save`, because crs.tsv is a directory. `once`
# cannot publish the catalog of the old rules either then, so it leaves the rest to the next start, without the fault.
catalog_fault() {
  slot_before "$2" || return 1
  x 'cd /nwu-waf/catalog && mv crs.tsv /tmp/crs.tsv.kept && mkdir crs.tsv' || return 1
  once
  x 'test -d /nwu-waf/catalog/crs.tsv' || bad "crs.tsv is no directory any more"
  eq "exit code of once" "$ONCE_RC" 1
  # marker and backup have to stay here, but the result file is complete already
  eq "result" "$(res .result)" failed
  check_result reload_failed false "$ok0" "$day0"
  eq "calls" "$(saves)" "save updating,"
  eq "snapshot after the failure" "$(snapshot)" "$snap0"   # nwu-hub/ is the old one and there is no nwu-hub.next
  eq "marker after the failure" "$(x "cat $MARKER" 2>&1)" "${BUILT}T06:07:08Z"
  if [ -z "$BAD" ]; then
    x 'cd /nwu-waf/catalog && rm -rf crs.tsv && mv /tmp/crs.tsv.kept crs.tsv && test -f crs.tsv' || bad "the fault could not be removed"
    start_after restart
  fi
  verdict "$1" "not committed, and after the fault is gone the next start has the old rules, snapshot and catalog"
}

# paused_wrong : what is not as it has to be while `once` is paused after commit and before the marker goes; empty when all is
paused_wrong() {
  (
    BAD=""
    eq "marker" "$(x "cat $MARKER" 2>&1)" "${BUILT}T06:07:08Z"
    eq "calls" "$(saves)" "save updating,commit updating,"
    eq "end of appsec-virtual-patching in nwu-hub/" "$(snapshot_end)" "# sample version $SAMPLE_V"
    eq "nwu-hub.next" "$(snapshot | grep -x nwu-hub.next)" ""
    eq "new rule in the catalogs" "$(new_rule_listed)" "1 1"
    eq "result file" "$(x 'cat /nwu-waf/hub-update.json' 2>/dev/null)" "$result0"
    printf '%s' "$BAD"
  )
}
# killed_at_clearing <test> <old|first> : killed at the last moment at which the update can still be lost. The log line and the
# removal of the marker are too close together to hit, so `once` waits there (NWU_HUB_PAUSE_AT, for tests only). The kill
# counts only when the paused state was right; otherwise it just ends the wait.
killed_at_clearing() {
  slot_before "$2" || return 1
  docker exec -e NWU_HUB_PAUSE_AT=clearing "$C" /usr/bin/timeout 180 /bin/bash /nwu/nwu-hub-update.sh once 2>&1 \
    | while IFS= read -r line; do
        case "$line" in *'nwu-hub: paused at clearing'*)
          paused_wrong > "$LOGS/$GRP.paused" </dev/null
          docker kill "$C" </dev/null >/dev/null ;;
        esac
        printf '%s\n' "$line"
      done > "$LOGS/$GRP.once"
  ONCE_OUT="$(cat "$LOGS/$GRP.once")"
  if [ ! -e "$LOGS/$GRP.paused" ]; then
    bad "once did not pause at clearing (last line: $(echo "$ONCE_OUT" | tail -n 1))"
  else
    [ ! -s "$LOGS/$GRP.paused" ] || bad "while paused: $(cat "$LOGS/$GRP.paused")"
    eq "lines at the pause" "$(echo "$ONCE_OUT" | grep -E '^nwu-hub: (paused at )?clearing$' | tr '\n' ',')" \
      "nwu-hub: clearing,nwu-hub: paused at clearing,"
    eq "container after the kill" "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$C")" "exited 137"
    eq "marker after the kill" "$(dead_cat "$C" "$MARKER")" "${BUILT}T06:07:08Z"
  fi
  [ -n "$BAD" ] || start_after start
  verdict "$1" "killed after commit with the marker there, the next start has the old rules, snapshot and catalog"
}

group_catold() { catalog_fault candidate_never_survives_catalog_old old; }
group_catfirst() { catalog_fault candidate_never_survives_catalog_first first; }
group_killold() { killed_at_clearing candidate_never_survives_kill_old old; }
group_killfirst() { killed_at_clearing candidate_never_survives_kill_first first; }

# ---- runner ----

# run_group <group> : runs in a subshell, writes $LOGS/<group>.log and, last, $LOGS/<group>.done
run_group() {
  GRP="$1"   # the EXIT trap runs after this function, where $1 is an argument of the script
  C="nwui-e981-hut-$GRP-$$"
  trap 'diagnose; group_cleanup; : > "$LOGS/$GRP.done"' EXIT
  trap 'exit 143' INT TERM
  "group_$GRP" || echo "group $GRP stopped early"
}

single_image "$@"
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
