## MODIFIED Requirements

### Requirement: server 有 Vue 版並預設顯示

`/adminPage/server` MUST 一律顯示 Vue 版；網址帶 `legacy=1`，或以表單 POST 帶 `curr`、`limit`、`_csrf` 時也是 Vue 版，這些參數不起作用。

#### Scenario: 直接開啟

- **WHEN** 開啟 `/adminPage/server`
- **THEN** `#app h1` 顯示 `menuStr.server`，沒有 `#searchForm`

#### Scenario: 帶 legacy=1 開啟

- **WHEN** 已登入，開啟 `/adminPage/server?legacy=1`
- **THEN** `#app h1` 顯示 `menuStr.server`，`#searchForm`、`#windowDiv` 數量都是 0

#### Scenario: 表單 POST

- **WHEN** 已登入，以表單 POST `/adminPage/server`（`curr=2`、`limit=10`、`_csrf`）
- **THEN** `#app h1` 顯示 `menuStr.server`，`#searchForm`、`#windowDiv` 數量都是 0

### Requirement: 列表工具列與欄位齊全

可寫時，工具列與表格如下。工具列 MUST 提供新增反向代理、匯入、測試埠、批次刪除、搜尋框與搜尋鈕。表格 MUST 有勾選、代理類型、監聽、server 名稱、SSL、代理目標、狀態、描述、操作九欄。唯讀時，工具列 MUST 只有測試埠、搜尋框與搜尋鈕，表格沒有勾選欄、其餘八欄仍在。可寫與唯讀的判斷見「反向代理頁對受限帳號唯讀」。本 capability 其他需求裡的寫入操作都以可寫為前提。

#### Scenario: 列表有無資料

- **WHEN** 可寫時開啟 Vue 列表
- **THEN** 每列可預覽、編輯、複製、刪除、上移及下移，無資料時顯示 `commonStr.noData`

#### Scenario: 唯讀列表有無資料

- **WHEN** 唯讀時開啟 Vue 列表
- **THEN** 每列只有預覽，無資料時顯示 `commonStr.noData`

### Requirement: server SSL 區塊

只有 SSL 選是才顯示 SSL 區塊。區塊 MUST 提供 `serverStr.selectCert` 可搜尋憑證下拉，空清單只有 `commonStr.pleaseSelect`。pem、key 各有路徑顯示、`commonStr.selectPath` 及各自的 `serverStr.uploadPem`、`serverStr.uploadKey`，上傳走 POST `/adminPage/main/upload`。系統 MUST 不提供 POST `/adminPage/server/upload`。HTTP/2 三選一為新寫法、舊寫法、否，TLS 可勾 1.2、1.3。pem、key 路徑（編輯帶入、選憑證帶入、檔案樹選到的）與憑證下拉的網域 MUST 照字面顯示，不執行其中的 HTML。

#### Scenario: 取得憑證路徑

- **WHEN** 選憑證並送出
- **THEN** 透過 `cert/detail` 帶入 pem、key 路徑，分別上傳或使用檔案樹選取也會寫入各自路徑，任一上傳失敗均顯示錯誤

#### Scenario: 轉址選項

- **WHEN** HTTP 開 SSL
- **THEN** 顯示 `serverStr.httpToHttps`，選是顯示轉址 ip 與埠，選否則隱藏兩欄且不送 `rewriteListen`，TCP／UDP 開 SSL 也沒有轉址選項

#### Scenario: 舊上傳端點已移除

- **WHEN** 超管登入、帶 CSRF，POST `/adminPage/server/upload` 帶一個檔
- **THEN** 回 HTTP 404，`<home>/cert/` 沒有新檔

#### Scenario: 路徑與網域含標記

- **WHEN** 一筆憑證的網域與 pem、key 檔名都含 `<img src=x onerror=window.__x=1>`，在 `/adminPage/server` 開新增表單、SSL 選是、選這筆憑證並確定，另開一筆以這兩個路徑存檔的 server 的編輯表單
- **THEN** 下拉選項文字等於該網域，pem、key 路徑顯示的文字等於完整路徑，表單內沒有 `img` 元素，`window.__x` 是 undefined

### Requirement: websocket／CORS 原值保留

頁面 MUST 隱藏 websocket／CORS 勾選框，編輯或複製時逐列送回 `detail` 的 `websocket`、`cros` 原值，改路徑或類型亦保留，缺鍵或新增列各送 0。

#### Scenario: 保留啟用設定

- **WHEN** 以 API 建立 `websocket=1`、`cros=1` 的 location，在 `/adminPage/server` 改路徑存檔並複製
- **THEN** 原筆及副本 `detail` 兩欄仍為 1，預覽保留對應設定，新增列兩欄為 0

## REMOVED Requirements

### Requirement: 能回舊頁，舊頁的搜尋與分頁仍留在舊頁

**Reason**: 舊頁與 `?legacy=1` 開關整個拿掉。

**Migration**: 搜尋與分頁用 Vue 列表（「列表搜尋與分頁」），`?legacy=1` 與表單 POST 的新行為寫在「server 有 Vue 版並預設顯示」。

### Requirement: 舊頁搜尋框不再執行注入的內容

**Reason**: 伺服器輸出的舊搜尋框隨舊頁拿掉；Vue 搜尋框不讀網址的 `keywords`（初值是空的），沒有對應的資料，所以不另補情境。

**Migration**: 無。

### Requirement: 舊頁照字面顯示憑證路徑與選單

**Reason**: 舊頁與它的 `#certId`、`#pemPath`、`#keyPath` 一起拿掉。

**Migration**: Vue 表單的照字面顯示改寫在「server SSL 區塊」的新情境。

## RENAMED Requirements

- FROM: `### Requirement: 載入失敗自動回舊頁`
- TO: `### Requirement: 載入失敗顯示訊息`

- FROM: `### Requirement: 新舊頁對受限帳號唯讀`
- TO: `### Requirement: 反向代理頁對受限帳號唯讀`
