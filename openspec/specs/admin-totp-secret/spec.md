# admin-totp-secret Specification

## Purpose

管理員帳號的 TOTP 金鑰、自動登入憑證與 API token 在列表、明細、二維碼、測試驗證碼與畫面上的處理方式。

## Requirements

### Requirement: 按需取得單一帳號 TOTP 金鑰

系統 MUST 提供只接受 POST 的 `/adminPage/admin/totpSecret`（參數 `id`），只有本機 session 為超管才能使用；帳號有金鑰且已啟用兩步驗證時回 `{ key, qr }`，否則回 `adminStr.totpNotEnabled` 的翻譯；進入 handler 的回應都 MUST 帶 `Cache-Control: no-store`。

#### Scenario: 超管取得已啟用帳號的金鑰

- **WHEN** 帳號 A `auth=true`、`key=K`，root 帶 CSRF token POST `totpSecret`（`id=A`）
- **THEN** 回應 `success:true`，`obj` 只有 `key`、`qr`，`obj.key` 等於 `K`，header `cache-control` 含 `no-store`。

#### Scenario: 未啟用帳號回未開啟訊息

- **WHEN** 帳號 B `auth=false`，root POST `totpSecret`（`id=B`）
- **THEN** 回應 `success:false`、`msg` 為 `adminStr.totpNotEnabled` 的翻譯，header 含 `no-store`。

#### Scenario: 受限帳號不能取得金鑰

- **WHEN** 受限帳號的 session 帶 CSRF token POST `totpSecret`（`id=A`）
- **THEN** 回應 JSON `status:"401"`，沒有 `obj`。

#### Scenario: 只帶 creditKey 不能取得金鑰

- **WHEN** 沒有 session、只帶 root 有效 `creditKey` POST `totpSecret`（`id=A`）
- **THEN** 回應 JSON `status:"401"`。

#### Scenario: 錯誤的方法或缺少 CSRF token

- **WHEN** root 以 GET `totpSecret?id=A`、以 POST 但不帶 CSRF token、或以 PUT 帶 CSRF token 送出
- **THEN** GET 回 HTTP 405；不帶 CSRF token 的 POST 回 HTTP 403；PUT 不成功，回應不含 `K`。

#### Scenario: session 加 creditKey 沿用 CSRF 豁免

- **WHEN** root session 加 root 有效 `creditKey`、不帶 CSRF token POST `totpSecret`（`id=A`）
- **THEN** 回應成功（沿用現行豁免）。

### Requirement: 二維碼圖由後端在回應內產生

`totpSecret` 的 `qr` MUST 是 `data:image/png;base64,` 開頭的 300×300 PNG，內容為 `otpauth://totp/<名稱>?secret=<金鑰>&issuer=nginxWebUI`，名稱與金鑰以 UTF-8 位元組逐一百分比編碼，只保留 RFC 3986 的未保留字元 `A-Z a-z 0-9 - . _ ~`，十六進位大寫；產圖失敗 MUST 回 `commonStr.errorInfo` 的翻譯，回應不含金鑰。

#### Scenario: 含 HTML 與保留字元的名稱

- **WHEN** JUnit 以名稱 `e559 <b>&#?`、`makeKey()` 產生的金鑰 `K` 呼叫 `totpSecret`
- **THEN** `qr` 經 base64 解碼後以 PNG 標頭開頭、寬高 300，zxing 解碼內容等於 `otpauth://totp/e559%20%3Cb%3E%26%23%3F?secret=K&issuer=nginxWebUI`（`K` 代入實際值）。

#### Scenario: 名稱太長無法產圖

- **WHEN** JUnit 以 3000 個 `a` 的名稱呼叫 `totpSecret`
- **THEN** 回應 `success:false`、`msg` 為 `commonStr.errorInfo` 的翻譯，沒有 `obj`，`Cache-Control` 為 `no-store`。

#### Scenario: 非 ASCII 名稱與人工金鑰的編碼

- **WHEN** JUnit 以名稱 `管理員 a/b`、金鑰 `A B+é` 呼叫 `otpauthUri`
- **THEN** 結果等於 `otpauth://totp/%E7%AE%A1%E7%90%86%E5%93%A1%20a%2Fb?secret=A%20B%2B%C3%A9&issuer=nginxWebUI`；名稱為 null 時路徑為空字串；`-._~` 不編碼。

