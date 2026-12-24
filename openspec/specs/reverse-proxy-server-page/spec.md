# reverse-proxy-server-page Specification

## Purpose

記錄後台反向代理頁（`/adminPage/server`）的列表、搜尋與分頁、各列操作、新增／編輯／複製表單、SSL 與轉址設定、location 編輯、額外參數與批量輸入的行為，以及 Vue 版載入失敗或使用者指定時回到舊頁的方式。

## Requirements

### Requirement: 列表讀取失敗的處理

從 `/adminPage/server` 讀取 `pageData` 失敗時，頁面 MUST 在 HTTP 404 時自動回舊頁，其他錯誤提供提示及重新載入。

#### Scenario: 服務恢復

- **WHEN** `pageData` 回 500
- **THEN** 顯示錯誤，服務恢復後按重新載入可正常顯示列表

#### Scenario: 端點不存在

- **WHEN** `pageData` 回 404
- **THEN** 自動顯示舊頁，網址含 `legacy=1`

### Requirement: pageData 可讀，結構固定

GET `/adminPage/server/pageData` MUST 支援 `curr`、`limit`、`keywords`，無需 CSRF header。成功回 `success:true`，`obj` 恰有 `records`、`count`、`curr`、`limit`、`upstreamList`、`upstreamTcpList`、`certList`、`passwordList`。各筆可省略 null 欄位。

#### Scenario: 讀取列表與表單選項

- **WHEN** 取得含 server、location 與各類選項的成功回應
- **THEN** `records` 含 `id`、`proxyType`、`listen`、`def`、`serverName`、`ssl`、`rewrite`、`http2`、布林 `enable`（null 視為 false）、原文 `descr`、布林 `listenValid`、TCP／UDP 的 `upstreamName`（不存在時空字串或缺鍵均視為空）、`locationCount` 與 `locations`。
- **AND** `locationCount` 計全部啟用列。`locations` 依序列出啟用列，略過 upstream 不存在的類型 2，欄位為 `id`、`path`、`type`、`descr`、`value`、`rootPath`、`returnUrl`、`upstreamType`、`upstreamName`、`upstreamPath`。
- **AND** 兩種 upstream 清單及密碼檔清單每筆只有 `id`、`name`。憑證只有 `id`、`domain`，類型 0／2 在網域附加 `(encryption)`。回應不得含 `wwwList`、密碼檔的 `pass`、`path`、`descr` 或 pem、key 路徑。

#### Scenario: 混合資料

- **WHEN** 以 API 建立描述含換行及空白的 HTTP server，含兩個正常啟用、一個停用、另一個啟用但 upstream 已刪除的類型 2 location，另建 TCP server，無 CSRF header 讀取列表
- **THEN** 成功取得八鍵物件，HTTP 的 `locations` 長度 2、`locationCount` 為 3、描述逐字保留，TCP 顯示對應 upstream 名稱，密碼檔僅有 id 和名稱，無密碼及憑證路徑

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

### Requirement: 載入失敗自動回舊頁

Vue 入口或語系載入失敗時 MUST 自動回舊頁。

#### Scenario: 入口或語系錯誤

- **WHEN** 開啟 `/adminPage/server` 時 server bundle 回 404 或 `/adminPage/i18n` 回 500
- **THEN** 網址加入 `legacy=1` 並顯示舊頁

### Requirement: 英文語系沒有中文殘留

`lang=en_US` 時 h1、按鈕、標籤與提示 MUST 不含 CJK 字元，模板挑選器使用 `templatePickerStr.*`。簡中、繁中、英文 properties 均 MUST 有 `serverStr.listenInvalid`。

#### Scenario: 英文介面

- **WHEN** 開啟列表、新增視窗的 HTTP、TCP、SSL 設定、五種 location、額外參數、批量輸入、模板挑選、匯入、描述、刪除確認及測試埠確認
- **THEN** 各處標題、按鈕、標籤及提示均無 CJK 字元

### Requirement: 列表工具列與欄位齊全

工具列 MUST 提供新增反向代理、匯入、測試埠、批次刪除、搜尋框與搜尋鈕。表格 MUST 有勾選、代理類型、監聽、server 名稱、SSL、代理目標、狀態、描述、操作九欄。

#### Scenario: 列表有無資料

- **WHEN** 開啟 Vue 列表
- **THEN** 每列可預覽、編輯、複製、刪除、上移及下移，無資料時顯示 `commonStr.noData`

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

預覽 MUST POST `main/preview`，帶 `id` 及 `type=server`。

#### Scenario: 檢視設定

- **WHEN** 按預覽
- **THEN** 以標題 `commonStr.preview` 的唯讀文字框顯示回傳的設定文字

