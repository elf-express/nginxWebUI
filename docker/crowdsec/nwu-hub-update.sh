#!/bin/bash
# Daily CrowdSec hub update (E-981). nwu-start.sh starts `run` in the background.
#   run            waits for LAPI, then runs `once` at every scheduled time
#   once           one update, see once(); exit 0 when it succeeded, with or without new rules
#   next <epoch>   prints the schedule for a LAPI that was ready at <epoch>: `startup <epoch|none>` and `daily <epoch>`
#   anything else  exit 2
# daily:   UTC 19:00 + slot minutes + 0-600 random seconds; today's when it is still ahead and nothing was checked since
#          19:00, else tomorrow's.
# startup: LAPI ready + 900 s + slot minutes, only when no check within the last 24 hours is known.
# Files in /nwu-waf (shared with nginxWebUI):
#   hub-slot         minutes (0-120) that keep primary and backup apart; anything else counts as 0
#   hub-update.json  result of the last check; checkedAt and rulesChangedAt are read here
# State before an update, in /var/lib/crowdsec/data/nwu-hub-pending (see backup):
#   updating         written last, with the content of /nwu/hub-built-at: the backup is complete and the live files may be
#                    changed. Without it the folder is an unfinished backup or a leftover, and nothing was changed.
#   hub/             copy of /etc/crowdsec/hub
#   links.txt        "<link path> <target>" for every link into the hub in the item type folders
#   data/            the data folder without crs, crowdsec.db* and nwu-hub*, links kept as links. A path that is not in here
#                    did not exist before the update.
#   linked/          for every link in data/, what it pointed to (file or folder), at the same relative path
# Tests only: NWU_HUB_NOW (epoch) and NWU_HUB_JITTER (0-600) replace the clock and the random seconds.
set -u
dir=/nwu-waf
lock=/var/run/nwu-reload.lock   # shared with the apply of nwu-waf-watch.sh
cfg=/etc/crowdsec/config.yaml
hub=/etc/crowdsec/hub
data=/var/lib/crowdsec/data
pending=$data/nwu-hub-pending
types="parsers postoverflows scenarios contexts appsec-configs appsec-rules collections"
reload_min="${NWU_WAF_RELOAD_MIN:-3}"
reload_max="${NWU_WAF_RELOAD_MAX:-60}"

log() { echo "nwu-hub: $*" >&2; }

CP=/bin/cp
TIMEOUT=/usr/bin/timeout
DD=/bin/dd
max_size=1048576
snapdir=""
work=""
SNAP=""
SNAP_WHY=""
trap 'rm -rf "$snapdir" "$work"' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# snap <file> : same function as in nwu-waf-watch.sh, see there for the reasons. 0 = $SNAP is a regular copy of <file>;
# 1 = nothing to read; 2 = a symlink; 3 = not a regular file, larger than 1 MiB or not copied ($SNAP_WHY says why).
# Not for use inside $(...): the private directory would be created in the subshell and never be removed.
snap() {
  if [ -z "$snapdir" ]; then
    snapdir="$(mktemp -d /tmp/nwu-snap.XXXXXX)" || { snapdir=""; log "mktemp failed, not reading $1"; return 1; }
    SNAP="$snapdir/copy"
  fi
  rm -f "$SNAP"
  SNAP_WHY=""
  if [ -L "$1" ]; then SNAP_WHY="a symlink"; return 2; fi
  [ -e "$1" ] || return 1
  if [ ! -f "$1" ]; then SNAP_WHY="not a regular file"; return 3; fi
  # ulimit -f (1024-byte blocks) caps the copy a little above 1 MiB, so a device swapped in at the last moment cannot fill /tmp
  if ! ( ulimit -f 1025; exec "$TIMEOUT" 10 "$CP" -P -- "$1" "$SNAP" ) 2>/dev/null; then
    rm -f "$SNAP"
    SNAP_WHY="not a regular file (or larger than 1 MiB)"
    return 3
  fi
  if [ -L "$SNAP" ]; then rm -f "$SNAP"; SNAP_WHY="a symlink"; return 2; fi
  if [ ! -f "$SNAP" ]; then rm -f "$SNAP"; SNAP_WHY="not a regular file"; return 3; fi
  if [ "$(wc -c < "$SNAP")" -gt "$max_size" ]; then rm -f "$SNAP"; SNAP_WHY="not a regular file (larger than 1 MiB)"; return 3; fi
  return 0
}

