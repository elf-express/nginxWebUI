#!/bin/bash
# Daily CrowdSec hub update (E-981). nwu-start.sh starts `run` in the background.
#   run            waits for LAPI, then runs `once` at every scheduled time
#   next <epoch>   prints the schedule for a LAPI that was ready at <epoch>: `startup <epoch|none>` and `daily <epoch>`
#   anything else  exit 2
# daily:   UTC 19:00 + slot minutes + 0-600 random seconds; today's when it is still ahead and nothing was checked since
#          19:00, else tomorrow's.
# startup: LAPI ready + 900 s + slot minutes, only when no check within the last 24 hours is known.
# Files in /nwu-waf (shared with nginxWebUI):
#   hub-slot         minutes (0-120) that keep primary and backup apart; anything else counts as 0
#   hub-update.json  result of the last check; its checkedAt is read here
# Tests only: NWU_HUB_NOW (epoch) and NWU_HUB_JITTER (0-600) replace the clock and the random seconds.
set -u
dir=/nwu-waf

log() { echo "nwu-hub: $*" >&2; }

CP=/bin/cp
TIMEOUT=/usr/bin/timeout
max_size=1048576
snapdir=""
SNAP=""
SNAP_WHY=""
trap 'rm -rf "$snapdir"' EXIT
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
  echo "usage: nwu-hub-update.sh run | next <epoch>" >&2
  exit 2
}

case "${1:-}" in
  run) run ;;
  next)
    [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || usage
    schedule "$2"
    printf 'startup %s\ndaily %s\n' "$STARTUP" "$DAILY"
    ;;
  *) usage ;;
esac
