#!/bin/sh
# Launcher of the "keepalived" compose service (profile ha): holds and moves the VIP from the files in <home>/ha/ (E-956).
#   run     supervise keepalived and report the host interfaces
#   check   vrrp_script: is the local nginxWebUI fit to hold the VIP
#   notify  called by keepalived on a state change
#   health  container health check
# Exit code 2: unknown or missing subcommand.
set -u

not_implemented() { echo "nwu-keepalived.sh: '$1' is not implemented yet" >&2; exit 1; }

case "${1:-}" in
  run|check|notify|health) not_implemented "$1" ;;
  *) echo "usage: nwu-keepalived.sh run|check|notify|health" >&2; exit 2 ;;
esac
