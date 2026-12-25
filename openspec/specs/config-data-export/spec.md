# config-data-export Specification

## Purpose

資料匯出、匯入頁與端點的使用權限。本單驗收條件中標 `config-data-export` 的各條歸在這裡。

## Requirements

### Requirement: 匯出頁依權限顯示按鈕

系統 MUST 新增 `export/pageData` 回 `{"superAdmin": <布林>}`；Vue 匯出頁與舊匯出頁（`?legacy=1`）對受限帳號不顯示「資料匯出」「資料匯入」按鈕，改顯示 `exportStr.noPermission` 的翻譯；「日誌匯出」照舊；超管看到全部按鈕（舊行為：所有登入者都看到三個按鈕）。

#### Scenario: 受限帳號的 Vue 匯出頁

- **WHEN** 受限帳號登入，開 `/adminPage/export`
- **THEN** 沒有資料匯出、資料匯入按鈕，有說明文字，有日誌匯出按鈕；GET `/adminPage/export/pageData` 回 `obj.superAdmin` 為 false。

#### Scenario: 受限帳號的舊匯出頁

- **WHEN** 同一帳號，開 `/adminPage/export?legacy=1`
- **THEN** 沒有 `button#dataExport`、`button#dataImport`，有說明文字，有 `button#logExport`。

#### Scenario: 超管看到全部按鈕

- **WHEN** 超管開 `/adminPage/export`
- **THEN** 三個按鈕都在；`pageData` 的 `superAdmin` 為 true。

#### Scenario: 頁面資料請求失敗

- **WHEN** Vitest，`fetchPageData` 被拒（`ApiError`）
- **THEN** 呼叫 `notifyError`；沒有資料匯出、資料匯入按鈕，也沒有說明文字；有日誌匯出按鈕。

### Requirement: 遠端模式下轉發前先檢查匯出權限

系統 MUST 在主控端處於遠端模式（session `localType=remote`）時，讓受限帳號的 `export/dataExport`、`export/dataImport` 請求在主控端就被拒、不轉發給節點，請求另帶 `creditKey` 也一樣；`export/pageData` 一律由主控端回答（舊行為：一律轉發，節點依節點帳號放行）。

#### Scenario: 受限帳號在主控端被拒

- **WHEN** JUnit（`AppFilterTest`）建立 session 帳號 `type=1`、`localType=remote` 的請求打 `/adminPage/export/dataExport`
- **THEN** 回應是 `success:false`、`msg` 為 `exportStr.noPermission` 的 JSON，沒有發出轉發請求（沒有導向 `/adminPage/login/noServer`，handler 沒被呼叫）。

#### Scenario: 帶 creditKey 仍被拒

- **WHEN** 同上，請求另帶一個資料庫裡有效的 `creditKey` 參數
- **THEN** 結果同上。

#### Scenario: 變形路徑帶 creditKey 仍被拒

- **WHEN** JUnit，同一個受限帳號 session（`localType=remote`），帶該帳號有效的 `creditKey`、不帶 CSRF token，POST `/adminPage/export/dataImport;x=1`、`/adminPage//export/dataImport`、`/adminPage/export/dataExport/`、`/adminPage/Export/DataImport`
- **THEN** 每一個都回 `exportStr.noPermission` 的 JSON，沒有轉發。

#### Scenario: pageData 不轉發

- **WHEN** session 帳號 `type=0`、`localType=remote`，GET `/adminPage/export/pageData`、GET `/adminPage/export/pageData/`、POST `/adminPage/Export/PageData;x=1`（帶 CSRF token）
- **THEN** 不轉發（沒有導向 `noServer`），由主控端回 `obj.superAdmin` 為 true。

#### Scenario: requiresLocalSuperAdmin 路徑比對

- **WHEN** 呼叫 `requiresLocalSuperAdmin` 並傳入路徑
- **THEN** 對下列值回 true：`/adminPage/export/dataExport`、`/ADMINPAGE/EXPORT/DATAIMPORT`、`/adminPage/export/dataExport/`、`/adminPage//export/dataImport`、`/adminPage/export/dataImport;x=1`、`/adminPage/export/x/../dataExport`、`/adminPage/./export/dataImport`、`/adminPage/export\dataExport`、`/adminPage/export/dataExport `（結尾空白）；對下列值回 false：`/adminpage/export/logexport`、`/adminpage/export/pagedata`、`/adminpage/export`、`/adminpage/export/dataexportx`、`/adminpage/export/dataimport/x`。

#### Scenario: 原始路徑轉發實測

- **WHEN** E2E，受限帳號已切到 stub 節點，用 Node `http.request` 原樣送出「測試」列的 17 個原始路徑，含 `%74`、`%2f`、`%3b`、`%2e%2e`、`%5c`、`%20` 這類編碼寫法；每個路徑分別帶 CSRF token、帶受限帳號自己的有效 `creditKey` 各送一次
- **THEN** stub 收到 0 個請求。對照組 POST `export/logExport` → stub 收到 1 個請求。

