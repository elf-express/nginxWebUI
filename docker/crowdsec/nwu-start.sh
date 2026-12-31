#!/bin/bash
# nginxWebUI 的 crowdsec 啟動包裝：把 machine 密碼交給官方 /docker_start.sh 的 AGENT_USERNAME / AGENT_PASSWORD。
# 官方腳本在本機 LAPI 模式下看到兩者都有值時會執行
#   cscli machines add "$AGENT_USERNAME" --password "$AGENT_PASSWORD" -f /dev/null --force
# 每次啟動都重設密碼，可重複執行。
# 密碼來源：secrets 檔 /run/secrets/crowdsec_machine_password（去掉頭尾空白後非空才採用）→ 環境變數 AGENT_PASSWORD。
set -e

secret=/run/secrets/crowdsec_machine_password
if [ -f "$secret" ]; then
    # 只去頭尾空白（含 CR/LF），與 Java CrowdSecCredentials 的 trim() 一致；密碼中間的空白保留
    from_file="$(cat "$secret")"
    from_file="${from_file#"${from_file%%[![:space:]]*}"}"
    from_file="${from_file%"${from_file##*[![:space:]]}"}"
    if [ -n "$from_file" ]; then
        AGENT_PASSWORD="$from_file"
        export AGENT_PASSWORD
    fi
fi

if [ -n "${AGENT_PASSWORD:-}" ]; then
    export AGENT_USERNAME="${AGENT_USERNAME:-nginxwebui}"
else
    unset AGENT_USERNAME AGENT_PASSWORD
fi

# hub 規則（E-981）：上次更新沒做完（重新載入時 crowdsec 結束、容器被砍）就先換回更新前的規則，換不回來就不啟動。
# 沒有 /nwu-waf 也要做；標記與備份在資料卷裡，下次啟動會再試。
if ! /bin/bash /nwu/nwu-hub-update.sh recover; then
    echo "nwu-hub: recover failed" >&2
    exit 1
fi
# 換上另存的規則（E-986 的腳本，映像裡有才跑）
if [ -e /nwu/nwu-hub-snapshot.sh ]; then
    if ! /bin/bash /nwu/nwu-hub-snapshot.sh restore; then
        echo "nwu-hub: restore failed" >&2
        exit 1
    fi
else
    echo "nwu-hub: restore skipped, no snapshot script" >&2
fi

# WAF 規則調整（E-395）：每次啟動都先用預設的自訂 appsec-config，crowdsec 起來後由監看程式套用上一份成功的設定。
# 沒有共用 volume 時不做其他事；複製規則目錄失敗只印警告，不讓 crowdsec 起不來。
cp -f /nwu/nwu-custom.default.yaml /etc/crowdsec/appsec-configs/nwu-custom.yaml
if [ -d /nwu-waf ]; then
    (
        # catalog 若是 symlink 或不是資料夾先刪掉；每個檔案先寫到 catalog 內的暫存檔再 mv -f，不跟著 symlink 寫
        if [ -L /nwu-waf/catalog ] || [ ! -d /nwu-waf/catalog ]; then rm -f /nwu-waf/catalog; fi
        mkdir -p /nwu-waf/catalog
        # meta.json 最後複製：nginxWebUI 看到它的 generatedAt 變新時，其他檔案必須已經換好
        files=()
        for f in /nwu/catalog/*; do
            if [ "${f##*/}" != meta.json ]; then files+=("$f"); fi
        done
        for f in "${files[@]}" /nwu/catalog/meta.json; do
            t="$(mktemp -u /nwu-waf/catalog/.nwu.XXXXXX)" || exit 1
            if ( umask 022; /usr/bin/timeout 10 /bin/dd if="$f" of="$t" conv=excl oflag=nofollow status=none ) && [ -f "$t" ] && [ ! -L "$t" ] && mv -fT "$t" "/nwu-waf/catalog/$(basename "$f")"; then :; else rm -f "$t"; exit 1; fi
        done
    ) || echo "nwu-waf: catalog copy failed" >&2
    /bin/bash /nwu/nwu-waf-watch.sh &
    # 每天更新 hub 規則（E-981）
    /bin/bash /nwu/nwu-hub-update.sh run &
fi

exec /bin/bash /docker_start.sh "$@"
