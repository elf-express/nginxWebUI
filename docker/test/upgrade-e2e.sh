#!/bin/sh
# 線上升版的真容器測試（E-1013）：用 docker/docker-compose.yml 起整個專案，經 upgrader 的 socket 升版、退回。
#   success            準備 → 更換 → 確認：全部換成新版，資料與設定都在，.env 是新版號
#   nginx-broken       新版網頁正常但 nginx 起不來：滿 180 秒後自己退回
#   rollback-fails     新版與舊版都起不來：failed，有步驟、原因與備份位置
#   restore-fails      資料庫備份壞掉：退回失敗，資料庫與設定都沒動
#   settings-fail      設定備份壞掉：同上
#   upgrader-restarts  更換與退回途中一再強制停掉升版服務，重啟後都接著做完
#   self-replace-fails 新映像跑不了升版服務：success 加 upgraderOld，其他容器維持新版
#   upgrader-unhealthy 新的升版服務寫了完成但 healthcheck 不過：換回舊的並補上 upgraderOld
#   以下都不更換容器，共用一個專案：
#   bad-requests       指定映像、舊版、不是最新版、格式不對、太大、相同 jobId 都拒絕；升版服務沒有對外的埠，只有它掛 docker.sock
#   prepare-only       只準備就停在 prepared；沒備妥就執行、jobId 不符都拒絕
#   pull-fails、no-space、backup-fails、old-compose-file  準備中止（stopped），原因分別是 pull、space、backup、compose
#   four-backups       第 4 次準備後只留最新 3 份備份
#   leaves-others-alone 整支跑完，主機上 nginxwebui 開頭的容器與資料卷（含每個檔的內容）沒有變；每次都檢查，沒有就先建
# 覆寫檔只換容器名、資料卷名、對外的埠與映像位址，另加登入要用的測試設定；crowdsec 換成只會 sleep 的小替身。
# 每個專案用隨機名稱，最多同時跑兩個，結束時（含 Ctrl-C、TERM）只刪自己的東西。Docker 的磁碟至少要有 5 GB 可用。
# 用法：sh docker/test/upgrade-e2e.sh <映像> [案例...]
#   NEW_IMAGE、BROKEN_IMAGE：已用 upgrade-images.sh 做好的 9.9.9 與 nginx 起不來的 9.9.9；沒給就自己做，做完刪掉。
set -u

NEW=9.9.9
NOT_PUBLISHED=9.9.10
NEEDS_COMPOSE=9.9.11
ALONE="nginx-broken upgrader-restarts upgrader-unhealthy self-replace-fails success rollback-fails restore-fails settings-fail"
SHARED="bad-requests prepare-only pull-fails no-space backup-fails old-compose-file four-backups"
OTHERS=leaves-others-alone
LABEL=com.docker.compose
CAPTCHA=1234
REPO=$(cd "$(dirname "$0")/../.." && pwd) || exit 1

random() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
RUN=$(random 8)
PG_PASS=pg$(random 16)
ADMIN_PASS=Aa1$(random 12)
# 名稱是清理時唯一的依據，亂數拿不到就不能開始
echo "$RUN $PG_PASS $ADMIN_PASS" | grep -Eqx '[0-9a-f]{16} pg[0-9a-f]{32} Aa1[0-9a-f]{24}' || { echo "no random names" >&2; exit 1; }
CHECKS=0
FAILS=0

