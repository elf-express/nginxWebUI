## MODIFIED Requirements

### Requirement: 掃碼驗證後才開啟兩步驗證

`/adminPage/admin/totpSetup`（參數 `id`）成功時 MUST 回 `{ setupId, key, qr }`，`qr` 的規格同 `totpSecret`；這把待驗證金鑰 MUST 只暫存在記憶體，帳號的 `auth` 與 `key` 不變。`totpEnable`（`id`、`setupId`、`code`）的 `code` 符合該金鑰當期或前後各一個時間窗的 6 位數時，MUST 一起寫入 `auth=true` 與該金鑰；不是 6 位數字或不符時回 `loginStr.backError6` 的翻譯，可以再試。帳號不存在或已經開啟時，兩者都回 `commonStr.requestFailed` 的翻譯；產圖失敗回 `commonStr.errorInfo` 的翻譯。設定與關閉時用過的碼 MUST NOT 影響之後的登入。管理員列表的「設定兩步驗證」視窗 MUST 顯示二維碼、金鑰文字與驗證碼欄。取金鑰失敗時 MUST 顯示後端訊息，沒有訊息時顯示 `adminStr.totpLoadFailed`。

#### Scenario: 輸入正確的碼

- **WHEN** 帳號未開啟，按「設定兩步驗證」，用二維碼的金鑰算出正確的 6 位數並送出
- **THEN** 提示 `adminStr.totpEnabled`，該列變成已開啟；沒有既有登入狀態、沒有用「記住我」的新工作階段以帳號密碼登入時要求驗證碼。

#### Scenario: 輸入錯的碼

- **WHEN** 在設定視窗輸入錯的碼並送出
- **THEN** 欄位下方顯示 `loginStr.backError6`，帳號仍未開啟，視窗留著可以再試。

#### Scenario: 中途關掉視窗

- **WHEN** 取得二維碼後直接關掉視窗
- **THEN** 帳號的 `auth` 與 `key` 不變，新的工作階段只用密碼可以登入。

#### Scenario: 設定被拒絕

- **WHEN** 管理員列表開著時，該帳號已被刪除或已經開啟兩步驗證，再按「設定兩步驗證」
- **THEN** 視窗顯示 `commonStr.requestFailed` 與「重試」（`commonStr.retry`），「提交」停用。

#### Scenario: 連不上伺服器

- **WHEN** 按「設定兩步驗證」時連線失敗
- **THEN** 視窗顯示 `adminStr.totpLoadFailed` 與「重試」（`commonStr.retry`），「提交」停用。
