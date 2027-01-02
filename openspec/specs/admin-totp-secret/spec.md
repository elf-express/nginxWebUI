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

已啟用兩步驗證的帳號 MUST 在新版仍以原金鑰登入；關閉兩步驗證後再設定時 MUST 產生新金鑰，舊金鑰失效。金鑰格式不變；`changePassOver` 只改密碼，帶了 `auth` 也 MUST NOT 改變兩步驗證，不報錯。登入時比對當期與前後各一個時間窗的碼，同一時間窗的碼只收一次。

#### Scenario: 以原金鑰登入

- **WHEN** 帳號 A 在升級前已啟用、金鑰 `K`，升級後以 A 的名稱、密碼與 `K` 的當期碼登入
- **THEN** 登入成功。

#### Scenario: 停用再啟用後換新金鑰

- **WHEN** root 以 `totpDisable` 關閉另一個帳號 A 的兩步驗證，再以 `totpSetup` 取得 `K2`，並以 `K2` 的碼送 `totpEnable` 開啟
- **THEN** `K2` 不等於 `K`；以 `K` 算出、且不在 `K2` 前後三個時間窗內的碼登入失敗；以 `K2` 的當期碼登入成功。

#### Scenario: 改密碼時帶 auth 不關閉兩步驗證

- **WHEN** A 已啟用，以 `changePassOver` 帶新密碼與 `auth=false`
- **THEN** 密碼改了，A 的兩步驗證仍是開啟。

### Requirement: 管理員 TOTP 字串三語同步

三份 `messages*.properties` MUST 都有 `adminStr.totpKeyHidden`、`adminStr.totpNotEnabled`，解碼後的值為：簡中「已设定，点「二维码」查看」「该账号未开启两步验证」；繁中「已設定，按「二維碼」查看」「該帳號未開啟兩步驗證」；英文 `Set; open QRcode to view`、`Two-step verification is not enabled for this account.`。兩步驗證與密碼視窗新增的字串也 MUST 三份都有，英文檔的值不含中文。

#### Scenario: 三份檔案的鍵與值

- **WHEN** JUnit 讀三份 `messages*.properties`
- **THEN** 兩個鍵都存在；英文檔的兩個值不含 CJK 字元；簡中與繁中的值以反斜線 u 加四位十六進位的跳脫序列寫成，解碼後逐字等於上列文字。

#### Scenario: 新增的字串三份都有

- **WHEN** JUnit 讀三份 `messages*.properties`
- **THEN** 三份都有 `commonStr.retry`、`commonStr.cancel`、`commonStr.errorCleared`、`adminStr.passNew`，以及 `adminStr.` 開頭的 `totpNotSet`、`totpSetup`、`totpDisable`、`totpSetupHelp`、`totpPending`、`totpLoading`、`totpLoadFailed`、`totpCodeIncomplete`、`totpEnabled`、`totpDisableHelp`、`totpDisabled`、`totpResetImpact`、`totpResetDone`；英文檔的值不含中文。

#### Scenario: 三種語言的四個視窗

- **WHEN** 依序切換三種語言，打開設定、關閉、修改密碼、添加管理員四個視窗
- **THEN** 沒有缺字或顯示鍵名，英文畫面的視窗不含中文。

### Requirement: 管理員列表不回傳 TOTP 金鑰

`pageData` 每一列的鍵 MUST 恰好是 `id`、`name`、`auth`、`keySet`、`api`、`type`、`self`；`keySet` 在 `auth` 為 true 且金鑰非空白時為 true，否則為 false；`self` MUST 只在目前登入的帳號那一列為 true，其他列為 false。

#### Scenario: 列表不含金鑰

- **WHEN** A `auth=true`、`key=K`；B `auth=false`，root GET `pageData`
- **THEN** 回應文字不含 `K`；A 的 `keySet` 為 true、B 的為 false；兩列都沒有 `key` 鍵。

#### Scenario: 空白金鑰視為未設定

- **WHEN** JUnit 以 `auth=true`、`key=""` 與 `auth=true`、`key="  \t "`（全空白）產生列
- **THEN** 兩列的 `keySet` 都是 false。