say() { printf '%s\n' "$*" | sed -e "s/$PG_PASS/***/g" -e "s/$ADMIN_PASS/***/g"; }
short() { case $1 in *"
"*) echo "$(printf '%s\n' "$1" | grep -c .) lines" ;; *) printf '%s' "$1" | cut -c1-200 ;; esac; }
# 預期值是空的一律失敗：兩邊的指令都壞掉時也會「相同」
check() { # <名稱> <實際> <預期>
	CHECKS=$((CHECKS + 1))
	if [ -n "$3" ] && [ "$2" = "$3" ]; then
		say "PASS $1: $(short "$2")"
	else
		FAILS=$((FAILS + 1))
		say "FAIL $1: got [$2] want [$3]"
	fi
}
eventually() { # <名稱> <預期> <指令...>：最多等 60 秒
	what=$1 want=$2 n=0
	shift 2
	while got=$("$@"); [ "$got" != "$want" ] && [ $n -lt 60 ]; do n=$((n + 1)); sleep 1; done
	check "$what" "$got" "$want"
}
summary() { say "CASE $NAME: $CHECKS checks, $FAILS failed"; }
die() {
	FAILS=$((FAILS + 1))
	say "FAIL $*"
	diagnose
	summary
	exit 1
}

# ---------------------------------------------------------------- 一個專案的環境

P=nwui-upgrade-$RUN
WEB=$P-web
UPGRADER=$P-upgrader
READY=
REG=

dc() { (cd "$APP" && docker compose -p "$P" -f docker-compose.yml -f "$EXTRA/override.yml" --profile security --profile ha "$@" </dev/null 2>&1); }

setup() { # <新版映像>：已經起好就沿用
	[ -z "$READY" ] || return 0
	DIR=$(mktemp -d) || exit 1
	# 路徑故意有空白
	APP="$DIR/my app"
	EXTRA=$DIR/extra
	mkdir -p "$APP" "$EXTRA/tag" || exit 1
	docker run -d --name "$P-registry" -p 127.0.0.1::5000 registry:2 </dev/null >/dev/null || die "the registry did not start"
	REG=$(docker port "$P-registry" 5000/tcp | head -1)/nwui
	cp "$REPO/docker/docker-compose.yml" "$APP/" || exit 1
	write_files
	release $NEW

	docker tag "$BASE" "$REG/web:latest" && docker tag "$1" "$REG/web:$NEW" || die "the images are missing"
	docker build -q -t "$REG/web:$NEEDS_COMPOSE" - >/dev/null <<EOF || die "cannot build the image that needs a newer compose file"
FROM $1
LABEL com.elf-express.nginxwebui.compose-revision="2"
EOF
	for v in latest $NEW $NEEDS_COMPOSE; do
		docker build -q -t "$REG/guard:$v" - >/dev/null <<EOF || die "cannot build the crowdsec stand-in"
FROM alpine:3.25
RUN echo $v > /v
STOPSIGNAL SIGKILL
CMD ["sleep", "100000"]
EOF
	done
	for image in web:$NEW web:$NEEDS_COMPOSE guard:$NEW guard:$NEEDS_COMPOSE; do
		n=0
		until docker push -q "$REG/$image" </dev/null >/dev/null; do n=$((n + 1)); [ $n -lt 15 ] || die "cannot push $image"; sleep 1; done
		# 之後一定要從 registry 拉
		docker rmi "$REG/$image" >/dev/null || die "cannot remove $image"
	done

	dc up -d >"$EXTRA/up.log" || { say "$(tail -20 "$EXTRA/up.log")"; die "docker compose up failed"; }
	docker run -d --name "$P-client" --network none -v "${P}_upgrade:/upgrade" -v "${P}_data:/d" -v "${P}_backup:/backup:ro" \
		-v "$EXTRA/ask.js:/ask.js:ro" node:24-alpine sleep 100000 </dev/null >/dev/null || die "the client did not start"
	wait_healthy "$WEB" || die "nginxwebui did not get healthy"
	wait_healthy "$UPGRADER" || die "the upgrader did not get healthy"
	READY=yes
	check "services in the project" "$(containers | cut -d' ' -f1 | tr '\n' ' ')" "crowdsec github keepalived nginxwebui postgres upgrader "
	check "published ports" "$(published)" none
	check "networks" "$(networks)" "crowdsec=${P}_default github=${P}_default keepalived=host nginxwebui=${P}_default postgres=${P}_default upgrader=${P}_default "
	check "keepalived has nothing to start" "$(data '[ -e ha/keepalived.conf ] || echo none')" none
	check "fixed names in the compose files" "$(fixed_names)" none
	check "version before the upgrade" "$(remote_version)" "$OLD nginx=1"
}
# 有對外的埠的容器。keepalived 用主機網路，不適用這一項：由 networks 確認只有它這樣，而且沒有 ha/keepalived.conf 時它只會待命，不加 VIP
published() {
	# shellcheck disable=SC2046
	found=$(docker inspect -f "{{index .Config.Labels \"$LABEL.service\"}} {{len .HostConfig.PortBindings}}" $(docker ps -aq --filter "label=$LABEL.project=$P")) && [ -n "$found" ] || return 1
	printf '%s\n' "$found" | grep -v ' 0$' || echo none
}
networks() {
	# shellcheck disable=SC2046
	docker inspect -f "{{index .Config.Labels \"$LABEL.service\"}}={{.HostConfig.NetworkMode}}" $(docker ps -aq --filter "label=$LABEL.project=$P") | sort | tr '\n' ' '
}
# 合併後還沒換掉的容器名與資料卷名
fixed_names() {
	dc config > "$EXTRA/config.yml" && grep -q "container_name: $UPGRADER\$" "$EXTRA/config.yml" || return 1
	grep -E '^ *(container_)?name: "?nginxwebui' "$EXTRA/config.yml" || echo none
}

write_files() {
	cat > "$APP/.env" <<EOF
# 部署
POSTGRES_PASSWORD=$PG_PASS
NGINX_WEBUI_VERSION=latest
NWU_RELEASE_URL=http://github:8000/
ABUSEIPDB_API_KEY=
TZ=Europe/Paris
EOF
	chmod 640 "$APP/.env"
	cp -p "$APP/.env" "$EXTRA/env.before"
	cat > "$EXTRA/override.yml" <<EOF
services:
  nginxwebui:
    image: "$REG/web:\${NGINX_WEBUI_VERSION:-latest}"
    container_name: $WEB
    ports: !override []
    environment:
      init.admin: admin
      init.pass: $ADMIN_PASS
      project.testCaptcha: "$CAPTCHA"
      project.skipSeedFetch: "true"
  postgres:
    container_name: $P-postgres
  crowdsec:
    image: "$REG/guard:\${NGINX_WEBUI_VERSION:-latest}"
    container_name: $P-guard
    healthcheck: !override {disable: true}
  keepalived:
    image: "$REG/web:\${NGINX_WEBUI_VERSION:-latest}"
    container_name: $P-keepalived
  upgrader:
    image: "$REG/web:\${NGINX_WEBUI_VERSION:-latest}"
    container_name: $UPGRADER
  # 假的 GitHub：回 tag/v 裡的版號
  github:
    image: node:24-alpine
    container_name: $P-github
    init: true
    volumes: ["$EXTRA/tag:/tag:ro"]
    command: ["node", "-e", "require('http').createServer((q,r)=>{const t=require('fs').readFileSync('/tag/v','utf8').trim();r.end(JSON.stringify({tag_name:'v'+t,html_url:'https://github.com/elf-express/nginxWebUI/releases/tag/v'+t}))}).listen(8000)"]
volumes:
  nginxwebui_data: {name: ${P}_data}
  nginxwebui_log: {name: ${P}_log}
  postgres_data: {name: ${P}_pg}
  crowdsec_data: {name: ${P}_cs}
  nginxwebui_geoip: {name: ${P}_geoip}
  nginxwebui_waf: {name: ${P}_waf}
  nginxwebui_upgrade: {name: ${P}_upgrade}
  nginxwebui_backup: {name: ${P}_backup}
EOF
	cat > "$EXTRA/ask.js" <<'EOF'
const socket = require('net').connect('/upgrade/upgrader.sock');
let answer = '', error = '';
socket.on('data', (part) => answer += part).on('error', (e) => error = String(e)).on('close', () => console.log(answer.trim() || error));
socket.write(process.argv[2] + '\n');
EOF
}
release() { echo "$1" > "$EXTRA/tag/v"; }

# 只照 P 開頭找，所以 P 不是完整的隨機名稱就什麼都不刪
cleanup() {
	printf '%s\n' "$P" | grep -Eqx 'nwui-upgrade-[0-9a-f]{16}' || { say "unexpected project name [$P], nothing is removed"; return 1; }
	# 先停升版服務，才不會邊刪邊起容器
	docker rm -fv "$UPGRADER" >/dev/null 2>&1
	docker ps -aq --filter "name=^$P" | xargs -r docker rm -fv >/dev/null 2>&1
	docker ps -aq --filter "name=^$P" | xargs -r docker rm -fv >/dev/null 2>&1
	docker volume ls -q --filter "name=^$P" | xargs -r docker volume rm >/dev/null 2>&1
	docker network ls -q --filter "name=^$P" | xargs -r docker network rm >/dev/null 2>&1
	own_images | xargs -r docker rmi -f >/dev/null 2>&1
	[ -z "${DIR:-}" ] || rm -rf "$DIR"
}
# 標籤移走後，傳統映像庫會留下只有 digest 的參照，要用 repo@sha256 才刪得掉；不能用映像 ID，別的專案可能正在用同一個映像
own_images() {
	docker image ls --digests --format '{{.Repository}}:{{.Tag}} {{.Digest}}' | grep -e "^$P:" -e "^${REG:-$P}/" \
		| sed -e 's/:<none> \(sha256:.*\)$/@\1/' -e 's/ .*//' | sort -u
}
leftovers() {
	found=$(docker ps -a --filter "name=$P" --format '{{.Names}}' && docker volume ls -q --filter "name=$P" && docker network ls --filter "name=$P" --format '{{.Name}}' && docker image ls >/dev/null) || { echo "docker failed"; return; }
	found="$found$(own_images)"
	echo "${found:-none}"
}
diagnose() {
	say "--- containers"
	say "$(docker ps -a --filter "name=$P" --format '{{.Names}}  {{.Image}}  {{.Status}}' 2>&1)"
	for c in "$UPGRADER" "$WEB"; do say "--- log of $c"; say "$(docker logs --tail 40 "$c" 2>&1 | cut -c1-400)"; done
	say "--- progress: $(progress 2>&1)"
}

# ---------------------------------------------------------------- 讀現況

wait_healthy() {
	n=0
	while [ "$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null)" != healthy ]; do n=$((n + 1)); [ $n -le 180 ] || return 1; sleep 1; done
}
# 每個容器的服務名、ID、映像、啟動時間與重啟次數
containers() {
	ids=$(docker ps -aq --no-trunc --filter "label=$LABEL.project=$P") && [ -n "$ids" ] || return 1
	# shellcheck disable=SC2086
	docker inspect -f "{{index .Config.Labels \"$LABEL.service\"}} {{.Id}} {{.Config.Image}} {{.State.StartedAt}} {{.RestartCount}}" $ids | sort
}
id_of() { docker inspect -f '{{.Id}}' "$1"; }
image_of() { docker inspect -f '{{.Config.Image}}' "$1"; }
one_offs() { ids=$(docker ps -a --filter "name=^$P-upgrade-" --format '{{.Names}}') && echo "${ids:-none}"; }
jar_version() { docker exec "$1" unzip -p /home/nginxWebUI.jar META-INF/maven/com.cym/nginxWebUI/pom.properties </dev/null 2>/dev/null | sed -n 's/^version=//p'; }
guard_version() { docker exec "$P-guard" cat /v </dev/null; }

page() { path=$1; shift; docker exec "$WEB" curl -s -m 30 -b /tmp/e2e.cookie -c /tmp/e2e.cookie "$@" "http://127.0.0.1:8080/adminPage/$path" </dev/null; }
b64twice() { printf '%s' "$1" | base64 | tr -d '\n' | base64 | tr -d '\n'; }
# 登入後台讀 remote/version，印出「版號 nginx=有沒有在執行」
remote_version() {
	docker exec "$WEB" rm -f /tmp/e2e.cookie && page login -o /dev/null && page login/getCode -o /dev/null || { echo "no login page"; return; }
	token=$(docker exec "$WEB" awk '$6 == "NWUI_CSRF" { print $7 }' /tmp/e2e.cookie </dev/null)
	answer=$(page login/login -H "X-CSRF-Token: $token" --data-urlencode "name=$(b64twice admin)" --data-urlencode "pass=$(b64twice "$ADMIN_PASS")" \
		--data-urlencode "code=$(b64twice $CAPTCHA)")
	case $answer in *'"success":true'*) ;; *) echo "login failed: $answer"; return ;; esac
	answer=$(page remote/version)
	echo "$(printf '%s' "$answer" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p') nginx=$(printf '%s' "$answer" | sed -n 's/.*"nginx":\([0-9]*\).*/\1/p')"
}

