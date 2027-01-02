#!/bin/sh
# nginxWebUI E-1003 雙機試車 — 部署腳本（從要下指令的機器執行，把指定映像部署到兩台）。
#
# 用途：讀同目錄 .env 的參數，對 TRIAL_NODES 裡的每台（最多兩台）：
#   1. 先跑環境檢查（用 ssh 把 check-env.sh 送進每台執行；兩台全部跑完，任一台缺項
#      就列出全部缺失後結束，不部署任何一台）
#   2. 送 compose 檔與 .env 到每台的 TRIAL_DIR
#   3. 拉映像、驗證映像內 nginx/keepalived 模組、docker compose up -d
#   4. 等容器健康、印出容器狀態與埠
#   逐台逐項印；任一台任一步失敗以非零結束，並印明是哪台哪步。
#
# 冪等：可重跑。埠已被「本堆疊自己的容器」佔用時環境檢查視為已部署，直接續跑；
#   已在跑的服務 up -d 不會動它。注意：主備已啟用時 VIP 會有人持有，環境檢查會擋下
#   重新部署 — 要重來請先在畫面停用主備，或在兩台各自 docker compose down -v 後重跑。
#
# 前置需求：
#   - 本機有 docker 指令與 compose v2（只用來做 compose config，不需要本機 daemon）
#   - 對每台的 ssh 免密登入（金鑰）；第一次連線請先手動 ssh 一次接受主機金鑰
#   - 每台上：目前使用者可用 docker（root 或 docker 群組）
#
# 用法：
#   sh deploy.sh [env檔]     # 預設讀同目錄 .env
#
# 範例：
#   cd docker/trial && cp .env.example .env && vim .env && sh deploy.sh
set -u

KDIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
DDIR=$(CDPATH='' cd -- "$KDIR/.." && pwd)
ENV_FILE="${1:-$KDIR/.env}"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=10"

PRODUCT_COMPOSE="$DDIR/docker-compose.yml"
TRIAL_COMPOSE="$KDIR/docker-compose.trial.yml"
CHECK_ENV="$KDIR/check-env.sh"

# ---- 讀 .env（不 source：這份檔也會原封送給 docker compose 用，這裡只挑需要的鍵）----
env_val() {
  key=$1
  val=$(sed -n "s/^${key}=//p" "$ENV_FILE" 2>/dev/null | head -1 | tr -d '\r')
  case "$val" in
    \"*) val=${val#\"}; val=${val%\"} ;;
    \'*) val=${val#\'}; val=${val%\'} ;;
  esac
  printf '%s' "$val"
}

# 值會被嵌進單引號的遠端指令裡，先驗成白名單字元（英數、@ . : / _ - 與空白）之外全部擋下；空值（未設定的選用欄位）放行
check_safe() {
  [ -n "$2" ] || return 0
  if ! printf '%s' "$2" | grep -qE "^[A-Za-z0-9@./:_ -]*$"; then
    echo "deploy: $1 含不允許的字元（只能英數、@ . : / _ - 與空白）：$2" >&2
    exit 2
  fi
}

if [ "$#" -gt 1 ] || [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  sed -n '2,/^set -u$/p' "$0" | sed '1d;$d;s/^#\{1\} \{0,1\}//'
  exit 0
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "deploy: 找不到 ${ENV_FILE}（先 cp .env.example .env 並填好）" >&2
  exit 2
fi
for f in "$PRODUCT_COMPOSE" "$TRIAL_COMPOSE" "$CHECK_ENV"; do
  [ -f "$f" ] || { echo "deploy: 找不到 $f" >&2; exit 2; }
done

TRIAL_NODES=$(env_val TRIAL_NODES)
TRIAL_VIP=$(env_val TRIAL_VIP)
TRIAL_APP_IMAGE=$(env_val TRIAL_APP_IMAGE)
TRIAL_DIR=$(env_val TRIAL_DIR)
POSTGRES_PASSWORD=$(env_val POSTGRES_PASSWORD)
[ -n "$TRIAL_DIR" ] || TRIAL_DIR=nginxwebui-trial

if [ -z "$TRIAL_NODES" ]; then
  echo "deploy: .env 的 TRIAL_NODES 是空的（要部署的機器，例：root@192.0.2.11 root@192.0.2.12）" >&2
  exit 2
fi
if [ -z "$POSTGRES_PASSWORD" ]; then
  echo "deploy: .env 的 POSTGRES_PASSWORD 是空的（docker compose 會直接報錯，先填好）" >&2
  exit 2
fi
if [ -z "$TRIAL_APP_IMAGE" ]; then
  echo "deploy: .env 的 TRIAL_APP_IMAGE 是空的（要部署的映像完整 ref）" >&2
  exit 2
fi
for pair in "TRIAL_NODES:$TRIAL_NODES" "TRIAL_VIP:$TRIAL_VIP" \
            "TRIAL_APP_IMAGE:$TRIAL_APP_IMAGE" "TRIAL_DIR:$TRIAL_DIR"; do
  check_safe "${pair%%:*}" "${pair#*:}"
done

# ---- 解析節點（最多兩台）----
N1=""; N2=""
n_count=0
for entry in $TRIAL_NODES; do
  n_count=$((n_count + 1))
  case $n_count in
    1) N1=$entry ;;
    2) N2=$entry ;;
    *) echo "deploy: TRIAL_NODES 最多兩台（主備只有兩台；單機驗證就填一台）" >&2; exit 2 ;;
  esac
