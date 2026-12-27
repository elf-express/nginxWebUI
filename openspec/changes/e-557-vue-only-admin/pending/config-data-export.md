## Requirements

### Requirement: 匯出頁依權限顯示按鈕

系統 MUST 新增 `export/pageData` 回 `{"superAdmin": <布林>}`；匯出頁對受限帳號不顯示「資料匯出」「資料匯入」按鈕，改顯示 `exportStr.noPermission` 的翻譯；「日誌匯出」照舊；超管看到全部按鈕（舊行為：所有登入者都看到三個按鈕）。

#### Scenario: 受限帳號的 Vue 匯出頁

- **WHEN** 受限帳號登入，開 `/adminPage/export`
- **THEN** 沒有資料匯出、資料匯入按鈕，有說明文字，有日誌匯出按鈕；GET `/adminPage/export/pageData` 回 `obj.superAdmin` 為 false。

#### Scenario: 超管看到全部按鈕

- **WHEN** 超管開 `/adminPage/export`
- **THEN** 三個按鈕都在；`pageData` 的 `superAdmin` 為 true。

#### Scenario: 頁面資料請求失敗

- **WHEN** Vitest，`fetchPageData` 被拒（`ApiError`）
- **THEN** 呼叫 `notifyError`；沒有資料匯出、資料匯入按鈕，也沒有說明文字；有日誌匯出按鈕。

### Requirement: 資料匯入限超管

系統 MUST 讓 `export/dataImport` 只有超管能用，判斷方式同上；不是超管就回 `exportStr.noPermission` 的 JSON（`format` 不是 `json` 時也一樣），不讀檔、不寫任何資料（舊行為：任何已登入的管理員都能整表覆寫本機資料）。

#### Scenario: 受限帳號以 format=json 遭拒

- **WHEN** 受限帳號登入、本機有 1 筆 basic，POST `dataImport`（`format=json`，檔案的 `basicList` 為空陣列）
- **THEN** `success:false`、`msg` 為 `exportStr.noPermission` 的翻譯，本機 basic 仍是 1 筆。

#### Scenario: 受限帳號不帶 format 遭拒

- **WHEN** 同一帳號，POST `dataImport`（multipart，不帶 `format`）
- **THEN** 回應是 JSON、`success:false`，本機 basic 仍是 1 筆。

#### Scenario: 超管匯入照舊

- **WHEN** 超管執行 `tests/e2e/62-spa-export.spec.js` 的「import valid file restores data」
- **THEN** 照舊通過。
