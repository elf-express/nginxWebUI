## Purpose

記錄後台反向代理頁（`/adminPage/server`）的列表、搜尋與分頁、各列操作、新增／編輯／複製表單、SSL 與轉址設定、location 編輯、額外參數與批量輸入的行為，以及頁面載入失敗時顯示訊息與重新載入按鈕、遠端節點缺少資料端點時提示節點版本過舊的方式。

## Requirements

### Requirement: 列表讀取失敗的處理

從 `/adminPage/server` 讀取 `pageData` 失敗時，頁面 MUST 顯示錯誤並可重新載入；session 已切到遠端節點且回 404 時，改顯示「節點版本過舊，請先升級」（三語），不轉址、不自動重新載入（畫面有手動的重新載入鈕）。

#### Scenario: 服務恢復

- **WHEN** `pageData` 回 500
- **THEN** 顯示錯誤，服務恢復後按重新載入可正常顯示列表

#### Scenario: 遠端節點沒有端點

- **WHEN** 已切到遠端節點，`pageData` 回 404，開啟 `/adminPage/server`
- **THEN** 顯示「節點版本過舊，請先升級」，網址不含 `legacy=1`，`#searchForm` 數量 0

#### Scenario: 本機沒有端點

- **WHEN** 本機模式，`pageData` 回 404，開啟 `/adminPage/server`
- **THEN** 顯示 `spaStr.loadFailed` 與 `spaStr.reload` 按鈕

<!-- replaces: 載入失敗自動回舊頁 -->
### Requirement: 載入失敗顯示訊息

頁面程式（bundle）、分塊或 `/adminPage/i18n` 載入失敗時，頁面區 MUST 顯示載入失敗訊息與重新載入按鈕；網址不加 `legacy=1`，不轉到別頁。字典可用時訊息取自字典（三語），字典本身載入失敗時顯示內建英文句。

#### Scenario: 程式載入失敗

- **WHEN** server bundle 回 404，開啟 `/adminPage/server`
- **THEN** 頁面區有載入失敗訊息與重新載入按鈕，網址仍是 `/adminPage/server`，`#searchForm` 數量 0

#### Scenario: 字典載入失敗

- **WHEN** `/adminPage/i18n` 回 500，開啟 `/adminPage/server`
- **THEN** 頁面區的載入失敗訊息是內建英文句，網址仍是 `/adminPage/server`

### Requirement: 匯入設定檔

匯入對話框 MUST 提供 `serverStr.importMsg`、路徑輸入框（placeholder `commonStr.filePath`）、可鍵盤聚焦且有 `aria-label` 的檔案樹按鈕、`serverStr.importServer` 與 `commonStr.close`。關閉鈕可關窗，送出中停用匯入鈕。

匯入 MUST 略過欄位不合格與重複的 server，回 `success:true`、`obj` 為 `serverStr.importResult` 代入匯入、略過、重複、欄位不合格與未匯入的 `listen` 筆數後的文字。`server_name` 與 `listen` 都和既有 HTTP server 或同檔前面的 server 相同即為重複。

匯入 MUST 依 `listen` 行與 server 層的 `if` 區塊判讀主要監聽、IPv6 與轉址。每一行 `listen` 只擔任一個角色，沒擔任角色的計入未匯入的 `listen`。

#### Scenario: 判讀規則

- **WHEN** 匯入的 server 有一行以上的 `listen`
- **THEN** `listen [::]:<埠>` 以外的是一般列，主要 `listen` 取一般列中第一個帶 `ssl` 的，沒有就取第一個
- **AND** `rewrite=1` 只在 server 層有把 `$scheme` 轉到 `https://` 的 `if` 區塊、而且另有不帶 `ssl` 的一般列時成立

#### Scenario: 匯入成功

- **WHEN** 選含 server 的設定檔送出
- **THEN** 顯示 `serverStr.importResult` 代入筆數後的文字並重新讀取列表，出現新 server

#### Scenario: 檔案錯誤

- **WHEN** 路徑不存在或檔案無法解析
- **THEN** 分別顯示 `serverStr.fileNotExist` 或 `serverStr.importFail`

#### Scenario: 略過不合格的 server

- **WHEN** 檔案有 3 個 server，其中一個是 `listen 99999;`
- **THEN** 匯入 2 個，`obj` 為「匯入 2 個，略過 1 個（重複 0、欄位不合格 1），未匯入的 listen 0 個」

