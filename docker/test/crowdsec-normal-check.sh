#!/bin/sh
# Normal-operation check of the admin backend on a real compose stack with the security profile (E-988).
# Only normal requests are sent: admin API calls and one GET of the test site's home page. It checks:
#   1. the operation log lookup used by the checks, against fixed responses (no connection)
#   2. status: LAPI, bouncer key and machine login are all ok
#   3. creating a site is refused without the CSRF token (403) and accepted with it
#   4. the WAF rule list is available
#   5. the WAF event list answers and is empty
#   6. country rule off, config written and reloaded, and the test site's home page answers 200
# Nothing of an existing deployment is touched: project nwu-e988-check, own container names, own volumes, own network,
# no published ports. Everything is removed on exit (also on failure). Takes about 1 minute.
# Usage: sh docker/test/crowdsec-normal-check.sh <nginxwebui image> <nginxwebui-crowdsec image>
#   e.g. sh docker/test/crowdsec-normal-check.sh ghcr.io/elf-express/nginxwebui:5.10.22 ghcr.io/elf-express/nginxwebui-crowdsec:5.10.22
set -u
# Git Bash on Windows would otherwise rewrite the container paths below.
export MSYS_NO_PATHCONV=1
unset COMPOSE_PROFILES COMPOSE_FILE COMPOSE_PROJECT_NAME

NWU_IMAGE="${1:?usage: crowdsec-normal-check.sh <nginxwebui image> <crowdsec image>}"
CS_IMAGE="${2:?usage: crowdsec-normal-check.sh <nginxwebui image> <crowdsec image>}"

HERE="$(cd "$(dirname "$0")" && pwd)"
DOCKER_DIR="$(cd "$HERE/.." && pwd)"
PROJECT=nwu-e988-check
NET="${PROJECT}_default"
NWU="${PROJECT}-nginxwebui"
CS="${PROJECT}-crowdsec"
CLIENT="${PROJECT}-client"
# A documentation range (TEST-NET-2), not RFC 1918: CrowdSec's default whitelist drops events from private IPs.
SUBNET=198.51.100
IP_CLIENT=$SUBNET.60
HOST=e2e.test
ADMIN=admin
CAPTCHA=1234
HOME_DIR=/home/nginxWebUI

WORK="$(mktemp -d)"
native() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi
}
BASE="$(native "$DOCKER_DIR/docker-compose.yml")"
OVR="$(native "$WORK/override.yml")"
ENVF="$(native "$WORK/e2e.env")"

PASS_N=0
FAIL_N=0
pass() { PASS_N=$((PASS_N + 1)); echo "PASS [$1] $2"; }
fail() { FAIL_N=$((FAIL_N + 1)); echo "FAIL [$1] $2"; }
info() { echo "  .. $*"; }

dc() { docker compose -p "$PROJECT" --env-file "$ENVF" -f "$BASE" -f "$OVR" "$@"; }

cleanup() {
  docker rm -f "$CLIENT" >/dev/null 2>&1 || true
  dc --profile security down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

random_key() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
  fi
}

# Throwaway credentials, generated per run so no password lives in the repository.
ADMIN_PASS="Aa1$(random_key | cut -c1-24)"
PG_PASS="$(random_key)"
KEY="$(random_key)"
MACHINE_PASS="$(random_key)"

cat > "$WORK/e2e.env" <<EOF
NGINX_WEBUI_VERSION=e2e
E2E_NWU_IMAGE=$NWU_IMAGE
E2E_CS_IMAGE=$CS_IMAGE
CROWDSEC_BOUNCER_KEY=$KEY
CROWDSEC_MACHINE_PASSWORD=$MACHINE_PASS
ABUSEIPDB_API_KEY=
MCP_TOKEN=
POSTGRES_PASSWORD=$PG_PASS
EOF

