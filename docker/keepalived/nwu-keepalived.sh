#!/bin/sh
# Launcher of the "keepalived" compose service (profile ha): holds and moves the VIP from the files in <home>/ha/ (E-956).
#   run     supervise keepalived, report the host interfaces and answer the ARP probes
#   check   vrrp_script: is the local nginxWebUI fit to hold the VIP (0) or not (1); writes nothing
#   notify  <version> INSTANCE <name> <state> <priority>: called by keepalived on a state change
#   health  container health check: "run" is there and host.json is fresh (0) or not (1)
# Exit code 2: unknown or missing subcommand.
# Files in <home>/ha/ (NWU_HA_DIR); all of them are written to a temp file in the same directory (events: in <home>/ha/), then
# renamed:
#   keepalived.conf  written by nginxWebUI: present -> keepalived runs, changed -> reloaded in place, removed -> stopped
#   host.json        {"time":ms,"interfaces":[{"name","address","prefix"}]}, rewritten every 10 seconds
#   active.json      {"<version>":{"vip","address"}}: every version the running keepalived has loaded, for "notify"; one left
#                    from an earlier run names the VIPs that must be off the interfaces before it is removed
#   state.json       {"time":ms,"state":"MASTER"|"BACKUP"|"FAULT"}, written by "notify"; one left from an earlier run is
#                    deleted at start
#   events/<ms>-<sequence>.json  {"time","from","to","vip","address"}, one per state change, written by "notify" and removed by
#                    nginxWebUI; "from" is null without a state before, "vip" and "address" when the version is not known
#   .event-seq       the last sequence, which goes on over restarts
#   heartbeat.json   {"time":ms,"nginx":true|false}, written by nginxWebUI for "check"
#   probe/<id>.req   {"ip","interface"}, written by nginxWebUI: is that address in use
#   probe/<id>.res   {"inUse":true|false}; a request that is refused or has no clear answer just goes away
#   release.req      {"id","vip","time"}, written by nginxWebUI before it removes keepalived.conf and kept until it has the receipt:
#                    is that VIP off the interfaces
#   released.json    {"id","vip","time":ms,"held":false}, the receipt: keepalived is stopped and the VIP of that request is on no
#                    interface; one left from an earlier run is deleted at start and the request is checked again
#   .lock            flock around active.json and what "notify" does
set -u

HA_DIR="${NWU_HA_DIR:-/home/nginxWebUI/ha}"
CONF="$HA_DIR/keepalived.conf"
HOST="$HA_DIR/host.json"
STATE="$HA_DIR/state.json"
ACTIVE="$HA_DIR/active.json"
HEARTBEAT="$HA_DIR/heartbeat.json"
EVENTS_DIR="$HA_DIR/events"
EVENT_SEQ="$HA_DIR/.event-seq"
PROBE_DIR="$HA_DIR/probe"
RELEASE_REQ="$HA_DIR/release.req"
RELEASED="$HA_DIR/released.json"
LOCK="$HA_DIR/.lock"
# keepalived reads this private copy, so what it loads is exactly what was recorded in active.json
LOADED=/run/nwu-keepalived.conf
HOST_INTERVAL=10
# seconds between an unexpected exit of keepalived and the next start
RESTART_DELAY=5
# ARP probes at the same time
MAX_PROBES=4

log() { echo "nwu-keepalived: $*" >&2; }

# ---- shared by the subcommands ----

# now_ms : the time in milliseconds; whole seconds where date has no %N (busybox)
now_ms() {
  ms="$(date +%s%3N)"
  case "$ms" in
    *[!0-9]*) ;;
    ?????????????) echo "$ms"; return ;;
  esac
  echo "$(date +%s)000"
}

# write_file <dest> [temp file] : stdin -> temp file, next to <dest> unless given -> rename
write_file() {
  tmp="${2:-${1%/*}/.${1##*/}.$$}"
  cat > "$tmp" && mv -f "$tmp" "$1" && return 0
  rm -f "$tmp"
  return 1
}