#### Scenario: 再匯入一次

- **WHEN** 同一個檔再匯入一次
- **THEN** 結果為匯入 0 個、略過 3 個（重複 2、欄位不合格 1），server 筆數不變

#### Scenario: 同檔重複

- **WHEN** 同一個檔裡有兩個 `server_name a.test; listen 80;`，第一個有 `location /one`、第二個有 `location /two`
- **THEN** 匯入 1 個、重複 1，留下的是有 `/one` 的那個

#### Scenario: 沒有名稱的重複

- **WHEN** 兩個 server 都沒有 `server_name`、`listen` 都是 `80`
- **THEN** 第二個算重複

#### Scenario: 被略過的 server 有多行 listen

- **WHEN** 被略過的 server 有三行 `listen`
- **THEN** 未匯入的 `listen` 不因它增加

#### Scenario: HTTPS 與轉址

- **WHEN** server 為 `listen 80; listen 443 ssl;` 加 `if ($scheme = http) { return 301 https://$host$request_uri; }`
- **THEN** `listen` 為 `443`、`ssl=1`、`rewrite=1`、`rewriteListen` 為 `80`，未匯入的 `listen` 0 個

#### Scenario: location 裡的 rewrite

- **WHEN** server 為 `listen 443 ssl;`，某個 location 裡有 `rewrite ^/a /b;`
- **THEN** `rewrite=0`

#### Scenario: 多個一般 listen

- **WHEN** server 為 `listen 80; listen 8080; listen 9090;`
- **THEN** `listen` 為 `80`，未匯入的 `listen` 2 個

#### Scenario: IPv6 listen

- **WHEN** server 為 `listen 443 ssl; listen [::]:443 ssl;`
- **THEN** `listen` 為 `443`、`ipv6=1`，未匯入的 `listen` 0 個，第二行改為 `listen [::]:8443 ssl;` 時 `ipv6=0`、未匯入的 `listen` 1 個

#### Scenario: 只有 IPv6 listen

- **WHEN** server 只有 `listen [::]:443 ssl;`
- **THEN** `listen` 為 `[::]:443`、`ssl=1`、`ipv6=0`，產生的設定只有一行 `listen [::]:443 ssl`

#### Scenario: 沒有 listen

- **WHEN** server 沒有 `listen`
- **THEN** `listen` 為 `80`

### Requirement: 編輯與複製不改變設定

編輯與複製 MUST 帶入全部欄位，`detail` 缺鍵或為 null 時 `rewrite=1`、`http2=2`，`def`、`ipv6`、`proxyProtocol`、`ssl` 為 0。未開參數視窗時保留原參數，參數列不送 `id`。`serverJson` 不送 `descr`，`locationJson` 依畫面順序送出，各筆不含 `serverId`、`descr`。編輯時原有的每筆 MUST 帶原本的 `id`，新增的列與複製都不含 `id`。後端先用 `id`（限這個 server 的舊 location）對回描述，再退回相同路徑與類型，寫入前清掉 `id`。

#### Scenario: 直接存檔

- **WHEN** 以 API 建立含 SSL、server 描述與參數、三個各有參數且其中一個有描述的 location，編輯後不改欄位直接存檔
- **THEN** 預覽逐字不變，三列順序、參數、location 描述及 server 描述保留

#### Scenario: 另存副本

- **WHEN** 複製並在 `serverStr.confirmClone` 確認後以空 id 存檔
- **THEN** 新增一筆，原筆不變，副本沒有 server 或 location 描述，預覽除少了描述產生的 `# ` 註解行外逐字相同

#### Scenario: 改路徑或類型

- **WHEN** location（id `L1`、`path` 為 `/a`、描述 `d`）編輯成 `path` 為 `/b` 並帶 `id` 為 `L1`
- **THEN** 存檔後新的 location 描述為 `d`，它的 id 不是 `L1`

#### Scenario: 不帶 id

- **WHEN** 送出的 location 不帶 `id`，`path` 與 `type` 沒變
- **THEN** 描述保留

#### Scenario: 帶別的 server 的 id

- **WHEN** 帶的 `id` 屬於另一個 server 的 location（描述 `x`）
- **THEN** 不會拿到 `x`，另一個 server 的 location 不變

#### Scenario: 編輯送出的 id

- **WHEN** 在 `/adminPage/server` 編輯後存檔
- **THEN** `locationJson` 原有的每筆含原本的 `id`，複製則不含 `id`

