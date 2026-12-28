# reverse-proxy-server-page Specification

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

### Requirement: Vue 列表標出不會產生設定的列

Vue 列表 MUST 僅在 `listenValid=false` 的列於監聽欄標示 `serverStr.listenInvalid`。

#### Scenario: 異常監聽

- **WHEN** 列表包含 `listen=abc` 及其他正常列
- **THEN** 只有該異常列顯示警示標籤

### Requirement: server 有 Vue 版並預設顯示

`/adminPage/server` MUST 預設顯示 Vue 版。

#### Scenario: 直接開啟

- **WHEN** 開啟 `/adminPage/server`
- **THEN** `#app h1` 顯示 `menuStr.server`，沒有 `#searchForm`

### Requirement: 能回舊頁，舊頁的搜尋與分頁仍留在舊頁

頁面 MUST 在 `legacy=1` 或無 `legacy` 參數且 POST 帶 `curr`、`limit`、`_csrf` 時顯示舊頁。

#### Scenario: 搜尋與換頁

- **WHEN** 開啟 `/adminPage/server?legacy=1`
- **THEN** 有 `#searchForm`、`#windowDiv`，無 `#app`，輸入關鍵字搜尋後再換到第 2 頁，每次均保留 `#searchForm`、`.layui-table` 並顯示正確結果

### Requirement: 載入失敗顯示訊息

頁面程式（bundle）、分塊或 `/adminPage/i18n` 載入失敗時，頁面區 MUST 顯示載入失敗訊息與重新載入按鈕；網址不加 `legacy=1`，不轉到別頁。字典可用時訊息取自字典（三語），字典本身載入失敗時顯示內建英文句。

#### Scenario: 程式載入失敗

- **WHEN** server bundle 回 404，開啟 `/adminPage/server`
- **THEN** 頁面區有載入失敗訊息與重新載入按鈕，網址仍是 `/adminPage/server`，`#searchForm` 數量 0

#### Scenario: 字典載入失敗

- **WHEN** `/adminPage/i18n` 回 500，開啟 `/adminPage/server`
- **THEN** 頁面區的載入失敗訊息是內建英文句，網址仍是 `/adminPage/server`

### Requirement: 英文語系沒有中文殘留

`lang=en_US` 時 h1、按鈕、標籤與提示 MUST 不含 CJK 字元，模板挑選器使用 `templatePickerStr.*`。簡中、繁中、英文 properties 均 MUST 有 `serverStr.listenInvalid`。

#### Scenario: 英文介面

- **WHEN** 開啟列表、新增視窗的 HTTP、TCP、SSL 設定、五種 location、額外參數、批量輸入、模板挑選、匯入、描述、刪除確認及測試埠確認
- **THEN** 各處標題、按鈕、標籤及提示均無 CJK 字元

### Requirement: 列表工具列與欄位齊全

可寫時，工具列與表格如下。工具列 MUST 提供新增反向代理、匯入、測試埠、批次刪除、搜尋框與搜尋鈕。表格 MUST 有勾選、代理類型、監聽、server 名稱、SSL、代理目標、狀態、描述、操作九欄。唯讀時，工具列 MUST 只有測試埠、搜尋框與搜尋鈕，表格沒有勾選欄、其餘八欄仍在。可寫與唯讀的判斷見「新舊頁對受限帳號唯讀」。本 capability 其他需求裡的寫入操作都以可寫為前提。

#### Scenario: 列表有無資料

- **WHEN** 可寫時開啟 Vue 列表
- **THEN** 每列可預覽、編輯、複製、刪除、上移及下移，無資料時顯示 `commonStr.noData`

#### Scenario: 唯讀列表有無資料

- **WHEN** 唯讀時開啟 Vue 列表
- **THEN** 每列只有預覽，無資料時顯示 `commonStr.noData`

### Requirement: 列表欄位顯示內容

