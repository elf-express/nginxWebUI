## ADDED Requirements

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

#### Scenario: 新舊頁上傳

- **WHEN** 在新頁或舊頁上傳 `a.pem`
- **THEN** 存檔前路徑欄顯示 `a.pem`，不顯示暫存路徑，存檔後預覽的 `ssl_certificate` 指向 `<home>/cert/` 底下的檔

#### Scenario: 遠端模式

- **WHEN** 主控端切到節點後，在新頁上傳並存檔
- **THEN** 節點收到帶檔案與 `creditKey` 的 `main/upload`，接著收到 `pem` 等於節點回傳代號的 `server/addOver`，主控端的 `<home>/cert/` 沒有新檔

### Requirement: 上傳存檔失敗不留下半套

`addOver` 檢查不通過時 MUST 沒有任何副作用。搬檔或寫資料庫失敗時 MUST 把已搬的檔放回去。

#### Scenario: 內容不合格

- **WHEN** `pem` 的代號對應一個 2 MB 的檔，或內容是 `hello`，`key` 的代號合格
- **THEN** `msg` 為 `serverStr.certFileInvalid`，`<home>/cert/` 沒有新檔，兩個代號都仍然有效，資料庫不變

#### Scenario: 第二個檔搬不進去

- **WHEN** 第一個檔已搬，第二個檔的目的地不可寫
- **THEN** `msg` 為 `certStr.uploadInvalid`，第一個檔回到原本的暫存路徑，兩個代號都有效，資料庫不變

#### Scenario: 寫入失敗

- **WHEN** 搬檔成功但寫入資料庫丟例外
- **THEN** 兩個檔都回到暫存路徑、代號有效，`<home>/cert/` 沒有新檔

### Requirement: pem／key 指向既有檔案時要是 PEM

`addOver` 與 `/api/server/insertOrUpdate` 的 `pem`／`key` 與資料庫現值不同、指向存在的檔案時，該檔案 MUST 是不超過 1 MB 的一般檔案，`pem` 的內容有 PEM 憑證，`key` 的內容有 PEM 私鑰標頭。指向不存在的路徑則接受，沒改的值不檢查。對外 API 不接受上傳代號。

#### Scenario: 不是憑證

- **WHEN** `pem` 為一個內容不是憑證的既有檔案，或一個目錄
- **THEN** `msg` 為 `serverStr.certFileInvalid`

#### Scenario: 路徑不存在

- **WHEN** `pem`、`key` 為 `/etc/letsencrypt/live/a.test/fullchain.pem`、`/etc/letsencrypt/live/a.test/privkey.pem`，兩者都不存在
- **THEN** 成功，資料庫存原路徑

#### Scenario: 符號連結

- **WHEN** `pem` 是指向一張合格憑證的符號連結
- **THEN** 成功，資料庫存連結的路徑

#### Scenario: 沒改的舊值

- **WHEN** 既有 server 的 `pem` 指向不是 PEM 的檔，編輯時 `pem` 沒改、只改 `serverName`
- **THEN** 成功

#### Scenario: API 送代號形狀的路徑

- **WHEN** API 送 `pem` 為代號形狀的路徑，不論與現值是否相同
- **THEN** `msg` 為 `certStr.uploadInvalid`，`pem` 為 `<系統暫存目錄>/e596/a.pem`（不是代號形狀、內容合格）時成功

### Requirement: 受限帳號不能寫入反向代理

受限帳號呼叫後台 `/adminPage/server/` 的 `addOver`、`setEnable`、`del`、`importServer`、`editDescr`、`setOrder`、`setLocationDescr`，或對外 API `/api/server/` 的 `insertOrUpdate`、`delete`、`insertOrUpdateLocation`、`deleteLocation` 時，系統 MUST 回 HTTP 200、內容 `{success:false,status:"401",msg:<loginStr.notPermission>}`，資料不變。後台請求在轉發到節點之前檢查。超管照常。

#### Scenario: 後台寫入端點

- **WHEN** 受限帳號以合格的內容 POST `/adminPage/server/addOver`，或呼叫其餘六個後台寫入端點
- **THEN** 都回上述內容，server 筆數與資料不變