sql() { docker exec "$P-postgres" psql -XAt -v ON_ERROR_STOP=1 -U nginxwebui -d nginxwebui -c "$1" </dev/null; }
databases() { sql "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE NOT datistemplate"; }
db_oid() { sql "SELECT oid FROM pg_database WHERE datname = 'nginxwebui'"; }
# 失敗時什麼都不印；\restrict 每次是不同的亂數
db_hash() {
	docker exec "$P-postgres" pg_dump -U nginxwebui -d nginxwebui </dev/null > "$EXTRA/dump.sql" && [ -s "$EXTRA/dump.sql" ] || return 1
	grep -v '^\\\(un\)\{0,1\}restrict ' "$EXTRA/dump.sql" | sha256sum
}
data() { docker exec -w /d "$P-client" sh -ec "$1" </dev/null; }
# 備份與退回會動到的設定：內容、擁有者、權限。temp 是 nginxWebUI 自己的暫存；退回用的資料夾另外由 own_folders 看
settings() { # <存到這個檔>
	data 'set -f; skip="-path ./ha -o -path ./log -o -path ./crowdsec-waf -o -path ./temp -o -path ./.nwui-upgrade-*"
		find . \( $skip \) -prune -o -type f -exec sha256sum {} + -o -type l -exec sh -c '\''echo "$1 -> $(readlink "$1")"'\'' sh {} \;
		find . \( $skip -o -path . \) -prune -o -exec stat -c "%u:%g %a %n" {} +' > "$1.raw" && sort "$1.raw" > "$1" || die "the settings cannot be read"
	grep -q ' ./conf.d/e2e.conf$' "$1" || die "the settings cannot be read"
}
same_files() { # <名稱> <檔> <檔>
	check "$1" "$([ -s "$2" ] && diff "$2" "$3" 2>&1 && echo same)" same
}
own_folders() { data 'ls -A | grep "^\.nwui-upgrade-" || echo none'; }
env_change() { diff "$EXTRA/env.before" "$APP/.env" | grep '^[<>]' | tr '\n' ' '; }