# put <dest>, appsec_up, reloaded <pid> : same functions as in nwu-waf-watch.sh, see there for the reasons
put() {
  local t
  t="$(mktemp -u "$(dirname "$1")/.nwu.XXXXXX")" || return 1
  if ( umask 022; "$TIMEOUT" 10 "$DD" of="$t" conv=excl oflag=nofollow status=none ) && [ -f "$t" ] && [ ! -L "$t" ] && mv -f "$t" "$1"; then
    if [ -L "$1" ] || [ ! -f "$1" ]; then
      rm -f "$1"
      log "$1 was swapped while being written, removed"
      return 1
    fi
    return 0
  fi
  rm -f "$t"
  return 1
}

appsec_up() {
  local port
  port="$(yq '.listen_addr // ""' /etc/crowdsec/acquis.d/appsec.yaml 2>/dev/null)"
  port="${port##*:}"
  case "$port" in ''|*[!0-9]*) port=7422 ;; esac
  "$TIMEOUT" 2 bash -c "exec 3<>/dev/tcp/127.0.0.1/$port" 2>/dev/null
}

reloaded() {
  local i=0
  sleep "$reload_min"
  while [ "$i" -lt "$reload_max" ]; do
    kill -0 "$1" 2>/dev/null || return 1
    if cscli lapi status >/dev/null 2>&1 && appsec_up; then
      kill -0 "$1" 2>/dev/null && return 0
      return 1
    fi
    i=$((i + 1))
    sleep 1
  done
  return 1
}

now() { echo "${NWU_HUB_NOW:-$(date +%s)}"; }

