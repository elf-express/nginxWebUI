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
#       段3「起服務」：三埠（12300/80/443）照正式同構全介面發佈——試車與正式在埠發佈
#       的差別只有多了 DOCKER-USER 來源限制：先在兩台掛本批「來源限制鏈」
#       （NWU_TSRC_<批次>，與 block 的 NWU_TRIAL_* 不同名、互不影響；冪等重建），
#       只放行 TRIAL_MGMT_IPS＋TRIAL_ALLOW_NETS 的來源連這三埠（conntrack 原始目的
#       埠比對——DOCKER-USER 在 DNAT 之後；22 不在清單＝不碰 SSH 管理連線），其餘丟棄。
#       鏈就位後 → 台上跑 docker compose config（--format json）核對 ports 全介面、
#       無綁定位址（也順帶驗證 compose 支援 !override，≥v2.24）→ compose up -d
#       （pull_policy: never，映像不存在直接報錯，不連 registry）→ 等容器健康（最多
#       240 秒）→ docker inspect／docker port／主機監聽逐項硬核對：容器實際 image
#       ID／digest、entrypoint／Cmd 與 compose 預期一致、掛載全是本批 named volume
#       （無 host bind）、env 鍵（project.testCaptcha 只能來自測試覆寫檔）、埠發佈必須
#       全介面（compose config／docker port／inspect PortBindings／主機 ss 四源一致，
#       出現特定位址綁定或額外 target 都 FAIL）→ 自驗：從允許來源（控制端屬管理機
#       清單）連該台 12300 要通、鏈 RETURN 規則計數>0；驗不過＝停掉這輪已起的堆疊
#       再非零退出。
#       任何不符非零停，不是印完繼續。不啟用主備：不動 VIP、網卡；iptables 只掛本批
#       來源限制鏈（不動既有規則、不碰 22）。
#       只有在兩台 verify 通過、Dispatcher 核對後才跑這段。
#   sh deploy.sh cleanup [env檔] [--apply] [--volumes]
#       段4「清場」：預設 dry-run，只印本批專屬資源清單（容器、資料卷、映像 tar、
#       部署檔案、映像、block 演練殘留、來源限制鏈）；加 --apply 才真的移除——映像
#       tar、compose 複本／.env／測試覆寫檔／block 紀錄檔、部署目錄、block 演練殘留
#       （專屬鏈與計時器容器）與來源限制鏈 NWU_TSRC_<批次>（兩者都需要 .env 的
#       TRIAL_TOOL_REF），以及「本批新增（load
#       前紀錄為無）且 compose down 後沒有其他容器使用」的映像（部署前已存在或
#       無紀錄可證明的一律保守保留並記原因）。
#       資料卷「預設保留」（試車第 7 步保卷換映像：同一批 up 換映像不要求先 cleanup，
#       卷由 compose 沿用）——只有明確加 --volumes 才連卷一起清，且只刪「記錄在案」
#       的卷（up 段 step=up-volumes 寫進紀錄的清單＋compose project 標籤），不做
#       全主機 _<批次> 後綴匹配（主機上其他應用剛好同名後綴的卷不可被列入）。
#       最後輸出「零殘留核對」證據（容器用 compose project label 核對、卷（未加
#       --volumes 時保留＝[KEEP]）、映像、目錄、80/443/12300 監聽、block 鏈與計時器
#       容器、來源限制鏈；本批新增的映像殘留＝FAIL）。不動無批次標記的既有資料。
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
#   sh deploy.sh <load|verify|up|cleanup> [env檔] [--apply] [--volumes] [--new-image]
#   預設讀同目錄 .env（見 .env.example；位址、映像、digest 全部參數化，檔內無帳密）
#
# 範例：
#   cd docker/trial && cp .env.example .env && vim .env
#   sh deploy.sh load && sh deploy.sh verify
#   （Dispatcher 核對後）sh deploy.sh up
#   （試車第 7 步：保卷換映像）sh deploy.sh load --new-image && sh deploy.sh verify && sh deploy.sh up
#   （收尾）sh deploy.sh cleanup            # dry-run 看清單
#           sh deploy.sh cleanup --apply    # 真的清（卷保留）＋零殘留核對
#           sh deploy.sh cleanup --apply --volumes   # 連卷一起清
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
    --volumes)
      [ "$MODE" = cleanup ] || { echo "deploy: --volumes 只能用於 cleanup 模式（保卷是預設，見 --help）" >&2; exit 2; }
      VOLUMES=1
      ;;
    --new-image)
      [ "$MODE" = load ] || { echo "deploy: --new-image 只能用於 load 模式（試車第 7 步：保卷換映像）" >&2; exit 2; }
      NEW_IMAGE=1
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
[ "${VOLUMES:-0}" = 1 ] && [ "${APPLY:-0}" != 1 ] && { echo "deploy: --volumes 要與 --apply 併用（cleanup 預設保留資料卷，只有明確 --volumes 才連卷一起清）" >&2; exit 2; }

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
# I 點定案（Docs upkeep）：埠發佈照正式同構（全介面），試車差別只在 DOCKER-USER
# 的來源限制鏈——只放行 TRIAL_ALLOW_NETS 網段與 TRIAL_MGMT_IPS 管理機，其餘丟棄
TRIAL_ALLOW_NETS=$(env_val TRIAL_ALLOW_NETS)
TRIAL_MGMT_IPS=$(env_val TRIAL_MGMT_IPS)
TRIAL_BATCH=$(env_val TRIAL_BATCH)
TRIAL_DIR=$(env_val TRIAL_DIR)
TRIAL_SRC_HOST=$(env_val TRIAL_SRC_HOST)
TRIAL_SRC_TAR=$(env_val TRIAL_SRC_TAR)
TRIAL_TAR_SHA256=$(env_val TRIAL_TAR_SHA256)
TRIAL_IMAGE_ID=$(env_val TRIAL_IMAGE_ID)
TRIAL_POSTGRES_DIGEST=$(env_val TRIAL_POSTGRES_DIGEST)
TRIAL_BUILD_COMMIT=$(env_val TRIAL_BUILD_COMMIT)
TRIAL_TOOL_REF=$(env_val TRIAL_TOOL_REF)
TRIAL_TOOL_IMAGE_ID=$(env_val TRIAL_TOOL_IMAGE_ID)
TRIAL_TOOL_CONFIG_DIGEST=$(env_val TRIAL_TOOL_CONFIG_DIGEST)
# 選填身分欄位：單獨「sha256:」視同未填（.env.example 的示意前綴不可讓照抄的 .env 必 FAIL）
if [ "$TRIAL_IMAGE_ID" = "sha256:" ]; then TRIAL_IMAGE_ID=""; fi
if [ "$TRIAL_POSTGRES_DIGEST" = "sha256:" ]; then TRIAL_POSTGRES_DIGEST=""; fi
if [ "$TRIAL_TOOL_IMAGE_ID" = "sha256:" ]; then TRIAL_TOOL_IMAGE_ID=""; fi
if [ "$TRIAL_TOOL_CONFIG_DIGEST" = "sha256:" ]; then TRIAL_TOOL_CONFIG_DIGEST=""; fi
TRIAL_SNAPSHOT_TAR=$(env_val TRIAL_SNAPSHOT_TAR)
TRIAL_SNAPSHOT_MANIFEST=$(env_val TRIAL_SNAPSHOT_MANIFEST)
# 試車第 7 步「保卷換映像」：第二組映像身分（sh deploy.sh load --new-image 用；
# 同一 TRIAL_DIR／資料卷換映像，不要求先 cleanup）
TRIAL_SRC_TAR_NEW=$(env_val TRIAL_SRC_TAR_NEW)
TRIAL_TAR_SHA256_NEW=$(env_val TRIAL_TAR_SHA256_NEW)
TRIAL_IMAGE_ID_NEW=$(env_val TRIAL_IMAGE_ID_NEW)
if [ "$TRIAL_IMAGE_ID_NEW" = "sha256:" ]; then TRIAL_IMAGE_ID_NEW=""; fi
TRIAL_SNAPSHOT_MANIFEST_NEW=$(env_val TRIAL_SNAPSHOT_MANIFEST_NEW)
# verify 段的模組基準檔（v5.10.22 基準，隨交付批帶）：控制端從建置機讀，
# 預設＝交付 manifest 同目錄的 nginx-baseline.json（亦即 nodeFiles 標準件）
TRIAL_BASELINE=$(env_val TRIAL_BASELINE)
NGINX_WEBUI_VERSION=$(env_val NGINX_WEBUI_VERSION)
POSTGRES_PASSWORD=$(env_val POSTGRES_PASSWORD)
TRIAL_EXTRA_COMPOSE=$(env_val TRIAL_EXTRA_COMPOSE)
# 逃生門以「執行時環境變數」為準（Dispatcher 放行的試車時段在 shell 設定）；.env 有填也可以
if [ -z "${TRIAL_ALLOW_REAL_NODES:-}" ]; then
  TRIAL_ALLOW_REAL_NODES=$(env_val TRIAL_ALLOW_REAL_NODES)
fi

[ -n "$TRIAL_DIR" ] || TRIAL_DIR=e1003-trial
[ -n "$TRIAL_BATCH" ] || TRIAL_BATCH=trial

# 批次標記限字元（G：cleanup 只清「本批建立並記錄在案」的資源，名稱全主機後綴匹配
# 才有誤刪風險——先限縮字元集擋掉正則元字元與產品卷名關鍵字）
if ! printf '%s' "$TRIAL_BATCH" | grep -qE '^[a-z0-9-]{1,16}$'; then
  echo "deploy: .env 的 TRIAL_BATCH 只接受 1～16 個小寫英數與連字號（例 e1003-01）：${TRIAL_BATCH}" >&2
  exit 2
fi
case "$TRIAL_BATCH" in
  data|log|geoip|waf)
    echo "deploy: .env 的 TRIAL_BATCH 不可用產品卷名關鍵字（data/log/geoip/waf）：${TRIAL_BATCH}" >&2
    exit 2
    ;;
esac
LOG="$KDIR/deploy-${TRIAL_BATCH}.log"
PROJECT_NAME=$(basename "$TRIAL_DIR")

for pair in "TRIAL_NODES:$TRIAL_NODES" "TRIAL_VIP:$TRIAL_VIP" "TRIAL_IFACE:$TRIAL_IFACE" \
            "TRIAL_ALLOW_NETS:$TRIAL_ALLOW_NETS" "TRIAL_MGMT_IPS:$TRIAL_MGMT_IPS" "TRIAL_BATCH:$TRIAL_BATCH" "TRIAL_DIR:$TRIAL_DIR" \
            "TRIAL_SRC_HOST:$TRIAL_SRC_HOST" "TRIAL_SRC_TAR:$TRIAL_SRC_TAR" \
            "TRIAL_TAR_SHA256:$TRIAL_TAR_SHA256" "TRIAL_IMAGE_ID:$TRIAL_IMAGE_ID" \
            "TRIAL_POSTGRES_DIGEST:$TRIAL_POSTGRES_DIGEST" "TRIAL_BUILD_COMMIT:$TRIAL_BUILD_COMMIT" \
            "TRIAL_TOOL_REF:$TRIAL_TOOL_REF" "TRIAL_TOOL_IMAGE_ID:$TRIAL_TOOL_IMAGE_ID" \
            "TRIAL_TOOL_CONFIG_DIGEST:$TRIAL_TOOL_CONFIG_DIGEST" \
            "TRIAL_SNAPSHOT_TAR:$TRIAL_SNAPSHOT_TAR" "TRIAL_SNAPSHOT_MANIFEST:$TRIAL_SNAPSHOT_MANIFEST" \
            "TRIAL_SRC_TAR_NEW:$TRIAL_SRC_TAR_NEW" "TRIAL_TAR_SHA256_NEW:$TRIAL_TAR_SHA256_NEW" \
            "TRIAL_IMAGE_ID_NEW:$TRIAL_IMAGE_ID_NEW" "TRIAL_SNAPSHOT_MANIFEST_NEW:$TRIAL_SNAPSHOT_MANIFEST_NEW" \
            "TRIAL_BASELINE:$TRIAL_BASELINE" \
            "NGINX_WEBUI_VERSION:$NGINX_WEBUI_VERSION" "TRIAL_EXTRA_COMPOSE:$TRIAL_EXTRA_COMPOSE"; do
  check_safe "${pair%%:*}" "${pair#*:}"
done

# TRIAL_DIR 形狀（5122449662）：它是遠端工作目錄與送檔／清理的前綴，白名單字元
# 仍放行 "."／".."/絕對路徑／"foo/../bar"——驗成「單段相對目錄名」（首字英數、
# 無斜線、僅英數與 . _ -），traversal 與家目錄外目標在參數層就擋下。
case "$TRIAL_DIR" in
  [A-Za-z0-9][A-Za-z0-9._-]*) : ;;
  *) echo "deploy: .env 的 TRIAL_DIR 要是單段相對目錄名（例 e1003-trial；不可用絕對路徑、. 或 ..、斜線或頂層點開頭）：$TRIAL_DIR" >&2; exit 2 ;;
esac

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
  echo "deploy: .env 的 TRIAL_NODES 是空的（例：<ssh使用者>@<主機IP> <ssh使用者>@<備機IP>）" >&2
  exit 2
fi
host_of() { printf '%s' "$1" | sed 's/^.*@//'; }

# ---- 防誤連（Dispatcher e62504）：目標不是 TEST-NET/loopback 位址時，必須明確設
#      TRIAL_ALLOW_REAL_NODES=1 才連——在參數解析層直接擋，不發起任何 ssh。------
# 複查修正（留言 5122449673）：殼層 glob 會放行 192.0.2.attacker.example（ssh 會把它
# 當主機名解析成真實主機）與 192.0.2.999——先驗成嚴格四段數字 IPv4（各段 0–255、
# 拒前導零），再逐段比對 TEST-NET 保留網段；loopback 只接受字面 127.0.0.1/localhost。
is_strict_ipv4() {
  case "$1" in ""|*[!0-9.]*|.*|*.|*..*) return 1 ;; esac
  oldifs=$IFS
  IFS=.
  set -- $1
  IFS=$oldifs
  [ $# -eq 4 ] || return 1
  for o in "$1" "$2" "$3" "$4"; do
    case "$o" in ""|*[!0-9]*|0?*) return 1 ;; esac
    [ "$o" -le 255 ] 2>/dev/null || return 1
  done
  return 0
}
is_testnet_ip() {
  case "$1" in 127.0.0.1|localhost) return 0 ;; esac
  is_strict_ipv4 "$1" || return 1
  oldifs=$IFS
  IFS=.
  set -- $1
  IFS=$oldifs
  { [ "$1" = 192 ] && [ "$2" = 0 ] && [ "$3" = 2 ]; } && return 0
  { [ "$1" = 198 ] && [ "$2" = 51 ] && [ "$3" = 100 ]; } && return 0
  { [ "$1" = 203 ] && [ "$2" = 0 ] && [ "$3" = 113 ]; } && return 0
  return 1
}
guard_real_nodes() {
  [ "${TRIAL_ALLOW_REAL_NODES:-}" = 1 ] && return 0
  for entry in $TRIAL_NODES; do
    if ! is_testnet_ip "$(host_of "$entry")"; then
      echo "deploy: 拒絕執行——目標 ${entry} 不是 TEST-NET 位址而未設 TRIAL_ALLOW_REAL_NODES=1（防誤連真實主機；確認是 Dispatcher 放行的試車時段後，以環境變數 TRIAL_ALLOW_REAL_NODES=1 執行）" >&2
      exit 2
    fi
  done
  if [ -n "$TRIAL_SRC_HOST" ] && ! is_testnet_ip "$(host_of "$TRIAL_SRC_HOST")"; then
    echo "deploy: 拒絕執行——建置機 ${TRIAL_SRC_HOST} 不是 TEST-NET 位址而未設 TRIAL_ALLOW_REAL_NODES=1" >&2
    exit 2
  fi
}
guard_real_nodes

# I 點定案：埠照正式同構全介面發佈，限制移到 DOCKER-USER 來源限制鏈
#（NWU_TSRC_<批次>，與 block 的 NWU_TRIAL_* 不同名、互不影響）
SRC_CHAIN="NWU_TSRC_$(printf '%s' "$TRIAL_BATCH" | tr -c 'A-Za-z0-9' '_' | tr 'a-z' 'A-Z')"

