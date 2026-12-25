# server-listen-validation Specification

## Purpose

記錄反向代理的監聽埠與轉址埠在後台存檔、對外 API 存檔時的格式檢查，以及產生 nginx 設定時單一 server 出錯不影響其他 server 的行為。

## Requirements

### Requirement: 後台存檔擋下不合規的監聽埠

後台 Vue 版與舊頁的 POST `addOver` MUST 在寫入前檢查 HTTP、TCP、UDP 的 `listen`。只有 `proxyType=0`、`ssl=1`、`rewrite=1` 且 `rewriteListen` 非空時才檢查轉址埠。 格式檢查 MUST 取最後一個 `:` 後的埠字串，沒有 `:` 時取整串，主機段另外檢查。以逗號分隔，不得有空項，每項為 `N` 或 `N-M`，端點為 1–65535 的十進位整數，不含空白或正負號，範圍可遞增或遞減。

格式檢查通過後，`listen` 展開後超過 4,096 個埠 MUST 回 `success:false`、`msg` 為 `serverStr.listenTooMany`。有 `:` 時 MUST 檢查最後一個 `:` 之前的主機段，不合格回 `<serverStr.invalidField> listen`。轉址埠在上述條件成立時同樣檢查主機段，回 `<serverStr.invalidField> rewriteListen`。

#### Scenario: 監聽埠格式

- **WHEN** 送出 `abc`、`0`、`65536`、`80 `、`80,`、`+80`、`127.0.0.1`、空字串或 null
- **THEN** 各回 `success:false`、`msg` 為 `serverStr.listenInvalid`，不寫入資料庫

#### Scenario: 合法格式

- **WHEN** 送出 `80`、`80-90`、`90-80`、`80,81` 或 `[::1]:8443`
- **THEN** 均可存檔

#### Scenario: 轉址條件

- **WHEN** HTTP 開啟 SSL 和轉址，送出 `rewriteListen=abc`
- **THEN** 拒絕寫入並回 `serverStr.listenInvalid`，留空則成功且不產生該行轉址監聽設定

#### Scenario: 未使用轉址

- **WHEN** `ssl=0`、`rewrite=0`、`serverJson` 缺少 `rewrite` 或類型為 TCP／UDP
- **THEN** 即使 `rewriteListen=abc` 也可存檔

#### Scenario: 主機段的寫法

- **WHEN** `listen` 或要檢查的 `rewriteListen` 有主機段
- **THEN** 主機段是 `*`、`[A-Za-z0-9._-]{1,253}`，或帶方括號的 IPv6 `\[[0-9A-Fa-f:.]{2,45}(%[A-Za-z0-9._-]{1,32})?\]` 才合格

#### Scenario: 監聽主機段

- **WHEN** 送出 `listen` 為 `a b:80`
- **THEN** `msg` 結尾是 `listen`，`[::1]:8443`、`*:80`、`my-host.example:80` 則成功

#### Scenario: 轉址主機段

- **WHEN** `ssl=1`、`rewrite=1`，送出 `rewriteListen` 為 `[zz]:80`
- **THEN** `msg` 結尾是 `rewriteListen`，`rewriteListen` 為 `abc` 時仍回 `serverStr.listenInvalid`

#### Scenario: 埠數上限

- **WHEN** 送出 `listen` 為 `1-4097`、`4097-1`、`1-2000,3000-5096`（共 4,097 個）或 `127.0.0.1:1-4097`
- **THEN** 都回 `serverStr.listenTooMany`，不寫入資料庫，`1-4096` 則成功

### Requirement: 對外 API 的監聽埠檢查不破壞部分更新

`/api/server/insertOrUpdate` MUST 維持合併檢查順序，缺少的 `proxyType`、`ssl`、`rewrite` 採資料庫值。合併後 `listen` 必填。只檢查請求帶入的非空 `listen`，以及合併後為 HTTP、SSL 與轉址均開啟時請求帶入的非空 `rewriteListen`。格式錯誤回 `serverStr.listenInvalid`，資料庫不變。 格式檢查 MUST 取最後一個 `:` 後的埠字串，沒有 `:` 時取整串，主機段另外檢查。

格式檢查通過後，請求帶入的 `listen` 展開後超過 4,096 個埠 MUST 回 `success:false`、`msg` 為 `serverStr.listenTooMany`。請求帶入的 `listen` 與轉址埠的主機段 MUST 依「後台存檔擋下不合規的監聽埠」的規則檢查，不合格回 `<serverStr.invalidField> listen` 或 `<serverStr.invalidField> rewriteListen`。

#### Scenario: 埠字串的格式

- **WHEN** 檢查請求帶入的 `listen` 或 `rewriteListen` 的埠字串
- **THEN** 以逗號分隔，不得有空項，每項為 `N` 或 `N-M`，端點為 1–65535 的十進位整數，不含空白或正負號，範圍可遞增或遞減，才算合格

#### Scenario: 必填與格式

- **WHEN** 新建未帶 `listen`
- **THEN** 回 `"listen" + apiStr.notFill`，若帶 `listen=abc` 則回 `serverStr.listenInvalid`

#### Scenario: 僅更新描述

- **WHEN** 既有 `listen=80,` 或 `rewriteListen=80:`，只送 `id` 和 `descr`
- **THEN** 更新成功，監聽與轉址值均保留

#### Scenario: 沿用既有開關

- **WHEN** 對 HTTP、`ssl=1`、`rewrite=1` 的資料送 `rewriteListen=abc`
- **THEN** 回 `serverStr.listenInvalid` 且不寫入，既有 `ssl=0` 時則成功

