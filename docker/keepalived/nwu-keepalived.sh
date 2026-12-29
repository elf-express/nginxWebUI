#!/bin/sh
# Launcher of the "keepalived" compose service (profile ha): holds and moves the VIP from the files in <home>/ha/ (E-956).
#   run     supervise keepalived and report the host interfaces
#   check   vrrp_script: is the local nginxWebUI fit to hold the VIP
#   notify  called by keepalived on a state change
#   health  container health check
# Exit code 2: unknown or missing subcommand.
# Files in <home>/ha/ (NWU_HA_DIR) used by "run"; all of them are written to a temp file in the same directory, then renamed:
#   keepalived.conf  written by nginxWebUI: present -> keepalived runs, changed -> reloaded in place, removed -> stopped
#   host.json        {"time":ms,"interfaces":[{"name","address","prefix"}]}, rewritten every 10 seconds
#   active.json      {"<version>":{"vip","address"}}: every version the running keepalived has loaded, for "notify"
#   state.json       written by "notify"; one left from an earlier run is deleted at start
#   .lock            flock around active.json and what "notify" does
set -u

HA_DIR="${NWU_HA_DIR:-/home/nginxWebUI/ha}"
CONF="$HA_DIR/keepalived.conf"
HOST="$HA_DIR/host.json"
STATE="$HA_DIR/state.json"
ACTIVE="$HA_DIR/active.json"
LOCK="$HA_DIR/.lock"
# keepalived reads this private copy, so what it loads is exactly what was recorded in active.json
LOADED=/run/nwu-keepalived.conf
HOST_INTERVAL=10
# seconds between an unexpected exit of keepalived and the next start
RESTART_DELAY=5

log() { echo "nwu-keepalived: $*" >&2; }
not_implemented() { echo "nwu-keepalived.sh: '$1' is not implemented yet" >&2; exit 1; }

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

# write_file <dest> : stdin -> temp file next to <dest> -> rename
write_file() {
  tmp="${1%/*}/.${1##*/}.$$"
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

# ---- run ----
# phase     running   keepalived was started and is not known to have ended
#           stopping  it was told to stop, or it ended by itself; not yet certain that everything about it is over
#           stopped   no keepalived process, no callback, active.json removed
# ka_pid    pid of the keepalived main process, empty once it was reaped
# versions  the content of active.json, one "<version> <vip> <address>" per line
phase=stopped
ka_pid=""
versions=""
terminating=0
now=0
start_after=0
held_logged=""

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

# record_version <version> <vip> <address> : adds it to active.json
record_version() {
  versions="$(printf '%s\n' "$versions" | awk -v v="$1" 'NF && $1 "" != v ""'; echo "$1 $2 $3")"
  printf '%s\n' "$versions" | awk '
    NF { list = list (list == "" ? "" : ",") "\"" $1 "\":{\"vip\":\"" $2 "\",\"address\":\"" $3 "\"}" }
    END { print "{" list "}" }
  ' | with_lock write_file "$ACTIVE"
}

clear_active() {
  with_lock rm -f "$ACTIVE" || return 1
  versions=""
}

# load_conf : copies keepalived.conf for the next start or reload and records its version first
load_conf() {
  ( umask 077; write_file "$LOADED" < "$CONF" ) 2>/dev/null || { log "cannot copy $CONF"; return 1; }
  parse_conf "$LOADED"
  case "$c_version" in
    -|*[!A-Za-z0-9_.:-]*) ;;
    *)
      if is_ipv4 "$c_vip" && is_ipv4 "$c_address"; then
        record_version "$c_version" "$c_vip" "$c_address" || log "cannot write $ACTIVE"
        return 0
      fi
      ;;
  esac
  log "no usable version, VIP or address in keepalived.conf (notify, virtual_ipaddress, unicast_src_ip): not added to active.json"
}

# proc_stat <pid> : sets p_comm and p_state; fails when there is no such process
proc_stat() {
  { read -r p_line < "/proc/$1/stat"; } 2>/dev/null || return 1
  p_comm="${p_line#*\(}"
  p_comm="${p_comm%\)*}"
  p_state="${p_line##*\) }"
  p_state="${p_state%% *}"
}

# main_alive : the keepalived main process has not ended (a zombie has)
main_alive() { proc_stat "$ka_pid" && [ "$p_state" != Z ] && [ "$p_state" != X ]; }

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

# held_vips : prints the VIPs of active.json that are on an interface; fails when that cannot be told
held_vips() {
  addrs="$(ip -4 -o addr)" || return 1
  { printf '%s\n' "$versions"; echo "--"; printf '%s\n' "$addrs"; } | awk '
    $1 == "--" { listing = 1; next }
    !listing { if (NF) vip[$2] = 1; next }
    { split($4, a, "/"); if (a[1] in vip) { print a[1]; delete vip[a[1]] } }
  ' | sort | tr '\n' ' ' | sed 's/ $//'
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
  held_logged=""
  log "keepalived started"
}

reload_keepalived() {
  load_conf || return
  kill -HUP "$ka_pid" 2>/dev/null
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
# again with that same VIP: it removes the address itself at start.
settle() {
  if [ -n "$ka_pid" ]; then
    main_alive && return
    wait "$ka_pid"
    ka_pid=""
  fi
  keepalived_gone && callbacks_done || return
  held="$(held_vips)" || return
  if [ -n "$held" ]; then
    if [ "$held" != "$held_logged" ]; then
      log "keepalived ended, but VIP $held is still on an interface"
      held_logged="$held"
    fi
    wanted && [ "$now" -ge "$start_after" ] || return
    parse_conf "$CONF"
    [ "$held" = "$c_vip" ] || return
  fi
  clear_active || return
  phase=stopped
  # only here is it confirmed that keepalived stopped and the VIP was released
  [ -n "$held" ] || log "keepalived stopped, VIP released"
}

# supervise : one round, never waits
supervise() {
  if [ "$phase" = running ] && ! main_alive; then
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
  # left from the previous run of this container
  rm -f "$STATE" "$LOADED"
  clear_active || log "cannot remove $ACTIVE"
  host_next=0
  while :; do
    read -r now _ < /proc/uptime
    now="${now%%.*}"
    if [ "$now" -ge "$host_next" ]; then
      write_host || log "cannot write $HOST"
      host_next=$((now + HOST_INTERVAL))
    fi
    supervise
    if [ "$terminating" -eq 1 ] && [ "$phase" = stopped ]; then break; fi
    pause
  done
  log "stopped"
}

case "${1:-}" in
  run) run ;;
  check|notify|health) not_implemented "$1" ;;
  *) echo "usage: nwu-keepalived.sh run|check|notify|health" >&2; exit 2 ;;
esac
