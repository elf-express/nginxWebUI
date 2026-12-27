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

產生設定時 MUST 個別處理 HTTP、TCP、UDP 區塊的 Exception，整筆略過出錯的 server，不建立拆分檔、不令 HTTP 區塊因此出現，其他 server 正常輸出。每筆錯誤各記一筆警告及一行最外層註解，識別資訊只含 id，不含監聽內容。`listen` 為 null、空字串或產生不出監聽行時，或 HTTP 啟用 SSL 與轉址、`rewriteListen` 有值但不符「轉址埠不合格的站台只略過它自己」的規則時，`listenValid` MUST 為 false 且略過該筆，其餘為 true。

#### Scenario: 五筆錯誤與兩筆正常資料並存

- **WHEN** 啟用的 HTTP、TCP、UDP 各一筆 `listen=abc`，TCP／UDP 指向存在的對應 upstream，另有 HTTP 空監聽及 HTTP `proxyType=0`、`ssl=1`、`rewrite=1`、`ipv6=1`、`rewriteListen=80:`，再加入正常 HTTP、TCP 各一筆並產生設定
- **THEN** 結果非 null，含兩筆正常區塊，五筆錯誤均為 `listenValid=false`，無其內容或拆分檔，最外層各有一行只標 id、不含 `abc` 的註解

#### Scenario: 只有一筆出錯的 HTTP

- **WHEN** 唯一一筆 HTTP 產生區塊失敗
- **THEN** 設定非 null 且仍有該筆最外層註解

#### Scenario: 單筆預覽

- **WHEN** 預覽 `listenValid=false` 的 server
- **THEN** 回 `success:false` 與 `serverStr.listenInvalid`，id 不存在或其他例外則回 `success:false` 與 `commonStr.errorInfo`

#### Scenario: 轉址埠沒有埠

- **WHEN** HTTP、`listen` 為 `443`、`ssl=1`、`rewrite=1`、`rewriteListen` 為 `80:`，`ipv6` 為 0 與 1 各一筆，另有一筆正常的 server
- **THEN** 前兩筆各略過並留註解、`listenValid` 為 false，正常的照常，預覽被略過的回 `success:false` 與 `serverStr.listenInvalid`

### Requirement: 現在產生得出設定的寬鬆寫法不受影響

產生設定時 MUST 保留能正常輸出的既有監聽寫法及其逐字輸出，不以存檔格式篩除或改寫資料。

`listen` 展開後超過 4,096 個埠、有端點不在 1–65535、或一個埠都沒有的 server，產生設定時 MUST 整個略過並留下現有的略過註解，其他 server 照常，`listenValid` 為 false。判斷時不展開範圍。

#### Scenario: 既有寬鬆格式

- **WHEN** 啟用的 server 分別使用 `80,`、`0-10`、`+80` 並產生設定
- **THEN** `80,` 與 `+80` 各產生 `listen 80;`，`listenValid` 為 true，`0-10` 整個略過並留註解，`listenValid` 為 false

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

#### Scenario: 埠 0

- **WHEN** `listen` 為 `0`，或指向有效 TCP 負載均衡的 TCP server 的 `listen` 為 `0`
- **THEN** 都略過該 server，`listen` 為 `1-10` 則產生 10 行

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

### Requirement: 轉址埠不合格的站台只略過它自己

`proxyType=0`、`ssl=1`、`rewrite=1` 且 `rewriteListen` 有值（不是 null、空字串）時，產生設定 MUST 依下列情境判斷 `rewriteListen`，不符規則就略過整個 server（含 HTTPS 段與分檔）並留下現有的略過註解，其他 server 照常。合格時監聽行 MUST 逐字不變。`listenValid`、單筆預覽、啟動掃描與產生設定 MUST 用同一個判斷。

規則摘要：只看去掉開頭空白後、到第一個空白或 `;` 為止的那段，依序比對判斷 1 到判斷 6，第一個符合的就是結果。空白指空格、Tab、`\n`、`\r`。

