## Purpose

記錄後台「防護與憑證」頁（`/adminPage/protectionCert`）的行為：分頁與 hash，載入失敗與遠端節點版本過舊時顯示的訊息，舊網址 `/adminPage/cert`、`/adminPage/denyAllow` 轉到本頁；IP 資料庫的狀態與下載；國家存取控制規則的編輯；黑白名單與 IP 標籤編輯器；ASN 防護檔位、名錄與封鎖意圖；憑證列表、表單、申請與續簽；金鑰不出現在畫面與讀取回應；後端與使用者資料一律照字面顯示；受限帳號只能看，寫入與下載端點限超管；本頁各端點的輸入驗證與錯誤回應（國家代碼、來源 URL、名單類型、封鎖意圖、手動憑證檔、下載）。

## Requirements

<!-- replaces: 防護與憑證載入失敗自動回舊頁 -->
### Requirement: 防護與憑證載入失敗顯示訊息

入口、分塊或 `/adminPage/i18n` 載入失敗時，Vue 版 MUST 顯示載入失敗訊息與重新載入鈕（有字典用三語，字典失敗用內建英文句），網址不加 `legacy=1`、不導向。`pageData`、`certPage` 回 404：遠端節點模式顯示「節點版本過舊，請先升級」（三語）、不自動重新載入（畫面有手動的重新載入鈕）；本機模式同其他讀取失敗。

#### Scenario: pageData 回 500

- **WHEN** `protectionCert/pageData` 回 500
- **THEN** 顯示 `spaStr.loadFailed`；服務恢復後按 `spaStr.reload`，正常顯示。

#### Scenario: 入口或分塊載入失敗

- **WHEN** 開啟本頁時，protectionCert 的入口或分塊載入失敗
- **THEN** 顯示載入失敗訊息與重新載入鈕，網址不加 `legacy=1`、不導向。

#### Scenario: 語系載入失敗

- **WHEN** 開啟本頁時，`/adminPage/i18n` 載入失敗
- **THEN** 顯示內建英文句的載入失敗訊息與重新載入鈕，網址不加 `legacy=1`、不導向。

#### Scenario: 遠端節點回 404

- **WHEN** 已切到遠端節點，`pageData` 或 `certPage` 回 404
- **THEN** 顯示「節點版本過舊，請先升級」，網址不含 `legacy=1`，不自動重新載入；回 404 的是 `pageData` 時，`pageData` 只請求 1 次。

#### Scenario: 本機回 404

- **WHEN** 本機模式，`pageData` 或 `certPage` 回 404
- **THEN** 同其他讀取失敗：`pageData` 顯示 `spaStr.loadFailed`，`certPage` 顯示 `commonStr.errorInfo`；兩者都可按 `spaStr.reload` 重新載入。

### Requirement: 不載入外部資源

防護與憑證頁 MUST NOT 對外部主機發出請求。

#### Scenario: 開啟防護與憑證頁

- **WHEN** 超管已登入，開啟 `/adminPage/protectionCert` 並逐一切過 6 個分頁
- **THEN** 對非本站主機的請求數是 0。

### Requirement: 舊版 ASN 規則區

ASN 分頁 MUST 在 `asn/list` 有資料時顯示可展開的 `asnStr.legacyTitle` 區塊；為空時，超管仍看到這個區塊，內有 `commonStr.add` 與 0 列的表格，受限帳號不顯示區塊。

#### Scenario: 超管沒有舊版規則

- **WHEN** 超管已登入、`asn/list` 為空，開 ASN 分頁，在 `asnStr.legacyTitle` 區塊按 `commonStr.add`，填合格的 ASN 並提交
- **THEN** 新增前區塊內有 `commonStr.add` 與 0 列的表格；提交後 `asn/list` 的筆數由 0 變 1，區塊的表格有 1 列。

#### Scenario: 受限帳號沒有舊版規則

- **WHEN** 受限帳號已登入、`asn/list` 為空，開 ASN 分頁
- **THEN** 不顯示 `asnStr.legacyTitle` 區塊。

#### Scenario: 有舊版規則

- **WHEN** 有一筆舊版規則
- **THEN** 顯示可展開的 `asnStr.legacyTitle` 區塊，內有 `commonStr.add`、`commonStr.delAll` 與表格，欄位為全選、`asnStr.asn`、`asnStr.orgName`、`asnStr.enable`、`commonStr.operation`。

#### Scenario: 編輯規則

- **WHEN** 按某列的編輯，ASN 填 `x` 並提交
- **THEN** 對話框標題為 `asnStr.editTitle`，提示 `asnStr.invalidAsn`。

#### Scenario: 切換啟用

- **WHEN** 切換某列的啟用開關
- **THEN** 送出 `asn/setEnable`。

#### Scenario: 沒有勾選就批量刪除

- **WHEN** 沒有勾選就按批量刪除
- **THEN** 提示 `commonStr.unselected`。

<!-- replaces: 舊獨立頁照舊可用 -->
### Requirement: 舊獨立頁網址轉到防護與憑證頁

GET 或帶有效 `_csrf` 的 POST `/adminPage/cert` 與 `/adminPage/denyAllow`（已切到遠端節點時由主控端轉址、不轉發給節點）MUST 回 302 到 `/adminPage/protectionCert`，不帶 hash、不自動開對話框；這兩個前綴下的資料端點（例如 `/adminPage/cert/download`）不變。

#### Scenario: 舊獨立頁網址轉址

- **WHEN** 超管已登入，不跟隨轉址，分別 GET `/adminPage/cert`、`/adminPage/denyAllow`
- **THEN** 都回 302，`Location` 的路徑是 `/adminPage/protectionCert`，不含 `#`。

#### Scenario: 資料端點不轉址

- **WHEN** 超管已登入，請求這兩個前綴下的資料端點（例如 `/adminPage/cert/download`）
- **THEN** 不轉址到 `/adminPage/protectionCert`，照資料端點原本的行為回應。

### Requirement: 沒有 pem 的憑證可以編輯

系統 MUST 讓 `pem` 或 `key` 為空（null、缺欄、空字串）的憑證能開編輯表單，開出的是那一筆；取得方式為手動上傳（`type=1`）時，一邊缺值，另一邊的檔名照常顯示；`cert/detail` 回 `obj:null` 時顯示 `commonStr.errorInfo`。

#### Scenario: 編輯沒有 pem 的憑證

- **WHEN** 有一筆經 `/api/cert/addOver` 建立、不帶 pem 的 `type=0` 憑證，按編輯
- **THEN** 對話框正常開啟，pem 與 key 的顯示為空。

#### Scenario: 讀不到憑證

- **WHEN** 按編輯，`cert/detail` 回 `obj:null`
- **THEN** 顯示 `commonStr.errorInfo`。

#### Scenario: 缺一欄或兩欄空字串的憑證

- **WHEN** 只缺 key、只缺 pem、兩欄空字串的 `type=0` 憑證各一筆，在憑證分頁逐筆按編輯
- **THEN** 三次對話框都開啟，網域欄的值是該筆網域，沒有 `commonStr.errorInfo` 提示。

#### Scenario: 手動上傳的憑證只缺 key

- **WHEN** 一筆 `type=1`、只缺 key 的憑證，在憑證分頁按編輯
- **THEN** 對話框開啟，網域欄的值是該筆網域，沒有 `commonStr.errorInfo` 提示；`.pem-path` 的文字是它的 pem 檔名，`.key-path` 是空的。