ask() { docker exec "$P-client" node /ask.js "$1" </dev/null; }
send() {
	ANSWER=$(ask "$1")
	say "  $(short "$1") -> $ANSWER"
}
progress() { docker exec "$P-client" cat /upgrade/progress.json </dev/null; }
field() { printf '%s' "$ANSWER" | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
warnings() { printf '%s' "$ANSWER" | grep -o '"warnings":\[[^]]*\]'; }
outcome() { echo "$(field phase)/$(field result)/$(field failedStep)/$(field reason)"; }
after_phase() { # 等到離開這些階段，結果放 ANSWER
	from=$(date +%s)
	while ANSWER=$(progress); printf '%s' "$ANSWER" | grep -qE "\"phase\":\"($1)\""; do
		[ $(($(date +%s) - from)) -lt 480 ] || break
		sleep 1
	done
	TOOK=$(($(date +%s) - from))
	say "  after ${TOOK}s -> $ANSWER"
}
backups() { docker exec "$P-client" sh -c 'cd /backup && found=$(ls -A) && echo ${found:-none}' </dev/null; }
backup_files() { docker exec "$P-client" sh -c 'cd "/backup/$1" && echo $(ls -A)' sh "$JOB" </dev/null; }
log_has() { docker logs "$UPGRADER" 2>&1 | grep -qF "$1" && echo yes; }

# ---------------------------------------------------------------- 共用步驟

mark_old() {
	data 'mkdir -p conf.d ha only-old; echo old > conf.d/e2e.conf; echo old > ha/e2e; echo old > only-old/file
		chown -R 1234:4321 only-old; chmod 640 only-old/file; ln -s conf.d/e2e.conf e2e-link' || die "cannot write the settings"
	sql "INSERT INTO setting (id, key, value) VALUES ('e2e-old', 'e2eOld', 'kept')" >/dev/null || die "cannot write the database"
	settings "$EXTRA/settings.before"
	POSTGRES_ID=$(id_of "$P-postgres")
	UPGRADER_ID=$(id_of "$UPGRADER")
}
mark_new() { # 新版寫進資料庫與設定的東西，退回後都要不見；ha/ 不退回
	data 'echo new > conf.d/e2e.conf; echo new > conf.d/added.conf; mkdir only-new; echo new > only-new/file; echo new > ha/e2e; rm -rf only-old' \
		|| die "cannot change the settings"
	sql "INSERT INTO setting (id, key, value) VALUES ('e2e-new', 'e2eNew', 'x'); UPDATE setting SET value = 'changed' WHERE id = 'e2e-old';
		CREATE TABLE e2e_new (a int)" >/dev/null || die "cannot change the database"
}

op() { send "{\"v\":1,\"op\":\"$1\",\"jobId\":\"$JOB\"}"; }
send_prepare() { # <版號>
	send "{\"v\":1,\"op\":\"prepare\",\"jobId\":\"$JOB\",\"version\":\"$1\"}"
	check "prepare is accepted" "$(field phase)$(field refused)" preparing
	after_phase preparing
}
prepare() {
	before=$(containers)
	send_prepare $NEW
	check "prepared" "$(outcome) $(field from) $(field to) $(field backupPath)" "prepared/// $OLD $NEW /backup/$JOB"
	check "no container was touched" "$(containers)" "$before"
	check "backup" "$(backup_files)" "context.json database.dump settings.tar"
	[ "$FAILS" -eq 0 ] || die "cannot go on after a failed check"
}
execute() { op execute; check "execute is accepted" "$(field phase)$(field refused)" executing; }
upgrade() { # 到 executed 為止。備妥後就停掉 registry：更換與退回都不能靠網路
	prepare
	docker stop "$P-registry" >/dev/null || die "the registry did not stop"
	execute
	after_phase executing
	check "executed" "$(outcome)" executed///
	check_new_version
}
rollback() { op rollback; check "rollback is accepted" "$(field phase)$(field refused)" rollingBack; }
confirm() {
	# 換掉自己之後，舊容器的日誌就看不到了
	docker logs "$UPGRADER" > "$EXTRA/old.log" 2>&1 || die "the log cannot be read"
	op confirm
	check "confirm is accepted" "$(field phase)$(field refused)" selfReplacing
	after_phase selfReplacing
}

check_new_version() {
	check "version after the upgrade" "$(remote_version)" "$NEW nginx=1"
	check "keepalived and crowdsec" "$(jar_version "$P-keepalived") $(guard_version)" "$NEW $NEW"
}
check_env_mode() { check "env file owner and mode" "$(stat -c '%u:%g %a' "$APP/.env")" "$(stat -c '%u:%g %a' "$EXTRA/env.before")"; }
check_upgraded() {
	eventually "one-off containers" none one_offs
	check_new_version
	check "data and settings are kept" "$(sql "SELECT value FROM setting WHERE id = 'e2e-old'") $(data 'echo $(cat conf.d/e2e.conf only-old/file e2e-link; stat -c "%u:%g %a" only-old/file)')" \
		"kept old old old 1234:4321 640"
	check "env file" "$(env_change)" "< NGINX_WEBUI_VERSION=latest > NGINX_WEBUI_VERSION=$NEW "
	check_env_mode
	check "postgres is the same container" "$(id_of "$P-postgres")" "$POSTGRES_ID"
	check "databases" "$(databases)" "nginxwebui postgres"
}
check_rolled_back() { # <結果>
	check "outcome" "$(outcome) $(field from) $(field to)" "$1 $OLD $NEW"
	check "version after the rollback" "$(remote_version)" "$OLD nginx=1"
	check "keepalived and crowdsec" "$(jar_version "$P-keepalived") $(guard_version)" "$OLD latest"
	check "images" "$(image_of "$WEB") $(image_of "$P-keepalived") $(image_of "$P-guard")" "$REG/web:$OLD $REG/web:$OLD $REG/guard:$OLD"
	send "{\"v\":1,\"op\":\"status\",\"jobId\":\"$JOB\",\"health\":true}"
	check "healthy" "$(printf '%s' "$ANSWER" | grep -o '"healthy":[a-z]*')" '"healthy":true'
	check_old_data
	check "databases" "$(databases)" "nginxwebui postgres"
	check "folders of the rollback" "$(own_folders)" none
	check "env file" "$(env_change)" "< NGINX_WEBUI_VERSION=latest > NGINX_WEBUI_VERSION=$OLD "
	check_env_mode
	check "postgres and upgrader are the same containers" "$(id_of "$P-postgres") $(id_of "$UPGRADER")" "$POSTGRES_ID $UPGRADER_ID"
	eventually "one-off containers" none one_offs
	check "backup is kept" "$(backup_files)" "context.json database.dump restored settings.tar"
}
check_old_data() { # 資料庫與設定是升版前的，ha/ 是最新的
	check "database is the one from before" \
		"$(sql "SELECT (SELECT value FROM setting WHERE id = 'e2e-old') || ' ' || (SELECT count(*) FROM setting WHERE id = 'e2e-new') || ' ' || (SELECT count(*) FROM pg_tables WHERE tablename = 'e2e_new')")" \
		"kept 0 0"
	settings "$EXTRA/settings.after"
	same_files "settings are the ones from before" "$EXTRA/settings.before" "$EXTRA/settings.after"
	check "ha is not touched" "$(data 'cat ha/e2e')" "${1:-new}"
}
check_failed() {
	check "outcome" "$(outcome) $(field backupPath)" "done/failed/rollback/rollback /backup/$JOB"
	same_files "env file" "$EXTRA/env.before" "$APP/.env"
	eventually "one-off containers" none one_offs
}
check_secrets() {
	context=$(docker exec "$P-client" cat "/backup/$JOB/context.json" </dev/null)
	{ cat "$EXTRA/old.log" 2>/dev/null; docker logs "$UPGRADER" 2>&1; progress; echo; echo "$context"; } > "$EXTRA/printed"
	check "log, progress and context were read" "$(for text in ' listening' "phase preparing" '"updatedAt":' '"createdAt":'; do grep -qF "$text" "$EXTRA/printed" && printf x; done)" xxxx
	check "passwords in them" "$(grep -c -e "$PG_PASS" -e "$ADMIN_PASS" "$EXTRA/printed")" 0
}

# ---------------------------------------------------------------- 案例

case_success() {
	setup "$NEW_IMAGE"
	mark_old
	first=$(containers)
	upgrade
	check "containers that were not replaced" "$(containers | grep -xF "$first" | cut -d' ' -f1 | tr '\n' ' ')" "github postgres upgrader "
	confirm
	eventually "one-off containers" none one_offs
	check "upgrader" "$(wait_healthy "$UPGRADER" && jar_version "$UPGRADER")" $NEW
	ANSWER=$(progress)
	check "outcome" "$(outcome) $(field from) $(field to) $(warnings)" "done/success// $OLD $NEW \"warnings\":[]"
	check_upgraded
	check_secrets
}

case_nginx_broken() {
	setup "$BROKEN_IMAGE"
	mark_old
	prepare
	docker stop "$P-registry" >/dev/null || die "the registry did not stop"
	execute
	n=0
	while [ "$(jar_version "$WEB")" != $NEW ] && [ $n -lt 60 ]; do n=$((n + 1)); sleep 1; done
	wait_healthy "$WEB"
	check "the broken version answers, without nginx" "$(remote_version)" "$NEW nginx=0"
	mark_new
	after_phase 'executing|rollingBack'
	check "it waited 180 seconds" "$(log_has 'not healthy after 180 seconds')" yes
	check_rolled_back done/rolledBack/health/health
	check_secrets
	dc up -d >/dev/null || die "docker compose up failed"
	wait_healthy "$WEB"
	check "a manual up keeps the old version" "$(remote_version) $(image_of "$WEB")" "$OLD nginx=1 $REG/web:$OLD"
}

case_rollback_fails() {
	docker build -q -t "$P:dead" - >/dev/null <<EOF || die "cannot build the image that does not start"
FROM $NEW_IMAGE
RUN rm "\$(command -v tini)"
EOF
	setup "$P:dead"
	mark_old
	prepare
	docker tag "$P:dead" "$REG/web:$OLD" || die "cannot replace the old image"
	execute
	after_phase 'executing|rollingBack'
	check "the new version did not start" "$(log_has 'execute failed at replace')" yes
	check_failed
	check "nginxwebui" "$(image_of "$WEB") $(docker inspect -f '{{.State.Running}}' "$WEB")" "$REG/web:$OLD false"
	check "backup" "$(backup_files)" "context.json database.dump restored settings.tar"
	check_old_data old
	check "the replaced database is kept" "$(sql "SELECT count(*) FROM pg_database WHERE datname LIKE 'nwui\_failed\_%'")" 1
	check "the replaced settings are kept" "$(own_folders | sed 's/-[0-9a-f]*$//')" .nwui-upgrade-old
	check_secrets
}

case_restore_fails() { broken_backup database.dump; }
case_settings_fail() { broken_backup settings.tar; }
broken_backup() { # <截斷的備份檔>
	setup "$NEW_IMAGE"
	mark_old
	upgrade
	mark_new
	docker exec "$UPGRADER" sh -ec 'size=$(stat -c %s "$1"); truncate -s $((size * 2 / 3)) "$1"' sh "/backup/$JOB/$1" </dev/null || die "cannot damage $1"
	docker stop "$WEB" >/dev/null || die "nginxwebui did not stop"
	oid=$(db_oid)
	hash=$(db_hash)
	settings "$EXTRA/settings.new"
	rollback
	after_phase rollingBack
	check_failed
	check "the backup is there" "$(backup_files)" "context.json database.dump settings.tar"
	check "database" "$(db_oid) $(db_hash)" "${oid:?} ${hash:?}"
	check "databases" "$(databases)" "nginxwebui postgres"
	settings "$EXTRA/settings.after"
	same_files "settings" "$EXTRA/settings.new" "$EXTRA/settings.after"
	check "folders of the rollback" "$(own_folders)" none
	check "the old version was not started" "$(docker inspect -f '{{.State.Status}}' "$WEB") $(image_of "$WEB")" "exited $REG/web:$NEW"
	check_secrets
}

works_on() { docker logs "$UPGRADER" 2>&1 | grep -c "phase $1"; }
case_upgrader_restarts() {
	setup "$NEW_IMAGE"
	mark_old
	prepare
	docker stop "$P-registry" >/dev/null || die "the registry did not stop"
	execute
	n=0
	while [ "$(one_offs)" = none ] && [ $n -lt 200 ]; do n=$((n + 1)); sleep 0.1; done
	docker kill "$UPGRADER" >/dev/null || die "the upgrader was not running"
	check "stopped while the containers are replaced" "$(progress | grep -o '"phase":"[A-Za-z]*"')" '"phase":"executing"'
	docker start "$UPGRADER" >/dev/null || die "the upgrader did not start"
	after_phase executing
	check "executed" "$(outcome)" executed///
	check "resumed" "$(works_on 'executing, resumed')" 1
	check_new_version

	mark_new
	rollback
	op confirm
	check "others are refused meanwhile" "$(field refused)" phase
	stopped=0
	seen=0
	# 每次都等它接著做之後才停，時間錯開就會停在不同的步驟
	for delay in 0.2 0.5 0.7 0.9 1 1.2 1.5 2 3 4; do
		n=0
		while [ "$(works_on rollingBack)" -le $seen ] && [ $n -lt 300 ]; do n=$((n + 1)); sleep 0.1; done
		seen=$(works_on rollingBack)
		sleep $delay
		if [ $delay = 1 ]; then docker restart "$UPGRADER" >/dev/null; else docker kill "$UPGRADER" >/dev/null; fi
		phase=$(progress | grep -o '"phase":"[A-Za-z]*"')
		say "  stopped ${delay}s after it went on: $phase databases=$(databases) own=$(own_folders | tr '\n' ' ') $(docker ps -a --filter "label=$LABEL.project=$P" --format "{{.Label \"$LABEL.service\"}}={{.State}}" | sort | tr '\n' ' ')"
		docker start "$UPGRADER" >/dev/null || die "the upgrader did not start"
		[ "$phase" = '"phase":"rollingBack"' ] || break
		stopped=$((stopped + 1))
	done
	check "interrupted at least 5 times" "$([ $stopped -ge 5 ] && echo yes)" yes
	after_phase rollingBack
	check_rolled_back done/rolledBack//
	check_secrets
}

case_self_replace_fails() {
	setup "$NEW_IMAGE"
	mark_old
	upgrade
	others=$(containers | grep -v '^upgrader ')
	docker tag alpine:3.25 "$REG/web:$NEW" || die "cannot replace the new image"
	confirm
	check "outcome" "$(outcome) $(warnings)" 'done/success// "warnings":["upgraderOld"]'
	check "upgrader is the old one" "$(wait_healthy "$UPGRADER" && jar_version "$UPGRADER")" "$OLD"
	check "the other containers are the same" "$(containers | grep -v '^upgrader ')" "$others"
	check_upgraded
	check_secrets
}

case_upgrader_unhealthy() {
	setup "$NEW_IMAGE"
	mark_old
	upgrade
	docker build -q -t "$REG/web:$NEW" - >/dev/null <<EOF || die "cannot build the unhealthy upgrader"
FROM $NEW_IMAGE
RUN java=\$(readlink -f "\$(command -v java)") && mv "\$java" "\$java.real" \
	&& printf '#!/bin/sh\ncase "\$*" in *"UpgraderMain health") exit 1 ;; esac\nexec "%s.real" "\$@"\n' "\$java" > "\$java" && chmod +x "\$java"
EOF
	confirm
	check "outcome of the new one" "$(outcome) $(warnings)" 'done/success// "warnings":[]'
	n=0
	while [ "$(jar_version "$UPGRADER")" != "$OLD" ] && [ $n -lt 240 ]; do n=$((n + 1)); sleep 1; done
	check "upgrader is the old one" "$(wait_healthy "$UPGRADER" && jar_version "$UPGRADER")" "$OLD"
	ANSWER=$(progress)
	check "outcome afterwards" "$(outcome) $(warnings)" 'done/success// "warnings":["upgraderOld"]'
	check_upgraded
	check_secrets
}

# ---- 不更換容器的，可以在同一個專案接著跑

refused() { # <說明> <代碼> <要求>
	send "$3"
	check "refused, $1" "$(field refused) $(field phase)" "$2 $PHASE"
	check "no container was touched" "$(containers)" "$SAME"
}
refused_prepare() { refused "$1" "$2" "{\"v\":1,\"op\":\"prepare\",\"jobId\":\"$JOB\",\"version\":\"$3\"$4}"; }
remember() {
	SAME=$(containers)
	KEPT=$(backups)
	send '{"v":1,"op":"status"}'
	PHASE=$(field phase)
}
finish_prepared() {
	op confirm
	check "confirm without execute only ends the job" "$(outcome)" done/stopped//
	check "no container was touched" "$(containers)" "$SAME"
}

case_bad_requests() {
	setup "$NEW_IMAGE"
	remember
	check "ports of the upgrader" "$(docker inspect -f '{{len .HostConfig.PortBindings}} {{len .NetworkSettings.Ports}}' "$UPGRADER")" "0 0"
	# shellcheck disable=SC2046
	check "containers with docker.sock" "$(docker inspect -f "{{\$c := .}}{{range .Mounts}}{{if eq .Destination \"/var/run/docker.sock\"}}{{index \$c.Config.Labels \"$LABEL.service\"}}{{end}}{{end}}" \
		$(docker ps -q --filter "label=$LABEL.project=$P") | grep .)" upgrader
	refused_prepare "image" request $NEW ',"image":"example.com/other:9.9.9"'
	refused_prepare "url" request $NEW ',"url":"http://example.com/"'
	refused_prepare "older version" version 1.0.0 ''
	refused_prepare "installed version" version "$OLD" ''
	refused_prepare "not the latest release" version 9.9.8 ''
	refused_prepare "newer than the latest release" version 10.0.0 ''
	for v in 9.9 9.9.9.9 latest v9.9.9 9.9.9-rc1 "$NEW@sha256:$(random 32)"; do refused_prepare "version $v" version "$v" ''; done
	refused "no version" version "{\"v\":1,\"op\":\"prepare\",\"jobId\":\"$JOB\"}"
	refused "more than 4 KB" request "{\"v\":1,$(printf '%4096s' ' ')\"op\":\"prepare\",\"jobId\":\"$JOB\",\"version\":\"$NEW\"}"
	refused "unknown operation" request "{\"v\":1,\"op\":\"pull\",\"jobId\":\"$JOB\",\"version\":\"$NEW\"}"
	refused "broken JSON" request "{\"v\":1,\"op\":\"prepare\""
	check "no backup was made" "$(backups)" "$KEPT"
	prepare
	finish_prepared
	PHASE=done
	refused_prepare "the same job again" jobId $NEW ''
	check_secrets
}

case_prepare_only() {
	setup "$NEW_IMAGE"
	data 'mkdir -p conf.d ha; echo old > conf.d/e2e.conf; echo old > ha/e2e' || die "cannot write the settings"
	sql "INSERT INTO setting (id, key, value) VALUES ('e2e-old', 'e2eOld', 'kept') ON CONFLICT DO NOTHING" >/dev/null || die "cannot write the database"
	remember
	refused "execute before prepare" phase "{\"v\":1,\"op\":\"execute\",\"jobId\":\"$JOB\"}"
	prepare
	check "row in the backup" "$(docker exec "$P-client" cat "/backup/$JOB/database.dump" </dev/null | docker exec -i "$P-postgres" pg_restore -a -t setting -f - | grep -c '^e2e-old.*kept')" 1
	check "files in the backup" "$(docker exec "$P-client" tar -tf "/backup/$JOB/settings.tar" </dev/null | grep -e '^\./conf\.d/e2e\.conf$' -e '^\./ha/' -e '^\./log/')" ./conf.d/e2e.conf
	PHASE=prepared
	refused "another job" jobId '{"v":1,"op":"execute","jobId":"another-job"}'
	refused "another job" phase "{\"v\":1,\"op\":\"prepare\",\"jobId\":\"another-job\",\"version\":\"$NEW\"}"
	ANSWER=$(progress)
	check "still prepared" "$(outcome) $(field jobId)" "prepared/// $JOB"
	finish_prepared
}

stops() { # <步驟> <版號> <日誌要有的字>
	send_prepare "$2"
	check "outcome" "$(outcome) $(field to)" "done/stopped/$1/$1 $2"
	check "no container was touched" "$(containers)" "$SAME"
	check "backups are the same" "$(backups)" "$KEPT"
	check "reason in the log" "$(log_has "prepare stopped at $1: $3")" yes
}
case_pull_fails() {
	setup "$NEW_IMAGE"
	remember
	release $NOT_PUBLISHED
	stops pull $NOT_PUBLISHED ''
	release $NEW
}
case_no_space() {
	setup "$NEW_IMAGE"
	remember
	# 空洞檔：設定看起來有 8000 GiB，實際不佔空間
	data 'truncate -s 8000G e2e-big' || die "cannot make the big file"
	stops space $NEW ''
	data 'rm e2e-big' || die "cannot remove the big file"
}
case_backup_fails() {
	setup "$NEW_IMAGE"
	remember
	docker exec "$P-postgres" sh -ec 'f=$(command -v pg_dump); mv "$f" "$f.away"' </dev/null || die "cannot remove pg_dump"
	stops backup $NEW ''
	docker exec "$P-postgres" sh -ec 'f=$(command -v pg_dump.away); mv "$f" "${f%.away}"' </dev/null || die "cannot put pg_dump back"
}
case_old_compose_file() {
	setup "$NEW_IMAGE"
	remember
	release $NEEDS_COMPOSE
	stops compose $NEEDS_COMPOSE 'the new image needs compose file revision 2, installed is 1'
	release $NEW
}

case_four_backups() {
	setup "$NEW_IMAGE"
	remember
	job=$JOB
	for n in 1 2 3 4; do
		JOB=$job-$n
		prepare
		finish_prepared
		[ $n -ne 3 ] || eventually "three backups" "$job-1 $job-2 $job-3" backups
	done
	eventually "still three, without the oldest" "$job-2 $job-3 $job-4" backups
}

# ---------------------------------------------------------------- 一個專案（由下面的主程式呼叫）

if [ "${1:-}" = --project ]; then
	shift
	trap 'cleanup' EXIT
	trap 'exit 130' INT
	trap 'exit 143' TERM
	ALL_FAILS=0
	for NAME; do
		CHECKS=0
		FAILS=0
		JOB=$NAME-$RUN
		run=case_$(printf '%s' "$NAME" | tr - _)
		command -v "$run" >/dev/null || die "there is no $run"
		"$run"
		[ "$CHECKS" -gt 0 ] || { FAILS=$((FAILS + 1)); say "FAIL $NAME checked nothing"; }
		[ "$FAILS" -eq 0 ] || diagnose
		summary
		ALL_FAILS=$((ALL_FAILS + FAILS))
	done
	cleanup
	FAILS=0
	check "left behind" "$(leftovers)" none
	[ $((ALL_FAILS + FAILS)) -eq 0 ]
	exit
fi

# ---------------------------------------------------------------- 主程式

[ $# -ge 1 ] || { say "usage: $0 <image> [case...]" >&2; exit 2; }
BASE=$1
shift
# shellcheck disable=SC2086
[ $# -gt 0 ] || set -- $ALONE $SHARED
TASKS= TOGETHER= WANTED=1
for name; do
	case " $ALONE | $SHARED | $OTHERS " in
	*" $name "*"|"*"|"*) TASKS="$TASKS $name" WANTED=$((WANTED + 1)) ;;
	*"|"*" $name "*"|"*) TOGETHER="$TOGETHER${TOGETHER:+,}$name" WANTED=$((WANTED + 1)) ;;
	*"|"*"|"*" $name "*) ;;
	*) say "unknown case: $name" >&2; exit 2 ;;
	esac
done
# 第二個開始，和最久的 nginx-broken 同時跑
case $TASKS in " nginx-broken "*) TASKS="nginx-broken $TOGETHER ${TASKS# nginx-broken }" ;; *) TASKS="$TOGETHER $TASKS" ;; esac
[ $WANTED -gt 1 ] || { say "$OTHERS needs another case to watch" >&2; exit 2; }

