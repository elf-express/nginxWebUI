#!/bin/sh
# nginxWebUI E-1003 雙機試車 — 單台環境檢查（Test driver 整合試車的第一步）。
#
# 用途：在「要部署試車堆疊的那一台」上，逐項檢查雙機主備（keepalived + VIP）會用到的條件。
#   只讀：不會改這台任何設定（模組檢查會在容器裡寫 /tmp 的暫存設定檔、跑一次性
#   --network none 容器，用完即刪，不動主機也不動服務的 nginx.conf）。
#   缺什麼逐項印出；有任何 [FAIL] 就以 1 結束，全部通過回 0。
#
# 【分兩階段】Test driver 部署前先跑 host、部署後再跑 post（或 all）：
#   --phase host  只查主機層（不需要容器、不需要映像；部署前可先跑）
#   --phase post  部署後的檢查（三個容器、映像模組、發佈埠、網路/VIP、keepalived health）
#   --phase all   兩段都跑
#   預設 --phase host。
#
# 【host 階段檢查項】（依 repo 實況推導：docker/docker-compose.yml、
#   docker/keepalived/nwu-keepalived.sh、HaEnableService.precheck）
#   [1]  Linux 與架構 — keepalived 服務用主機網路，只有 Linux 能在網卡上收放 VIP
#   [2]  參數格式 — --vip／--peer／--self 是 IPv4，且 VIP 不得等於任一台位址
#   [3]  docker daemon — 指令存在、daemon 連得上、目前使用者有權（root 或 docker 群組）
#   [4]  docker compose v2 可用（不指定版本）
#   [5]  非 rootless docker — rootless 下容器拿 NET_ADMIN 也改不了主機網卡，
#        keepalived 無法持有 VIP（compose 需要 cap_add NET_ADMIN/NET_BROADCAST/NET_RAW）
#   [6]  埠 12300、80、443 — 產品 compose 實際發佈的埠（管理 + nginx 對外）。
#        被本堆疊自己的容器佔用視為「已部署、可重跑」，被別的程式佔用才算缺項
#   [7]  --vip 與網卡 — 有一張與 --vip 同網段的網卡、VIP 不在任何網卡上；
#        給 --iface 時該網卡存在、帶著 --self、與 --vip 同網段
#   [8]  --vip 目前沒人使用 — ping 有回應就代表有人持有，啟用一定失敗
#   [9]  --peer 連得上（ICMP）— 兩台之間的連線與 VRRP 都走這組位址
#   [10] 防火牆提示 — 兩台間要放行 VRRP（IP protocol 112）、ICMP 與 12300/80/443；
#        偵測到 firewalld/ufw 時提醒，不擋
#   [11] 時鐘與主機名 — 給 --ref-time（執行端的 epoch 毫秒）時核對差距 <30000ms；
#        給 --peer-hostname 時兩台主機名不得相同；結尾固定印 HOSTNAME=/EPOCH_MS=，
#        執行端可以自己比對兩台
#   [12] 映像（已在這台上才檢查）— 架構與主機相符、內含 nginx／stream／lua 模組與
#        keepalived／ip／arping。映像還沒載入時略過：tar 交付流程的身分核對
#        （SHA-256／image ID／digest）由 deploy.sh load 段負責，這裡不連 registry
#        （試車兩台可能離線，registry 探測會誤判）
#   [13] 磁碟空間 — docker 資料根目錄可用空間 ≥ --min-free-mb（預設 5120 MB）
#
# 【post 階段檢查項】（部署後；缺的參數該項 SKIP）
#   [P1] 容器 nginxwebui／nginxwebui-postgres／nginxwebui-keepalived 都存在、running、
#        health=healthy（剛部署最多等 60 秒）。keepalived 不帶 ha profile 也要起來
#        （啟用前的待命＝nwu-keepalived.sh run 在跑但不持有 VIP）
#   [P2] nginx 模組（nginxwebui 容器內）— nginx -V exit 0；動態模組 ≥20 個且與
#        基準檔 nginx-baseline.json 的 modules 完整檔名清單逐檔一致（無缺、無額外
#        ——短 token 比對會誤判，如 vts 對不上 ngx_http_vhost_traffic_status_module.so）；
#        用「include 實際模組設定」的臨時 conf 跑 nginx -t exit 0
#        （不碰服務的 nginx.conf）；結尾印 NGINX_VERSION=/MODULES_SHA256= 供兩台比對
#   [P3] 埠 — docker port nginxwebui 有 80/443/12300；主機有監聽 80/443/12300；
#        postgres 5432 不發佈、主機不監聽
#   [P4] 網路與 VIP 未佔用 — 本機 12300 /adminPage/login 有回應；--peer 的 12300 有回應
#        （兩台互連）；--vip 不在網卡上、keepalived 容器內 arping -D 探測沒有回應、
#        --vip 的 80/12300 連不上；keepalived 容器 nwu-keepalived.sh health exit 0
#
# 【VRRP 說明】兩台間 VRRP（IP protocol 112）通不通，只能靠部署後第一次 VIP 切換實證，
#   這裡不以侵入方式硬測（與 Test driver 的檢查清單一致）。整組試車時段用 block.sh
#   暫時擋 VRRP 做切換測試時，本腳本第 9 項（--peer 連得上）失敗屬預期。
#
# 不檢查 sysctl ip_nonlocal_bind：keepalived 是直接把 VIP 加在網卡上（nwu-keepalived.sh
#   的 start/supervise 流程），repo 沒有任何地方需要 ip_nonlocal_bind，不必設。
# 管理端初始狀態（admin 登入 /adminPage/remote/ha/status）需要帳密，由 Test driver 的
#   env-check.mjs 檢查；本腳本不碰任何帳號密碼。
#
# 執行位置：這台節點本機（ssh 進去後 stdin 餵入腳本本體跑），查的是本機狀態；
#   唯一發出的封包是試車網段內的探測——對 --vip／--peer 發 ping（與 keepalived
#   容器內 arping -D）、curl 本機與對端的 12300——此外沒有對外連線，也不出網段。
#   deploy.sh 的 TEST-NET 防誤連守衛不適用（也沒有 --host 參數，不 ssh 任何主機）。
# 用法（在任一台、任何目錄都能跑；不需要 repo 或 compose 檔）：
#   sh check-env.sh [選項]
#     --phase host|post|all   檢查階段，預設 host
#     --vip <IP>              試車 VIP（省略時 VIP 相關項略過）
#     --peer <IP>             對端那台的管理 IP（省略時對端相關項略過）
#     --self <IP>             本台的管理 IP，即 ssh 進來用的位址（省略時相關項略過）
#     --restrict-chain <名>    來源限制鏈名（NWU_TSRC_<批次>；deploy.sh up 掛的 DOCKER-USER
#                             鏈）。給了它 post 階段就驗「鏈就位＋RETURN 規則計數>0」
#                             （要併給 --tool-image 才驗得了 iptables）。
#     --tool-image <ref>       跑 iptables 的工具映像 ref（同 .env 的 TRIAL_TOOL_REF；
#                             --restrict-chain 的驗證用它起一次性工具容器）
#     --baseline <路徑>       模組基準檔（P2 用）；預設本腳本同目錄的 nginx-baseline.json
#                             （load 段隨 nodeFiles 送到部署目錄）
#     --iface <名>            試車網卡（例 ens18；給了就檢查它帶著 --self 且與 --vip 同網段）
#     --image <ref>           要部署的映像 ref（可重複；已在這台上才檢查）
#     --min-free-mb <N>       磁碟可用空間下限，預設 5120
#     --ref-time <epoch_ms>   執行端的現在時間（毫秒），核對兩台時鐘差 <30 秒
#     --peer-hostname <名>    對端主機名，兩台不得相同
#     --help                  用法說明
#
# 範例（位址照試車環境的實際值帶入；deploy.sh 會自動代跑）：
#   主機： sh check-env.sh --phase host --vip <VIP> --peer <備機IP> \
#            --self <主機IP> --iface ens18 \
#            --image ghcr.io/elf-express/nginxwebui:<tag>
#   備機： sh check-env.sh --phase host --vip <VIP> --peer <主機IP> \
#            --self <備機IP> --iface ens18 \
#            --image ghcr.io/elf-express/nginxwebui:<tag>
#   部署後（<批次>同 TRIAL_BATCH；工具映像同 .env 的 TRIAL_TOOL_REF）：
#          sh check-env.sh --phase post --vip <VIP> --peer <備機IP> --self <主機IP> \
#            --restrict-chain NWU_TSRC_<批次> --tool-image <工具映像 ref> --iface ens18 \
#            --image ghcr.io/elf-express/nginxwebui:<tag>
set -u

