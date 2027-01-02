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
#       跑完才繼續）→ 送 compose 檔與 .env → 串流 tar（目標機已有同路徑檔案時先核
#       SHA-256：一致跳過、不一致停）→ docker load → image ID／digest 核對。
#       任一台不符就停，非零結束並印是哪台不符。
#   sh deploy.sh verify [env檔]
#       段2「一次性驗證容器」：兩台各跑一次隔離的一次性容器（--network none、無掛載、
#       不開埠、--rm）：nginx -V（完整編譯參數）、動態模組清單、用「include 實際
#       /etc/nginx/modules/*.conf」的設定跑 nginx -t；逐項印結果與 exit code，
#       並比對兩台的 nginx 版本與模組清單（排序後）是否完全相同。
#   sh deploy.sh up [env檔]
#       段3「起服務」：docker compose up -d（pull_policy: never，映像不存在直接報錯，
#       不連 registry）、等容器健康（最多 240 秒）、印容器狀態與埠。
#       只有在兩台 verify 通過、Dispatcher 核對後才跑這段。不啟用主備：不動 VIP、
#       iptables、網卡；兩台 keepalived 只待命。
#   sh deploy.sh cleanup [env檔] [--apply]
#       段4「清理」：預設 dry-run，只印本批專屬資源清單；加 --apply 才真的移除——
#       本批資料卷（名稱帶 TRIAL_BATCH 標記）、映像 tar、專案容器。
#       不動既有資料與卷（無批次標記的絕不碰）、不清載入的映像（會列在保留清單）。
#
# 【部署紀錄】每個模式都把批次、主機、時間、SHA、映像身分、offline 標記、基準
#   （TRIAL_BUILD_COMMIT）與差異、指令、exit code、結果與清理紀錄，逐行附加在
#   docker/trial/deploy-<TRIAL_BATCH>.log（控制端本地），Test driver 直接貼進證據。
#
# 【冪等】同一批（TRIAL_BATCH 相同）重跑安全：tar 已在且 SHA 一致就跳過、
#   compose up 對已在跑的服務不動它。換 TRIAL_BATCH＝全新專屬資料卷。
#
# 前置需求：
#   - 控制端有 docker 指令與 compose v2（只做 compose config 驗證，不需要 daemon）
#   - 對兩台與建置機的 ssh 免密登入（金鑰；保留主機金鑰檢查，私鑰不上機）
#   - 每台上：目前使用者可用 docker（root 或 docker 群組）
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
#           sh deploy.sh cleanup --apply    # 真的清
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
  sed -n '2,/^set -u$/p' "$0" | sed '1d;$d;s/^#\{1\} \{0,1\}//'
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