#### Scenario: 只有自己那列的 self 為 true

- **WHEN** 有兩位超級管理員，用其中一位登入後 GET `pageData`
- **THEN** 只有登入的那位那一列 `self` 為 true，回應不含金鑰。

### Requirement: 管理員明細不回傳機密欄位

`detail` 的 `obj.admin` MUST 只含 `id`、`name`、`auth`、`api`、`type`，`obj.groupIds` 照舊；回應 MUST NOT 含 TOTP 金鑰、API token 與 `autoKey`。「修改密碼」視窗 MUST 只帶出名稱，兩個密碼欄為空，MUST NOT 有兩步驗證選項與「不填為不修改密碼」的提示。

#### Scenario: 明細不含金鑰、autoKey 與 token

- **WHEN** A 已啟用（金鑰 `K`），以隔離 context 登入一次取得 `autoKey`、以 `/token/getToken` 取得 `token`，root GET `detail?id=A`
- **THEN** 回應文字不含 `K`、該 `autoKey`、該 `token`；`obj.admin` 鍵集合恰好是 `id`、`name`、`auth`、`api`、`type`。

#### Scenario: 群組照舊回傳

- **WHEN** JUnit 的帳號 A 有一筆群組 `g1`，呼叫 `detail`
- **THEN** `obj.groupIds` 等於 `["g1"]`。

#### Scenario: Vue 編輯與改密碼對話框照舊帶出欄位

- **WHEN** Vue 頁按 A 的「編輯」、有群組的受限帳號的「編輯」、A 的「修改密碼」
- **THEN** A 的名稱、API、類型照舊帶出；受限帳號的群組已勾選；改密碼對話框帶出名稱，沒有兩步驗證欄，兩個密碼欄為空。

#### Scenario: 修改密碼不再有兩步驗證選項與舊提示

- **WHEN** 對已啟用的帳號按「修改密碼」，並在 repo 搜尋「不填為不修改密碼」這段提示的語系鍵
- **THEN** 視窗沒有兩步驗證欄與這段提示，搜尋不到該語系鍵；帳號的兩步驗證維持開啟。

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

Vue 列表的金鑰欄 MUST 在 `keySet` 為 true 的帳號顯示 `adminStr.totpKeyHidden` 的翻譯與「二維碼」「測試」按鈕；`keySet` 為 false 的帳號三者都 MUST NOT 顯示，改顯示 `adminStr.totpNotSet`；頁面不顯示金鑰明文。「操作」欄 MUST 有兩步驗證按鈕：`auth` 為 true 時是 `adminStr.totpDisable`，否則是 `adminStr.totpSetup`。設定、關閉自己的、替別人關閉、修改密碼四個視窗與「添加管理員」MUST 可以用右上角 X、Esc、點遮罩關閉，關閉後焦點回到打開它的按鈕；送出中三種都 MUST NOT 關閉視窗。

#### Scenario: 已啟用與未啟用帳號的列表

- **WHEN** A 已啟用（金鑰 `K`）、B 未啟用，root 開 `/adminPage/admin`
- **THEN** A 列含 `adminStr.totpKeyHidden` 的翻譯（依目前語系）與「二維碼」「測試」兩個按鈕，操作欄是「關閉兩步驗證」，頁面文字不含 `K`；B 列沒有這段文字與兩個按鈕，顯示「未設定」，操作欄是「設定兩步驗證」。

#### Scenario: 啟用但沒有金鑰

- **WHEN** Vitest 的列為 `auth: true, keySet: false`
- **THEN** 該列沒有這段文字與兩個按鈕，顯示 `adminStr.totpNotSet`。

#### Scenario: 關閉視窗後焦點回到按鈕

- **WHEN** 打開設定視窗後按 X、Esc 或點遮罩
- **THEN** 視窗關閉，焦點回到該列的兩步驗證按鈕。

#### Scenario: 送出中不能關閉

- **WHEN** 設定視窗送出中按 X、Esc 或點遮罩
- **THEN** 視窗不關。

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

### Requirement: 設定批次會失效

