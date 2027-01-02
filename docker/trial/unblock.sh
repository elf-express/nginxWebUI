#!/bin/sh
# nginxWebUI E-1003 雙機試車 — 切換測試用的「解除擋規」腳本（unblock；配對 block.sh）。
# 【只供 Dispatcher 放行的整組試車時段使用】
#
# 用途：把 block.sh 在指定主機上套用的「專屬鏈」（NWU_TRIAL_<批次>）與兩條自有
#   jump 規則（INPUT、DOCKER-USER）移除、停掉自動復原計時器容器。冪等：鏈不存在
#   （從沒套用、或自動復原已經跑完）也照樣成功。移除前後都把事實寫進主機上的
#   紀錄檔（--log，與 block.sh 同一份），Test driver 貼進試車證據。
#
# 參數與 block.sh 相同（--ports／--minutes 接受但用不到：移除以「鏈」為單位、
#   立即生效）；--peer 只用於紀錄行，沒帶就記 peer=-。
#
# 安全邊界：
#   - 只刪本腳本體系自己的鏈與 jump 規則（INPUT、DOCKER-USER、OUTPUT 三個掛鉤點
#     重複 -D 刪到沒有為止，上限 20 次），不動任何既有規則、不碰 22 埠。
#   - 移除後驗證鏈真的不在；還在就非零結束並印原因（不假裝成功）。
#   - --dry-run 只印將要下的指令與紀錄行，不套用、不 ssh。
#
# 用法（從控制端執行；預設不指向任何主機）：
#   sh unblock.sh [選項]
#     --host <ssh目標>     要解除的主機（例 <ssh使用者>@<備機IP>）
#     --peer <IP>          對端那台（只用於紀錄行）
#     --ports <清單>      接受但用不到（與 block.sh 指令列相容）
#     --minutes <N>        接受但用不到（移除立即生效）
#     --batch <標記>       批次，要與 block.sh 相同（鏈名與容器名帶它），預設 e1003
#     --log <路徑>         主機上的紀錄檔（與 block.sh 同一份；
#                          預設 e1003-trial/block-<批次>.log）
#     --tool-image <ref>   含 iptables 的工具映像（必填，與 block.sh 相同）
#     --tool-image-id <id> 工具映像身分（選填但建議與 block.sh 同帶；提供即驗台上映像 .Id
#                          相同才動規則，不符拒絕）
#     --dry-run            只印不套用
#     --help               用法說明
#
# 範例（解除備機上的擋規；位址照試車環境的實際值帶入）：
#   sh unblock.sh --host <ssh使用者>@<備機IP> --peer <主機IP> \
#       --batch e1003 --tool-image <建置端交付的工具映像 ref> --tool-image-id <id>
#   sh unblock.sh --host <ssh使用者>@<備機IP> --peer <主機IP> \
#       --batch e1003 --tool-image <工具映像 ref> --dry-run
set -u

HOST_TARGET=""
PEER=""
PORTS=""
MINUTES=""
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
  echo "unblock: $1 缺參數值" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --host) need_value "$@"; HOST_TARGET=$2; shift 2 ;;
    --peer) need_value "$@"; PEER=$2; shift 2 ;;
    --ports) need_value "$@"; PORTS=$2; shift 2 ;;
    --minutes) need_value "$@"; MINUTES=$2; shift 2 ;;
    --batch) need_value "$@"; BATCH=$2; shift 2 ;;
    --log) need_value "$@"; LOG=$2; shift 2 ;;
    --tool-image) need_value "$@"; TOOL_IMAGE=$2; shift 2 ;;
    --tool-image-id) need_value "$@"; TOOL_IMAGE_ID=$2; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "unblock: 未知參數 $1（--help 看用法）" >&2; exit 2 ;;
  esac
done

[ -n "$HOST_TARGET" ] || { echo "unblock: --host 必填（要解除的主機）" >&2; exit 2; }
[ -n "$TOOL_IMAGE" ] || { echo "unblock: --tool-image 必填（含 iptables 的工具映像，與 block.sh 相同）" >&2; exit 2; }
[ -z "$MINUTES" ] || echo "unblock: --minutes 用不到（移除立即生效），忽略" >&2
[ -z "$PORTS" ] || echo "unblock: --ports 用不到（移除以鏈為單位），忽略" >&2