### Requirement: 已啟用帳號照常登入與重新綁定

已啟用兩步驗證的帳號 MUST 在新版仍以原金鑰登入；在改密碼對話框停用再啟用兩步驗證時 MUST 產生新金鑰，舊金鑰失效。金鑰格式與 `changePassOver` 不變；登入時比對當期與前後各一個時間窗的碼，同一時間窗的碼只收一次。

#### Scenario: 以原金鑰登入

- **WHEN** 帳號 A 已啟用、金鑰 `K`，以 A 的名稱、密碼與 `K` 的當期碼登入
- **THEN** 登入成功。

#### Scenario: 停用再啟用後換新金鑰

- **WHEN** root 以 `changePassOver` 把 A 的 `auth` 設 false 再設 true，再以 `totpSecret` 取得 `K2`
- **THEN** `K2` 不等於 `K`；以 `K` 算出、且不在 `K2` 前後三個時間窗內的碼登入失敗；以 `K2` 的當期碼登入成功。

### Requirement: 管理員 TOTP 字串三語同步

三份 `messages*.properties` MUST 都有 `adminStr.totpKeyHidden`、`adminStr.totpNotEnabled`，解碼後的值為：簡中「已设定，点「二维码」查看」「该账号未开启两步验证」；繁中「已設定，按「二維碼」查看」「該帳號未開啟兩步驗證」；英文 `Set; open QRcode to view`、`Two-step verification is not enabled for this account.`。

#### Scenario: 三份檔案的鍵與值

- **WHEN** JUnit 讀三份 `messages*.properties`
- **THEN** 兩個鍵都存在；英文檔的兩個值不含 CJK 字元；簡中與繁中的值以反斜線 u 加四位十六進位的跳脫序列寫成，解碼後逐字等於上列文字。

### Requirement: 管理員列表不回傳 TOTP 金鑰

`pageData` 每一列的鍵 MUST 恰好是 `id`、`name`、`auth`、`keySet`、`api`、`type`；`keySet` 在 `auth` 為 true 且金鑰非空白時為 true，否則為 false。

#### Scenario: 列表不含金鑰

- **WHEN** A `auth=true`、`key=K`；B `auth=false`，root GET `pageData`
- **THEN** 回應文字不含 `K`；A 的 `keySet` 為 true、B 的為 false；兩列都沒有 `key` 鍵。

#### Scenario: 空白金鑰視為未設定

- **WHEN** JUnit 以 `auth=true`、`key=""` 與 `auth=true`、`key="  \t "`（全空白）產生列
- **THEN** 兩列的 `keySet` 都是 false。

### Requirement: 管理員明細不回傳機密欄位

`detail` 的 `obj.admin` MUST 只含 `id`、`name`、`auth`、`api`、`type`，`obj.groupIds` 照舊；回應 MUST NOT 含 TOTP 金鑰、API token 與 `autoKey`。

#### Scenario: 明細不含金鑰、autoKey 與 token

- **WHEN** A 已啟用（金鑰 `K`），以隔離 context 登入一次取得 `autoKey`、以 `/token/getToken` 取得 `token`，root GET `detail?id=A`
- **THEN** 回應文字不含 `K`、該 `autoKey`、該 `token`；`obj.admin` 鍵集合恰好是 `id`、`name`、`auth`、`api`、`type`。

#### Scenario: 群組照舊回傳

- **WHEN** JUnit 的帳號 A 有一筆群組 `g1`，呼叫 `detail`
- **THEN** `obj.groupIds` 等於 `["g1"]`。

#### Scenario: Vue 編輯與改密碼對話框照舊帶出欄位

- **WHEN** Vue 頁按 A 的「編輯」、有群組的受限帳號的「編輯」、A 的「修改密碼」
- **THEN** A 的名稱、API、類型照舊帶出；受限帳號的群組已勾選；改密碼對話框帶出名稱、兩步驗證為「是」、密碼欄為空。

### Requirement: 測試驗證碼改以帳號判斷

`testAuth` 的參數 MUST 是 `id` 與 `code`，後端讀資料庫裡該帳號的金鑰驗證；帳號不存在、未啟用、沒有金鑰或驗證碼不是 6 位數字一律回 false；請求另帶的 `key` MUST NOT 被讀取。

#### Scenario: 以帳號的金鑰驗證