#### Scenario: 轉址埠判斷 1

- **WHEN** 那段是 `unix:` 開頭（不分大小寫）
- **THEN** 後面有路徑且沒開 IPv6 才產生

#### Scenario: 轉址埠判斷 2

- **WHEN** 整段是 `[IPv6]` 沒有埠
- **THEN** 方括號內符合主機段規則且沒開 IPv6 才產生

#### Scenario: 轉址埠判斷 3

- **WHEN** 那段含 `:`
- **THEN** 在最後一個 `:` 切開，主機段是 `*`、`[A-Za-z0-9._-]{1,253}` 或帶方括號的 IPv6（同「後台存檔擋下不合規的監聽埠」的主機段規則）且埠段合格才產生

#### Scenario: 轉址埠判斷 4

- **WHEN** 整段是合格埠段
- **THEN** 產生，但開了 IPv6 且 `rewriteListen` 開頭有空白就略過

#### Scenario: 轉址埠判斷 5

- **WHEN** 整段是 IPv4（四段，各 1–3 位、0–255）、`*` 或小寫 `localhost`
- **THEN** 沒開 IPv6 才產生

#### Scenario: 轉址埠判斷 6

- **WHEN** 是其他寫法（含整段空白）
- **THEN** 略過

#### Scenario: 合格埠段

- **WHEN** 判斷埠段是否合格
- **THEN** 1–5 位 ASCII 數字、1–65535，或兩個以 `-` 相連、前不大於後，才算合格

#### Scenario: IPv6 開或關都產生的例子

- **WHEN** `rewriteListen` 為 `80`、`00080`、`80-90`、`127.0.0.1:80`、`[::1]:80`、`*:80`、`localhost:80` 或 `80 default_server`
- **THEN** IPv6 關與開都產生

#### Scenario: 只有 IPv6 關才產生的例子

- **WHEN** `rewriteListen` 為 `127.0.0.1`、`*`、`localhost`、`[::1]` 或 `unix:/tmp/x.sock`
- **THEN** IPv6 關時產生，IPv6 開時略過

#### Scenario: IPv6 開或關都略過的例子

- **WHEN** `rewriteListen` 為 `65536`、`0`、`0-10`、`+80`、`８０`、`80,`、`80,81`、`90-80`、`80-`、`80:`、`127.0.0.1:65536`、`[::1]:0`、`abc`、`::1`、`:80`、`a:b:80`、`[zz]:80`、`[]:80`、`[::1]:80:80`、`999.1.1.1`、`unix:` 或三個空格
- **THEN** IPv6 關與開都略過

#### Scenario: 產生與略過的結果

- **WHEN** A（`proxyType=0`、`listen` 為 `443`、`ssl=1`、`rewrite=1`）的 `rewriteListen` 取上面三個例子情境的每個值，`ipv6` 為 0 與 1，另有正常的 B
- **THEN** 產生時有 `listen <原值>;`（`ipv6=1` 另有 `listen [::]:` 行）、`listenValid` 為 true，略過時 B 照常
- **AND** `rewriteListen` 為空字串時照常產生、沒有轉址監聽行

#### Scenario: 壞轉址埠與正常站台並存

- **WHEN** A（`proxyType=0`、`listen` 為 `443`、`ssl=1`、`rewrite=1`、`rewriteListen` 為 `65536`）與 B（`listen` 為 `8081`）一起產生設定
- **THEN** 有 `listen 8081;` 與一行 `# nginxWebUI: skipped reverse proxy id <A 的 id> - its listen port cannot be generated, edit and save it again`，沒有 `listen 443`、`listen 65536` 與 A 的 `server` 區塊
- **AND** `listenValid` A 為 false、B 為 true

#### Scenario: 預覽與啟動掃描

- **WHEN** 預覽被略過的 A，或啟動時掃描到 A
- **THEN** 預覽回 `serverStr.listenInvalid`，啟動掃描列出 `listen cannot be generated`，欄位也不合格時同一行接 `, field <欄位> is invalid`