每次 `totpSetup` MUST 開一個新的設定批次（`setupId`），同一帳號較早的批次立刻失效。批次 10 分鐘內有效，服務重啟或驗證通過後即失效。帳號還沒開啟，而 `totpEnable` 的 `setupId` 沒帶、不屬於該帳號或已失效時，MUST 不開啟，回 `status` 為 `"410"`、`msg` 為 `adminStr.totpLoadFailed` 的翻譯；`totpSetup`、`totpEnable`、`totpDisable` 的其他業務失敗，`status` 都是 `"500"`。設定視窗收到 `"410"` 時 MUST 顯示 `adminStr.totpLoadFailed` 與「重試」（`commonStr.retry`）；按「重試」MUST 開新批次、換一張新的二維碼。

#### Scenario: 較早打開的視窗

- **WHEN** 同一帳號先後打開設定視窗 A、B，在 A 送出用 B 的金鑰算出的正確碼
- **THEN** 不開啟，A 顯示 `adminStr.totpLoadFailed` 與「重試」。

#### Scenario: 較新的視窗輸錯後再輸對

- **WHEN** 接著在 B 輸入錯的碼並送出，再輸入 B 的正確碼並送出
- **THEN** 第一次在欄位下方顯示 `loginStr.backError6`，視窗留著；第二次開啟。

#### Scenario: 超過 10 分鐘

- **WHEN** 取得金鑰超過 10 分鐘後，用正確的碼送出
- **THEN** `status` 是 `"410"`、`msg` 是 `adminStr.totpLoadFailed` 的翻譯，不開啟。

### Requirement: 關閉兩步驗證

`/adminPage/admin/totpDisable`（參數 `id`、`code`）成功時 MUST 把 `auth` 設為 false 並清空 `key`。關閉目前登入的帳號 MUST 帶正確的 6 位數，不是 6 位數字或不符時回 `loginStr.backError6` 的翻譯；關閉別的帳號不用碼。是不是自己 MUST 由後端依登入身分判斷，不看前端送的值。帳號不存在或沒有開啟時回 `adminStr.totpNotEnabled` 的翻譯。在列表按「關閉兩步驗證」，自己那列 MUST 開輸入驗證碼的視窗，別人那列 MUST 開說明影響的確認視窗。

#### Scenario: 關閉自己的

- **WHEN** 自己的帳號已開啟，按「關閉兩步驗證」並輸入正確的碼
- **THEN** 提示 `adminStr.totpDisabled`；新的工作階段只用密碼登入。

#### Scenario: 錯的碼或不帶碼

- **WHEN** 關閉自己的帳號時輸入錯的碼，或直接呼叫 `totpDisable` 不帶 `code`
- **THEN** 回 `loginStr.backError6` 的翻譯，維持開啟。

#### Scenario: 替別人關閉

- **WHEN** 另一位超級管理員在該帳號的列按「關閉兩步驗證」並確認
- **THEN** 該帳號變成未開啟。

### Requirement: 新端點只給本機登入的超級管理員

`totpSetup`、`totpEnable`、`totpDisable` MUST 只接受本機登入的超級管理員以 POST 帶有效的 CSRF token 呼叫；超級管理員登入中又帶有效 `creditKey` 時沿用現行的 CSRF 豁免。沒有登入也沒有有效的 `creditKey` 時轉址到登入頁。任何失敗都 MUST NOT 改變帳號資料，回應 MUST NOT 含金鑰。通過攔截的回應不論成功或失敗都 MUST 帶 `Cache-Control: no-store`。

#### Scenario: 用 GET 呼叫

- **WHEN** 超級管理員登入，分別用 GET 呼叫三個端點
- **THEN** 都回 HTTP 405，帳號資料不變，回應不含金鑰。

#### Scenario: 沒帶或帶錯 CSRF token

- **WHEN** 超級管理員登入，分別 POST 三個端點，先不帶 CSRF token，再帶錯的
- **THEN** 都回 HTTP 403，帳號資料不變，回應不含金鑰。

#### Scenario: 受限帳號或只帶 creditKey