#### Scenario: 舊資料沒有路徑

- **WHEN** 既有一筆 `path` 為 null 的 location，在 `/adminPage/server` 開啟編輯
- **THEN** 打得開編輯表單，改成 `/x` 送出成功，`path` 留空時頁面提示 `serverStr.noFill`、不送出；直接呼叫 `addOver` 送空的 `path` 時，`msg` 結尾是 `location[N].path`

### Requirement: 憑證上傳走上傳代號

`addOver` 收到的 `pem`／`key` 是 POST `/adminPage/main/upload` 發的有效代號時，系統 MUST 檢查後搬到 `<home>/cert/<檔名>`，資料庫存新路徑，代號作廢。同名檔案已存在時不覆蓋，新檔名結尾加 `_1`。

#### Scenario: 上傳後存檔

- **WHEN** 上傳合格的 `a.pem`、`a.key` 取得兩個代號，`addOver` 帶上
- **THEN** 成功，`<home>/cert/a.pem`、`<home>/cert/a.key` 的內容與上傳的相同，資料庫的 `pem`、`key` 是這兩個路徑，兩個代號都失效

#### Scenario: 檔名重複

- **WHEN** `<home>/cert/a.pem` 已存在時再上傳 `a.pem` 存檔，或憑證與私鑰上傳時檔名都是 `site.pem`
- **THEN** 前者的新檔是 `<home>/cert/a.pem_1`，原檔內容不變，後者存成 `<home>/cert/site.pem` 與 `<home>/cert/site.pem_1`，內容各自正確

#### Scenario: 代號無效

- **WHEN** `pem` 的代號已用過或過期，或 `pem` 與 `key` 填同一個有效代號
- **THEN** 回 `success:false`、`msg` 為 `certStr.uploadInvalid`，資料庫不變

#### Scenario: 檔名含空白

- **WHEN** 上傳的檔名是 `a b.pem`
- **THEN** `msg` 結尾是 `pem`，`<home>/cert/` 沒有新檔，代號仍然有效

#### Scenario: 頁面上傳

- **WHEN** 在 `/adminPage/server` 上傳 `a.pem`
- **THEN** 存檔前路徑欄顯示 `a.pem`，不顯示暫存路徑，存檔後預覽的 `ssl_certificate` 指向 `<home>/cert/` 底下的檔

#### Scenario: 遠端模式

- **WHEN** 主控端切到節點後，在 `/adminPage/server` 上傳並存檔
- **THEN** 節點收到帶檔案與 `creditKey` 的 `main/upload`，接著收到 `pem` 等於節點回傳代號的 `server/addOver`，主控端的 `<home>/cert/` 沒有新檔

<!-- replaces: 新舊頁對受限帳號唯讀 -->
### Requirement: 反向代理頁對受限帳號唯讀

「可寫」是 `server/pageData` 與主控端本機 `export/pageData` 的 `superAdmin` 都為 true。其他情形都是唯讀，包含本機角色還沒取得、請求失敗或欄位不存在。

唯讀時頁面 MUST 沒有新增、匯入、批次刪除、勾選欄、編輯、複製、刪除、上移下移、描述按鈕，這些控制項不在頁面上，不是存在但隱藏。啟用開關 MUST 顯示但停用。搜尋、預覽、測試埠可用，並顯示 `spaStr.readOnly`。

#### Scenario: 受限帳號開 Vue 頁

- **WHEN** 受限帳號開 `/adminPage/server`
- **THEN** 新增、匯入、批次刪除，以及每列的編輯、複製、刪除、描述按鈕數量都是 0，預覽與測試埠按鈕存在，看得到 `spaStr.readOnly` 的文字

#### Scenario: 兩個旗標的組合

- **WHEN** `server/pageData` 的 `superAdmin` 為 true、`export/pageData` 的為 false，或 `superAdmin` 欄位不存在，或 `export/pageData` 請求失敗
- **THEN** 都是唯讀，兩個都是 true 時顯示全部控制項

#### Scenario: 遠端模式

- **WHEN** 主控端登入受限帳號，切到以超管帳號登記的節點
- **THEN** 和「受限帳號開 Vue 頁」的情境相同

#### Scenario: 超管

- **WHEN** 非遠端模式，超管開 `/adminPage/server`
- **THEN** 寫入按鈕都在