# is_ipv4 <text>：純 IPv4 字面值（拒 ::／非 IPv4、0.0.0.0、前導零）
is_ipv4() {
  case "$1" in ""|*[!0-9.]*|.*|*.|*..*) return 1 ;; esac
  oldifs=$IFS
  IFS=.
  set -- $1
  IFS=$oldifs
  [ $# -eq 4 ] || return 1
  for o in "$1" "$2" "$3" "$4"; do
    case "$o" in ""|*[!0-9]*|0?*) return 1 ;; esac
    [ "$o" -le 255 ] 2>/dev/null || return 1
  done
  return 0
}
# is_ip_or_cidr <text>：IPv4 或 IPv4 CIDR（/1–32）；0.0.0.0 與任何 /0 一律拒
#（5122449689：src_allowed 的 ipaddress.ip_network(..., strict=False) 會把任何 /0
# 正規化成 0.0.0.0/0＝放行所有來源——前綴 0 直接在驗證層擋下）
is_ip_or_cidr() {
  _ip=$1; _plen=""
  case "$_ip" in */*) _plen=${_ip#*/}; _ip=${_ip%%/*} ;; esac
  is_ipv4 "$_ip" && [ "$_ip" != "0.0.0.0" ] || return 1
  if [ -n "$_plen" ]; then
    case "$_plen" in ""|*[!0-9]*|0) return 1 ;; esac
    [ "$_plen" -le 32 ] 2>/dev/null || return 1
  fi
  return 0
}
# src_allowed <ip>：在 TRIAL_MGMT_IPS 內，或落於 TRIAL_ALLOW_NETS 任一網段
src_allowed() {
  python3 - "$1" "$TRIAL_MGMT_IPS" "$TRIAL_ALLOW_NETS" <<'SAP'
import ipaddress, sys
ip = sys.argv[1]
for x in (sys.argv[2] + " " + sys.argv[3]).replace(",", " ").split():
    try:
        if ipaddress.ip_address(ip) in ipaddress.ip_network(x, strict=False):
            print("yes"); sys.exit(0)
    except ValueError:
        pass
print("no")
SAP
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

# ---- 本機 config 驗證（僅驗語法與合併結果；埠照正式同構，不需要任何代值）----
local_compose_config() {
  # 5122449703：不再用 eval——ENV_FILE／TRIAL_EXTRA_COMPOSE 是外部路徑，進 eval
  # 可挾帶 shell metacharacter 執行任意命令。先過字元白名單，再以 set -- 就地
  # 展開多個 -f 參數（路徑均不含空白，白名單保證）。
  case "$ENV_FILE" in *[!A-Za-z0-9_@.,/:-]*)
    echo "deploy: ENV_FILE 路徑含不允許的字元：$ENV_FILE" >&2; return 2 ;; esac
  case "${TRIAL_EXTRA_COMPOSE:-}" in *[!A-Za-z0-9_@.,/:\ -]*)
    echo "deploy: TRIAL_EXTRA_COMPOSE 路徑含不允許的字元：$TRIAL_EXTRA_COMPOSE" >&2; return 2 ;; esac
  set -- $(compose_files_local) --env-file "$ENV_FILE" config
  docker compose "$@"
}

echo "== nginxWebUI E-1003 部署（mode: ${MODE}）=="
echo "env 檔：$ENV_FILE"
echo "節點：${TRIAL_NODES}（部署目錄 \$HOME/${TRIAL_DIR}，批次 ${TRIAL_BATCH}）"
[ -n "$TRIAL_VIP" ] && echo "VIP：${TRIAL_VIP}（部署不會動它）"
echo "來源限制：鏈 ${SRC_CHAIN}（DOCKER-USER；只放行 TRIAL_ALLOW_NETS=${TRIAL_ALLOW_NETS:-（未填）} 與 TRIAL_MGMT_IPS=${TRIAL_MGMT_IPS:-（未填）}，22 不在清單＝不碰管理連線）"
echo "紀錄：$LOG"

# ================================================================
# load 段 1：環境檢查 → 檔案檢查 → 送檔 → 串流 tar → SHA-256 → docker load → 身分核對
# ================================================================
if [ "$MODE" = load ]; then
  # 試車第 7 步「保卷換映像」：--new-image 以 .env 的第二組身分（*_NEW）取代第一組，
  # 同一 TRIAL_DIR／資料卷直接換映像，不要求先 cleanup（compose 沿用同批卷，資料保留；
  # pre-images 紀錄沿用第一次 load 的——cleanup 時證明本批新增過映像）
  if [ "${NEW_IMAGE:-0}" = 1 ]; then
    [ -n "$TRIAL_SRC_TAR_NEW" ] || { echo "deploy: --new-image 需要 .env 的 TRIAL_SRC_TAR_NEW（第二組映像 tar 在建置機上的路徑）" >&2; exit 2; }
    [ -n "$TRIAL_TAR_SHA256_NEW" ] || { echo "deploy: --new-image 需要 .env 的 TRIAL_TAR_SHA256_NEW（第二組 tar 的 SHA-256）" >&2; exit 2; }
    [ -n "$TRIAL_SNAPSHOT_MANIFEST_NEW" ] || TRIAL_SNAPSHOT_MANIFEST_NEW="$TRIAL_SNAPSHOT_MANIFEST"
    TRIAL_SRC_TAR=$TRIAL_SRC_TAR_NEW
    TRIAL_TAR_SHA256=$TRIAL_TAR_SHA256_NEW
    TRIAL_IMAGE_ID=$TRIAL_IMAGE_ID_NEW
    TRIAL_SNAPSHOT_MANIFEST=$TRIAL_SNAPSHOT_MANIFEST_NEW
    echo "（--new-image：以第二組映像身分載入——保卷換映像，同一部署目錄與資料卷）"
  fi
  [ -n "$NGINX_WEBUI_VERSION" ] || { echo "deploy: .env 的 NGINX_WEBUI_VERSION 是空的（照交付 manifest 填映像 tag；沒有 latest 後備）" >&2; exit 2; }
  [ -n "$TRIAL_SRC_HOST" ] || { echo "deploy: .env 的 TRIAL_SRC_HOST 是空的（建置機 ssh 目標）" >&2; exit 2; }
  [ -n "$TRIAL_SRC_TAR" ] || { echo "deploy: .env 的 TRIAL_SRC_TAR 是空的（映像 tar 在建置機上的路徑）" >&2; exit 2; }
  [ -n "$TRIAL_TAR_SHA256" ] || { echo "deploy: .env 的 TRIAL_TAR_SHA256 是空的（照交付 manifest 填）" >&2; exit 2; }
  [ -n "$TRIAL_SNAPSHOT_MANIFEST" ] || { echo "deploy: .env 的 TRIAL_SNAPSHOT_MANIFEST 是空的（交付 manifest.json：load 段讀 images[] 逐層核對身分，verify 段讀 snapshot 欄）" >&2; exit 2; }
  [ -n "$POSTGRES_PASSWORD" ] || { echo "deploy: .env 的 POSTGRES_PASSWORD 是空的" >&2; exit 2; }
  command -v python3 >/dev/null 2>&1 || { echo "deploy: 控制端需要 python3（解析 manifest.json 的 images[]／snapshot 欄位）" >&2; exit 2; }
  log_line "mode=load 開始 hosts='$TRIAL_NODES' offline=true baseline_build_commit=${TRIAL_BUILD_COMMIT:-未填} tar_sha256=$TRIAL_TAR_SHA256 app_ref=$APP_REF pg_ref=$PG_REF"

  # 0a. 本機 compose 驗證（不需要 daemon；ports 照正式同構全介面，不需代值）
  if ! local_compose_config >/dev/null 2>&1; then
    echo "deploy: docker compose config 驗證失敗（.env 必填值沒填好？）" >&2
    local_compose_config 2>&1 | head -10 >&2
    exit 1
  fi
  echo "0/7 本機 compose config 驗證 OK（埠發佈與來源限制以 up 段逐台核對）"
  log_line "step=local-compose-config exit=0"

  # 0b. 固定驗證碼不進正式檔（部署端第二道擋；Test driver 的 TRIAL_EXTRA_COMPOSE 是核准的測試覆寫，不在此限）。
  #     只掃非註解行（行首 # 含縮排的註解行排除）——檔內說明文字可以提 testCaptcha，但實際鍵/值出現就擋
  for f in "$PRODUCT_COMPOSE" "$TRIAL_COMPOSE" "$ENV_FILE"; do
    if grep -vE '^[[:space:]]*#' "$f" 2>/dev/null | grep -qiE 'testcaptcha'; then
      echo "deploy FAILED：$f 內含 testCaptcha（固定驗證碼只能存在 Test driver 的測試覆寫檔，不進正式 compose 與 .env）" >&2
      log_line "step=captcha-check exit=1 file=$f result=非註解行含 testCaptcha"
      exit 1
    fi
  done
  echo "0/7 testCaptcha 檢查 OK（正式 compose 與 .env 都不含固定驗證碼）"
  log_line "step=captcha-check exit=0"

  # 0c. 交付 manifest 的 images[] 逐層核對（Dispatcher e62470/e62504）——load 前全在建置機端讀，不落地
  #     images[]：每角色一列（role/ref/imageIdType/image_id/repo_digest/tarConfigMember/configDigest/
  #     platformManifestDigest/indexDigest）；對照 .env 組出的 APP_REF／PG_REF；tar 內 RepoTags 對
  #     images[] ref 唯一且無額外映像或標籤；tarConfigMember 指到的 Config 成員內容 SHA-256＝configDigest
  IMG_PY=$(cat <<'PYEOF'
import json, re, sys
def die(msg):
    print(f"IMG_ERROR={msg}")
    sys.exit(1)
try:
    m = json.load(sys.stdin)
except Exception as e:
    die(f"manifest-not-json:{e}")
imgs = m.get("images")
if not isinstance(imgs, list) or not imgs:
    die("images-missing")
SAFE = re.compile(r"^[A-Za-z0-9@.,/:_+-]+$")
HEX64 = re.compile(r"[0-9a-fA-F]{64}")
def opt_sha(v, name):
    if v is None or v == "":
        return ""
    if not isinstance(v, str):
        die(f"images.{name}-invalid")
    s = v[7:] if v.startswith("sha256:") else v
    if not HEX64.fullmatch(s):
        die(f"images.{name}-invalid")
    return s
seen_roles = set()
seen_refs = set()
for it in imgs:
    if not isinstance(it, dict):
        die("images-item-invalid")
    role = it.get("role")
    ref = it.get("ref")
    if not isinstance(role, str) or not re.fullmatch(r"[a-z][a-z0-9-]*", role):
        die(f"images.role-invalid:{role}")
    if not isinstance(ref, str) or not ref or not SAFE.fullmatch(ref):
        die(f"images.ref-invalid:{role}")
    if role in seen_roles:
        die(f"images.role-duplicate:{role}")
    if ref in seen_refs:
        die(f"images.ref-duplicate:{ref}")
    seen_roles.add(role)
    seen_refs.add(ref)
    idt = it.get("imageIdType")
    if idt is None:
        idt = "config"
    if idt not in ("config", "platformManifest", "index"):
        die(f"images.imageIdType-invalid:{role}:{idt}")
    image_id = opt_sha(it.get("image_id"), "image_id")
    repo_digest = opt_sha(it.get("repo_digest"), "repo_digest")
    plat = opt_sha(it.get("platformManifestDigest"), "platformManifestDigest")
    idx = opt_sha(it.get("indexDigest"), "indexDigest")
    member = it.get("tarConfigMember")
    if member is not None and member != "":
        if not isinstance(member, str) or not re.fullmatch(r"[0-9a-f]+\.json", member):
            die(f"images.tarConfigMember-invalid:{role}")
    else:
        member = ""
    config_digest = opt_sha(it.get("configDigest"), "configDigest")
    # 角色必填欄位（交付合約；5122449722）——在 idt 身分檢查之前：postgres／ha 系
    # 角色的 repo_digest 必填（load 段的 RepoDigests 逐角色核對以它為依據，缺了＝
    # 該項核對靜默跳過）；ha 系角色以 platformManifest 為身分時 platformManifestDigest
    # 也要填（不可只靠 repo_digest 兜）
    if role in ("postgres", "keepalived", "ha") and not repo_digest:
        die(f"images.repo_digest-missing:{role}")
    if role in ("keepalived", "ha") and idt == "platformManifest" and not plat:
        die(f"images.platformManifestDigest-missing:{role}")
    if idt == "config" and not image_id:
        die(f"images.image_id-missing:{role}")
    if idt == "platformManifest" and not (plat or repo_digest):
        die(f"images.platformManifestDigest-missing:{role}")
    if idt == "index" and not (idx or repo_digest):
        die(f"images.indexDigest-missing:{role}")
    if (member and not config_digest) or (config_digest and not member):
        die(f"images.configFields-incomplete:{role}")
    # tar：本角色映像所在的交付 tar（選填；與 .env 的 TRIAL_SRC_TAR 檔名一致性在控制端核）
    tar = it.get("tar")
    if tar is None or tar == "":
        tar = ""
    elif isinstance(tar, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]*", tar) and ".." not in tar.split("/"):
        pass
    else:
        die(f"images.tar-invalid:{role}")
    # identityEvidence：身分證據（選填）——sha256 值、建置機 manifest 同目錄下的檔名，或
    # e62496 正式 schema 的物件 {path, sha256}（path＝批次相對路徑、sha256＝該檔案的雜湊；
    # 0c 端先驗檔案實際雜湊＝物件 sha256，再從檔內取 hex64 對照層 digest）
    ev = it.get("identityEvidence")
    if ev is None or ev == "":
        ev = ""
    elif isinstance(ev, dict):
        p = ev.get("path")
        v = ev.get("sha256")
        if (not isinstance(p, str) or not p or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]*", p)
                or ".." in p.split("/") or not isinstance(v, str)
                or not HEX64.fullmatch(v[7:] if v.startswith("sha256:") else v)):
            die(f"images.identityEvidence-invalid:{role}")
        ev = p
        print(f"IMGEV={role}|{p}|{v[7:] if v.startswith('sha256:') else v}")
    elif isinstance(ev, str) and HEX64.fullmatch(ev[7:] if ev.startswith("sha256:") else ev):
        ev = "sha256:" + (ev[7:] if ev.startswith("sha256:") else ev)
    elif isinstance(ev, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", ev):
        pass
    else:
        die(f"images.identityEvidence-invalid:{role}")
    print(f"IMG={role}|{ref}|{idt}|{image_id}|{repo_digest}|{plat}|{idx}|{member}|{config_digest}|{tar}|{ev}")
# manifest 層的 nodeFiles[]：隨 load 送兩台的接收清單（e62470：只是兩機接收清單）——
# 每項可以是物件 {name|path, sha256} 或字串（檔名／批次相對路徑；sha256 不在 manifest 內，
# 以 .236 原件雜湊為準）；缺此欄＝只送固定三件、僅與 .236 原件核
nf = m.get("nodeFiles")
if nf is None:
    print("NODEFILES=none")
else:
    if not isinstance(nf, list) or not nf:
        die("nodeFiles-invalid")
    seen_names = set()
    for e in nf:
        sha = None
        if isinstance(e, str):
            # e62470/e62496 相容字串形態：批次相對檔名（sha256 由 .236 原件核，manifest 不帶）
            name = e
        elif isinstance(e, dict):
            name = e.get("name")
            if name is None:
                name = e.get("path")
            sha = e.get("sha256")
            if not isinstance(sha, str):
                die(f"nodeFiles.sha256-missing:{name}")
        else:
            die("nodeFiles-item-invalid")
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]*", name) or ".." in name.split("/"):
            die(f"nodeFiles.name-invalid:{name}")
        if name in seen_names:
            die(f"nodeFiles.name-duplicate:{name}")
        seen_names.add(name)
        s = ""
        if sha is not None:
            s = sha[7:] if sha.startswith("sha256:") else sha
            if not HEX64.fullmatch(s):
                die(f"nodeFiles.sha256-invalid:{name}")
        print(f"NODEFILE={name}|{s}")
    print(f"NODEFILES={len(nf)}")
PYEOF
)
  TAR_PY=$(cat <<'PYEOF'
import json, sys
def die(msg):
    print(f"TAR_ERROR={msg}")
    sys.exit(1)
try:
    d = json.load(sys.stdin)
except Exception as e:
    die(f"tar-manifest-not-json:{e}")
tags = d.get("RepoTags")
if not isinstance(tags, list):
    die("RepoTags-missing")
seen = set()
for t in tags:
    if not isinstance(t, str) or not t:
        die(f"RepoTags-item-invalid:{t}")
    if t in seen:
        die(f"RepoTags-duplicate:{t}")
    seen.add(t)
    print(f"TAR_TAG={t}")
print(f"TAR_TAGS={len(tags)}")
PYEOF
)
  MANIFEST_DIR=$(dirname "$TRIAL_SNAPSHOT_MANIFEST")
  IMG_INFO=$( ($SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SNAPSHOT_MANIFEST'") 2>/dev/null | python3 -c "$IMG_PY" || true)
  if [ -z "$IMG_INFO" ] || case "$IMG_INFO" in *IMG_ERROR*) true;; *) false;; esac; then
    echo "deploy FAILED：manifest 的 images[] 取不到或格式不符：$(printf '%s\n' "$IMG_INFO" | sed -n 's/^IMG_ERROR=//p')" >&2
    log_line "step=images-manifest exit=1 result='${IMG_INFO:-no-output}'"
    exit 1
  fi
  # 找 app／postgres 兩個主角色的列（ref 對 .env 組出的值；ref 含 / 與 :，用 awk 逐欄比對）
  APP_IMG=$(printf '%s\n' "$IMG_INFO" | awk -F'|' -v r="$APP_REF" '$2 == r {print; exit}' | sed 's/^IMG=[^|]*|[^|]*|//')
  PG_IMG=$(printf '%s\n' "$IMG_INFO" | awk -F'|' -v r="$PG_REF" '$2 == r {print; exit}' | sed 's/^IMG=[^|]*|[^|]*|//')
  if [ -z "$APP_IMG" ] || [ -z "$PG_IMG" ]; then
    echo "deploy FAILED：manifest images[] 沒有對應 ${APP_REF} 或 ${PG_REF} 的角色列" >&2
    log_line "step=images-manifest exit=1 app_ref=$APP_REF pg_ref=$PG_REF result=role-missing"
    exit 1
  fi
  # .env 的身分欄位有填時必須與 manifest 一致（防手填錯；沒填＝manifest 為準）
  APP_IMG_ID=$(printf '%s' "$APP_IMG" | cut -d'|' -f2)
  PG_REPO_DIGEST=$(printf '%s' "$PG_IMG" | cut -d'|' -f3)
  if [ -n "$TRIAL_IMAGE_ID" ] && [ "$TRIAL_IMAGE_ID" != "sha256:${APP_IMG_ID}" ] && [ "$TRIAL_IMAGE_ID" != "${APP_IMG_ID}" ]; then
    echo "deploy FAILED：.env 的 TRIAL_IMAGE_ID（${TRIAL_IMAGE_ID}）與 manifest images[] 的 image_id（sha256:${APP_IMG_ID}）不一致" >&2
    log_line "step=images-manifest exit=1 env_image_id=$TRIAL_IMAGE_ID manifest_image_id=sha256:${APP_IMG_ID} diff=不符"
    exit 1
  fi
  if [ -n "$TRIAL_POSTGRES_DIGEST" ]; then
    case "sha256:${PG_REPO_DIGEST}" in
      "$TRIAL_POSTGRES_DIGEST") : ;;
      *)
        echo "deploy FAILED：.env 的 TRIAL_POSTGRES_DIGEST（${TRIAL_POSTGRES_DIGEST}）與 manifest images[] 的 repo_digest（sha256:${PG_REPO_DIGEST}）不一致" >&2
        log_line "step=images-manifest exit=1 env_pg_digest=$TRIAL_POSTGRES_DIGEST manifest_pg_digest=sha256:${PG_REPO_DIGEST} diff=不符"
        exit 1
        ;;
    esac
  fi
  # tool 角色（iptables 工具映像）：僅整組按 manifest 核——manifest 有 tool 列，.env 就必須帶同值
  # ref／image_id（block.sh 阻斷前的「再驗相同 ID」以它為準）；.env 填了 tool 欄位但 manifest 沒有＝擋
  TOOL_IMG=$(printf '%s\n' "$IMG_INFO" | sed -n 's/^IMG=//p' | awk -F'|' -v r=tool '$1 == r {print; exit}')
  if [ -n "$TOOL_IMG" ]; then
    TOOL_REF_M=$(printf '%s' "$TOOL_IMG" | cut -d'|' -f2)
    TOOL_IID_M=$(printf '%s' "$TOOL_IMG" | cut -d'|' -f4)
    TOOL_CD_M=$(printf '%s' "$TOOL_IMG" | cut -d'|' -f9)
    if [ -z "$TRIAL_TOOL_REF" ] || [ -z "$TRIAL_TOOL_IMAGE_ID" ]; then
      echo "deploy FAILED：manifest images[] 有 tool 角色（${TOOL_REF_M}）但 .env 缺 TRIAL_TOOL_REF／TRIAL_TOOL_IMAGE_ID（block.sh 阻斷前的身分前核需要它）" >&2
      log_line "step=images-manifest exit=1 result=tool-env-fields-missing tool_ref=$TOOL_REF_M"
      exit 1
    fi
    if [ "$TRIAL_TOOL_REF" != "$TOOL_REF_M" ]; then
      echo "deploy FAILED：.env 的 TRIAL_TOOL_REF（${TRIAL_TOOL_REF}）與 manifest tool 角色的 ref（${TOOL_REF_M}）不一致" >&2
      log_line "step=images-manifest exit=1 env_tool_ref=$TRIAL_TOOL_REF manifest_tool_ref=$TOOL_REF_M diff=不符"
      exit 1
    fi
    if [ "$TRIAL_TOOL_IMAGE_ID" != "sha256:${TOOL_IID_M}" ] && [ "$TRIAL_TOOL_IMAGE_ID" != "${TOOL_IID_M}" ]; then
      echo "deploy FAILED：.env 的 TRIAL_TOOL_IMAGE_ID（${TRIAL_TOOL_IMAGE_ID}）與 manifest tool 角色的 image_id（sha256:${TOOL_IID_M}）不一致" >&2
      log_line "step=images-manifest exit=1 env_tool_image_id=$TRIAL_TOOL_IMAGE_ID manifest_tool_image_id=sha256:${TOOL_IID_M} diff=不符"
      exit 1
    fi
    if [ -n "$TRIAL_TOOL_CONFIG_DIGEST" ] && [ -n "$TOOL_CD_M" ]; then
      if [ "$TRIAL_TOOL_CONFIG_DIGEST" != "sha256:${TOOL_CD_M}" ] && [ "$TRIAL_TOOL_CONFIG_DIGEST" != "${TOOL_CD_M}" ]; then
        echo "deploy FAILED：.env 的 TRIAL_TOOL_CONFIG_DIGEST（${TRIAL_TOOL_CONFIG_DIGEST}）與 manifest tool 角色的 configDigest（sha256:${TOOL_CD_M}）不一致" >&2
        log_line "step=images-manifest exit=1 env_tool_config=$TRIAL_TOOL_CONFIG_DIGEST manifest_tool_config=sha256:${TOOL_CD_M} diff=不符"
        exit 1
      fi
    fi
    echo "   tool 角色核對 OK：${TOOL_REF_M}＝.env TRIAL_TOOL_REF，image_id 與 manifest 一致"
    log_line "step=images-manifest tool_ref=$TOOL_REF_M tool_image_id=sha256:${TOOL_IID_M} result=env-manifest-一致"
  elif [ -n "$TRIAL_TOOL_REF" ] || [ -n "$TRIAL_TOOL_IMAGE_ID" ] || [ -n "$TRIAL_TOOL_CONFIG_DIGEST" ]; then
    echo "deploy FAILED：.env 填了 TRIAL_TOOL_* 欄位，但 manifest images[] 沒有 tool 角色（未經 manifest 核對的工具映像身分不能作為 block.sh 前核依據）" >&2
    log_line "step=images-manifest exit=1 result=tool-fields-without-manifest-role"
    exit 1
  fi
  # tar 內 manifest.json 的 RepoTags：對 images[] ref 唯一、無額外映像或標籤、無主角色缺漏
  tar_mf=$($SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SRC_TAR'" 2>/dev/null | tar -xOf - manifest.json 2>/dev/null || true)
  TAR_INFO=$(printf '%s' "$tar_mf" | python3 -c "$TAR_PY" || true)
  if [ -z "$TAR_INFO" ] || case "$TAR_INFO" in *TAR_ERROR*) true;; *) false;; esac; then
    echo "deploy FAILED：tar 內 manifest.json 取不到或格式不符：$(printf '%s\n' "$TAR_INFO" | sed -n 's/^TAR_ERROR=//p')" >&2
    log_line "step=images-tar exit=1 result='$(printf '%s' "$TAR_INFO" | sed -n 's/^TAR_ERROR=//p')'"
    exit 1
  fi
  extra_tags=""
  for tag in $(printf '%s\n' "$TAR_INFO" | sed -n 's/^TAR_TAG=//p'); do
    if ! printf '%s\n' "$IMG_INFO" | awk -F'|' -v t="$tag" '$2 == t' | grep -q .; then
      extra_tags="$extra_tags $tag"
    fi
  done
  if [ -n "$extra_tags" ]; then
    echo "deploy FAILED：tar 內有 images[] 沒有的標籤（額外映像或標籤即停）：${extra_tags}" >&2
    log_line "step=images-tar exit=1 extra_tags='$extra_tags'"
    exit 1
  fi
  # 缺漏即停：images[] 的每個 ref 都必須在 tar 的 RepoTags 裡（不只主角色）
  for must in $(printf '%s\n' "$IMG_INFO" | sed -n 's/^IMG=//p' | cut -d'|' -f2); do
    if ! printf '%s\n' "$TAR_INFO" | grep -qxF "TAR_TAG=${must}"; then
      echo "deploy FAILED：tar 內 RepoTags 缺 ${must}（缺漏即停）" >&2
      log_line "step=images-tar exit=1 missing_tag=$must"
      exit 1
    fi
  done
  # tarConfigMember 指到的 Config 成員內容 SHA-256＝configDigest；tar 欄位與 TRIAL_SRC_TAR 檔名一致；
  # platformManifest/index 角色：對應 digest 對照 identityEvidence（值或建置機上的 evidence 檔）
  # identityEvidence 檔（e62496 identity JSON）的層 digest 解析：schema 有多個 hex64
  #（descriptors[].digest、formatEvidence.sha256、diff_ids…），欄位順序不保證「該
  # imageIdType 對應層」排第一——依 schema 取對應層（index/platformManifest→linux/amd64
  # manifest 的 digest；config→config 描述器的 digest），取不到明確停報
  EVPY=$(cat <<'PYEOF'
import json, re, sys
def die(msg):
    print(f"EV_ERROR={msg}")
    sys.exit(1)
try:
    d = json.load(sys.stdin)
except Exception as e:
    die(f"not-json:{e}")
if not isinstance(d, dict):
    die("not-object")
hexsha = re.compile(r"^[0-9a-fA-F]{64}$")
def norm(v):
    if not isinstance(v, str):
        return None
    s = v[7:] if v.startswith("sha256:") else v
    return s.lower() if hexsha.fullmatch(s) else None
idt = sys.argv[1] if len(sys.argv) > 1 else ""
if idt not in ("config", "platformManifest", "index"):
    die(f"layer-unknown:{idt}")
def digest_of(e):
    return norm(e.get("digest")) if isinstance(e, dict) else None
def from_list(entries):
    # manifests[]／descriptors[]：index／platformManifest 層＝linux/amd64 manifest 的
    # digest；無 platform 欄的 manifest 型描述器只在「恰一個候選」時採用（多個＝歧義停報）；
    # config 層＝mediaType/type 含 config 的描述器（同樣恰一個才採用）
    got = []
    for e in entries or []:
        if not isinstance(e, dict):
            continue
        dg = digest_of(e)
        if dg is None:
            continue
        mt = str(e.get("mediaType") or e.get("type") or "")
        p = e.get("platform")
        if idt == "config":
            if "config" in mt:
                got.append(dg)
        else:
            if isinstance(p, dict) and p.get("architecture") == "amd64" and p.get("os") == "linux":
                return dg
            if "manifest" in mt and not isinstance(p, dict):
                got.append(dg)
    return got[0] if len(got) == 1 else None
v = None
if idt == "config":
    c = d.get("config") if isinstance(d.get("config"), dict) else (d.get("Config") if isinstance(d.get("Config"), dict) else None)
    v = norm(c.get("digest")) if isinstance(c, dict) else None
    if v is None:
        v = from_list(d.get("descriptors") or d.get("manifests"))
    if v is None:
        v = norm(d.get("configDigest"))
else:
    v = from_list(d.get("manifests"))
    if v is None:
        v = from_list(d.get("descriptors"))
    if v is None and isinstance(d.get("platformManifest"), dict):
        v = norm(d["platformManifest"].get("digest"))
    if v is None:
        v = norm(d.get("manifestDigest")) or norm(d.get("indexDigest"))
if v is None:
    die(f"{idt}-digest-unresolved")
print(f"EV_SHA={v}")
PYEOF
  )
  for line in $(printf '%s\n' "$IMG_INFO" | sed -n 's/^IMG=//p'); do
    IFS='|' read -r _role _ref _idt _iid _rd _plat _idx _member _cdigest _tar _ev <<EOF2
$line
EOF2
    if [ -n "$_tar" ] && [ "$(basename "$_tar")" != "$(basename "$TRIAL_SRC_TAR")" ]; then
      echo "deploy FAILED：${_ref} 的 images[].tar（${_tar}）與 .env 的 TRIAL_SRC_TAR 檔名（$(basename "$TRIAL_SRC_TAR")）不一致" >&2
      log_line "step=images-manifest exit=1 role=$_role tar=$_tar expect_tar=$(basename "$TRIAL_SRC_TAR") diff=不符"
      exit 1
    fi
    if [ "$_idt" != "config" ]; then
      _want=$_plat
      [ "$_idt" = index ] && _want=$_idx
      [ -n "$_want" ] || _want=$_rd
      if [ -n "$_ev" ]; then
        # 物件模式（IMGEV 行）：{path, sha256}——先驗建置機上該檔實際雜湊＝物件 sha256，再取檔內 hex64 對照
        case "$_ev" in
          sha256:*)
            if [ "$_ev" != "sha256:$_want" ]; then
              echo "deploy FAILED：${_ref} 的 identityEvidence（${_ev}）與 ${_idt} 層 digest（sha256:${_want}）不一致" >&2
              log_line "step=identity-evidence exit=1 role=$_role expect=sha256:$_want evidence=$_ev diff=不符"
              exit 1
            fi
            ev_src="值"
            ;;
          *)
            # 物件模式：先驗建置機上該檔實際雜湊＝物件 sha256（cat 直接進管線算——
            # 不經 $() 存文字，$(...) 會剝掉檔尾換行讓雜湊必錯）
            _obj_sha=$(printf '%s\n' "$IMG_INFO" | sed -n "s/^IMGEV=${_role}|[^|]*|//p" | head -1)
            if [ -n "$_obj_sha" ]; then
              _ev_file_sha=$($SSH "$TRIAL_SRC_HOST" "cat '$MANIFEST_DIR/$_ev'" 2>/dev/null | shasum -a 256 | awk '{print $1}' || true)
              if [ "${_ev_file_sha:-}" != "$_obj_sha" ]; then
                echo "deploy FAILED：${_ref} 的 identityEvidence 物件（${_ev}）的 sha256（${_obj_sha}）與建置機檔案實際雜湊（${_ev_file_sha:-取不到}）不符" >&2
                log_line "step=identity-evidence exit=1 role=$_role file=$_ev obj_sha256=$_obj_sha actual='${_ev_file_sha:-none}' diff=不符"
                exit 1
              fi
              ev_src="物件"
            else
              ev_src="檔案"
            fi
            # e62496 identity JSON 有多個 hex64（descriptors[].digest、formatEvidence.sha256、
            # diff_ids…）——依 schema 解析取「該 imageIdType 對應層」的 digest（EVPY），
            # 不再 grep 第一個 hex64（欄位順序不保證對應層排第一，比到別的 digest 會誤判）
            ev_out=$($SSH "$TRIAL_SRC_HOST" "cat '$MANIFEST_DIR/$_ev'" 2>/dev/null | python3 -c "$EVPY" "$_idt" 2>&1 || true)
            case "$ev_out" in
              EV_ERROR=*)
                echo "deploy FAILED：${_ref} 的 identityEvidence 檔（${MANIFEST_DIR}/${_ev}）解析不出 ${_idt} 層 digest：$(printf '%s\n' "$ev_out" | sed -n 's/^EV_ERROR=//p')" >&2
                log_line "step=identity-evidence exit=1 role=$_role file=$_ev layer=$_idt error='$(printf '%s' "$ev_out" | sed -n 's/^EV_ERROR=//p')'"
                exit 1
                ;;
            esac
            ev_sha=$(printf '%s\n' "$ev_out" | sed -n 's/^EV_SHA=//p')
            if [ "${ev_sha:-}" != "$_want" ]; then
              echo "deploy FAILED：${_ref} 的 identityEvidence 檔（${MANIFEST_DIR}/${_ev}）取不到或雜湊不符：期望 sha256:${_want}，實際 ${ev_sha:-（取不到）}" >&2
              log_line "step=identity-evidence exit=1 role=$_role file=$_ev layer=$_idt expect=sha256:$_want actual='${ev_sha:-none}' diff=不符"
              exit 1
            fi
            ;;
        esac
        echo "   ${_ref} 的 identityEvidence（${ev_src}）與 ${_idt} 層 digest 一致（sha256:${_want}）"
        log_line "step=identity-evidence role=$_role layer=$_idt expect=sha256:$_want source=$ev_src exit=0"
      else
        echo "   ${_ref} 未附 identityEvidence（載入後以 RepoDigests 分層核對）"
        log_line "step=identity-evidence role=$_role layer=$_idt source=none note=repo-digests-only"
      fi
    fi
    [ -n "$_member" ] && [ -n "$_cdigest" ] || continue
    got_c=$($SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SRC_TAR'" 2>/dev/null | tar -xOf - "$_member" 2>/dev/null | shasum -a 256 | awk '{print $1}' || true)
    if [ "${got_c:-}" != "$_cdigest" ]; then
      echo "deploy FAILED：${_ref} 的 tarConfigMember（${_member}）內容 SHA-256 不符：期望 ${_cdigest}，實際 ${got_c:-（取不到）}" >&2
      log_line "step=images-tar exit=1 role=$_role member=$_member expect=$_cdigest actual='${got_c:-none}' diff=不符"
      exit 1
    fi
    echo "   ${_ref} 的 tarConfigMember ${_member} 內容 SHA-256 一致（${_cdigest}）"
    log_line "step=images-tar role=$_role member=$_member configDigest=$_cdigest exit=0"
  done
  echo "0/7 images[] 核對 OK（角色齊、.env 與 manifest 一致、tar RepoTags 無缺漏無額外、Config 成員雜湊一致）"
  log_line "step=images-manifest exit=0 app_ref=$APP_REF pg_ref=$PG_REF tar_tags=$(printf '%s\n' "$TAR_INFO" | sed -n 's/^TAR_TAGS=//p')"

  # 0d. nodeFiles（Dispatcher e62504 裁定）：隨 load 送兩台的「接收清單」（e62470：nodeFiles
  #     只是兩機接收清單，缺此欄＝只送固定三件）。逐件從 .236 原件落地並核 SHA-256：
  #     物件項（帶 sha256）與 manifest 列表核、字串項（e62470 形態，manifest 不帶 sha）
  #     以 .236 原件雜湊為準；manifest.json 自身與 SHA256SUMS 因「互含對方雜湊」
  #     （e62496：SHA256SUMS 內容列 manifest.json 的 sha、manifest.nodeFiles 列 SHA256SUMS
  #     的 sha）是 fixed-point，列表核對豁免（傳輸一致性與 .236 原件把關）。
  #     映像 tar（TRIAL_SRC_TAR 同名件）不在此下載——維持 3/7 串流直進節點、不落地控制端。
  #     Test driver 在 .236 另核全量，部署物只核「同批已驗」這幾件。
  NODE_TMP=$(mktemp -d /tmp/e1003-nodefiles.XXXXXX) || { echo "deploy FAILED：控制端建暫存目錄失敗" >&2; exit 1; }
  trap 'rm -rf "$NODE_TMP"' EXIT INT TERM
  MF_BN=$(basename "$TRIAL_SNAPSHOT_MANIFEST")
  NF_FIXED="$MF_BN SHA256SUMS nginx-baseline.json"
  TAR_BN=$(basename "$TRIAL_SRC_TAR")
  nf_listed=$(printf '%s\n' "$IMG_INFO" | sed -n 's/^NODEFILES=//p')
  if [ -n "$nf_listed" ] && [ "$nf_listed" != none ]; then
    # nodeFiles 只是接收清單（e62470）：列什麼送什麼，不強制必含哪一件——但 e62470 另裁定
    # manifest.json、SHA256SUMS 兩件「另必傳」：正式 manifest 的 nodeFiles 不列 SHA256SUMS，
    # 這裡固定把兩件併進送檔清單（映像 tar 只跳過實際傳送，它在清單要求中的地位不變，
    # 也不要求 SHA256SUMS 列在 nodeFiles）
    NF_SHIP_LIST=$(printf '%s\n' "$IMG_INFO" | sed -n 's/^NODEFILE=//p' | cut -d'|' -f1)
    # manifest.json 與 SHA256SUMS 固定必送（即使在列表裡也去重後恰一份）
    NF_SHIP_LIST=$( (printf '%s\n' "$NF_SHIP_LIST"; printf '%s\n' "$MF_BN" "SHA256SUMS") | awk '!seen[$0]++' | tr '\n' ' ')
  else
    NF_SHIP_LIST=$NF_FIXED
    echo "   manifest 無 nodeFiles 欄：只送固定三件，僅與 .236 原件核對"
    log_line "step=nodefiles note=no-nodefiles-field ship='$NF_FIXED'"
  fi
  NF_PAIRS=""
  nf_skip_tar=""
  for f in $NF_SHIP_LIST; do
    if [ "$f" = "$MF_BN" ]; then nf_src=$TRIAL_SNAPSHOT_MANIFEST; else nf_src="$MANIFEST_DIR/$f"; fi
    if [ "$f" = "$TAR_BN" ]; then
      # 映像 tar 不從 nodeFiles 走：控制端不落地——由 3/7 串流直進節點＋固定雜湊核對
      nf_skip_tar="$nf_skip_tar $f"
      echo "   nodeFiles 列了映像 tar（${f}）：不在控制端落地，維持 3/7 串流與固定雜湊核對"
      log_line "step=nodefiles file=$f note=tar-stream-not-nodefile"
      continue
    fi
    # 子目錄路徑（例 offline/in-box.json）先建父目錄，落地才不會 No such file or directory
    mkdir -p "$(dirname "$NODE_TMP/$f")" || { echo "deploy FAILED：控制端建 nodeFiles 暫存父目錄失敗（${NODE_TMP}/${f}）" >&2; log_line "step=nodefiles exit=1 file=$f note=mkdir-local-failed"; exit 1; }
    if ! $SSH "$TRIAL_SRC_HOST" "cat '$nf_src'" > "$NODE_TMP/$f" 2>/dev/null || [ ! -s "$NODE_TMP/$f" ]; then
      echo "deploy FAILED：建置機取不到 nodeFiles 的 ${f}（$TRIAL_SRC_HOST:${nf_src}；缺件即停）" >&2
      log_line "step=nodefiles exit=1 missing=$f src=$nf_src"
      exit 1
    fi
    nf_sha=$(shasum -a 256 "$NODE_TMP/$f" | awk '{print $1}')
    NF_PAIRS="${NF_PAIRS}${f} ${nf_sha}
"
    if [ -n "$nf_listed" ] && [ "$nf_listed" != none ]; then
      # awk 比對（不用 sed：子目錄路徑的「/」會打斷 sed 的 s// 分隔符）
      nf_expect=$(printf '%s\n' "$IMG_INFO" | awk -F'|' -v n="$f" '$1 == "NODEFILE=" n { print $2; exit }')
      if [ "$f" = "$MF_BN" ]; then
        echo "   manifest.json 的列表雜湊＝自我引用，核對豁免（傳輸一致性：原件雜湊 ${nf_sha}＝落地雜湊；完整性另由 SHA256SUMS 把關）"
        log_line "step=nodefiles file=$f sha256=$nf_sha note=self-hash-exempt"
      elif [ "$f" = SHA256SUMS ]; then
        echo "   SHA256SUMS 與 manifest.json 互含對方雜湊（e62496），列表核對豁免（原件雜湊 ${nf_sha}＝落地雜湊）"
        log_line "step=nodefiles file=$f sha256=$nf_sha note=mutual-hash-exempt"
      elif [ -z "$nf_expect" ]; then
        # 字串形態（e62470）：manifest 不帶 sha——以 .236 原件雜湊為準（build-side）
        echo "   ${f}（字串形態，manifest 未帶 sha256）：以 .236 原件雜湊為準（sha256=${nf_sha}）"
        log_line "step=nodefiles file=$f sha256=$nf_sha source=build-side"
      elif [ "$nf_sha" != "$nf_expect" ]; then
        echo "deploy FAILED：${f} 與 .236 原件的雜湊（${nf_sha}）和 manifest nodeFiles 列表的（${nf_expect}）不一致" >&2
        log_line "step=nodefiles exit=1 file=$f original=$nf_sha listed=$nf_expect diff=不符"
        exit 1
      fi
    fi
  done
  printf '%s' "$NF_PAIRS" | sed 's/^/   nodeFiles 已驗：/'
  log_line "step=nodefiles exit=0 files='$NF_SHIP_LIST' tar_skipped='${nf_skip_tar:-none}'"
  if [ -n "$nf_listed" ] && [ "$nf_listed" != none ]; then
    echo "0/7 nodeFiles 核對 OK（與 .236 原件逐一核 SHA-256；物件項另與 manifest 列表核；互含對豁免已記 log；manifest.json＋SHA256SUMS 固定必送，隨送檔步落到兩台）"
  else
    echo "0/7 nodeFiles 核對 OK（與 .236 原件逐一核 SHA-256；manifest 無 nodeFiles 欄；隨送檔步落到兩台）"
  fi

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
    :
    [ -n "$TRIAL_IFACE" ] && check_args="$check_args --iface '$TRIAL_IFACE'"
    [ -n "$node_peer_hn" ] && check_args="$check_args --peer-hostname '$node_peer_hn'"
    check_args="$check_args --ref-time $(now_ms) --image '$APP_REF' --image '$PG_REF'"
    echo
    echo "[$entry] 1/7 環境檢查（host 階段）"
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
    echo "[$entry] 2/7 建目錄與送檔"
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
    # 實送清單＝已落地核對的（NF_PAIRS）；被 skip 的映像 tar 不在裡面（3/7 串流自己落地節點）
    NF_SENT_LIST=$(printf '%s' "$NF_PAIRS" | awk 'NF {print $1}' | tr '\n' ' ')
    for nf_name in $NF_SENT_LIST; do
      nf_dd=$(dirname "${TRIAL_DIR}/${nf_name}")
      if ! $SSH "$entry" "umask 077 && mkdir -p '$nf_dd' && cat > '$TRIAL_DIR/$nf_name'" < "$NODE_TMP/$nf_name"; then
        echo "[$entry] FAILED：第 2 步（送 nodeFiles 的 ${nf_name}）失敗" >&2
        exit 1
      fi
      nf_expect=$(printf '%s' "$NF_PAIRS" | awk -v n="$nf_name" '$1 == n {print $2}')
      got_nsha=$($SSH "$entry" "sha256sum '$TRIAL_DIR/$nf_name' | awk '{print \$1}'" 2>/dev/null || true)
      if [ "${got_nsha:-}" != "$nf_expect" ]; then
        echo "[$entry] FAILED：第 2 步（nodeFiles ${nf_name}）落地雜湊不符：期望 ${nf_expect}，實際 ${got_nsha:-?}" >&2
        log_line "host=${entry} step=ship-files exit=1 file=$nf_name expect=$nf_expect actual='${got_nsha:-?}' diff=不符"
        exit 1
      fi
      log_line "host=${entry} step=ship-files file=$nf_name sha256=$got_nsha exit=0"
    done
    echo "[$entry] 2/7 送檔 OK（含 nodeFiles：${NF_SENT_LIST}）"
    log_line "host=${entry} step=ship-files exit=0 files=$(remote_deploy_files),.env,nodefiles='$NF_SENT_LIST'"

    # 3. tar：已在就核對後跳過；沒有就從建置機串流（不在控制端落地、不覆寫既有檔案）。
    #    --new-image（保卷換映像）例外：本批舊 tar 在同路徑就重新串流、驗新 SHA-256 後
    #    原子換掉——換映像不要求先 cleanup（J）；舊 SHA-256 記進紀錄檔
    ship_tar() {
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
      echo "[$entry] 3/7 tar SHA-256 一致：$got_sha"
    }
    tar_state=$($SSH "$entry" "if [ -f '$REMOTE_TAR_REL' ]; then echo EXISTS \$(sha256sum '$REMOTE_TAR_REL' | awk '{print \$1}'); else echo MISSING; fi" 2>/dev/null || true)
    case "$tar_state" in
      "EXISTS $TRIAL_TAR_SHA256")
        echo "[$entry] 3/7 映像 tar 已在且 SHA-256 一致，跳過傳輸"
        log_line "host=${entry} step=tar exit=0 result=skip-sha-match"
        ;;
      EXISTS*)
        old_tar_sha=${tar_state#EXISTS }
        if [ "${NEW_IMAGE:-0}" = 1 ]; then
          echo "[$entry] 3/7 --new-image：本批舊 tar 在（SHA-256 ${old_tar_sha:-?}）——重新串流換新（先驗新 SHA-256 再原子換掉）"
          ship_tar
          log_line "host=${entry} step=tar exit=0 result=new-image-replaced old_sha256=$old_tar_sha sha256=$got_sha"
        else
          echo "[$entry] FAILED：第 3 步（映像 tar）目標機同路徑已有檔案但 SHA-256 不符（期望 ${TRIAL_TAR_SHA256}，實際 ${old_tar_sha:-?}），不覆寫；請先用該檔所屬批次的 .env 跑 cleanup --apply 清掉再重跑" >&2
          log_line "host=${entry} step=tar exit=1 result=sha-mismatch expect=$TRIAL_TAR_SHA256 actual=${old_tar_sha:-?} diff=不符"
          exit 1
        fi
        ;;
      MISSING)
        echo "[$entry] 3/7 串流映像 tar（$TRIAL_SRC_HOST:$TRIAL_SRC_TAR → \$HOME/${REMOTE_TAR_REL}）"
        ship_tar
        log_line "host=${entry} step=tar exit=0 sha256=$got_sha"
        ;;
      *)
        echo "[$entry] FAILED：第 3 步（查 tar 狀態）失敗：${tar_state:-無輸出}" >&2
        log_line "host=${entry} step=tar-state exit=1"
        exit 1
        ;;
    esac

    # 4. docker load（絕不 pull）——先記錄「本批第一次 load 前」主機上已有的 image Id
    #    （cleanup 段據此證明「本批新增」；同批重跑沿用第一次的紀錄，不覆寫）
    if ! grep -q "host=${entry} step=pre-images " "$LOG" 2>/dev/null; then
      pre_app=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$APP_REF' 2>/dev/null" | tr -d '\r\n' || true)
      pre_pg=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$PG_REF' 2>/dev/null" | tr -d '\r\n' || true)
      # 空值「留空」不塞中文佔位——cleanup 端要靠 app_id/pg_id 是否為空判定「本批新增」，
      # 塞了佔位字串會讓 zero-residual 分類永遠走 pre-existing 分支（殘留不會 FAIL）
      log_line "host=${entry} step=pre-images app_ref='$APP_REF' app_id='${pre_app:-}' pg_ref='$PG_REF' pg_id='${pre_pg:-}'"
    fi
    echo "[$entry] 4/7 docker load（絕不 pull）"
    load_out=$($SSH "$entry" "docker load -i '$REMOTE_TAR_REL'" 2>&1)
    load_rc=$?
    printf '%s\n' "$load_out" | sed "s/^/[$entry]   /"
    if [ "$load_rc" != 0 ]; then
      echo "[$entry] FAILED：第 4 步（docker load）exit $load_rc" >&2
      log_line "host=${entry} step=docker-load exit=$load_rc"
      exit 1
    fi
    log_line "host=${entry} step=docker-load exit=0 loaded='$(printf '%s' "$load_out" | tr '\n' ';' | cut -c1-200)'"

    # 5～6. 逐角色按 imageIdType 分層核對（Dispatcher e62470/e62504 裁定 3、4）：
    #    config 層→docker inspect .Id 對 manifest 的 image_id（本地 build 映像沒有 repo digest）；
    #    有 repo_digest 的角色（例：postgres 預載角色）→ RepoDigests 必含該 digest；
    #    platformManifest／index 角色→對應層 digest 必在 RepoDigests（identityEvidence 已在 0c 對照）。
    #    每台逐角色 .Id 收進 NODE_TMP/ids.tsv，迴圈後第 7 步驗「兩台載入結果一致」。
    for line in $(printf '%s\n' "$IMG_INFO" | sed -n 's/^IMG=//p'); do
      IFS='|' read -r _role _ref _idt _iid _rd _plat _idx _member _cdigest _tar _ev <<EOF2
$line
EOF2
      got_id=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$_ref'" 2>/dev/null | tr -d '\r\n' || true)
      if [ -z "$got_id" ]; then
        echo "[$entry] FAILED：第 5 步（${_role} ${_ref}）load 後找不到映像" >&2
        log_line "host=${entry} step=image-identity exit=1 role=$_role ref=$_ref result=missing"
        exit 1
      fi
      if [ "$_idt" = "config" ]; then
        if [ "$got_id" != "sha256:$_iid" ]; then
          echo "[$entry] FAILED：5/7（${_role} config 層）不符：期望 sha256:${_iid}，實際 $got_id" >&2
          log_line "host=${entry} step=image-identity exit=1 role=$_role layer=config expect=sha256:$_iid actual=$got_id diff=不符"
          exit 1
        fi
        echo "[$entry] 5/7 ${_role}（config 層）.Id 一致：$got_id"
        log_line "host=${entry} step=image-identity exit=0 role=$_role layer=config identity=$got_id"
      fi
      _want=""
      [ "$_idt" = "platformManifest" ] && _want=$_plat
      [ "$_idt" = "index" ] && _want=$_idx
      if [ -n "$_rd" ] || [ -n "$_want" ]; then
        got_rd=$($SSH "$entry" "docker image inspect --format '{{json .RepoDigests}}' '$_ref'" 2>/dev/null | tr -d '\r\n' || true)
        _dig_expect=""
        if [ -n "$_rd" ]; then
          case "$got_rd" in
            *"sha256:$_rd"*) _dig_expect="sha256:$_rd" ;;
            *)
              echo "[$entry] FAILED：6/7（${_role} repo_digest）RepoDigests 不含 sha256:${_rd}（實際 ${got_rd:-空}）" >&2
              log_line "host=${entry} step=image-digest exit=1 role=$_role layer=repo_digest expect=sha256:$_rd actual='${got_rd:-empty}' diff=不符"
              exit 1
              ;;
          esac
        fi
        if [ -n "$_want" ] && [ "$_want" != "$_rd" ]; then
          case "$got_rd" in
            *"sha256:$_want"*) _dig_expect="$_dig_expect sha256:$_want" ;;
            *)
              echo "[$entry] FAILED：6/7（${_role} ${_idt} 層）RepoDigests 不含 sha256:${_want}（實際 ${got_rd:-空}）" >&2
              log_line "host=${entry} step=image-digest exit=1 role=$_role layer=$_idt expect=sha256:$_want actual='${got_rd:-empty}' diff=不符"
              exit 1
              ;;
          esac
        fi
        echo "[$entry] 6/7 ${_role} digest 層一致（RepoDigests 含 ${_dig_expect# }）"
        log_line "host=${entry} step=image-digest exit=0 role=$_role layer=$_idt digests='${_dig_expect# }'"
      elif [ "$_idt" != "config" ]; then
        echo "[$entry] FAILED：6/7（${_role}）imageIdType=${_idt} 但 manifest 沒有可核對的 digest" >&2
        log_line "host=${entry} step=image-digest exit=1 role=$_role layer=$_idt result=no-digest"
        exit 1
      fi
      printf '%s|%s|%s\n' "$entry" "$_role" "$got_id" >> "$NODE_TMP/ids.tsv"
    done
    echo "[$entry] load 段完成（離線匯入，全程沒有 pull）"
  done

  # 7. 兩台載入結果一致：逐角色 .Id 兩台必須相同（單機＝僅一台可比，紀錄數對得上即過）
  n_expect=$(printf '%s\n' $TRIAL_NODES | grep -c .)
  role_bad=$(awk -F'|' '{print $2}' "$NODE_TMP/ids.tsv" | sort | uniq -c | awk -v n="$n_expect" '$1 != n {print $2}')
  if [ -n "$role_bad" ]; then
    echo "deploy FAILED：7/7（兩台載入結果一致）下列角色的紀錄數不是 ${n_expect} 台：$role_bad" >&2
    log_line "step=image-consistency exit=1 expected_hosts=$n_expect bad_roles='$role_bad'"
    exit 1
  fi
  id_dup=$(awk -F'|' '{print $2" "$3}' "$NODE_TMP/ids.tsv" | sort -u | awk '{print $1}' | uniq -d)
  if [ -n "$id_dup" ]; then
    echo "deploy FAILED：7/7（兩台載入結果一致）下列角色兩台的 .Id 不同：$id_dup" >&2
    for r in $id_dup; do
      awk -F'|' -v rr="$r" '$2 == rr {print "   " $1 "=" $3}' "$NODE_TMP/ids.tsv"
      log_line "step=image-consistency role=$r $(awk -F'|' -v rr="$r" '$2 == rr {print $1"="$3}' "$NODE_TMP/ids.tsv" | tr '\n' ' ')"
    done
    log_line "step=image-consistency exit=1 diff_roles='$id_dup'"
    exit 1
  fi
  echo "7/7 兩台載入結果一致（逐角色 .Id 兩台相同）"
  log_line "step=image-consistency exit=0 roles='$(awk -F'|' '{print $2}' "$NODE_TMP/ids.tsv" | sort -u | tr '\n' ' ')' n_hosts=$n_expect"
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
  [ -n "$TRIAL_SRC_HOST" ] || { echo "deploy: .env 的 TRIAL_SRC_HOST 是空的（verify 段要從建置機讀 manifest 與（portable 時）串流快照）" >&2; exit 2; }
  [ -n "$TRIAL_SNAPSHOT_MANIFEST" ] || { echo "deploy: .env 的 TRIAL_SNAPSHOT_MANIFEST 是空的（交付 manifest.json 在建置機上的路徑；verify 段取 snapshot 欄位）" >&2; exit 2; }
  command -v python3 >/dev/null 2>&1 || { echo "deploy: 控制端需要 python3（解析 manifest.json 的 snapshot 欄位）" >&2; exit 2; }
  log_line "mode=verify 開始 hosts='$TRIAL_NODES' app_ref=$APP_REF baseline_build_commit=${TRIAL_BUILD_COMMIT:-未填} snapshot_tar=${TRIAL_SNAPSHOT_TAR:-（in-box-only 模式不需要）} snapshot_manifest=$TRIAL_SNAPSHOT_MANIFEST"

  # ---- 快照資訊：從建置機拿 manifest.json，取 snapshot 欄位並驗格式（值全過白名單才用）----
  # python 碼放變數、-c 帶入，stdin 留給管線進來的 manifest JSON
  SNAP_BN=$(basename "${TRIAL_SNAPSHOT_TAR:-x}")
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
safe = re.compile(r"^[A-Za-z0-9@.,/:_+-]+$")
# nodeFiles 內的 nginx-baseline.json（K：verify 的模組基準檔，完整性以 manifest 為準；
# 字串形態（e62470 接收清單）或沒列＝manifest 不帶 sha，記空值由 Test driver 另核）
_base_sha = ""
for _e in m.get("nodeFiles") or []:
    _n = _e if isinstance(_e, str) else (( _e.get("name") or _e.get("path")) if isinstance(_e, dict) else None)
    if _n == "nginx-baseline.json" and isinstance(_e, dict):
        _v = _e.get("sha256")
        if isinstance(_v, str) and re.fullmatch(r"[0-9a-fA-F]{64}", _v):
            _base_sha = _v.lower()
        break
print(f"SNAP_BASE_SHA={_base_sha}")
# mode：未設＝portable（沿用現行 stdin 快照流程）；in-box-only＝映像內建設定，跳過快照還原
mode = s.get("mode")
if mode is None:
    mode = "portable"
if mode not in ("portable", "in-box-only"):
    die(f"snapshot.mode-invalid:{mode}")
print(f"SNAP_MODE={mode}")
# snapshot.directories（Dispatcher e62660）：兩模式皆解析——只准字串陣列且內容恰為
# ["/home/nginxWebUI/log"]（隔離試車 log 邊界）；缺欄、非陣列、缺漏／額外／重複、
# 相對路徑／尾斜線／「.」「..」等非正規絕對路徑一律拒
dirs = s.get("directories")
if dirs is None:
    die("snapshot.directories-missing")
if not isinstance(dirs, list):
    die("snapshot.directories-not-array")
if len(dirs) != 1 or not isinstance(dirs[0], str) or dirs[0] != "/home/nginxWebUI/log":
    die("snapshot.directories-invalid")
if mode == "in-box-only":
    # 映像內建設定：file/sha256/config/prefix/files 允許為 null，不還原、不輸出設定內容。
    # inBoxEvidence＝「批次相對路徑」的證據檔（e62496 schema：如 offline/in-box.json——
    # 在建置端批次目錄，不在映像內）——verify 只驗欄位形狀（相對路徑、無 ..、safe
    # 字元、sha256 hex64）並記 log 供 Test driver 另核；不能進映像核它（映像內沒有
    # 批次路徑，硬核會誤判 missing）
    ib = s.get("inBoxEvidence")
    if not isinstance(ib, dict):
        die("snapshot.inBoxEvidence-missing")
    ib_path = ib.get("path")
    ib_sha = ib.get("sha256")
    if not isinstance(ib_path, str) or not ib_path or ib_path.startswith("/") or ".." in ib_path or not safe.match(ib_path):
        die("snapshot.inBoxEvidence.path-invalid")
    if not isinstance(ib_sha, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", ib_sha):
        die("snapshot.inBoxEvidence.sha256-invalid")
    print(f"SNAP_IB_PATH={ib_path}")
    print(f"SNAP_IB_SHA={ib_sha.lower()}")
    sys.exit(0)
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
# generation.includePaths（欄位存在才比：nginx -T 實際展開 include 的集合必須涵蓋全部條目；無＝沿用現行不擋）
# generation 可在 snapshot 內或 manifest 頂層（BI 欄位群的兩種可能位置都接）
gen = s.get("generation")
if gen is None:
    gen = m.get("generation")
incs = []
if gen is not None:
    if not isinstance(gen, dict):
        die("snapshot.generation-invalid")
    ip = gen.get("includePaths")
    if ip is not None:
        if not isinstance(ip, list):
            die("snapshot.generation.includePaths-invalid")
        seen_inc = set()
        for pth in ip:
            if not isinstance(pth, str) or not pth.startswith("/") or ".." in pth or not safe.match(pth):
                die(f"snapshot.includePaths-invalid:{pth}")
            if pth in seen_inc:
                die(f"snapshot.includePaths-duplicate:{pth}")
            seen_inc.add(pth)
            incs.append(pth)
print(f"SNAP_FILE={file_}")
print(f"SNAP_SHA={sha.lower()}")
print(f"SNAP_CONFIG={cfg}")
print(f"SNAP_PREFIX={pfx}")
for sp in specs:
    print(f"SNAP_SPEC={sp}")
for inc in incs:
    print(f"SNAP_INC={inc}")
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
  SNAP_MODE=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_MODE=//p')
  SNAP_BASE_SHA=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_BASE_SHA=//p')
  if [ "$SNAP_MODE" = "in-box-only" ]; then
    SNAP_IB_PATH=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_IB_PATH=//p')
    SNAP_IB_SHA=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_IB_SHA=//p')
    echo "快照（manifest）：mode=in-box-only（映像內建設定，不還原快照、不重建目錄）——inBoxEvidence ${SNAP_IB_PATH} 為批次相對路徑證據檔（不在映像內），verify 驗欄位形狀並記 log，內容由 Test driver 按批次目錄另核；snapshot.directories 核可＝/home/nginxWebUI/log"
    log_line "step=snapshot-manifest exit=0 mode=in-box-only ib_path=$SNAP_IB_PATH ib_sha256=$SNAP_IB_SHA directories=/home/nginxWebUI/log"
  else
    [ -n "$TRIAL_SNAPSHOT_TAR" ] || { echo "deploy: .env 的 TRIAL_SNAPSHOT_TAR 是空的（portable 快照模式必填；臨時設定只算預檢，不能代替快照驗證）" >&2; exit 2; }
    SNAP_SHA=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_SHA=//p')
    SNAP_CONFIG=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_CONFIG=//p')
    SNAP_PREFIX=$(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_PREFIX=//p')
    SNAP_SPECS=""
    for sp in $(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_SPEC=//p'); do
      SNAP_SPECS="$SNAP_SPECS '$sp'"
    done
    SNAP_N=$(printf '%s\n' "$SNAP_INFO" | grep -c '^SNAP_SPEC=' || true)
    SNAP_INC_ARG=""
    for inc in $(printf '%s\n' "$SNAP_INFO" | sed -n 's/^SNAP_INC=//p'); do
      if [ -n "$SNAP_INC_ARG" ]; then SNAP_INC_ARG="$SNAP_INC_ARG $inc"; else SNAP_INC_ARG=$inc; fi
    done
    echo "快照（manifest）：mode=portable、file=${SNAP_BN}、整包 SHA-256=${SNAP_SHA}、config=${SNAP_CONFIG}、prefix=${SNAP_PREFIX:-（空，不傳 -p）}、核准成員 $SNAP_N 個、generation.includePaths ${SNAP_INC_ARG:-（無，不比）}、snapshot.directories 核可＝/home/nginxWebUI/log"
    log_line "step=snapshot-manifest exit=0 mode=portable sha256=$SNAP_SHA config=$SNAP_CONFIG prefix='${SNAP_PREFIX:-}' members=$SNAP_N includePaths='${SNAP_INC_ARG:-none}' directories=/home/nginxWebUI/log"
  fi

  # ---- 基準檔（K）：v5.10.22 基準隨交付批帶——nginx -V 完整編譯參數、模組逐檔 SHA-256、
  #      -T load_module 順序、mmdb 三件雜湊。控制端從建置機讀（預設＝交付 manifest 同目錄
  #      的 nginx-baseline.json，亦即 nodeFiles 標準件），先以 manifest nodeFiles 內它的
  #      sha256 核完整性，再解析欄位；少一項在下面逐台比對時 FAIL 並列名缺項 ----
  [ -n "$TRIAL_BASELINE" ] || TRIAL_BASELINE="$(dirname "$TRIAL_SNAPSHOT_MANIFEST")/nginx-baseline.json"
  BASE_ERR=0; BASE_MSG=""
  BASE_TMP=$(mktemp /tmp/e1003-baseline.XXXXXX) || { echo "deploy FAILED：控制端建暫存檔失敗" >&2; exit 1; }
  if ! $SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_BASELINE'" > "$BASE_TMP" 2>/dev/null || [ ! -s "$BASE_TMP" ]; then
    BASE_ERR=1; BASE_MSG="建置機 ${TRIAL_SRC_HOST} 上找不到/讀不到基準檔 $TRIAL_BASELINE"
  else
    base_file_sha=$(shasum -a 256 "$BASE_TMP" | awk '{print $1}')
    if [ -n "$SNAP_BASE_SHA" ] && [ "$base_file_sha" != "$SNAP_BASE_SHA" ]; then
      BASE_ERR=1; BASE_MSG="基準檔與 manifest nodeFiles 的 sha256 不符（檔案=${base_file_sha}、manifest=${SNAP_BASE_SHA}）"
    fi
  fi
  # 基準欄位（schema 見 .env.example）：nginxV（-V 完整輸出）／modules（完整檔名→sha256）／
  # loadModule（-T 內 load_module 行序——建議交陣列，由本腳本規範化後比對；hex64 字串＝
  # 建置端預先算好的）／mmdb（檔名→sha256）；realipConf 選填資訊欄（產品啟動保底建立、
  # 之後可能被 Cloudflare 更新覆寫——up 段只驗「啟動後存在」，不比內容）
  BASE_PY=$(cat <<'PYEOF'
import hashlib, json, re, sys
def die(msg):
    print(f"BASE_ERROR={msg}")
    sys.exit(1)
try:
    m = json.load(sys.stdin)
except Exception as e:
    die(f"baseline-not-json:{e}")
if not isinstance(m, dict):
    die("baseline-not-object")
def pick(*keys):
    for k in keys:
        if k in m and m[k] is not None:
            return m[k]
    return None
hexsha = re.compile(r"^[0-9a-fA-F]{64}$")
def sha_text(s):
    return hashlib.sha256(s.replace("\r\n", "\n").replace("\r", "\n").strip().encode()).hexdigest()
v = pick("nginxV", "nginxVLine", "v")
if not isinstance(v, str) or not v.strip():
    die("nginxV-missing")
print(f"BASE_VSHA={sha_text(v)}")
mods = pick("modules", "moduleSha256", "moduleFiles")
if not isinstance(mods, dict) or not mods:
    die("modules-missing")
for k in sorted(mods):
    val = mods[k]
    if not isinstance(k, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*\.so", k):
        die(f"modules.name-invalid:{k}")
    if not isinstance(val, str) or not hexsha.match(val):
        die(f"modules.sha256-invalid:{k}")
    print(f"BASE_MOD={k}={val.lower()}")
print(f"BASE_MODN={len(mods)}")
lm = pick("loadModule", "loadModuleOrder", "loadModuleSha256", "tOrder")
if isinstance(lm, list):
    if not lm or not all(isinstance(x, str) and x.strip() for x in lm):
        die("loadModule-invalid")
    lm_sha = hashlib.sha256("\n".join(x.strip() for x in lm).encode()).hexdigest()
elif isinstance(lm, str) and hexsha.match(lm):
    lm_sha = lm.lower()
else:
    die("loadModule-missing")
print(f"BASE_LM={lm_sha}")
mm = pick("mmdb", "mmdbSha256")
if not isinstance(mm, dict) or not mm:
    die("mmdb-missing")
for k in sorted(mm):
    val = mm[k]
    if not isinstance(k, str) or not k.endswith(".mmdb") or "/" in k or ".." in k:
        die(f"mmdb.name-invalid:{k}")
    if not isinstance(val, str) or not hexsha.match(val):
        die(f"mmdb.sha256-invalid:{k}")
    print(f"BASE_MMDB={k}={val.lower()}")
print(f"BASE_MMDBN={len(mm)}")
rp = pick("realipConf", "realip")
if isinstance(rp, str) and hexsha.match(rp):
    print(f"BASE_REALIP={rp.lower()}")
else:
    print("BASE_REALIP=")
PYEOF
  )
  BASE_OUT=""
  if [ "$BASE_ERR" != 1 ]; then
    BASE_OUT=$(python3 -c "$BASE_PY" < "$BASE_TMP" 2>&1 || true)
    case "$BASE_OUT" in *BASE_ERROR*)
      BASE_ERR=1
      BASE_MSG=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_ERROR=//p')
      ;; esac
  fi
  rm -f "$BASE_TMP"
  BASE_VSHA=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_VSHA=//p')
  BASE_LM=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_LM=//p')
  BASE_MOD_PAIRS=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_MOD=//p' | sort)
  BASE_MMDB_PAIRS=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_MMDB=//p' | sort)
  BASE_REALIP=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_REALIP=//p')
  if [ "$BASE_ERR" != 1 ]; then
    log_line "step=baseline-manifest exit=0 file=$TRIAL_BASELINE sha256=$base_file_sha manifest_sha256=${SNAP_BASE_SHA:-（manifest 未列 sha）} v_sha=$BASE_VSHA lm_sha=$BASE_LM modules=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_MODN=//p') mmdb=$(printf '%s\n' "$BASE_OUT" | sed -n 's/^BASE_MMDBN=//p')"
  else
    log_line "step=baseline-manifest exit=1 msg='$BASE_MSG'"
  fi
  # 多行文字的正規化雜湊（\r 與首尾空白去除後算——與 BASE_PY 同規則）
  sha_text() { python3 -c 'import hashlib,sys;print(hashlib.sha256(sys.stdin.read().replace("\r\n","\n").replace("\r","\n").strip().encode()).hexdigest())'; }

  # ---- 快照驗證容器腳本（stdin 只留給 tar；腳本與參數走 -c／argv；值都過白名單）----
  # 第 4 參數＝generation.includePaths（空格分隔的容器絕對路徑；空＝manifest 沒這欄、不比）：
  # nginx -T 展開後必須每一條都在「# configuration file <path>:」集合內（子集或相等），miss 即失敗
  SNAP_RUNNER=$(cat <<'SNAPEOF'
set -e
EXPECT_SHA=$1; CFG=$2; PFX=$3; INCARG=$4; shift 4
PARG=""
[ -n "$PFX" ] && PARG="-p $PFX"
cat > /tmp/snap.tar
got=$(sha256sum /tmp/snap.tar | awk '{print $1}')
[ "$got" = "$EXPECT_SHA" ] || { echo SNAP_RESULT=sha-mismatch; exit 1; }
echo SNAP_SHA=OK
# snapshot.directories（Dispatcher e62660；控制端 SNAP_PY 已驗恰為此值）：隔離試車 log
# 邊界——不存在則逐層建；已存在且空＝過；已存在且有檔＝fail（不刪、不動既有內容）；
# 從根到該目錄的每一層都不可是 symlink（逐層驗）。這關在成員審查、還原與 -t/-T 之前。
DIRS=/home/nginxWebUI/log
p=/
for part in $(printf '%s' "$DIRS" | sed 's|/| |g'); do
  p="$p$part"
  if [ -L "$p" ]; then echo DIR_RESULT=symlink:$p; exit 1; fi
  if [ -e "$p" ]; then
    [ -d "$p" ] || { echo DIR_RESULT=not-dir:$p; exit 1; }
  else
    mkdir "$p" || { echo DIR_RESULT=mkdir-fail:$p; exit 1; }
  fi
  p="$p/"
done
if [ -n "$(ls -A "$DIRS" 2>/dev/null)" ]; then echo DIR_RESULT=non-empty; exit 1; fi
echo DIR_OK=1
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
nginx -t -c "$CFG" $PARG > /tmp/tcheck.out 2>&1
trc2=$?
inc_miss=""
if [ -n "$INCARG" ]; then
  for inc in $INCARG; do
    grep -qF "# configuration file $inc:" /tmp/T.out || inc_miss="${inc_miss} ${inc}"
  done
fi
rm -rf /tmp/snap.tar /tmp/members.txt /tmp/approved.txt /tmp/m.sorted /tmp/snapx /tmp/T.out /tmp/tcheck.out
echo T_EXIT=$trc
echo T_SHA=$TSHA
echo t_EXIT=$trc2
if [ -n "$inc_miss" ]; then
  echo INC_MISS=${inc_miss# }
  exit 1
fi
echo INC_OK=1
[ "$trc" = 0 ] && [ "$trc2" = 0 ] || exit 1
SNAPEOF
)

  # runner 要嵌進遠端指令的單引號裡：runner 內含單引號（awk '{...}'）時，先轉義成 '\''
  # （收合→跳脫單引號→再開），否則遠端 shell 會在 runner 中途收合引號、打斷整段腳本
  # （in-box-only 不再進映像核證據檔——inBoxEvidence 是批次相對路徑，映像內沒有，硬核會
  #  誤判 missing；欄位形狀已在控制端 SNAP_PY 驗過，內容由 Test driver 另核）
  sq_esc() { printf '%s' "$1" | sed "s/'/'\\\\''/g"; }
  SNAP_RUNNER_ESC=$(sq_esc "$SNAP_RUNNER")

  # ---- 預檢腳本（臨時湊的最小設定；只算預檢，不能代替快照驗證）----
  VSCRIPT='cat > /tmp/e1003-verify.conf
nginx -V 2>&1
echo ===MODULES===
ls -1 /usr/lib/nginx/modules/*.so 2>/dev/null
ls -1 /etc/nginx/modules/*.so 2>/dev/null
echo ===MODSHA===
sha256sum /usr/lib/nginx/modules/*.so /etc/nginx/modules/*.so 2>/dev/null
echo ===LOADMOD===
nginx -T -c /tmp/e1003-verify.conf -p /tmp/ 2>/dev/null | grep load_module
echo ===MMDB===
sha256sum /etc/nginx/geoip/*.mmdb 2>/dev/null
echo ===T===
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
    echo "[$entry] a) 預檢容器（--network none、無掛載、--rm）：nginx -V、模組清單與逐檔 SHA、-T load_module 順序、mmdb 雜湊、臨時設定 -t"
    out=$($SSH "$entry" "docker run --rm --pull=never -i --network none --entrypoint sh '$APP_REF' -c '$VSCRIPT'" <<EOF 2>&1 || true
$CONF_TEXT
EOF
)
    eval "V_OUT_${v_index}=\$out"
    v_line=$(printf '%s\n' "$out" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    t_exit=$(printf '%s\n' "$out" | sed -n 's/^T_EXIT=//p' | tail -1)
    mods=$(printf '%s\n' "$out" | sed -n '/===MODULES===/,/===MODSHA===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u)
    mod_count=$(printf '%s\n' "$mods" | awk 'NF' | wc -l | tr -d ' ')
    mod_sha=$(printf '%s\n' "$mods" | shasum -a 256 | awk '{print $1}')
    # 基準逐項比對的取證（K）：-V 全文／模組逐檔 SHA／-T load_module 順序／mmdb 雜湊
    v_full_sha=$(printf '%s\n' "$out" | sed -n '1,/===MODULES===/p' | sed '$d' | sha_text)
    v_conf_raw=$(printf '%s\n' "$out" | sed -n 's/^configure arguments: //p' | head -1)
    v_conf_sha=$(printf 'configure arguments: %s\n' "$v_conf_raw" | sha_text)
    v_args_sha=$(printf '%s' "$v_conf_raw" | sha_text)
    lm_actual_sha=$(printf '%s\n' "$out" | sed -n '/===LOADMOD===/,/===MMDB===/p' | sed '1d;$d' | sha_text)
    amod_pairs=$(printf '%s\n' "$out" | sed -n '/===MODSHA===/,/===LOADMOD===/p' | sed '1d;$d' | awk 'NF>=2 {n=$NF; sub(/.*\//,"",n); print n "=" $1}' | sort)
    ammdb_pairs=$(printf '%s\n' "$out" | sed -n '/===MMDB===/,/===T===/p' | sed '1d;$d' | awk 'NF>=2 {n=$NF; sub(/.*\//,"",n); print n "=" $1}' | sort)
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
      # K：對照 v5.10.22 基準逐項比對——nginx -V 完整編譯參數、模組逐檔 SHA-256（完整
      # 檔名，無缺無額外；B：短 token「vts」對不上 ngx_http_vhost_traffic_status_module.so
      # 這類縮寫會誤判）、-T load_module 順序（檔案在但沒載入不得判過）、mmdb 三件雜湊；
      # 少一項 FAIL 並列名缺項
      if [ "$BASE_ERR" = 1 ]; then
        echo "[$entry] FAILED：基準檔不可用（${BASE_MSG}）——交付批需附 nginx-baseline.json（欄位見 .env.example）" >&2
        log_line "host=${entry} step=verify-baseline exit=1 result=baseline-unusable msg='${BASE_MSG}'"
        verify_rc_total=1
      else
        bmiss=""
        if [ "$BASE_VSHA" != "$v_full_sha" ] && [ "$BASE_VSHA" != "$v_conf_sha" ] && [ "$BASE_VSHA" != "$v_args_sha" ]; then
          bmiss="$bmiss nginx-V(編譯參數)"
        fi
        if [ "$lm_actual_sha" != "$BASE_LM" ]; then
          bmiss="$bmiss load_module順序(檔案在但沒載入也算)"
        fi
        if [ "$amod_pairs" != "$BASE_MOD_PAIRS" ]; then
          mod_names=$(printf '%s\nBASELINE\n%s\n' "$amod_pairs" "$BASE_MOD_PAIRS" | awk -F= '
            BEGIN{side=0}
            $0=="BASELINE"{side=1;next}
            NF<2{next}
            {cnt[$1,side]=$2; seen[$1]=1}
            END{for(k in seen){
              a=cnt[k,0]; b=cnt[k,1]
              if(a=="") print k"(基準有,容器缺)"
              else if(b=="") print k"(容器有,基準沒有)"
              else if(a!=b) print k"(sha不符)"
            }}' | sort | tr '\n' ' ')
          bmiss="$bmiss 模組(${mod_names})"
        fi
        if [ "$ammdb_pairs" != "$BASE_MMDB_PAIRS" ]; then
          mmdb_names=$(printf '%s\nBASELINE\n%s\n' "$ammdb_pairs" "$BASE_MMDB_PAIRS" | awk -F= '
            BEGIN{side=0}
            $0=="BASELINE"{side=1;next}
            NF<2{next}
            {cnt[$1,side]=$2; seen[$1]=1}
            END{for(k in seen){
              a=cnt[k,0]; b=cnt[k,1]
              if(a=="") print k"(基準有,容器缺)"
              else if(b=="") print k"(容器有,基準沒有)"
              else if(a!=b) print k"(sha不符)"
            }}' | sort | tr '\n' ' ')
          bmiss="$bmiss mmdb(${mmdb_names})"
        fi
        if [ -n "$bmiss" ]; then
          echo "[$entry] FAILED：與 v5.10.22 基準不符，缺項：$bmiss" >&2
          log_line "host=${entry} step=verify-baseline exit=1 missing='$bmiss' v_sha=$v_full_sha lm_sha=$lm_actual_sha"
          verify_rc_total=1
        else
          echo "[$entry]   預檢＋基準逐項比對通過（nginx -V、模組 ${mod_count} 個逐檔 SHA、-T load_module 順序、mmdb 三件；臨時設定 -t 只算預檢；正式設定由 b) 快照驗證）"
          log_line "host=${entry} step=verify-pre exit=0 nginx='$v_line' modules=$mod_count modules_sha256=$mod_sha t_exit=0"
          log_line "host=${entry} step=verify-baseline exit=0 v_sha=$v_full_sha lm_sha=$lm_actual_sha mmdb_pairs=$(printf '%s' "$ammdb_pairs" | tr '\n' ',')"
        fi
      fi
    fi

    if [ "$SNAP_MODE" = "in-box-only" ]; then
      # in-box-only：映像內建設定不還原；inBoxEvidence 是批次相對路徑的證據檔（不在映像內），
      # 欄位形狀已於控制端 SNAP_PY 驗可（相對路徑、無 ..、sha256 hex64），內容由 Test driver
      # 按建置端批次目錄另核——這裡只記 log 留證，不進映像核（映像內沒有批次路徑）
      echo "[$entry] b) in-box-only：不還原快照、不重建目錄；inBoxEvidence=${SNAP_IB_PATH}（批次相對路徑）欄位形狀核可、SHA-256=${SNAP_IB_SHA} 記入 log，內容由 Test driver 另核"
      log_line "host=${entry} step=verify-inbox exit=0 result=field-shape-ok ib_path=$SNAP_IB_PATH ib_sha256=$SNAP_IB_SHA"
    else
    echo "[$entry] b) 快照驗證容器（stdin 串流 $TRIAL_SRC_HOST:${TRIAL_SNAPSHOT_TAR}，不落地）"
    s_out=$($SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SNAPSHOT_TAR'" | $SSH "$entry" "docker run --rm --pull=never -i --network none --entrypoint sh --tmpfs /home/nginxWebUI '$APP_REF' -c '$SNAP_RUNNER_ESC' snaprun '$SNAP_SHA' '$SNAP_CONFIG' '$SNAP_PREFIX' '$SNAP_INC_ARG'$SNAP_SPECS" 2>&1 || true)
    eval "S_OUT_${v_index}=\$s_out"
    snap_ok=$(printf '%s\n' "$s_out" | sed -n 's/^SNAP_SHA=OK$/OK/p')
    snap_result=$(printf '%s\n' "$s_out" | sed -n 's/^SNAP_RESULT=//p' | head -1)
    inc_miss=$(printf '%s\n' "$s_out" | sed -n 's/^INC_MISS=//p' | head -1)
    inc_ok=$(printf '%s\n' "$s_out" | sed -n 's/^INC_OK=//p' | head -1)
    T_exit=$(printf '%s\n' "$s_out" | sed -n 's/^T_EXIT=//p' | tail -1)
    T_sha=$(printf '%s\n' "$s_out" | sed -n 's/^T_SHA=//p' | tail -1)
    t2_exit=$(printf '%s\n' "$s_out" | sed -n 's/^t_EXIT=//p' | tail -1)
    restored=$(printf '%s\n' "$s_out" | sed -n 's/^SNAP_RESTORED=//p' | tail -1)
    if [ "$snap_ok" != OK ] || [ -n "$snap_result" ]; then
      echo "[$entry] FAILED：快照驗證沒過：${snap_result:-（無輸出，容器沒起來？）}" >&2
      printf '%s\n' "$s_out" | sed "s/^/[$entry]   /" >&2
      log_line "host=${entry} step=verify-snapshot exit=1 result=${snap_result:-no-output}"
      verify_rc_total=1
    elif [ -n "$inc_miss" ]; then
      echo "[$entry] FAILED：generation.includePaths 不是 -T 展開集合的子集（miss：${inc_miss}）" >&2
      log_line "host=${entry} step=verify-snapshot exit=1 item=includePaths miss='$inc_miss'"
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
      echo "[$entry]   快照驗證通過：整包 SHA 一致、還原 ${restored:-?} 個核准成員、nginx -T/-t exit 0、includePaths 全在 -T 展開集合內、-T 輸出 SHA-256=${T_sha}（原文不外傳）"
      log_line "host=${entry} step=verify-snapshot exit=0 snapshot_sha256=$SNAP_SHA restored=${restored:-?} T_exit=0 t_exit=0 T_sha256=$T_sha includePaths=ok"
    fi
    fi
  done

  # 兩台比對（預檢版本行＋模組清單＋快照證據：portable 比 -T 輸出 SHA；in-box-only 比 inBox 證據）
  if [ -n "$N2" ]; then
    v1_line=$(printf '%s\n' "$V_OUT_1" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    v2_line=$(printf '%s\n' "$V_OUT_2" | sed -n 's/^nginx version: .*$/&/p' | head -1)
    m1=$(printf '%s\n' "$V_OUT_1" | sed -n '/===MODULES===/,/===MODSHA===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u | shasum -a 256 | awk '{print $1}')
    m2=$(printf '%s\n' "$V_OUT_2" | sed -n '/===MODULES===/,/===MODSHA===/p' | sed '1d;$d' | sed 's|.*/||' | awk 'NF' | sort -u | shasum -a 256 | awk '{print $1}')
    if [ "$SNAP_MODE" = "in-box-only" ]; then
      # in-box 沒有 per-node 快照輸出可比（映像內建設定不還原）：兩台一致性證據＝
      # 預檢的 -t exit（兩台映像內 nginx 語法檢查結果）＋版本行＋模組清單；
      # 兩台映像 ID 本身已在 load 段 7/7 逐角色比對過
      T1=$(printf '%s\n' "$V_OUT_1" | sed -n 's/^T_EXIT=//p' | tail -1)
      T2=$(printf '%s\n' "$V_OUT_2" | sed -n 's/^T_EXIT=//p' | tail -1)
      cmp_desc="in-box 預檢 -t exit（映像 ID 兩台一致已於 load 7/7 核）"
    else
      T1=$(printf '%s\n' "$S_OUT_1" | sed -n 's/^T_SHA=//p' | tail -1)
      T2=$(printf '%s\n' "$S_OUT_2" | sed -n 's/^T_SHA=//p' | tail -1)
      cmp_desc="快照 -T 輸出（T_sha256=${T1}）"
    fi
    echo
    if [ "$v1_line" = "$v2_line" ] && [ "$m1" = "$m2" ] && [ "$T1" = "$T2" ] && [ -n "$T1" ]; then
      echo "兩台比對：nginx 版本、模組清單（modules_sha256=${m1}）與${cmp_desc}完全相同"
      log_line "step=compare exit=0 result=兩台相同 mode=$SNAP_MODE modules_sha256=$m1 snapshot_ev='$T1'"
    else
      echo "兩台比對 FAILED：版本「${v1_line}」vs「${v2_line}」；模組 SHA「${m1}」vs「${m2}」；快照證據「${T1}」vs「${T2}」" >&2
      log_line "step=compare exit=1 result=兩台不同 mode=$SNAP_MODE nginx1='$v1_line' nginx2='$v2_line' modules_sha256_1=$m1 modules_sha256_2=$m2 snapshot_ev_1='$T1' snapshot_ev_2='$T2' diff=不符"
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

  # 0. up 前先驗來源限制參數（H 隨 I 點定案調整：在發任何 ssh 之前——
  #    TRIAL_ALLOW_NETS／TRIAL_MGMT_IPS 全部要是 IPv4／CIDR，拒 ::、0.0.0.0、0.0.0.0/0；
  #    各台的管理 IP 必須在允許集合內（up 後的自驗以外部管理機為來源，節點自己也屬管理機）
  [ -n "$TRIAL_ALLOW_NETS$TRIAL_MGMT_IPS" ] || { echo "deploy: .env 的 TRIAL_ALLOW_NETS／TRIAL_MGMT_IPS 至少一個要填（I 點：來源限制鏈只放行這些來源）" >&2; exit 2; }
  for x in $(printf '%s' "$TRIAL_MGMT_IPS" | tr ',' ' '); do
    is_ipv4 "$x" && [ "$x" != "0.0.0.0" ] || { echo "deploy: TRIAL_MGMT_IPS 的 ${x} 不可用（要是純 IPv4 位址，不可用 CIDR；::／0.0.0.0 一律不允許）" >&2; exit 2; }
  done
  for x in $(printf '%s' "$TRIAL_ALLOW_NETS" | tr ',' ' '); do
    is_ip_or_cidr "$x" || { echo "deploy: TRIAL_ALLOW_NETS 的 ${x} 不可用（要是 IPv4 網段 CIDR；::／0.0.0.0／任何 /0 前綴一律不允許——全介面來源等於沒有限制）" >&2; exit 2; }
  done
  for entry in $TRIAL_NODES; do
    nip=$(host_of "$entry")
    if [ "$(src_allowed "$nip")" != yes ]; then
      echo "deploy: ${entry} 的管理 IP ${nip} 不在 TRIAL_ALLOW_NETS／TRIAL_MGMT_IPS 內（up 後自驗以允許來源連 12300；請把它加進 .env 的管理機清單）" >&2
      log_line "host=${entry} step=src-restrict-validate exit=1 self_ip='$nip'"
      exit 2
    fi
  done
  log_line "step=src-restrict-validate exit=0 allow_nets='$TRIAL_ALLOW_NETS' mgmt_ips='$TRIAL_MGMT_IPS' chain=$SRC_CHAIN"
  # 來源限制鏈就位需要工具映像（iptables；主映像 alpine 基底沒有）
  [ -n "$TRIAL_TOOL_REF" ] || { echo "deploy: .env 的 TRIAL_TOOL_REF 是空的（I 點：up 前掛來源限制鏈需要工具映像；照交付 manifest 的 tool 角色填）" >&2; exit 2; }

  # up 任一步失敗：先把「這輪已起來的堆疊」停掉再退出（H；compose down 不動資料卷，
  # 保卷換映像／重跑不受影響）。UP_HOSTS＝這輪 compose up 已成功的台；
  # SRC_HOSTS＝這輪「碰過來源限制鏈」的台（掛上前就記名——裝到一半的半套也算碰過，
  # 失敗收尾一律連半套一起拔，不留殘留）
  UP_HOSTS=""
  SRC_HOSTS=""
  # 拔鏈遠端指令：迴圈拔光 DOCKER-USER 的 jump，再清空並刪除鏈本體；收尾驗證
  # （fail-closed）——`iptables -S` 還查得到鏈＝沒拔乾淨，exit 12
  SRC_TEARDOWN="i=0; while iptables -D DOCKER-USER -j ${SRC_CHAIN} 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done; iptables -F ${SRC_CHAIN} 2>/dev/null; iptables -X ${SRC_CHAIN} 2>/dev/null; iptables -S ${SRC_CHAIN} >/dev/null 2>&1 && exit 12 || true"
  # 對 SRC_HOSTS 每台拔來源限制鏈（jump＋鏈本體＋驗證消失）並逐台回報結果
  src_chain_teardown() {
    for h in $SRC_HOSTS; do
      if $SSH "$h" "docker run --rm --pull=never --network host --cap-add NET_ADMIN '$TRIAL_TOOL_REF' sh -c '$SRC_TEARDOWN'" >/dev/null 2>&1; then
        echo "[$h] up 失敗收尾：來源限制鏈 ${SRC_CHAIN} 已移除（jump 與鏈本體，並驗證已消失）" >&2
        log_line "host=$h step=up-rollback item=src-chain exit=0 chain=$SRC_CHAIN"
      else
        echo "[$h] up 失敗收尾：來源限制鏈 ${SRC_CHAIN} 移除失敗或未能驗證消失——請用 cleanup --apply 收（零殘留核對會擋下）" >&2
        log_line "host=$h step=up-rollback item=src-chain exit=1 chain=$SRC_CHAIN"
      fi
    done
  }
  stop_started_stacks() {
    for h in $UP_HOSTS; do
      echo "[$h] up 失敗收尾：停掉這輪已起的堆疊（compose down；資料卷保留）" >&2
      if $SSH "$h" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files_tolerant) down" >/dev/null 2>&1; then
        log_line "host=$h step=up-rollback item=compose-down exit=0"
      else
        log_line "host=$h step=up-rollback item=compose-down exit=1"
      fi
    done
    src_chain_teardown
  }
  # 失敗容器日誌的去敏（一併修：密碼／金鑰類鍵值只留鍵名，值遮成 ***；BSD/GNU sed 的 -E 同通）
  sanitize_logs() {
    sed -E "s/(PASSWORD|PASSWD|password|passwd|SECRET|secret|TOKEN|token|APIKEY|apiKey)[=:][^[:space:]\"']*/\1=***/g"
  }
  # config 核對的 python 碼（-c 帶入，stdin 留給 config JSON）——I 點定案：
  # 三埠照正式同構發佈（不帶 host_ip＝全介面），任何帶位址的條目都算偏離
  CFG_PY=$(cat <<'PYEOF'
import json, sys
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
    if hip != "":
        bad.append(f"{tgt}->{pub}@{hip}")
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
  # 各服務 entrypoint/command 的預期值（從同一份 config JSON 取；config 字串形式照 shlex 切成陣列，
  # 與 docker inspect 的 JSON 同型才能比對；config 沒覆寫＝null＝映像預設，身分由 image ID 保證，不比對）
  EXPECT_PY=$(cat <<'PYEOF'
import json, shlex, sys
c = json.load(sys.stdin)
for name in ("nginxwebui", "keepalived", "postgres"):
    svc = c.get("services", {}).get(name, {})
    ep = svc.get("entrypoint")
    cmd = svc.get("command")
    if isinstance(ep, str):
        ep = shlex.split(ep)
    if isinstance(cmd, str):
        cmd = shlex.split(cmd)
    # json.dumps 用緊湊分隔符（與 docker inspect 的 {{json}} 同格式，字串可直接相等比對）
    print(f"EXPECT_ep_{name}={json.dumps(ep, separators=(',', ':'))}")
    print(f"EXPECT_cmd_{name}={json.dumps(cmd, separators=(',', ':'))}")
    # 掛載預期：config 內該服務 volumes 的目的地（target）集合——實際 Mounts 的
    # Destination 集合必須「預期全在且無額外」（漏資料卷容器仍 healthy 也抓得到）
    vols = svc.get("volumes") or []
    dests = sorted(v.get("target") for v in vols if isinstance(v, dict) and v.get("target"))
    print(f"EXPECT_vols_{name}={json.dumps(dests, separators=(',', ':'))}")
PYEOF
)
  for entry in $TRIAL_NODES; do
    echo
    echo "[$entry] 來源限制：鏈 ${SRC_CHAIN}（先就位再 up；只放行 ${TRIAL_ALLOW_NETS:-} ${TRIAL_MGMT_IPS:-}）"

    # 0/4 來源限制鏈先就位（I 點：up 之前掛好規則並記 log）。以工具映像跑（主映像
    # 沒有 iptables）；冪等——先拔既有 jump／清空鏈再重建。DOCKER-USER 只插自己的
    # jump（-I 第 1），不動其他規則；22 不在 ctorigdstport 清單內＝不碰管理連線。
    # 鏈規則：鏈首先放行既有連線（ESTABLISHED,RELATED RETURN）——回程封包的來源是
    # 容器／NAT 側，不在 -s 允許清單內，沒有這條會命中每埠 DROP 收尾而全斷；
    # 其後每個發佈埠（80/443/12300）放行（RETURN）允許來源、其餘 DROP——比對用
    # conntrack 原始目的埠（DOCKER-USER 在 DNAT 之後，--dport 對不上，同 E 點）
    src_all=$(printf '%s %s' "$TRIAL_MGMT_IPS" "$TRIAL_ALLOW_NETS" | tr ',' ' ')
    # 記名在先：這台從嘗試掛鏈起就算「碰過」——裝到一半失敗的半套也要收尾拔除
    SRC_HOSTS="$SRC_HOSTS $entry"
    # 冪等清理段（|| true 容忍「本來就不在」）；從 -N 起的規則段用 && 全連——
    # 任一規則裝失敗整體就失敗；失敗分支走 stop_started_stacks 把半套與前台一起收
    SRC_INSTALL="iptables -D DOCKER-USER -j ${SRC_CHAIN} 2>/dev/null || true; iptables -F ${SRC_CHAIN} 2>/dev/null || true; iptables -X ${SRC_CHAIN} 2>/dev/null || true; iptables -L DOCKER-USER -n >/dev/null || exit 10; iptables -N ${SRC_CHAIN} && iptables -A ${SRC_CHAIN} -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN"
    for rp in 80 443 12300; do
      for rs in $src_all; do
        SRC_INSTALL="$SRC_INSTALL && iptables -A ${SRC_CHAIN} -p tcp -m conntrack --ctorigdstport $rp -s $rs -j RETURN"
      done
      SRC_INSTALL="$SRC_INSTALL && iptables -A ${SRC_CHAIN} -p tcp -m conntrack --ctorigdstport $rp -j DROP"
    done
    SRC_INSTALL="$SRC_INSTALL && iptables -I DOCKER-USER 1 -j ${SRC_CHAIN} && { iptables -C DOCKER-USER -j ${SRC_CHAIN} || exit 11; }"
    if ! $SSH "$entry" "docker run --rm --pull=never --network host --cap-add NET_ADMIN '$TRIAL_TOOL_REF' sh -c '$SRC_INSTALL'"; then
      echo "[$entry] FAILED：來源限制鏈就位失敗（工具容器跑不動或 DOCKER-USER 不在——docker daemon 沒起／iptables 被停用？）——收尾（拔本台半套鏈與已起堆疊）後退出" >&2
      log_line "host=${entry} step=src-restrict exit=1 chain=$SRC_CHAIN"
      stop_started_stacks
      exit 1
    fi
    echo "[$entry] 0/4 來源限制鏈已就位：${SRC_CHAIN}（DOCKER-USER；80/443/12300 只放行允許來源）"
    log_line "host=${entry} step=src-restrict exit=0 chain=$SRC_CHAIN allow='$src_all' ports='80 443 12300'"

    # 0. 設了測試覆寫檔時，核對它確實在這台的部署目錄上（Test driver 的 deploy.mjs
    #    負責寫入；不在就停，不能悄悄少疊一層讓固定碼沒生效）
    if [ -n "$TRIAL_EXTRA_COMPOSE" ]; then
      obn=$(basename "$TRIAL_EXTRA_COMPOSE")
      ohas=$($SSH "$entry" "[ -f '$TRIAL_DIR/$obn' ] && echo yes || echo no" 2>/dev/null || true)
      if [ "$ohas" != yes ]; then
        echo "[$entry] FAILED：設了 TRIAL_EXTRA_COMPOSE 但 \$HOME/$TRIAL_DIR/$obn 不在這台上（Test driver 要先把測試覆寫檔寫進來，或把本地檔放好由 load 段送）" >&2
        log_line "host=${entry} step=extra-compose-check exit=1 file=$obn"
        stop_started_stacks
        exit 1
      fi
      echo "[$entry] 0/4 測試覆寫檔在台上：$obn"
      log_line "host=${entry} step=extra-compose-check exit=0 file=$obn"
    fi

    # 1. compose config 核對（順帶驗證該台 compose 支援 !override；≥v2.24）——
    #    I 點：三埠照正式同構發佈（全介面），限制在 DOCKER-USER 鏈不在 ports
    cfg_json=$($SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) config --format json" 2>/dev/null || true)
    cfg_rc=$(printf '%s' "$cfg_json" | python3 -c "$CFG_PY" 2>/dev/null || true)
    if [ "$cfg_rc" != "CFG_OK" ]; then
      echo "[$entry] FAILED：compose config 核對沒過：${cfg_rc:-（config 跑不動：compose 太舊不支援 !override？或 .env 值缺）}" >&2
      log_line "host=${entry} step=config-bind exit=1 result='${cfg_rc:-no-config}'"
      stop_started_stacks
      exit 1
    fi
    echo "[$entry] 1/4 compose config 核對 OK（三埠照正式同構發佈：8080→12300、80、443；不帶 host_ip）"
    log_line "host=${entry} step=config-bind exit=0 ports=prod-identical"
    # 各服務 entrypoint/command／掛載預期（同一份 config JSON；空＝映像預設不比對）
    expect_out=$(printf '%s' "$cfg_json" | python3 -c "$EXPECT_PY" 2>/dev/null || true)
    # 預期行必須齊全（三服務 × ep/cmd/vols＝9 行）：取不到或行數不符＝比對沒有依據，
    # 不能讓後面的逐項比對「靜默跳過仍 PASS」——直接停在 up 之前
    expect_n=$(printf '%s\n' "$expect_out" | grep -c '^EXPECT_' || true)
    if [ "$expect_n" != 9 ]; then
      echo "[$entry] FAILED：compose config 的 entrypoint/command／掛載預期取不到或不齊全（EXPECT 行 ${expect_n:-0}/9），無依據的比對不可靜默跳過" >&2
      log_line "host=${entry} step=config-bind exit=1 item=expect-lines expect_lines=${expect_n:-0}"
      stop_started_stacks
      exit 1
    fi

    # 2. compose up -d（pull_policy never；映像不存在會直接報錯，不連 registry）
    echo "[$entry] 2/4 compose up -d"
    if ! $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) up -d"; then
      echo "[$entry] FAILED：compose up 失敗（收尾：停掉這輪已起的堆疊）" >&2
      $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) logs --tail 30" 2>&1 | sanitize_logs || true
      log_line "host=${entry} step=up exit=1"
      UP_HOSTS="$UP_HOSTS $entry"
      stop_started_stacks
      exit 1
    fi
    UP_HOSTS="$UP_HOSTS $entry"
    log_line "host=${entry} step=up exit=0"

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
          stop_started_stacks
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
      $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) logs --tail 30" 2>&1 | sanitize_logs || true
      log_line "host=${entry} step=wait-healthy exit=1 result=timeout"
      stop_started_stacks
      exit 1
    fi
    printf '%s\n' "$ps_out" | sed "s/^/[$entry]   /"
    echo "[$entry] 3/4 容器全部健康"
    log_line "host=${entry} step=wait-healthy exit=0"

    # 4. 啟動後核對（docker inspect／docker port／主機監聽；三埠必須全介面發佈，
    #    出現特定位址綁定、少一條、多一條額外 target 都算 FAIL）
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
      ep_out=$($SSH "$entry" "docker inspect --format '{{json .Config.Entrypoint}}' '$cid'" 2>/dev/null | tr -d '\r\n' || true)
      cmd_out=$($SSH "$entry" "docker inspect --format '{{json .Config.Cmd}}' '$cid'" 2>/dev/null | tr -d '\r\n' || true)
      envkeys=$($SSH "$entry" "docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' '$cid'" 2>/dev/null | cut -d= -f1 | tr '\n' ',' | sed 's/,$//' || true)
      mounts=$($SSH "$entry" "docker inspect --format '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}} {{end}}' '$cid'" 2>/dev/null || true)
      meta="ep=${ep_out:-?} cmd=${cmd_out:-?}"
      case "$svc" in
        nginxwebui|keepalived)
          # 期望值＝該台 $APP_REF 的 .Id（load 段已按 manifest 分層核對過的身分）；.env 有填 TRIAL_IMAGE_ID 時一併對
          app_expect=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$APP_REF'" 2>/dev/null | tr -d '\r\n' || true)
          if [ -z "$app_expect" ]; then
            echo "[$entry] FAILED：$svc 期望身分取不到（台上沒有 ${APP_REF} 的映像；先跑 load 段）" >&2
            log_line "host=${entry} step=inspect exit=1 item=$svc result=no-app-ref-image"
            inspect_fail=1
          elif [ "$img_id" != "$app_expect" ]; then
            echo "[$entry] FAILED：$svc 實際映像身分不符：期望（${APP_REF} 的 .Id）${app_expect}，實際 ${img_id:-?}" >&2
            log_line "host=${entry} step=inspect exit=1 item=$svc image_expect=$app_expect image_actual='${img_id:-?}' diff=不符"
            inspect_fail=1
          elif [ -n "$TRIAL_IMAGE_ID" ] && [ "${TRIAL_IMAGE_ID#sha256:}" != "${app_expect#sha256:}" ]; then
            echo "[$entry] FAILED：$svc 台上 ${APP_REF} 的 .Id（${app_expect}）與 .env 的 TRIAL_IMAGE_ID（${TRIAL_IMAGE_ID}）不一致" >&2
            log_line "host=${entry} step=inspect exit=1 item=$svc env_image_id=$TRIAL_IMAGE_ID ref_id=$app_expect diff=不符"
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
      # realip.conf（K/L：產品啟動時 InitConfig.ensureRealipPlaceholder 保底建立——
      # 「啟動後應存在」，離線也會有；nginxwebui 跑起來卻沒有它＝啟動流程沒走完）
      if [ "$svc" = nginxwebui ]; then
        if $SSH "$entry" "docker exec '$cid' sh -c 'test -f /etc/nginx/geoip/realip.conf'" 2>/dev/null; then
          echo "[$entry]   nginxwebui：realip.conf 在（啟動保底已建立，離線也有）"
          log_line "host=${entry} step=inspect item=$svc realip=exists"
        else
          echo "[$entry] FAILED：nginxwebui 的 /etc/nginx/geoip/realip.conf 不存在（產品啟動保底應建立它——應用啟動流程沒跑完？）" >&2
          log_line "host=${entry} step=inspect exit=1 item=$svc result=realip-missing"
          inspect_fail=1
        fi
      fi
      # entrypoint/command 與 compose 預期一致（config 有覆寫才比對；null＝映像預設）
      exp_ep=$(printf '%s\n' "$expect_out" | sed -n "s/^EXPECT_ep_${svc}=//p")
      exp_cmd=$(printf '%s\n' "$expect_out" | sed -n "s/^EXPECT_cmd_${svc}=//p")
      if [ -n "$exp_ep" ] && [ "$exp_ep" != null ] && [ "$exp_ep" != "$ep_out" ]; then
        echo "[$entry] FAILED：$svc 的 Entrypoint 與 compose 預期不符：期望 ${exp_ep}，實際 ${ep_out:-?}" >&2
        log_line "host=${entry} step=inspect exit=1 item=$svc entrypoint_expect='$exp_ep' entrypoint_actual='${ep_out:-?}' diff=不符"
        inspect_fail=1
      fi
      if [ -n "$exp_cmd" ] && [ "$exp_cmd" != null ] && [ "$exp_cmd" != "$cmd_out" ]; then
        echo "[$entry] FAILED：$svc 的 Cmd 與 compose 預期不符：期望 ${exp_cmd}，實際 ${cmd_out:-?}" >&2
        log_line "host=${entry} step=inspect exit=1 item=$svc cmd_expect='$exp_cmd' cmd_actual='${cmd_out:-?}' diff=不符"
        inspect_fail=1
      fi
      # mounts：實際掛載目的地集合必須與 config 預期「相等」（預期全在且無額外——漏資料卷
      # 容器仍 healthy 也抓得到），且每一條都必須是本批 named volume（Type=volume、名稱帶
      # _${TRIAL_BATCH} 後綴）——host bind mount、匿名卷、非本批卷都算 FAIL
      exp_vols=$(printf '%s\n' "$expect_out" | sed -n "s/^EXPECT_vols_${svc}=//p")
      exp_set=$(printf '%s' "$exp_vols" | tr -d '[]"' | tr ',' ' ' | tr ' ' '\n' | grep . | sort | tr '\n' ' ')
      act_set=$(printf '%s' "$mounts" | tr ' ' '\n' | grep . | awk -F: '{print $3}' | sort | tr '\n' ' ')
      m_bad=""
      for m in $mounts; do
        mtype=${m%%:*}
        mrest=${m#*:}
        mname=${mrest%%:*}
        if [ "$mtype" != volume ] || ! printf '%s' "$mname" | grep -qE "_${TRIAL_BATCH}\$"; then
          m_bad="${m_bad}${m} "
        fi
      done
      if [ -n "$m_bad" ]; then
        echo "[$entry] FAILED：$svc 有非本批的掛載（應全是 nginxwebui_*_${TRIAL_BATCH} named volume，不得有 host bind 或其他卷）：${m_bad}" >&2
        log_line "host=${entry} step=inspect exit=1 item=$svc mounts_bad='$m_bad'"
        inspect_fail=1
      fi
      if [ "$exp_set" != "$act_set" ]; then
        echo "[$entry] FAILED：$svc 的掛載集合與 compose 預期不符（預期全在且無額外）——預期：${exp_set:-（無）}；實際：${act_set:-（無）}" >&2
        log_line "host=${entry} step=inspect exit=1 item=$svc mounts_expect='$exp_set' mounts_actual='$act_set' diff=不符"
        inspect_fail=1
      fi
      # env 鍵歸因：project.testCaptcha 只能來自 TRIAL_EXTRA_COMPOSE 的覆寫檔（值不記錄）
      case ",${envkeys}," in
        *",project.testCaptcha,"*)
          if [ -z "$TRIAL_EXTRA_COMPOSE" ]; then
            echo "[$entry] FAILED：$svc 的 env 出現 project.testCaptcha 但沒設 TRIAL_EXTRA_COMPOSE（固定碼只能來自 Test driver 的測試覆寫檔）" >&2
            log_line "host=${entry} step=inspect exit=1 item=$svc env_key=project.testCaptcha source=unknown"
            inspect_fail=1
          else
            echo "[$entry]   ${svc}：env 有 project.testCaptcha（來自 0/4 已核對存在的測試覆寫檔，值不記錄）"
            log_line "host=${entry} step=inspect item=$svc env_key=project.testCaptcha source=extra-compose"
          fi
          ;;
      esac
      img_short=$(printf '%s' "${img_id:-?}" | cut -c1-19)
      # 紀錄去敏（一併修）：entrypoint／command 原文不入紀錄檔，只記 SHA-256（值屬公開
      # 設定，但紀錄檔會進試車證據，統一只留留雜湊；鍵值對照在 compose 檔本身）
      ep_sha=$(printf '%s' "${ep_out:-?}" | shasum -a 256 | awk '{print $1}')
      cmd_sha=$(printf '%s' "${cmd_out:-?}" | shasum -a 256 | awk '{print $1}')
      echo "[$entry]   ${svc}：image=${img_short}… ${meta} env_keys=$envkeys mounts=$mounts"
      log_line "host=${entry} step=inspect item=$svc image='${img_id:-?}' entrypoint_sha256=$ep_sha cmd_sha256=$cmd_sha env_keys='$envkeys' mounts='$mounts' result=去敏記錄"
      [ -n "$inspect_fail" ] && break
    done
    # 埠核對（I 點：照正式同構＝全介面發佈）＋docker port／PortBindings／主機監聽三方一致，
    # 再加「沒有其他 target 被發佈」的全域檢查（多發佈第 4 埠只會在這裡現形）
    if [ -z "$inspect_fail" ]; then
      app_cid=$($SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files) ps -q nginxwebui" 2>/dev/null | tr -d '
