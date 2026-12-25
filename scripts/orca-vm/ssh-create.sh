#!/usr/bin/env bash
# Orca recipe `create` for the `ssh-host` recipe: an existing machine on your own
# network, reached over SSH. It runs no Orca server and prints no pairing code:
# it makes sure the repo is present on the host, then prints the SSH target
# Orca dials (the only thing on stdout).
#
# The host is persistent and shared by every workspace that uses this recipe,
# so nothing here creates or removes a machine (orca.yaml: destroy: none).
# No credential travels through this script: git on the host uses the
# credentials already configured there (see docs/memory/dev-run-deploy.md, "Orca SSH 主機環境").
#
# Must stay bash 3.2 compatible (macOS /bin/bash).
set -euo pipefail

state_file="${ORCA_SSH_STATE_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/orca-vm/nginxwebui/ssh-state.json}"

log() { printf '%s\n' "$*" >&2; }
die() {
  log "error: $*"
  exit 1
}

# json_value <key>: a top-level string or number from the state file, or empty.
json_value() {
  [ -f "$state_file" ] || return 0
  node -e '
    const fs = require("node:fs");
    const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const value = state[process.argv[2]];
    if (typeof value === "string" || typeof value === "number") process.stdout.write(String(value));
  ' "$state_file" "$1"
}

# cfg <ENV_NAME> <stateKey> [fallback]: env var, then state, then fallback.
cfg() {
  local from_env="${!1:-}"
  if [ -n "$from_env" ]; then
    printf '%s' "$from_env"
    return 0
  fi
  local from_state
  from_state="$(json_value "$2")"
  if [ -n "$from_state" ]; then
    printf '%s' "$from_state"
    return 0
  fi
  printf '%s' "${3:-}"
}

for tool in ssh node; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is not on PATH"
done

# host, username and projectRoot have no default: they describe your machine,
# and a guessed value would dial the wrong box.
host="$(cfg ORCA_SSH_HOST host)"
ssh_username="$(cfg ORCA_SSH_USER username)"
project_root="$(cfg ORCA_SSH_PROJECT_ROOT projectRoot)"
ssh_port="$(cfg ORCA_SSH_PORT port 22)"
label="$(cfg ORCA_SSH_LABEL label)"
identity_file="$(cfg ORCA_SSH_IDENTITY_FILE identityFile)"
jump_host="$(cfg ORCA_SSH_JUMP_HOST jumpHost)"
proxy_command="$(cfg ORCA_SSH_PROXY_COMMAND proxyCommand)"
repo_url="$(cfg ORCA_SSH_REPO_URL repoUrl https://github.com/elf-express/nginxWebUI.git)"
repo_ref="$(cfg ORCA_SSH_REPO_REF repoRef dev)"

missing=""
[ -n "$host" ] || missing="$missing host"
[ -n "$ssh_username" ] || missing="$missing username"
[ -n "$project_root" ] || missing="$missing projectRoot"
[ -z "$missing" ] || die "missing in $state_file:$missing (copy scripts/orca-vm/ssh-state.example.json there and fill it in)"

