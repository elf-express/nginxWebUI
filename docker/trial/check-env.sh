#!/bin/sh
# nginxWebUI E-1003 雙機試車 — 單台環境檢查（Test driver 整合試車的第一步）。
#
# 用途：在「要部署試車堆疊的那一台」上，逐項檢查雙機主備（keepalived + VIP）會用到的條件。
#   只讀：不會改這台任何設定（模組檢查會用 --rm 起一次性容器，用完即刪，不動主機）。
#   缺什麼逐項印出；有任何 [FAIL] 就以 1 結束，全部通過回 0。
#
# 檢查項（依 repo 實況推導：docker/docker-compose.yml、docker/keepalived/nwu-keepalived.sh、
#   HaEnableService.precheck、E-956 的 docker/test/keepalived-failover.sh）：
#   [1]  Linux 與架構 — keepalived 服務用主機網路，只有 Linux 能在網卡上收放 VIP
#   [2]  參數格式 — --vip／--peer／--self 是 IPv4，且 VIP 不得等於任一台位址
#   [3]  docker daemon — 指令存在、daemon 連得上、目前使用者有權（root 或 docker 群組）
#   [4]  docker compose v2 — 部署與健康檢查都靠它
#   [5]  非 rootless docker — rootless 模式下容器拿 NET_ADMIN 也改不了主機網卡，
#        keepalived 無法持有 VIP（compose 需要 cap_add: NET_ADMIN/NET_BROADCAST/NET_RAW）
#   [6]  埠 12300、80、443 — 產品 compose 實際發佈的埠（管理 + nginx 對外）。
#        被本堆疊自己的容器佔用視為「已部署、可重跑」，被別的程式佔用才算缺項
#   [7]  --self 在 --vip 同網段的網卡上 — 對應啟用前檢查第 7 項（兩台都要有同網段網卡，
#        節點登記位址要在那張網卡上）
#   [8]  --vip 沒有人在用 — ping 得到回應、或已在任一台網卡上，就有人持有，啟用一定失敗。
#        啟用當下 app 還會用 arping 做權威檢查（HaEnableService 第 8 項），這裡是先擋明顯衝突
#   [9]  --peer 連得上 — 兩台間的連線與 VRRP 都走這組位址
#   [10] 防火牆提示 — 兩台間要放行 VRRP（protocol 112）、ICMP 與 12300/80/443；
#        有偵測到 firewalld/ufw 時提醒，不擋（規則內容無法從外面判斷）
#   [11] 映像來源可達 — 每個 --image：本機已有、或 registry 拉得到 manifest；架構要與主機相符
#   [12] 映像內含 nginx 模組與 keepalived 工具 — 第一個 --image 已在本機時驗證
#        （nginx -V、stream/lua 模組、keepalived、arping、ip；映像還沒拉下來時略過，
#        deploy.sh 部署時一定會驗）
#   [13] 磁碟空間 — docker 資料根目錄可用空間 ≥ --min-free-mb（預設 5120 MB）
#
# 不檢查 sysctl ip_nonlocal_bind：keepalived 是直接把 VIP 加在網卡上（nwu-keepalived.sh
#   的 supervise/start 流程），repo 沒有任何地方需要 ip_nonlocal_bind，不必設。
#
# 用法（在任一台、任何目錄都能跑；不需要 repo 或 compose 檔）：
#   sh check-env.sh [選項]
#     --vip <IP>         試車 VIP（省略時略過第 7、8 項）
#     --peer <IP>        對端那台的管理 IP（省略時略過第 9 項）
#     --self <IP>        本台的管理 IP，即 ssh 進來用的位址（省略時略過 self 相關檢查）
#     --image <ref>      要部署的映像 ref（可重複多次；deploy.sh 會代為帶上全部映像）
#     --min-free-mb <N>  磁碟可用空間下限，預設 5120
#     --help             用法說明
#
#   兩台試車（由 deploy.sh 代跑，或手動各跑一次）：
#     主機：   sh check-env.sh --vip 192.0.2.100 --peer 192.0.2.12 --self 192.0.2.11 \
#                    --image ghcr.io/elf-express/nginxwebui:5.9.0 --image postgres:18-alpine
#     備機：   sh check-env.sh --vip 192.0.2.100 --peer 192.0.2.11 --self 192.0.2.12 \
#                    --image ghcr.io/elf-express/nginxwebui:5.9.0 --image postgres:18-alpine
#   （192.0.2.x 僅為範例網段）
set -u

VIP=""
PEER=""
SELF=""
IMAGES=""
MIN_FREE_MB=5120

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
    --image)
      need_value "$@"
      IMAGES="$IMAGES $2"
      shift 2 ;;
    --min-free-mb)
      need_value "$@"
      case "$2" in ''|*[!0-9]*) echo "check-env: --min-free-mb 要是數字" >&2; exit 2 ;; esac
      MIN_FREE_MB=$2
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