類型欄 MUST 顯示 `http/https`、`TCP` 或 `UDP`，監聽欄顯示 `listen` 且 `def=1` 時附 `default_server`，空名稱顯示 `serverStr.all`。SSL 欄 MUST 顯示 `serverStr.ssl：是／否`，開啟時另列 `serverStr.httpToHttps` 與 `serverStr.http2` 的是非值，`http2` 為 1 或 2 均顯示是。

#### Scenario: 三種代理

- **WHEN** 建立 `def=1`、SSL 與轉址開啟、HTTP/2 新寫法的 HTTP 及 TCP、UDP 各一筆
- **THEN** HTTP 監聽附 `default_server`，SSL、轉址、HTTP/2 均為是，TCP／UDP 代理目標顯示 `serverStr.server: <upstream 名稱>`

### Requirement: location 摘要只列啟用的，超過 5 筆收合

摘要 MUST 只列 `enable=1` 的路徑，類型 0 附 `value`、1 附 `rootPath`、2 附 `<upstreamType>://<upstream 名稱><upstreamPath>`（`http://` 或 `https://`，找不到 upstream 時省略該列）、4 附 `returnUrl`、3 只有路徑。`locationCount` 超過 5 時 MUST 預設限制外框高度並提供 `commonStr.showAll`。

#### Scenario: 展開五種類型

- **WHEN** 一筆 server 有六個啟用、一個停用的 location，涵蓋五種類型且負載均衡協定為 https
- **THEN** 摘要收合六筆，負載均衡顯示 `https://`，按 `commonStr.showAll` 展開全部六筆

### Requirement: 列表搜尋與分頁

列表 MUST 比對 server 描述、名稱、監聽及 location 描述、值、路徑，依 `seq` 遞減排序，預設每頁 10 筆，支援換頁、跳頁及調整每頁筆數。操作成功重新讀取列表並保留頁碼及搜尋條件。

#### Scenario: 搜尋

- **WHEN** 輸入關鍵字後按搜尋鈕或 Enter
- **THEN** 回第 1 頁並顯示符合條件的結果

#### Scenario: 跨頁刪除

- **WHEN** 共 12 筆，以預設筆數換到第 2 頁並刪除一筆
- **THEN** 仍留在第 2 頁

### Requirement: 列表勾選與全選

表頭與各列勾選框 MUST 有 `aria-label` 或對應 label，全選只作用於本頁。

#### Scenario: 切換全選

- **WHEN** 按表頭勾選框
- **THEN** 本頁全部勾起，再按一次全部取消

### Requirement: server 啟用開關

開關 MUST 以 `commonStr.open`／`commonStr.close` 顯示狀態，切換時 POST `setEnable`，帶 `id` 及 `enable` 1／0。

#### Scenario: 切換結果

- **WHEN** 切換 server 啟用狀態
- **THEN** 成功後狀態改變，失敗則提示錯誤並還原開關

### Requirement: 刪除與批次刪除

單筆刪除 MUST 用 `commonStr.confirmDel` 確認，批次刪除 MUST 先檢查勾選再確認，送出期間停用批次刪除鈕。

#### Scenario: 單筆

- **WHEN** 按刪除並確認
- **THEN** 成功後該筆消失

#### Scenario: 未選取

- **WHEN** 未勾選就按批次刪除
- **THEN** 顯示 `commonStr.unselected`，不開確認框、不發請求

#### Scenario: 批次與斷線

- **WHEN** 勾選兩筆並確認批次刪除
- **THEN** POST `del` 的 `id` 為兩個 id 以逗號連接，成功後兩筆消失，斷線則顯示 `commonStr.errorInfo`，不出現「请求失败」

### Requirement: server 上移下移

排序 MUST 在全部 server 中與相鄰一筆交換順序。

#### Scenario: 上下移動

- **WHEN** 按上移或下移
- **THEN** POST `setOrder`，上移 `count=1`、下移 `count=-1`，列表更新順序並留在同一頁