VIP=""
PEER=""
SELF=""
RESTRICT_CHAIN=""
TOOL_IMAGE=""
BASELINE=""
IFACE=""
IMAGES=""
MIN_FREE_MB=5120
REF_TIME=""
PEER_HOSTNAME=""
PHASE="host"

usage() {
  sed -n '2,/^set -u$/p' "$0" | sed '1d;$d;s/^#\{1\} \{0,1\}//'
}

need_value() {
  [ "$#" -ge 2 ] && [ -n "$2" ] && return 0
  echo "check-env: $1 缺參數值" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --vip)
      need_value "$@"
      VIP=$2
      shift 2 ;;
    --peer)
      need_value "$@"
      PEER=$2
      shift 2 ;;
    --self)
      need_value "$@"
      SELF=$2
      shift 2 ;;
    --restrict-chain)
      need_value "$@"
      RESTRICT_CHAIN=$2
      shift 2 ;;
    --tool-image)
      need_value "$@"
      TOOL_IMAGE=$2
      shift 2 ;;
    --baseline)
      need_value "$@"
      BASELINE=$2
      shift 2 ;;
    --iface)
      need_value "$@"
      IFACE=$2
      shift 2 ;;
    --image)
      need_value "$@"
      IMAGES="$IMAGES $2"
      shift 2 ;;
    --min-free-mb)
      need_value "$@"
      case "$2" in ''|*[!0-9]*) echo "check-env: --min-free-mb 要是數字" >&2; exit 2 ;; esac
      MIN_FREE_MB=$2
      shift 2 ;;
    --ref-time)
      need_value "$@"
      case "$2" in ''|*[!0-9]*) echo "check-env: --ref-time 要是 epoch 毫秒數字" >&2; exit 2 ;; esac
      REF_TIME=$2
      shift 2 ;;
    --peer-hostname)
      need_value "$@"
      PEER_HOSTNAME=$2
      shift 2 ;;
    --phase)
      need_value "$@"
      case "$2" in
        host|post|all) PHASE=$2 ;;
        *) echo "check-env: --phase 只接受 host、post 或 all" >&2; exit 2 ;;
      esac
      shift 2 ;;
    --help|-h)
      usage
      exit 0 ;;
    *)
      echo "check-env: 未知參數 $1（--help 看用法）" >&2
      exit 2 ;;
  esac
done

# ---- 結果收集 ----
ok_n=0; warn_n=0; skip_n=0; fail_n=0
FAIL_LIST=""

item_ok()   { ok_n=$((ok_n + 1));    printf '  [OK]   %s%s\n' "$1" "${2:+ — $2}"; }
item_warn() { warn_n=$((warn_n + 1)); printf '  [WARN] %s — %s\n' "$1" "$2"; }
item_skip() { skip_n=$((skip_n + 1)); printf '  [SKIP] %s — %s\n' "$1" "$2"; }
item_fail() { fail_n=$((fail_n + 1)); FAIL_LIST="${FAIL_LIST}${1}
"; printf '  [FAIL] %s — %s\n' "$1" "$2"; }

# is_ipv4 <text>：純 IPv4 字面值（產品只收 IPv4，見 HaService.isIpv4）
is_ipv4() {
  case "$1" in ""|*[!0-9.]*|.*|*.|*..*) return 1 ;; esac
  oldifs=$IFS
  IFS=.
  set -- $1
  IFS=$oldifs
  [ $# -eq 4 ] || return 1
  for o in "$1" "$2" "$3" "$4"; do
    case "$o" in ""|*[!0-9]*) return 1 ;; esac
    [ "$o" -le 255 ] || return 1
  done
  return 0
}

# --restrict-chain 先驗（I 點定案）：鏈名必須是 NWU_TSRC_<批次> 形狀（部署腳本 up 掛的
# 來源限制鏈；名稱直接進 iptables 命令，格式先限縮擋注入），驗它需要 --tool-image
#（台上跑一次性工具容器）；只給 --restrict-chain 沒給 --tool-image 直接擋。
if [ -n "$RESTRICT_CHAIN" ]; then
  case "$RESTRICT_CHAIN" in
    NWU_TSRC_[A-Z0-9_]*) : ;;
    *) echo "check-env: --restrict-chain 要是 NWU_TSRC_<批次>（deploy.sh up 掛的來源限制鏈名，英文大寫與數字底線）" >&2; exit 2 ;;
  esac
  if [ -z "$TOOL_IMAGE" ]; then
    echo "check-env: --restrict-chain 要併 --tool-image（驗 iptables 鏈就位與計數的工具映像 ref）" >&2
    exit 2
  fi
fi

# 模組基準檔（P2 用）：預設＝本腳本同目錄的 nginx-baseline.json（load 段會把它隨
# nodeFiles 送到部署目錄；check-env.sh 也在同一目錄），可用 --baseline 覆寫
[ -n "$BASELINE" ] || BASELINE="$(dirname "$0")/nginx-baseline.json"