# 值會被嵌進送給遠端 sh 的指令裡，先驗成白名單字元（英數、@ . : / _ - 與空白）之外全部擋下
check_safe() {
  [ -n "$2" ] || return 0
  if ! printf '%s' "$2" | grep -qE '^[A-Za-z0-9@.,/:_ -]*$'; then
    echo "unblock: $1 含不允許的字元（只能英數、@ . , : / _ - 與空白）：$2" >&2
    exit 2
  fi
}
[ -n "$PEER" ] || PEER="-"
for pair in "host:$HOST_TARGET" "peer:$PEER" "ports:$PORTS" "batch:$BATCH" "log:$LOG" "tool-image:$TOOL_IMAGE" "tool-image-id:$TOOL_IMAGE_ID"; do
  check_safe "${pair%%:*}" "${pair#*:}"
done

# 鏈名與容器名（正規化方式與 block.sh 完全相同）
CHAIN="NWU_TRIAL_$(printf '%s' "$BATCH" | tr -c 'A-Za-z0-9' '_' | tr 'a-z' 'A-Z')"
CONT_NAME="nwu-trial-block-$(printf '%s' "$BATCH" | tr -c 'A-Za-z0-9_.-' '-' | tr 'A-Z' 'a-z')"
[ -n "$LOG" ] || LOG="e1003-trial/block-${BATCH}.log"
if [ "${#CHAIN}" -gt 28 ]; then
  echo "unblock: 批次 ${BATCH} 產生的鏈名 ${CHAIN} 超過 28 字，與 block.sh 用同樣的 --batch" >&2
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
      echo "unblock: 拒絕執行——目標 ${t} 不是 TEST-NET/loopback 位址而未設 TRIAL_ALLOW_REAL_NODES=1（防誤連真實主機；確認是 Dispatcher 放行的試車時段後，以環境變數 TRIAL_ALLOW_REAL_NODES=1 執行）" >&2
      exit 2
    fi
  done
}
guard_real_nodes

echo "== unblock：${HOST_TARGET} 移除鏈 ${CHAIN} 與三條自有 jump（INPUT／DOCKER-USER／OUTPUT），停計時器 ${CONT_NAME} =="
echo "紀錄檔（主機上）：${LOG}"

if [ "$DRY_RUN" = 1 ]; then
  echo "【dry-run：不套用】將在 ${HOST_TARGET} 上依序——"
  [ -z "$TOOL_IMAGE_ID" ] || echo "  0. 工具映像身分前核：docker image inspect ${TOOL_IMAGE} 的 .Id 必須等於 --tool-image-id（${TOOL_IMAGE_ID}），不符即拒絕動任何規則"
  echo "  1. docker rm -f ${CONT_NAME}（停掉自動復原計時器；沒有也成功）"
  echo "  2. 工具容器內：先印 iptables -S ${CHAIN}（當時的規則內容，留證據）"
  echo "  3. iptables -D INPUT -j ${CHAIN}；-D DOCKER-USER -j ${CHAIN}；-D OUTPUT -j ${CHAIN}（重複刪到沒有，上限 20 次）；"
  echo "     -F ${CHAIN}；-X ${CHAIN}"
  echo "  4. 再驗證鏈已不存在（還在就失敗，不假裝成功）；紀錄檔記 REMOVE manual before=yes/no after=yes/no"
  echo "  冪等：鏈本來就不在也成功（before=no after=no）"
  exit 0
fi

# 實作：遠端固定腳本以「單引號 heredoc」送 stdin，參數逐一加單引號（同 block.sh）
ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST_TARGET" \
  "sh -s -- '$TOOL_IMAGE' '$TOOL_IMAGE_ID' '$PEER' '$CHAIN' '$CONT_NAME' '$LOG'" <<'REMOTE' || exit 1
set -u
TOOL=$1; TOOL_ID=$2; PEER=$3; CHAIN=$4; CONT=$5; LOG=$6