#### Scenario: 對外 API

- **WHEN** 以受限帳號的 token 呼叫四個 API 寫入端點
- **THEN** 都回上述內容，資料不變

#### Scenario: 遠端模式

- **WHEN** 遠端模式下，主控端登入的是受限帳號，呼叫 `server/addOver`
- **THEN** 在轉發前被拒，沒有對節點發出請求

#### Scenario: 先上傳再存檔

- **WHEN** 受限帳號先 POST `/adminPage/main/upload` 取得代號，再帶代號呼叫 `addOver`
- **THEN** 上傳成功，`addOver` 回上述內容，`<home>/cert/` 沒有新檔

#### Scenario: 超管

- **WHEN** 超管呼叫同一批端點，或原本的受限帳號改成超管後重新登入再新增
- **THEN** 照常成功

### Requirement: 受限帳號仍可檢視

受限帳號呼叫 `server/pageData`、`server/detail`、`server/getDescr`、`server/getLocationDescr`、`server/testPort`、`main/preview` MUST 照常得到回應。

#### Scenario: 讀取列表

- **WHEN** 非遠端模式，受限帳號 GET `/adminPage/server/pageData`
- **THEN** 回 `success:true`，`obj.superAdmin` 為 false，`records` 與超管看到的相同

#### Scenario: 預覽

- **WHEN** 受限帳號預覽某個 server
- **THEN** 回該 server 的設定文字

### Requirement: 新舊頁對受限帳號唯讀

「可寫」是 `server/pageData` 與主控端本機 `export/pageData` 的 `superAdmin` 都為 true。其他情形都是唯讀，包含本機角色還沒取得、請求失敗或欄位不存在。

唯讀時新舊頁 MUST 沒有新增、匯入、批次刪除、勾選欄、編輯、複製、刪除、上移下移、描述按鈕，這些控制項不在頁面上，不是存在但隱藏。啟用開關 MUST 顯示但停用。搜尋、預覽、測試埠可用，Vue 頁顯示 `spaStr.readOnly`。

#### Scenario: 受限帳號開 Vue 頁

- **WHEN** 受限帳號開 `/adminPage/server`
- **THEN** 新增、匯入、批次刪除，以及每列的編輯、複製、刪除、描述按鈕數量都是 0，預覽與測試埠按鈕存在，看得到 `spaStr.readOnly` 的文字

#### Scenario: 兩個旗標的組合

- **WHEN** `server/pageData` 的 `superAdmin` 為 true、`export/pageData` 的為 false，或 `superAdmin` 欄位不存在，或 `export/pageData` 請求失敗
- **THEN** 都是唯讀，兩個都是 true 時顯示全部控制項

#### Scenario: 受限帳號開舊頁

- **WHEN** 受限帳號開 `/adminPage/server?legacy=1`
- **THEN** 新增、匯入、編輯、複製、刪除、描述按鈕的數量都是 0，啟用開關是停用的

#### Scenario: 遠端模式

- **WHEN** 主控端登入受限帳號，切到以超管帳號登記的節點
- **THEN** Vue 頁與舊頁都和上面兩個受限帳號的情境相同

#### Scenario: 超管

- **WHEN** 非遠端模式，超管開新頁與舊頁
- **THEN** 寫入按鈕都在

### Requirement: server 參數的位置生效

`position` 為 1 的 server 參數 MUST 輸出在 server 區塊內最前面，HTTP 在描述註解之後、`server_name` 之前，TCP／UDP 在第一行 `listen` 之前。HTTP server 有這種參數時，內建轉址與國家檢查（有才輸出） MUST 依序在描述註解之後、這些參數之前，各只出現一次。沒有這種參數時，內建轉址與國家檢查依序在 `listen` 之後、參數之前。`position` 為 0 或 null 的參數留在原本的位置。

#### Scenario: 前置與追加並存

- **WHEN** HTTP server 有參數 `set $a 1`（`position=1`）與 `client_max_body_size 1m`（`position=0`）
- **THEN** `set $a 1;` 在 `server_name` 之前，`client_max_body_size 1m;` 留在原本的位置