# prefix_contains <address> <prefix> <ip>：ip 是否落在 address/prefix 這個網段裡
prefix_contains() {
  awk -v a="$1" -v p="$2" -v b="$3" 'BEGIN {
    split(a, x, "."); split(b, y, ".")
    ai = x[1] * 16777216 + x[2] * 65536 + x[3] * 256 + x[4]
    bi = y[1] * 16777216 + y[2] * 65536 + y[3] * 256 + y[4]
    blk = 2 ^ (32 - p)
    exit int(ai / blk) == int(bi / blk) ? 0 : 1
  }'
}

# ping_reachable <ip>：exit 0 = 有回應；1 = 沒回應；2 = 沒有 ping 可用
ping_reachable() {
  command -v ping >/dev/null 2>&1 || return 2
  ping -c 2 -W 2 "$1" >/dev/null 2>&1 && return 0
  # busybox／舊版 ping 不一定支援 -W，再試一次不帶逾時的
  ping -c 2 "$1" >/dev/null 2>&1 && return 0
  return 1
}

# http_code <url>：HTTP 狀態碼；連不上或逾時回空字串
http_code() {
  command -v curl >/dev/null 2>&1 || return 3
  curl -s -o /dev/null -w '%{http_code}' --max-time 6 "$1" 2>/dev/null
}

MY_HOSTNAME=$(hostname 2>/dev/null || echo '?')
EPOCH_MS=$(date +%s%3N 2>/dev/null)
case "$EPOCH_MS" in
  ''|*[!0-9]*) EPOCH_MS="$(date +%s 2>/dev/null)000" ;;
esac
echo "== nginxWebUI 雙機試車環境檢查（phase: ${PHASE}）=="
echo "主機：${MY_HOSTNAME}  $(uname -a 2>/dev/null)"
if [ -n "$VIP" ]; then
  echo "參數：vip=$VIP peer=$PEER self=$SELF iface=$IFACE image=[$IMAGES ]"
else
  echo "參數：vip=(未提供) peer=$PEER self=$SELF iface=$IFACE image=[$IMAGES ]"
fi