# with_lock <command...> : runs it in a subshell that holds the lock
with_lock() { ( flock 9 && "$@" ) 9> "$LOCK"; }

is_ipv4() {
  case "$1" in ''|*[!0-9.]*) return 1 ;; esac
  octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
  echo "$1" | grep -Eq "^($octet\.){3}$octet\$"
}

is_version() { case "$1" in ''|-|*[!A-Za-z0-9_.:-]*) return 1 ;; esac; }

# is_ms <text> : a time in milliseconds, safe to calculate with
is_ms() { case "$1" in 0*|*[!0-9]*) return 1 ;; ?????????????) ;; *) return 1 ;; esac; }

# read_json <file> : sets json to the text of a small flat JSON object, control characters as blanks; fails when the file is
# missing, not a regular one, empty or over 4 KB. There is no jq in the image: the text is only searched, never evaluated.
read_json() {
  json=""
  [ -f "$1" ] || return 1
  json="$(head -c 4097 "$1" 2>/dev/null | tr '[:cntrl:]' ' ')"
  [ -n "$json" ] && [ "${#json}" -le 4096 ]
}

# json_field <key> : prints the value in $json as it is written there, a string with its quotes; nothing when there is none
json_field() { printf '%s\n' "$json" | sed -nE "s/.*\"$1\" *: *(\"[^\"]*\"|[a-z0-9]+) *[,}].*/\1/p"; }

# json_text <key> : prints the string in $json without its quotes; nothing when the value is not a string
json_text() { json_field "$1" | sed -n 's/^"\(.*\)"$/\1/p'; }

# recent <file> <ms> : the "time" in the file is at most that far from now; one in the future means that a clock is wrong.
# busybox gives whole seconds, so the file can be up to a second older than that.
recent() {
  read_json "$1" || return 1
  stamp="$(json_field time)"
  is_ms "$stamp" || return 1
  age=$(($(now_ms) - stamp))
  [ "$age" -le "$2" ] && [ "$age" -ge "-$2" ]
}

# active_text : active.json without white space; nothing when it is not there
active_text() { [ ! -f "$ACTIVE" ] || head -c 65536 "$ACTIVE" 2>/dev/null | tr -d ' \t\r\n'; }

# active_entries <text of active.json> : prints "<version> <vip> <address>" per entry, not checked yet
active_entries() {
  printf '%s\n' "$1" | grep -o '"[^"]*":{"vip":"[^"]*","address":"[^"]*"}' \
    | sed 's/^"\([^"]*\)":{"vip":"\([^"]*\)","address":"\([^"]*\)"}$/\1 \2 \3/'
}

# ---- check, health ----
check() { recent "$HEARTBEAT" 10000 && [ "$(json_field nginx)" = true ]; }

# The pattern is the command line of the launcher itself: tini has the same words behind its own name, and a zombie has none.
health() { pgrep -f '^[^ ]*sh [^ ]*nwu-keepalived\.sh run' >/dev/null && recent "$HOST" 30000; }

# ---- notify ----
# next_seq : prints the sequence of the next event, 8 digits. The events that are still there count as well, so a counter that
# was lost or damaged cannot lead to a file that exists.
next_seq() {
  last="$(head -c 16 "$EVENT_SEQ" 2>/dev/null)"
  case "$last" in *[!0-9]*|?????????*) last=0 ;; esac
  ls "$EVENTS_DIR" | awk -v last="$last" '
    BEGIN { sub(/^0+/, "", last) }
    /^[0-9]+-[0-9]+\.json$/ { split($0, part, /[-.]/); sub(/^0+/, "", part[2]); if (part[2] + 0 > last + 0) last = part[2] }
    END { printf "%08d\n", last + 1 }
  '
}