### Requirement: server 與 location 描述

server 和 location 摘要的描述鈕 MUST 開多行編輯視窗，讀取失敗顯示 `commonStr.errorInfo` 且不開窗。存檔後按鈕 MUST 以 `white-space: pre-wrap` 完整顯示描述，保留換行與連續空白，不截斷。

#### Scenario: 編輯兩種描述

- **WHEN** 按 server 或 location 描述鈕
- **THEN** 空描述分別顯示 `commonStr.edit`、`commonStr.descr`，location 經 `getLocationDescr` 讀取、`setLocationDescr` 寫入，存入 `<svg/onload=alert(1)>` 僅顯示文字且不執行

### Requirement: server 設定預覽

預覽 MUST POST `main/preview`，帶 `id` 及 `type=server`，以標題 `commonStr.preview` 加副標（server 的域名）的唯讀程式碼區顯示回傳的設定文字，有行號、不折行。域名去除空白後為空時不顯示副標。

#### Scenario: 檢視設定

- **WHEN** 按預覽
- **THEN** 以標題 `commonStr.preview` 加副標（server 的域名）的唯讀程式碼區顯示回傳的設定文字

#### Scenario: 有域名的 server

- **WHEN** server 的域名為 `a.example.com`，按預覽
- **THEN** 標題「Preview」，副標 `a.example.com`，內容有行號

#### Scenario: 在 upstream 按預覽

- **WHEN** 在 upstream 按預覽
- **THEN** 沒有副標

#### Scenario: 域名為空的 TCP server

- **WHEN** TCP server 的域名為空，按預覽
- **THEN** 沒有副標，不顯示 `serverStr.all`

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

### Requirement: 新增、編輯、複製按鈕

工具列 `serverStr.add` MUST 開標題 `serverStr.add` 的空白表單。操作欄 `commonStr.edit` MUST 帶入資料，標題為 `serverStr.edit`。讀取 `detail` 失敗顯示 `commonStr.errorInfo` 且不開窗。

#### Scenario: 複製資料

- **WHEN** 按操作欄 `commonStr.clone`
- **THEN** 先以 `serverStr.confirmClone` 確認，再開標題 `serverStr.edit` 的表單，帶入資料並清空 id

### Requirement: 新增 server 的預設值

每次新增 MUST 重設為 HTTP，`def`、`proxyProtocol`、`ipv6` 均不勾，SSL 否、轉址是、HTTP/2 新寫法（2），轉址 ip 空、埠 `80`，TLS 勾選 1.2 和 1.3，密碼檔與 TCP upstream 均選第一項。

#### Scenario: 編輯後新增

- **WHEN** 先編輯轉址 ip 為 `1.2.3.4` 的 server，關閉後再按新增
- **THEN** 轉址 ip 為空，所有欄位均恢復新增預設值

### Requirement: 表單基本欄位與顯示條件

代理類型 MUST 提供 `http/https`、`TCP`、`UDP`，監聽 ip 和埠的 placeholder 分別為 `serverStr.ipDefault`、`serverStr.port`，SSL 下拉一直顯示。只有 HTTP 顯示 server 名稱（placeholder 為 `serverStr.example` 後接 `: www.baidu.com`）與密碼檔下拉（第一項 `serverStr.noPass`）。

#### Scenario: 保留不同類型資料

- **WHEN** 填寫 HTTP 後切換到 TCP 或 UDP
- **THEN** 隱藏名稱與密碼檔，顯示 TCP upstream 下拉，清單空時只有 `serverStr.noUpstream`，SSL 仍可選，切回 HTTP 保留原輸入。從 TCP／UDP 切到 HTTP 再切回時，已選取的 upstream 仍保留

### Requirement: default_server、proxy protocol、ipv6 三個勾選