# ---- 網卡清單（host 與 post 階段共用；與 nwu-keepalived.sh 的 write_host 同一個來源指令與欄位）----
IF_LINES=""
if command -v ip >/dev/null 2>&1; then
  IF_LINES=$(ip -4 -o addr 2>/dev/null | awk '
    { name = $2; sub(/@.*/, "", name) }
    $3 != "inet" || name == "lo" { next }
    {
      split($4, a, "/")
      if (a[2] == "") { split($6, p, "/"); a[2] = p[2] }
      if (a[2] == "") a[2] = 32
      print name, a[1], a[2]
    }')
fi

# ==================== host 階段 ====================
if [ "$PHASE" = host ] || [ "$PHASE" = all ]; then

# ---- [1] Linux 與架構 ----
os_name=$(uname -s 2>/dev/null || echo '?')
host_arch=$(uname -m 2>/dev/null || echo '?')
if [ "$os_name" = "Linux" ]; then
  item_ok "1. 作業系統" "Linux（架構 ${host_arch}）"
else
  item_fail "1. 作業系統" "這台是 ${os_name}，keepalived 服務用主機網路收放 VIP，只支援 Linux"
fi

# ---- [2] 參數格式 ----
arg_bad=0
for pair in "vip:$VIP" "peer:$PEER" "self:$SELF"; do
  name=${pair%%:*}; value=${pair#*:}
  if [ -n "$value" ]; then
    if is_ipv4 "$value"; then
      item_ok "2. 參數 $name 是 IPv4" "$value"
    else
      item_fail "2. 參數 $name 是 IPv4" "「${value}」不是 IPv4 字面值（產品只收 IPv4）"
      arg_bad=1
    fi
  else
    item_skip "2. 參數 $name 是 IPv4" "未提供，相關檢查略過"
  fi
done
if [ -n "$VIP" ] && [ -n "$PEER" ] && [ "$VIP" = "$PEER" ]; then
  item_fail "2. VIP 不得等於對端位址" "${VIP}（啟用前檢查會擋，見 HaService.buildConf）"
  arg_bad=1
fi
if [ -n "$VIP" ] && [ -n "$SELF" ] && [ "$VIP" = "$SELF" ]; then
  item_fail "2. VIP 不得等於本機位址" "${VIP}（停用時 keepalived 會把 VIP 從網卡移除，主機會斷線）"
  arg_bad=1
fi
if [ -n "$PEER" ] && [ -n "$SELF" ] && [ "$PEER" = "$SELF" ]; then
  item_fail "2. 對端與本機位址不得相同" "$PEER"
  arg_bad=1
fi

# ---- [3] docker daemon ----
if command -v docker >/dev/null 2>&1; then
  if docker info >/dev/null 2>&1; then
    srv_ver=$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?')
    item_ok "3. docker daemon 連得上（使用者有權）" "server $srv_ver"
  else
    item_fail "3. docker daemon 連得上（使用者有權）" \
      "docker info 失敗：daemon 沒開，或目前使用者不在 docker 群組（root 或 docker 群組才可用）"
  fi
else
  item_fail "3. docker daemon 連得上（使用者有權）" "沒有 docker 指令"
fi

# ---- [4] compose v2 ----
if docker compose version >/dev/null 2>&1; then
  item_ok "4. docker compose v2" "$(docker compose version 2>/dev/null | head -1)"
else
  item_fail "4. docker compose v2" "找不到 compose v2 子指令（docker compose …）"
fi

# ---- [5] rootless ----
if ! docker info >/dev/null 2>&1; then
  item_skip "5. 非 rootless docker" "docker info 不可用，無法判斷（先修第 3 項）"
else
  sec_opts=$(docker info --format '{{.SecurityOptions}}' 2>/dev/null || true)
  if printf '%s' "$sec_opts" | grep -q rootless; then
    item_fail "5. 非 rootless docker" \
      "這台 docker 是 rootless 模式：容器拿 NET_ADMIN 也改不了主機網卡，keepalived 無法持有 VIP"
  else
    item_ok "5. 非 rootless docker" "rootful（compose 的 cap_add NET_ADMIN/NET_BROADCAST/NET_RAW 可用）"
  fi
fi

# ---- [6] 埠 12300、80、443 ----
LISTEN_LOCALS=""
if command -v ss >/dev/null 2>&1; then
  LISTEN_LOCALS=$(ss -ltn 2>/dev/null | awk '{print $4}' || true)
fi
if [ -z "$LISTEN_LOCALS" ]; then
  if command -v netstat >/dev/null 2>&1; then
    LISTEN_LOCALS=$(netstat -ltn 2>/dev/null | awk '{print $4}' || true)
  fi
fi
if [ -z "$LISTEN_LOCALS" ]; then
  item_fail "6. 埠 12300/80/443 未被佔用" "查不到 TCP 監聽（ss/netstat 不可用），請先安裝 iproute2 或 net-tools"
else
  for port in 12300 80 443; do
    # I 點定案：三埠照正式同構「全介面」發佈，任何介面上的監聽都會擋住 up
    #（不再有 --bind-ip 的「其他位址不影響」分類）
    hit=$(printf '%s\n' "$LISTEN_LOCALS" | grep -E ":${port}\$" || true)
    if [ -z "$hit" ]; then
      item_ok "6. 埠 $port 未被佔用"
    elif docker ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -qE "^nginxwebui[^ ]* .*$port->"; then
      item_ok "6. 埠 $port 被本堆疊的容器使用" "已部署過（可重跑）"
    else
      item_fail "6. 埠 $port 未被佔用" "已被佔用：$(printf '%s' "$hit" | head -1)"
    fi
  done
fi

# ---- [7] 與 VIP 同網段 / --iface ----
if [ -z "$VIP" ]; then
  item_skip "7. 有 --vip 同網段的網卡" "未提供 --vip"
elif ! is_ipv4 "$VIP"; then
  item_skip "7. 有 --vip 同網段的網卡" "--vip 不是 IPv4，先修第 2 項"
elif [ -z "$IF_LINES" ]; then
  item_fail "7. 有 --vip 同網段的網卡" "列不出網卡（沒有 ip 指令或執行失敗），請先安裝 iproute2"
else
  bad_list=""
  found_nic=""
  while read -r nic n_addr n_prefix; do
    [ -n "$nic" ] || continue
    if [ "$n_addr" = "$VIP" ]; then
      bad_list="$bad_list ${n_addr}（${nic}）"
      continue
    fi
    if [ -z "$found_nic" ] && prefix_contains "$n_addr" "$n_prefix" "$VIP"; then
      found_nic="$n_addr/${n_prefix}（${nic}）"
    fi
  done <<EOF
$IF_LINES
EOF
  if [ -n "$bad_list" ]; then
    item_fail "7. 有 --vip 同網段的網卡" "VIP 已在這台網卡上：${bad_list}（VIP 不能是任何一台自己的位址）"
  elif [ -n "$found_nic" ]; then
    item_ok "7. 有 --vip 同網段的網卡" "$found_nic"
  else
    item_fail "7. 有 --vip 同網段的網卡" "沒有一張網卡與 $VIP 同網段（兩台與 VIP 都要同網段）"
  fi
  # --self 要落在某張與 VIP 同網段的網卡上（對應啟用前檢查 nicFor 的 expectIp）
  if [ -n "$SELF" ] && is_ipv4 "$SELF"; then
    self_nic=""
    while read -r nic n_addr n_prefix; do
      [ -n "$nic" ] || continue
      if [ -z "$self_nic" ] && [ "$n_addr" = "$SELF" ] && prefix_contains "$n_addr" "$n_prefix" "$VIP"; then
        self_nic="$n_addr/${n_prefix}（${nic}）"
      fi
    done <<EOF
$IF_LINES
EOF
    if [ -n "$self_nic" ]; then
      item_ok "7. --self 在與 VIP 同網段的網卡上" "$self_nic"
    else
      item_fail "7. --self 在與 VIP 同網段的網卡上" \
        "$SELF 不在任何與 $VIP 同網段的網卡上（畫面登記的位址要能掛 VIP）"
    fi
  fi
  # --iface：指定的網卡存在、帶著 --self、與 --vip 同網段
  if [ -n "$IFACE" ]; then
    iface_line=""
    while read -r nic n_addr n_prefix; do
      [ -n "$nic" ] || continue
      if [ -z "$iface_line" ] && [ "$nic" = "$IFACE" ]; then
        iface_line="$n_addr/$n_prefix"
      fi
    done <<EOF
$IF_LINES
EOF
    if [ -z "$iface_line" ]; then
      item_fail "7. --iface $IFACE" "這台沒有這張網卡"
    else
      iface_ok=1
      iface_note="$IFACE = $iface_line"
      addr=${iface_line%/*}; prefix=${iface_line#*/}
      prefix_contains "$addr" "$prefix" "$VIP" || { iface_ok=0; iface_note="${iface_note}，與 VIP $VIP 不同網段"; }
      if [ -n "$SELF" ] && [ "$addr" != "$SELF" ]; then
        iface_ok=0
        iface_note="${iface_note}，不帶 --self $SELF"
      fi
      if [ "$iface_ok" = 1 ]; then
        item_ok "7. --iface $IFACE" "$iface_note"
      else
        item_fail "7. --iface $IFACE" "$iface_note"
      fi
    fi
  fi
fi

# ---- [8] VIP 尚未被使用 ----
if [ -z "$VIP" ]; then
  item_skip "8. --vip 目前沒人使用" "未提供 --vip"
elif ! is_ipv4 "$VIP"; then
  item_skip "8. --vip 目前沒人使用" "--vip 不是 IPv4，先修第 2 項"
else
  ping_reachable "$VIP"
  probe=$?
  if [ "$probe" = 2 ]; then
    item_fail "8. --vip 目前沒人使用" "沒有 ping 可探測，請先安裝 iputils-ping"
  elif [ "$probe" = 0 ]; then
    item_fail "8. --vip 目前沒人使用" \
      "$VIP 有回應，已經有人持有（若主備已啟用，請先在畫面停用再重新部署）"
  else
    item_ok "8. --vip 目前沒人使用" "$VIP 沒有回應"
  fi
fi

# ---- [9] 對端可達 ----
if [ -z "$PEER" ]; then
  item_skip "9. --peer 連得上" "未提供 --peer"
elif ! is_ipv4 "$PEER"; then
  item_skip "9. --peer 連得上" "--peer 不是 IPv4，先修第 2 項"
else
  ping_reachable "$PEER"
  probe=$?
  if [ "$probe" = 2 ]; then
    item_fail "9. --peer 連得上" "沒有 ping 可探測，請先安裝 iputils-ping"
  elif [ "$probe" = 0 ]; then
    item_ok "9. --peer 連得上" "${PEER}（兩台間 VRRP 只能靠部署後第一次 VIP 切換實證，本項不測 VRRP）"
  else
    item_fail "9. --peer 連得上" "$PEER 沒有回應（兩台間的連線與 VRRP 都靠這組位址）"
  fi
fi

# ---- [10] 防火牆提示 ----
fw_note="兩台之間要放行：VRRP（protocol 112）、ICMP、12300/80/443"
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state 2>/dev/null | grep -q running; then
  item_warn "10. 防火牆（firewalld 在跑）" "$fw_note"
elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
  item_warn "10. 防火牆（ufw 在跑）" "$fw_note"
elif command -v ufw >/dev/null 2>&1 && ! ufw status >/dev/null 2>&1; then
  item_warn "10. 防火牆" "ufw 存在但這個使用者查不到狀態（要 root）；$fw_note"
else
  item_ok "10. 防火牆" "沒偵測到 firewalld/ufw；若有自訂 iptables/nftables 規則，請自行確認：$fw_note"
fi

# ---- [11] 時鐘與主機名 ----
if [ -n "$REF_TIME" ]; then
  case "$EPOCH_MS" in
    *[!0-9]*|'')
      item_fail "11. 時鐘" "這台取不到現在時間（date +%s%3N 失敗）"
      ;;
    *)
      skew=$((EPOCH_MS - REF_TIME))
      [ "$skew" -lt 0 ] && skew=$((-skew))
      if [ "$skew" -lt 30000 ]; then
        item_ok "11. 時鐘" "與執行端差 ${skew}ms（<30000ms）"
      else
        item_fail "11. 時鐘" "與執行端差 ${skew}ms（需 <30000ms；兩台都要對時）"
      fi
      ;;
  esac