#### Scenario: 多筆前置參數

- **WHEN** 有兩筆 `position=1` 的參數
- **THEN** 兩行都在 `server_name` 之前，彼此的先後不變

#### Scenario: TCP／UDP 與範本參數

- **WHEN** TCP 與 UDP server 各有一筆 `position=1` 的參數，或自動套用到 server 的範本參數 `position=1`
- **THEN** 前者在 `listen` 之前，後者同樣在 server 區塊最前面

#### Scenario: 沒有前置參數

- **WHEN** 一個沒有開轉址、`listen` 合格的 server，所有參數的 `position` 都是 0 或 null
- **THEN** 產生的設定與不看 `position` 時逐字相同

#### Scenario: 國家檢查在前置參數之前

- **WHEN** 全域國家規則封鎖 `CN`，HTTP server 有描述 `d1`、依序兩筆 `position=1` 的參數 `set $a 1` 與 `rewrite ^/old$ /new last`、一筆 `position=0` 的 `client_max_body_size 1m`
- **THEN** 依序是 `# d1`、`if ($geo_deny_global = 1)` 與其中的 `return 403;`、`set $a 1;`、`rewrite ^/old$ /new last;`、`server_name`、`listen`、`client_max_body_size 1m;`，`$geo_deny_` 只出現一次

#### Scenario: 轉址、國家檢查與前置參數

- **WHEN** 全域國家規則封鎖 `CN`，HTTP server 開了 SSL（`pem`、`key` 都有值）與 HTTP 轉 HTTPS（`rewriteListen=80`），有一筆 `position=1` 的參數
- **THEN** 依序是 `if ($scheme = http)` 與 `return 301`、國家檢查、該參數、`server_name`、`ssl_certificate`、`listen 80;`，兩段 `if` 各只出現一次

#### Scenario: 只有轉址

- **WHEN** 沒有國家規則，HTTP server 同樣開了 SSL 與 HTTP 轉 HTTPS，有一筆 `position=1` 的 `return 200`
- **THEN** 內建轉址在該參數之前，兩者都在 `server_name` 之前，內建轉址只出現一次

#### Scenario: 站台規則與範本

- **WHEN** 全域規則與該站台的規則都啟用，HTTP server 有自動套用的範本參數與手動選的範本（展開成兩行），都是 `position=1`
- **THEN** 先是該站台的國家檢查（不是全域的），接著是自動套用的參數、手動範本的兩行，都在 `server_name` 之前，每一行各出現一次

#### Scenario: 轉址與國家檢查留在原位

- **WHEN** 全域國家規則封鎖 `CN`，HTTP server 開了 SSL（`pem`、`key` 都有值）與 HTTP 轉 HTTPS，`listen` 為 `443`、`rewriteListen` 為 `80`、`ipv6=0`，參數的 `position` 都是 0 或 null
- **THEN** 產生的設定與不看 `position` 時逐字相同，國家檢查在 `if ($scheme = http)` 之後、參數之前

#### Scenario: 沒有選國家

- **WHEN** 國家規則啟用但沒有選國家，HTTP server 有一筆 `position=1` 的參數
- **THEN** 沒有國家檢查，該參數仍在 `server_name` 之前

#### Scenario: TCP／UDP 沒有國家檢查

- **WHEN** 全域國家規則封鎖 `CN`，TCP 與 UDP server 各有一筆 `position=1` 的參數
- **THEN** 兩個區塊都沒有國家檢查，參數仍在 `listen` 之前

#### Scenario: 前置改寫不繞過國家檢查

- **WHEN** HTTP server 有 `position=1` 的 `rewrite ^/old$ /new last`、回 200 的 location `/new` 與封鎖 `CN` 的國家規則，沒有開 SSL，訪客 IP 都不在白名單，由 nginx 載入設定後請求 `/old`
- **THEN** 來自 `CN` 的訪客得到 403，來自 `TW` 的訪客得到 `/new` 的內容（200）

#### Scenario: 前置參數不影響轉址