case "$project_root" in
  /*) ;;
  *) die "projectRoot must be an absolute path on the host, got: $project_root" ;;
esac
case "$ssh_port" in
  '' | *[!0-9]*) die "port must be a number, got: $ssh_port" ;;
esac
[ "$ssh_port" -ge 1 ] && [ "$ssh_port" -le 65535 ] || die "port must be between 1 and 65535, got: $ssh_port"
# A leading "-" would be read by ssh as an option.
case "$host" in -*) die "host must not start with '-': $host" ;; esac
case "$ssh_username" in -*) die "username must not start with '-': $ssh_username" ;; esac
# The same goes for git on the host.
case "$repo_url" in -*) die "repoUrl must not start with '-': $repo_url" ;; esac
case "$repo_ref" in -*) die "repoRef must not start with '-': $repo_ref" ;; esac
[ -z "$jump_host" ] || [ -z "$proxy_command" ] || die "set jumpHost or proxyCommand, not both"

case "$identity_file" in
  '~/'*) identity_file="$HOME/${identity_file#'~/'}" ;;
esac
if [ -n "$identity_file" ]; then
  case "$identity_file" in
    /*) ;;
    *) die "identityFile must be an absolute path or start with ~/, got: $identity_file" ;;
  esac
  [ -f "$identity_file" ] || die "identityFile does not exist: $identity_file"
fi
[ -n "$label" ] || label="$host"

# BatchMode: never prompt (Orca runs this without a terminal).
# StrictHostKeyChecking=yes: refuse an unknown or changed host key; record the
# key in known_hosts by hand first (docs/memory/dev-run-deploy.md).
ssh_opts=(-p "$ssh_port" -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15)
if [ -n "$identity_file" ]; then ssh_opts+=(-i "$identity_file" -o IdentitiesOnly=yes); fi
if [ -n "$jump_host" ]; then ssh_opts+=(-J "$jump_host"); fi
if [ -n "$proxy_command" ]; then ssh_opts+=(-o "ProxyCommand=$proxy_command"); fi

# Runs on the host, which is shared: nothing here may discard or move someone
# else's work. An existing checkout is only ever fast-forwarded, and only when
# it is clean and already on repoRef. Uncommitted changes, another branch, a
# detached HEAD, or local commits that origin does not have all mean "leave it
# exactly as it is and say so".
remote_sync='set -euo pipefail
export GIT_TERMINAL_PROMPT=0
command -v git >/dev/null 2>&1 || { echo "[ssh-create] git is not installed on the host" >&2; exit 1; }
if [ ! -d "$project_root/.git" ]; then
  if [ -e "$project_root" ]; then
    if ! entries="$(ls -A "$project_root")"; then
      echo "[ssh-create] cannot read $project_root; not touching it" >&2
      exit 1
    fi
    if [ -n "$entries" ]; then
      echo "[ssh-create] $project_root exists and is not a git checkout; not touching it" >&2
      exit 1
    fi
  fi
  mkdir -p "$(dirname "$project_root")"
  git clone --branch "$repo_ref" -- "$repo_url" "$project_root" >&2
fi
cd "$project_root"
current="$(git symbolic-ref --quiet --short HEAD || true)"
if ! changes="$(git status --porcelain --untracked-files=all)"; then
  echo "[ssh-create] git status failed in $project_root; not touching it" >&2
  exit 1
fi
if [ -n "$changes" ]; then
  echo "[ssh-create] $project_root has uncommitted changes; leaving the checkout as it is" >&2
elif [ "$current" != "$repo_ref" ]; then
  echo "[ssh-create] $project_root is on ${current:-a detached HEAD}, not $repo_ref; leaving the checkout as it is" >&2
else
  git fetch --prune origin >&2
  if git merge --ff-only "origin/$repo_ref" >&2; then
    echo "[ssh-create] $repo_ref at $(git rev-parse --short HEAD)" >&2
  else
    echo "[ssh-create] $repo_ref cannot be fast-forwarded to origin/$repo_ref (local commits); leaving the checkout as it is" >&2
  fi
fi
for tool in node npm java mvn gh opencode; do
  command -v "$tool" >/dev/null 2>&1 || echo "[ssh-create] warning: $tool is not installed on the host" >&2
done
echo ORCA_SSH_HOST_READY'

# printf %q quotes every value for the remote shell, so a space or quote in a
# path or ref cannot break out of the command. The script itself travels on
# stdin: %q would turn its newlines into $'...', which a login shell such as
# dash does not understand. That also keeps Orca's own stdin away from the host.
log "preparing $project_root on $ssh_username@$host:$ssh_port"
verdict="$(ssh "${ssh_opts[@]}" "$ssh_username@$host" "$(printf \
  'project_root=%q repo_url=%q repo_ref=%q bash -ls' \
  "$project_root" "$repo_url" "$repo_ref")" <<<"$remote_sync")" ||
  die "could not prepare the repo on $host (see the ssh output above)"
case "$verdict" in
  *ORCA_SSH_HOST_READY*) ;;
  *) die "the host did not confirm the repo is ready" ;;
esac

node -e '
  const [label, host, port, username, identityFile, jumpHost, proxyCommand, projectRoot] = process.argv.slice(1);
  const target = { label, host, port: Number(port), username };
  if (identityFile) {
    target.identityFile = identityFile;
    target.identitiesOnly = true;
  }
  if (jumpHost) target.jumpHost = jumpHost;
  if (proxyCommand) target.proxyCommand = proxyCommand;
  process.stdout.write(JSON.stringify({ schemaVersion: 1, connection: { type: "ssh", projectRoot, target } }) + "\n");
' "$label" "$host" "$ssh_port" "$ssh_username" "$identity_file" "$jump_host" "$proxy_command" "$project_root"