- **WHEN** 受限帳號登入並帶 CSRF token，或沒有登入只帶超級管理員的 `creditKey`，分別 POST 三個端點
- **THEN** 回應 JSON 的 `status` 都是 `"401"`，帳號資料不變，回應不含金鑰。

#### Scenario: 帳號不存在

- **WHEN** 超級管理員登入並帶 CSRF token，以不存在的 `id` 分別 POST 三個端點
- **THEN** 都回 HTTP 200、`success:false`，帶 `no-store`；`totpSetup`、`totpEnable` 的 `msg` 是 `commonStr.requestFailed` 的翻譯，`totpDisable` 的是 `adminStr.totpNotEnabled` 的翻譯。

### Requirement: 開關兩步驗證不撤銷 creditKey

單獨開啟或關閉兩步驗證 MUST NOT 撤銷該帳號的 `Credit.creditKey`；改密碼 MUST 撤銷。「記住我」的 `Admin.autoKey` 在改密碼、開啟或關閉兩步驗證時都 MUST 不變。

#### Scenario: 開啟再關閉

- **WHEN** 帳號有一把有效的 `Credit.creditKey`，開啟再關閉兩步驗證
- **THEN** 那把仍有效。

#### Scenario: 改密碼

- **WHEN** 同一帳號改密碼
- **THEN** 那把失效。

### Requirement: 設定密碼要輸入兩次

「修改密碼」與「添加管理員」視窗 MUST 有密碼與「再次輸入密碼」兩欄，都是必填；編輯既有管理員的視窗 MUST NOT 有密碼欄。按送出時才檢查，順序是未填（`loginStr.error2`）、兩次不同（`loginStr.error3`）、強度不足（`loginStr.tips`：至少 8 位，包含大小寫字母和數字）；不合時 MUST NOT 送請求，錯誤顯示在欄位下方，焦點移到第一個有錯的欄位。修改某欄 MUST 清掉該欄的錯誤並保留已輸入的內容，再送出時用最新的值重新檢查。

#### Scenario: 兩次不同

- **WHEN** 修改密碼或添加管理員時兩次輸入不同，按送出
- **THEN** 不送請求，「再次輸入密碼」下方顯示 `loginStr.error3`。

#### Scenario: 強度不足

- **WHEN** 兩次相同但強度不足，按送出
- **THEN** 不送請求，顯示 `loginStr.tips`。

#### Scenario: 添加時設定合規的密碼

- **WHEN** 添加管理員時兩次相同且合規，按送出
- **THEN** 新帳號可以直接用該密碼登入。

#### Scenario: 改掉有錯的欄位

- **WHEN** 因兩次不同被擋下後，改掉「再次輸入密碼」，再按送出
- **THEN** 修改時該欄的錯誤消失、兩欄內容保留；再送出時用新的值檢查。

### Requirement: 修改密碼不接受空白

`changePassOver` 的 `pass` 空白或沒帶時 MUST 回 `loginStr.error2` 的翻譯，密碼與兩步驗證都 MUST 不變。

#### Scenario: 空字串或沒帶

- **WHEN** 對任一帳號呼叫 `changePassOver`，`pass` 為空字串或沒帶
- **THEN** 回應 `success:false`、`msg` 為 `loginStr.error2` 的翻譯，密碼與兩步驗證都不變。

### Requirement: 新增帳號可以同時設定密碼

`addOver` 新增帳號時 MUST 收選填的 `pass`：有帶就在同一次存檔設定好；沒帶照舊建立沒有密碼、不能登入的帳號。編輯既有帳號時帶的 `pass` MUST NOT 生效。

#### Scenario: 新增時帶密碼

- **WHEN** 以 `addOver` 新增帳號並帶 `pass`
- **THEN** 該帳號可以用這個密碼登入。

#### Scenario: 新增時不帶密碼

- **WHEN** 以 `addOver` 新增帳號，不帶 `pass`
- **THEN** 建立成功，該帳號不能登入。

#### Scenario: 編輯時帶密碼

- **WHEN** 以 `addOver` 編輯既有帳號並帶 `pass`
- **THEN** 原密碼不變。