START=$(date +%s)
LOGS=$(mktemp -d) || exit 1
MADE= DECOY= DECOY_DATA= ONE= TWO=
end() {
	trap '' INT TERM
	for lane in $ONE $TWO; do kill -TERM "$lane" 2>/dev/null; done
	wait
	[ -z "$DECOY" ] || docker rm -fv "$DECOY" >/dev/null 2>&1
	[ -z "$DECOY_DATA" ] || docker volume rm nginxwebui_data >/dev/null 2>&1
	# shellcheck disable=SC2086
	[ -z "$MADE" ] || docker rmi $MADE >/dev/null 2>&1
	rm -rf "$LOGS"
}
trap end EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for image in registry:2 node:24-alpine alpine:3.25 postgres:18-alpine; do
	docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" || exit 1
done
OLD=$(docker run --rm --network none --entrypoint unzip "$BASE" -p /home/nginxWebUI.jar META-INF/maven/com.cym/nginxWebUI/pom.properties </dev/null | sed -n 's/^version=//p')
[ -n "$OLD" ] || { say "cannot read the version of $BASE" >&2; exit 1; }
make() { # <名稱> [broken]
	MADE="$MADE $1"
	sh "$REPO/docker/test/upgrade-images.sh" "$BASE" "$1" $NEW ${2:+"$2"} >/dev/null || { say "cannot make $1" >&2; exit 1; }
}
[ -n "${NEW_IMAGE:-}" ] || { NEW_IMAGE=nwui-upgrade-e2e:$RUN-new; make "$NEW_IMAGE"; }
[ -n "${BROKEN_IMAGE:-}" ] || { BROKEN_IMAGE=nwui-upgrade-e2e:$RUN-broken; make "$BROKEN_IMAGE" broken; }
export BASE OLD NEW_IMAGE BROKEN_IMAGE