# record_transition <version> <new state> : event and state.json, with the lock held. The event goes first: when this ends in
# between, the change itself is on record. When the event cannot be written, state.json stays as it is, so the "from" of the
# next event still is the last state that was reported.
record_transition() {
  from=null
  if [ -e "$STATE" ]; then
    if read_json "$STATE" && is_ms "$(json_field time)"; then from="$(json_field state)"; fi
    case "$from" in
      '"MASTER"'|'"BACKUP"'|'"FAULT"') ;;
      *) log "state.json is damaged, the state before is not known"; from=null ;;
    esac
  fi
  vip=null
  address=null
  while read -r a_version a_vip a_address; do
    [ "$a_version" = "$1" ] && is_ipv4 "$a_vip" && is_ipv4 "$a_address" || continue
    vip="\"$a_vip\""
    address="\"$a_address\""
  done <<EOF
$(active_entries "$(active_text)")
EOF
  [ "$vip" != null ] || log "version $1 is not in active.json, the event has no VIP and address"
  at="$(now_ms)"
  seq="$(next_seq)"
  echo "$seq" | write_file "$EVENT_SEQ" || log "cannot write $EVENT_SEQ"
  # the temp file is not in events/, where nginxWebUI could read half of it
  echo "{\"time\":$at,\"from\":$from,\"to\":\"$2\",\"vip\":$vip,\"address\":$address}" \
    | write_file "$EVENTS_DIR/$at-$seq.json" "$HA_DIR/.event.$$" || return 1
  echo "{\"time\":$at,\"state\":\"$2\"}" | write_file "$STATE"
}

# The lock keeps callbacks from mixing, it does not put them in order: keepalived does not wait for them, so two changes within a
# very short time can be recorded the wrong way round. Whoever reads the events must not take their order for certain.
notify() {
  # keepalived gives its scripts /dev/null for stderr, so messages go to that of PID 1, the container log; appended, and only
  # when it can be opened (not without root)
  if ( : >> /proc/1/fd/2 ) 2>/dev/null; then exec 2>> /proc/1/fd/2; fi
  case "${4:-}" in
    MASTER|BACKUP|FAULT) to="$4" ;;
    # keepalived stops, or the instance is gone after a reload: the VIP is given up as well
    STOP|DELETED) to=FAULT ;;
    *) log "notify: unknown state '${4:-}', nothing is recorded"; return 1 ;;
  esac
  # nginxWebUI has to be able to read the files, whatever umask keepalived runs with
  umask 022
  mkdir -p "$EVENTS_DIR" && with_lock record_transition "$1" "$to" || { log "cannot record the change to $to completely"; return 1; }
}

# ---- run ----
# phase     running   keepalived was started and is not known to have ended
#           stopping  it was told to stop, or it ended by itself; not yet certain that everything about it is over
#           stopped   no keepalived process, no callback, active.json removed (it stays when a VIP is left to the next start)
# ka_pid    pid of the keepalived main process, empty once it was reaped
# versions  the content of active.json, one "<version> <vip> <address>" per line
# vips      every VIP keepalived may have put on an interface, also those of configs that could not go to active.json
phase=stopped
ka_pid=""
versions=""
vips=""
terminating=0
now=0
start_after=0
noted=""
# "<pid>:<id>" of the ARP probes that were started and not cleared away yet
probes=""
# "<release.req>|<released.json>" as they were when nothing was left to do: answered, or refused
release_done=""

# note <text> : logs it once until noted is emptied, for what is looked at again every round
note() { case "$noted" in *"|$1|"*) ;; *) log "$1"; noted="$noted|$1|" ;; esac; }

