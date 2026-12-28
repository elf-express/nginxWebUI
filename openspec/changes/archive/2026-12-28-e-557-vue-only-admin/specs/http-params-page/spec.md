## MODIFIED Requirements

### Requirement: http 有 Vue 版並預設顯示

伺服器 MUST 對 `/adminPage/http` 提供 Vue http 頁並載入 /js/spa/ 下的 http 入口，網址帶 `legacy=1` 時也一樣。

#### Scenario: 開啟 /adminPage/http

- **WHEN** 開啟 /adminPage/http
- **THEN** #app h1 顯示 menuStr.http，麵包屑顯示 commonStr.home / menuStr.http，頁內沒有 .layui-collapse 或 #windowDiv。

#### Scenario: 開啟 /adminPage/http?legacy=1

- **WHEN** 已登入，開啟 `/adminPage/http?legacy=1`
- **THEN** `#app h1` 顯示 `menuStr.http`，麵包屑顯示 `commonStr.home` / `menuStr.http`，`.layui-collapse`、`#windowDiv` 各 0 個。

### Requirement: http 載入失敗顯示訊息

http bundle、chunk 或 `/adminPage/i18n` 載入失敗時，頁面區 MUST 顯示失敗訊息與重新載入鈕（字典三語；字典失敗用內建英文句）；`http/pageData` 在遠端模式回 404 MUST 顯示「節點版本過舊，請先升級」、不自動重新載入（畫面有手動的重新載入鈕），其餘失敗顯示 `spaStr.loadFailed` 與 `spaStr.reload`；都不加 `legacy=1`、不轉頁。

#### Scenario: 開啟 /adminPage/http，http bundle 回 404 或 /adminPage/i18n 回 500

- **WHEN** 開啟 /adminPage/http，http bundle 回 404 或 /adminPage/i18n 回 500
- **THEN** 頁面區顯示失敗訊息與重新載入鈕（字典失敗時是內建英文句），不轉頁，網址不含 legacy=1。

#### Scenario: http/pageData 回 500

- **WHEN** http/pageData 回 500
- **THEN** 顯示 spaStr.loadFailed，服務恢復後按 spaStr.reload 可正常顯示。

#### Scenario: http/pageData 回 404

- **WHEN** http/pageData 回 404
- **THEN** 遠端模式下顯示「節點版本過舊，請先升級」，有手動的重新載入鈕、不自動重新載入，網址不含 legacy=1。

#### Scenario: 本機 pageData 回 404

- **WHEN** 本機模式，http/pageData 回 404
- **THEN** 顯示 spaStr.loadFailed 與 spaStr.reload，網址不含 legacy=1。

### Requirement: http 端點缺參數或資料不存在時回明確錯誤

`http/addGiudeOver` 沒帶 `logStatus`、`mimeTypes` 時 MUST 視為 false；沒帶 `json` MUST 回 `commonStr.IncompleteEntry`；`http/detail` 的 id 查不到 MUST 回新鍵 `httpStr.paramNotExist`＝「找不到這筆參數，可能已被刪除。／找不到这条参数，可能已被删除。／This parameter no longer exists.」。舊值：`addGiudeOver` 丟 NullPointerException、回應內容是空的；`detail` 回 `success:true` 但沒有 `obj`。原因：錯誤要有明確訊息，與實際行為一致。遷移方式：不需要，既有資料不動。

#### Scenario: 超管 POST `http/addGiudeOver`（只帶 `json=[]`）

- **WHEN** 超管 POST `http/addGiudeOver`（只帶 `json=[]`）
- **THEN** `success:true`，沒有新增 `access_log`、`include mime.types` 與 WebSocket 相關參數。

#### Scenario: 超管 POST `http/addGiudeOver`，不帶任何參數

- **WHEN** 超管 POST `http/addGiudeOver`，不帶任何參數
- **THEN** `success:false`、`commonStr.IncompleteEntry`。

#### Scenario: GET `http/detail?id=nope`

- **WHEN** GET `http/detail?id=nope`
- **THEN** `success:false`、`httpStr.paramNotExist`；Vue 頁按編輯時顯示這句、不開表單。

### Requirement: http 分組表格

表格 MUST 依序顯示非空的 base、realip、geoip、gzip、brotli、headers、proxy、logging、自訂組、模板動態組，初始全部展開。組名以文字顯示，不當成 HTML。每組顯示 displayName、筆數、灰字說明及適用的 moduleNote（geoip 用 httpGroup.moduleGeoip2，brotli 用 httpGroup.moduleBrotli）。表頭為 commonStr.name、commonStr.value、serverStr.status、commonStr.operation。

#### Scenario: 載入預設參數、自訂參數及模板動態組參數

- **WHEN** 載入預設參數、自訂參數及模板動態組參數
- **THEN** 各組按指定順序呈現，可獨立收合及展開，組與列均沒有勾選框。

#### Scenario: 名稱或值含標記

- **WHEN** 名稱或值含標記
- **THEN** 以純文字顯示；含 script 標記的值不執行程式，window.__x 保持未定義。

#### Scenario: 組名含標記

- **WHEN** 資料庫有一筆參數的 `groupName` 是 `"><b id=g1>`，超管開 `/adminPage/http`
- **THEN** 該組標題的文字等於原組名，頁面沒有 `#g1`。

### Requirement: http 參數刪除

刪除參數前 MUST 顯示 commonStr.confirmDel 確認框。送出的 `id` MUST 與資料庫裡的 id 逐字相同，不執行其中的內容。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 確認刪除

- **WHEN** 確認刪除
- **THEN** POST del 並送出 id，成功後該筆消失，不整頁重新載入。

#### Scenario: 取消刪除

- **WHEN** 取消刪除
- **THEN** 不送出請求。

#### Scenario: id 含引號

- **WHEN** 有一筆 id 為 `e773q');window.__e773q=1;('` 的參數，超管在 `/adminPage/http` 按它的刪除並確認
- **THEN** `http/del` 送出的 `id` 等於這個字串，`window.__e773q` 未定義。

## REMOVED Requirements

### Requirement: http 能回舊頁

**Reason**: 舊 http 頁刪除，`legacy=1` 不再有作用。

**Migration**: 帶 `legacy=1` 開啟時看到 Vue 頁，寫進「http 有 Vue 版並預設顯示」。

### Requirement: 舊版 http 頁的 id 照字面輸出

**Reason**: 舊 http 頁刪除。

**Migration**: 無，Vue 頁不顯示 id，只放在列的屬性，所以 Vue 需求不加情境。

### Requirement: 舊版 http 頁的操作送出原本的 id

**Reason**: 舊 http 頁刪除，沒有對象。

**Migration**: 無。

### Requirement: 舊版 http 頁批次刪除失敗訊息有三語

**Reason**: 舊 http 頁刪除，Vue http 頁沒有批次刪除（「http 工具列齊全」）。

**Migration**: 無。

## RENAMED Requirements

- FROM: `### Requirement: http 載入失敗自動回舊頁`
- TO: `### Requirement: http 載入失敗顯示訊息`
