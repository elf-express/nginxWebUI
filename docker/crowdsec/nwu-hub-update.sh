#!/bin/bash
# Daily CrowdSec hub update (E-981). nwu-start.sh starts `run` in the background.
#   run            waits for LAPI, then runs `once` at every scheduled time
#   once           one update, see once(); exit 0 when it succeeded, with or without new rules
#   recover        undoes an update that did not finish, see recover(); nwu-start.sh runs it before crowdsec starts, which it
#                  must not do unless this exits 0
#   next <epoch>   prints the schedule for a LAPI that was ready at <epoch>: `startup <epoch|none>` and `daily <epoch>`
#   anything else  exit 2
# daily:   UTC 19:00 + slot minutes + 0-600 random seconds; today's when it is still ahead and nothing was checked since
#          19:00, else tomorrow's.
# startup: LAPI ready + 900 s + slot minutes, only when no check within the last 24 hours is known.
# Files in /nwu-waf (shared with nginxWebUI):
#   hub-slot         minutes (0-120) that keep primary and backup apart; anything else counts as 0
#   hub-update.json  result of the last check; checkedAt, lastSuccessAt and rulesChangedAt are read here
#   catalog/         rule catalog (nwu-waf-catalog.sh), written again after new rules are loaded and after a rollback, see
#                    share_catalog. /nwu/catalog is the container's own copy, from which nwu-start.sh fills it at every start.
# The rules that were loaded successfully are also kept in /var/lib/crowdsec/data/nwu-hub, for a new container. Only
# nwu-hub-snapshot.sh (E-986, skipped when the image does not have it) writes there: `save` makes nwu-hub.next, `commit` puts it
# in place, `discard` deletes it. All three run while the marker is there, so a rollback can put the earlier nwu-hub back.
# State before an update, in /var/lib/crowdsec/data/nwu-hub-pending (see backup):
#   updating         written last, with the content of /nwu/hub-built-at: the backup is complete and the live files may be
#                    changed. Without it the folder is an unfinished backup or a leftover, and nothing was changed.
#   hub/             copy of /etc/crowdsec/hub
#   links.txt        "<link path> <target>" for every link into the hub in the item type folders
#   data/            the data folder without crs, crowdsec.db* and nwu-hub*, links kept as links. A path that is not in here
#                    did not exist before the update.
#   linked/          for every link in data/, what it pointed to (file or folder), at the same relative path
#   slot             copy of the folder nwu-hub, or a file with the word none when there was no such folder
#   files.txt        hash or link target of everything above, to tell a complete backup from a damaged one
#   data-names.txt   the data files that new or changed hub items name, without CRS. Written while the update runs and again
#                    before the hub is put back, because only the new items tell which data files came with them.
# Tests only: NWU_HUB_NOW (epoch) and NWU_HUB_JITTER (0-600) replace the clock and the random seconds;
# NWU_HUB_FAIL_AT=recover-links makes `recover` fail after the hub folder and before the links are put back;
# NWU_HUB_PAUSE_AT=clearing makes `once` wait for ever right before a successful update removes the marker;
# NWU_HUB_CSCLI_MAX replaces cscli_max.
set -u
export LC_ALL=C   # one sort order everywhere, the lists are compared
dir=/nwu-waf
lock=/var/run/nwu-reload.lock   # shared with the apply of nwu-waf-watch.sh
cfg=/etc/crowdsec/config.yaml
hub=/etc/crowdsec/hub
data=/var/lib/crowdsec/data
pending=$data/nwu-hub-pending
slot=$data/nwu-hub                       # the last successful snapshot
staging=/staging/var/lib/crowdsec/data   # the data files of the image; /docker_start.sh links them into $data
hub_image=/nwu/hub-image                 # hub/ and links.txt of the image, when it has them (E-986)
snapshot=/nwu/nwu-hub-snapshot.sh        # E-986, when the image has it
catalog=/nwu/catalog
catalog_files="vpatch.json crs.tsv meta.json"   # meta.json last: nginxWebUI reads the others when its generatedAt is newer
types="parsers postoverflows scenarios contexts appsec-configs appsec-rules collections"
reload_min="${NWU_WAF_RELOAD_MIN:-3}"
reload_max="${NWU_WAF_RELOAD_MAX:-60}"
# Seconds for one cscli call that uses the network. cscli ends a download after 10 minutes by itself, but not the question for
# the latest version it asks first; the longest upgrade has two larger files (GeoLite2), so 30 minutes only end what hangs.
cscli_max="${NWU_HUB_CSCLI_MAX:-1800}"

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