#### Scenario: 轉址沒啟用

- **WHEN** A 改 `rewrite=0`
- **THEN** 產生 `listen 443 ssl;`，沒有 `listen 65536` 與略過註解，`listenValid` 為 true
- **AND** A 改 `ssl=0`、`rewrite=1` 時產生 `listen 443;`、不略過

#### Scenario: TCP server 不判斷轉址埠

- **WHEN** A 為 TCP（`proxyType=1`，有有效負載均衡）、`ssl=1`、`rewrite=1`、`rewriteListen` 為 `65536`
- **THEN** 照常產生

#### Scenario: 匯入後修正

- **WHEN** A、B 由資料匯入寫入（成功）後產生設定
- **THEN** 結果同「壞轉址埠與正常站台並存」，A 的 `rewriteListen` 改為 `80` 存檔後再產生，A、B 都在

### Requirement: 不再產生轉址埠寫法不在規則內的站台

啟用轉址而 `rewriteListen` 是沒有埠段的其他主機名稱、縮寫 IPv4、超過 5 位數的埠或整個加引號時，系統 MUST NOT 再產生該站台。原因：這些寫法和打錯的埠分不出來，而打錯的埠讓所有站台套用不了。遷移方式：看啟動日誌或 Vue 列表的監聽埠不合規標籤，改成單一埠、由小到大的範圍或「位址:埠」後存檔。

#### Scenario: 超過 5 位數的埠

- **WHEN** 舊資料 A 啟用轉址、`rewriteListen` 為 `000080`，產生設定
- **THEN** A 略過並留註解，啟動日誌有 `Server data check: server <A 的 id> listen cannot be generated; edit it on the Reverse Proxy page`
- **AND** `rewriteListen` 改成 `80` 存檔後，A 照常產生

### Requirement: 後台存檔擋下產生不出設定的轉址埠

POST `/adminPage/server/addOver` 在 `proxyType=0`、`ssl=1`、`rewrite=1`、`rewriteListen` 非空且通過現有全部檢查時，MUST 另以產生設定的同一個判斷（`rewriteListenValid`，帶表單的 `ipv6`）檢查 `rewriteListen`。不通過 MUST 回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，不寫入，也不留下其他副作用。`serverStr.rewriteListenInvalid` MUST 有三語。通過存檔的轉址埠，產生設定時 MUST 不會因轉址埠而被略過。

既有條文中轉址埠「以逗號分隔、範圍可遞增或遞減」指格式檢查，與本條不一致時以本條為準。「後台存檔擋下不合規的監聽埠」的「合法格式」情境只適用於 `listen`。

#### Scenario: 產生不出設定的轉址埠

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`ipv6` 為 0 與 1 各一次，`rewriteListen` 分別送 `80,81`、`90-80`、`80-90,100`、`127.0.0.1:80,81`、`[::1]:90-80`
- **THEN** 每個都回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，沒有寫入

#### Scenario: 產生得出設定的轉址埠

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`ipv6` 為 0 與 1 各一次，`rewriteListen` 分別送 `80`、`80-90`、`80-80`、`127.0.0.1:80`、`[::1]:80-90`
- **THEN** 都存檔成功，以這些值產生設定時該筆 `listenValid` 為 true，設定裡有它的 `server` 區塊

#### Scenario: unix 開頭的轉址埠

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，送出 `rewriteListen=unix:80`
- **THEN** `ipv6=0` 存檔成功且產生得出來，`ipv6=1` 回 `serverStr.rewriteListenInvalid`，沒有寫入

#### Scenario: 格式與主機段的錯誤在前

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`rewriteListen` 分別送 `abc`、`[zz]:80`、`[zz]:90-80`
- **THEN** `abc` 的 `msg` 等於 `serverStr.listenInvalid`，另外兩個的 `msg` 結尾是 `rewriteListen`

#### Scenario: 轉址沒有啟用時不檢查