done
host_of() { printf '%s' "$1" | sed 's/^.*@//'; }

# ---- 本機先驗 compose：映像清單（不需要 daemon）----
if ! docker compose version >/dev/null 2>&1; then
  echo "deploy: 本機沒有 docker compose v2（部署只需要它做 config 檢查，不需要 daemon）" >&2
  exit 2
fi
ALL_IMAGES=$(docker compose -f "$PRODUCT_COMPOSE" -f "$TRIAL_COMPOSE" \
  --env-file "$ENV_FILE" config --images 2>/dev/null || true)
if [ -z "$ALL_IMAGES" ]; then
  echo "deploy: docker compose config --images 沒有結果（POSTGRES_PASSWORD 之類必填值沒填好？）" >&2
  exit 2
fi
if ! printf '%s\n' "$ALL_IMAGES" | grep -qx "$TRIAL_APP_IMAGE"; then
  echo "deploy: 映像清單裡沒有 ${TRIAL_APP_IMAGE}（docker-compose.trial.yml 沒生效？）" >&2
  exit 2
fi
IMG_ARGS=""
for img in $ALL_IMAGES; do
  IMG_ARGS="$IMG_ARGS --image '$img'"
done

echo "== nginxWebUI E-1003 雙機試車部署 =="
echo "env 檔：$ENV_FILE"
echo "映像：$TRIAL_APP_IMAGE"
echo "節點：${TRIAL_NODES}（部署目錄 \$HOME/${TRIAL_DIR}）"
[ -n "$TRIAL_VIP" ] && echo "VIP：$TRIAL_VIP"

# ---- 第 1 階段：兩台環境檢查（全部跑完才繼續）----
env_rc_total=0
for entry in $TRIAL_NODES; do
  node_self=$(host_of "$entry")
  node_peer=""
  if [ "$entry" = "$N1" ] && [ -n "$N2" ]; then node_peer=$(host_of "$N2"); fi
  if [ "$entry" = "$N2" ]; then node_peer=$(host_of "$N1"); fi
  check_args=""
  [ -n "$TRIAL_VIP" ] && check_args="$check_args --vip '$TRIAL_VIP'"
  [ -n "$node_peer" ] && check_args="$check_args --peer '$node_peer'"
  check_args="$check_args --self '$node_self'$IMG_ARGS"
  echo
  echo "[$entry] 環境檢查（vip=${TRIAL_VIP:-未提供} peer=${node_peer:-無}）"
  $SSH "$entry" "sh -s -- $check_args" < "$CHECK_ENV"
  rc=$?
  if [ "$rc" = 0 ]; then
    echo "[$entry] 環境檢查 OK"
  else
    echo "[$entry] FAILED：環境檢查沒過（exit ${rc}；ssh 連不上也算這步）" >&2
    env_rc_total=1
  fi
done
if [ "$env_rc_total" != 0 ]; then
  echo "== 環境檢查未全過，不部署 ==" >&2
  exit 1
fi