write_host() {
  addrs="$(ip -4 -o addr)" || return 1
  printf '%s\n' "$addrs" | awk -v time="$(now_ms)" '
    { name = $2; sub(/@.*/, "", name) }
    $3 != "inet" || name == "lo" || name ~ /["\\]/ { next }
    {
      # "inet <address>/<prefix>", or "inet <address> peer <peer>/<prefix>" on a point-to-point link
      if (split($4, a, "/") < 2) { split($6, p, "/"); a[2] = p[2] }
      if (a[2] !~ /^[0-9]+$/) a[2] = 32
      list = list (list == "" ? "" : ",") "{\"name\":\"" name "\",\"address\":\"" a[1] "\",\"prefix\":" a[2] "}"
    }
    END { print "{\"time\":" time ",\"interfaces\":[" list "]}" }
  ' | write_file "$HOST"
}

# parse_conf <file> : sets c_version (last word of the notify command), c_vip (first virtual_ipaddress) and c_address
# (unicast_src_ip); "-" for what is not there. The text is only read, never evaluated.
parse_conf() {
  parsed="$(awk '
  BEGIN { version = vip = address = "-" }
  $1 ~ /^[#!]/ { next }
  $1 == "notify" {
    command = $0
    if (split($0, quoted, "\"") >= 3) command = quoted[2]; else sub(/^[ \t]*notify[ \t]+/, "", command)
    n = split(command, word, " ")
    if (n >= 3) version = word[n]
  }
  $1 == "unicast_src_ip" && NF >= 2 { address = $2 }
  $1 ~ /^virtual_ipaddress([{]|$)/ { in_vips = 1; sub(/^[ \t]*virtual_ipaddress/, "") }
  in_vips {
    gsub(/[{]/, " ")
    if ($1 == "") next
    in_vips = 0
    if ($1 !~ /^}/) { split($1, a, "/"); vip = a[1] }
  }
  END { print version, vip, address }
' "$1")"
  read -r c_version c_vip c_address <<EOF
$parsed
EOF
}

add_vip() { case " $vips " in *" $1 "*) ;; *) vips="${vips:+$vips }$1" ;; esac; }

# render_active <versions> : the text of active.json
render_active() {
  printf '%s\n' "$1" | awk '
    NF { list = list (list == "" ? "" : ",") "\"" $1 "\":{\"vip\":\"" $2 "\",\"address\":\"" $3 "\"}" }
    END { print "{" list "}" }
  '
}

# record_version <version> <vip> <address> : adds it to active.json
record_version() {
  added="$(printf '%s\n' "$versions" | awk -v v="$1" 'NF && $1 "" != v ""'; echo "$1 $2 $3")"
  render_active "$added" | with_lock write_file "$ACTIVE" 2>/dev/null || return 1
  versions="$added"
}

# read_active : takes over the active.json of a run that was killed. Its keepalived is gone, but the VIP can still be on an
# interface, so settle has to confirm the release. The file is only read as text and every field is checked.
read_active() {
  [ -e "$ACTIVE" ] || return
  phase=stopping
  raw="$(active_text)"
  while read -r r_version r_vip r_address; do
    is_ipv4 "$r_vip" || continue
    add_vip "$r_vip"
    if is_version "$r_version" && is_ipv4 "$r_address"; then
      versions="$(printf '%s\n' "$versions"; echo "$r_version $r_vip $r_address")"
    fi
  done <<EOF
$(active_entries "$raw")
EOF
  [ "$raw" = "$(render_active "$versions")" ] || log "active.json of the previous run is damaged, VIPs found in it: ${vips:-none}"
}

clear_active() {
  with_lock rm -f "$ACTIVE" 2>/dev/null || return 1
  versions=""
}

# load_conf : copies keepalived.conf for the next start or reload. The version is recorded before the copy takes effect; when
# that fails, the copy is not used and the next round tries again.
load_conf() {
  ( umask 077; cat "$CONF" > "$LOADED.new" ) 2>/dev/null || { note "cannot copy $CONF"; return 1; }
  parse_conf "$LOADED.new"
  if is_version "$c_version" && is_ipv4 "$c_vip" && is_ipv4 "$c_address"; then
    record_version "$c_version" "$c_vip" "$c_address" || { note "cannot write $ACTIVE, keepalived.conf is not loaded yet"; return 1; }
  else
    log "no usable version, VIP or address in keepalived.conf (notify, virtual_ipaddress, unicast_src_ip): not added to active.json"
  fi
  if is_ipv4 "$c_vip"; then add_vip "$c_vip"; fi
  mv -f "$LOADED.new" "$LOADED"
}

# proc_stat <pid> : sets p_comm and p_state; fails when there is no such process
proc_stat() {
  { read -r p_line < "/proc/$1/stat"; } 2>/dev/null || return 1
  p_comm="${p_line#*\(}"
  p_comm="${p_comm%\)*}"
  p_state="${p_line##*\) }"
  p_state="${p_state%% *}"
}

# alive <pid> : the process has not ended (a zombie has)
alive() { proc_stat "$1" && [ "$p_state" != Z ] && [ "$p_state" != X ]; }

# keepalived_gone : no keepalived process at all, so no new callback can start (a callback that was forked but not yet
# executed still has the name keepalived)
keepalived_gone() {
  for p in /proc/[0-9]*; do
    proc_stat "${p#/proc/}" || continue
    case "$p_comm:$p_state" in
      *:Z|*:X) ;;
      keepalived*) return 1 ;;
    esac
  done
  return 0
}