### Requirement: 新增字串三語同步

系統 MUST 讓三份 `messages*.properties` 都有 `exportStr.noPermission`，值與「已決定的做法／i18n」的表相同。此需求為「新增字串三語同步」在 `config-data-export` 的部分，`certStr.*` 兩個鍵由 `cert-dns-credentials` 負責。

#### Scenario: 三語鍵存在且值正確

- **WHEN** 讀三份 `messages*.properties`
- **THEN** `exportStr.noPermission` 鍵存在；`messages_en_US.properties` 的值不含 CJK 字元；簡中與繁中的值用 `\uXXXX` 寫，解碼後與表相同。

### Requirement: 資料匯出限超管

系統 MUST 讓 `export/dataExport` 只有超管能用，以 `getAdmin()` 判斷（session、`creditKey` 對應的帳號）；不是超管就回 `success:false`、`msg` 為 `exportStr.noPermission` 的 JSON，不產生匯出檔。超管匯出的內容不變，其中站台憑證的內容依「匯出與同步只帶入 PEM 的站台憑證內容」處理（舊行為：任何已登入的管理員，或持有任一帳號 `creditKey` 的呼叫者都能匯出）。

#### Scenario: 受限帳號遭拒

- **WHEN** 受限帳號登入，GET `/adminPage/export/dataExport`
- **THEN** 回應是 JSON、`success` 為 false、`msg` 為 `exportStr.noPermission` 的翻譯，沒有 `content-disposition` 附件。

#### Scenario: 超管匯出內容不變

- **WHEN** 超管登入、資料庫有憑證，`aliSecret="e576-secret-aliSecret"`，GET `dataExport`
- **THEN** 附件 JSON 的 `certList` 含 `e576-secret-aliSecret`，頂層鍵集合與修改前相同（含 `acmeZip`、`certZip`）。

#### Scenario: isSuperAdmin 判斷

- **WHEN** JUnit 呼叫 `isSuperAdmin(null)`、`isSuperAdmin(type=1)`、`isSuperAdmin(type=0)`
- **THEN** `isSuperAdmin(null)`、`isSuperAdmin(type=1)` 回 false，`isSuperAdmin(type=0)` 回 true。

### Requirement: 資料匯入限超管

系統 MUST 讓 `export/dataImport` 只有超管能用，判斷方式同上；不是超管就回 `exportStr.noPermission` 的 JSON（`format` 不是 `json` 時也一樣），不讀檔、不寫任何資料（舊行為：任何已登入的管理員都能整表覆寫本機資料）。

#### Scenario: 受限帳號以 format=json 遭拒

- **WHEN** 受限帳號登入、本機有 1 筆 basic，POST `dataImport`（`format=json`，檔案的 `basicList` 為空陣列）
- **THEN** `success:false`、`msg` 為 `exportStr.noPermission` 的翻譯，本機 basic 仍是 1 筆。

#### Scenario: 受限帳號以舊頁 iframe 送法遭拒

- **WHEN** 同一帳號，POST `dataImport`（multipart，不帶 `format`，同舊頁 iframe 的送法）
- **THEN** 回應是 JSON（不是 `text/html` 的 `<script>` 回呼）、`success:false`，本機 basic 仍是 1 筆。

#### Scenario: 超管匯入照舊

- **WHEN** 超管執行 `tests/e2e/62-spa-export.spec.js` 的「import valid file restores data」
- **THEN** 照舊通過。

### Requirement: 匯出與同步只帶入 PEM 的站台憑證內容

`export/dataExport` 與 `remote/getAsycPack` 讀取 server 的 `pem`、`key` 檔案前 MUST 先檢查：檔案是一般檔案、不超過 1 MB，`pem` 的內容有 PEM 憑證，`key` 的內容有 PEM 私鑰標頭。不通過時 MUST 不帶入內容，`pemStr` 或 `keyStr` 留空，記一行警告，其餘照舊。

#### Scenario: pem 指向其他檔案

- **WHEN** server `s1` 的 `pem` 指向內容為 `root:x:0:0` 的檔，`key` 指向合格的私鑰
- **THEN** 該筆 `pemStr` 為 null，`keyStr` 等於檔案內容，`pem` 路徑照舊
- **AND** 日誌有一行含 `server s1 field pem`，不含路徑與檔案內容

#### Scenario: 檔案過大或是目錄

- **WHEN** `pem` 指向 2 MB 的檔或一個目錄
- **THEN** `pemStr` 為 null，不丟例外

#### Scenario: 合格或不存在的檔案

- **WHEN** `pem`、`key` 指向合格的憑證與私鑰
- **THEN** `pemStr`、`keyStr` 等於檔案內容，檔案不存在時兩者為 null、沒有警告

#### Scenario: 匯出檔與同步包

- **WHEN** 資料裡有「pem 指向其他檔案」的 server，超管 GET `/adminPage/export/dataExport` 或 POST `/adminPage/remote/getAsycPack`
- **THEN** 回傳的內容都不含 `root:x:0:0`