`default_server`、`proxy protocol`、`serverStr.ipv6` MUST 預設不勾，勾選後 `detail` 中對應 `def`、`proxyProtocol`、`ipv6` 為 1，編輯時還原。前兩項在 `listen` 附加 `default_server`、`proxy_protocol`。IPv6 MUST 保留原行並新增帶相同後綴的 `listen [::]:<埠>`，輸出轉址時另加 `listen [::]:<轉址埠>`。

#### Scenario: 雙協定監聽

- **WHEN** `listen=0.0.0.0:80` 並勾 `def` 與 `ipv6` 後存檔
- **THEN** 預覽同時有 `listen 0.0.0.0:80 default_server` 與 `listen [::]:80 default_server`

### Requirement: 監聽與轉址的 ip＋埠拆合

`listen` 與 `rewriteListen` MUST 分別 trim ip 與埠後組合。ip 空時只送埠，有值則送 `ip:埠`，ip 含 `:` 時加方括號。編輯時以最後一個 `:` 分開並去掉方括號。

#### Scenario: 組合

- **WHEN** 監聽 ip `::1`、埠 `8443`，轉址 ip `::1`、埠 `80`
- **THEN** 送 `listen=[::1]:8443`、`rewriteListen=[::1]:80`，監聽 ip 留空、埠 `80` 或 `80 ` 時只送 `80`

#### Scenario: 拆開

- **WHEN** 編輯 `[::1]:8443`、`0.0.0.0:80-90` 或轉址 `rewriteListen=1.2.3.4:8080`
- **THEN** 分別帶入 `::1` 與 `8443`、`0.0.0.0` 與 `80-90`、轉址 `1.2.3.4` 與 `8080`

### Requirement: 表單送出前的檢查

表單 MUST 在送出前檢查監聽埠，僅 HTTP 開啟 SSL 及轉址時檢查非空轉址埠。TCP／UDP 必選 upstream。檢查失敗不送出，`addOver` 送出中停用提交鈕。 格式檢查 MUST 取最後一個 `:` 後的埠字串，沒有 `:` 時取整串，不驗主機段。以逗號分隔，不得有空項，每項為 `N` 或 `N-M`，端點為 1–65535 的十進位整數，不含空白或正負號，範圍可遞增或遞減。

#### Scenario: 監聽與 upstream

- **WHEN** 監聽埠空、填 `abc`，或 TCP／UDP 未選 upstream
- **THEN** 分別顯示 `serverStr.noPort`、`serverStr.listenInvalid`、`serverStr.noTcpUpstream`

#### Scenario: 轉址

- **WHEN** HTTP 開啟 SSL 和轉址且轉址埠為 `abc`
- **THEN** 提示 `serverStr.listenInvalid` 並阻止提交，留空可成功存檔，SSL 關閉時隱藏的轉址埠不阻擋提交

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

#### Scenario: 編輯送出的 id

- **WHEN** 在 `/adminPage/server` 編輯後存檔
- **THEN** `locationJson` 原有的每筆含原本的 `id`，複製則不含 `id`

#### Scenario: 舊資料沒有路徑

- **WHEN** 既有一筆 `path` 為 null 的 location，在 `/adminPage/server` 開啟編輯
- **THEN** 打得開編輯表單，改成 `/x` 送出成功，`path` 留空時頁面提示 `serverStr.noFill`、不送出；直接呼叫 `addOver` 送空的 `path` 時，`msg` 結尾是 `location[N].path`

### Requirement: server 額外參數

`serverStr.serverParm` MUST 開標題 `serverStr.extParm` 的視窗，提供 `serverStr.addParm` 一般列、`serverStr.addTemplate` 模板引用列、`serverStr.addTemplateAsParam` 展開模板為一般列、`serverStr.batchInput`。各列可編輯名稱、值、位置（追加／前置），可刪除、上移、下移。

#### Scenario: 寫回與丟棄

