## ADDED Requirements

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

## MODIFIED Requirements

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