case "$LOG" in
  /*) ABS_PATH=$LOG ;;
  *) ABS_PATH=$HOME/$LOG ;;
esac
LOG_DIR=$(dirname "$ABS_PATH")
mkdir -p "$LOG_DIR" || { echo "unblock: 建不了紀錄目錄 $LOG_DIR" >&2; exit 1; }

docker image inspect "$TOOL" >/dev/null 2>&1 || {
  echo "unblock FAILED：這台上沒有工具映像 ${TOOL}（交付需求：建置端隨映像 tar 提供、先 docker load；不 pull）" >&2
  exit 1
}

# 身分前核（選填；提供即驗）：台上 $TOOL 的 .Id 必須與 --tool-image-id 相同才動規則
if [ -n "$TOOL_ID" ]; then
  got_tid=$(docker image inspect --format '{{.Id}}' "$TOOL" 2>/dev/null || true)
  if [ "${got_tid#sha256:}" != "${TOOL_ID#sha256:}" ]; then
    echo "unblock FAILED：工具映像身分不符，拒絕動任何規則——--tool-image-id（${TOOL_ID}）≠ 台上 ${TOOL} 的 .Id（${got_tid:-找不到}）" >&2
    echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') TOOL-ID-CHECK host=$(hostname) tool=$TOOL result=REFUSED expected=$TOOL_ID actual='${got_tid:-none}'" >> "$ABS_PATH"
    exit 1
  fi
  echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') TOOL-ID-CHECK host=$(hostname) tool=$TOOL image_id=$got_tid result=match" >> "$ABS_PATH"
fi

# 容器內的移除腳本：先印現有規則留證據，記 before → 刪三個 hook（INPUT／DOCKER-USER／
# OUTPUT，重複刪到沒有）→ 清空並刪鏈 → 記 after → 寫 REMOVE manual →
# 鏈還在就讓容器以非零結束（不假裝成功）。
CLEAN_DEL="i=0; while iptables -D INPUT -j $CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done"
CLEAN_DEL="$CLEAN_DEL; i=0; while iptables -D DOCKER-USER -j $CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done"
CLEAN_DEL="$CLEAN_DEL; i=0; while iptables -D OUTPUT -j $CHAIN 2>/dev/null; do i=\$((i+1)); [ \$i -ge 20 ] && break; done"
CLEAN_DEL="$CLEAN_DEL; iptables -F $CHAIN 2>/dev/null; iptables -X $CHAIN 2>/dev/null"
CLEAN_SCRIPT="command -v iptables >/dev/null 2>&1 || { echo iptables-missing-in-tool-image >&2; exit 9; }"
CLEAN_SCRIPT="$CLEAN_SCRIPT; iptables -S $CHAIN 2>/dev/null"
CLEAN_SCRIPT="$CLEAN_SCRIPT; iptables -S $CHAIN >/dev/null 2>&1 && PRE=yes || PRE=no"
CLEAN_SCRIPT="$CLEAN_SCRIPT; $CLEAN_DEL"
CLEAN_SCRIPT="$CLEAN_SCRIPT; iptables -S $CHAIN >/dev/null 2>&1 && POST=yes || POST=no"
CLEAN_SCRIPT="$CLEAN_SCRIPT; echo \"\$(date -u '+%Y-%m-%dT%H:%M:%SZ') REMOVE manual host=\$(hostname) chain=$CHAIN peer=$PEER before=\$PRE after=\$POST\" >> \"\$BLOCK_LOG\""
CLEAN_SCRIPT="$CLEAN_SCRIPT; [ \"\$POST\" = no ]"

# 1. 停計時器（冪等：沒有也成功；不停掉它會在移除後又寫一筆重複的 REMOVE auto）
docker rm -f "$CONT" >/dev/null 2>&1 || true

# 2. 移除＋驗證
if ! docker run --rm --pull=never --network host --cap-add NET_ADMIN -v "$LOG_DIR":"$LOG_DIR" -e BLOCK_LOG="$ABS_PATH" \
  "$TOOL" sh -c "$CLEAN_SCRIPT"; then
  echo "unblock FAILED：移除後鏈 ${CHAIN} 還在，或工具容器跑不動；把上面的輸出與紀錄檔帶回報告" >&2
  exit 1
fi

echo "unblock 完成（冪等：鏈本來就不在也成功）。"
echo "紀錄檔（主機上，貼進試車證據）：$ABS_PATH"
REMOTE
