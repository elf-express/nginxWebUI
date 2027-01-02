#!/bin/sh
# nginxWebUI E-1003 雙機試車／煙霧部署 — 部署腳本（從要下指令的機器執行，例如 Mac 控制端）。
#
# 映像交付方式：tar 檔案匯入（沒有 registry）。由 deploy.sh 從建置機（TRIAL_SRC_HOST）
#   以 SSH 串流把單一映像 tar（TRIAL_SRC_TAR）分送到兩台（不在控制端落地）、核對
#   SHA-256、docker load、再核對主映像 image ID 與 postgres repo digest；
#   絕不 pull、絕不重建。任一台任一步失敗以非零結束，並印明是哪台哪步。
#
# 【四個獨立模式】不會連續跑；Test driver 依序自己叫（部署前置的硬關卡）：
#   sh deploy.sh load [env檔]
#       段1「載入與核對身分」：兩台先跑環境檢查（check-env.sh --phase host，兩台全部
#       跑完才繼續）→ 本機 compose config 驗證 → 檢查正式 compose／.env 不含 testCaptcha
#       （固定驗證碼只能存在 Test driver 的測試覆寫檔）→ 送 compose 檔與 .env →
#       串流 tar（目標機已有同路徑檔案時先核 SHA-256：一致跳過、不一致停）→
#       docker load → image ID／digest 核對。任一台不符就停，非零結束並印是哪台不符。
#   sh deploy.sh verify [env檔]
#       段2「一次性驗證容器」：兩台各跑隔離的一次性容器（--network none、無掛載、
#       不開埠、--rm、--tmpfs /home/nginxWebUI、覆寫 entrypoint）：
#       a) 預檢：nginx -V（完整編譯參數）、動態模組清單（≥20 且含必要 token）、
#          臨時湊的最小設定跑 nginx -t（只算預檢，不能代替 b）。
#       b) 正式快照驗證：BI 交付的 nginx-snapshot.tar 由本腳本以 stdin 串流餵進容器
#          （不落地、不留暫存）：先驗整包 SHA-256，再審 tar 成員（越界路徑、連結、
#          重複成員、雜湊不符任一即停、非零、不自動改），只還原 manifest 核可的
#          一般檔案；prefix 為空不傳 -p（e61978）。對快照設定跑 nginx -T 與 -t，
#          兩個 exit code 都要 0；-T 輸出原文不外傳，只記 SHA-256。
#       兩台的版本行、模組清單、-T 輸出 SHA-256 互相核對一致。
#       控制端需 python3（解析交付 manifest.json 的 snapshot 欄位）。
#   sh deploy.sh up [env檔]
#       段3「起服務」：逐台決定綁定位址（.env 的 TRIAL_BIND_IP，留空＝該台管理 IP）
#       → 先在台上以該位址跑 docker compose config（--format json）核對 80/443/12300
#       只綁該位址（0.0.0.0／:: 一律不允許；也順帶驗證 compose 支援 !override，≥v2.24）
#       → compose up -d（pull_policy: never，映像不存在直接報錯，不連 registry）→
#       等容器健康（最多 240 秒）→ docker inspect／docker port 逐項核對：容器實際
#       image ID／digest、埠綁定位址、去敏的 CMD／entrypoint／env 鍵／掛載紀錄。
#       任何不符非零停，不是印完繼續。不啟用主備：不動 VIP、iptables、網卡。
#       只有在兩台 verify 通過、Dispatcher 核對後才跑這段。
#   sh deploy.sh cleanup [env檔] [--apply]
#       段4「清場」：預設 dry-run，只印本批專屬資源清單（容器、資料卷、映像 tar、
#       部署檔案、可刪的載入映像）；加 --apply 才真的移除——本批資料卷（名稱帶
#       TRIAL_BATCH 標記）、映像 tar、compose 複本／.env／測試覆寫檔、部署目錄、
#       本批載入且沒有其他容器使用的映像；最後輸出「零殘留核對」證據（容器、卷、
#       目錄、80/443/12300 監聽、帳號資料隨卷移除）。不動無批次標記的既有資料。
#
# 【部署紀錄】每個模式都把批次、主機、時間、SHA、映像身分、offline 標記、基準
#   （TRIAL_BUILD_COMMIT）與差異、指令、exit code、結果與清理紀錄，逐行附加在
#   docker/trial/deploy-<TRIAL_BATCH>.log（控制端本地；*.log 已在 .gitignore），
#   Test driver 直接貼進證據。
#
# 【冪等】同一批（TRIAL_BATCH 相同）重跑安全：tar 已在且 SHA 一致就跳過、
#   compose up 對已在跑的服務不動它。換 TRIAL_BATCH＝全新專屬資料卷。
#
# 前置需求：
#   - 控制端有 docker 指令與 compose v2（compose config 驗證）與 python3（verify 段）
#   - 對兩台與建置機的 ssh 免密登入（金鑰；保留主機金鑰檢查，私鑰不上機）
#   - 每台上：docker compose ≥ v2.24（trial override 的 !override ports 替換）、
#     目前使用者可用 docker（root 或 docker 群組）
#   - 本腳本不在任何主機上跑任何建置：不 pull、不 build、不 push
#
# 用法：
#   sh deploy.sh <load|verify|up|cleanup> [env檔] [--apply]
#   預設讀同目錄 .env（見 .env.example；位址、映像、digest 全部參數化，檔內無帳密）
#
# 範例：
#   cd docker/trial && cp .env.example .env && vim .env
#   sh deploy.sh load && sh deploy.sh verify
#   （Dispatcher 核對後）sh deploy.sh up
#   （收尾）sh deploy.sh cleanup            # dry-run 看清單
#           sh deploy.sh cleanup --apply    # 真的清＋零殘留核對
set -u

MODE="${1:-}"
KDIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
DDIR=$(CDPATH='' cd -- "$KDIR/.." && pwd)
ENV_FILE=""
APPLY=0

PRODUCT_COMPOSE="$DDIR/docker-compose.yml"
TRIAL_COMPOSE="$KDIR/docker-compose.trial.yml"
CHECK_ENV="$KDIR/check-env.sh"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=10"

usage() {
  sed -n '2,/^set -u$/p' "$0" | sed '1d;s/^#\{1\} \{0,1\}//'
}

# 解析參數：mode [env檔] [--apply]
if [ -z "${MODE}" ] || [ "${MODE}" = "-h" ] || [ "${MODE}" = "--help" ]; then
  usage
  exit 0
fi
case "$MODE" in
  load|verify|up|cleanup) : ;;
  *)
    echo "deploy: 未知模式「${MODE}」（可用：load、verify、up、cleanup）" >&2
    exit 2
    ;;
esac
shift
for arg in "$@"; do
  case "$arg" in
    --apply)
      [ "$MODE" = cleanup ] || { echo "deploy: --apply 只能用於 cleanup 模式" >&2; exit 2; }
      APPLY=1
      ;;
    *)
      if [ -n "$ENV_FILE" ]; then
        echo "deploy: 多餘的參數 ${arg}（--help 看用法）" >&2
        exit 2
      fi
      ENV_FILE=$arg
      ;;
  esac
done
[ -n "$ENV_FILE" ] || ENV_FILE="$KDIR/.env"

# ---- 讀 .env（不 source：這份檔也會原封送給 docker compose 用）----
env_val() {
  key=$1
  val=$(sed -n "s/^${key}=//p" "$ENV_FILE" 2>/dev/null | head -1 | tr -d '\r')
  case "$val" in
    \"*) val=${val#\"}; val=${val%\"} ;;
    \'*) val=${val#\'}; val=${val%\'} ;;
  esac
  printf '%s' "$val"
}

# 值會被嵌進單引號的遠端指令裡，先驗成白名單字元（英數、@ . , : / _ - 與空白）之外全部擋下；空值放行
check_safe() {
  [ -n "$2" ] || return 0
  if ! printf '%s' "$2" | grep -qE '^[A-Za-z0-9@.,/:_ -]*$'; then
    echo "deploy: $1 含不允許的字元（只能英數、@ . , : / _ - 與空白）：$2" >&2
    exit 2
  fi
}

if [ ! -f "$ENV_FILE" ]; then
  echo "deploy: 找不到 ${ENV_FILE}（先 cp .env.example .env 並填好）" >&2
  exit 2
fi
for f in "$PRODUCT_COMPOSE" "$TRIAL_COMPOSE" "$CHECK_ENV"; do
  [ -f "$f" ] || { echo "deploy: 找不到 $f" >&2; exit 2; }
done

