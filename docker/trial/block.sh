#!/bin/sh
# nginxWebUI E-1003 雙機試車 — 切換測試用「擋 VRRP／測試埠」腳本（block）。
# 【只供 Dispatcher 放行的整組試車時段使用；解除用同目錄的 unblock.sh】
#
# 用途：在指定主機上，用「短命輔助容器」（docker run --network host --cap-add NET_ADMIN、
#   指定的工具映像 --tool-image，內含 iptables）擋住「這台 ↔ 對端」之間的
#   VRRP（IP protocol 112）與指定的測試埠，模擬兩台斷線，測主備切換；
#   到時自動復原（預設 5 分鐘，--minutes 可設、上限 15 分鐘）。計時器在主機上的
#   容器裡跑，SSH 斷線、控制端中斷，規則照樣自己消失。
#
# 做法與安全邊界：
#   - 在主機上建一條「專屬鏈」（NWU_TRIAL_<批次>），只放兩類規則：對端的
#     VRRP（proto 112）與指定埠（tcp），來源與目的都限定兩台試車主機的位址。
#   - 掛鉤點三個，各掛一條「自有 jump 規則」，都是本腳本自己加、自己刪，
#     不動任何既有規則：
#       • INPUT：VRRP 是 host 網路的 keepalived 收的，走主機 INPUT 路徑
#         （入站心跳：-s 對端 proto 112）。
#       • OUTPUT：keepalived 送出的心跳走主機 OUTPUT 路徑（出站：-d 對端
#         proto 112）——只掛 INPUT 擋不住本機送出的心跳，測不出主機斷線。
#       • DOCKER-USER：容器發佈埠（80/443/12300）的轉發流量照 Docker 官方文件
#         從 FORWARD → DOCKER-USER 走（docs.docker.com/engine/network/firewall-iptables，
#         官方建議把使用者規則插在 DOCKER-USER 開頭）。
#   - 入站發佈埠的比對用 conntrack 原始目的埠（-m conntrack --ctorigdstport）：
#     DOCKER-USER 在 DNAT 之後，封包的 --dport 已被改寫成容器埠（8080），
#     --dport 12300 對不上（同閘道 PR 已用過的做法）。
#   - 不碰 22 埠與其他管理連線：--ports 帶 22 直接拒絕；從控制端（Mac）來的
#     SSH 來源不是兩台之一，不會被這些規則影響。
#   - 順序：計時器容器「先就位」再套規則——起不來就乾淨退出（規則未套、
#     無殘留）；套用（set -e）途中任一條失敗，當場以同一組清規則回復已套
#     部分、停掉計時器再退出，不留半套規則。
#   - 可重跑：block 再跑一次會先停掉上一輪計時器、清乾淨殘留再重新套用
#     （並重設計時器）。
#   - 每次套用與移除（含自動復原、套用失敗回復）都把時間與內容寫進主機上的
#     紀錄檔（--log），Test driver 貼進試車證據。unblock 冪等：沒有規則時也成功。
#   - --dry-run 只印將要下的規則與紀錄行，不套用、不起容器、不 ssh。
#   - 防誤連（與 deploy.sh 同一守衛）：--host／--peer 非 TEST-NET/loopback 時，
#     參數解析層直接 exit 2（不發任何 ssh；--dry-run 也先驗）；Dispatcher 放行的
#     試車時段才以 TRIAL_ALLOW_REAL_NODES=1 執行。
#
# 工具映像（交付需求）：兩台沒有 iptables 套件，主映像（alpine 基底）的 Dockerfile
#   也不含 iptables，所以 --tool-image 必填——建置端需隨映像 tar 一起交付一個
#   含 iptables 的小工具映像（ref 依交付 manifest，兩台先 docker load）。
#
# 用法（從控制端執行；預設不指向任何主機，位址與埠全部參數帶入）：
#   sh block.sh [選項]
#     --host <ssh目標>     要套用的主機（例 <ssh使用者>@<備機IP>）
#     --peer <IP>          對端那台（規則只擋「這台 ↔ 對端」之間）
#     --ports <清單>      要擋的測試埠（空白或逗號分隔；不可含 22；可省略＝只擋 VRRP）
#     --minutes <N>        自動復原時間，預設 5、上限 15（1～15 的十進位整數）
#     --batch <標記>       批次（鏈名與容器名帶它），預設 e1003；鏈名上限 28 字
#     --log <路徑>         主機上的紀錄檔（$HOME 相對或絕對路徑；
#                          預設 e1003-trial/block-<批次>.log）
#     --tool-image <ref>   含 iptables 的工具映像（必填）
#     --tool-image-id <id> 工具映像身分（必填；交付 manifest images[] tool 角色的 image_id，
#                          同 .env 的 TRIAL_TOOL_IMAGE_ID）。阻斷前在台上驗映像 .Id 與它相同，
#                          不符即拒絕套用任何規則（防 tag 被換掉）
#     --dry-run            只印不套用
#     --help               用法說明
#
# 範例（在備機上擋主機的 VRRP 與管理埠，5 分鐘自動復原；位址照試車環境的實際值帶入）：
#   sh block.sh --host <ssh使用者>@<備機IP> --peer <主機IP> --ports 12300 \
#       --tool-image <建置端交付的工具映像 ref> --tool-image-id <manifest tool 角色的 image_id>
#   sh block.sh --host <ssh使用者>@<備機IP> --peer <主機IP> --ports 12300 \
#       --tool-image <工具映像 ref> --tool-image-id <id> --dry-run
set -u