- **WHEN** 封鎖 `CN`、訪客 IP 都不在白名單，三個開了 SSL 與 HTTP 轉 HTTPS 的 server 由 nginx 載入，前置參數分別是符合請求路徑的 `rewrite … last`、`return 200`、沒有前置參數，location 都回 200
- **THEN** 三個都是 `CN` 與 `TW` 的 HTTP 請求得到 301，改走 HTTPS 後 `CN` 得到 403、`TW` 得到 200

### Requirement: 刪除時一併刪參數

`server/del`、`/api/server/delete` 刪除 server 時 MUST 一併刪它與它的 location 的參數。`/api/server/deleteLocation` MUST 一併刪該 location 的參數。`id` 的空片段（例如 `,s1`）不得刪到 `serverId` 或 `locationId` 是空字串的其他參數。

#### Scenario: 刪除單一 server

- **WHEN** server `s1` 有 1 個 server 參數，它的 location `L1` 有 1 個參數，另一個 server `s2` 有 1 個參數，刪除 `s1`
- **THEN** `s1` 與 `L1` 的參數都是 0 筆，`s2` 的仍在

#### Scenario: 批次刪除

- **WHEN** `del` 的 `id` 為 `s1,s2`
- **THEN** 兩者的參數都刪掉

#### Scenario: 刪除 location

- **WHEN** 以 `deleteLocation` 刪除 `L1`
- **THEN** `L1` 的參數為 0 筆，同 server 其他 location 的不變

### Requirement: 不存在的 id 回明確錯誤

`server/detail`、`getDescr`、`getLocationDescr`、`setEnable`、`editDescr`、`setLocationDescr`、`setOrder` 找不到資料時 MUST 回 `success:false`、`msg` 為 `serverStr.notExist`，資料不變。`setOrder` 先查 `count` 再查 `id`，`editDescr`、`setLocationDescr` 先檢查描述再查 `id`。刪除不存在的 id 仍回成功。

#### Scenario: 讀取明細

- **WHEN** GET `/adminPage/server/detail?id=nope`
- **THEN** 回 `{success:false,msg:<serverStr.notExist>}`，回應本體不是空的

#### Scenario: 其他端點

- **WHEN** 以 POST 呼叫 `getDescr`、`getLocationDescr`、`setEnable`、`editDescr`、`setLocationDescr`、`setOrder`（`count=1`），`id` 為 `nope`
- **THEN** 都回同樣內容，資料不變，也沒有多出 server 或 location

#### Scenario: 排序沒給 count

- **WHEN** `setOrder` 帶存在的 `id`、不帶 `count`
- **THEN** 回 `success:false`、`msg` 為 `count` 加 `apiStr.notFill`

#### Scenario: 刪除

- **WHEN** `server/del` 帶不存在的 id
- **THEN** 仍回成功

### Requirement: setSeq 不再輸出除錯訊息

上移或下移 server 時，系統 MUST 只交換順序，不在標準錯誤輸出印出除錯訊息或站台名稱。

#### Scenario: 上移一筆

- **WHEN** `setOrder` 上移一筆
- **THEN** 兩筆的 `seq` 交換，標準錯誤輸出沒有 `tagert:` 開頭的行

## MODIFIED Requirements

### Requirement: pageData 可讀，結構固定

GET `/adminPage/server/pageData` MUST 支援 `curr`、`limit`、`keywords`，無需 CSRF header。成功回 `success:true`，`obj` 恰有 `records`、`count`、`curr`、`limit`、`upstreamList`、`upstreamTcpList`、`certList`、`passwordList`、`superAdmin`。`superAdmin` 是布林，為回應這個請求的那一端對帳號的判斷。各筆可省略 null 欄位。

#### Scenario: 讀取列表與表單選項