#### Scenario: 主機段

- **WHEN** 只送 `id` 與 `listen` 為 `a;b:80`
- **THEN** `msg` 結尾是 `listen`，資料庫不變

#### Scenario: 既有資料不合新規則

- **WHEN** 既有 `listen` 是 `a;b:80` 或 `1-65535`，只送 `id` 與 `descr`
- **THEN** 更新成功

#### Scenario: 埠數上限

- **WHEN** 送出 `listen` 為 `1-4097`
- **THEN** 回 `serverStr.listenTooMany`，資料庫不變，`1-4096` 則成功

### Requirement: 單一 server 出錯不再讓整份設定產生失敗

產生設定時 MUST 個別處理 HTTP、TCP、UDP 區塊的 Exception，整筆略過出錯的 server，不建立拆分檔、不令 HTTP 區塊因此出現，其他 server 正常輸出。每筆錯誤各記一筆警告及一行最外層註解，識別資訊只含 id，不含監聽內容。`listen` 為 null、空字串或埠解析會拋例外時，或 HTTP 啟用 SSL、轉址與 IPv6 且非空 `rewriteListen` 在替換 IP 時會拋例外時，`listenValid` MUST 為 false 且略過該筆，其餘為 true。

#### Scenario: 五筆錯誤與兩筆正常資料並存

- **WHEN** 啟用的 HTTP、TCP、UDP 各一筆 `listen=abc`，TCP／UDP 指向存在的對應 upstream，另有 HTTP 空監聽及 HTTP `proxyType=0`、`ssl=1`、`rewrite=1`、`ipv6=1`、`rewriteListen=80:`，再加入正常 HTTP、TCP 各一筆並產生設定
- **THEN** 結果非 null，含兩筆正常區塊，五筆錯誤均為 `listenValid=false`，無其內容或拆分檔，最外層各有一行只標 id、不含 `abc` 的註解

#### Scenario: 只有一筆出錯的 HTTP

- **WHEN** 唯一一筆 HTTP 產生區塊失敗
- **THEN** 設定非 null 且仍有該筆最外層註解

#### Scenario: 單筆預覽

- **WHEN** 預覽 `listenValid=false` 的 server
- **THEN** 回 `success:false` 與 `serverStr.listenInvalid`，id 不存在或其他例外則回 `success:false` 與 `commonStr.errorInfo`

### Requirement: 現在產生得出設定的寬鬆寫法不受影響

產生設定時 MUST 保留能正常輸出的既有監聽寫法及其逐字輸出，不以存檔格式篩除或改寫資料。

`listen` 展開後超過 4,096 個埠、有端點不在 0–65535、或一個埠都沒有的 server，產生設定時 MUST 整個略過並留下現有的略過註解，其他 server 照常，`listenValid` 為 false。判斷時不展開範圍。

#### Scenario: 既有寬鬆格式

- **WHEN** 啟用的 server 分別使用 `80,`、`0-10`、`+80` 並產生設定
- **THEN** `80,` 與 `+80` 各產生 `listen 80;`，`0-10` 依序產生 `listen 0;` 到 `listen 10;` 共 11 行，`listenValid` 均為 true

#### Scenario: 極大範圍

- **WHEN** 資料有 A（`listen` 為 `1-2000000000`）與 B（`listen` 為 `8080`）並產生設定
- **THEN** 設定有 B 的 `listen 8080`，有一行 `# nginxWebUI: skipped reverse proxy id <A 的 id>` 開頭的註解，沒有 A 的 server 區塊，過程沒有記憶體不足

#### Scenario: 埠數上限的邊界

- **WHEN** `listen` 為 `1-4096` 或 `4096-1`
- **THEN** 產生 4,096 行，開 IPv6 時共 8,192 行，`1-4097` 與 `4097-1` 則略過

#### Scenario: 端點超出範圍或沒有埠

- **WHEN** `listen` 為 `70000` 或 `,`
- **THEN** 略過該 server

#### Scenario: TCP server

- **WHEN** 指向有效 TCP 負載均衡的 TCP server，`listen` 為 `1-5000`
- **THEN** 同樣略過

#### Scenario: 列表與預覽

- **WHEN** 讀取 `pageData` 或預覽上述被略過的 server
- **THEN** 該筆 `listenValid` 為 false，單筆預覽回 `serverStr.listenInvalid`

### Requirement: HTTPS 轉址帶 listen 的第一個埠

HTTP server 開啟 SSL 與 HTTP 轉 HTTPS 時，`return 301 https://$host:<埠>$request_uri` 的埠 MUST 取 `listen` 最後一個 `:` 之後展開的第一個埠。開 IPv6 時的轉址監聽行 MUST 用 `rewriteListen` 最後一個 `:` 之後的那段。

#### Scenario: IPv6 監聽

- **WHEN** `listen` 為 `[::1]:8443`、`rewriteListen` 為 `80`
- **THEN** 設定有 `return 301 https://$host:8443$request_uri;`

#### Scenario: 範圍、多埠與主機段

- **WHEN** `listen` 為 `443-445`、`443,8443` 或 `127.0.0.1:443`
- **THEN** 都轉到 `https://$host:443$request_uri`

#### Scenario: IPv6 的轉址監聽

- **WHEN** `ipv6=1`，`rewriteListen` 為 `[::1]:80` 或 `80`
- **THEN** 設定有一行 `listen [::]:80;`

#### Scenario: 轉址監聽沒有埠

- **WHEN** `ipv6=1`、`rewriteListen` 為 `80:`
- **THEN** 略過該 server
