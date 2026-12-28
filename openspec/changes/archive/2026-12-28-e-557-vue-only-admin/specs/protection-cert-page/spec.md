## MODIFIED Requirements

### Requirement: 防護與憑證有 Vue 版並預設顯示

系統 MUST 在 `/adminPage/protectionCert` 一律提供 Vue 版防護與憑證頁，並載入 `/js/spa/` 下的 protectionCert 入口；帶 `legacy=1` 或 `certKeywords`（GET 或 POST 都算）時也一樣，這兩個參數不採用。

#### Scenario: 開啟防護與憑證頁

- **WHEN** 開啟 `/adminPage/protectionCert`
- **THEN** 載入 `/js/spa/` 下的 protectionCert 入口；`#app h1` 為 `menuStr.protectionCert`，麵包屑為 `commonStr.home` / `menuStr.protectionCert`；頁面沒有 `.layui-tab`、`#daWindowDiv`、`#certWindowDiv`。

#### Scenario: 帶 legacy=1 開啟

- **WHEN** 超管已登入，開啟 `/adminPage/protectionCert?legacy=1`
- **THEN** 有 `#app h1`，文字為 `menuStr.protectionCert`，`.layui-tab` 的數量是 0。

#### Scenario: 帶 certKeywords 送出

- **WHEN** 超管已登入，以 GET 或 POST（帶有效的 `_csrf`）送出帶 `certKeywords` 的 `/adminPage/protectionCert`
- **THEN** 回應是載入 `/js/spa/` 下 protectionCert 入口的 Vue 版，`certKeywords` 不採用。

### Requirement: 後端與使用者資料照字面顯示

Vue 版 MUST 以純文字顯示後端回傳與使用者輸入的資料，不執行也不渲染其中的 HTML。

#### Scenario: 資料含 HTML 標記

- **WHEN** 有一份名單的名稱為 `<img src=x onerror=window.__x=1>`、另一份白名單有含 `"<b>"` 的 IP、有一筆網域合法但 pem 路徑含 `<i>` 的憑證，切過 6 個分頁並觸發一次黑白衝突訊息
- **THEN** 畫面照字面顯示這些字串，`window.__x` 仍為 undefined，頁面沒有因此渲染出 `<b>`、`<i>`、`<img>` 元素。

#### Scenario: 國家代碼與 DNS 記錄含 HTML 標記

- **WHEN** 國家規則的 countries 與一筆 DNS 記錄的值都是 `<img src=x onerror=window.__x=1>`，開國家存取控制分頁，再到憑證分頁開 `certStr.hostRecords` 對話框
- **THEN** 兩處都照字面顯示這個字串，`window.__x` 為 undefined，頁面沒有多出 `<img>` 元素。

## REMOVED Requirements

### Requirement: 防護與憑證能回舊頁

**Reason**: 舊頁與 `legacy=1` 開關整個拿掉。

**Migration**: 同一個網址改顯示 Vue 頁，憑證搜尋改用憑證分頁的關鍵字框。

### Requirement: 舊頁照字面顯示資料

**Reason**: 三個舊頁都拿掉。

**Migration**: Vue 頁有顯示的資料由「後端與使用者資料照字面顯示」負責。

## RENAMED Requirements

- FROM: `### Requirement: 防護與憑證載入失敗自動回舊頁`
- TO: `### Requirement: 防護與憑證載入失敗顯示訊息`

- FROM: `### Requirement: 舊獨立頁照舊可用`
- TO: `### Requirement: 舊獨立頁網址轉到防護與憑證頁`