- **WHEN** 取得含 server、location 與各類選項的成功回應
- **THEN** `records` 含 `id`、`proxyType`、`listen`、`def`、`serverName`、`ssl`、`rewrite`、`http2`、布林 `enable`（null 視為 false）、原文 `descr`、布林 `listenValid`、TCP／UDP 的 `upstreamName`（不存在時空字串或缺鍵均視為空）、`locationCount` 與 `locations`。
- **AND** `locationCount` 計全部啟用列。`locations` 依序列出啟用列，略過 upstream 不存在的類型 2，欄位為 `id`、`path`、`type`、`descr`、`value`、`rootPath`、`returnUrl`、`upstreamType`、`upstreamName`、`upstreamPath`。
- **AND** 兩種 upstream 清單及密碼檔清單每筆只有 `id`、`name`。憑證只有 `id`、`domain`，類型 0／2 在網域附加 `(encryption)`。回應不得含 `wwwList`、密碼檔的 `pass`、`path`、`descr` 或 pem、key 路徑。

#### Scenario: 混合資料

- **WHEN** 以 API 建立描述含換行及空白的 HTTP server，含兩個正常啟用、一個停用、另一個啟用但 upstream 已刪除的類型 2 location，另建 TCP server，無 CSRF header 讀取列表
- **THEN** 成功取得九鍵物件，HTTP 的 `locations` 長度 2、`locationCount` 為 3、描述逐字保留，TCP 顯示對應 upstream 名稱，密碼檔僅有 id 和名稱，無密碼及憑證路徑

#### Scenario: 角色旗標

- **WHEN** 非遠端模式，超管與受限帳號分別讀取 `pageData`
- **THEN** `obj.superAdmin` 分別為 true、false，其餘八鍵的內容相同

#### Scenario: 遠端模式的角色旗標

- **WHEN** 遠端模式，主控端登入受限帳號，節點以超管帳號登記
- **THEN** 轉發回來的 `obj.superAdmin` 為 true，是節點的判斷

### Requirement: 列表工具列與欄位齊全

可寫時，工具列與表格如下。工具列 MUST 提供新增反向代理、匯入、測試埠、批次刪除、搜尋框與搜尋鈕。表格 MUST 有勾選、代理類型、監聽、server 名稱、SSL、代理目標、狀態、描述、操作九欄。唯讀時，工具列 MUST 只有測試埠、搜尋框與搜尋鈕，表格沒有勾選欄、其餘八欄仍在。可寫與唯讀的判斷見「新舊頁對受限帳號唯讀」。本 capability 其他需求裡的寫入操作都以可寫為前提。

#### Scenario: 列表有無資料

- **WHEN** 可寫時開啟 Vue 列表
- **THEN** 每列可預覽、編輯、複製、刪除、上移及下移，無資料時顯示 `commonStr.noData`

#### Scenario: 唯讀列表有無資料

- **WHEN** 唯讀時開啟 Vue 列表
- **THEN** 每列只有預覽，無資料時顯示 `commonStr.noData`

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

#### Scenario: 舊頁匯入

- **WHEN** 在舊頁匯入成功
- **THEN** 先看到結果文字，關閉後列表更新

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

### Requirement: 測試監聽埠

測試埠 MUST 先以 `serverStr.testAllPort` 確認，送出期間停用測試鈕。`testPort` MUST 跳過停用、`proxyType` 不是 0 或 1、`listen` 為空的 server，把 `listen` 的埠以逗號拆開逐段測試，佔用的列在 `serverStr.portUserdList` 之後，無法解析的 `listen` 列在 `serverStr.portUnparsable` 之後，有任一項就回 `success:false`，相同的只列一次。

#### Scenario: 測試結果

- **WHEN** 確認測試並收到 `testPort` 回應
- **THEN** 全部未佔用時短暫顯示 `serverStr.noPortUsed`，回 `success:false` 和佔用清單時以對話框按文字顯示 `serverStr.portUserdList` 與清單直到關閉，斷線或 HTTP 錯誤顯示 `commonStr.errorInfo`

#### Scenario: 只測啟用的 HTTP／TCP

- **WHEN** 埠 P 已被佔用，啟用的 HTTP、停用的 HTTP 與 UDP server 的 `listen` 都是 `P`
- **THEN** `msg` 為 `<serverStr.portUserdList>: P`，只出現一次，只有停用的、UDP 的、`proxyType` 為 null 的 server 用 P 時回成功

#### Scenario: 多段監聽

- **WHEN** `listen` 為 `P,Q`，Q 沒人用
- **THEN** `msg` 列出 `P`，不列 `Q`，`listen` 為 `P-70000` 時不測，列入無法解析