- **WHEN** 加入一般列、引用及展開模板，調位置、排序、刪除後按 `commonStr.submit` 並存檔
- **THEN** `detail` 參數與順序符合輸入，改按 `commonStr.close` 則丟棄變更，模板名 `<img src=x onerror=alert(1)>` 按原文顯示且不執行

### Requirement: 批量輸入用在 server 參數

批量輸入視窗 MUST 有標題 `serverStr.batchInputTitle`、說明 `serverStr.batchInputHint`、範例、文字框、`serverStr.batchInputConfirm` 與 `commonStr.close`。 一般行 MUST 去掉結尾分號，以第一個空白切分名稱與值。從未閉合的 `{` 到配對的 `}` 合併成一筆，第一個詞為名稱，值保留換行和內部分號。引號內、`${var}` 及詞首 `#` 註解內的大括號不計入配對。大括號不成對時提示 `serverStr.batchInputUnbalanced` 後逐行加入並關閉，空白內容直接關閉且不加列。

#### Scenario: 一般行與區塊

- **WHEN** 確認含一般行、`if` 區塊及分號後 `#` 註解的內容
- **THEN** 按解析規則建立參數列，預覽保留區塊換行與內部分號，註解內的大括號不影響分組

#### Scenario: 不成對或空白

- **WHEN** 確認大括號不成對的內容
- **THEN** 提示 `serverStr.batchInputUnbalanced` 後逐行加入並關閉，若只輸入空白則直接關閉且不加列

### Requirement: location 區與每列的控制項

頁面 MUST 僅在 HTTP 顯示 location 區及 `serverStr.addLocation`，TCP／UDP 不顯示。表頭為狀態、監聽路徑、代理類型、代理目標、操作。類型依序為動態代理、靜態、負載均衡、重導向、空白。每列有 `serverStr.extParm`、刪除、上移、下移。

#### Scenario: 新增預設列

- **WHEN** 按新增 location
- **THEN** 新列啟用、路徑 `/`、類型動態代理，目標留空時顯示 `serverStr.noFill` 並阻止送出。填妥目標網址並存檔後 `detail` 為 `enable=1`、`path=/`、`type=0`、`rootType=root`、`upstreamType=http`、`header=1`、`headerHost=$host`、`returnPath=0`、`websocket=0`、`cros=0`

### Requirement: location 五種類型的欄位

表單 MUST 依 location 類型顯示對應欄位。動態代理及負載均衡的 Host header 預設勾選，提供 `$host`（預設）、`$http_host`、`$host:$proxy_port`、`$host:$server_port`。

#### Scenario: 動態代理與負載均衡

- **WHEN** 選動態代理後切換負載均衡
- **THEN** 動態代理有目標網址（placeholder 為 `serverStr.example` 後接 `：http://127.0.0.1:8080`），負載均衡有 `http`（預設）／`https`、upstream 下拉（空清單顯示 `serverStr.noUpstream`）、附加路徑（placeholder `serverStr.extPathTips`），兩者都有 Host header

#### Scenario: 靜態

- **WHEN** 選靜態
- **THEN** 可選 `root`（預設，`serverStr.rootModel`）或 `alias`（`serverStr.aliasModel`），有路徑、可聚焦且有 `aria-label` 的檔案樹按鈕、預設頁（placeholder `serverStr.defaultPage`）

#### Scenario: 重導向與空白

- **WHEN** 選重導向再切換空白
- **THEN** 重導向有網址與預設不勾的 `serverStr.returnPath`，空白無目標欄位

### Requirement: location 各欄有可讀名稱

每列 location 控制項 MUST 有 `aria-label` 或對應 label，以該欄 i18n 文字命名。

#### Scenario: 逐欄辨識

- **WHEN** 檢視啟用開關、路徑、類型、各類型的輸入與下拉以及 Host header 勾選框
- **THEN** 每個控制項都有對應的可讀名稱

### Requirement: location 必填檢查