- **WHEN** A 已啟用、金鑰 `K`，root POST `testAuth`（`id=A`、`code` 為 `K` 的當期碼且不是 `000000`）
- **THEN** `obj` 為 true。

#### Scenario: 另帶的 key 不被採用

- **WHEN** 另一個已啟用帳號 C 的金鑰當期碼先以 `id=C` 送出確認為 true，再以 `id=A`、`key=<C 的金鑰>`、同一碼送出，且該碼不在 `K` 前後三個時間窗內
- **THEN** `obj` 為 false。

#### Scenario: 空白金鑰一律失敗

- **WHEN** JUnit 的帳號 `auth=true` 但 `key` 為空字串或全空白，呼叫 `testAuth`
- **THEN** 結果為 false。

#### Scenario: 未啟用帳號與非數字碼

- **WHEN** B `auth=false` 以 `id=B`、任意 6 位碼 POST `testAuth`；A 以 `code=abcdef` POST `testAuth`
- **THEN** 兩者都回 false。

### Requirement: Vue 管理員列表不顯示金鑰明文

Vue 列表的金鑰欄 MUST 在 `keySet` 為 true 的帳號顯示 `adminStr.totpKeyHidden` 的翻譯與「二維碼」「測試」按鈕；`keySet` 為 false 的帳號三者都 MUST NOT 顯示；頁面不顯示金鑰明文。

#### Scenario: 已啟用與未啟用帳號的列表

- **WHEN** A 已啟用（金鑰 `K`）、B 未啟用，root 開 `/adminPage/admin`
- **THEN** A 列含 `adminStr.totpKeyHidden` 的翻譯（依目前語系）與兩個按鈕，頁面文字不含 `K`；B 列沒有這段文字與兩個按鈕。

#### Scenario: 啟用但沒有金鑰

- **WHEN** Vitest 的列為 `auth: true, keySet: false`
- **THEN** 該列沒有這段文字與兩個按鈕。

### Requirement: Vue 二維碼對話框按需取得金鑰

Vue 頁 MUST 在按「二維碼」時才以 `totpSecret` 取得該帳號的金鑰與圖片，對話框顯示圖片與金鑰文字；過程中任何請求網址 MUST NOT 含金鑰；關閉後對話框從 `document` 移除，不再含金鑰與該圖片。

#### Scenario: 按下二維碼才取得

- **WHEN** root 開 `/adminPage/admin`，按 A 的「二維碼」
- **THEN** 按下前 `totpSecret` 請求數為 0，按下後恰好 1 個且 `id` 等於 A；圖片 `src` 以 `data:image/png;base64,` 開頭、寬 300，對話框文字含 `K`；所有請求網址都不含 `K`、`secret=`、`otpauth`。

#### Scenario: 關閉後不留金鑰與圖片

- **WHEN** 同上按 Escape 關閉對話框
- **THEN** `dialog` 角色數量為 0；`document.body` 文字不含 `K`；沒有任何 `img` 的 `src` 等於剛才的 data URL。

#### Scenario: 取得失敗

- **WHEN** Vitest 的 `fetchTotpSecret` 被拒
- **THEN** 呼叫 `notifyError`，對話框 emit `close`。

### Requirement: Vue 測試驗證碼不送金鑰

Vue 測試對話框 MUST 送出 `id` 與 `code`，MUST NOT 送 `key`。

#### Scenario: 正確的碼

- **WHEN** root 按 A 的「測試」、填 `K` 的當期碼並送出
- **THEN** 顯示 `adminStr.testSuccess`；攔到的 `testAuth` 請求內容含 `id=`、不含 `key=`。

#### Scenario: 錯誤的碼

- **WHEN** 同一對話框填不在 `K` 前後三個時間窗內的錯碼並送出
- **THEN** 顯示 `adminStr.testFail`。

### Requirement: 舊管理員頁不輸出金鑰

舊頁（`?legacy=1`）的 HTML MUST NOT 含任何帳號的金鑰；有金鑰且已啟用的帳號顯示 `adminStr.totpKeyHidden` 的翻譯，按鈕的 `onclick` 只帶帳號 id；改密碼對話框的密碼欄 MUST 一律清空。

#### Scenario: 舊頁 HTML 不含金鑰

- **WHEN** A 已啟用（金鑰 `K`）、B 未啟用，root GET `/adminPage/admin?legacy=1`
- **THEN** HTML 不含 `K`；A 列含 `adminStr.totpKeyHidden` 的翻譯，兩個按鈕的 `onclick` 分別是 `qr('<A 的 id>')`、`test('<A 的 id>')`；B 列沒有這段文字與按鈕。