# read_slot : sets SLOT to the minutes in hub-slot, 0 when it is missing or invalid
read_slot() {
  local s
  SLOT=0
  if snap "$dir/hub-slot"; then
    s="$(cat "$SNAP")"
    rm -f "$SNAP"
    if [[ "$s" =~ ^[0-9]{1,3}$ ]] && [ "$((10#$s))" -le 120 ]; then SLOT=$((10#$s)); fi
  elif [ -n "$SNAP_WHY" ]; then
    log "hub-slot is $SNAP_WHY, using 0"
  fi
}

# read_checked <now> : sets CHECKED to the epoch of checkedAt in hub-update.json, 0 when it is unknown or in the future
read_checked() {
  local at
  CHECKED=0
  if snap "$dir/hub-update.json"; then
    at="$(yq -p=json -oy -r '.checkedAt // ""' "$SNAP" 2>/dev/null)"
    rm -f "$SNAP"
    if [[ "$at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
      CHECKED="$(date -u -d "$at" +%s 2>/dev/null)" || CHECKED=0
    fi
    if [ "$CHECKED" -gt "$1" ]; then CHECKED=0; fi
  elif [ -n "$SNAP_WHY" ]; then
    log "hub-update.json is $SNAP_WHY, ignored"
  fi
}

# Time the last `once` of this process ended. It counts as a check even when `once` left no result file, so a
# failing `once` is not repeated before the next scheduled time.
last_try=0

# schedule <epoch LAPI was ready> : sets STARTUP (epoch or none) and DAILY
schedule() {
  local t base
  t="$(now)"
  read_slot
  read_checked "$t"
  if [ "$last_try" -gt "$CHECKED" ] && [ "$last_try" -le "$t" ]; then CHECKED=$last_try; fi

  STARTUP=none
  if [ $((t - CHECKED)) -gt 86400 ]; then STARTUP=$(($1 + 900 + SLOT * 60)); fi

  base=$((t - t % 86400 + 19 * 3600))
  DAILY=$((base + SLOT * 60 + ${NWU_HUB_JITTER:-$((RANDOM % 601))}))
  if [ "$DAILY" -le "$t" ] || [ "$CHECKED" -ge "$base" ]; then DAILY=$((DAILY + 86400)); fi
}

# last_lines <text> : its last 2 non-empty lines on one line, for the log
last_lines() { printf '%s\n' "$1" | grep -v '^[[:space:]]*$' | tail -n 2 | tr '\n' ' '; }

# run_cscli <argument>... : cscli with its output logged only when it fails
run_cscli() {
  local out
  out="$(cscli "$@" 2>&1)" && return 0
  log "cscli $* failed: $(last_lines "$out")"
  return 1
}

# list_links : "<link path> <target>" for every link into the hub in the item type folders
list_links() {
  local t l target
  for t in $types; do
    if [ -d "/etc/crowdsec/$t" ]; then find "/etc/crowdsec/$t" -type l; fi
  done | sort | while read -r l; do
    target="$(readlink "$l")"
    case "$target" in "$hub"/*) echo "$l $target" ;; esac
  done
}

# installed_state : the links of the installed items and the hash of every file they point to
installed_state() {
  list_links
  list_links | cut -d ' ' -f 2 | xargs -r sha256sum 2>/dev/null
}

# backup_data : the whole data folder except CRS, the database and our own folders. Which data files an upgrade writes is
# only known once the new items are downloaded, so nothing is left out. cscli replaces a data file by a rename: a link becomes
# a file and its target stays, but below a linked folder it writes into the target, hence linked/.
backup_data() {
  local e p
  for e in "$data"/* "$data"/.[!.]*; do
    case "${e##*/}" in crs|crowdsec.db*|nwu-hub*) continue ;; esac
    if [ -e "$e" ] || [ -L "$e" ]; then "$CP" -a -- "$e" "$pending/data/" || return 1; fi
  done
  ( cd "$pending/data" && find . -type l ) > "$work/data-links" || return 1
  while read -r p; do
    [ -e "$data/$p" ] || continue   # dangling, there is no content
    mkdir -p "$pending/linked/$(dirname "$p")" && "$CP" -aL -- "$data/$p" "$pending/linked/$p" || return 1
  done < "$work/data-links"
}

# backup : stores the state before the update in $pending. The marker comes last and only after a sync, so a kill or a power
# loss leaves either no marker or a complete backup.
backup() {
  rm -rf "$pending" && mkdir -p "$pending/hub" "$pending/data" "$pending/linked" || return 1
  "$CP" -a -- "$hub/." "$pending/hub/" || return 1
  list_links > "$pending/links.txt" && [ -s "$pending/links.txt" ] || return 1
  backup_data || return 1
  sync -f "$pending" || return 1
  put "$pending/updating" < /nwu/hub-built-at && sync -f "$pending"
}

# clear_pending : the marker goes first, a backup without it is never used
clear_pending() { rm -f "$pending/updating" && rm -rf "$pending"; }

# read_graph : writes "<collection> <type> <item>... <type> <item>..." per collection of the hub index to $work/graph
read_graph() {
  yq -p=json -oy -r '.collections | to_entries | .[] | .key
    + " parsers " + ((.value.parsers // []) | join(" "))
    + " postoverflows " + ((.value.postoverflows // []) | join(" "))
    + " scenarios " + ((.value.scenarios // []) | join(" "))
    + " contexts " + ((.value.contexts // []) | join(" "))
    + " appsec-configs " + ((.value."appsec-configs" // []) | join(" "))
    + " appsec-rules " + ((.value."appsec-rules" // []) | join(" "))
    + " collections " + ((.value.collections // []) | join(" "))' "$hub/.index.json" > "$work/graph" \
    && [ -s "$work/graph" ]
}

# expand <type> <name> : "<type>:<name>" of the item and of everything it depends on, directly or not (names contain a
# slash, types do not)
expand() {
  awk -v start="$1:$2" '
    { for (i = 2; i <= NF; i++) if ($i ~ /\//) deps[$1] = deps[$1] " " type ":" $i; else type = $i }
    END {
      n = 1; todo[1] = start; seen[start] = 1
      for (i = 1; i <= n; i++) {
        print todo[i]
        if (todo[i] !~ /^collections:/) continue
        c = split(deps[substr(todo[i], 13)], d, " ")
        for (j = 1; j <= c; j++) if (!(d[j] in seen)) { seen[d[j]] = 1; todo[++n] = d[j] }
      }
    }' "$work/graph"
}

# upgrade_items : upgrades the items of hub-items.txt one by one, without those that depend on CRS in the new index
upgrade_items() {
  local type name
  read_graph || { log "cannot read the hub index"; return 1; }
  : > "$work/upgraded"
  while read -r type name; do
    expand "$type" "$name" > "$work/closure" && [ -s "$work/closure" ] || { log "cannot expand $name"; return 1; }
    if grep -qxE '(appsec-rules|appsec-configs):crowdsecurity/crs' "$work/closure"; then
      log "skip $name (depends on crowdsecurity/crs)"
      continue
    fi
    run_cscli "$type" upgrade "$name" < /dev/null || return 1
    cat "$work/closure" >> "$work/upgraded"
  done < /nwu/hub-items.txt
  all_current
}

# all_current : cscli exits 0 when it skipped a modified item or refused a file with a wrong hash, so check that nothing
# that was to be upgraded is still outdated or tainted
all_current() {
  local t left
  [ -s "$work/upgraded" ] || return 0
  cscli hub list -o json > "$work/list.json" 2>/dev/null || { log "cscli hub list failed"; return 1; }
  for t in $types; do
    t="$t" yq -p=json -oy -r '(.[strenv(t)] // []) | .[] | strenv(t) + ":" + .name + " " + .status' "$work/list.json" || return 1
  done > "$work/list"
  grep -q '^collections:' "$work/list" || { log "cscli hub list shows no collection"; return 1; }
  left="$(grep -E ' .*(update-available|tainted)' "$work/list" | cut -d ' ' -f 1 | grep -xFf "$work/upgraded" | tr '\n' ' ')"
  [ -z "$left" ] && return 0
  log "not upgraded: $left"
  return 1
}

# reload : makes crowdsec use the new rules once its config test accepts them
reload() {
  local out pid
  if ! out="$(crowdsec -c "$cfg" -t 2>&1)"; then
    log "config test failed: $(last_lines "$out")"
    return 1
  fi
  pid="$(pgrep -o -x crowdsec)"
  [ -n "$pid" ] || { log "crowdsec process not found"; return 1; }
  log "reloading"
  kill -HUP "$pid"
  reloaded "$pid" && return 0
  log "crowdsec did not come back within ${reload_max}s after the reload"
  return 1
}

# read_rules_day : sets RULES_DAY to rulesChangedAt in hub-update.json, or to the day the image was built when it is unknown
read_rules_day() {
  RULES_DAY=""
  if snap "$dir/hub-update.json"; then
    RULES_DAY="$(yq -p=json -oy -r '.rulesChangedAt // ""' "$SNAP" 2>/dev/null)"
    rm -f "$SNAP"
  elif [ -n "$SNAP_WHY" ]; then
    log "hub-update.json is $SNAP_WHY, ignored"
  fi
  [[ "$RULES_DAY" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || RULES_DAY="$(cut -c 1-10 /nwu/hub-built-at)"
}

# write_ok <true|false> : the result file of a successful check; the argument is `changed`
write_ok() {
  local at json
  if [ ! -d "$dir" ]; then log "no $dir, the result is not written"; return 0; fi
  read_rules_day
  at="$(date -u -d "@$(now)" +%Y-%m-%dT%H:%M:%SZ)"
  if [ "$1" = true ]; then RULES_DAY="${at%%T*}"; fi
  json="$(AT="$at" CHANGED="$1" DAY="$RULES_DAY" yq -n -o=json -I=0 '.checkedAt = strenv(AT) | .result = "ok" | .reason = ""
    | .changed = env(CHANGED) | .lastSuccessAt = strenv(AT) | .rulesChangedAt = strenv(DAY)')" \
    && printf '%s\n' "$json" | put "$dir/hub-update.json" && return 0
  log "could not write hub-update.json"
  return 1
}

# once : backup, new index, upgrade, reload when an installed item changed, result file. The lock is on fd 9, which is open
# only while this function runs, and everything it starts ends before it does. After a failure the marker and the backup
# stay, and no further update starts while the marker is there: its backup would be made from half-updated files.
once() {
  local changed=false
  flock 9 || { log "could not lock $lock"; return 1; }
  if [ -e "$pending/updating" ]; then log "an earlier update did not finish, not starting another one"; return 1; fi
  work="$(mktemp -d /tmp/nwu-hub.XXXXXX)" || { work=""; log "mktemp failed"; return 1; }
  if ! backup; then
    clear_pending
    log "backup failed, nothing was changed"
    return 1
  fi
  installed_state > "$work/before"
  run_cscli hub update || return 1
  upgrade_items || return 1
  installed_state > "$work/after"
  if ! cmp -s "$work/before" "$work/after"; then
    changed=true
    reload || return 1
  fi
  clear_pending || { log "could not remove $pending"; return 1; }
  write_ok "$changed" || return 1
  log "update done, changed: $changed"
} 9>"$lock"

run() {
  local ready at delay
  until cscli lapi status >/dev/null 2>&1; do sleep 2; done
  ready="$(now)"
  while :; do
    schedule "$ready"
    at=$DAILY
    if [ "$STARTUP" != none ] && [ "$STARTUP" -lt "$at" ]; then at=$STARTUP; fi
    log "next update at $(date -u -d "@$at" +%Y-%m-%dT%H:%M:%SZ)"
    delay=$((at - $(now)))
    if [ "$delay" -gt 0 ]; then sleep "$delay"; fi
    /bin/bash "$0" once || log "update ended with exit code $?"
    last_try="$(now)"
  done
}

usage() {
  echo "usage: nwu-hub-update.sh run | once | next <epoch>" >&2
  exit 2
}

case "${1:-}" in
  run) run ;;
  once) once ;;
  next)
    [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || usage
    schedule "$2"
    printf 'startup %s\ndaily %s\n' "$STARTUP" "$DAILY"
    ;;
  *) usage ;;
esac