HOST_TARGET=""
PEER=""
PORTS=""
MINUTES=5
BATCH="e1003"
LOG=""
TOOL_IMAGE=""
TOOL_IMAGE_ID=""
DRY_RUN=0

usage() {
  sed -n '2,/^set -u$/p' "$0" | sed '1d;$d;s/^#\{1\} \{0,1\}//'
}

need_value() {
  [ "$#" -ge 2 ] && [ -n "$2" ] && return 0
  echo "block: $1 缺參數值" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --host) need_value "$@"; HOST_TARGET=$2; shift 2 ;;
    --peer) need_value "$@"; PEER=$2; shift 2 ;;
    --ports) need_value "$@"; PORTS=$2; shift 2 ;;
    --minutes)
      need_value "$@"
      # 1～15 的十進位整數：用 case 擋（08、0、16、abc、超大數都不會進到 [ ]——
      # [ ] 對前導零／溢位數字回傳「假」，舊寫法反而放行）
      case "$2" in
        [1-9]|1[0-5]) ;;
        *) echo "block: --minutes 要是 1～15 的十進位整數（預設 5，上限 15；不可前導 0、0 或非數字）" >&2; exit 2 ;;
      esac
      MINUTES=$2
      shift 2 ;;
    --batch) need_value "$@"; BATCH=$2; shift 2 ;;
    --log) need_value "$@"; LOG=$2; shift 2 ;;
    --tool-image) need_value "$@"; TOOL_IMAGE=$2; shift 2 ;;
    --tool-image-id) need_value "$@"; TOOL_IMAGE_ID=$2; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "block: 未知參數 $1（--help 看用法）" >&2; exit 2 ;;
  esac
done

[ -n "$HOST_TARGET" ] || { echo "block: --host 必填（要套用的主機）" >&2; exit 2; }
[ -n "$PEER" ] || { echo "block: --peer 必填（對端那台）" >&2; exit 2; }
[ -n "$TOOL_IMAGE" ] || { echo "block: --tool-image 必填（含 iptables 的工具映像，ref 依建置端交付）" >&2; exit 2; }
[ -n "$TOOL_IMAGE_ID" ] || { echo "block: --tool-image-id 必填（交付 manifest images[] tool 角色的 image_id，同 .env 的 TRIAL_TOOL_IMAGE_ID；阻斷前會在台上驗映像 .Id 與它相同才套用）" >&2; exit 2; }