' || true)
      mapped=$($SSH "$entry" "docker port '$app_cid'" 2>/dev/null || true)
      pb=$($SSH "$entry" "docker inspect --format '{{range \$k, \$v := .HostConfig.PortBindings}}{{\$k}}={{json \$v}}
{{end}}' '$app_cid'" 2>/dev/null || true)
      for pair in 8080:12300 80:80 443:443; do
        tgt=${pair%%:*}
        pub=${pair#*:}
        # docker port：該 target 的行必須非空，且全部落在全介面（0.0.0.0／[::]；正式同構），
        # 出現任何特定位址＝偏離（試車與正式的差別只有 DOCKER-USER 來源限制，不在 ports）
        plines=$(printf '%s
' "$mapped" | grep -E "^${tgt}/tcp -> " || true)
        pcount=$(printf '%s
' "$plines" | grep -c .)
        pbad=$(printf '%s
' "$plines" | grep -vE "^${tgt}/tcp -> (0\.0\.0\.0|\[::\]):${pub}\$" || true)
        port_ok=0
        if [ "${pcount:-0}" -ge 1 ] && [ -z "$pbad" ]; then
          port_ok=1
        fi
        # docker inspect PortBindings：該 key 恰一個元素且 HostIp 空（全介面）／HostPort=pub
        if ! printf '%s
' "$pb" | grep -qxF "${tgt}/tcp=[{\"HostIp\":\"\",\"HostPort\":\"${pub}\"}]"; then
          port_ok=0
        fi
        if [ "$port_ok" = 1 ]; then
          echo "[$entry]   埠 ${tgt}→${pub} 發佈 OK（全介面＝正式同構；外來過濾由 ${SRC_CHAIN} 鏈把關）"
          log_line "host=${entry} step=port-check item=${tgt} exit=0 pub=$pub bind=all-interfaces"
        else
          echo "[$entry] FAILED：埠 ${tgt}→${pub} 發佈不符（docker port：$(printf '%s' "$plines" | tr '
' ' ')；PortBindings：$(printf '%s' "$pb" | tr '
' ' ')——應全介面發佈，特定位址屬偏離）" >&2
          log_line "host=${entry} step=port-check item=${tgt} exit=1 docker_port='$(printf '%s' "$plines" | tr '
' ' ')' portbindings='$(printf '%s' "$pb" | tr '
' ' ')'"
          inspect_fail=1
        fi
      done
      # 全域：docker port 的行必須全屬這三個 target 的全介面發佈（多出任何 target／特定位址都算）
      extra_map=$(printf '%s
' "$mapped" | grep -vE "^(8080|80|443)/tcp -> (0\.0\.0\.0|\[::\]):(12300|80|443)\$" || true)
      # PortBindings 非空行必須恰 3（多一個 key＝偷開）
      pb_total=$(printf '%s
' "$pb" | grep -c .)
      if [ -n "$extra_map" ] || [ "$pb_total" != 3 ]; then
        echo "[$entry] FAILED：發佈埠全域核對不符（額外發佈：$(printf '%s' "$extra_map" | tr '
' ' ')；PortBindings ${pb_total} 行，應恰 3）" >&2
        log_line "host=${entry} step=port-check item=total exit=1 extra='$(printf '%s' "$extra_map" | tr '
' ' ')' portbinding_lines=$pb_total"
        inspect_fail=1
      fi
      listen=$($SSH "$entry" "ss -ltn 2>/dev/null | awk '{print \$4}'" 2>/dev/null || true)
      for port in 12300 80 443; do
        # 主機監聽：該埠至少一條全介面監聽（0.0.0.0／[::]／*＝正式同構）；出現特定位址＝偏離
        l_all=$(printf '%s
' "$listen" | grep -E ":${port}\$" || true)
        l_wild=$(printf '%s
' "$l_all" | grep -cE "^(0\.0\.0\.0|\[::\]|\*):${port}\$")
        l_bad=$(printf '%s
' "$l_all" | grep -vE "^(0\.0\.0\.0|\[::\]|\*):${port}\$" || true)
        if [ "${l_wild:-0}" -ge 1 ] && [ -z "$l_bad" ]; then
          echo "[$entry]   主機監聽 :${port} OK（全介面＝正式同構）"
        else
          echo "[$entry] FAILED：主機埠 $port 監聽不符（該埠的監聽行：$(printf '%s' "$l_all" | tr '
' ' ')，應為全介面監聽、不可有特定位址）" >&2
          log_line "host=${entry} step=listen-check item=$port exit=1 listen='$(printf '%s' "$l_all" | tr '
' ' ')'"
          inspect_fail=1
        fi
      done
    fi
    if [ -n "$inspect_fail" ]; then
      echo "[$entry] FAILED：啟動後核對沒過（上面逐項列出不符處；收尾：停掉這輪已起的堆疊；紀錄在 ${LOG}）" >&2
      stop_started_stacks
      exit 1
    fi
    # 記錄本批建立的卷（G：cleanup 只清「記錄在案」的卷——用 compose project label
    # 取證，不再做全主機的 _<批次> 後綴匹配）
    up_vols=$($SSH "$entry" "docker volume ls --filter label=com.docker.compose.project='${PROJECT_NAME}' --format '{{.Name}}' | tr '\n' ' '" 2>/dev/null || true)
    log_line "host=${entry} step=up-volumes volumes='${up_vols:-none}'"
    # 自驗（I 點）：從「允許來源」實測 12300 可連（部署腳本在管理機上跑，控制端
    # 連節點的 12300 會經過 DOCKER-USER 來源限制鏈——來源必屬管理機清單），再驗
    # 鏈計數有命中（iptables -L -v 的 RETURN 規則 pkts>0）；驗不過＝停掉這輪已起
    # 的堆疊再退出（非零）
    nip=$(host_of "$entry")
    if ! curl -fsS --max-time 5 -o /dev/null "http://${nip}:12300/adminPage/login"; then
      echo "[$entry] FAILED：自驗——允許來源連不上 http://${nip}:12300/adminPage/login（來源限制鏈規則或堆疊服務有問題；收尾：停掉這輪已起的堆疊）" >&2
      log_line "host=${entry} step=self-verify exit=1 item=probe url=http://${nip}:12300/adminPage/login"
      stop_started_stacks
      exit 1
    fi
    src_pkts=$($SSH "$entry" "docker run --rm --pull=never --network host --cap-add NET_ADMIN '$TRIAL_TOOL_REF' sh -c 'iptables -L ${SRC_CHAIN} -v -n'" 2>/dev/null \
      | awk '$1 ~ /^[0-9]+$/ && $3 == "RETURN" { s += $1 } END { print s + 0 }' || true)
    if [ "${src_pkts:-0}" -lt 1 ]; then
      echo "[$entry] FAILED：自驗——來源限制鏈 ${SRC_CHAIN} 計數未命中（RETURN 規則 pkts=0：上面的連通探測沒經過鏈＝限制沒生效，或探測來源不在允許清單；收尾：停掉這輪已起的堆疊）" >&2
      log_line "host=${entry} step=self-verify exit=1 item=chain-counter pkts='${src_pkts:-0}'"
      stop_started_stacks
      exit 1
    fi
    echo "[$entry] 4/4 啟動後核對與自驗通過（映像身分、全介面發佈、允許來源可連 12300、${SRC_CHAIN} 鏈計數命中=${src_pkts}）；本批卷已記錄在案（cleanup 依此清）"
    log_line "host=${entry} step=self-verify exit=0 probe=ok chain_pkts=$src_pkts"
    echo "[$entry]   keepalived 隨堆疊起來＝待命；主備要在兩台畫面各輸入主 IP／備 IP／VIP 才會啟用（部署腳本不會動 VIP／網卡；DOCKER-USER 只掛本批來源限制鏈）"
  done
  echo
  echo "== up 段完成 =="
  echo "   下一步：兩台各跑 sh check-env.sh --phase post --restrict-chain ${SRC_CHAIN} --tool-image <工具映像 ref> …（或由 Test driver 的 env-check 接手），再照 Spec 在畫面操作。"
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
    # 本批卷只認「compose project 標籤」與「up 段記錄在案」兩種證據（G）——
    # 不做全主機 _<批次> 後綴匹配（主機上其他應用剛好同名後綴的卷不可被列入）
    vols_labeled=$($SSH "$entry" "docker volume ls --filter label=com.docker.compose.project='${PROJECT_NAME}' --format '{{.Name}}' | tr '\n' ' '" 2>/dev/null || true)
    vol_rec_line=$(grep "host=${entry} step=up-volumes " "$LOG" 2>/dev/null | tail -1 || true)
    vols_recorded=$(printf '%s' "$vol_rec_line" | sed -n "s/.*volumes='\([^']*\)'.*/\1/p")
    vols="$vols_labeled"
    for v in $vols_recorded; do
      case " $vols " in *" $v "*) ;; *) vols="$vols $v" ;; esac
    done
    # block.sh 演練殘留（D）：專屬鏈與計時器容器（清理與零殘留核對都認得它們）
    BLOCK_CHAIN="NWU_TRIAL_$(printf '%s' "$TRIAL_BATCH" | tr -c 'A-Za-z0-9' '_' | tr 'a-z' 'A-Z')"
    BLOCK_CONT="nwu-trial-block-$(printf '%s' "$TRIAL_BATCH" | tr -c 'A-Za-z0-9_.-' '-' | tr 'A-Z' 'a-z')"
    tar_exists=$($SSH "$entry" "[ -f '$REMOTE_TAR_REL' ] && echo yes || echo no" 2>/dev/null || true)
    dir_files=$($SSH "$entry" "ls -A '$TRIAL_DIR' 2>/dev/null | tr '\n' ' '" 2>/dev/null || true)
    img_app_used=$($SSH "$entry" "docker ps -aq --filter ancestor='$APP_REF' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
    img_pg_used=$($SSH "$entry" "docker ps -aq --filter ancestor='$PG_REF' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
    img_app_has=$($SSH "$entry" "docker image inspect --format 'yes' '$APP_REF' 2>/dev/null || true")
    img_pg_has=$($SSH "$entry" "docker image inspect --format 'yes' '$PG_REF' 2>/dev/null || true")
    # 「本批第一次 load 前」的映像紀錄（load 段寫進 log；沒有紀錄＝沒證據證明本批新增，cleanup 只能保守保留）
    pre_line=$(grep -m1 "host=${entry} step=pre-images " "$LOG" 2>/dev/null || true)
    pre_app=$(printf '%s' "$pre_line" | sed -n "s/.* app_id='\([^']*\)'.*/\1/p")
    pre_pg=$(printf '%s' "$pre_line" | sed -n "s/.* pg_id='\([^']*\)'.*/\1/p")
    echo "[$entry]   容器：${cont:-（無）}"
    echo "[$entry]   資料卷（本批證據＝compose 標籤＋up 記錄）：${vols:-（無）}"
    echo "[$entry]   block 演練：鏈 ${BLOCK_CHAIN}／計時器容器 ${BLOCK_CONT}（--apply 一併收走）"
    echo "[$entry]   來源限制鏈（up 段掛的 DOCKER-USER 鏈）：${SRC_CHAIN}（--apply 一併收走）"
    echo "[$entry]   映像 tar（\$HOME/${REMOTE_TAR_REL}）：${tar_exists:-?}"
    echo "[$entry]   部署檔案（\$HOME/${TRIAL_DIR}）：${dir_files:-（無／目錄不存在）}"
    if [ "$img_app_has" = yes ]; then
      echo "[$entry]   映像 ${APP_REF}：在（--apply 時以 compose down 後重查＋load 前紀錄決定：本批新增且未共用才刪）"
    else
      echo "[$entry]   映像 ${APP_REF}：不在（已刪或未載入）"
    fi
    if [ "$img_pg_has" = yes ]; then
      echo "[$entry]   映像 ${PG_REF}：在（--apply 時以 compose down 後重查＋load 前紀錄決定：本批新增且未共用才刪）"
    else
      echo "[$entry]   映像 ${PG_REF}：不在（已刪或未載入）"
    fi
    [ -n "$pre_line" ] && echo "[$entry]   load 前紀錄：app=${pre_app:-（本批新增）}、pg=${pre_pg:-（本批新增）}" || echo "[$entry]   load 前紀錄：無（--apply 時映像只能保守保留）"
    log_line "host=${entry} step=cleanup-list containers='${cont:-none}' volumes='${vols:-none}' tar=${tar_exists:-?} dir_files='${dir_files:-none}' pre_images='${pre_line:-none}'"
    if [ "$APPLY" != 1 ]; then
      echo "[$entry]   （dry-run：加 --apply 才會移除本批項目——容器、tar、部署檔案含 block 紀錄檔、block 演練殘留（專屬鏈與計時器）、來源限制鏈 ${SRC_CHAIN}，與「本批新增且未共用」的映像（以 compose down 後重查＋load 前紀錄判定）；資料卷預設保留（保卷換映像），要連卷一起清加 --volumes——並做零殘留核對）"
      continue
    fi

    # --apply：只清本批（J：資料卷預設保留——保卷換映像；--volumes 才連卷一起清）
    down_args="down"
    [ "${VOLUMES:-0}" = 1 ] && down_args="down --volumes"
    if [ -n "$cont" ]; then
      if $SSH "$entry" "cd '$TRIAL_DIR' && docker compose $(remote_compose_files_tolerant) $down_args"; then
        echo "[$entry]   已 compose down$([ "${VOLUMES:-0}" = 1 ] && printf ' --volumes（連卷一起清）')"
        log_line "host=${entry} step=cleanup-apply item=compose-down exit=0 volumes=${VOLUMES:-0}"
      else
        echo "[$entry]   compose down 失敗" >&2
        log_line "host=${entry} step=cleanup-apply item=compose-down exit=1"
        cleanup_rc=1
      fi
    fi
    # 殘留資料卷：只刪「記錄在案」的（G），且只有 --volumes 才動（J：保卷換映像＝
    # cleanup 不刪卷）；記錄檔沒有 up-volumes 行（up 沒跑過）就沒有可刪的
    if [ "${VOLUMES:-0}" = 1 ]; then
      left=""
      for v in $vols_recorded; do
        v_has=$($SSH "$entry" "docker volume inspect --format 'yes' '$v'" 2>/dev/null || true)
        [ "$v_has" = yes ] && left="$left $v"
      done
      if [ -n "$left" ]; then
        if $SSH "$entry" "docker volume rm$left"; then
          echo "[$entry]   已移除殘留資料卷（記錄在案）：$left"
          log_line "host=${entry} step=cleanup-apply item=volumes exit=0 names='$left'"
        else
          echo "[$entry]   移除殘留資料卷失敗：$left" >&2
          log_line "host=${entry} step=cleanup-apply item=volumes exit=1"
          cleanup_rc=1
        fi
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
    # 部署檔案（compose 複本、.env、測試覆寫檔、block/unblock 紀錄檔）與部署目錄。
    # manifest nodeFiles 有列的檔案（字串或物件形態）也一併清——load 段 2/7 送進部署目錄的
    # 都要能收走；映像 tar 除外（它不在部署目錄，由上面的 tar_exists 步處理）
    NF_LIST_PY=$(cat <<'PYEOF'
import json, sys
try:
    m = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for e in m.get("nodeFiles") or []:
    n = e if isinstance(e, str) else ((e.get("name") or e.get("path")) if isinstance(e, dict) else None)
    if isinstance(n, str) and n:
        print(n)
PYEOF
)
    nf_extra=$($SSH "$TRIAL_SRC_HOST" "cat '$TRIAL_SNAPSHOT_MANIFEST'" 2>/dev/null | python3 -c "$NF_LIST_PY" 2>/dev/null | tr '\n' ' ' || true)
    rm_files=".env $(remote_deploy_files) $(basename "${TRIAL_SNAPSHOT_MANIFEST:-manifest.json}") SHA256SUMS nginx-baseline.json block-${TRIAL_BATCH}.log"
    for x in $nf_extra; do
      case " $rm_files " in *" $x "*) ;; *)
        case "$x" in
          "$(basename "$TRIAL_SRC_TAR")") ;;   # 映像 tar 不在部署目錄，另有 tar 移除步
          *) rm_files="$rm_files $x" ;;
        esac ;;
      esac
    done
    # 再併「本批實際送進部署目錄」的 nodeFiles（load 段逐檔紀錄在案；--new-image 送的
    # 第二份 manifest 等也收得走——名單取自紀錄檔，不做全主機名稱匹配）
    log_nf=$(grep "host=${entry} step=ship-files file=" "$LOG" 2>/dev/null | sed -n "s/.*step=ship-files file=\([^ ]*\) sha256=.*/\1/p" | sort -u | tr '\n' ' ')
    for x in $log_nf; do
      case " $rm_files " in *" $x "*) ;; *) rm_files="$rm_files $x" ;; esac
    done
    # rm 的成敗要真的傳回來（rmdir 只在部署目錄清空後才會成功，失敗屬預期——
    # 用 $_rc 傳 rm 的 exit code，rmdir 的 || true 不再吞掉整段的失敗）；
    # $HOME 由「遠端」展開（\$ 跳脫），不是控制端的。部署目錄不存在＝先前
    # cleanup 已收走（同批重跑冪等），記成功不報錯
    if $SSH "$entry" "if [ ! -d '$TRIAL_DIR' ]; then exit 0; fi; cd '$TRIAL_DIR' && rm -f $rm_files; _rc=\$?; cd \"\$HOME\" && rmdir '$TRIAL_DIR' 2>/dev/null || true; exit \$_rc"; then
      echo "[$entry]   已移除部署檔案（${rm_files}）與空的部署目錄（目錄已不存在時＝冪等跳過）"
      log_line "host=${entry} step=cleanup-apply item=deploy-files exit=0 files='$rm_files'"
    else
      echo "[$entry]   移除部署檔案失敗" >&2
      log_line "host=${entry} step=cleanup-apply item=deploy-files exit=1"
      cleanup_rc=1
    fi
    # block/unblock 演練殘留（D）：停掉本批計時器容器、以工具容器清專屬鏈與三條自有 jump
    #（需要 TRIAL_TOOL_REF＝block.sh 的工具映像；.env 沒設就跳過，零殘留核對會記 WARN）
    $SSH "$entry" "docker rm -f '$BLOCK_CONT'" >/dev/null 2>&1 || true
    if [ -n "$TRIAL_TOOL_REF" ]; then
      BLOCK_CLEAN="i=0; while iptables -D INPUT -j $BLOCK_CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done; i=0; while iptables -D DOCKER-USER -j $BLOCK_CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done; i=0; while iptables -D OUTPUT -j $BLOCK_CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done; iptables -F $BLOCK_CHAIN 2>/dev/null; iptables -X $BLOCK_CHAIN 2>/dev/null; true"
      # I 點：up 段掛的來源限制鏈也一併收走（jump 只在 DOCKER-USER 一處）
      SRC_CLEAN="i=0; while iptables -D DOCKER-USER -j $SRC_CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done; iptables -F $SRC_CHAIN 2>/dev/null; iptables -X $SRC_CHAIN 2>/dev/null; true"
      if $SSH "$entry" "docker run --rm --pull=never --network host --cap-add NET_ADMIN '$TRIAL_TOOL_REF' sh -c '$BLOCK_CLEAN; $SRC_CLEAN'"; then
        echo "[$entry]   已清 block 演練殘留（鏈 $BLOCK_CHAIN 與計時器 ${BLOCK_CONT}）與來源限制鏈 $SRC_CHAIN"
        log_line "host=${entry} step=cleanup-apply item=block-chain exit=0 chain=$BLOCK_CHAIN"
        log_line "host=${entry} step=cleanup-apply item=src-chain exit=0 chain=$SRC_CHAIN"
      else
        echo "[$entry]   清 iptables 專屬鏈失敗（block=${BLOCK_CHAIN}／來源限制=${SRC_CHAIN}；工具容器跑不動？）" >&2
        log_line "host=${entry} step=cleanup-apply item=block-chain exit=1"
        log_line "host=${entry} step=cleanup-apply item=src-chain exit=1"
        cleanup_rc=1
      fi
    else
      echo "[$entry]   未設 TRIAL_TOOL_REF：跳過 iptables 專屬鏈清理（block 演練鏈與來源限制鏈都清不了，零殘留核對會記 WARN）"
      log_line "host=${entry} step=cleanup-apply item=block-chain result=skip-no-tool-ref"
      log_line "host=${entry} step=cleanup-apply item=src-chain result=skip-no-tool-ref"
    fi
    # 映像：compose down 之後重查——只刪「本批新增（load 前紀錄為無）且沒有其他容器使用」的；
    # 部署前已存在、沒有 load 前紀錄可證明、或仍有其他容器使用的一律保留並記原因
    for img in APP PG; do
      if [ "$img" = APP ]; then img_ref=$APP_REF; img_pre=$pre_app; img_item=image-app; else img_ref=$PG_REF; img_pre=$pre_pg; img_item=image-pg; fi
      img_has=$($SSH "$entry" "docker image inspect --format 'yes' '$img_ref' 2>/dev/null || true")
      [ "$img_has" = yes ] || continue
      img_id_now=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$img_ref'" 2>/dev/null | tr -d '\r\n' || true)
      img_used2=$($SSH "$entry" "docker ps -aq --filter ancestor='$img_ref' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
      if [ -n "$img_used2" ]; then
        echo "[$entry]   映像 $img_ref 保留（仍有其他容器使用：${img_used2}）"
        log_line "host=${entry} step=cleanup-apply item=$img_item result=keep used='${img_used2}'"
      elif [ -z "$pre_line" ]; then
        echo "[$entry]   映像 $img_ref 保留（沒有本批 load 前紀錄，無法證明是本批新增——保守不刪）"
        log_line "host=${entry} step=cleanup-apply item=$img_item result=keep reason=no-pre-images-record"
      elif [ -n "$img_pre" ] && [ "$img_pre" = "$img_id_now" ]; then
        echo "[$entry]   映像 $img_ref 保留（load 前已存在同一映像 ${img_pre}，非本批新增）"
        log_line "host=${entry} step=cleanup-apply item=$img_item result=keep reason=pre-existing id='$img_pre'"
      else
        if $SSH "$entry" "docker rmi '$img_ref' >/dev/null"; then
          echo "[$entry]   已移除映像 ${img_ref}（本批新增且沒有其他容器使用）"
          log_line "host=${entry} step=cleanup-apply item=$img_item exit=0 result=removed"
        else
          echo "[$entry]   移除映像 $img_ref 失敗" >&2
          log_line "host=${entry} step=cleanup-apply item=$img_item exit=1"
          cleanup_rc=1
        fi
      fi
    done

    # ---- 零殘留核對（逐項證據；任一不符 cleanup_rc=1）----
    echo "[$entry] 零殘留核對："
    # 0 連得到主機（連不上時各項只會拿到空值，不能當 [PASS] 證據）
    ss_ok=$($SSH "$entry" "echo ok" 2>/dev/null | tr -d '\r\n' || true)
    if [ "$ss_ok" != ok ]; then
      echo "[$entry]   [FAIL] 連不上主機，零殘留核對無法取證（不可視為通過）" >&2
      log_line "host=${entry} step=teardown-check item=ssh exit=1 result=unreachable"
      cleanup_rc=1
    else
    # 1 容器（用 compose project label 核對：產品 compose 的 container_name 是固定名稱，
    #   不帶 project 前綴，用名字前綴會假 PASS；label 才是「本批容器」的可靠證據）
    r_cont=$($SSH "$entry" "docker ps -a --filter label=com.docker.compose.project='${PROJECT_NAME}' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
    if [ -z "$r_cont" ]; then
      echo "[$entry]   [PASS] 無本批容器（compose project label=${PROJECT_NAME}）"
      log_line "host=${entry} step=teardown-check item=containers exit=0 label='${PROJECT_NAME}'"
    else
      echo "[$entry]   [FAIL] 還有本批容器（label=${PROJECT_NAME}）：$r_cont" >&2
      log_line "host=${entry} step=teardown-check item=containers exit=1 names='$r_cont'"
      cleanup_rc=1
    fi
    # 2 資料卷：只核「記錄在案／compose 標籤」的本批卷（G——不做全主機後綴匹配）；
    #    未加 --volumes 時卷保留屬預期（J：保卷換映像），記 [KEEP] 不算失敗
    r_vols=""
    for v in $vols_recorded; do
      v_has=$($SSH "$entry" "docker volume inspect --format 'yes' '$v'" 2>/dev/null || true)
      [ "$v_has" = yes ] && r_vols="$r_vols $v"
    done
    r_vols_lab=$($SSH "$entry" "docker volume ls --filter label=com.docker.compose.project='${PROJECT_NAME}' --format '{{.Name}}' | tr '\n' ' '" 2>/dev/null || true)
    for v in $r_vols_lab; do
      case " $r_vols " in *" $v "*) ;; *) r_vols="$r_vols $v" ;; esac
    done
    if [ "${VOLUMES:-0}" != 1 ]; then
      if [ -z "$r_vols" ]; then
        echo "[$entry]   [PASS] 無本批資料卷"
        log_line "host=${entry} step=teardown-check item=volumes exit=0 result=none"
      else
        echo "[$entry]   [KEEP] 資料卷保留（未加 --volumes；保卷換映像屬預期）：$r_vols"
        log_line "host=${entry} step=teardown-check item=volumes result=kept-without-volumes names='$r_vols'"
      fi
    else
      if [ -z "$r_vols" ]; then
        echo "[$entry]   [PASS] 本批資料卷已全部移除＝一次性帳號與登入狀態隨卷移除"
        log_line "host=${entry} step=teardown-check item=volumes exit=0 result=帳號資料隨卷移除"
      else
        echo "[$entry]   [FAIL] --volumes 清過了還有本批資料卷：$r_vols" >&2
        log_line "host=${entry} step=teardown-check item=volumes exit=1 names='$r_vols'"
        cleanup_rc=1
      fi
    fi
    # 3 映像（app 與 pg 都核對：本批新增且無人使用卻殘留＝FAIL；部署前已存在／仍被其他容器使用／無紀錄可證明＝WARN 並記原因）
    for img in APP PG; do
      if [ "$img" = APP ]; then img_ref=$APP_REF; img_pre=$pre_app; img_item=image-app; else img_ref=$PG_REF; img_pre=$pre_pg; img_item=image-pg; fi
      r_img=$($SSH "$entry" "docker image inspect --format 'yes' '$img_ref' 2>/dev/null || true")
      if [ "$r_img" != yes ]; then
        echo "[$entry]   [PASS] 映像 $img_ref 已移除（或從未載入）"
        log_line "host=${entry} step=teardown-check item=$img_item exit=0"
        continue
      fi
      r_used=$($SSH "$entry" "docker ps -aq --filter ancestor='$img_ref' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
      if [ -n "$r_used" ]; then
        echo "[$entry]   [WARN] 映像 $img_ref 還在：仍被其他容器使用（${r_used}），保留"
        log_line "host=${entry} step=teardown-check item=$img_item result=kept used='$r_used'"
      elif [ -z "$pre_line" ]; then
        # no-record 分支排在比對之前：沒有 load 前紀錄＝沒有證據，保守保留（不進入下述比對）
        echo "[$entry]   [WARN] 映像 $img_ref 還在：沒有 load 前紀錄可證明是本批新增，保守保留"
        log_line "host=${entry} step=teardown-check item=$img_item result=kept reason=no-record"
      else
        r_id_now=$($SSH "$entry" "docker image inspect --format '{{.Id}}' '$img_ref'" 2>/dev/null | tr -d '\r\n' || true)
        if [ -n "$img_pre" ] && [ "$img_pre" = "$r_id_now" ]; then
          echo "[$entry]   [WARN] 映像 $img_ref 還在：load 前已存在同一映像（非本批新增），保留"
          log_line "host=${entry} step=teardown-check item=$img_item result=kept reason=pre-existing id='$img_pre'"
        else
          echo "[$entry]   [FAIL] 映像 $img_ref 是本批新增（load 前為無、或舊 tag 被本批覆寫成現在的 ID）且無人使用卻還在（移除失敗？）" >&2
          log_line "host=${entry} step=teardown-check item=$img_item exit=1 result=本批新增未移除 pre='${img_pre:-}' now='$r_id_now'"
          cleanup_rc=1
        fi
      fi
    done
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
    # 6 block/unblock 演練殘留（D）：專屬鏈（NWU_TRIAL_<批次>）與計時器容器
    #（nwu-trial-block-<批次>）都要不在；沒設 TRIAL_TOOL_REF 就無法核 iptables，記 WARN
    if [ -n "$TRIAL_TOOL_REF" ]; then
      r_timer=$($SSH "$entry" "docker ps -a --filter name='^${BLOCK_CONT}\$' --format '{{.Names}}' | tr '\n' ' '" 2>/dev/null || true)
      r_chain=$($SSH "$entry" "docker run --rm --pull=never --network host --cap-add NET_ADMIN '$TRIAL_TOOL_REF' sh -c 'iptables -S $BLOCK_CHAIN >/dev/null 2>&1 && echo yes || echo no'" 2>/dev/null | tr -d '\r\n' || true)
      if [ -z "$r_timer" ] && [ "$r_chain" != yes ]; then
        echo "[$entry]   [PASS] 無 block 演練殘留（鏈 $BLOCK_CHAIN 不在、計時器 $BLOCK_CONT 不在）"
        log_line "host=${entry} step=teardown-check item=block-chain exit=0 chain=$BLOCK_CHAIN"
      else
        echo "[$entry]   [FAIL] block 演練殘留：鏈=${r_chain}、計時器=${r_timer:-（無）}" >&2
        log_line "host=${entry} step=teardown-check item=block-chain exit=1 chain_result='$r_chain' timer='$r_timer'"
        cleanup_rc=1
      fi
    else
      echo "[$entry]   [WARN] 未設 TRIAL_TOOL_REF：無法核對 iptables 專屬鏈與計時器容器殘留（block 演練後才需要）"
      log_line "host=${entry} step=teardown-check item=block-chain result=skip-no-tool-ref"
    fi
    # 7 來源限制鏈（I 點）：up 段掛的 NWU_TSRC_<批次> 必須已移除（與 block 鏈同段核對）
    if [ -n "$TRIAL_TOOL_REF" ]; then
      r_src=$($SSH "$entry" "docker run --rm --pull=never --network host --cap-add NET_ADMIN '$TRIAL_TOOL_REF' sh -c 'iptables -S $SRC_CHAIN >/dev/null 2>&1 && echo yes || echo no'" 2>/dev/null | tr -d '\r\n' || true)
      if [ "$r_src" != yes ]; then
        echo "[$entry]   [PASS] 無來源限制鏈殘留（$SRC_CHAIN 不在）"
        log_line "host=${entry} step=teardown-check item=src-chain exit=0 chain=$SRC_CHAIN"
      else
        echo "[$entry]   [FAIL] 來源限制鏈殘留：$SRC_CHAIN 還在（up 段掛的，cleanup 沒收走）" >&2
        log_line "host=${entry} step=teardown-check item=src-chain exit=1 chain=$SRC_CHAIN"
        cleanup_rc=1
      fi
    else
      echo "[$entry]   [WARN] 未設 TRIAL_TOOL_REF：無法核對來源限制鏈殘留"
      log_line "host=${entry} step=teardown-check item=src-chain result=skip-no-tool-ref"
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