echo "== nginxWebUI 雙機試車環境檢查 =="
echo "主機：$(hostname 2>/dev/null || echo '?')  $(uname -a 2>/dev/null)"
if [ -n "$VIP" ]; then
  echo "參數：vip=$VIP peer=$PEER self=$SELF image=[$IMAGES ]"
else
  echo "參數：vip=(未提供) peer=$PEER self=$SELF image=[$IMAGES ]"
fi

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
# 只取「本機位址」欄（ss/netstat 的第 4 欄，格式 a.b.c.d:port），才不會把對端連線誤判成佔用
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

# ---- 網卡清單（[7][8] 共用；與 nwu-keepalived.sh 的 write_host 同一個來源指令與欄位）----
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

# ---- [7] 與 VIP 同網段 ----
if [ -z "$VIP" ]; then
  item_skip "7. 有 --vip 同網段的網卡" "未提供 --vip"
elif [ "$arg_bad" = 1 ] && ! is_ipv4 "$VIP"; then
  item_skip "7. 有 --vip 同網段的網卡" "--vip 不是 IPv4，先修第 2 項"
elif [ -z "$IF_LINES" ]; then
  item_fail "7. 有 --vip 同網段的網卡" "列不出網卡（沒有 ip 指令或執行失敗），請先安裝 iproute2"
else
  vip_on_nic=""
  found_nic=""
  bad_list=""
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
    item_ok "9. --peer 連得上" "$PEER"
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

# ---- [11] 映像來源可達、[12] 映像內模組 ----
case "$host_arch" in
  x86_64) arch_norm=amd64 ;;
  aarch64) arch_norm=arm64 ;;
  *) arch_norm=$host_arch ;;
esac
first_image=""
for img in $IMAGES; do
  [ -n "$img" ] || continue
  [ -z "$first_image" ] && first_image=$img
  img_arch=""
  if docker image inspect "$img" >/dev/null 2>&1; then
    img_arch=$(docker image inspect --format '{{.Architecture}}' "$img" 2>/dev/null || true)
    item_ok "11. 映像 $img" "已在本機（架構 ${img_arch:-?}）"
  elif docker manifest inspect "$img" >/dev/null 2>&1; then
    # verbose 清單會列出每個架構：有本機架構就過；有清單但沒有本機架構才擋；讀不到清單只提醒
    arch_list=$(docker manifest inspect --verbose "$img" 2>/dev/null || true)
    if printf '%s' "$arch_list" | grep -Eqi "\"architecture\": *\"${arch_norm}\""; then
      item_ok "11. 映像 $img" "registry 可達（清單含本機架構 ${arch_norm}）"
    elif printf '%s' "$arch_list" | grep -qi '"architecture"'; then
      item_fail "11. 映像 $img 架構" "registry 清單裡沒有 ${arch_norm}，主機是 ${host_arch}，跑不起來"
    else
      item_ok "11. 映像 $img" "registry 可達（讀不到架構清單，架構留給部署時驗證）"
    fi
  else
    item_fail "11. 映像 $img" "本機沒有、registry 也拉不到 manifest（ref 打錯、離線、或沒登入）"
  fi
done
if [ -z "$IMAGES" ]; then
  item_skip "11. 映像來源可達" "未提供 --image"
fi

if [ -n "$first_image" ] && docker image inspect "$first_image" >/dev/null 2>&1; then
  mod_out=$(docker run --rm --entrypoint sh "$first_image" -c '
    nginx -V 2>&1
    echo ===MODULES===
    ls /usr/lib/nginx/modules 2>&1
    echo ===KEEPALIVED===
    keepalived --version 2>&1
    echo ===TOOLS===
    echo ip=$(command -v ip)
    echo arping=$(command -v arping)' 2>&1 || true)
  for pair in "nginx 本體:nginx version" "stream 模組:ngx_stream_module.so" \
              "lua 模組:ngx_http_lua_module.so" "keepalived:Keepalived" "ip 指令:^ip=/." "arping 指令:^arping=/."; do
    label=${pair%%:*}; marker=${pair#*:}
    if printf '%s\n' "$mod_out" | grep -q -- "$marker"; then
      item_ok "12. 映像內 $label"
    else
      item_fail "12. 映像內 $label" "$first_image 裡找不到（映像 ref 指錯？）"
    fi
  done
elif [ -n "$first_image" ]; then
  item_skip "12. 映像內 nginx/keepalived 模組" "$first_image 尚未在本機，部署（pull）時 deploy.sh 會驗證"
elif [ -z "$IMAGES" ]; then
  item_skip "12. 映像內 nginx/keepalived 模組" "未提供 --image"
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

# ---- 摘要 ----
echo "------------------------------------------------------------"
echo "結果：OK $ok_n 項，WARN $warn_n 項，SKIP $skip_n 項，FAIL $fail_n 項"
if [ "$fail_n" -gt 0 ]; then
  echo "缺："
  printf '%s' "$FAIL_LIST"
  exit 1
fi
echo "這台的試車環境就緒。"
exit 0
