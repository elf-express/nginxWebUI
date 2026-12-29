#!/bin/sh
# Unit tests of the keepalived launcher (docker/keepalived/nwu-keepalived.sh) inside the built image (E-956).
#   image_has_tools                   keepalived runs, and arping is the iputils one (not the busybox applet)
#   script_is_executable              /usr/local/bin/nwu-keepalived.sh is in the image and executable
#   script_unknown_subcommand_exits_2 an unknown or missing subcommand exits 2
# Prints "ok <name>" or "FAIL <name>" (reason indented below) per case, then "passed=N failed=M"; exits 1 on any failure.
# Usage: sh docker/test/keepalived-unit.sh <image>
set -u
export MSYS_NO_PATHCONV=1
IMAGE="${1:?usage: keepalived-unit.sh <image>}"
SCRIPT=/usr/local/bin/nwu-keepalived.sh
PASS_N=0
FAIL_N=0

# t <case function> : runs one case in a subshell; a case prints why it failed and returns non-zero ("set -e" is off)
t() {
  if out="$("$1" 2>&1)"; then
    PASS_N=$((PASS_N + 1)); echo "ok $1"
  else
    FAIL_N=$((FAIL_N + 1)); echo "FAIL $1"; printf '%s\n' "$out" | sed 's/^/  /'
  fi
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

docker run --rm --network none --entrypoint true "$IMAGE" || { echo "cannot run image $IMAGE" >&2; exit 1; }

t image_has_tools
t script_is_executable
t script_unknown_subcommand_exits_2

echo "passed=$PASS_N failed=$FAIL_N"
[ "$FAIL_N" -eq 0 ]