# Test-only override: local images, own names, own volumes and subnet, no published ports, a preset admin and a
# fixed captcha for the API login, no outbound feeds (seed fetch / CrowdSec central API).
cat > "$WORK/override.yml" <<EOF
services:
  nginxwebui:
    image: \${E2E_NWU_IMAGE}
    container_name: $NWU
    ports: !reset []
    environment:
      BOOT_OPTIONS: >-
        --spring.database.type=postgresql
        --spring.datasource.url=jdbc:postgresql://postgres:5432/nginxwebui
        --spring.datasource.username=nginxwebui
        --spring.datasource.password=$PG_PASS
        --init.admin=$ADMIN
        --init.pass=$ADMIN_PASS
        --project.testCaptcha=$CAPTCHA
        --project.skipSeedFetch=true
  postgres:
    container_name: $PROJECT-postgres
    environment:
      - POSTGRES_PASSWORD=$PG_PASS
  crowdsec:
    image: \${E2E_CS_IMAGE}
    container_name: $CS
    environment:
      - DISABLE_ONLINE_API=true
networks:
  default:
    ipam:
      config:
        - subnet: $SUBNET.0/24
volumes:
  nginxwebui_data:
    name: ${PROJECT}_data
  nginxwebui_log:
    name: ${PROJECT}_log
  postgres_data:
    name: ${PROJECT}_postgres_data
  crowdsec_data:
    name: ${PROJECT}_crowdsec_data
  nginxwebui_geoip:
    name: ${PROJECT}_geoip
  nginxwebui_waf:
    name: ${PROJECT}_waf
  nginxwebui_upgrade:
    name: ${PROJECT}_upgrade
  nginxwebui_backup:
    name: ${PROJECT}_backup
EOF

# ---------- helpers ----------

# csrf_token : the token the backend handed out in the NWUI_CSRF cookie; empty before the first admin page is read
csrf_token() {
  docker exec "$NWU" awk '$6 == "NWUI_CSRF" { print $7 }' /tmp/e2e.cookie 2>/dev/null
}

# api <path> [curl args...] : admin API call from inside the nginxwebui container (session kept in a cookie jar).
# Every admin POST needs the CSRF token in the X-CSRF-Token header.
api() {
  p="$1"
  shift
  docker exec "$NWU" curl -s -m 60 -b /tmp/e2e.cookie -c /tmp/e2e.cookie -H "X-CSRF-Token: $(csrf_token)" "$@" \
    "http://127.0.0.1:8080$p"
}

# post_without_token <path> [curl args...] : the same admin POST without the CSRF token; prints only the HTTP code
post_without_token() {
  p="$1"
  shift
  docker exec "$NWU" curl -s -o /dev/null -w '%{http_code}' -m 60 -b /tmp/e2e.cookie "$@" "http://127.0.0.1:8080$p"
}

b64twice() { printf '%s' "$1" | base64 | tr -d '\n' | base64 | tr -d '\n'; }

wait_nwu() {
  i=0
  while [ "$i" -lt 90 ]; do
    code="$(docker exec "$NWU" curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/adminPage/login 2>/dev/null)"
    [ "$code" = "200" ] && return 0
    i=$((i + 1))
    sleep 2
  done
  echo "nginxWebUI did not come up within 180s"
  docker logs "$NWU" 2>&1 | tail -40
  return 1
}

login() {
  api /adminPage/login/getCode -o /dev/null
  r="$(api /adminPage/login/login --data-urlencode "name=$(b64twice "$ADMIN")" \
    --data-urlencode "pass=$(b64twice "$ADMIN_PASS")" --data-urlencode "code=$(b64twice "$CAPTCHA")")"
  case "$r" in
  *'"success":true'*)
    # the first read after login puts the CSRF token in the cookie jar, so the next request may be a POST
    api /adminPage/crowdsec/status -o /dev/null
    return 0
    ;;
  esac
  echo "login failed: $r"
  return 1
}

