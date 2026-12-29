## Why

超管在 SSO 設定頁（`/adminPage/sso`）存過自訂的回呼位址後，再開頁欄位會被目前網址蓋掉；回呼位址清空也能存成功。Spec [E-928](https://linear.app/elf-express/issue/E-928) 決定預填上次存的位址、清空時不給存。現在的規格 `sso-settings-page` 仍寫開頁一律預填目前網址，也沒有寫 `pageData` 與空白儲存的行為。

## What Changes

- 規格 `sso-settings-page` 修改 1 條「SSO 回呼位址可編輯」：開頁預填存過的位址，沒存過才預填目前網址；存後重載拿不到值時保留欄位現值。
- 新增 3 條：
  - SSO 設定資料回傳已存的回呼位址。
  - 儲存時回呼位址空白就拒絕：伺服器不寫入任何設定；回呼有效時，其餘五個必要欄位仍可清空以停用 SSO。
  - 回呼位址空白時不送出：頁面提示必填。
- 後端由 [E-905](https://linear.app/elf-express/issue/E-905) 修改，前端由 [E-920](https://linear.app/elf-express/issue/E-920) 修改；本 change 只記錄規格差異，由 `E-905` 撰寫、`E-920` 歸檔。

## Impact

- 影響範圍：SSO 設定頁、`sso/pageData`（多回 `callbackUrl`）、`sso/save`（拒絕空白的回呼位址）、三份字典的新鍵 `ssoStr.callbackRequired`。
- 不改資料表、`configured()`、`redirect`、`code` 與其他欄位的 URL 檢查；其他 5 個欄位與 `clientSecret` 不加必填。
- Linear：Spec [E-928](https://linear.app/elf-express/issue/E-928)，Plan [E-905](https://linear.app/elf-express/issue/E-905)、[E-920](https://linear.app/elf-express/issue/E-920)。