# callbacks_done : no "notify" is running; a zombie has no command line any more and does not match
callbacks_done() { ! pgrep -f 'nwu-keepalived\.sh notify' >/dev/null; }

# held_vips : prints those of $vips that are on an interface; fails when that cannot be told
held_vips() {
  addrs="$(ip -4 -o addr)" || return 1
  printf '%s\n' "$addrs" | awk -v vips="$vips" '
    BEGIN { n = split(vips, v, " "); for (i = 1; i <= n; i++) left[v[i]] = 1 }
    { split($4, a, "/"); if (a[1] in left) { held = held (held == "" ? "" : " ") a[1]; delete left[a[1]] } }
    END { print held }
  '
}

# wanted : keepalived should be running
wanted() { [ "$terminating" -eq 0 ] && [ -f "$CONF" ]; }

start_keepalived() {
  load_conf || return
  # nothing of an earlier keepalived is running here, so its pid file is stale
  rm -f /run/keepalived/*.pid
  keepalived -n -l -f "$LOADED" &
  ka_pid=$!
  phase=running
  noted=""
  log "keepalived started"
}

reload_keepalived() {
  load_conf || return
  kill -HUP "$ka_pid" 2>/dev/null
  noted=""
  log "keepalived.conf changed, keepalived reloaded"
}

stop_keepalived() {
  kill -TERM "$ka_pid" 2>/dev/null
  phase=stopping
  start_after=0
  log "stopping keepalived"
}

# settle : stopping -> stopped, once the main process was reaped, no other keepalived process and then no callback is left,
# and the VIPs are off the interfaces. A VIP left by a killed keepalived is accepted only when keepalived is about to start
# again with that same VIP: it removes the address itself at start. active.json then stays until load_conf writes it again, so
# there is a record of the VIP at any time.
settle() {
  if [ -n "$ka_pid" ]; then
    if alive "$ka_pid"; then note "waiting for keepalived to end"; return; fi
    wait "$ka_pid"
    ka_pid=""
  fi
  keepalived_gone || { note "waiting for the other keepalived processes to end"; return; }
  callbacks_done || { note "waiting for the running notify callback to end"; return; }
  held="$(held_vips)" || { note "cannot list the addresses, so it is not known whether the VIP was released"; return; }
  if [ -n "$held" ]; then
    c_vip=""
    if wanted && [ "$now" -ge "$start_after" ]; then parse_conf "$CONF"; fi
    if [ "$held" != "$c_vip" ]; then note "keepalived is not running, but VIP $held is still on an interface"; return; fi
    note "VIP $held is left to the next keepalived"
    phase=stopped
    vips="$held"
    return
  fi
  clear_active || { note "cannot remove $ACTIVE"; return; }
  phase=stopped
  if [ -n "$vips" ]; then
    # only here is it confirmed that keepalived stopped and the VIP was released
    log "keepalived stopped, VIP released: $vips"
  else
    log "keepalived stopped, its VIP is not known"
  fi
  vips=""
  noted=""
}

# supervise : one round, never waits
supervise() {
  if [ "$phase" = running ] && ! alive "$ka_pid"; then
    wait "$ka_pid"
    log "keepalived ended by itself (exit code $?)"
    ka_pid=""
    phase=stopping
    start_after=$((now + RESTART_DELAY))
  fi
  if [ "$phase" = running ]; then
    if ! wanted; then
      stop_keepalived
    elif ! cmp -s "$CONF" "$LOADED"; then
      reload_keepalived
    fi
  fi
  [ "$phase" != stopping ] || settle
  if [ "$phase" = stopped ] && wanted && [ "$now" -ge "$start_after" ]; then start_keepalived; fi
  # a VIP was left for a start that did not happen (it failed, keepalived.conf was just removed, or TERM came): keep watching it
  if [ "$phase" = stopped ] && [ -n "$vips" ]; then phase=stopping; fi
}

is_release_id() { case "$1" in ''|*[!A-Za-z0-9-]*) return 1 ;; esac; [ "${#1}" -le 64 ]; }

# answer_release : one round, never waits. Writes the receipt for release.req once keepalived is stopped and stays stopped (no
# keepalived.conf) and the VIP of the request is on no interface; until then the next round looks again.
answer_release() {
  [ "$phase" = stopped ] && [ ! -e "$CONF" ] && [ -e "$RELEASE_REQ" ] || return
  read_json "$RELEASED" || json=""
  r_text="$json"
  # one that is over 4 KB is cut off here and refused below
  read_json "$RELEASE_REQ"
  q_text="$json"
  [ "$q_text|$r_text" != "$release_done" ] || return
  q_id="$(json_text id)"
  q_vip="$(json_text vip)"
  q_time="$(json_field time)"
  if ! { [ "${#q_text}" -le 4096 ] && is_release_id "$q_id" && is_ipv4 "$q_vip" && is_ms "$q_time"; }; then
    log "release.req is refused, no usable id, vip and time"
    release_done="$q_text|$r_text"
    return
  fi
  # answered already
  json="$r_text"
  if [ "$(json_text id)" = "$q_id" ] && [ "$(json_text vip)" = "$q_vip" ] && [ "$(json_field held)" = false ]; then
    r_time="$(json_field time)"
    if is_ms "$r_time" && [ "$r_time" -ge "$q_time" ]; then release_done="$q_text|$r_text"; return; fi
  fi
  q_held="$(vips="$q_vip"; held_vips)" || { note "cannot list the addresses, so release request $q_id is not answered yet"; return; }
  [ -z "$q_held" ] || { note "release request $q_id: VIP $q_vip is still on an interface"; return; }
  # busybox gives whole seconds: a receipt of the same second must not look older than its request
  at="$(now_ms)"
  [ "$at" -ge "$q_time" ] || at="$q_time"
  echo "{\"id\":\"$q_id\",\"vip\":\"$q_vip\",\"time\":$at,\"held\":false}" | write_file "$RELEASED" 2>/dev/null ||
    { note "cannot write $RELEASED"; return; }
  log "release request $q_id: VIP $q_vip is on no interface, receipt written"
}

is_probe_id() { case "$1" in ''|*[!A-Za-z0-9_-]*) return 1 ;; esac; [ "${#1}" -le 64 ]; }
is_interface() { case "$1" in ''|*[!A-Za-z0-9_.-]*) return 1 ;; esac; [ "${#1}" -le 15 ]; }

# answer_probe <id> : checks the request that was taken over and asks for the address; takes up to 4 seconds. The exit code of
# arping alone is not enough: it is also 0 on an interface without ARP.
answer_probe() {
  request="$PROBE_DIR/.$1.taken"
  { [ ! -L "$request" ] && read_json "$request"; } || { log "probe $1: refused, not a regular file of up to 4 KB"; return; }
  p_ip="$(json_field ip)"; p_ip="${p_ip#\"}"; p_ip="${p_ip%\"}"
  p_interface="$(json_field interface)"; p_interface="${p_interface#\"}"; p_interface="${p_interface%\"}"
  is_ipv4 "$p_ip" && is_interface "$p_interface" || { log "probe $1: refused, no usable ip and interface"; return; }
  output="$(arping -D -c 3 -w 4 -I "$p_interface" "$p_ip" 2>&1)"
  code=$?
  replies="$(printf '%s\n' "$output" | sed -n 's/^Received \([0-9][0-9]*\) response.*/\1/p')"
  case "$code:$replies" in
    0:0) in_use=false ;;
    1:[1-9]*) in_use=true ;;
    *) log "probe $1: no clear answer from arping for $p_ip on $p_interface (exit code $code)"; return ;;
  esac
  echo "{\"inUse\":$in_use}" | write_file "$PROBE_DIR/$1.res" || log "probe $1: cannot write the answer"
}