TRIAL_NODES=$(env_val TRIAL_NODES)
TRIAL_VIP=$(env_val TRIAL_VIP)
TRIAL_IFACE=$(env_val TRIAL_IFACE)
TRIAL_BIND_IP=$(env_val TRIAL_BIND_IP)
TRIAL_BATCH=$(env_val TRIAL_BATCH)
TRIAL_DIR=$(env_val TRIAL_DIR)
TRIAL_SRC_HOST=$(env_val TRIAL_SRC_HOST)
TRIAL_SRC_TAR=$(env_val TRIAL_SRC_TAR)
TRIAL_TAR_SHA256=$(env_val TRIAL_TAR_SHA256)
TRIAL_IMAGE_ID=$(env_val TRIAL_IMAGE_ID)
TRIAL_POSTGRES_DIGEST=$(env_val TRIAL_POSTGRES_DIGEST)
TRIAL_BUILD_COMMIT=$(env_val TRIAL_BUILD_COMMIT)
TRIAL_SNAPSHOT_TAR=$(env_val TRIAL_SNAPSHOT_TAR)
TRIAL_SNAPSHOT_MANIFEST=$(env_val TRIAL_SNAPSHOT_MANIFEST)
NGINX_WEBUI_VERSION=$(env_val NGINX_WEBUI_VERSION)
POSTGRES_PASSWORD=$(env_val POSTGRES_PASSWORD)
TRIAL_EXTRA_COMPOSE=$(env_val TRIAL_EXTRA_COMPOSE)

[ -n "$TRIAL_DIR" ] || TRIAL_DIR=e1003-trial
[ -n "$TRIAL_BATCH" ] || TRIAL_BATCH=trial
LOG="$KDIR/deploy-${TRIAL_BATCH}.log"
PROJECT_NAME=$(basename "$TRIAL_DIR")

for pair in "TRIAL_NODES:$TRIAL_NODES" "TRIAL_VIP:$TRIAL_VIP" "TRIAL_IFACE:$TRIAL_IFACE" \
            "TRIAL_BIND_IP:$TRIAL_BIND_IP" "TRIAL_BATCH:$TRIAL_BATCH" "TRIAL_DIR:$TRIAL_DIR" \
            "TRIAL_SRC_HOST:$TRIAL_SRC_HOST" "TRIAL_SRC_TAR:$TRIAL_SRC_TAR" \
            "TRIAL_TAR_SHA256:$TRIAL_TAR_SHA256" "TRIAL_IMAGE_ID:$TRIAL_IMAGE_ID" \
            "TRIAL_POSTGRES_DIGEST:$TRIAL_POSTGRES_DIGEST" "TRIAL_BUILD_COMMIT:$TRIAL_BUILD_COMMIT" \
            "TRIAL_SNAPSHOT_TAR:$TRIAL_SNAPSHOT_TAR" "TRIAL_SNAPSHOT_MANIFEST:$TRIAL_SNAPSHOT_MANIFEST" \
            "NGINX_WEBUI_VERSION:$NGINX_WEBUI_VERSION" "TRIAL_EXTRA_COMPOSE:$TRIAL_EXTRA_COMPOSE"; do
  check_safe "${pair%%:*}" "${pair#*:}"
done

APP_REF="ghcr.io/elf-express/nginxwebui:${NGINX_WEBUI_VERSION}"
PG_REF=postgres:18-alpine
REMOTE_TAR_REL="$TRIAL_DIR/nginxwebui.tar"

# ---- 解析節點（最多兩台）----
N1=""; N2=""
n_count=0
for entry in $TRIAL_NODES; do
  n_count=$((n_count + 1))
  case $n_count in
    1) N1=$entry ;;
    2) N2=$entry ;;
    *) echo "deploy: TRIAL_NODES 最多兩台（單機驗證就填一台）" >&2; exit 2 ;;
  esac
done
if [ -z "$N1" ]; then
  echo "deploy: .env 的 TRIAL_NODES 是空的（例：elf@192.168.25.153 elf@192.168.25.154）" >&2
  exit 2
fi
host_of() { printf '%s' "$1" | sed 's/^.*@//'; }

# 逐台綁定位址：.env 的 TRIAL_BIND_IP 有值用它（兩台同值），否則用該台的管理 IP
bind_ip_of() {
  if [ -n "$TRIAL_BIND_IP" ]; then printf '%s' "$TRIAL_BIND_IP"; else host_of "$1"; fi
}

# ---- compose 檔清單 ----
compose_files_local() {
  printf '%s' "-f $PRODUCT_COMPOSE -f $TRIAL_COMPOSE"
  if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
    # 本地有這個檔才送＋才在本機 config 疊第三層；沒有時只疊遠端層
    #（Test driver 的 deploy.mjs 也可能自己把覆寫檔寫到兩台的部署目錄）
    if [ -f "$TRIAL_EXTRA_COMPOSE" ]; then
      printf ' -f %s' "$TRIAL_EXTRA_COMPOSE"
    else
      echo "deploy: 提示：TRIAL_EXTRA_COMPOSE 指的檔在本機不存在（${TRIAL_EXTRA_COMPOSE}）——不送檔，兩台上同名檔由 Test driver 提供；up 段會核對它在台上" >&2
    fi
  fi
}
remote_compose_files() {
  # 遠端部署目錄裡的檔名（送檔時用 basename）
  printf '%s' "-f docker-compose.yml -f docker-compose.trial.yml"
  if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
    printf ' -f %s' "$(basename "$TRIAL_EXTRA_COMPOSE")"
  fi
}
remote_compose_files_tolerant() {
  # 同上，但覆寫檔不在台上時容忍（清場用：Test driver 可能已先刪掉它的覆寫檔。
  # $( ) 由遠端 shell 求值，檔在就帶 -f、不在就略過）
  printf '%s' "-f docker-compose.yml -f docker-compose.trial.yml"
  if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
    bn=$(basename "$TRIAL_EXTRA_COMPOSE")
    printf " \$( [ -f %s ] && printf -- '-f %s' || true )" "$bn" "$bn"
  fi
}
remote_deploy_files() {
  # 會送到兩台的檔名（不含 .env）
  printf '%s' "docker-compose.yml docker-compose.trial.yml"
  if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
    printf ' %s' "$(basename "$TRIAL_EXTRA_COMPOSE")"
  fi
}

# ---- 紀錄檔 ----
now_ms() {
  ms=$(date +%s%3N 2>/dev/null)
  case "$ms" in ''|*[!0-9]*) ms="$(date +%s 2>/dev/null)000" ;; esac
  printf '%s' "$ms"
}
log_line() {
  printf '%s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z') batch=${TRIAL_BATCH} $*" >> "$LOG"
  printf '[log] %s\n' "$*"
}

# ---- 本機 config 驗證（僅驗語法與合併結果；TRIAL_BIND_IP 用 127.0.0.1 代值，不代表真綁定）----
local_compose_config() {
  TRIAL_BIND_IP=127.0.0.1 eval docker compose "$(compose_files_local)" --env-file "'$ENV_FILE'" config
}

echo "== nginxWebUI E-1003 部署（mode: ${MODE}）=="
echo "env 檔：$ENV_FILE"
echo "節點：${TRIAL_NODES}（部署目錄 \$HOME/${TRIAL_DIR}，批次 ${TRIAL_BATCH}）"
[ -n "$TRIAL_VIP" ] && echo "VIP：${TRIAL_VIP}（部署不會動它）"
echo "綁定位址：$(if [ -n "$TRIAL_BIND_IP" ]; then printf '%s（兩台同值）' "$TRIAL_BIND_IP"; else printf '逐台＝各自的管理 IP（.env 的 TRIAL_BIND_IP 留空）'; fi)"
echo "紀錄：$LOG"