else
  item_skip "11. 時鐘" "未提供 --ref-time（結尾會印 EPOCH_MS=，執行端可比對兩台）"
fi
if [ -n "$PEER_HOSTNAME" ]; then
  if [ "$(printf '%s' "$MY_HOSTNAME" | tr 'A-Z' 'a-z')" = "$(printf '%s' "$PEER_HOSTNAME" | tr 'A-Z' 'a-z')" ]; then
    item_fail "11. 主機名" "兩台主機名相同：${MY_HOSTNAME}（整合測試會誤判節點，請改主機名）"
  else
    item_ok "11. 主機名" "${MY_HOSTNAME}（對端 ${PEER_HOSTNAME}）"
  fi
else
  item_skip "11. 主機名" "未提供 --peer-hostname（結尾會印 HOSTNAME=，執行端可比對兩台）"
fi

# ---- [12] 映像（已在這台上才檢查；不連 registry）----
case "$host_arch" in
  x86_64) arch_norm=amd64 ;;
  aarch64) arch_norm=arm64 ;;
  *) arch_norm=$host_arch ;;
esac
first_image=""
for img in $IMAGES; do
  [ -n "$img" ] || continue
  [ -z "$first_image" ] && first_image=$img
  if docker image inspect "$img" >/dev/null 2>&1; then
    img_arch=$(docker image inspect --format '{{.Architecture}}' "$img" 2>/dev/null || true)
    item_ok "12. 映像 $img" "已在本機（架構 ${img_arch:-?}）"
    case "$img_arch" in
      "$arch_norm") : ;;
      "") : ;;
      *) item_fail "12. 映像 $img 架構" "映像是 ${img_arch}，主機是 ${host_arch}，跑不起來" ;;
    esac
  else
    item_skip "12. 映像 $img" \
      "尚未載入這台；tar 交付流程的身分核對（SHA-256／image ID／digest）由 deploy.sh load 段負責"
  fi
done
if [ -z "$IMAGES" ]; then
  item_skip "12. 映像" "未提供 --image"
fi