- **WHEN** `ssl=0`、`rewrite=0`、`serverJson` 缺少 `rewrite`，或類型為 TCP／UDP 且指向存在的對應負載均衡，各送一次 `rewriteListen=80,81`
- **THEN** 都存檔成功

#### Scenario: 主要監聽埠的規則不變

- **WHEN** HTTP、`ssl=1`、`rewrite=1`、`rewriteListen` 留空，`listen` 分別送 `80,81`、`90-80`
- **THEN** 都存檔成功

#### Scenario: 訊息有三語

- **WHEN** 從三個訊息檔讀 `serverStr.rewriteListenInvalid`
- **THEN** zh_TW 為「轉址監聽埠只能填一個埠或由小到大的範圍，例如 80、80-90；開啟 IPv6 時不能用 unix: 開頭。」，zh_CN 為「跳转监听端口只能填一个端口或由小到大的范围，例如 80、80-90；开启 IPv6 时不能用 unix: 开头。」，en_US 為「The redirect listen port must be a single port or an ascending range, for example 80 or 80-90. It cannot start with unix: when IPv6 is on.」，英文那一份不含中文字

#### Scenario: 被擋下時不搬憑證檔

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`pem`、`key` 帶兩個有效的上傳代號，送出 `rewriteListen=80,81`
- **THEN** 回 `serverStr.rewriteListenInvalid`，`<home>/cert/` 沒有新檔，兩個代號仍然有效

#### Scenario: 憑證內容的錯誤在前

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`pem` 指向的內容不合格，又送出 `rewriteListen=80,81`
- **THEN** 回 `serverStr.certFileInvalid`，沒有寫入

### Requirement: 對外 API 擋下產生不出設定的轉址埠

`/api/server/insertOrUpdate` 在合併後為 HTTP、SSL 與轉址均開啟，且請求帶入非空 `rewriteListen` 並通過現有全部檢查時，MUST 套用「後台存檔擋下產生不出設定的轉址埠」的同一個判斷。`ipv6` MUST 用請求帶的值，沒帶用資料庫值，新建沒帶當 0。不通過 MUST 回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，資料庫不變。請求沒帶 `rewriteListen` 時 MUST 不檢查既有的值。

既有條文中 `rewriteListen`「範圍可遞增或遞減，才算合格」指格式檢查，與本條不一致時以本條為準。

#### Scenario: 產生不出設定的轉址埠

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=80,81`，另一次送 `90-80`
- **THEN** 都回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，資料庫裡的 `rewriteListen` 不變

#### Scenario: 由小到大的範圍

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=80-90`
- **THEN** 更新成功

#### Scenario: 沒帶 ipv6 時用資料庫的值

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=unix:80`
- **THEN** 既有 `ipv6=1` 時回 `serverStr.rewriteListenInvalid`，既有 `ipv6=0` 時更新成功

#### Scenario: 只更新描述時保留舊值

- **WHEN** 既有資料 `rewriteListen=80,81`、`ssl=1`、`rewrite=1`，只送 `id` 與 `descr`
- **THEN** 更新成功，`rewriteListen` 仍是 `80,81`

#### Scenario: 沒開 SSL 時不檢查

- **WHEN** 既有資料 `ssl=0`，只送 `id` 與 `rewriteListen=80,81`
- **THEN** 更新成功

#### Scenario: 格式的錯誤在前

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=abc`
- **THEN** `msg` 等於 `serverStr.listenInvalid`

#### Scenario: 請求開啟 ipv6

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`、`ipv6=0`，送 `id`、`ipv6=1` 與 `rewriteListen=unix:80`
- **THEN** 回 `serverStr.rewriteListenInvalid`，資料庫不變

#### Scenario: 請求關閉 ipv6

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`、`ipv6=1`，送 `id`、`ipv6=0` 與 `rewriteListen=unix:80`
- **THEN** 更新成功

#### Scenario: 新建沒帶 ipv6

- **WHEN** 新建不帶 `ipv6`，送 `listen=443`、`ssl=1`、`rewrite=1`、`rewriteListen=unix:80`
- **THEN** 新增成功