# ================================================================
# load 段 1：環境檢查 → 檔案檢查 → 送檔 → 串流 tar → SHA-256 → docker load → 身分核對
# ================================================================
if [ "$MODE" = load ]; then
  [ -n "$NGINX_WEBUI_VERSION" ] || { echo "deploy: .env 的 NGINX_WEBUI_VERSION 是空的（照交付 manifest 填映像 tag；沒有 latest 後備）" >&2; exit 2; }
  [ -n "$TRIAL_SRC_HOST" ] || { echo "deploy: .env 的 TRIAL_SRC_HOST 是空的（建置機 ssh 目標）" >&2; exit 2; }
  [ -n "$TRIAL_SRC_TAR" ] || { echo "deploy: .env 的 TRIAL_SRC_TAR 是空的（映像 tar 在建置機上的路徑）" >&2; exit 2; }
  [ -n "$TRIAL_TAR_SHA256" ] || { echo "deploy: .env 的 TRIAL_TAR_SHA256 是空的（照交付 manifest 填）" >&2; exit 2; }
  [ -n "$TRIAL_IMAGE_ID" ] || { echo "deploy: .env 的 TRIAL_IMAGE_ID 是空的（照交付 manifest 填）" >&2; exit 2; }
  [ -n "$TRIAL_POSTGRES_DIGEST" ] || { echo "deploy: .env 的 TRIAL_POSTGRES_DIGEST 是空的（照交付 manifest 填）" >&2; exit 2; }
  [ -n "$POSTGRES_PASSWORD" ] || { echo "deploy: .env 的 POSTGRES_PASSWORD 是空的" >&2; exit 2; }
  log_line "mode=load 開始 hosts='$TRIAL_NODES' offline=true baseline_build_commit=${TRIAL_BUILD_COMMIT:-未填} tar_sha256=$TRIAL_TAR_SHA256 expect_image_id=$TRIAL_IMAGE_ID expect_pg_digest=$TRIAL_POSTGRES_DIGEST app_ref=$APP_REF"

  # 0a. 本機 compose 驗證（不需要 daemon；TRIAL_BIND_IP 用 127.0.0.1 代值僅驗語法）
  if ! local_compose_config >/dev/null 2>&1; then
    echo "deploy: docker compose config 驗證失敗（.env 必填值沒填好？）" >&2
    local_compose_config 2>&1 | head -10 >&2
    exit 1
  fi
  echo "0/6 本機 compose config 驗證 OK（綁定位址以 up 段逐台核對）"
  log_line "step=local-compose-config exit=0"

  # 0b. 固定驗證碼不進正式檔（部署端第二道擋；Test driver 的 TRIAL_EXTRA_COMPOSE 是核准的測試覆寫，不在此限）
  for f in "$PRODUCT_COMPOSE" "$TRIAL_COMPOSE" "$ENV_FILE"; do
    if grep -qiE 'testcaptcha' "$f" 2>/dev/null; then
      echo "deploy FAILED：$f 內含 testCaptcha（固定驗證碼只能存在 Test driver 的測試覆寫檔，不進正式 compose 與 .env）" >&2
      log_line "step=captcha-check exit=1 file=$f result=含 testCaptcha"
      exit 1
    fi
  done
  echo "0/6 testCaptcha 檢查 OK（正式 compose 與 .env 都不含固定驗證碼）"
  log_line "step=captcha-check exit=0"

  # 1. 兩台環境檢查（host 階段；兩台全部跑完才繼續）
  H1=$($SSH "$N1" hostname 2>/dev/null | tr -d '\r\n' || true)
  H2=""
  [ -n "$N2" ] && H2=$($SSH "$N2" hostname 2>/dev/null | tr -d '\r\n' || true)
  env_rc_total=0
  for entry in $TRIAL_NODES; do
    node_self=$(host_of "$entry")
    node_peer=""
    node_peer_hn=""
    if [ "$entry" = "$N1" ] && [ -n "$N2" ]; then node_peer=$(host_of "$N2"); node_peer_hn=$H2; fi
    if [ "$entry" = "$N2" ]; then node_peer=$(host_of "$N1"); node_peer_hn=$H1; fi
    check_args="--phase host"
    [ -n "$TRIAL_VIP" ] && check_args="$check_args --vip '$TRIAL_VIP'"
    [ -n "$node_peer" ] && check_args="$check_args --peer '$node_peer'"
    check_args="$check_args --self '$node_self'"
    [ -n "$(bind_ip_of "$entry")" ] && check_args="$check_args --bind-ip '$(bind_ip_of "$entry")'"
    [ -n "$TRIAL_IFACE" ] && check_args="$check_args --iface '$TRIAL_IFACE'"
    [ -n "$node_peer_hn" ] && check_args="$check_args --peer-hostname '$node_peer_hn'"
    check_args="$check_args --ref-time $(now_ms) --image '$APP_REF' --image '$PG_REF'"
    echo
    echo "[$entry] 1/6 環境檢查（host 階段）"
    $SSH "$entry" "sh -s -- $check_args" < "$CHECK_ENV"
    rc=$?
    if [ "$rc" = 0 ]; then
      echo "[$entry] 環境檢查 OK"
      log_line "host=${entry} step=env-check exit=0"
    else
      echo "[$entry] FAILED：環境檢查沒過（exit ${rc}；ssh 連不上也算這步）" >&2
      log_line "host=${entry} step=env-check exit=$rc result=FAIL"
      env_rc_total=1
    fi
  done
  if [ "$env_rc_total" != 0 ]; then
    echo "== 環境檢查未全過，不部署 ==" >&2
    exit 1
  fi

  # 2～6：逐台送檔、串流、核對（任一台任一步失敗就停）
  for entry in $TRIAL_NODES; do
    echo
    echo "[$entry] 2/6 建目錄與送檔"
    if ! $SSH "$entry" "umask 077 && mkdir -p '$TRIAL_DIR'"; then
      echo "[$entry] FAILED：第 2 步（建目錄 ${TRIAL_DIR}）失敗" >&2
      exit 1
    fi
    for f in "$PRODUCT_COMPOSE" "$TRIAL_COMPOSE"; do
      if ! $SSH "$entry" "umask 077 && cat > '$TRIAL_DIR/$(basename "$f")'" < "$f"; then
        echo "[$entry] FAILED：第 2 步（送 $(basename "$f")）失敗" >&2
        exit 1
      fi
    done
    if [ -n "$TRIAL_EXTRA_COMPOSE" ] && [ -f "$TRIAL_EXTRA_COMPOSE" ]; then
      if ! $SSH "$entry" "umask 077 && cat > '$TRIAL_DIR/$(basename "$TRIAL_EXTRA_COMPOSE")'" < "$TRIAL_EXTRA_COMPOSE"; then
        echo "[$entry] FAILED：第 2 步（送 $(basename "$TRIAL_EXTRA_COMPOSE")）失敗" >&2
        exit 1
      fi
    fi
    if ! $SSH "$entry" "umask 077 && cat > '$TRIAL_DIR/.env'" < "$ENV_FILE"; then
      echo "[$entry] FAILED：第 2 步（送 .env）失敗" >&2
      exit 1
    fi
    echo "[$entry] 2/6 送檔 OK"
    log_line "host=${entry} step=ship-files exit=0 files=$(remote_deploy_files),.env"

    # 3. tar：已在就核對後跳過；沒有就從建置機串流（不在控制端落地、不覆寫既有檔案）
    tar_state=$($SSH "$entry" "if [ -f '$REMOTE_TAR_REL' ]; then echo EXISTS \$(sha256sum '$REMOTE_TAR_REL' | awk '{print \$1}'); else echo MISSING; fi" 2>/dev/null || true)
    case "$tar_state" in
      "EXISTS $TRIAL_TAR_SHA256")
        echo "[$entry] 3/6 映像 tar 已在且 SHA-256 一致，跳過傳輸"
        log_line "host=${entry} step=tar exit=0 result=skip-sha-match"
        ;;
      EXISTS*)
        got_sha=${tar_state#EXISTS }
        echo "[$entry] FAILED：第 3 步（映像 tar）目標機同路徑已有檔案但 SHA-256 不符（期望 ${TRIAL_TAR_SHA256}，實際 ${got_sha:-?}），不覆寫；請先用該檔所屬批次的 .env 跑 cleanup --apply 清掉再重跑" >&2
        log_line "host=${entry} step=tar exit=1 result=sha-mismatch expect=$TRIAL_TAR_SHA256 actual=${got_sha:-?} diff=不符"
        exit 1
        ;;
      MISSING)
        echo "[$entry] 3/6 串流映像 tar（$TRIAL_SRC_HOST:$TRIAL_SRC_TAR → \$HOME/${REMOTE_TAR_REL}）"
        if ! $SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SRC_TAR'" | $SSH "$entry" "umask 077 && cat > '$REMOTE_TAR_REL.part'"; then
          echo "[$entry] FAILED：第 3 步（串流 tar）失敗（建置機路徑不對、ssh 不通或磁碟滿）" >&2
          log_line "host=${entry} step=tar-stream exit=1"
          exit 1
        fi
        got_sha=$($SSH "$entry" "sha256sum '$REMOTE_TAR_REL.part' | awk '{print \$1}'" 2>/dev/null || true)
        if [ "$got_sha" != "$TRIAL_TAR_SHA256" ]; then
          echo "[$entry] FAILED：第 3 步（tar SHA-256）不符：期望 ${TRIAL_TAR_SHA256}，實際 ${got_sha:-?}" >&2
          $SSH "$entry" "rm -f '$REMOTE_TAR_REL.part'" || true
          log_line "host=${entry} step=tar-sha exit=1 expect=$TRIAL_TAR_SHA256 actual=${got_sha:-?} diff=不符"
          exit 1
        fi
        if ! $SSH "$entry" "mv -f '$REMOTE_TAR_REL.part' '$REMOTE_TAR_REL'"; then
          echo "[$entry] FAILED：第 3 步（tar 落名）失敗" >&2
          exit 1
        fi
        echo "[$entry] 3/6 tar SHA-256 一致：$got_sha"
        log_line "host=${entry} step=tar exit=0 sha256=$got_sha"
        ;;
      *)
        echo "[$entry] FAILED：第 3 步（查 tar 狀態）失敗：${tar_state:-無輸出}" >&2
        log_line "host=${entry} step=tar-state exit=1"
        exit 1
        ;;
    esac

    # 4. docker load（絕不 pull）
    load_out=$($SSH "$entry" "docker load -i '$REMOTE_TAR_REL'" 2>&1)
    load_rc=$?
    printf '%s\n' "$load_out" | sed "s/^/[$entry]   /"
    if [ "$load_rc" != 0 ]; then
      echo "[$entry] FAILED：第 4 步（docker load）exit $load_rc" >&2
      log_line "host=${entry} step=docker-load exit=$load_rc"
      exit 1
    fi
    log_line "host=${entry} step=docker-load exit=0 loaded='$(printf '%s' "$load_out" | tr '\n' ';' | cut -c1-200)'"

    # 5. 主映像 image ID 核對（本地 build 的映像沒有 repo digest，以 image ID 為準）
    got_id=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$APP_REF'" 2>/dev/null || true)
    if [ "$got_id" != "$TRIAL_IMAGE_ID" ]; then
      echo "[$entry] FAILED：第 5 步（主映像身分）不符：期望 ${TRIAL_IMAGE_ID}，實際 ${got_id:-（找不到 ${APP_REF}）}" >&2
      log_line "host=${entry} step=image-id exit=1 expect=$TRIAL_IMAGE_ID actual=${got_id:-missing} diff=不符"
      exit 1
    fi
    echo "[$entry] 5/6 主映像 image ID 一致：$got_id"
    log_line "host=${entry} step=image-id exit=0 identity=$got_id"

    # 6. postgres repo digest 核對
    got_dig=$($SSH "$entry" "docker image inspect --format '{{.RepoDigests}}' '$PG_REF'" 2>/dev/null || true)
    case "$got_dig" in
      *"$TRIAL_POSTGRES_DIGEST"*)
        echo "[$entry] 6/6 postgres digest 一致：$TRIAL_POSTGRES_DIGEST"
        log_line "host=${entry} step=pg-digest exit=0 digest=$TRIAL_POSTGRES_DIGEST"
        ;;
      *)
        echo "[$entry] FAILED：第 6 步（postgres digest）不符：期望含 ${TRIAL_POSTGRES_DIGEST}，實際 RepoDigests=（${got_dig:-空}）" >&2
        log_line "host=${entry} step=pg-digest exit=1 expect=$TRIAL_POSTGRES_DIGEST actual='(${got_dig:-empty})' diff=不符"
        exit 1
        ;;
    esac
    echo "[$entry] load 段完成（離線匯入，全程沒有 pull）"
  done
  echo
  echo "== load 段完成：兩台身分核對全部通過 =="
  echo "   下一步：sh deploy.sh verify（兩台跑一次性驗證容器），通過並由 Dispatcher 核對後再 up。"
  exit 0