送出前 MUST 檢查每列路徑及當前類型的必填欄位。

#### Scenario: 缺少必填值

- **WHEN** 路徑空、動態目標網址空、靜態路徑空、負載均衡未選 upstream 或重導向網址 trim 後空白
- **THEN** 均提示 `serverStr.noFill` 且不送出，切換類型後先前類型的空欄不阻擋提交

### Requirement: location 順序與停用

上移下移 MUST 只調整畫面順序，存檔按畫面順序重建，停用列仍可編輯。

#### Scenario: 排序及停用

- **WHEN** 調換三列後存檔，再停用一列並存檔
- **THEN** 預覽依畫面順序排列，停用列不出現在預覽或列表摘要，重新編輯仍存在且為停用

### Requirement: websocket／CORS 原值保留

Vue 與 `?legacy=1` 舊頁 MUST 隱藏 websocket／CORS 勾選框，編輯或複製時逐列送回 `detail` 的 `websocket`、`cros` 原值，改路徑或類型亦保留，缺鍵或新增列各送 0。

#### Scenario: 保留啟用設定

- **WHEN** 以 API 建立 `websocket=1`、`cros=1` 的 location，在 Vue 或舊頁改路徑存檔並複製
- **THEN** 原筆及副本 `detail` 兩欄仍為 1，預覽保留對應設定，新增列兩欄為 0

### Requirement: location 參數與批量輸入

每列 `serverStr.extParm` MUST 開啟參數視窗，只寫回該列。批量輸入與 server 參數採相同解析規則。 一般行 MUST 去掉結尾分號，以第一個空白切分名稱與值。從未閉合的 `{` 到配對的 `}` 合併成一筆，第一個詞為名稱，值保留換行和內部分號。引號內、`${var}` 及詞首 `#` 註解內的大括號不計入配對。大括號不成對時提示 `serverStr.batchInputUnbalanced` 後逐行加入並關閉，空白內容直接關閉且不加列。

#### Scenario: 分列保存

- **WHEN** 兩列各自加入不同參數，選一筆前置並存檔
- **THEN** 各自寫入對應 location，互不覆蓋，前置參數在預覽中排在該 location 內容之前

#### Scenario: 批量建立

- **WHEN** 在單列批量貼入一般行與多行區塊
- **THEN** 一般行各成一列，配對區塊各成一列，預覽保留區塊換行及內部分號

### Requirement: 舊頁搜尋框不再執行注入的內容

舊頁搜尋框 MUST 跳脫 `keywords` 的屬性輸出，保留搜尋原文且不執行。

#### Scenario: 搜尋字串含標記

- **WHEN** 開啟 `/adminPage/server?legacy=1&keywords="><img src=x onerror=window.__x=1>`
- **THEN** `window.__x` 未定義，搜尋框值為 `"><img src=x onerror=window.__x=1>`

### Requirement: 舊頁照字面顯示憑證路徑與選單

`/adminPage/server?legacy=1` MUST 照字面顯示 server 的 pem、key 路徑、選憑證帶入的路徑、檔案選擇器選到的路徑，以及憑證選單的 id 與網域，不執行其中的 HTML。「沒有執行」＝操作後 `window.__x` 仍是 undefined。

#### Scenario: 憑證選單的 id 與網域含標記

- **WHEN** 一筆 `type=1` 憑證，id 是 `f">` 接 `<img src=x onerror=window.__x=1>`、網域是 `</option></select>` 接 `<img src=x onerror=window.__x=1>`，開頁
- **THEN** 沒有執行；`#certId` 有一個選項，`value` 等於那個 id、文字等於那個網域。

#### Scenario: 選憑證帶入的路徑含標記

- **WHEN** 手動憑證的檔名是 `<img src=x onerror=window.__x=1>` 接 `.pem`、`<img src=x onerror=window.__x=1>` 接 `.key`，在 server 表單選擇憑證、選這筆、確定
- **THEN** `#pemPath`、`#keyPath` 的文字是完整路徑；沒有執行。