# take_probes : one round, never waits. A request is renamed to .<id>.taken before it is answered in the background, so it is
# started only once; it is cleared away here when that process has ended, however it ended. What is over the limit stays for a
# later round.
take_probes() {
  left=""
  count=0
  for entry in $probes; do
    if alive "${entry%%:*}"; then
      left="$left $entry"
      count=$((count + 1))
    else
      wait "${entry%%:*}"
      rm -rf "$PROBE_DIR/.${entry#*:}.taken"
    fi
  done
  for request in "$PROBE_DIR"/*.req; do
    [ -e "$request" ] || [ -L "$request" ] || continue
    id="${request##*/}"
    id="${id%.req}"
    if ! is_probe_id "$id"; then
      rm -rf "$request"
      log "a probe request with an unusable name was removed"
      continue
    fi
    taken="$PROBE_DIR/.$id.taken"
    [ "$count" -lt "$MAX_PROBES" ] && [ ! -e "$taken" ] && [ ! -L "$taken" ] || continue
    mv "$request" "$taken" 2>/dev/null || { note "cannot take probe request $id"; continue; }
    answer_probe "$id" &
    left="$left $!:$id"
    count=$((count + 1))
  done
  probes="$left"
}

# pause : until the next round; "wait" lets the TERM trap run at once, a plain sleep would delay it
pause() {
  if [ "$terminating" -eq 1 ]; then sleep 0.2; return; fi
  sleep 1 &
  wait "$!"
}