# apply: build the config from the database, write it (replace) and reload nginx, like the UI does
apply() {
  r="$(api /adminPage/conf/replace -X POST -d '')"
  case "$r" in
  *'"success":true'*) ;;
  *)
    echo "replace failed: $r"
    return 1
    ;;
  esac
  r="$(api /adminPage/conf/reload -X POST -d '')"
  case "$r" in
  *'[emerg]'* | *'[error]'*)
    echo "reload reported errors: $r"
    return 1
    ;;
  *'"success":true'*) ;;
  *)
    echo "reload failed: $r"
    return 1
    ;;
  esac
  sleep 3
  return 0
}

json_str() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }

cscli() { docker exec "$CS" cscli "$@"; }
ok() { case "$1" in *'"success":true'*) return 0 ;; esac; return 1; }

# oplog_has <text> : the operation log has an entry containing <text> (the list only has id, user and time, so read
# each entry through its detail endpoint)
oplog_has() {
  for oid in $(api "/adminPage/operateLog/pageData?curr=1&limit=100" | grep -o '"id":"[^"]*"' | cut -d '"' -f 4); do
    api /adminPage/operateLog/detail -d "id=$oid" | grep -qF "$1" && return 0
  done
  return 1
}

# fixed_log_has <text> : oplog_has against two fixed log entries; api is replaced inside the subshell only
fixed_log_has() (
  api() {
    case "$*" in
    '/adminPage/operateLog/pageData?curr=1&limit=100') echo '{"success":true,"obj":{"count":2,"records":[{"adminName":"admin","id":"101"},{"adminName":"admin","id":"102"}]}}' ;;
    '/adminPage/operateLog/detail -d id=101') echo '{"success":true,"obj":{"id":"101","afterConf":"first entry"}}' ;;
    '/adminPage/operateLog/detail -d id=102') echo '{"success":true,"obj":{"id":"102","afterConf":"second entry"}}' ;;
    *) echo "unexpected call: $*" >&2 ;;
    esac
  }
  oplog_has "$1"
)

# req : prints "<curl exit> <http code>" for a request from the client container (fixed IP) to the test site
req() {
  out="$(docker exec "$CLIENT" curl -g -s -o /dev/null -m 10 -H "Host: $HOST" -w '%{http_code}' "http://nginxwebui/")"
  rc=$?
  echo "$rc $out"
}

# ---------- 1. operation log lookup, fixed responses ----------
fixed_log_has "second entry"
hit=$?
fixed_log_has "no such entry"
miss=$?
if [ "$hit" -eq 0 ] && [ "$miss" -eq 1 ]; then
  pass 1 "operation log lookup: text in the second entry -> 0, text in no entry -> 1"
else
  fail 1 "operation log lookup: second entry -> $hit (want 0), no entry -> $miss (want 1)"
fi

# ---------- setup ----------
echo "== starting stack (project $PROJECT, $NWU_IMAGE + $CS_IMAGE, security profile)"
if ! dc --profile security up -d nginxwebui postgres crowdsec >"$WORK/up.log" 2>&1; then
  cat "$WORK/up.log"
  fail setup "docker compose up failed"
  exit 1
fi
wait_nwu || { fail setup "nginxwebui not ready"; exit 1; }
i=0
while [ "$i" -lt 60 ]; do
  cscli machines list -o raw 2>/dev/null | grep -q '^nginxwebui,' && cscli bouncers list -o raw 2>/dev/null | grep -q '^nginx,' && break
  i=$((i + 1))
  sleep 2
done
if ! cscli machines list -o raw 2>/dev/null | grep -q '^nginxwebui,'; then
  docker logs "$CS" 2>&1 | tail -30
  fail setup "machine nginxwebui not registered in crowdsec"
  exit 1
fi
login || { fail setup "admin login"; exit 1; }

# ---------- 2. status ----------
st="$(api /adminPage/crowdsec/status)"
if echo "$st" | grep -q '"lapi":"ok"' && echo "$st" | grep -q '"bouncerKey":"ok"' && echo "$st" | grep -q '"machine":"ok"'; then
  pass 2 "status: lapi, bouncer key and machine login ok"
else
  fail 2 "status: $st"