# host 階段的模組檢查：映像已在這台上才做（--network none、--rm，不碰主機網路）
if [ -n "$first_image" ] && docker image inspect "$first_image" >/dev/null 2>&1; then
  mod_out=$(docker run --rm --pull=never --network none --entrypoint sh "$first_image" -c '
    nginx -V 2>&1
    echo ===MODULES===
    ls -1 /usr/lib/nginx/modules/*.so 2>/dev/null
    ls -1 /etc/nginx/modules/*.so 2>/dev/null
    echo ===KEEPALIVED===
    keepalived --version 2>&1
    echo ===TOOLS===
    echo ip=$(command -v ip)
    echo arping=$(command -v arping)' 2>&1 || true)
  for pair in "nginx 本體:nginx version" "stream 模組:ngx_stream_module.so" \
              "lua 模組:ngx_http_lua_module.so" "keepalived:Keepalived" "ip 指令:^ip=/." "arping 指令:^arping=/."; do
    label=${pair%%:*}; marker=${pair#*:}
    # marker 是 regex（^ip=/. 這類帶錨點的形式），用 grep -E——字面 grep 會把元字元當
    # 一般字元，有效映像反而恆 FAIL 第 12 項
    if printf '%s\n' "$mod_out" | grep -Eq -- "$marker"; then
      item_ok "12. 映像內 $label"
    else
      item_fail "12. 映像內 $label" "$first_image 裡找不到（映像 ref 指錯？）"
    fi
  done
elif [ -n "$first_image" ]; then
  item_skip "12. 映像內模組" "映像尚未載入，部署後跑 --phase post 會在容器裡驗"
fi

# ---- [13] 磁碟空間 ----
root_dir=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)
[ -n "$root_dir" ] || root_dir=/var/lib/docker
avail_mb=$(df -m "$root_dir" 2>/dev/null | awk 'NR == 2 { print $4 }')
if [ -z "$avail_mb" ]; then
  item_fail "13. 磁碟空間" "查不到 $root_dir 的可用空間"
elif [ "$avail_mb" -ge "$MIN_FREE_MB" ]; then
  item_ok "13. 磁碟空間" "$root_dir 可用 ${avail_mb} MB（下限 ${MIN_FREE_MB} MB）"
else
  item_fail "13. 磁碟空間" "$root_dir 只剩 ${avail_mb} MB，低於下限 ${MIN_FREE_MB} MB"
fi

fi
# ==================== end host 階段 ====================

# ==================== post 階段 ====================
NGINX_VERSION_LINE=""
MODULES_SHA=""
MODULES_COUNT=""
MODULES_TEXT=""

if [ "$PHASE" = post ] || [ "$PHASE" = all ]; then

APP_C=nginxwebui
PG_C=nginxwebui-postgres
KA_C=nginxwebui-keepalived

# ---- [P1] 三個容器存在、running、healthy（剛部署最多等 60 秒）----
# 狀態三欄：running 狀態、Health.Status（無 healthcheck＝none）、容器是否定義 healthcheck
p1_state() {
  docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{if .Config.Healthcheck}}hc{{else}}no-hc{{end}}' "$1" 2>/dev/null || true
}
wait_healthy() {
  name=$1
  i=0
  while [ "$i" -lt 30 ]; do
    st=$(p1_state "$name")
    set -- $st
    # 有 healthcheck 的容器必須等到 healthy；running+none+hc 定義了 healthcheck 卻沒狀態＝異常，不當通過
    if [ "$1" = "running" ] && [ "$2" = "healthy" ]; then
      return 0
    fi
    if [ "$1" = "running" ] && [ "$2" = "none" ] && [ "$3" = "no-hc" ]; then
      return 0
    fi
    i=$((i + 1))
    [ "$i" -lt 30 ] && sleep 2
  done
  return 1
}
for name in "$APP_C" "$PG_C" "$KA_C"; do
  st=$(p1_state "$name")
  hint=""
  [ "$name" = "$KA_C" ] && hint="（keepalived 不帶 ha profile 也要起來；E-1004 前的 compose 要設 COMPOSE_PROFILES=ha）"
  set -- $st
  case "$st" in
    "running healthy hc"|"running healthy no-hc")
      item_ok "P1. 容器 $name" "running healthy"
      ;;
    "running none no-hc")
      item_ok "P1. 容器 $name" "running（容器沒定義 healthcheck，健康未測——依 compose 定義）"
      ;;
    "running none hc")
      item_fail "P1. 容器 $name" "running 但 health 一直沒有狀態（定義了 healthcheck 卻是 none）"
      ;;
    "running starting hc"|"running "*)
      wait_healthy "$name"
      if [ $? = 0 ]; then
        item_ok "P1. 容器 $name" "running（等了最多 60 秒後 healthy）"
      else
        item_fail "P1. 容器 $name" "running 但 health 一直不是 healthy：$(docker inspect --format '{{.State.Health.Status}}' "$name" 2>/dev/null)"
      fi
      ;;
    *)
      item_fail "P1. 容器 $name" "不存在或沒在跑：${st}${hint:+$hint}"
      ;;
  esac
done

# ---- [P2] nginx 模組（nginxwebui 容器內）----
if docker inspect "$APP_C" >/dev/null 2>&1; then
  v_rc=0
  v_out=$(docker exec "$APP_C" nginx -V 2>&1) || v_rc=$?
  v_line=$(printf '%s\n' "$v_out" | sed -n 's/^nginx version: .*$/&/p' | head -1)
  NGINX_VERSION_LINE=$v_line
  if [ "$v_rc" = 0 ] && [ -n "$v_line" ]; then
    item_ok "P2. nginx -V" "${v_line}（exit 0）"
  elif [ "$v_rc" != 0 ]; then
    item_fail "P2. nginx -V" "exit ${v_rc}（$(printf '%s' "$v_out" | head -1)）"
    NGINX_VERSION_LINE=""
  else
    item_fail "P2. nginx -V" "exit 0 但沒有版本字串"
    NGINX_VERSION_LINE=""
  fi
  mod_list=$(docker exec "$APP_C" sh -c 'ls -1 /usr/lib/nginx/modules/*.so 2>/dev/null; ls -1 /etc/nginx/modules/*.so 2>/dev/null' 2>/dev/null \
    | sed 's|.*/||' | awk 'NF' | sort -u || true)
  MODULES_COUNT=$(printf '%s\n' "$mod_list" | awk 'NF' | wc -l | tr -d ' ')
  MODULES_TEXT=$(printf '%s\n' "$mod_list" | awk 'NF' | tr '\n' ' ')
  MODULES_SHA=$(printf '%s\n' "$mod_list" | sha256sum | awk '{print $1}')
  if [ "${MODULES_COUNT:-0}" -ge 20 ]; then
    item_ok "P2. 動態模組數量" "${MODULES_COUNT} 個（≥20）"
  else
    item_fail "P2. 動態模組數量" "只有 ${MODULES_COUNT} 個（需 ≥20）"
  fi
  # 模組清單＝基準檔逐檔比對（完整檔名；不再用短 token——「vts」對不上實際檔名
  # ngx_http_vhost_traffic_status_module.so 這類縮寫會假 FAIL／假 PASS）
  if [ -f "$BASELINE" ]; then
    base_mods=$(grep -oE '"[A-Za-z0-9_.-]+\.so"[[:space:]]*:' "$BASELINE" 2>/dev/null \
      | sed 's/^[^"]*"//; s/"[[:space:]]*:$//' | sort -u)
    base_n=$(printf '%s\n' "$base_mods" | awk 'NF' | wc -l | tr -d ' ')
    if [ "${base_n:-0}" -ge 20 ]; then
      missing_mods=""; extra_mods=""
      for bm in $base_mods; do
        printf '%s\n' "$mod_list" | grep -qxF "$bm" || missing_mods="$missing_mods $bm"
      done
      for am in $mod_list; do
        printf '%s\n' "$base_mods" | grep -qxF "$am" || extra_mods="$extra_mods $am"
      done
      if [ -z "$missing_mods" ] && [ -z "$extra_mods" ]; then
        item_ok "P2. 模組清單＝基準" "與基準檔完全一致（${base_n} 個 .so 完整檔名逐檔比對，無缺、無額外）"
      else
        [ -n "$missing_mods" ] && item_fail "P2. 模組清單＝基準" "基準有而容器缺（完整檔名）：$missing_mods"
        [ -n "$extra_mods" ] && item_fail "P2. 模組清單＝基準" "容器有而基準沒有（完整檔名）：$extra_mods"
      fi
    else
      item_fail "P2. 模組清單＝基準" "基準檔 $BASELINE 解析不到模組清單（.so 鍵 ${base_n:-0} 個，需 ≥20——檔案格式或路徑對嗎？）"
    fi
  else
    item_fail "P2. 模組清單＝基準" "找不到基準檔 ${BASELINE}（load 段會把 nginx-baseline.json 隨 nodeFiles 送到部署目錄；或用 --baseline 指定路徑）"
  fi
  # 所有模組一起載入的設定檢查（與 Test driver env-check.mjs 同一作法；不碰服務的 nginx.conf）
  docker exec -i "$APP_C" sh -c 'cat > /tmp/e1003-env-check-nginx.conf' <<'CONF' 2>/dev/null || true
include /etc/nginx/modules/*.conf;
events {}
http {}
stream {}
CONF
  t_run=$(docker exec "$APP_C" sh -c 'nginx -t -c /tmp/e1003-env-check-nginx.conf -p /tmp/ 2>&1; echo EXIT=$?; rm -f /tmp/e1003-env-check-nginx.conf' 2>&1 || true)
  t_exit=$(printf '%s\n' "$t_run" | sed -n 's/^EXIT=//p' | tail -1)
  if [ "$t_exit" = "0" ]; then
    item_ok "P2. nginx -t 載入全部模組" "exit 0（完整輸出：$(printf '%s' "$t_run" | tr '\n' ' ' | cut -c1-120)…）"
  else
    item_fail "P2. nginx -t 載入全部模組" "exit ${t_exit:-?}：$(printf '%s' "$t_run" | head -3 | tr '\n' ' ')"
  fi
else
  item_skip "P2. nginx 模組" "容器 $APP_C 不存在（先部署）"
fi

# ---- [P3] 發佈埠（I 點定案：三埠照正式同構「全介面」發佈——docker port、docker inspect
#      PortBindings、主機監聽三方都必須全介面；出現特定位址綁定＝偏離（試車與正式的
#      差別只有 DOCKER-USER 來源限制鏈，不在 ports）----
if docker inspect "$APP_C" >/dev/null 2>&1; then
  mapped=$(docker port "$APP_C" 2>/dev/null || true)
  pb=$(docker inspect --format '{{range $k, $v := .HostConfig.PortBindings}}{{$k}}={{json $v}}
{{end}}' "$APP_C" 2>/dev/null || true)
  # 全域（up 段同款）：docker port 的行必須全屬三 target 的全介面（0.0.0.0 與 [::] 兩行
  # 都算正常，所以不驗總行數，只驗「沒有行落在三 target 全介面之外」）；PortBindings
  # 非空行數必須恰 3（多一個 key＝偷開）
  pb_total=$(printf '%s\n' "$pb" | grep -c .)
  extra_map=$(printf '%s\n' "$mapped" | grep -vE "^(8080|80|443)/tcp -> (0\.0\.0\.0|\[::\]):(12300|80|443)\$" || true)
  if [ "$pb_total" = 3 ] && [ -z "$extra_map" ]; then
    item_ok "P3. 發佈埠總數" "docker port 全部行都屬 8080→12300、443、80 的全介面發佈；PortBindings 恰 3 個 target，無其他發佈"
  else
    item_fail "P3. 發佈埠總數" "PortBindings 非空 ${pb_total} 行（應恰 3）；額外發佈：$(printf '%s' "$extra_map" | tr '\n' ' ')"
  fi
  for port in 12300 443 80; do
    case "$port" in
      12300) tgt=8080 ;;
      443) tgt=443 ;;
      80) tgt=80 ;;
    esac
    # docker port：該 target 的行必須非空且全部落在全介面（0.0.0.0／[::]）；特定位址＝偏離
    plines=$(printf '%s\n' "$mapped" | grep -E "^${tgt}/tcp -> " || true)
    pcount=$(printf '%s\n' "$plines" | grep -c .)
    pbad=$(printf '%s\n' "$plines" | grep -vE "^${tgt}/tcp -> (0\.0\.0\.0|\[::\]):${port}\$" || true)
    # PortBindings：該 key 恰一個元素且 HostIp 空（全介面）／HostPort=port
    pbok=0
    printf '%s\n' "$pb" | grep -qxF "${tgt}/tcp=[{\"HostIp\":\"\",\"HostPort\":\"${port}\"}]" && pbok=1
    if [ "${pcount:-0}" -ge 1 ] && [ -z "$pbad" ] && [ "$pbok" = 1 ]; then
      item_ok "P3. 容器發佈埠 $port" "全介面（docker port 與 inspect PortBindings 一致，與正式同構）"
    elif [ "${pcount:-0}" -lt 1 ]; then
      item_fail "P3. 容器發佈埠 $port" "docker port 沒有它：$(printf '%s' "$mapped" | tr '\n' ' ')"
    elif [ -n "$pbad" ]; then
      item_fail "P3. 容器發佈埠 $port" "docker port 出現特定位址綁定（應全介面）：$(printf '%s' "$pbad" | tr '\n' ' ')"
    else
      item_fail "P3. 容器發佈埠 $port" "inspect PortBindings 沒有恰一組 HostIp 空（全介面）／HostPort=${port}：$(printf '%s' "$pb" | tr '\n' ' ')"
    fi
  done
else
  item_skip "P3. 發佈埠" "容器 $APP_C 不存在（先部署）"
fi
if docker inspect "$PG_C" >/dev/null 2>&1; then
  pg_mapped=$(docker port "$PG_C" 2>/dev/null || true)
  if printf '%s\n' "$pg_mapped" | grep -q '5432/tcp'; then
    item_fail "P3. postgres 5432 不發佈" "docker port $PG_C 有 5432"
  else
    item_ok "P3. postgres 5432 不發佈" "沒有對外發佈"
  fi
else
  item_skip "P3. postgres 5432 不發佈" "容器 $PG_C 不存在（先部署）"
fi
POST_LISTEN=""
if command -v ss >/dev/null 2>&1; then
  POST_LISTEN=$(ss -ltn 2>/dev/null | awk '{print $4}' || true)
fi
if [ -z "$POST_LISTEN" ] && command -v netstat >/dev/null 2>&1; then
  POST_LISTEN=$(netstat -ltn 2>/dev/null | awk '{print $4}' || true)
fi
if [ -z "$POST_LISTEN" ]; then
  item_fail "P3. 主機監聽 80/443/12300" "查不到 TCP 監聽（ss/netstat 不可用）"
else
  for port in 12300 443 80; do
    # 主機監聽：該埠至少一條全介面監聽（0.0.0.0／[::]／*＝正式同構）；特定位址＝偏離
    lall=$(printf '%s\n' "$POST_LISTEN" | grep -E ":${port}\$" || true)
    l_wild=$(printf '%s\n' "$lall" | grep -cE "^(0\.0\.0\.0|\[::\]|\*):${port}\$")
    l_bad=$(printf '%s\n' "$lall" | grep -vE "^(0\.0\.0\.0|\[::\]|\*):${port}\$" || true)
    if [ "${l_wild:-0}" -ge 1 ] && [ -z "$l_bad" ]; then
      item_ok "P3. 主機監聽 $port" "全介面（與正式同構）"
    else
      item_fail "P3. 主機監聽 $port" "該埠的監聽不是全介面：$(printf '%s' "$lall" | tr '\n' ' ')（應至少一條 0.0.0.0/\[::\]/\* 且無特定位址）"
    fi
  done
  if printf '%s\n' "$POST_LISTEN" | grep -qE ':5432$'; then
    item_fail "P3. 主機不監聽 5432" "有程式在主機監聽 5432"
  else
    item_ok "P3. 主機不監聽 5432" "沒有監聽"
  fi
fi

# ---- [P3] 來源限制鏈（I 點定案；--restrict-chain＋--tool-image 給了才驗）----
# 這是「試車與正式在埠發佈上的唯一差別」：up 段掛的 DOCKER-USER 鏈（NWU_TSRC_<批次>）
# 必須還在（部署腳本 cleanup 才會收走），且 RETURN 規則計數>0＝限制真的在過濾路徑上
if [ -n "$RESTRICT_CHAIN" ]; then
  if ! docker inspect "$APP_C" >/dev/null 2>&1; then
    item_skip "P3. 來源限制鏈" "容器 $APP_C 不存在（先部署）"
  else
    chain_probe=$(docker run --rm --pull=never --network host --cap-add NET_ADMIN "$TOOL_IMAGE" \
      sh -c "iptables -S $RESTRICT_CHAIN >/dev/null 2>&1 && echo present || echo absent" 2>/dev/null | tr -d '\r\n' || true)
    if [ "$chain_probe" != present ]; then
      item_fail "P3. 來源限制鏈就位" "iptables -S $RESTRICT_CHAIN 失敗（鏈不在——被清掉或 up 沒掛成）"
    else
      item_ok "P3. 來源限制鏈就位" "$RESTRICT_CHAIN 存在（iptables -S exit 0）"
      src_pkts=$(docker run --rm --pull=never --network host --cap-add NET_ADMIN "$TOOL_IMAGE" \
        sh -c "iptables -L $RESTRICT_CHAIN -v -n 2>/dev/null" 2>/dev/null \
        | awk '$1 ~ /^[0-9]+$/ && $3 == "RETURN" { s += $1 } END { print s + 0 }' || true)
      if [ "${src_pkts:-0}" -ge 1 ]; then
        item_ok "P3. 來源限制鏈計數" "RETURN 規則命中 ${src_pkts} 次（允許來源的流量確實經過鏈）"
      else
        item_fail "P3. 來源限制鏈計數" "RETURN 規則計數 0（鏈掛了但沒有命中——up 自驗過後有人清計數？或流量沒走 DOCKER-USER）"
      fi
    fi
  fi
else
  item_skip "P3. 來源限制鏈" "未提供 --restrict-chain（部署腳本提示的 NWU_TSRC_<批次>；給了才驗就位與計數）"
fi

# ---- [P4] 網路與 VIP 未佔用 ----
# 本機管理埠（全介面發佈＝loopback 也通；DOCKER-USER 在 FORWARD 路徑，不擋本機 loopback）
PROBE_IP=127.0.0.1
code=$(http_code "http://$PROBE_IP:12300/adminPage/login")
case "$code" in
  [23][0-9][0-9]) item_ok "P4. 本機 12300 /adminPage/login" "HTTP $code" ;;
  *) item_fail "P4. 本機 12300 /adminPage/login" "沒有 2xx/3xx 回應（狀態碼「${code:-無}」；節點要有 curl）" ;;
esac
# 對端管理埠（兩台互連）
if [ -n "$PEER" ] && is_ipv4 "$PEER"; then
  code=$(http_code "http://$PEER:12300/adminPage/login")
  case "$code" in
    [23][0-9][0-9]) item_ok "P4. 對端 $PEER:12300 有回應" "HTTP ${code}（兩台互連）" ;;
    *) item_fail "P4. 對端 $PEER:12300 有回應" "連不上（兩台互連是主備與同步的基礎）" ;;
  esac
else
  item_skip "P4. 對端 12300" "未提供 --peer"
fi
# VIP 不在網卡上
if [ -n "$VIP" ] && is_ipv4 "$VIP" && [ -n "$IF_LINES" ]; then
  vip_on=""
  while read -r nic n_addr n_prefix; do
    [ -n "$nic" ] || continue
    [ "$n_addr" = "$VIP" ] && vip_on="${n_addr}（${nic}）"
  done <<EOF
$IF_LINES
EOF
  if [ -n "$vip_on" ]; then
    item_fail "P4. --vip 不在網卡上" "已在 ${vip_on}（主備已啟用或殘留；先在畫面停用）"
  else
    item_ok "P4. --vip 不在網卡上" "$VIP 不在任何網卡上"
  fi
fi
# keepalived 容器內 arping 探測 VIP 沒人回（作法與 nwu-keepalived.sh answer_probe 相同）
if [ -n "$VIP" ] && is_ipv4 "$VIP" && [ -n "$IFACE" ] && docker inspect "$KA_C" >/dev/null 2>&1; then
  arp_rc=0
  arp_out=$(docker exec "$KA_C" arping -D -c 3 -w 4 -I "$IFACE" "$VIP" 2>&1) || arp_rc=$?
  got_line=$(printf '%s\n' "$arp_out" | sed -n 's/^Received \([0-9][0-9]*\) response.*/\1/p')
  replies=$(printf '%s\n' "$got_line" | awk '{s+=$1} END {print s+0}')
  if [ -z "$got_line" ]; then
    # 輸出必須真的有「Received N response」行才算探測過——缺二進位、沒權限、介面錯都不得當「0 個回應」
    item_fail "P4. arping 探測 $VIP" "arping 沒有輸出回應統計（exit ${arp_rc}，無法判定）：$(printf '%s' "$arp_out" | head -1)"
  elif [ "$replies" = "0" ]; then
    item_ok "P4. arping 探測 $VIP" "0 個回應（沒有人用；exit ${arp_rc}）"
  else
    item_fail "P4. arping 探測 $VIP" "${replies} 個回應（有人持有；啟用前的檢查會擋）"
  fi
else
  item_skip "P4. arping 探測 --vip" "需要 --vip、--iface 與 $KA_C 容器"
fi
# VIP 的 80/12300 連不上（未啟用主備時不應有人服務）
if [ -n "$VIP" ] && is_ipv4 "$VIP"; then
  for port in 12300 80; do
    code=$(http_code "http://$VIP:$port/" || true)
    case "$code" in
      ""|000) item_ok "P4. --vip:$port 連不上" "沒有人服務（未啟用主備時的預期）" ;;
      *) item_fail "P4. --vip:$port 連不上" "有回應（HTTP ${code}）；VIP 已有人用" ;;
    esac
  done