### Requirement: 匯入設定檔

匯入對話框 MUST 提供 `serverStr.importMsg`、路徑輸入框（placeholder `commonStr.filePath`）、可鍵盤聚焦且有 `aria-label` 的檔案樹按鈕、`serverStr.importServer` 與 `commonStr.close`。關閉鈕可關窗，送出中停用匯入鈕。

#### Scenario: 匯入成功

- **WHEN** 選含 server 的設定檔送出
- **THEN** 顯示 `serverStr.importSuccess` 並重新讀取列表，出現新 server

#### Scenario: 檔案錯誤

- **WHEN** 路徑不存在或檔案無法解析
- **THEN** 分別顯示 `serverStr.fileNotExist` 或 `serverStr.importFail`

### Requirement: 測試監聽埠

測試埠 MUST 先以 `serverStr.testAllPort` 確認，送出期間停用測試鈕。

#### Scenario: 測試結果

- **WHEN** 確認測試並收到 `testPort` 回應
- **THEN** 全部未佔用時短暫顯示 `serverStr.noPortUsed`，回 `success:false` 和佔用清單時以對話框按文字顯示 `serverStr.portUserdList` 與清單直到關閉，斷線或 HTTP 錯誤顯示 `commonStr.errorInfo`

### Requirement: server 名稱連結

頁面 MUST 取 `server_name` 以空白分隔的第一個名稱，僅在其只含英文字母、數字、點、連字號且 `listen` 埠為單一 1–65535 數字時提供 `http(s)://名稱:埠` 連結，`ssl=1` 用 https，設 `target="_blank"`、`rel="noopener noreferrer"`。

#### Scenario: 有效名稱

- **WHEN** 名稱 `a.test`、監聽 `8080`
- **THEN** 連至 `http://a.test:8080`，啟用 SSL 改用 `https://`，名稱 `a.test b.test`、監聽 `0.0.0.0:80` 且未開 SSL 時連至 `http://a.test:80`

#### Scenario: 無效名稱或埠

- **WHEN** 監聽 `80-90`、首名稱含 `*` 或名稱為 `"><img src=x onerror=alert(1)>`
- **THEN** 只顯示原文，無連結且不執行

### Requirement: location 摘要照字面顯示

摘要 MUST 將路徑、目標和 upstream 名稱當作文字顯示。

#### Scenario: 含標記的內容

- **WHEN** 以 API 建立 `path`、`value`、`rootPath`、`returnUrl` 各為 `<img src=x onerror=window.__x=1>` 的資料，再以類型 2 引用名稱含 `<b>` 的 upstream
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

只有 SSL 選是才顯示 SSL 區塊。區塊 MUST 提供 `serverStr.selectCert` 可搜尋憑證下拉，空清單只有 `commonStr.pleaseSelect`。pem、key 各有路徑顯示、`commonStr.selectPath` 及各自的 `serverStr.uploadPem`、`serverStr.uploadKey`。HTTP/2 三選一為新寫法、舊寫法、否，TLS 可勾 1.2、1.3。

#### Scenario: 取得憑證路徑

- **WHEN** 選憑證並送出
- **THEN** 透過 `cert/detail` 帶入 pem、key 路徑，分別上傳或使用檔案樹選取也會寫入各自路徑，任一上傳失敗均顯示錯誤

#### Scenario: 轉址選項

- **WHEN** HTTP 開 SSL
- **THEN** 顯示 `serverStr.httpToHttps`，選是顯示轉址 ip 與埠，選否則隱藏兩欄且不送 `rewriteListen`，TCP／UDP 開 SSL 也沒有轉址選項

### Requirement: 編輯與複製不改變設定

編輯與複製 MUST 帶入全部欄位，`detail` 缺鍵或為 null 時 `rewrite=1`、`http2=2`，`def`、`ipv6`、`proxyProtocol`、`ssl` 為 0。未開參數視窗時保留原參數，參數列不送 `id`。`serverJson` 不送 `descr`，`locationJson` 依畫面順序送出，各筆不含 `id`、`serverId`、`descr`，編輯時依相同路徑與類型對回描述。

#### Scenario: 直接存檔

- **WHEN** 以 API 建立含 SSL、server 描述與參數、三個各有參數且其中一個有描述的 location，編輯後不改欄位直接存檔
- **THEN** 預覽逐字不變，三列順序、參數、location 描述及 server 描述保留

#### Scenario: 另存副本

- **WHEN** 複製並在 `serverStr.confirmClone` 確認後以空 id 存檔
- **THEN** 新增一筆，原筆不變，副本沒有 server 或 location 描述，預覽除少了描述產生的 `# ` 註解行外逐字相同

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