# run_cscli <argument>... : cscli with its output logged only when it fails. One that hangs is ended after $cscli_max seconds,
# 10 s later with SIGKILL: it has the lock, and it must not change the hub any more once the rollback starts.
run_cscli() {
  local out rc
  out="$("$TIMEOUT" -k 10 "$cscli_max" cscli "$@" 2>&1)"
  rc=$?
  case $rc in
    0) return 0 ;;
    124|137) log "cscli $* did not finish within $cscli_max s or was killed: $(last_lines "$out")" ;;
    *) log "cscli $* failed: $(last_lines "$out")" ;;
  esac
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

# list_tree <folder> [path...] : one line for every file (hash) and link (target) in it, or in those paths of it
list_tree() {
  local top="$1" l
  shift
  (
    cd "$top" || exit 1
    find "${@:-.}" -type f -exec sha256sum {} +
    find "${@:-.}" -type l | while read -r l; do echo "link $l -> $(readlink "$l")"; done
  ) 2>/dev/null | sort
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

# backup_slot : the snapshot of the last successful update, or the fact that there is none
backup_slot() {
  if [ -d "$slot" ] && [ ! -L "$slot" ]; then "$CP" -a -- "$slot" "$pending/slot"; return; fi
  if [ -e "$slot" ] || [ -L "$slot" ]; then log "$slot is not a folder"; return 1; fi
  echo none > "$pending/slot"
}

# list_backup : list_tree of everything files.txt covers
list_backup() { list_tree "$pending" hub data linked slot links.txt; }

# backup : stores the state before the update in $pending. The marker comes last and only after a sync, so a kill or a power
# loss leaves either no marker or a complete backup.
backup() {
  rm -rf "$pending" && mkdir -p "$pending/hub" "$pending/data" "$pending/linked" || return 1
  "$CP" -a -- "$hub/." "$pending/hub/" || return 1
  list_links > "$pending/links.txt" && [ -s "$pending/links.txt" ] || return 1
  backup_data && backup_slot || return 1
  list_backup > "$pending/files.txt" && [ -s "$pending/files.txt" ] || return 1
  sync -f "$pending" || return 1
  put "$pending/updating" < /nwu/hub-built-at && sync -f "$pending"
}

# sync_rules : the installed rules are on the disk. Without that a power loss could leave neither them nor the backup.
sync_rules() {
  sync -f "$hub" && sync -f "$data" && return 0
  log "could not write everything to the disk"
  return 1
}

# clear_pending : the marker goes first, a backup without it is never used
clear_pending() { rm -f "$pending/updating" && rm -rf "$pending"; }

# check_backup : the backup is all there and unchanged. Looks only, so a damaged backup stays as it is.
check_backup() {
  local d
  for d in hub data linked; do
    [ -d "$pending/$d" ] || { log "the backup is incomplete, $d/ is missing"; return 1; }
  done
  for d in links.txt files.txt; do
    [ -s "$pending/$d" ] || { log "the backup is incomplete, $d is missing"; return 1; }
  done
  if [ ! -d "$pending/slot" ] && [ "$(cat "$pending/slot" 2>/dev/null)" != none ]; then
    log "the backup is incomplete, slot is missing"
    return 1
  fi
  list_backup | cmp -s - "$pending/files.txt" && return 0
  log "the backup is damaged, it does not match its files.txt"
  return 1
}

# data_names : reads paths of hub items and prints the data files they name. CRS, the database, our own folders and names that
# are not a plain relative path are left out. 1 = an item could not be read, the names of the others are printed all the same;
# 3 = $work cannot be written.
data_names() {
  local f rc=0
  cat > "$work/items" || return 3
  [ -s "$work/items" ] || return 0
  if ! tr '\n' '\0' < "$work/items" | xargs -0 yq -N -p=yaml -oy -r '.data[].dest_file' > "$work/names" 2>/dev/null; then
    # one of them cannot be read: take them one by one, so that the others still count
    : > "$work/names" || return 3
    while read -r f; do
      yq -N -p=yaml -oy -r '.data[].dest_file' "$f" >> "$work/names" 2>/dev/null < /dev/null \
        || { log "cannot read $f, its data files are not known"; rc=1; }
    done < "$work/items"
  fi
  while read -r f; do
    case "/$f/" in
      */../*|*/./*|*//*|/null/|/crs/*|/crowdsec.db*|/nwu-hub*) ;;
      *) echo "$f" ;;
    esac
  done < "$work/names" | sort -u || return 3
  return "$rc"
}

# save_names : adds the data files of all hub items that differ from the backup to data-names.txt. Names are only added, so it
# can run at any time: once the hub is put back nothing differs any more and the list stays what it was. 1 = it failed;
# 2 = the list is saved, but one of the items could not be read.
save_names() {
  local rc=0
  list_tree "$pending/hub" > "$work/hub-backup" && list_tree "$hub" > "$work/hub-now" || return 1
  [ -s "$work/hub-backup" ] || return 1
  comm -13 "$work/hub-backup" "$work/hub-now" | sed -n "s|^[0-9a-f]\{64\}  \./\(.*\.ya\{0,1\}ml\)\$|$hub/\1|p" \
    | data_names > "$work/names-new"
  case $? in 0) ;; 1) rc=2 ;; *) return 1 ;; esac
  if [ -f "$pending/data-names.txt" ]; then cat "$pending/data-names.txt" >> "$work/names-new" || return 1; fi
  sort -u "$work/names-new" > "$work/names-all" || return 1
  if [ -s "$work/names-all" ] && ! cmp -s "$work/names-all" "$pending/data-names.txt"; then
    put "$pending/data-names.txt" < "$work/names-all" && sync -f "$pending" || return 1
  fi
  return "$rc"
}

# What the rules are put back from: `backup`, or `image` when the backup was made by another image
FROM=backup

# wanted <data file> : what it has to be again. 1 = it was not there; else $SRC has its content (empty: unknown, not compared),
# $LINK is its target when it was a link, and $ABOVE is the linked folder it was in, if any.
wanted() {
  local rest="$1"
  SRC="" LINK="" ABOVE=""
  if [ "$FROM" = image ] && [ -f "$staging/$1" ]; then
    SRC="$staging/$1"
    case "$1" in */*) ;; *) LINK="$staging/$1" ;; esac
    return 0
  fi
  # A path through a linked folder would lead out of the backup, to the live file
  while [ "$rest" != "${rest#*/}" ]; do
    rest="${rest#*/}"
    ABOVE="${1%"/$rest"}"
    if [ -L "$pending/data/$ABOVE" ]; then
      if [ "$FROM" = image ] && [ ! -e "$data/$ABOVE" ]; then return 1; fi   # a folder this image does not have
      [ -f "$pending/linked/$1" ] || return 1
      SRC="$pending/linked/$1"
      return 0
    fi
  done
  ABOVE=""
  if [ -L "$pending/data/$1" ]; then
    LINK="$(readlink "$pending/data/$1")"
    if [ -f "$pending/linked/$1" ]; then SRC="$pending/linked/$1"; fi
    # the target belongs to the other image; without it the link dangles, as after any change of the image
    if [ "$FROM" = image ] && [[ "$LINK" = /* ]] && [ ! -e "$LINK" ]; then SRC=""; fi
    return 0
  fi
  [ -e "$pending/data/$1" ] || return 1
  SRC="$pending/data/$1"
}

# is_new <data file> : an item of the update names it, so when it was not there before, the update has made it
is_new() { [ -f "$pending/data-names.txt" ] && grep -qxF -e "$1" "$pending/data-names.txt"; }

# same_data <data file> : it is what it was, in form and content. One that was not there and that no new item names is
# somebody else's, whatever it is.
same_data() {
  local live="$data/$1"
  if ! wanted "$1"; then
    is_new "$1" || return 0
    [ ! -e "$live" ] && [ ! -L "$live" ]
    return
  fi
  if [ -n "$ABOVE" ] && [ "$(readlink "$data/$ABOVE")" != "$(readlink "$pending/data/$ABOVE")" ]; then return 1; fi
  if [ -n "$LINK" ]; then
    [ -L "$live" ] && [ "$(readlink "$live")" = "$LINK" ] || return 1
  elif [ -z "$ABOVE" ] && [ -L "$live" ]; then
    return 1
  fi
  [ -z "$SRC" ] || cmp -s "$SRC" "$live"
}

# put_data <data file> : makes it what it was. A link is replaced, never written through.
put_data() {
  local live="$data/$1" d="$1"
  same_data "$1" && return 0
  if ! wanted "$1"; then
    rm -f -- "$live" || return 1
    # folders that came with it, when they are empty
    while [ "$d" != "${d%/*}" ]; do
      d="${d%/*}"
      if [ -e "$pending/data/$d" ] || [ -L "$pending/data/$d" ]; then break; fi
      rmdir "$data/$d" 2>/dev/null || break
    done
    return 0
  fi
  mkdir -p "$(dirname "$live")" || return 1
  if [ -n "$LINK" ]; then
    ln -sfT -- "$LINK" "$live"
  else
    rm -rf "$pending/tmp" && "$CP" -a -- "$SRC" "$pending/tmp" && mv -fT -- "$pending/tmp" "$live"
  fi
}

# drop_downloads : cscli downloads <data file> as <data file>.<digits>.download; removes what a kill has left of the update's
drop_downloads() {
  local name f n
  [ -f "$pending/data-names.txt" ] || return 0
  while read -r name; do
    for f in "$data/$name".*.download; do
      n="${f#"$data/$name."}"
      n="${n%.download}"
      case "$n" in ''|*[!0-9]*) continue ;; esac
      if [ -L "$f" ] || [ ! -f "$f" ] || wanted "$name.$n.download"; then continue; fi
      rm -f -- "$f" || return 1
    done
  done < "$pending/data-names.txt"
}

# put_links : the links into the hub are those of $work/links again; other files and links are not touched
put_links() {
  local l target
  list_links | sort -u > "$work/links-now" || return 1
  comm -13 "$work/links" "$work/links-now" | while read -r l target; do rm -f -- "$l" || exit 1; done || return 1
  comm -23 "$work/links" "$work/links-now" | while read -r l target; do
    if [ -e "$l" ] && [ ! -L "$l" ]; then log "$l is not a link any more"; exit 1; fi
    mkdir -p "$(dirname "$l")" && ln -sfT -- "$target" "$l" || exit 1
  done
}

# check_rules <folder with hub/> : every hub file, link and data file is what it has to be
check_rules() {
  local p
  list_tree "$1/hub" > "$work/hub-want" && list_tree "$hub" > "$work/hub-now" || return 1
  if [ ! -s "$work/hub-want" ] || ! cmp -s "$work/hub-want" "$work/hub-now"; then log "$hub is not what it was"; return 1; fi
  list_links | sort -u | cmp -s - "$work/links" || { log "the links to the hub items are not what they were"; return 1; }
  while read -r p; do
    same_data "$p" || { log "$data/$p is not what it was"; return 1; }
  done < "$work/files"
}

# put_back [step to fail at] : hub, links and data files as they were before the update (or those of the image, see $FROM),
# checked afterwards. Only what differs is written, and every step can be repeated, so after a kill it is simply run again.
# The marker and the backup stay, removing them is up to the caller, after put_back_rest. The caller also runs
# `snapshot_step discard` first: a nwu-hub.next that has filled the disk would leave no room to put anything back.
put_back() {
  local src="$pending" out p
  check_backup || return 1
  if [ "$FROM" = image ]; then src="$hub_image"; fi
  # first, they may fill the disk; again below, for the names that are only added now
  drop_downloads || { log "could not remove an unfinished download in $data"; return 1; }
  if [ -z "$work" ]; then   # in `recover`; only now, for the same reason
    work="$(mktemp -d /tmp/nwu-hub.XXXXXX)" || { work=""; log "mktemp failed"; return 1; }
  fi
  # An unreadable item of the update must not block its own removal, and cscli cannot have downloaded data files for it: it takes
  # their names from the same file. One of the backup means that the old data files cannot be checked.
  save_names
  [ $? -ne 1 ] || { log "could not list the data files of the update"; return 1; }
  sort -u "$src/links.txt" > "$work/links" && [ -s "$work/links" ] || return 1
  # everything cscli may have written: the data files of the old items and those of the new ones
  find "$src/hub" "$pending/hub" -type f \( -name '*.yaml' -o -name '*.yml' \) | data_names > "$work/files-old" \
    || { log "could not list the data files of the previous rules"; return 1; }
  if [ -f "$pending/data-names.txt" ]; then cat "$pending/data-names.txt" >> "$work/files-old" || return 1; fi
  sort -u "$work/files-old" > "$work/files" || return 1

  if ! out="$(rsync -a --checksum --delete "$src/hub/" "$hub/" 2>&1)"; then
    log "could not put back $hub: $(last_lines "$out")"
    return 1
  fi
  if [ "${1:-}" = recover-links ]; then log "failing at recover-links"; return 1; fi
  put_links || { log "could not put back the links to the hub items"; return 1; }
  drop_downloads || { log "could not remove an unfinished download in $data"; return 1; }
  while read -r p; do
    put_data "$p" || { log "could not put back $data/$p"; return 1; }
  done < "$work/files"
  check_rules "$src"
}

# snapshot_step <save|commit|discard> : runs nwu-hub-snapshot.sh, if there is one
snapshot_step() {
  [ -e "$snapshot" ] || return 0
  /bin/bash "$snapshot" "$1" 9>&- && return 0
  log "nwu-hub-snapshot.sh $1 failed"
  return 1
}

# put_slot : the snapshot is the one from before the update again, or gone when there was none
put_slot() {
  local out
  if [ ! -d "$pending/slot" ]; then
    rm -rf -- "$slot" && [ ! -e "$slot" ] && [ ! -L "$slot" ]
    return
  fi
  if [ -L "$slot" ] || [ ! -d "$slot" ]; then rm -f -- "$slot" || return 1; fi
  if ! out="$(rsync -a --checksum --delete "$pending/slot/" "$slot/" 2>&1)"; then log "rsync: $(last_lines "$out")"; return 1; fi
  list_tree "$pending/slot" > "$work/slot-want"
  list_tree "$slot" | cmp -s - "$work/slot-want"
}

# make_catalog : writes the catalog of the installed rules to $work/catalog. Needs neither crowdsec nor LAPI.
make_catalog() {
  local out f
  rm -rf "$work/catalog"
  if ! out="$(/bin/sh /nwu/nwu-waf-catalog.sh "$work/catalog" 2>&1)"; then
    log "could not make the rule catalog: $(last_lines "$out")"
    return 1
  fi
  for f in $catalog_files; do
    [ -s "$work/catalog/$f" ] || { log "the rule catalog has no $f"; return 1; }
  done
}

# share_catalog <folder> : publishes the catalog in that folder in /nwu-waf, the same way as nwu-start.sh, and checks it. Not
# `put`, whose mv would move the file into a folder that has the name of the destination. Anything but a folder in the place
# of catalog/ is removed, a folder never is.
share_catalog() {
  local f t to="$dir/catalog"
  [ -d "$dir" ] || return 0
  if [ -L "$to" ] || [ ! -d "$to" ]; then rm -f "$to" || return 1; fi
  mkdir -p "$to" || return 1
  for f in $catalog_files; do
    t="$(mktemp -u "$to/.nwu.XXXXXX")" || return 1
    if ( umask 022; "$TIMEOUT" 10 "$DD" if="$1/$f" of="$t" conv=excl oflag=nofollow status=none ) \
      && [ -f "$t" ] && [ ! -L "$t" ] && mv -fT "$t" "$to/$f"; then continue; fi
    rm -f "$t"
    log "could not write $to/$f"
    return 1
  done
  for f in $catalog_files; do
    if snap "$to/$f" && cmp -s "$SNAP" "$1/$f"; then rm -f "$SNAP"; continue; fi
    log "$to/$f is not what was written"
    return 1
  done
}

# keep_catalog : $work/catalog replaces /nwu/catalog. A kill in between leaves it without meta.json, so it is never taken for a
# complete one, see put_catalog.
keep_catalog() {
  local f
  rm -f "$catalog/meta.json" || return 1
  for f in $catalog_files; do
    if "$CP" -- "$work/catalog/$f" "$catalog/.new" && mv -fT "$catalog/.new" "$catalog/$f" \
      && cmp -s "$work/catalog/$f" "$catalog/$f"; then continue; fi
    rm -f "$catalog/.new"
    log "could not write $catalog/$f"
    return 1
  done
}

# put_catalog : publishes the catalog of the rules that were put back. While /nwu/catalog still fits them it is published as it
# is, so its generatedAt stays; the candidate's or a half replaced one is replaced by a new one.
put_catalog() {
  make_catalog || return 1
  if [ -s "$catalog/meta.json" ] && cmp -s "$work/catalog/vpatch.json" "$catalog/vpatch.json" \
    && cmp -s "$work/catalog/crs.tsv" "$catalog/crs.tsv"; then
    share_catalog "$catalog"
    return
  fi
  share_catalog "$work/catalog" && keep_catalog
}

# put_back_rest : after put_back, what depends on the rules: the snapshot and the catalogs. One that fails does not keep the
# others from being put back. Can be repeated too.
put_back_rest() {
  local rc=0
  put_slot || { log "could not put back $slot"; rc=1; }
  put_catalog || { log "could not put back the rule catalog"; rc=1; }
  sync_rules || rc=1
  return "$rc"
}

# publish : after crowdsec has loaded the new rules: their snapshot and their catalog. /nwu/catalog follows only when the shared
# copy worked, and `commit` comes last, when nothing but the marker is left to do.
publish() {
  snapshot_step save && make_catalog && share_catalog "$work/catalog" && keep_catalog && snapshot_step commit
}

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
  [ -s /nwu/hub-items.txt ] || { log "/nwu/hub-items.txt is missing or empty"; return 1; }
  read_graph || { log "cannot read the hub index"; return 1; }
  : > "$work/upgraded" || return 1
  while read -r type name; do
    expand "$type" "$name" > "$work/closure" && [ -s "$work/closure" ] || { log "cannot expand $name"; return 1; }
    if grep -qxE '(appsec-rules|appsec-configs):crowdsecurity/crs' "$work/closure"; then
      log "skip $name (depends on crowdsecurity/crs)"
      continue
    fi
    run_cscli "$type" upgrade "$name" < /dev/null || return 1
    save_names || { log "could not list the data files of the update"; return 1; }
    cat "$work/closure" >> "$work/upgraded" || return 1
  done < /nwu/hub-items.txt
  all_current
}

# same_crs : no CRS item was changed, installed or removed, compared with $work/before
same_crs() {
  local p='/crowdsecurity/crs\.yaml$'
  grep "$p" "$work/before" > "$work/crs-before"
  grep "$p" "$work/after" | cmp -s - "$work/crs-before" && return 0
  log "the update changed crowdsecurity/crs"
  return 1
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

# test_config : crowdsec accepts the installed rules. It does not get the lock (9>&-): it starts its notification plugins first
# and leaves them behind when it refuses the rules, and they would hold the lock as long as the container runs.
test_config() {
  local out
  out="$(crowdsec -c "$cfg" -t 2>&1 9>&-)" && return 0
  log "config test failed: $(last_lines "$out")"
  return 1
}

# reload : makes crowdsec use the installed rules. 1 = it runs but did not come back in time; 2 = there is no crowdsec, nothing
# was sent; 3 = it ended, and the container ends with it.
reload() {
  local pid
  pid="$(pgrep -o -x crowdsec)"
  [ -n "$pid" ] || { log "crowdsec process not found"; return 2; }
  log "reloading"
  kill -HUP "$pid" || return 2
  reloaded "$pid" && return 0
  if ! kill -0 "$pid" 2>/dev/null; then log "crowdsec ended during the reload"; return 3; fi
  log "crowdsec did not come back within ${reload_max}s after the reload"
  return 1
}

# read_last : sets LAST_OK to lastSuccessAt in hub-update.json, empty when it is unknown, and RULES_DAY to rulesChangedAt, the day
# the image was built when it is unknown
read_last() {
  LAST_OK=""
  RULES_DAY=""
  if snap "$dir/hub-update.json"; then
    LAST_OK="$(yq -p=json -oy -r '.lastSuccessAt // ""' "$SNAP" 2>/dev/null)"
    RULES_DAY="$(yq -p=json -oy -r '.rulesChangedAt // ""' "$SNAP" 2>/dev/null)"
    rm -f "$SNAP"
  elif [ -n "$SNAP_WHY" ]; then
    log "hub-update.json is $SNAP_WHY, ignored"
  fi
  [[ "$LAST_OK" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || LAST_OK=""
  [[ "$RULES_DAY" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || RULES_DAY="$(cut -c 1-10 /nwu/hub-built-at)"
}

# write_result <ok|failed> <reason> <true|false> : the result file of a check; the last argument is `changed`
write_result() {
  local at json last=null
  if [ ! -d "$dir" ]; then log "no $dir, the result is not written"; return 0; fi
  read_last
  at="$(date -u -d "@$(now)" +%Y-%m-%dT%H:%M:%SZ)"
  if [ "$1" = ok ]; then LAST_OK="$at"; fi
  if [ "$3" = true ]; then RULES_DAY="${at%%T*}"; fi
  if [ -n "$LAST_OK" ]; then last='strenv(LAST)'; fi
  json="$(AT="$at" RESULT="$1" REASON="$2" CHANGED="$3" LAST="$LAST_OK" DAY="$RULES_DAY" yq -n -o=json -I=0 \
    '.checkedAt = strenv(AT) | .result = strenv(RESULT) | .reason = strenv(REASON) | .changed = env(CHANGED)
    | .lastSuccessAt = '"$last"' | .rulesChangedAt = strenv(DAY)')" \
    && printf '%s\n' "$json" | put "$dir/hub-update.json" && return 0
  log "could not write hub-update.json"
  return 1
}

# take_back <reason> [reload] : ends a failed update: rules, snapshot and catalog as before, crowdsec reloaded when it was already
# told to use the new rules, result file. The marker and the backup go last; when something does not work they stay, the reason
# is reload_failed and `recover` goes on with them at the next start.
take_back() {
  local complete=true
  log "update failed ($1), putting the previous rules back"
  snapshot_step discard || complete=false
  if put_back; then
    put_back_rest || complete=false
    # also when the rest did not work: crowdsec must not go on with the new rules until the next start
    if [ -n "${2:-}" ]; then { test_config && reload; } || complete=false; fi
  else
    complete=false
  fi
  if [ "$complete" = true ]; then
    write_result failed "$1" false
    clear_pending || log "could not remove $pending"
    return
  fi
  log "the rollback is not complete, keeping $pending for the next start"
  write_result failed reload_failed false
}

# pause_at <step> : for tests, waits there until it is killed. The sleep does not get the lock, it may outlive a kill.
pause_at() {
  [ "${NWU_HUB_PAUSE_AT:-}" = "$1" ] || return 0
  log "paused at $1"
  while :; do sleep 1 9>&-; done
}

# once : backup, new index, upgrade; when an installed item changed also reload, snapshot and catalog; result file. The lock is on
# fd 9, which is open only while this function runs. What it starts ends before it does, except for the plugins of a failed
# `crowdsec -t`, which do not get the lock (see test_config). A failure takes everything back, see take_back.
# While the marker of an earlier update is there no other one starts: its backup would be made from half-updated files. The
# result says so, or an `ok` from before that update would stay.
once() {
  local changed=false
  flock 9 || { log "could not lock $lock"; return 1; }
  if [ -e "$pending/updating" ]; then
    log "an earlier update did not finish, not starting another one"
    write_result failed reload_failed false   # touches neither the marker nor the backup
    return 1
  fi
  work="$(mktemp -d /tmp/nwu-hub.XXXXXX)" || { work=""; log "mktemp failed"; return 1; }
  if ! backup; then
    clear_pending
    log "backup failed, nothing was changed"
    write_result failed upgrade_failed false
    return 1
  fi
  installed_state > "$work/before"
  if [ ! -s "$work/before" ]; then
    clear_pending
    log "could not list the installed rules, nothing was changed"
    write_result failed upgrade_failed false
    return 1
  fi
  run_cscli hub update || { take_back unreachable; return 1; }
  upgrade_items || { take_back upgrade_failed; return 1; }
  installed_state > "$work/after"
  same_crs || { take_back upgrade_failed; return 1; }
  if ! cmp -s "$work/before" "$work/after"; then
    changed=true
    test_config || { take_back config_invalid; return 1; }
    reload
    case $? in
      0) ;;
      1) take_back reload_failed reload; return 1 ;;
      2) take_back reload_failed; return 1 ;;
      *) log "the next start puts the previous rules back"; return 1 ;;
    esac
    publish || { take_back reload_failed reload; return 1; }
  fi
  if ! sync_rules; then
    if [ "$changed" = true ]; then take_back reload_failed reload; else take_back upgrade_failed; fi
    return 1
  fi
  log "clearing"
  pause_at clearing
  clear_pending || { log "could not remove $pending"; return 1; }
  write_result ok "" "$changed" || return 1
  log "update done, changed: $changed"
} 9>"$lock"

# recover : puts rules, snapshot and catalog back when an update did not finish; runs before crowdsec, so without LAPI. A backup
# of this image is restored. The backup of another image does not fit, then the rules are those of the image, if it has a copy
# of them. When that does not work the marker and the backup stay and the exit code is not 0. Without a marker nothing but
# leftovers in $pending is touched.
recover() {
  local built complete=true
  flock 9 || { log "could not lock $lock"; return 1; }
  if [ ! -e "$pending/updating" ]; then
    rm -rf "$pending" || log "could not remove $pending"
    return 0
  fi
  log "the last update did not finish, putting the previous rules back"
  built="$(cat /nwu/hub-built-at 2>/dev/null)"
  if [ -n "$built" ] && [ "$(cat "$pending/updating")" = "$built" ]; then
    FROM=backup
  elif [ -d "$hub_image/hub" ] && [ -s "$hub_image/links.txt" ]; then
    FROM=image
    log "the backup is from another image, using the rules of this one"
  else
    log "the backup is from another image and this one has no copy of its own rules, keeping $pending"
    return 1
  fi
  snapshot_step discard || complete=false
  if ! put_back "${NWU_HUB_FAIL_AT:-}" || ! put_back_rest || [ "$complete" = false ]; then
    log "the rollback is not complete, keeping $pending"
    return 1
  fi
  write_result failed restarted false   # the rules are right even if this fails
  clear_pending || { log "could not remove $pending"; return 1; }
  log "the previous rules are back"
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
  echo "usage: nwu-hub-update.sh run | once | recover | next <epoch>" >&2
  exit 2
}

case "${1:-}" in
  run) run ;;
  once) once ;;
  recover) recover ;;
  next)
    [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || usage
    schedule "$2"
    printf 'startup %s\ndaily %s\n' "$STARTUP" "$DAILY"
    ;;
  *) usage ;;
esac