# ---- 第 2 階段：逐台部署 ----
deploy_node() {
  entry=$1
  echo
  echo "[$entry] 開始部署"
  if ! $SSH "$entry" "umask 077 && mkdir -p '$TRIAL_DIR'"; then
    echo "[$entry] FAILED：第 1 步（建目錄 ${TRIAL_DIR}）失敗" >&2
    return 1
  fi
  echo "[$entry] 1/7 建目錄 OK"
  for f in "$PRODUCT_COMPOSE" "$TRIAL_COMPOSE"; do
    if ! $SSH "$entry" "umask 077 && cat > '$TRIAL_DIR/$(basename "$f")'" < "$f"; then
      echo "[$entry] FAILED：第 2 步（送 compose 檔 $(basename "$f")）失敗" >&2
      return 1
    fi
  done
  if ! $SSH "$entry" "umask 077 && cat > '$TRIAL_DIR/.env'" < "$ENV_FILE"; then
    echo "[$entry] FAILED：第 2 步（送 .env）失敗" >&2
    return 1
  fi
  echo "[$entry] 2/7 送檔 OK（docker-compose.yml、docker-compose.trial.yml、.env）"

  if ! $SSH "$entry" "cd '$TRIAL_DIR' && docker compose -f docker-compose.yml -f docker-compose.trial.yml pull"; then
    if $SSH "$entry" "docker image inspect '$TRIAL_APP_IMAGE' >/dev/null 2>&1"; then
      echo "[$entry] 3/7 拉映像：pull 失敗但 $TRIAL_APP_IMAGE 本機已有，續用本機的（離線或私有 registry？）"
    else
      echo "[$entry] FAILED：第 3 步（拉映像）失敗，且本機也沒有映像" >&2
      return 1
    fi
  else
    echo "[$entry] 3/7 拉映像 OK"
  fi

  mod_out=$($SSH "$entry" "docker run --rm --entrypoint sh '$TRIAL_APP_IMAGE' -c 'nginx -V 2>&1; echo ===MODULES===; ls /usr/lib/nginx/modules 2>&1; echo ===KEEPALIVED===; keepalived --version 2>&1; echo ===TOOLS===; echo ip=\$(command -v ip); echo arping=\$(command -v arping)'" 2>&1 || true)
  mod_missing=""
  for pair in "nginx 本體:nginx version" "stream 模組:ngx_stream_module.so" \
              "lua 模組:ngx_http_lua_module.so" "keepalived:Keepalived" "ip 指令:^ip=/." "arping 指令:^arping=/."; do
    label=${pair%%:*}; marker=${pair#*:}
    printf '%s\n' "$mod_out" | grep -q -- "$marker" || mod_missing="$mod_missing $label"
  done
  if [ -n "$mod_missing" ]; then
    echo "[$entry] FAILED：第 4 步（驗映像內模組）缺：$mod_missing" >&2
    printf '%s\n' "$mod_out" | tail -20 >&2
    return 1
  fi
  echo "[$entry] 4/7 映像模組驗證 OK（nginx stream/lua、keepalived、ip、arping）"

  if ! $SSH "$entry" "cd '$TRIAL_DIR' && docker compose -f docker-compose.yml -f docker-compose.trial.yml up -d --remove-orphans"; then
    echo "[$entry] FAILED：第 5 步（docker compose up）失敗" >&2
    $SSH "$entry" "cd '$TRIAL_DIR' && docker compose logs --tail 30" || true
    return 1
  fi
  echo "[$entry] 5/7 compose up OK"

  # 等容器健康：每 5 秒查一次，最多 240 秒（app healthcheck start_period 30s、interval 30s）
  healthy=0
  poll=0
  while [ "$poll" -lt 48 ]; do
    poll=$((poll + 1))
    ps_out=$($SSH "$entry" "cd '$TRIAL_DIR' && docker compose ps --all --format '{{.Name}} {{.State}} {{.Health}}'" 2>&1 || true)
    case "$ps_out" in
      *"template:"*|*"Error"*)
        echo "[$entry] FAILED：第 6 步（等健康）取不到容器狀態" >&2
        printf '%s\n' "$ps_out" | head -5 >&2
        return 1
        ;;
    esac
    bad=$(printf '%s\n' "$ps_out" | awk '$2 != "running" || ($3 != "healthy" && $3 != "")')
    if [ -z "$bad" ] && [ -n "$ps_out" ]; then
      healthy=1
      break
    fi
    printf '[$entry]   等待健康（%d/240 秒）：\n%s\n' "$((poll * 5))" "$(printf '%s\n' "$bad" | head -5)"
    sleep 5
  done
  if [ "$healthy" != 1 ]; then
    echo "[$entry] FAILED：第 6 步（等健康）逾時，容器狀態：" >&2
    $SSH "$entry" "cd '$TRIAL_DIR' && docker compose ps --all" || true
    $SSH "$entry" "cd '$TRIAL_DIR' && docker compose logs --tail 30" || true
    return 1
  fi
  printf '%s\n' "$ps_out" | sed "s/^/[$entry]   /"
  echo "[$entry] 6/7 容器健康 OK"

  echo "[$entry] 7/7 部署結果："
  $SSH "$entry" "cd '$TRIAL_DIR' && docker compose ps" || true
  ports_out=$($SSH "$entry" "ss -ltn 2>/dev/null | grep -E ':(12300|80|443)( |$)' || netstat -ltn 2>/dev/null | grep -E ':(12300|80|443)( |$)' || true" 2>/dev/null || true)
  if [ -n "$ports_out" ]; then
    printf '%s\n' "$ports_out" | sed "s/^/[$entry]   埠 /"
  else
    echo "[$entry]   埠：查不到 ss/netstat 輸出（請自行確認 12300/80/443 有在監聽）"
  fi
  http_code=$($SSH "$entry" "curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:12300/ 2>/dev/null || true" 2>/dev/null || true)
  if [ -n "$http_code" ] && [ "$http_code" != "000" ]; then
    echo "[$entry]   管理埠 http://127.0.0.1:12300/ 回 HTTP ${http_code}（任何狀態碼都代表 app 活著）"
  fi
  return 0
}

for entry in $TRIAL_NODES; do
  if ! deploy_node "$entry"; then
    echo "== 部署失敗，不再繼續下一台 ==" >&2
    exit 1
  fi
done

echo
echo "== 部署完成 =="
for entry in $TRIAL_NODES; do
  echo "  [$entry] 已就緒（兩台堆疊相同；主備要到兩台的畫面各輸入主 IP／備 IP／VIP 才會啟用）"
done
if [ -n "$TRIAL_VIP" ]; then
  echo "  試車 VIP：${TRIAL_VIP}（尚未啟用，兩台 keepalived 都在待命、不持有 VIP）"
fi
echo "  每台的首次啟動要在畫面走一次管理員設定精靈（兩台各自設定）。"
exit 0