fi

# ---------- 3. create the test site: refused without the CSRF token, accepted with it ----------
docker exec "$NWU" sh -c "mkdir -p $HOME_DIR/e2e-www && echo e2e-ok > $HOME_DIR/e2e-www/index.html \
  && chmod o+x $HOME_DIR && chmod -R a+rX $HOME_DIR/e2e-www"
SERVER_JSON="{\"proxyType\":\"0\",\"listen\":\"80\",\"def\":\"1\",\"ipv6\":\"0\",\"serverName\":\"$HOST\",\"ssl\":\"0\",\"rewrite\":\"0\",\"http2\":\"0\",\"proxyProtocol\":\"0\",\"protocols\":\"TLSv1.2 TLSv1.3\",\"enable\":true}"
LOC_JSON="[{\"enable\":1,\"path\":\"/\",\"type\":1,\"rootType\":\"root\",\"rootPath\":\"$HOME_DIR/e2e-www\",\"rootPage\":\"index.html\",\"header\":0,\"websocket\":0,\"cros\":0,\"returnPath\":0,\"locationParamJson\":\"\"}]"
set -- --data-urlencode "serverJson=$SERVER_JSON" --data-urlencode "serverParamJson=" --data-urlencode "locationJson=$LOC_JSON"
denied="$(post_without_token /adminPage/server/addOver "$@")"
info "3 without token: HTTP $denied (want 403)"
r="$(api /adminPage/server/addOver "$@")"
info "3 with token: $r"
if [ "$denied" = "403" ] && ok "$r"; then
  pass 3 "server/addOver: 403 without the token, success with it"
else
  fail 3 "server/addOver: without token HTTP $denied (want 403); with token: $r"
fi

# ---------- 4. WAF rule list ----------
r="$(api /adminPage/crowdsecGuard/wafRules/list)"
if ok "$r" && echo "$r" | grep -q '"available":true'; then
  # only the rows of "rules" have a "category" field, the rows of "categories" do not
  pass 4 "WAF rule list available ($(echo "$r" | grep -o '"category":"' | wc -l | tr -d ' ') rules)"
else
  fail 4 "wafRules/list: $(echo "$r" | cut -c1-500)"
fi

# ---------- 5. WAF events ----------
r="$(api "/adminPage/crowdsecGuard/waf/events?days=0")"
if ok "$r" && echo "$r" | grep -q '"count":0[,}]' && echo "$r" | grep -q '"records":\[\]'; then
  pass 5 "WAF event list answers with 0 events"
else
  fail 5 "waf/events: $(echo "$r" | cut -c1-500)"
fi

# ---------- 6. country rule off, apply the config, home page ----------
# The seeded global GeoRule (allow mode) blocks every IP without a country, the client's documentation range included.
geo="$(api /adminPage/geo/detail)"
GEO_ID="$(echo "$geo" | json_str id)"
GEO_COUNTRIES="$(echo "$geo" | json_str countries)"
g="$(api /adminPage/geo/addOver --data-urlencode "id=$GEO_ID" -d mode=0 --data-urlencode "countries=$GEO_COUNTRIES" -d enable=false)"
apply
applied=$?
docker run -d --name "$CLIENT" --network "$NET" --ip "$IP_CLIENT" --entrypoint sleep "$NWU_IMAGE" 3600 >/dev/null
got=""
i=0
while [ "$i" -lt 15 ]; do
  got="$(req)"
  [ "$got" = "0 200" ] && break
  i=$((i + 1))
  sleep 3
done
if ok "$g" && [ "$applied" -eq 0 ] && [ "$got" = "0 200" ]; then
  pass 6 "country rule off, config applied, home page of $HOST -> 200"
else
  fail 6 "geo/addOver: $g; apply exit $applied; home page (curl exit, HTTP code): $got (want 0 200)"
fi

echo "crowdsec-normal-check: $PASS_N PASS, $FAIL_N FAIL"
[ "$FAIL_N" -eq 0 ]