#### Scenario: 全空白金鑰不顯示提示

- **WHEN** JUnit 的舊頁分支 `search` 回一筆 `auth=true`、`key="  \t "` 的帳號
- **THEN** 模型 `keySetById` 對它是 false，模板不顯示提示與按鈕（與 `pageData` 的 `keySet` 相同）。

#### Scenario: 改密碼對話框清空密碼欄

- **WHEN** 舊頁先把 `#pass` 預填 `x`，再開 A 的「修改密碼」
- **THEN** `#pass` 為空字串、`#auth` 為 `true`、`#adminName` 文字等於 A 的名稱。

### Requirement: 舊管理員頁二維碼與測試改以帳號取得

舊頁按「二維碼」MUST 以 `totpSecret` 取圖與金鑰，按「測試」MUST 送 `id`；關閉二維碼視窗後清掉圖片與金鑰；連按時只採用最後一次的回應。

#### Scenario: 開二維碼視窗

- **WHEN** root 開 `?legacy=1`、按 A 的「二維碼」
- **THEN** `#qrImg` 的 `src` 以 `data:image/png;base64,` 開頭，`#qrKey` 文字等於 `K`；所有請求網址不含 `K`、`secret=`。

#### Scenario: 關閉二維碼視窗

- **WHEN** 同上關閉視窗
- **THEN** `#qrImg` 的 `src` 為空、`#qrKey` 為空。

#### Scenario: 測試驗證碼送帳號 id

- **WHEN** 按 A 的「測試」、填 `K` 的當期碼並送出
- **THEN** `.layui-layer-msg` 含 `adminStr.testSuccess` 的翻譯；`testAuth` 請求內容含 A 的 `id` 與該 `code`、不含 `key=`；先前的 `totpSecret` 請求內容只有 A 的 `id` 與 CSRF 參數。

#### Scenario: 連按時只採用最後一次

- **WHEN** A、C 都已啟用，暫扣 `totpSecret` 的回應，依序按 A、C 的「二維碼」，先放行 C、再放行 A
- **THEN** 只開一個視窗，`#qrKey` 等於 C 的金鑰；A 的回應不再開窗或覆寫；關閉後圖片與金鑰都清空。

### Requirement: 二維碼端點不再接受 otpauth 內容

`/adminPage/admin/qr` 的 `url` 去掉前後空白後以 `otpauth:` 開頭（不分大小寫）時 MUST 回 HTTP 400、不輸出圖片。原因：這條 GET 把 TOTP 金鑰放進網址查詢字串；改由 `totpSecret` 的回應提供圖片後，不再需要它產生 TOTP 圖。遷移方式：不需要；兩套頁面已改用 `totpSecret`，「下載 App」的公開網址照舊可用；已送出的舊請求仍可能被代理記錄，由發版說明處理。

#### Scenario: 拒絕 otpauth 內容

- **WHEN** root GET `qr?url=otpauth%3A%2F%2Ftotp%2Fx%3Fsecret%3DABC`
- **THEN** 回 HTTP 400，回應 body 長度為 0。

#### Scenario: 公開網址照舊產圖

- **WHEN** root GET `qr?url=https://apps.apple.com/cn/app/google-authenticator/id388497605`
- **THEN** 回 HTTP 200，內容以 PNG 標頭開頭。

### Requirement: 前端不再組 otpauth 網址

Vue 與舊管理員頁的前端程式 MUST NOT 組 `otpauth` 網址：刪除 Vue 的 `otpauthUrl` 與它的兩個測試，舊頁 `qr()` 不再組 `otpauth://`。原因：`otpauth` 的組法與編碼改由後端唯一負責。遷移方式：編碼規則的檢查移到「二維碼圖由後端在回應內產生」的 JUnit；`qrSrc` 保留給「下載 App」並保留一個測試。

#### Scenario: 前端原始碼沒有 otpauth

- **WHEN** 執行 `grep -rn "otpauth" frontend/src src/main/resources/static/js`
- **THEN** 沒有結果。

#### Scenario: totp 測試只剩 qrSrc

- **WHEN** 執行 `(cd frontend && npm test)`
- **THEN** `totp.test.ts` 只剩 `qrSrc` 的測試且通過。