# 值會被嵌進單引號的遠端指令裡，先驗成白名單字元（英數、@ . : / _ - 與空白）之外全部擋下；空值放行
check_safe() {
  [ -n "$2" ] || return 0
  if ! printf '%s' "$2" | grep -qE '^[A-Za-z0-9@./:_ -]*$'; then
    echo "deploy: $1 含不允許的字元（只能英數、@ . : / _ - 與空白）：$2" >&2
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
TRIAL_BATCH=$(env_val TRIAL_BATCH)
TRIAL_DIR=$(env_val TRIAL_DIR)
TRIAL_SRC_HOST=$(env_val TRIAL_SRC_HOST)
TRIAL_SRC_TAR=$(env_val TRIAL_SRC_TAR)
TRIAL_TAR_SHA256=$(env_val TRIAL_TAR_SHA256)
TRIAL_IMAGE_ID=$(env_val TRIAL_IMAGE_ID)
TRIAL_POSTGRES_DIGEST=$(env_val TRIAL_POSTGRES_DIGEST)
TRIAL_BUILD_COMMIT=$(env_val TRIAL_BUILD_COMMIT)
NGINX_WEBUI_VERSION=$(env_val NGINX_WEBUI_VERSION)
POSTGRES_PASSWORD=$(env_val POSTGRES_PASSWORD)
TRIAL_EXTRA_COMPOSE=$(env_val TRIAL_EXTRA_COMPOSE)

[ -n "$TRIAL_DIR" ] || TRIAL_DIR=e1003-trial
[ -n "$TRIAL_BATCH" ] || TRIAL_BATCH=trial
LOG="$KDIR/deploy-${TRIAL_BATCH}.log"

for pair in "TRIAL_NODES:$TRIAL_NODES" "TRIAL_VIP:$TRIAL_VIP" "TRIAL_IFACE:$TRIAL_IFACE" \
            "TRIAL_BATCH:$TRIAL_BATCH" "TRIAL_DIR:$TRIAL_DIR" "TRIAL_SRC_HOST:$TRIAL_SRC_HOST" \
            "TRIAL_SRC_TAR:$TRIAL_SRC_TAR" "TRIAL_TAR_SHA256:$TRIAL_TAR_SHA256" \
            "TRIAL_IMAGE_ID:$TRIAL_IMAGE_ID" "TRIAL_POSTGRES_DIGEST:$TRIAL_POSTGRES_DIGEST" \
            "TRIAL_BUILD_COMMIT:$TRIAL_BUILD_COMMIT" "NGINX_WEBUI_VERSION:$NGINX_WEBUI_VERSION"; do
  check_safe "${pair%%:*}" "${pair#*:}"
done

APP_REF="ghcr.io/elf-express/nginxwebui:${NGINX_WEBUI_VERSION:-latest}"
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

# ---- compose 檔清單 ----
compose_files_local() {
  printf '%s' "-f $PRODUCT_COMPOSE -f $TRIAL_COMPOSE"
  if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
    [ -f "$TRIAL_EXTRA_COMPOSE" ] || { echo "deploy: TRIAL_EXTRA_COMPOSE 指的檔不存在：$TRIAL_EXTRA_COMPOSE" >&2; exit 2; }
    printf ' -f %s' "$TRIAL_EXTRA_COMPOSE"
  fi
}
remote_compose_files() {
  # 遠端部署目錄裡的檔名（送檔時用 basename）
  printf '%s' "-f docker-compose.yml -f docker-compose.trial.yml"
  if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
    printf ' -f %s' "$(basename "$TRIAL_EXTRA_COMPOSE")"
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

echo "== nginxWebUI E-1003 部署（mode: ${MODE}）=="
echo "env 檔：$ENV_FILE"
echo "節點：${TRIAL_NODES}（部署目錄 \$HOME/${TRIAL_DIR}，批次 ${TRIAL_BATCH}）"
[ -n "$TRIAL_VIP" ] && echo "VIP：${TRIAL_VIP}（部署不會動它）"
echo "紀錄：$LOG"

# ================================================================
# load 段 1：環境檢查 → 送檔 → 串流 tar → SHA-256 → docker load → 身分核對
# ================================================================
if [ "$MODE" = load ]; then
  [ -n "$NGINX_WEBUI_VERSION" ] || { echo "deploy: .env 的 NGINX_WEBUI_VERSION 是空的（照交付 manifest 填映像 tag）" >&2; exit 2; }
  [ -n "$TRIAL_SRC_HOST" ] || { echo "deploy: .env 的 TRIAL_SRC_HOST 是空的（建置機 ssh 目標）" >&2; exit 2; }
  [ -n "$TRIAL_SRC_TAR" ] || { echo "deploy: .env 的 TRIAL_SRC_TAR 是空的（映像 tar 在建置機上的路徑）" >&2; exit 2; }
  [ -n "$TRIAL_TAR_SHA256" ] || { echo "deploy: .env 的 TRIAL_TAR_SHA256 是空的（照交付 manifest 填）" >&2; exit 2; }
  [ -n "$TRIAL_IMAGE_ID" ] || { echo "deploy: .env 的 TRIAL_IMAGE_ID 是空的（照交付 manifest 填）" >&2; exit 2; }
  [ -n "$TRIAL_POSTGRES_DIGEST" ] || { echo "deploy: .env 的 TRIAL_POSTGRES_DIGEST 是空的（照交付 manifest 填）" >&2; exit 2; }
  [ -n "$POSTGRES_PASSWORD" ] || { echo "deploy: .env 的 POSTGRES_PASSWORD 是空的" >&2; exit 2; }
  log_line "mode=load 開始 hosts='$TRIAL_NODES' offline=true baseline_build_commit=${TRIAL_BUILD_COMMIT:-未填} tar_sha256=$TRIAL_TAR_SHA256 expect_image_id=$TRIAL_IMAGE_ID expect_pg_digest=$TRIAL_POSTGRES_DIGEST app_ref=$APP_REF"

  # 0. 本機 compose 驗證（不需要 daemon）
  if ! eval docker compose "$(compose_files_local)" --env-file "'$ENV_FILE'" config >/dev/null 2>&1; then
    echo "deploy: docker compose config 驗證失敗（.env 必填值沒填好？）" >&2
    eval docker compose "$(compose_files_local)" --env-file "'$ENV_FILE'" config 2>&1 | head -10 >&2
    exit 1
  fi
  echo "0/6 本機 compose config 驗證 OK"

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
    if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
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
    log_line "host=${entry} step=ship-files exit=0 files=docker-compose.yml,docker-compose.trial.yml,.env${TRIAL_EXTRA_COMPOSE:+,$(basename "$TRIAL_EXTRA_COMPOSE")}"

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
# verify 段 2：一次性隔離驗證容器（--network none）＋兩台比對
# ================================================================
if [ "$MODE" = verify ]; then
  [ -n "$NGINX_WEBUI_VERSION" ] || { echo "deploy: .env 的 NGINX_WEBUI_VERSION 是空的" >&2; exit 2; }
  log_line "mode=verify 開始 hosts='$TRIAL_NODES' app_ref=$APP_REF baseline_build_commit=${TRIAL_BUILD_COMMIT:-未填}"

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
  V_OUT_1=""; V_OUT_2=""
  v_index=0
  for entry in $TRIAL_NODES; do
    v_index=$((v_index + 1))
    echo
    echo "[$entry] 一次性驗證容器（--network none、無掛載、--rm）"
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
    echo "[$entry]   nginx -t（include 實際 /etc/nginx/modules/*.conf）exit=${t_exit:-?}"
    if [ -z "$v_line" ]; then
      echo "[$entry] FAILED：驗證容器抓不到 nginx 版本字串" >&2
      log_line "host=${entry} step=verify exit=1 item=nginx-version"
      verify_rc_total=1
    elif [ "${t_exit:-1}" != 0 ]; then
      echo "[$entry] FAILED：nginx -t 沒過（exit ${t_exit:-?}）" >&2
      log_line "host=${entry} step=verify exit=1 item=nginx-t t_exit=${t_exit:-?}"
      verify_rc_total=1
    elif [ "${mod_count:-0}" -lt 20 ]; then
      echo "[$entry] FAILED：動態模組只有 ${mod_count} 個（需 ≥20）" >&2
      log_line "host=${entry} step=verify exit=1 item=module-count count=$mod_count"
      verify_rc_total=1
    else
      miss=""
      for token in stream lua headers_more geoip2 brotli zstd ndk mail rtmp dynamic_upstream nchan vts; do
        printf '%s\n' "$mods" | grep -q -- "$token" || miss="$miss $token"
      done
      if [ -n "$miss" ]; then
        echo "[$entry] FAILED：缺必要模組名稱：$miss" >&2
        log_line "host=${entry} step=verify exit=1 item=module-tokens missing='$miss'"
        verify_rc_total=1
      else
        echo "[$entry] 驗證容器全部通過"
        log_line "host=${entry} step=verify exit=0 nginx='$v_line' modules=$mod_count modules_sha256=$mod_sha t_exit=0"
      fi
    fi
  done
  # 兩台比對
  if [ -n "$N2" ]; then
    v1_line=$(printf '%s\n' "$V_OUT_1" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    v2_line=$(printf '%s\n' "$V_OUT_2" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    m1=$(printf '%s\n' "$V_OUT_1" | sed -n '/===MODULES===/,/===T===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u | sha256sum | awk '{print $1}')
    m2=$(printf '%s\n' "$V_OUT_2" | sed -n '/===MODULES===/,/===T===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u | sha256sum | awk '{print $1}')
    echo
    if [ "$v1_line" = "$v2_line" ] && [ "$m1" = "$m2" ]; then
      echo "兩台比對：nginx 版本與模組清單完全相同（modules_sha256=${m1}）"
      log_line "step=compare exit=0 result=兩台相同 modules_sha256=$m1"
    else
      echo "兩台比對 FAILED：版本「${v1_line}」vs「${v2_line}」；模組 SHA「${m1}」vs「${m2}」" >&2
      log_line "step=compare exit=1 result=兩台不同 nginx1='$v1_line' nginx2='$v2_line' modules_sha256_1=$m1 modules_sha256_2=$m2 diff=不符"
      verify_rc_total=1
    fi
  fi
  if [ "$verify_rc_total" != 0 ]; then
    echo "== verify 段未通過 ==" >&2
    exit 1
  fi
  echo "== verify 段完成：把上面的結果與 $LOG 交 Dispatcher 核對，通過後再 sh deploy.sh up =="
  exit 0
fi

# ================================================================
# up 段 3：compose up、等健康、印狀態（不啟用主備）
# ================================================================
if [ "$MODE" = up ]; then
  [ -n "$NGINX_WEBUI_VERSION" ] || { echo "deploy: .env 的 NGINX_WEBUI_VERSION 是空的" >&2; exit 2; }
  log_line "mode=up 開始 hosts='$TRIAL_NODES' app_ref=$APP_REF"
  for entry in $TRIAL_NODES; do
    echo
    echo "[$entry] compose up -d（pull_policy never；映像不存在會直接報錯，不連 registry）"
    if ! $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) up -d"; then
      echo "[$entry] FAILED：compose up 失敗" >&2
      $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) logs --tail 30" || true
      log_line "host=${entry} step=up exit=1"
      exit 1
    fi
    log_line "host=${entry} step=up exit=0"

    # 等容器健康：每 5 秒查一次，最多 240 秒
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
    echo "[$entry] 容器全部健康"
    log_line "host=${entry} step=wait-healthy exit=0"

    echo "[$entry] 部署結果："
    $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) ps" || true
    ports_out=$($SSH "$entry" "ss -ltn 2>/dev/null | grep -E ':(12300|80|443) ' || netstat -ltn 2>/dev/null | grep -E ':(12300|80|443) ' || true" 2>/dev/null || true)
    if [ -n "$ports_out" ]; then
      printf '%s\n' "$ports_out" | sed "s/^/[$entry]   埠 /"
    else
      echo "[$entry]   埠：查不到 ss/netstat 輸出（可用 check-env.sh --phase post 核對）"
    fi
    http_code=$($SSH "$entry" "curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:12300/ 2>/dev/null || true" 2>/dev/null || true)
    if [ -n "$http_code" ] && [ "$http_code" != "000" ]; then
      echo "[$entry]   管理埠 http://127.0.0.1:12300/ 回 HTTP $http_code"
    fi
    echo "[$entry]   keepalived 隨堆疊起來＝待命；主備要在兩台畫面各輸入主 IP／備 IP／VIP 才會啟用（部署腳本不會動 VIP／iptables／網卡）"
  done
  echo
  echo "== up 段完成 =="
  echo "   下一步：兩台各跑 sh check-env.sh --phase post …（或由 Test driver 的 env-check 接手），再照 Spec 在畫面操作。"
  exit 0
fi

# ================================================================
# cleanup 段 4：dry-run 清單（預設）／ --apply 真的清本批
# ================================================================
if [ "$MODE" = cleanup ]; then
  log_line "mode=cleanup 開始 hosts='$TRIAL_NODES' apply=$APPLY"
  cleanup_rc=0
  for entry in $TRIAL_NODES; do
    echo
    echo "[$entry] 本批專屬資源（批次標記 ${TRIAL_BATCH}）："
    cont=$($SSH "$entry" "cd '$TRIAL_DIR' 2>/dev/null && docker compose $(remote_compose_files) ps --all --format '{{.Name}}'" 2>/dev/null | tr '\n' ' ' || true)
    vols=$($SSH "$entry" "docker volume ls --format '{{.Name}}' | grep -E '_${TRIAL_BATCH}\$' | tr '\n' ' '" 2>/dev/null || true)
    tar_exists=$($SSH "$entry" "[ -f '$REMOTE_TAR_REL' ] && echo yes || echo no" 2>/dev/null || true)
    echo "[$entry]   容器：${cont:-（無）}"
    echo "[$entry]   資料卷：${vols:-（無）}"
    echo "[$entry]   映像 tar（\$HOME/${REMOTE_TAR_REL}）：${tar_exists:-?}"
    if [ "$APPLY" != 1 ]; then
      echo "[$entry]   （dry-run：加 --apply 才會移除以上本批項目）"
      log_line "host=${entry} step=cleanup-dryrun containers='${cont:-none}' volumes='${vols:-none}' tar=${tar_exists:-?}"
      continue
    fi
    # --apply：只清本批
    if [ -n "$cont" ]; then
      if $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) down --volumes"; then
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
    keep_img=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$APP_REF' 2>/dev/null || true" 2>/dev/null || true)
    echo "[$entry]   保留（不清）：載入的映像${keep_img:+（${keep_img}）}、部署目錄 \$HOME/$TRIAL_DIR 與 compose 檔、無批次標記的既有資料與卷"
    log_line "host=${entry} step=cleanup-apply keep_images=true keep_dir=true"
  done
  echo
  if [ "$APPLY" = 1 ]; then
    echo "== cleanup 完成（只清本批專屬資源）=="
  else
    echo "== cleanup dry-run 完成：確認清單無誤後跑 sh deploy.sh cleanup --apply =="
  fi
  exit "$cleanup_rc"
fi