fi

# ================================================================
# verify 段 2：預檢容器＋stdin 快照驗證容器（--network none）＋兩台比對
# ================================================================
if [ "$MODE" = verify ]; then
  [ -n "$NGINX_WEBUI_VERSION" ] || { echo "deploy: .env 的 NGINX_WEBUI_VERSION 是空的" >&2; exit 2; }
  [ -n "$TRIAL_SRC_HOST" ] || { echo "deploy: .env 的 TRIAL_SRC_HOST 是空的（verify 段要從建置機串流快照）" >&2; exit 2; }
  [ -n "$TRIAL_SNAPSHOT_TAR" ] || { echo "deploy: .env 的 TRIAL_SNAPSHOT_TAR 是空的（BI 交付的 nginx-snapshot.tar 在建置機上的路徑；臨時設定只算預檢，不能代替快照驗證）" >&2; exit 2; }
  [ -n "$TRIAL_SNAPSHOT_MANIFEST" ] || { echo "deploy: .env 的 TRIAL_SNAPSHOT_MANIFEST 是空的（交付 manifest.json 在建置機上的路徑；verify 段取 snapshot 欄位）" >&2; exit 2; }
  command -v python3 >/dev/null 2>&1 || { echo "deploy: 控制端需要 python3（解析 manifest.json 的 snapshot 欄位）" >&2; exit 2; }
  log_line "mode=verify 開始 hosts='$TRIAL_NODES' app_ref=$APP_REF baseline_build_commit=${TRIAL_BUILD_COMMIT:-未填} snapshot_tar=$TRIAL_SNAPSHOT_TAR snapshot_manifest=$TRIAL_SNAPSHOT_MANIFEST"

  # ---- 快照資訊：從建置機拿 manifest.json，取 snapshot 欄位並驗格式（值全過白名單才用）----
  # python 碼放變數、-c 帶入，stdin 留給管線進來的 manifest JSON
  SNAP_BN=$(basename "$TRIAL_SNAPSHOT_TAR")
  SNAP_PY=$(cat <<'PYEOF'
import json, re, sys
def die(msg):
    print(f"SNAP_ERROR={msg}")
    sys.exit(1)
try:
    m = json.load(sys.stdin)
except Exception as e:
    die(f"manifest-not-json:{e}")
s = m.get("snapshot")
if not isinstance(s, dict):
    die("no-snapshot-field")
file_ = s.get("file")
sha = s.get("sha256")
cfg = s.get("config")
pfx = s.get("prefix")
files = s.get("files")
if not isinstance(file_, str) or not file_:
    die("snapshot.file-empty")
if file_ != sys.argv[1]:
    die(f"snapshot.file-mismatch:{file_}")
if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", sha):
    die("snapshot.sha256-invalid")
safe = re.compile(r"^[A-Za-z0-9@.,/:_+-]+$")
if not isinstance(cfg, str) or not cfg.startswith("/") or not safe.match(cfg):
    die("snapshot.config-invalid")
if pfx is not None and pfx != "":
    if not isinstance(pfx, str) or not pfx.startswith("/") or not safe.match(pfx):
        die("snapshot.prefix-invalid")
else:
    pfx = ""
if not isinstance(files, list) or not files:
    die("snapshot.files-empty")
seen = set()
specs = []
for it in files:
    if not isinstance(it, dict):
        die("snapshot.files-item-invalid")
    member = it.get("member")
    path = it.get("path")
    fsha = it.get("sha256")
    if not isinstance(member, str) or not member or member.startswith("/") or ".." in member or not safe.match(member):
        die(f"snapshot.member-invalid:{member}")
    if member in seen:
        die(f"snapshot.member-duplicate:{member}")
    seen.add(member)
    if not isinstance(path, str) or not path.startswith("/") or ".." in path or not safe.match(path):
        die(f"snapshot.path-invalid:{member}")
    if not isinstance(fsha, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", fsha):
        die(f"snapshot.file-sha-invalid:{member}")
    specs.append(f"{member}|{path}|{fsha}")
print(f"SNAP_FILE={file_}")
print(f"SNAP_SHA={sha.lower()}")
print(f"SNAP_CONFIG={cfg}")
print(f"SNAP_PREFIX={pfx}")
for sp in specs:
    print(f"SNAP_SPEC={sp}")
PYEOF
)
  SNAP_INFO=$( ($SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SNAPSHOT_MANIFEST'") 2>/dev/null | python3 -c "$SNAP_PY" "$SNAP_BN" || true)
  if [ -z "$SNAP_INFO" ]; then
    echo "deploy FAILED：verify 段取不到／解析不了交付 manifest 的 snapshot 欄位（建置機路徑不對或格式不符）" >&2
    log_line "step=snapshot-manifest exit=1 result=取不到或解析失敗"
    exit 1
  fi
  case "$SNAP_INFO" in
    *SNAP_ERROR*)
      echo "deploy FAILED：manifest snapshot 欄位有問題：$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_ERROR=//p')" >&2
      log_line "step=snapshot-manifest exit=1 $(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_ERROR=//p')"
      exit 1
      ;;
  esac
  SNAP_SHA=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_SHA=//p')
  SNAP_CONFIG=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_CONFIG=//p')
  SNAP_PREFIX=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_PREFIX=//p')
  SNAP_SPECS=""
  for sp in $(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_SPEC=//p'); do
    SNAP_SPECS="$SNAP_SPECS '$sp'"
  done
  SNAP_N=$(printf '%s\n' "$SNAP_INFO" | grep -c '^SNAP_SPEC=' || true)
  echo "快照（manifest）：file=${SNAP_BN}、整包 SHA-256=${SNAP_SHA}、config=${SNAP_CONFIG}、prefix=${SNAP_PREFIX:-（空，不傳 -p）}、核准成員 $SNAP_N 個"
  log_line "step=snapshot-manifest exit=0 sha256=$SNAP_SHA config=$SNAP_CONFIG prefix='${SNAP_PREFIX:-}' members=$SNAP_N"

  # ---- 快照驗證容器腳本（stdin 只留給 tar；腳本與參數走 -c／argv；值都過白名單）----
  SNAP_RUNNER=$(cat <<'SNAPEOF'
set -e
EXPECT_SHA=$1; CFG=$2; PFX=$3; shift 3
PARG=""
[ -n "$PFX" ] && PARG="-p $PFX"
cat > /tmp/snap.tar
got=$(sha256sum /tmp/snap.tar | awk '{print $1}')
[ "$got" = "$EXPECT_SHA" ] || { echo SNAP_RESULT=sha-mismatch; exit 1; }
echo SNAP_SHA=OK
tar -tf /tmp/snap.tar > /tmp/members.txt
sort /tmp/members.txt | uniq -d | grep -q . && { echo SNAP_RESULT=duplicate-member; exit 1; }
for spec in "$@"; do printf '%s\n' "${spec%%|*}"; done | sort > /tmp/approved.txt
sort /tmp/members.txt > /tmp/m.sorted
extra=$(comm -23 /tmp/m.sorted /tmp/approved.txt)
[ -z "$extra" ] || { echo SNAP_RESULT=extra-member:$(printf '%s' "$extra" | head -1); exit 1; }
missing=$(comm -13 /tmp/m.sorted /tmp/approved.txt)
[ -z "$missing" ] || { echo SNAP_RESULT=missing-member:$(printf '%s' "$missing" | head -1); exit 1; }
mkdir -p /tmp/snapx
tar -xf /tmp/snap.tar -C /tmp/snapx
for spec in "$@"; do
  member=${spec%%|*}; rest=${spec#*|}; path=${rest%%|*}; sha=${rest#*|}
  t=$(tar -tvf /tmp/snap.tar | awk -v m="$member" '$NF == m {print $1}' | head -1 | cut -c1)
  [ "$t" = "-" ] || { echo SNAP_RESULT=not-regular:$(printf '%s' "$member" | head -1); exit 1; }
  g=$(sha256sum "/tmp/snapx/$member" | awk '{print $1}')
  [ "$g" = "$sha" ] || { echo SNAP_RESULT=member-sha:$(printf '%s' "$member" | head -1); exit 1; }
  mkdir -p "$(dirname "$path")"
  cp "/tmp/snapx/$member" "$path"
done
echo SNAP_RESTORED=$#
set +e
nginx -T -c "$CFG" $PARG > /tmp/T.out 2>&1
trc=$?
TSHA=$(sha256sum /tmp/T.out | awk '{print $1}')
nginx -t -c "$CFG" $PARG > /tmp/t.out 2>&1
trc2=$?
rm -rf /tmp/snap.tar /tmp/members.txt /tmp/approved.txt /tmp/m.sorted /tmp/snapx /tmp/T.out /tmp/t.out
echo T_EXIT=$trc
echo T_SHA=$TSHA
echo t_EXIT=$trc2
[ "$trc" = 0 ] && [ "$trc2" = 0 ] || exit 1
SNAPEOF
)

  # ---- 預檢腳本（臨時湊的最小設定；只算預檢，不能代替快照驗證）----
  VSCRIPT='nginx -V 2>&1
echo ===MODULES===
ls -1 /usr/lib/nginx/modules/*.so 2>/dev/null
ls -1 /etc/nginx/modules/*.so 2>/dev/null
echo ===T===
cat > /tmp/e1003-verify.conf
nginx -t -c /tmp/e1003-verify.conf -p /tmp/ 2>&1
echo T_EXIT=$?
rm -f /tmp/e1003-verify.conf'
  CONF_TEXT='include /etc/nginx/modules/*.conf;
events {}
http {}
stream {}
'
  verify_rc_total=0
  V_OUT_1=""; V_OUT_2=""; S_OUT_1=""; S_OUT_2=""
  v_index=0
  for entry in $TRIAL_NODES; do
    v_index=$((v_index + 1))
    echo
    echo "[$entry] a) 預檢容器（--network none、無掛載、--rm）：nginx -V、模組清單、臨時設定 -t（只算預檢）"
    out=$($SSH "$entry" "docker run --rm -i --network none --entrypoint sh '$APP_REF' -c '$VSCRIPT'" <<EOF 2>&1 || true
$CONF_TEXT
EOF
)
    eval "V_OUT_${v_index}=\$out"
    v_line=$(printf '%s\n' "$out" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    t_exit=$(printf '%s\n' "$out" | sed -n 's/^T_EXIT=//p' | tail -1)
    mods=$(printf '%s\n' "$out" | sed -n '/===MODULES===/,/===T===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u)
    mod_count=$(printf '%s\n' "$mods" | awk 'NF' | wc -l | tr -d ' ')
    mod_sha=$(printf '%s\n' "$mods" | sha256sum | awk '{print $1}')
    echo "[$entry]   nginx 版本：${v_line:-（沒抓到）}"
    echo "[$entry]   動態模組：${mod_count} 個，清單 SHA-256=${mod_sha}"
    echo "[$entry]   臨時設定 nginx -t（預檢）exit=${t_exit:-?}"
    if [ -z "$v_line" ]; then
      echo "[$entry] FAILED：預檢容器抓不到 nginx 版本字串" >&2
      log_line "host=${entry} step=verify-pre exit=1 item=nginx-version"
      verify_rc_total=1
    elif [ "${t_exit:-1}" != 0 ]; then
      echo "[$entry] FAILED：預檢 nginx -t 沒過（exit ${t_exit:-?}）" >&2
      log_line "host=${entry} step=verify-pre exit=1 item=nginx-t t_exit=${t_exit:-?}"
      verify_rc_total=1
    elif [ "${mod_count:-0}" -lt 20 ]; then
      echo "[$entry] FAILED：動態模組只有 ${mod_count} 個（需 ≥20）" >&2
      log_line "host=${entry} step=verify-pre exit=1 item=module-count count=$mod_count"
      verify_rc_total=1
    else
      miss=""
      for token in stream lua headers_more geoip2 brotli zstd ndk mail rtmp dynamic_upstream nchan vts; do
        printf '%s\n' "$mods" | grep -q -- "$token" || miss="$miss $token"
      done
      if [ -n "$miss" ]; then
        echo "[$entry] FAILED：缺必要模組名稱：$miss" >&2
        log_line "host=${entry} step=verify-pre exit=1 item=module-tokens missing='$miss'"
        verify_rc_total=1
      else
        echo "[$entry]   預檢通過（模組清單與臨時設定 -t 只算預檢；來源身分由 load 段核對、正式設定由 b) 快照驗證）"
        log_line "host=${entry} step=verify-pre exit=0 nginx='$v_line' modules=$mod_count modules_sha256=$mod_sha t_exit=0"
      fi
    fi

    echo "[$entry] b) 快照驗證容器（stdin 串流 $TRIAL_SRC_HOST:${TRIAL_SNAPSHOT_TAR}，不落地）"
    s_out=$($SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SNAPSHOT_TAR'" | $SSH "$entry" "docker run --rm -i --network none --entrypoint sh --tmpfs /home/nginxWebUI '$APP_REF' -c '$SNAP_RUNNER' snaprun '$SNAP_SHA' '$SNAP_CONFIG' '$SNAP_PREFIX'$SNAP_SPECS" 2>&1 || true)
    eval "S_OUT_${v_index}=\$s_out"
    snap_ok=$(printf '%s\n' "$s_out" | sed -n 's/^SNAP_SHA=OK$/OK/p')
    snap_result=$(printf '%s\n' "$s_out" | sed -n 's/^SNAP_RESULT=//p' | head -1)
    T_exit=$(printf '%s\n' "$s_out" | sed -n 's/^T_EXIT=//p' | tail -1)
    T_sha=$(printf '%s\n' "$s_out" | sed -n 's/^T_SHA=//p' | tail -1)
    t2_exit=$(printf '%s\n' "$s_out" | sed -n 's/^t_EXIT=//p' | tail -1)
    restored=$(printf '%s\n' "$s_out" | sed -n 's/^SNAP_RESTORED=//p' | tail -1)
    if [ "$snap_ok" != OK ] || [ -n "$snap_result" ]; then
      echo "[$entry] FAILED：快照驗證沒過：${snap_result:-（無輸出，容器沒起來？）}" >&2
      printf '%s\n' "$s_out" | sed "s/^/[$entry]   /" >&2
      log_line "host=${entry} step=verify-snapshot exit=1 result=${snap_result:-no-output}"
      verify_rc_total=1
    elif [ "${T_exit:-1}" != 0 ] || [ "${t2_exit:-1}" != 0 ]; then
      echo "[$entry] FAILED：快照設定 nginx -T／-t 沒過（-T exit=${T_exit:-?}、-t exit=${t2_exit:-?}）" >&2
      log_line "host=${entry} step=verify-snapshot exit=1 T_exit=${T_exit:-?} t_exit=${t2_exit:-?} T_sha256=${T_sha:-}"
      verify_rc_total=1
    elif [ -z "$T_sha" ]; then
      echo "[$entry] FAILED：快照驗證沒抓到 -T 輸出 SHA-256" >&2
      log_line "host=${entry} step=verify-snapshot exit=1 item=T-sha-missing"
      verify_rc_total=1
    else
      echo "[$entry]   快照驗證通過：整包 SHA 一致、還原 ${restored:-?} 個核准成員、nginx -T/-t exit 0、-T 輸出 SHA-256=${T_sha}（原文不外傳）"
      log_line "host=${entry} step=verify-snapshot exit=0 snapshot_sha256=$SNAP_SHA restored=${restored:-?} T_exit=0 t_exit=0 T_sha256=$T_sha"
    fi
  done

  # 兩台比對（預檢版本行＋模組清單＋快照 -T 輸出）
  if [ -n "$N2" ]; then
    v1_line=$(printf '%s\n' "$V_OUT_1" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    v2_line=$(printf '%s\n' "$V_OUT_2" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    m1=$(printf '%s\n' "$V_OUT_1" | sed -n '/===MODULES===/,/===T===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u | sha256sum | awk '{print $1}')
    m2=$(printf '%s\n' "$V_OUT_2" | sed -n '/===MODULES===/,/===T===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u | sha256sum | awk '{print $1}')
    T1=$(printf '%s\n' "$S_OUT_1" | sed -n 's/^T_SHA=//p' | tail -1)
    T2=$(printf '%s\n' "$S_OUT_2" | sed -n 's/^T_SHA=//p' | tail -1)
    echo
    if [ "$v1_line" = "$v2_line" ] && [ "$m1" = "$m2" ] && [ "$T1" = "$T2" ] && [ -n "$T1" ]; then
      echo "兩台比對：nginx 版本、模組清單（modules_sha256=${m1}）與快照 -T 輸出（T_sha256=${T1}）完全相同"
      log_line "step=compare exit=0 result=兩台相同 modules_sha256=$m1 T_sha256=$T1"
    else
      echo "兩台比對 FAILED：版本「${v1_line}」vs「${v2_line}」；模組 SHA「${m1}」vs「${m2}」；快照 -T SHA「${T1}」vs「${T2}」" >&2
      log_line "step=compare exit=1 result=兩台不同 nginx1='$v1_line' nginx2='$v2_line' modules_sha256_1=$m1 modules_sha256_2=$m2 T_sha256_1=$T1 T_sha256_2=$T2 diff=不符"
      verify_rc_total=1
    fi
  fi
  if [ "$verify_rc_total" != 0 ]; then
    echo "== verify 段未通過 ==" >&2
    exit 1
  fi
  echo "== verify 段完成：把上面的結果與 $LOG 交 Dispatcher 核對（模組檢查不代替來源驗證，兩者都過了才繼續），通過後再 sh deploy.sh up =="
  exit 0
fi

# ================================================================
# up 段 3：逐台綁定核對 → compose up → 等健康 → inspect 核對（不啟用主備）
# ================================================================
if [ "$MODE" = up ]; then
  [ -n "$NGINX_WEBUI_VERSION" ] || { echo "deploy: .env 的 NGINX_WEBUI_VERSION 是空的" >&2; exit 2; }
  log_line "mode=up 開始 hosts='$TRIAL_NODES' app_ref=$APP_REF"
  # config 綁定核對的 python 碼（-c 帶入，stdin 留給 config JSON）
  CFG_PY=$(cat <<'PYEOF'
import json, sys
bind = sys.argv[1]
c = json.load(sys.stdin)
svcs = c.get("services", {})
if "keepalived" not in svcs or "nginxwebui" not in svcs or "postgres" not in svcs:
    print("CFG_FAIL=missing-service")
    sys.exit(1)
ports = svcs["nginxwebui"].get("ports", [])
if not ports:
    print("CFG_FAIL=no-ports")
    sys.exit(1)
want = {"8080": "12300", "80": "80", "443": "443"}
got = {}
bad = []
for p in ports:
    hip = p.get("host_ip", "")
    pub = str(p.get("published", ""))
    tgt = str(p.get("target", ""))
    if hip in ("", "0.0.0.0", "::") or hip != bind:
        bad.append(f"{tgt}->{pub}@{hip or 'all'}")
    else:
        got[tgt] = pub
for tgt, pub in want.items():
    if got.get(tgt) != pub:
        bad.append(f"missing {tgt}->{pub}")
if bad:
    print("CFG_FAIL=" + ",".join(bad))
    sys.exit(1)
print("CFG_OK")
PYEOF
)
  for entry in $TRIAL_NODES; do
    bind_ip=$(bind_ip_of "$entry")
    echo
    echo "[$entry] 綁定位址：${bind_ip}（80/443/12300 只開在它上面；0.0.0.0/:: 一律不允許）"

    # 0. 設了測試覆寫檔時，核對它確實在這台的部署目錄上（Test driver 的 deploy.mjs
    #    負責寫入；不在就停，不能悄悄少疊一層讓固定碼沒生效）
    if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
      obn=$(basename "$TRIAL_EXTRA_COMPOSE")
      ohas=$($SSH "$entry" "[ -f '$TRIAL_DIR/$obn' ] && echo yes || echo no" 2>/dev/null || true)
      if [ "$ohas" != yes ]; then
        echo "[$entry] FAILED：設了 TRIAL_EXTRA_COMPOSE 但 \$HOME/$TRIAL_DIR/$obn 不在這台上（Test driver 要先把測試覆寫檔寫進來，或把本地檔放好由 load 段送）" >&2
        log_line "host=${entry} step=extra-compose-check exit=1 file=$obn"
        exit 1
      fi
      echo "[$entry] 0/4 測試覆寫檔在台上：$obn"
      log_line "host=${entry} step=extra-compose-check exit=0 file=$obn"
    fi

    # 1. compose config 核對（順帶驗證該台 compose 支援 !override；≥v2.24）
    cfg_json=$($SSH "$entry" "cd '$TRIAL_DIR' && TRIAL_BIND_IP='$bind_ip' docker compose $(remote_compose_files) config --format json" 2>/dev/null || true)
    cfg_rc=$(printf '%s' "$cfg_json" | python3 -c "$CFG_PY" "$bind_ip" 2>/dev/null || true)
    if [ "$cfg_rc" != "CFG_OK" ]; then
      echo "[$entry] FAILED：compose config 綁定核對沒過：${cfg_rc:-（config 跑不動：compose 太舊不支援 !override？或 .env 值缺）}" >&2
      log_line "host=${entry} step=config-bind exit=1 bind_ip=$bind_ip result='${cfg_rc:-no-config}'"
      exit 1
    fi
    echo "[$entry] 1/4 compose config 綁定核對 OK（三埠全綁 ${bind_ip}，無 0.0.0.0/::）"
    log_line "host=${entry} step=config-bind exit=0 bind_ip=$bind_ip"

    # 2. compose up -d（pull_policy never；映像不存在會直接報錯，不連 registry）
    echo "[$entry] 2/4 compose up -d"
    if ! $SSH "$entry" "cd '$TRIAL_DIR' && TRIAL_BIND_IP='$bind_ip' docker compose $(remote_compose_files) up -d"; then
      echo "[$entry] FAILED：compose up 失敗" >&2
      $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) logs --tail 30" || true
      log_line "host=${entry} step=up exit=1"
      exit 1
    fi
    log_line "host=${entry} step=up exit=0 bind_ip=$bind_ip"

    # 3. 等容器健康：每 5 秒查一次，最多 240 秒
    healthy=0
    poll=0
    ps_out=""
    while [ "$poll" -lt 48 ]; do
      poll=$((poll + 1))
      ps_out=$($SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) ps --all --format '{{.Name}} {{.State}} {{.Health}}'" 2>&1 || true)
      case "$ps_out" in
        *"template:"*|*"Error"*|*"no configuration file"*)
          echo "[$entry] FAILED：取不到容器狀態" >&2
          printf '%s\n' "$ps_out" | head -5 >&2
          log_line "host=${entry} step=wait-healthy exit=1"
          exit 1
          ;;
      esac
      bad=$(printf '%s\n' "$ps_out" | awk '$2 != "running" || ($3 != "healthy" && $3 != "")')
      if [ -z "$bad" ] && [ -n "$ps_out" ]; then
        healthy=1
        break
      fi
      printf '[%s]   等待健康（%d/240 秒）：\n%s\n' "$entry" "$((poll * 5))" "$(printf '%s\n' "$bad" | head -5)"
      sleep 5
    done
    if [ "$healthy" != 1 ]; then
      echo "[$entry] FAILED：容器一直沒有全部健康，狀態：" >&2
      $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) ps --all" || true
      $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) logs --tail 30" || true
      log_line "host=${entry} step=wait-healthy exit=1 result=timeout"
      exit 1
    fi
    printf '%s\n' "$ps_out" | sed "s/^/[$entry]   /"
    echo "[$entry] 3/4 容器全部健康"
    log_line "host=${entry} step=wait-healthy exit=0"

    # 4. docker inspect／docker port 逐項核對（實際狀態、映像身分、綁定、去敏記錄）
    inspect_fail=""
    for svc in nginxwebui keepalived postgres; do
      cid=$($SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) ps -q '$svc'" 2>/dev/null | tr -d '\r\n' || true)
      if [ -z "$cid" ]; then
        echo "[$entry] FAILED：取不到 $svc 的容器" >&2
        log_line "host=${entry} step=inspect exit=1 item=$svc result=no-container"
        inspect_fail=1
        break
      fi
      img_id=$($SSH "$entry" "docker inspect --format '{{.Image}}' '$cid'" 2>/dev/null || true)
      meta=$($SSH "$entry" "docker inspect --format '{{json .Config.Cmd}} {{json .Config.Entrypoint}}' '$cid'" 2>/dev/null || true)
      envkeys=$($SSH "$entry" "docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' '$cid'" 2>/dev/null | cut -d= -f1 | tr '\n' ',' | sed 's/,$//' || true)
      mounts=$($SSH "$entry" "docker inspect --format '{{range .Mounts}}{{.Name}}:{{.Destination}} {{end}}' '$cid'" 2>/dev/null || true)
      case "$svc" in
        nginxwebui|keepalived)
          if [ "$img_id" != "$TRIAL_IMAGE_ID" ]; then
            echo "[$entry] FAILED：$svc 實際映像身分不符：期望 ${TRIAL_IMAGE_ID}，實際 ${img_id:-?}" >&2
            log_line "host=${entry} step=inspect exit=1 item=$svc image_expect=$TRIAL_IMAGE_ID image_actual='${img_id:-?}' diff=不符"
            inspect_fail=1
          fi
          ;;
        postgres)
          pg_expect=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$PG_REF'" 2>/dev/null || true)
          if [ "$img_id" != "$pg_expect" ]; then
            echo "[$entry] FAILED：postgres 實際映像身分不符（tag 已被別的映像佔用？）" >&2
            log_line "host=${entry} step=inspect exit=1 item=postgres image_actual='${img_id:-?}' diff=不符"
            inspect_fail=1
          fi
          ;;
      esac
      echo "[$entry]   ${svc}：image=${img_id:0:19}… cmd/entrypoint=$meta env_keys=$envkeys mounts=$mounts"
      log_line "host=${entry} step=inspect item=$svc image='${img_id:-?}' cmd_entrypoint='$meta' env_keys='$envkeys' mounts='$mounts' result=去敏記錄"
      [ -n "$inspect_fail" ] && break
    done
    # 埠綁定實際核對（docker port ＋ 主機監聽；只允許 ${bind_ip}）
    if [ -z "$inspect_fail" ]; then
      app_cid=$($SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) ps -q nginxwebui" 2>/dev/null | tr -d '\r\n' || true)
      mapped=$($SSH "$entry" "docker port '$app_cid'" 2>/dev/null || true)
      for port in 12300 80 443; do
        if printf '%s\n' "$mapped" | grep -Eq "^[0-9]+/tcp -> ${bind_ip}:${port}\$" && \
           ! printf '%s\n' "$mapped" | grep -Eq "(0\.0\.0\.0|\[::\]):${port}"; then
          echo "[$entry]   埠 ${bind_ip}:${port} 綁定 OK"
          log_line "host=${entry} step=port-check item=$port exit=0 bind=$bind_ip"
        else
          echo "[$entry] FAILED：埠 $port 綁定不符（docker port 全輸出：$(printf '%s' "$mapped" | tr '\n' ' '))" >&2
          log_line "host=${entry} step=port-check item=$port exit=1 result=非預期綁定"
          inspect_fail=1
        fi
      done
      listen=$($SSH "$entry" "ss -ltn 2>/dev/null | awk '{print \$4}'" 2>/dev/null || true)
      for port in 12300 80 443; do
        if printf '%s\n' "$listen" | grep -q "^${bind_ip}:${port}\$" && \
           ! printf '%s\n' "$listen" | grep -qE "(0\.0\.0\.0|\[|\*):${port}\$"; then
          echo "[$entry]   主機監聽 ${bind_ip}:${port} OK"
        else
          echo "[$entry] FAILED：主機埠 $port 監聽不符（應只在 $bind_ip 上）" >&2
          log_line "host=${entry} step=listen-check item=$port exit=1 result=非預期監聽"
          inspect_fail=1
        fi
      done
    fi
    if [ -n "$inspect_fail" ]; then
      echo "[$entry] FAILED：啟動後核對沒過（上面逐項列出不符處；紀錄在 ${LOG}）" >&2
      exit 1
    fi
    echo "[$entry] 4/4 啟動後核對通過（映像身分、埠綁定、去敏設定紀錄）"
    echo "[$entry]   keepalived 隨堆疊起來＝待命；主備要在兩台畫面各輸入主 IP／備 IP／VIP 才會啟用（部署腳本不會動 VIP／iptables／網卡）"
  done
  echo
  echo "== up 段完成 =="
  echo "   下一步：兩台各跑 sh check-env.sh --phase post --bind-ip …（或由 Test driver 的 env-check 接手），再照 Spec 在畫面操作。"
  exit 0
fi

# ================================================================
# cleanup 段 4：dry-run 清單（預設）／ --apply 清場＋零殘留核對
# ================================================================
if [ "$MODE" = cleanup ]; then
  log_line "mode=cleanup 開始 hosts='$TRIAL_NODES' apply=$APPLY"
  cleanup_rc=0
  for entry in $TRIAL_NODES; do
    echo
    echo "[$entry] 本批專屬資源（批次標記 ${TRIAL_BATCH}）："
    cont=$($SSH "$entry" "cd '$TRIAL_DIR' 2>/dev/null && docker compose $(remote_compose_files_tolerant) ps --all --format '{{.Name}}'" 2>/dev/null | tr '\n' ' ' || true)
    vols=$($SSH "$entry" "docker volume ls --format '{{.Name}}' | grep -E '_${TRIAL_BATCH}\$' | tr '\n' ' '" 2>/dev/null || true)
    tar_exists=$($SSH "$entry" "[ -f '$REMOTE_TAR_REL' ] && echo yes || echo no" 2>/dev/null || true)
    dir_files=$($SSH "$entry" "ls -A '$TRIAL_DIR' 2>/dev/null | tr '\n' ' '" 2>/dev/null || true)
    img_app_used=$($SSH "$entry" "docker ps -aq --filter ancestor='$APP_REF' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
    img_pg_used=$($SSH "$entry" "docker ps -aq --filter ancestor='$PG_REF' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
    img_app_has=$($SSH "$entry" "docker image inspect --format 'yes' '$APP_REF' 2>/dev/null || true")
    img_pg_has=$($SSH "$entry" "docker image inspect --format 'yes' '$PG_REF' 2>/dev/null || true")
    echo "[$entry]   容器：${cont:-（無）}"
    echo "[$entry]   資料卷：${vols:-（無）}"
    echo "[$entry]   映像 tar（\$HOME/${REMOTE_TAR_REL}）：${tar_exists:-?}"
    echo "[$entry]   部署檔案（\$HOME/${TRIAL_DIR}）：${dir_files:-（無／目錄不存在）}"
    if [ "$img_app_has" = yes ] && [ -z "$img_app_used" ]; then
      echo "[$entry]   映像 ${APP_REF}：本批載入、沒有其他容器使用 → 可刪"
    elif [ "$img_app_has" = yes ]; then
      echo "[$entry]   映像 ${APP_REF}：仍有容器使用（${img_app_used}）→ 保留"
    else
      echo "[$entry]   映像 ${APP_REF}：不在（已刪或未載入）"
    fi
    if [ "$img_pg_has" = yes ] && [ -z "$img_pg_used" ]; then
      echo "[$entry]   映像 ${PG_REF}：沒有其他容器使用 → 可刪"
    elif [ "$img_pg_has" = yes ]; then
      echo "[$entry]   映像 ${PG_REF}：仍有容器使用（${img_pg_used}）→ 保留"
    else
      echo "[$entry]   映像 ${PG_REF}：不在（已刪或未載入）"
    fi
    log_line "host=${entry} step=cleanup-list containers='${cont:-none}' volumes='${vols:-none}' tar=${tar_exists:-?} dir_files='${dir_files:-none}'"
    if [ "$APPLY" != 1 ]; then
      echo "[$entry]   （dry-run：加 --apply 才會移除以上本批項目——容器、卷、tar、部署檔案，與沒有其他容器使用的載入映像——並做零殘留核對）"
      continue
    fi

    # --apply：只清本批
    if [ -n "$cont" ]; then
      if $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files_tolerant) down --volumes"; then
        echo "[$entry]   已 compose down --volumes"
        log_line "host=${entry} step=cleanup-apply item=compose-down exit=0"
      else
        echo "[$entry]   compose down 失敗" >&2
        log_line "host=${entry} step=cleanup-apply item=compose-down exit=1"
        cleanup_rc=1
      fi
    fi
    left=$($SSH "$entry" "docker volume ls --format '{{.Name}}' | grep -E '_${TRIAL_BATCH}\$' | tr '\n' ' '" 2>/dev/null || true)
    if [ -n "$left" ]; then
      if $SSH "$entry" "docker volume ls --format '{{.Name}}' | grep -E '_${TRIAL_BATCH}\$' | xargs -r docker volume rm"; then
        echo "[$entry]   已移除殘留資料卷：$left"
        log_line "host=${entry} step=cleanup-apply item=volumes exit=0 names='$left'"
      else
        echo "[$entry]   移除殘留資料卷失敗：$left" >&2
        log_line "host=${entry} step=cleanup-apply item=volumes exit=1"
        cleanup_rc=1
      fi
    fi
    if [ "$tar_exists" = yes ]; then
      if $SSH "$entry" "rm -f '$REMOTE_TAR_REL'"; then
        echo "[$entry]   已移除映像 tar"
        log_line "host=${entry} step=cleanup-apply item=tar exit=0"
      else
        echo "[$entry]   移除映像 tar 失敗" >&2
        log_line "host=${entry} step=cleanup-apply item=tar exit=1"
        cleanup_rc=1
      fi
    fi
    # 部署檔案（compose 複本、.env、測試覆寫檔）與部署目錄
    rm_files=".env $(remote_deploy_files)"
    if $SSH "$entry" "cd '$TRIAL_DIR' && rm -f $rm_files && cd '$HOME' && rmdir '$TRIAL_DIR' 2>/dev/null || true"; then
      echo "[$entry]   已移除部署檔案（${rm_files}）與空的部署目錄"
      log_line "host=${entry} step=cleanup-apply item=deploy-files exit=0 files='$rm_files'"
    else
      echo "[$entry]   移除部署檔案失敗" >&2
      log_line "host=${entry} step=cleanup-apply item=deploy-files exit=1"
      cleanup_rc=1
    fi
    # 映像：本批載入且沒有其他容器使用才刪（可證明未共用；共用中就保留並記錄）
    if [ "$img_app_has" = yes ] && [ -z "$img_app_used" ]; then
      if $SSH "$entry" "docker rmi '$APP_REF' >/dev/null"; then
        echo "[$entry]   已移除映像 ${APP_REF}（沒有其他容器使用）"
        log_line "host=${entry} step=cleanup-apply item=image-app exit=0"
      else
        echo "[$entry]   移除映像 $APP_REF 失敗" >&2
        log_line "host=${entry} step=cleanup-apply item=image-app exit=1"
        cleanup_rc=1
      fi
    else
      echo "[$entry]   映像 $APP_REF 保留（不在或仍有容器使用：${img_app_used:-無}）"
      log_line "host=${entry} step=cleanup-apply item=image-app result=keep used='${img_app_used:-none}'"
    fi
    if [ "$img_pg_has" = yes ] && [ -z "$img_pg_used" ]; then
      if $SSH "$entry" "docker rmi '$PG_REF' >/dev/null"; then
        echo "[$entry]   已移除映像 ${PG_REF}（沒有其他容器使用）"
        log_line "host=${entry} step=cleanup-apply item=image-pg exit=0"
      else
        echo "[$entry]   移除映像 $PG_REF 失敗" >&2
        log_line "host=${entry} step=cleanup-apply item=image-pg exit=1"
        cleanup_rc=1
      fi
    else
      echo "[$entry]   映像 $PG_REF 保留（不在或仍有容器使用：${img_pg_used:-無}）"
      log_line "host=${entry} step=cleanup-apply item=image-pg result=keep used='${img_pg_used:-none}'"
    fi

    # ---- 零殘留核對（逐項證據；任一不符 cleanup_rc=1）----
    echo "[$entry] 零殘留核對："
    # 0 連得到主機（連不上時各項只會拿到空值，不能當 [PASS] 證據）
    ss_ok=$($SSH "$entry" "echo ok" 2>/dev/null | tr -d '\r\n' || true)
    if [ "$ss_ok" != ok ]; then
      echo "[$entry]   [FAIL] 連不上主機，零殘留核對無法取證（不可視為通過）" >&2
      log_line "host=${entry} step=teardown-check item=ssh exit=1 result=unreachable"
      cleanup_rc=1
    else
    # 1 容器
    r_cont=$($SSH "$entry" "docker ps -a --format '{{.Names}}' | grep -E '^${PROJECT_NAME}' | tr '\n' ' '" 2>/dev/null || true)
    if [ -z "$r_cont" ]; then
      echo "[$entry]   [PASS] 無本批容器（docker ps -a 無 ${PROJECT_NAME} 前綴）"
      log_line "host=${entry} step=teardown-check item=containers exit=0"
    else
      echo "[$entry]   [FAIL] 還有容器：$r_cont" >&2
      log_line "host=${entry} step=teardown-check item=containers exit=1 names='$r_cont'"
      cleanup_rc=1
    fi
    # 2 資料卷（帳號、session、remember autoKey、token 都在卷裡；卷刪＝帳號資料移除）
    r_vols=$($SSH "$entry" "docker volume ls --format '{{.Name}}' | grep -E '_${TRIAL_BATCH}\$' | tr '\n' ' '" 2>/dev/null || true)
    if [ -z "$r_vols" ]; then
      echo "[$entry]   [PASS] 無本批資料卷＝一次性帳號與登入狀態隨卷移除"
      log_line "host=${entry} step=teardown-check item=volumes exit=0 result=帳號資料隨卷移除"
    else
      echo "[$entry]   [FAIL] 還有資料卷：$r_vols" >&2
      log_line "host=${entry} step=teardown-check item=volumes exit=1 names='$r_vols'"
      cleanup_rc=1
    fi
    # 3 映像
    r_img=$($SSH "$entry" "docker image inspect --format 'yes' '$APP_REF' 2>/dev/null || true")
    if [ "$r_img" != yes ]; then
      echo "[$entry]   [PASS] 映像 $APP_REF 已移除"
      log_line "host=${entry} step=teardown-check item=image exit=0"
    else
      echo "[$entry]   [WARN] 映像 $APP_REF 還在（已記保留原因；證據見 cleanup-apply 記錄）"
      log_line "host=${entry} step=teardown-check item=image result=kept"
    fi
    # 4 部署目錄
    r_dir=$($SSH "$entry" "ls -A '$TRIAL_DIR' 2>/dev/null | tr '\n' ' '" 2>/dev/null || true)
    if [ -z "$r_dir" ]; then
      echo "[$entry]   [PASS] 部署目錄 \$HOME/$TRIAL_DIR 已清空或不存在"
      log_line "host=${entry} step=teardown-check item=dir exit=0"
    else
      echo "[$entry]   [FAIL] 部署目錄還有檔案：$r_dir" >&2
      log_line "host=${entry} step=teardown-check item=dir exit=1 files='$r_dir'"
      cleanup_rc=1
    fi
    # 5 埠
    r_ports=$($SSH "$entry" "ss -ltn 2>/dev/null | awk '{print \$4}' | grep -E ':(12300|80|443)\$' | tr '\n' ' '" 2>/dev/null || true)
    if [ -z "$r_ports" ]; then
      echo "[$entry]   [PASS] 80/443/12300 無監聽"
      log_line "host=${entry} step=teardown-check item=ports exit=0"
    else
      echo "[$entry]   [FAIL] 埠仍被監聽：$r_ports" >&2
      log_line "host=${entry} step=teardown-check item=ports exit=1 listen='$r_ports'"
      cleanup_rc=1
    fi
    fi
  done
  echo
  if [ "$APPLY" = 1 ]; then
    if [ "$cleanup_rc" = 0 ]; then
      echo "== cleanup 完成：零殘留核對全過（只清本批專屬資源；證據在上面與 ${LOG}）=="
    else
      echo "== cleanup 完成，但零殘留核對有 FAIL 項（見上；都列在 ${LOG}）==" >&2
    fi
  else
    echo "== cleanup dry-run 完成：確認清單無誤後跑 sh deploy.sh cleanup --apply =="
  fi
  exit "$cleanup_rc"
fi
