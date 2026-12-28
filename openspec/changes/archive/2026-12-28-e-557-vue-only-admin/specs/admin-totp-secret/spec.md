## MODIFIED Requirements

### Requirement: 二維碼端點不再接受 otpauth 內容

`/adminPage/admin/qr` 的 `url` 去掉前後空白後以 `otpauth:` 開頭（不分大小寫）時 MUST 回 HTTP 400、不輸出圖片。原因：這條 GET 把 TOTP 金鑰放進網址查詢字串；改由 `totpSecret` 的回應提供圖片後，不再需要它產生 TOTP 圖。遷移方式：不需要；Vue 管理員頁已改用 `totpSecret`，「下載 App」的公開網址照舊可用；已送出的舊請求仍可能被代理記錄，由發版說明處理。

#### Scenario: 拒絕 otpauth 內容

- **WHEN** root GET `qr?url=otpauth%3A%2F%2Ftotp%2Fx%3Fsecret%3DABC`
- **THEN** 回 HTTP 400，回應 body 長度為 0。

#### Scenario: 公開網址照舊產圖

- **WHEN** root GET `qr?url=https://apps.apple.com/cn/app/google-authenticator/id388497605`
- **THEN** 回 HTTP 200，內容以 PNG 標頭開頭。

### Requirement: 前端不再組 otpauth 網址

Vue 管理員頁的前端程式 MUST NOT 組 `otpauth` 網址：刪除 Vue 的 `otpauthUrl` 與它的兩個測試。原因：`otpauth` 的組法與編碼改由後端唯一負責。遷移方式：編碼規則的檢查移到「二維碼圖由後端在回應內產生」的 JUnit；`qrSrc` 保留給「下載 App」並保留一個測試。

#### Scenario: 前端原始碼沒有 otpauth

- **WHEN** 執行 `grep -rn "otpauth" frontend/src src/main/resources/static/js`
- **THEN** 沒有結果。

#### Scenario: totp 測試只剩 qrSrc

- **WHEN** 執行 `(cd frontend && npm test)`
- **THEN** `totp.test.ts` 只剩 `qrSrc` 的測試且通過。

## REMOVED Requirements

### Requirement: 舊管理員頁不輸出金鑰

**Reason**: 舊管理員頁刪除。

**Migration**: 無，Vue 頁已由「管理員列表不回傳 TOTP 金鑰」、「管理員明細不回傳機密欄位」（改密碼對話框密碼欄為空）、「Vue 管理員列表不顯示金鑰明文」規定。

### Requirement: 舊管理員頁二維碼與測試改以帳號取得

**Reason**: 舊管理員頁刪除。

**Migration**: 無，Vue 頁已由「Vue 二維碼對話框按需取得金鑰」、「Vue 測試驗證碼不送金鑰」規定。