#### Scenario: 編輯時的路徑含標記

- **WHEN** 一筆 server 的 `pem`、`key` 是上一例的兩個路徑，按編輯
- **THEN** 兩個文字是這兩個路徑；沒有執行。

#### Scenario: 檔案選擇器選到的路徑含標記

- **WHEN** 伺服器上有檔名 `<img src=x onerror=window.__x=1>` 接 `.pem` 的檔，用 pem 的選擇路徑選它、再用 key 的選擇路徑選它
- **THEN** `#pemPath`、`#keyPath` 的文字依序是完整路徑；沒有執行。

#### Scenario: 路徑都空

- **WHEN** server 的 `pem`、`key` 都空，按編輯
- **THEN** 表單打開，兩個文字是空的。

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

### Requirement: HTTP 反向代理存檔失敗時資料不變

儲存 HTTP 反向代理時，server、它的參數、location 與 location 的參數 MUST 全部寫入，或在任何一步出錯時全部維持存檔前的內容。錯誤 MUST 照原樣往外丟，不得當成存檔成功。

#### Scenario: 更新時資料庫拒絕其中一筆參數

- **WHEN** 已有一個 HTTP server，`descr` 為 `before`，有 1 筆 server 參數 `X-Old` 與 1 個帶參數 `L-Old` 的 location `/old`，資料庫會拒絕名稱為 `BAD` 的參數，以同一個 id 存檔，`descr` 改 `after`、server 參數改 `X-New`、location 改 `/new` 並帶參數 `BAD`
- **THEN** 丟出錯誤，server、location 與參數的每一列每一欄都和存檔前相同

#### Scenario: 更新時 location 參數不是陣列

- **WHEN** 已有一個 HTTP server，`descr` 為 `before`，有 1 筆 server 參數 `X-Old` 與 1 個帶參數 `L-Old` 的 location `/old`，超管 POST `/adminPage/server/addOver`，`descr` 改 `after`，location 改 `/new` 且 `locationParamJson` 為 `{"a":1}`
- **THEN** 回應不是 `success:true`，`/adminPage/server/detail` 的內容和存檔前完全相同

#### Scenario: 新增時資料庫拒絕其中一筆參數

- **WHEN** 沒有任何 server，資料庫會拒絕名稱為 `BAD` 的參數，新增一個 location 帶參數 `BAD` 的 HTTP server
- **THEN** 丟出錯誤，server、location 與參數都是 0 筆

#### Scenario: 失敗後再存一次

- **WHEN** 已有一個 HTTP server，上一次存檔因資料庫拒絕名稱為 `BAD` 的參數而失敗，再以合格的內容存檔
- **THEN** 存檔成功，server、location 與參數都是新內容

### Requirement: TCP／UDP 反向代理存檔失敗時資料不變

儲存 TCP／UDP 反向代理時，server 與它的參數，以及改存前的 location 與 location 的參數，MUST 在任何一步出錯時全部維持存檔前的內容。錯誤 MUST 照原樣往外丟，不得當成存檔成功。

#### Scenario: 更新 TCP server 時參數不是陣列

- **WHEN** 已有一個指向 TCP 負載均衡的 TCP server，`descr` 為 `before`，有 1 筆參數 `X-Old`，超管 POST `/adminPage/server/addOver`，`proxyType` 為 1、負載均衡不變、`descr` 改 `after`、`serverParamJson` 為 `{"a":1}`
- **THEN** 回應不是 `success:true`，`/adminPage/server/detail` 的內容和存檔前完全相同

#### Scenario: HTTP server 改存成 TCP 時參數不是陣列

- **WHEN** 已有一個 HTTP server，`descr` 為 `before`，有 1 筆 server 參數 `X-Old` 與 1 個帶參數 `L-Old` 的 location `/old`，改存成 TCP 並指向存在的 TCP 負載均衡，`serverParamJson` 為 `{"a":1}`
- **THEN** 存檔失敗，server、location 與參數都和存檔前相同，`/old` 與 `L-Old` 仍在