#### Scenario: 無法解析的監聽

- **WHEN** 兩筆舊資料 `listen` 都是 `80,abc`，另一筆 `listen` 為 null
- **THEN** 不丟例外，`msg` 含 `<serverStr.portUnparsable>: 80,abc`，只出現一次

#### Scenario: 含主機段

- **WHEN** `listen` 為 `127.0.0.1:P`
- **THEN** 列出 `127.0.0.1:P`

### Requirement: server 名稱連結

頁面 MUST 取 `server_name` 以空白分隔的第一個名稱，僅在其只含英文字母、數字、點、連字號且 `listen` 埠為單一 1–65535 數字時提供 `http(s)://名稱:埠` 連結，`ssl=1` 用 https，設 `target="_blank"`、`rel="noopener noreferrer"`。

#### Scenario: 有效名稱

- **WHEN** 名稱 `a.test`、監聽 `8080`
- **THEN** 連至 `http://a.test:8080`，啟用 SSL 改用 `https://`，名稱 `a.test b.test`、監聽 `0.0.0.0:80` 且未開 SSL 時連至 `http://a.test:80`

#### Scenario: 無效名稱或埠

- **WHEN** 監聽 `80-90`、首名稱含 `*` 或資料庫裡已有名稱為 `"><img src=x onerror=alert(1)>` 的舊資料
- **THEN** 只顯示原文，無連結且不執行

#### Scenario: 存檔時送出含標記的名稱

- **WHEN** 以 `addOver` 送出名稱 `"><img src=x onerror=alert(1)>`
- **THEN** `msg` 結尾是 `serverName`

### Requirement: location 摘要照字面顯示

摘要 MUST 將路徑、目標和 upstream 名稱當作文字顯示。

#### Scenario: 含標記的內容

- **WHEN** 資料庫裡已有 `path`、`value`、`rootPath`、`returnUrl` 各為 `<img src=x onerror=window.__x=1>` 的舊資料，再以類型 2 引用名稱含 `<b>` 的 upstream
- **THEN** 各處顯示原文，`window.__x` 未定義，摘要沒有 `img` 或 `b` 元素

### Requirement: server SSL 區塊

只有 SSL 選是才顯示 SSL 區塊。區塊 MUST 提供 `serverStr.selectCert` 可搜尋憑證下拉，空清單只有 `commonStr.pleaseSelect`。pem、key 各有路徑顯示、`commonStr.selectPath` 及各自的 `serverStr.uploadPem`、`serverStr.uploadKey`，上傳走 POST `/adminPage/main/upload`。系統 MUST 不提供 POST `/adminPage/server/upload`。HTTP/2 三選一為新寫法、舊寫法、否，TLS 可勾 1.2、1.3。

#### Scenario: 取得憑證路徑

- **WHEN** 選憑證並送出
- **THEN** 透過 `cert/detail` 帶入 pem、key 路徑，分別上傳或使用檔案樹選取也會寫入各自路徑，任一上傳失敗均顯示錯誤

#### Scenario: 轉址選項

- **WHEN** HTTP 開 SSL
- **THEN** 顯示 `serverStr.httpToHttps`，選是顯示轉址 ip 與埠，選否則隱藏兩欄且不送 `rewriteListen`，TCP／UDP 開 SSL 也沒有轉址選項

#### Scenario: 舊上傳端點已移除

- **WHEN** 超管登入、帶 CSRF，POST `/adminPage/server/upload` 帶一個檔
- **THEN** 回 HTTP 404，`<home>/cert/` 沒有新檔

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

#### Scenario: 新舊頁送出的 id

- **WHEN** 在新頁或舊頁編輯後存檔
- **THEN** `locationJson` 原有的每筆含原本的 `id`，複製則不含 `id`

#### Scenario: 舊資料沒有路徑

- **WHEN** 既有一筆 `path` 為 null 的 location，在新頁或舊頁開啟編輯
- **THEN** 都打得開編輯表單，改成 `/x` 送出成功，送出空的 `path` 時 `msg` 結尾是 `location[N].path`
