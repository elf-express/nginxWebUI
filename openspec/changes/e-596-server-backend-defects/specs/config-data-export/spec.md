## ADDED Requirements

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

## MODIFIED Requirements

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