### Requirement: 設定檔匯入寫入失敗時一個都不留

匯入設定檔時，檔案中可匯入的 server MUST 全部寫入，或在任何一個寫入失敗時一個都不寫入，並回 `success:false`、`msg` 為 `serverStr.importFail`。欄位不合格或重複的 server MUST 只略過，不算失敗。

#### Scenario: 其中一個 server 寫入失敗

- **WHEN** 沒有任何 server，資料庫會拒絕 `server_name` 為 `a.test` 的資料，匯入依序有 `a.test`、`b.test` 的檔案
- **THEN** 匯入失敗，server、location 與參數都是 0 筆

#### Scenario: 排除原因後再匯入同一份檔案

- **WHEN** 沒有任何 server，匯入依序有 `a.test`、`b.test` 的檔案時因資料庫拒絕 `a.test` 而失敗，解除資料庫的限制後再匯入同一份檔案
- **THEN** 匯入 2 個，略過 0 個

#### Scenario: 檔案含欄位不合格的 server

- **WHEN** 沒有任何 server，資料庫正常，匯入有三個 server 的檔案，第二個的 `listen` 是不合格的 `[zz]:80`
- **THEN** 匯入 2 個，略過 1 個

### Requirement: 表單送出前擋下產生不出設定的轉址埠

Vue 版反向代理表單在類型為 HTTP、開啟 SSL 與 HTTP 轉 HTTPS、轉址埠非空時，轉址埠通過現有格式檢查後 MUST 還要通過：合併後的值以 `unix:` 開頭（不分大小寫）時沒開 IPv6 才合格，其他情況埠字串必須是單一埠或前不大於後的範圍。不合格時 MUST 以浮動提示顯示 `serverStr.rewriteListenInvalid` 的文字，不送出存檔請求，表單不關。

「表單送出前的檢查」中轉址埠「範圍可遞增或遞減」指格式檢查，與本條不一致時以本條為準。

#### Scenario: 產生不出設定的轉址埠

- **WHEN** 「反向代理」頁開新增表單，類型 HTTP，監聽埠 `443`，SSL 選「是」，HTTP 轉 HTTPS 開啟，轉址埠填 `80,81` 按儲存，另一次填 `90-80`
- **THEN** 浮動提示顯示 `serverStr.rewriteListenInvalid` 的文字，沒有送出 `addOver` 請求，表單仍開著

#### Scenario: 由小到大的範圍

- **WHEN** 同樣的表單，轉址埠改成 `80-90` 按儲存
- **THEN** 送出 `addOver`，存檔成功，列表多一筆

#### Scenario: unix 開頭加 IPv6

- **WHEN** 同樣的表單，轉址 IP 填 `unix`、轉址埠填 `80`，勾選 IPv6 按儲存，再取消 IPv6 按儲存
- **THEN** 勾選時顯示 `serverStr.rewriteListenInvalid` 的文字、不送出，取消後送出

#### Scenario: 格式的錯誤在前

- **WHEN** 同樣的表單，轉址埠填 `abc` 按儲存
- **THEN** 顯示 `serverStr.listenInvalid` 的文字

#### Scenario: 關閉轉址後不檢查

- **WHEN** 同樣的表單，轉址埠先填 `80,81`，再把 HTTP 轉 HTTPS 關閉，按儲存
- **THEN** 不檢查轉址埠，照常送出，請求不帶 `rewriteListen`

#### Scenario: 主要監聽埠的規則不變

- **WHEN** 新增表單，類型 HTTP，SSL 選「是」，HTTP 轉 HTTPS 開啟，監聽埠填 `80,81`、轉址埠留預設 `80`，按儲存
- **THEN** 照常送出