# 別人的 nginxwebui* 容器與資料卷，寫到這個檔：容器的 ID 與啟動時間；每個卷唯讀掛上，列出路徑、擁有者、權限、大小、時間、連結與內容的雜湊
others() {
	names=$(docker ps -a --filter name=^nginxwebui --format '{{.Names}}') && volumes=$(docker volume ls -q --filter name=^nginxwebui) || return 1
	: > "$1"
	for name in $(printf '%s\n' "$names" | sort); do
		docker inspect -f 'container {{.Name}} {{.Id}} {{.State.Status}} {{.State.StartedAt}} {{.RestartCount}}' "$name" >> "$1" || return 1
	done
	for volume in $volumes; do
		docker volume inspect -f 'volume {{.Name}} {{.CreatedAt}}' "$volume" >> "$1" || return 1
		docker run --rm --network none -v "$volume:/d:ro" alpine:3.25 sh -ec 'set -o pipefail; cd /d
			find . -exec stat -c "entry $1 %n %u:%g %a %s %Y" {} +
			find . -type l -exec sh -c '\''echo "link $1 $2 -> $(readlink "$2")"'\'' sh "$1" {} \;
			find . -type f -exec sha256sum {} + | sed "s|^|content $1 |"' sh "$volume" </dev/null > "$1.volume" || return 1
		sort "$1.volume" >> "$1"
	done
}
count() { grep -c "^$1 " "$LOGS/others.before"; }
docker volume inspect nginxwebui_data >/dev/null 2>&1 || { docker volume create nginxwebui_data >/dev/null && DECOY_DATA=yes || exit 1; }
if ! docker container inspect nginxwebui >/dev/null 2>&1; then
	# 服務標籤也相同，只有專案不同
	DECOY=$(docker run -d --name nginxwebui --network none --stop-signal KILL --label $LABEL.project=nwui-other-$RUN --label $LABEL.service=nginxwebui \
		--label $LABEL.oneoff=False -v nginxwebui_data:/home/nginxWebUI alpine:3.25 sleep 100000 </dev/null) || exit 1