run() {
  mkdir -p "$HA_DIR" || exit 1
  trap 'terminating=1' TERM INT
  # left from the previous run; its pid files are removed before each start of keepalived. released.json says nothing about now;
  # release.req stays, so it is answered again.
  rm -f "$STATE" "$LOADED" "$RELEASED"
  # temp files of write_file (.event-seq has a dot of its own) and probes that were not finished; .event-seq and .lock stay
  rm -f "$HA_DIR"/.event.* "$HA_DIR"/..event-seq.* "$HA_DIR"/.state.json.* "$HA_DIR"/.host.json.* "$HA_DIR"/.active.json.* \
    "$HA_DIR"/.released.json.*
  rm -rf "$PROBE_DIR"/.*.taken "$PROBE_DIR"/.*.res.*
  read_active
  host_next=0
  while :; do
    read -r now _ < /proc/uptime
    now="${now%%.*}"
    if [ "$now" -ge "$host_next" ]; then
      write_host || log "cannot write $HOST"
      host_next=$((now + HOST_INTERVAL))
    fi
    supervise
    answer_release
    if [ "$terminating" -eq 0 ]; then take_probes; elif [ "$phase" = stopped ]; then break; fi
    pause
  done
  log "stopped"
}

case "${1:-}" in
  run) run ;;
  check) check || exit 1 ;;
  notify) shift; notify "$@" || exit 1 ;;
  health) health || exit 1 ;;
  *) echo "usage: nwu-keepalived.sh run|check|notify|health" >&2; exit 2 ;;
esac
