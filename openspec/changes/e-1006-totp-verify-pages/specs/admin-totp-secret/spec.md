## ADDED Requirements

### Requirement: 掃碼驗證後才開啟兩步驗證

`/adminPage/admin/totpSetup`（參數 `id`）成功時 MUST 回 `{ setupId, key, qr }`，`qr` 的規格同 `totpSecret`；這把待驗證金鑰 MUST 只暫存在記憶體，帳號的 `auth` 與 `key` 不變。`totpEnable`（`id`、`setupId`、`code`）的 `code` 符合該金鑰當期或前後各一個時間窗的 6 位數時，MUST 一起寫入 `auth=true` 與該金鑰；不是 6 位數字或不符時回 `loginStr.backError6` 的翻譯，可以再試。帳號不存在或已經開啟時，兩者都回 `commonStr.requestFailed` 的翻譯；產圖失敗回 `commonStr.errorInfo` 的翻譯。設定與關閉時用過的碼 MUST NOT 影響之後的登入。管理員列表的「設定兩步驗證」視窗 MUST 顯示二維碼、金鑰文字與驗證碼欄。

#### Scenario: 輸入正確的碼

- **WHEN** 帳號未開啟，按「設定兩步驗證」，用二維碼的金鑰算出正確的 6 位數並送出
- **THEN** 提示 `adminStr.totpEnabled`，該列變成已開啟；沒有既有登入狀態、沒有用「記住我」的新工作階段以帳號密碼登入時要求驗證碼。

#### Scenario: 輸入錯的碼

- **WHEN** 在設定視窗輸入錯的碼並送出
- **THEN** 欄位下方顯示 `loginStr.backError6`，帳號仍未開啟，視窗留著可以再試。

#### Scenario: 中途關掉視窗

- **WHEN** 取得二維碼後直接關掉視窗
- **THEN** 帳號的 `auth` 與 `key` 不變，新的工作階段只用密碼可以登入。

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

## MODIFIED Requirements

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