fi
[ -z "$DECOY_DATA" ] || docker run --rm --network none -v nginxwebui_data:/d alpine:3.25 sh -c "echo $RUN > /d/e2e" </dev/null || exit 1
others "$LOGS/others.before" || { say "cannot read the containers and volumes of others" >&2; exit 1; }

# 兩條線，各自拿下一個還沒人做的
lane() {
	project=
	trap '[ -z "$project" ] || { kill -TERM "$project"; wait "$project"; }; exit 143' TERM
	for task in $TASKS; do
		mkdir "$LOGS/$task.taken" 2>/dev/null || continue
		began=$(date +%s)
		# shellcheck disable=SC2046
		sh "$0" --project $(echo "$task" | tr , ' ') > "$LOGS/$task" 2>&1 &
		project=$!
		wait "$project"
		code=$?
		project=
		echo $code > "$LOGS/$task.exit"
		say "... $task: exit $code, $(($(date +%s) - began))s"
	done
}
lane & ONE=$!
lane & TWO=$!
wait "$ONE" "$TWO"
ONE= TWO=

BAD=0
for task in $TASKS; do
	code=$(cat "$LOGS/$task.exit" 2>/dev/null || echo none)
	say "=== $task (exit $code)"
	cat "$LOGS/$task"
	[ "$code" = 0 ] || BAD=$((BAD + 1))
done
NAME=$OTHERS
say "=== $NAME"
SEEN="$(count container) containers, $(count volume) volumes, contents of $(count content) files"
check "containers and volumes of others" "$(others "$LOGS/others.after" && diff "$LOGS/others.before" "$LOGS/others.after" && echo "$SEEN")" "$SEEN"
summary | tee "$LOGS/others"

say "--- summary"
for task in $TASKS others; do cat "$LOGS/$task"; done | grep '^CASE ' > "$LOGS/cases"
cat "$LOGS/cases"
PASSED=$(grep -c ' checks, 0 failed$' "$LOGS/cases")
say "cases: $PASSED of $WANTED passed, projects failed: $BAD, $(($(date +%s) - START))s"
[ "$PASSED" -eq "$WANTED" ] && [ "$BAD" -eq 0 ]