fi
# keepalived 容器 health
if docker inspect "$KA_C" >/dev/null 2>&1; then
  docker exec "$KA_C" /usr/local/bin/nwu-keepalived.sh health >/dev/null 2>&1
  if [ $? = 0 ]; then
    item_ok "P4. keepalived health" "nwu-keepalived.sh health exit 0（待命中，不持有 VIP）"
  else
    item_fail "P4. keepalived health" "nwu-keepalived.sh health 非 0（launcher 沒在跑或 host.json 過期）"
  fi
else
  item_skip "P4. keepalived health" "容器 $KA_C 不存在（先部署）"
fi

fi
# ==================== end post 階段 ====================

# ---- 摘要 ----
echo "------------------------------------------------------------"
echo "結果：OK $ok_n 項，WARN $warn_n 項，SKIP $skip_n 項，FAIL $fail_n 項"
if [ "$fail_n" -gt 0 ]; then
  echo "缺："
  printf '%s' "$FAIL_LIST"
fi
# 機器可讀行：執行端（Test driver）拿這幾行比對兩台
echo "HOSTNAME=${MY_HOSTNAME}"
echo "EPOCH_MS=${EPOCH_MS}"
[ -n "$NGINX_VERSION_LINE" ] && echo "NGINX_VERSION=${NGINX_VERSION_LINE}"
[ -n "$MODULES_SHA" ] && echo "MODULES_COUNT=${MODULES_COUNT} MODULES_SHA256=${MODULES_SHA}"
[ -n "$RESTRICT_CHAIN" ] && echo "RESTRICT_CHAIN=${RESTRICT_CHAIN}"
if [ "$fail_n" -gt 0 ]; then
  echo "RESULT=FAIL"
  exit 1
fi
echo "RESULT=OK"
exit 0