# 值會被嵌進送給遠端 sh 的指令裡，先驗成白名單字元（英數、@ . , : / _ - 與空白）之外全部擋下
check_safe() {
  [ -n "$2" ] || return 0
  if ! printf '%s' "$2" | grep -qE '^[A-Za-z0-9@.,/:_ -]*$'; then
    echo "block: $1 含不允許的字元（只能英數、@ . , : / _ - 與空白）：$2" >&2
    exit 2
  fi
}
for pair in "host:$HOST_TARGET" "peer:$PEER" "ports:$PORTS" "batch:$BATCH" "log:$LOG" "tool-image:$TOOL_IMAGE" "tool-image-id:$TOOL_IMAGE_ID"; do
  check_safe "${pair%%:*}" "${pair#*:}"
done

# 埠：正規化、驗範圍、拒絕 22
PORT_LIST=""
for p in $(printf '%s' "$PORTS" | tr ',' ' '); do
  case "$p" in ''|*[!0-9]*) echo "block: --ports 含非數字「${p}」" >&2; exit 2 ;; esac
  [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || { echo "block: 埠 $p 超出範圍" >&2; exit 2; }
  [ "$p" = 22 ] && { echo "block: 不可擋 22（SSH 管理連線）" >&2; exit 2; }
  PORT_LIST="$PORT_LIST $p"
done

# 鏈名與容器名（批次標記正規化；鏈名 iptables 慣例大寫，長度上限擋在前面）
CHAIN="NWU_TRIAL_$(printf '%s' "$BATCH" | tr -c 'A-Za-z0-9' '_' | tr 'a-z' 'A-Z')"
CONT_NAME="nwu-trial-block-$(printf '%s' "$BATCH" | tr -c 'A-Za-z0-9_.-' '-' | tr 'A-Z' 'a-z')"
[ -n "$LOG" ] || LOG="e1003-trial/block-${BATCH}.log"
SECONDS_TOTAL=$((MINUTES * 60))
if [ "${#CHAIN}" -gt 28 ]; then
  echo "block: 批次 ${BATCH} 產生的鏈名 ${CHAIN} 超過 28 字（iptables 鏈名上限），換短一點的 --batch" >&2
  exit 2
fi

# ---- 防誤連（與 deploy.sh:260–281 同一守衛）：--host／--peer 不是 TEST-NET/loopback
#      位址時，必須明確 TRIAL_ALLOW_REAL_NODES=1 才連——在參數解析層直接擋，
#      不發起任何 ssh；--dry-run 也先驗（演練版面同樣不得對真實位址出現）。----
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
  for t in "$HOST_TARGET" "$PEER"; do
    [ -n "$t" ] || continue
    [ "$t" = "-" ] && continue
    # 與 deploy.sh 的 host_of／OpenSSH 的 strrchr 一致取「最後一個 @」之後：
    # ssh 以最後一個 @ 切使用者與主機，取第一個 @ 會讓 x@192.0.2.5@192.168.25.153
    # 這種輸入以 192.168.25.153 為實際目標卻騙過守衛
    th=${t##*@}
    if ! is_testnet_ip "$th"; then
      echo "block: 拒絕執行——目標 ${t} 不是 TEST-NET/loopback 位址而未設 TRIAL_ALLOW_REAL_NODES=1（防誤連真實主機；確認是 Dispatcher 放行的試車時段後，以環境變數 TRIAL_ALLOW_REAL_NODES=1 執行）" >&2
      exit 2
    fi
  done
}
guard_real_nodes

echo "== block：${HOST_TARGET} ↔ ${PEER} 擋 VRRP(proto 112)${PORT_LIST:+ 與埠}${PORT_LIST}，${MINUTES} 分鐘自動復原 =="
echo "鏈：${CHAIN}；計時器容器：${CONT_NAME}；紀錄檔（主機上）：${LOG}"

if [ "$DRY_RUN" = 1 ]; then
  echo "【dry-run：不套用】將在 ${HOST_TARGET} 上依序——"
  echo "  0. 工具映像身分前核：docker image inspect ${TOOL_IMAGE} 的 .Id 必須等於 --tool-image-id（${TOOL_IMAGE_ID}），不符即拒絕套用"
  echo "  1. docker rm -f ${CONT_NAME}（停掉上一輪計時器）"
  echo "  2. 清殘留（冪等，只有真的有殘留才記一筆 REMOVE rerun）："
  echo "     iptables -D INPUT -j ${CHAIN}；-D DOCKER-USER -j ${CHAIN}；-D OUTPUT -j ${CHAIN}（重複刪到沒有，上限 20 次）；"
  echo "     -F ${CHAIN}；-X ${CHAIN}"
  echo "  3. 計時器「先就位」：docker run -d --pull=never --rm --name ${CONT_NAME} --network host --cap-add NET_ADMIN ${TOOL_IMAGE} \\"
  echo "       sh -c '<sleep ${SECONDS_TOTAL}; 清殘留同上；紀錄檔記 REMOVE auto>'（起不來＝乾淨退出，規則未套）"
  echo "  4. 套用（工具容器內逐條執行，set -e：任一條失敗就整段失敗）："
  echo "     iptables -N ${CHAIN}；-F ${CHAIN}；-A ${CHAIN} -p 112 -s ${PEER} -j DROP；-A ${CHAIN} -p 112 -d ${PEER} -j DROP"
  for p in $PORT_LIST; do
    echo "     -A ${CHAIN} -p tcp -s ${PEER} -m conntrack --ctorigdstport $p -j DROP（入站發佈埠：DOCKER-USER 在 DNAT 之後，比對原始目的埠）；"
    echo "     -A ${CHAIN} -p tcp -d ${PEER} --dport $p -j DROP"
  done
  echo "     -I INPUT 1 -j ${CHAIN}（入站 VRRP 走主機 INPUT）；-I DOCKER-USER 1 -j ${CHAIN}（容器發佈埠轉發）；-I OUTPUT 1 -j ${CHAIN}（出站 VRRP 心跳）"
  echo "  5. 套用途中失敗：當場以同一組清規則回復已套部分、停計時器、紀錄檔記 REMOVE rollback，再以非零退出"
  echo "  紀錄檔會記：APPLY（時間、鏈、對端、埠、分鐘）與 REMOVE auto／rerun／rollback（移除時間）"
  echo "  解除：sh unblock.sh --host ${HOST_TARGET} --peer ${PEER} --batch ${BATCH} --log ${LOG} --tool-image ${TOOL_IMAGE}"
  exit 0
fi

# 實作：遠端固定腳本以「單引號 heredoc」送 stdin（本地不展開），參數逐一加單引號組成
# 命令字串（值都過白名單、不含引號），空白與空值才不會被遠端 shell 重切或吞掉。
ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST_TARGET" \
  "sh -s -- '$TOOL_IMAGE' '$TOOL_IMAGE_ID' '$PEER' '$CHAIN' '$CONT_NAME' '$MINUTES' '$SECONDS_TOTAL' '$LOG' '$PORT_LIST'" <<'REMOTE' || exit 1
set -u
TOOL=$1; TOOL_ID=$2; PEER=$3; CHAIN=$4; CONT=$5; MIN=$6; SECS=$7; LOG=$8; PORTS=${9:-}

# 紀錄檔：$HOME 相對或絕對路徑 → 絕對；掛同路徑進容器，容器內用環境變數 BLOCK_LOG 寫
case "$LOG" in
  /*) ABS_PATH=$LOG ;;
  *) ABS_PATH=$HOME/$LOG ;;
esac
LOG_DIR=$(dirname "$ABS_PATH")
mkdir -p "$LOG_DIR" || { echo "block: 建不了紀錄目錄 $LOG_DIR" >&2; exit 1; }

docker image inspect "$TOOL" >/dev/null 2>&1 || {
  echo "block FAILED：這台上沒有工具映像 ${TOOL}（交付需求：建置端隨映像 tar 提供、先 docker load；不 pull）" >&2
  exit 1
}

# 阻斷前身分前核（Dispatcher e62504 裁定 6）：台上 $TOOL 的 .Id 必須與 --tool-image-id 相同
# （來自交付 manifest images[] tool 角色／.env 的 TRIAL_TOOL_IMAGE_ID；tag 被換掉就拒絕套用）。
# 記進紀錄檔當證據；不符不動任何規則、不起任何容器。
got_tid=$(docker image inspect --format '{{.Id}}' "$TOOL" 2>/dev/null || true)
if [ "${got_tid#sha256:}" != "${TOOL_ID#sha256:}" ]; then
  echo "block FAILED：工具映像身分不符，拒絕套用任何規則——--tool-image-id（${TOOL_ID}）≠ 台上 ${TOOL} 的 .Id（${got_tid:-找不到}）" >&2
  echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') TOOL-ID-CHECK host=$(hostname) tool=$TOOL result=REFUSED expected=$TOOL_ID actual='${got_tid:-none}'" >> "$ABS_PATH"
  exit 1
fi
echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') TOOL-ID-CHECK host=$(hostname) tool=$TOOL image_id=$got_tid result=match" >> "$ABS_PATH"

# 共用的「清規則」（在工具容器內跑；-D 故意失敗沒關係：重複刪到沒有為止）
# 三個掛鉤點都清：INPUT（入站 VRRP）、DOCKER-USER（發佈埠轉發）、OUTPUT（出站 VRRP 心跳）
RM_DEL="i=0; while iptables -D INPUT -j $CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done"
RM_DEL="$RM_DEL; i=0; while iptables -D DOCKER-USER -j $CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done"
RM_DEL="$RM_DEL; i=0; while iptables -D OUTPUT -j $CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done"
RM_DEL="$RM_DEL; iptables -F $CHAIN 2>/dev/null; iptables -X $CHAIN 2>/dev/null"
# 清完必須驗證鏈已消失（fail-closed）：`iptables -S` 還查得到＝沒清乾淨，
# exit 9 且不記 REMOVE——紀錄檔只寫「確實清乾淨」的事件，壓規則壓失敗也不會有假復原
RM_VERIFY="iptables -S $CHAIN >/dev/null 2>&1 && { echo cleanup-verify-failed chain-still-present >&2; exit 9; }"
# 重跑前清殘留：只有鏈真的存在才清＋驗證乾淨才記 REMOVE rerun（第一次跑不會多出這一行）
RM_RERUN="iptables -S $CHAIN >/dev/null 2>&1 && { $RM_DEL; $RM_VERIFY; echo \"\$(date -u '+%Y-%m-%dT%H:%M:%SZ') REMOVE rerun host=\$(hostname) chain=$CHAIN peer=$PEER\" >> \"\$BLOCK_LOG\"; } || true"
# 計時器到期：驗證乾淨才記 REMOVE auto；工具映像裡沒有 iptables 時直接失敗、不寫假的復原紀錄
RM_AUTO="command -v iptables >/dev/null 2>&1 || { echo iptables-missing-in-tool-image >&2; exit 9; }; sleep $SECS; $RM_DEL; $RM_VERIFY; echo \"\$(date -u '+%Y-%m-%dT%H:%M:%SZ') REMOVE auto host=\$(hostname) chain=$CHAIN peer=$PEER\" >> \"\$BLOCK_LOG\""
# 套用失敗的當場回復：清已套部分＋驗證乾淨才記 REMOVE rollback（容器由外層再停）
RM_ROLLBACK="command -v iptables >/dev/null 2>&1 || { echo iptables-missing-in-tool-image >&2; exit 9; }; iptables -S $CHAIN 2>/dev/null; $RM_DEL; $RM_VERIFY; echo \"\$(date -u '+%Y-%m-%dT%H:%M:%SZ') REMOVE rollback host=\$(hostname) chain=$CHAIN peer=$PEER\" >> \"\$BLOCK_LOG\""

# 套用腳本（set -e：任一條規則下不成，整段失敗；最後印鏈內容當證據＋記 APPLY）
# 入站發佈埠用 conntrack 原始目的埠：DOCKER-USER 在 DNAT 之後，--dport 已被改寫成
# 容器埠（8080），--dport <發佈埠> 對不上（同閘道 PR 的做法）
APPLY_RULES="set -e; iptables -N $CHAIN 2>/dev/null; iptables -F $CHAIN"
APPLY_RULES="$APPLY_RULES; iptables -A $CHAIN -p 112 -s $PEER -j DROP"
APPLY_RULES="$APPLY_RULES; iptables -A $CHAIN -p 112 -d $PEER -j DROP"
for p in $PORTS; do
  APPLY_RULES="$APPLY_RULES; iptables -A $CHAIN -p tcp -s $PEER -m conntrack --ctorigdstport $p -j DROP"
  APPLY_RULES="$APPLY_RULES; iptables -A $CHAIN -p tcp -d $PEER --dport $p -j DROP"
done
APPLY_RULES="$APPLY_RULES; iptables -I INPUT 1 -j $CHAIN"
APPLY_RULES="$APPLY_RULES; iptables -I DOCKER-USER 1 -j $CHAIN"
APPLY_RULES="$APPLY_RULES; iptables -I OUTPUT 1 -j $CHAIN"
APPLY_RULES="$APPLY_RULES; iptables -S $CHAIN"
APPLY_RULES="$APPLY_RULES; echo \"\$(date -u '+%Y-%m-%dT%H:%M:%SZ') APPLY host=\$(hostname) chain=$CHAIN peer=$PEER ports='$PORTS' minutes=$MIN\" >> \"\$BLOCK_LOG\""

# 1. 停掉上一輪計時器（避免它到期把新一輪的規則清掉），再清殘留（可重跑）
docker rm -f "$CONT" >/dev/null 2>&1 || true
docker run --rm --pull=never --network host --cap-add NET_ADMIN -v "$LOG_DIR":"$LOG_DIR" -e BLOCK_LOG="$ABS_PATH" \
  "$TOOL" sh -c "$RM_RERUN" >/dev/null 2>&1 || true

# 2. 計時器「先就位」再套規則：起不來＝規則還沒套、乾淨退出（無殘留）；
#    就位後控制端斷線，規則照樣會在到期時自動消失
if ! docker run -d --pull=never --rm --name "$CONT" --network host --cap-add NET_ADMIN -v "$LOG_DIR":"$LOG_DIR" -e BLOCK_LOG="$ABS_PATH" \
  "$TOOL" sh -c "$RM_AUTO" >/dev/null; then
  docker rm -f "$CONT" >/dev/null 2>&1 || true
  echo "block FAILED：計時器容器沒起來——規則未套用，無殘留，可直接重試" >&2
  exit 1
fi

# 3. 套用（set -e）：途中任一條失敗＝整段失敗——當場回復已套部分、停計時器再退出
if ! docker run --rm --pull=never --network host --cap-add NET_ADMIN -v "$LOG_DIR":"$LOG_DIR" -e BLOCK_LOG="$ABS_PATH" \
  "$TOOL" sh -c "$APPLY_RULES"; then
  echo "block FAILED：套用規則失敗（鏈 ${CHAIN}；上面的容器輸出是原因）——當場回復已套部分" >&2
  if docker run --rm --pull=never --network host --cap-add NET_ADMIN -v "$LOG_DIR":"$LOG_DIR" -e BLOCK_LOG="$ABS_PATH" \
    "$TOOL" sh -c "$RM_ROLLBACK"; then
    docker rm -f "$CONT" >/dev/null 2>&1 || true
    echo "block FAILED：已回復已套部分並停掉計時器（紀錄檔記 REMOVE rollback）" >&2
  else
    docker rm -f "$CONT" >/dev/null 2>&1 || true
    echo "block FAILED：回復容器也跑不動——立即手動跑 unblock.sh 清殘留！" >&2
  fi
  exit 1
fi

echo "block 完成：規則已生效，${MIN} 分鐘後自動復原（計時器容器 ${CONT}）；提早解除跑 unblock.sh。"
echo "紀錄檔（主機上，貼進試車證據）：$ABS_PATH"
REMOTE
