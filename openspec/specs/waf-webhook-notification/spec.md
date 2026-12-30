# waf-webhook-notification Specification

## Purpose

記錄 nginxWebUI 在 WAF 攔截量超過管理者設定的門檻時，怎麼用 Webhook 送出固定 JSON 的通知、怎麼設定與測試、失敗時怎麼記錄與呈現。

## Requirements

### Requirement: Webhook 設定預設關閉

沒存過設定時，`settings` MUST 回 `enabled=false`、三欄（網址、時間窗、門檻）空白，同步多少次都不發請求。已儲存為關閉時，即使超過門檻也不送正式通知，測試傳送仍可用。

#### Scenario: 全新安裝不發請求

- **WHEN** 全新安裝、有超過任何門檻的攔截，執行同步
- **THEN** 收件端沒收到請求

#### Scenario: 已儲存為關閉仍可測試

- **WHEN** 已儲存為關閉、網址與門檻有效，攔截數超過門檻，執行同步
- **THEN** 不送正式通知
- **WHEN** 超管按「測試傳送」
- **THEN** 收件端收到 `event` 為 `waf.test` 的測試 JSON，開關仍是關閉

### Requirement: 只有超管能讀寫 Webhook 設定

非超管呼叫 `settings`、`save`、`test` MUST 都被擋（`success=false`，`status "401"`），且在轉發遠端之前判斷。

#### Scenario: 非超管呼叫三個端點

- **WHEN** 非超管登入，呼叫三個端點
- **THEN** 讀不到網址、設定沒變、沒發請求

#### Scenario: 超管讀取設定的回應

- **WHEN** 超管 GET `/adminPage/crowdsecGuard/wafWebhook/settings`
- **THEN** 回 `{enabled, url, windowMinutes, threshold, lastFailureAt, lastFailure, httpStatus}`；值為 null 的欄位會省略，前端一律當可選

### Requirement: 儲存 Webhook 設定的檢查

開啟時網址、時間窗、門檻 MUST 都必填；網址先去掉前後空白，要通過 `OutboundUrlGuard.checkSyntax(url, Parser.URI)`、最長 2,048 字；時間窗 1～1,440、門檻 1～1,000,000 的整數。關閉時可空白，填了仍要有效。不合格就整筆不存，回 `success=false`。成功時清掉冷卻與失敗紀錄，寫操作紀錄 `[CrowdSec] WAF webhook saved (enabled=<true|false>)`，不含網址。

#### Scenario: 網址協定不合格

- **WHEN** 開啟通知、網址填 `ftp://x`，按儲存
- **THEN** 儲存失敗、舊設定不變

#### Scenario: save 端點的回應

- **WHEN** POST `/adminPage/crowdsecGuard/wafWebhook/save`（帶 `enabled`、`url`、`windowMinutes`、`threshold`），有欄位不合格
- **THEN** 回 `success=false`、`status "WAF_WEBHOOK_INVALID"`，設定一筆都不改

### Requirement: 超過門檻才通知

同步結果 `ok` 後（新增 0 列也判斷），[now − 時間窗, now] 內全部站台 `action=block` 的 `WafEvent` 列數 MUST 大於門檻才送一則；一列合併了幾筆命中都只計一次；同步結果不是 `ok` 不判斷。

#### Scenario: 等於門檻不送、多一列才送

- **WHEN** 門檻 25、時間窗 10 分鐘，10 分鐘內有 25 列擋下（其中一列合併了同一秒的 3 筆命中）加 10 列只記錄，同步 `ok`
- **THEN** 不送
- **WHEN** 第 26 列擋下入庫後同步 `ok`
- **THEN** 送 1 則，`blockedCount` 26

#### Scenario: 同步失敗不判斷，之後沒有新事件仍判斷

- **WHEN** 窗內已有 26 列擋下、剛儲存設定（還沒通知過），LAPI 連不上，同步 `failed`
- **THEN** 不送
- **WHEN** LAPI 恢復、沒有新事件、26 列仍在窗內，同步 `ok`、`added` 0
- **THEN** 送 1 則，`blockedCount` 26

### Requirement: 同一時間窗只通知一次

成功送出後，未滿一個時間窗 MUST NOT 再送；滿了且仍超過門檻再送；儲存設定清掉冷卻。

#### Scenario: 未滿不送、滿窗再送

- **WHEN** 08:10 成功通知、時間窗 10 分鐘，08:15 同步時仍超過門檻
- **THEN** 不送
- **WHEN** 08:20 同步時仍超過門檻
- **THEN** 送第 2 則

#### Scenario: 冷卻的起點與滿窗邊界

- **WHEN** 正式通知成功，之後的同步判斷是否仍在冷卻
- **THEN** 冷卻起點是成功那次同步的 now（等於該則通知的 `windowEnd`）；`now − 起點 ≥ 時間窗` 才算已滿，恰滿一個時間窗就再判斷

### Requirement: 通知內容是固定 JSON

正式通知的鍵、型別與標頭 MUST 固定，`event` 為 `waf.threshold_exceeded`、`test` 為 `false`。

#### Scenario: 收件端收到固定 JSON

- **WHEN** 超過門檻，執行同步
- **THEN** 收件端收到的 JSON 恰有 8 個鍵、`Content-Type` 是 `application/json; charset=utf-8`

#### Scenario: 傳送方法、標頭與各鍵的值

- **WHEN** 送出通知
- **THEN** 用 `POST`，帶 `Content-Type: application/json; charset=utf-8` 與 `User-Agent: nginxWebUI/WAF-webhook`
- **AND** 正式通知的 8 個鍵如 `{"event":"waf.threshold_exceeded","test":false,"blockedCount":31,"threshold":25,"windowMinutes":10,"windowStart":"2026-12-29T08:00:30Z","windowEnd":"2026-12-29T08:10:30Z","sentAt":"2026-12-29T08:10:31Z"}`
- **AND** 時間是 UTC ISO-8601 到秒，值為 null 的鍵也要送出

### Requirement: 傳送的位址與逾時限制

送出前 MUST 過 `OutboundUrlGuard.check`，被擋不送；5 秒沒回應算逾時；不跟轉址；非 2xx 算失敗。

#### Scenario: 被擋的位址

- **WHEN** 網址 `http://169.254.169.254/hook`，超過門檻後同步
- **THEN** 沒發請求、失敗原因 `blocked`

### Requirement: 正式傳送失敗的紀錄

正式傳送失敗 MUST 寫失敗時間與原因（`http` 附狀態碼），日誌不含網址；不開始冷卻，下一次結果是 `ok` 的同步再試；同步結果與「立即同步」的回應不等傳送、也不因傳送失敗改變。

#### Scenario: 收件端回 500

- **WHEN** 收件端回 500，執行同步
- **THEN** 同步回 `ok`、`settings` 的 `lastFailure` 是 `http`、`httpStatus` 500
- **WHEN** 下一次同步 `ok`
- **THEN** 再送 1 次

### Requirement: 測試傳送

測試傳送 MUST 用請求帶的網址送測試 JSON（`event` 為 `waf.test`），只檢查網址；`windowMinutes`、`threshold` 各自合格才照送，缺少、空白、非整數或不在範圍內時送 `null`、不回錯；結果只回給呼叫者，不改開關、冷卻與失敗紀錄。

#### Scenario: 關閉狀態下測試

- **WHEN** 通知關閉、填有效網址，按測試
- **THEN** 收件端收到 `test=true`，`settings` 仍 `enabled=false`、`lastFailure` 不變

#### Scenario: 不合格的數字欄送 null

- **WHEN** 有效網址、`windowMinutes=10`、`threshold=0`，測試
- **THEN** 收件端收到 `windowMinutes` 10、`threshold` `null`
- **WHEN** 有效網址、不帶 `windowMinutes`、`threshold=1000001`，測試
- **THEN** 兩個都是 `null`

#### Scenario: 測試 JSON 與 test 端點的回應

- **WHEN** POST `/adminPage/crowdsecGuard/wafWebhook/test`（`url` 必帶，`windowMinutes`、`threshold` 可不帶）
- **THEN** 測試 JSON 的鍵與正式通知相同：`event` 為 `waf.test`、`test` 為 `true`、`blockedCount` 為 `0`、`windowStart`／`windowEnd` 為 `null`，`threshold`／`windowMinutes` 各自是請求帶來且合格（整數、在範圍內）的值，否則 `null`
- **AND** 回 `{ok:true}` 或 `{ok:false, reason, httpStatus}`；`reason` 是 `timeout`、`unreachable`、`blocked`、`http` 之一，只有 `http` 帶 `httpStatus`
- **AND** 網址語法不合格回 `success=false`、`status "WAF_WEBHOOK_INVALID"`、不發請求；語法合格時一律 `success=true`，送不出去放在 `obj.ok=false`

### Requirement: Webhook 設定對話框

WAF 事件分頁工具列 MUST 有「Webhook 通知」按鈕，開出的對話框有開關、網址、時間窗、門檻、固定 JSON 說明、關閉時「Webhook 通知已關閉」、開啟且數字有效時 `wafWebhookRule` 句子、最近一次傳送失敗（以 `wafWebhookFailureAt` 顯示「YYYY-MM-DD HH:mm・原因」，沒有時「沒有傳送失敗的紀錄」）；另有載入中、讀取失敗加「重試」、儲存中、儲存成功、儲存失敗保留表單的狀態。表單沒改時「儲存」停用。

#### Scenario: 顯示最近一次失敗

- **WHEN** 上次失敗是 2026-12-29 16:10:42 逾時，開對話框
- **THEN** 顯示「2026-12-29 16:10・接收端未在時間內回應」

#### Scenario: 讀取設定失敗與開啟但數字不合格

- **WHEN** 讀 `settings` 得到 `success=false` 且 `status` 不是 `"401"`，或請求失敗
- **THEN** 當成讀取失敗
- **WHEN** 開啟通知但時間窗或門檻不合格
- **THEN** 「Webhook 通知已關閉」與 `wafWebhookRule` 兩句都不顯示

#### Scenario: 儲存按鈕可按的條件

- **WHEN** 對話框開著
- **THEN** 「儲存」只在設定載入成功、是超管、不在儲存中、三欄都合格、且表單與載入的設定至少一項不同時可按
- **AND** `save` 回 `WAF_WEBHOOK_INVALID` 時顯示儲存失敗

### Requirement: Webhook 欄位的行內提醒

不合格的欄位 MUST 在移出後顯示提醒：開啟時網址空白「請輸入 Webhook 網址」，網址格式不對「請輸入有效的 Webhook 網址」，時間窗或門檻空白（開啟時）、不是整數或小於 1「請輸入大於 0 的整數」，超過上限「請輸入 1 到 <上限> 的整數」；有一欄不合格「儲存」就停用、沒有 `save` 請求；改回合格提醒消失。

#### Scenario: 門檻填 0 再改回合法值

- **WHEN** 開啟通知、網址及時間窗有效、門檻原為 25，改填 0 並移出欄位
- **THEN** 門檻下方顯示「請輸入大於 0 的整數」，儲存停用且沒有 `save` 請求
- **WHEN** 改回合法且與原設定不同的值（30）
- **THEN** 提醒消失，儲存可用

#### Scenario: 網址空白與格式錯誤

- **WHEN** 同樣的設定，清空網址並移出
- **THEN** 顯示「請輸入 Webhook 網址」，測試傳送與儲存都停用
- **WHEN** 改填 `https://` 並移出
- **THEN** 顯示「請輸入有效的 Webhook 網址」，兩顆仍停用，沒有 `test` 與 `save` 請求

#### Scenario: 時間窗超過上限

- **WHEN** 同樣的設定，時間窗改填 1441 並移出
- **THEN** 顯示「請輸入 1 到 1440 的整數」，儲存停用

#### Scenario: 欄位與按鈕規則

- **WHEN** 輸入任一欄位（合格與否隨輸入即時算，網址先去掉前後空白）
- **THEN** 網址空白：開關開時不合格、開關關時合格，提醒「請輸入 Webhook 網址」
- **AND** 網址不是有效網址或超過 2,048 字：開關開或關都不合格，提醒「請輸入有效的 Webhook 網址」
- **AND** 時間窗或門檻空白：開關開時不合格、開關關時合格，提醒「請輸入大於 0 的整數」
- **AND** 時間窗或門檻不是整數或小於 1：開關開或關都不合格，提醒「請輸入大於 0 的整數」
- **AND** 時間窗大於 1,440 或門檻大於 1,000,000：開關開或關都不合格，提醒「請輸入 1 到 <上限> 的整數」（下限 1、上限是該欄的最大值，數字不加千分位）
- **AND** 其他有效值合格、無提醒
- **AND** 前端的有效網址是 `new URL(值)` 解析成功、協定是 `http:` 或 `https:`、`hostname` 不是空的、沒有帳密、沒有 `#` 片段；後端 `checkSyntax` 仍是最後依據
- **AND** 提醒在不合格的欄位移出後顯示，使用者把開關打開時三欄都視同已移出，改回合格就消失

### Requirement: 測試傳送按鈕

「測試傳送」MUST 只看網址：不是空白且合格才能按，與開關、時間窗、門檻、表單有沒有改無關；時間窗、門檻各自不是空白且合格才帶進 `test` 請求，否則不帶；按測試不改表單與開關；傳送中顯示「正在傳送測試…」且按鈕停用，成功「已送出測試」，失敗「無法送出測試。<原因>」，傳送失敗的 4 種原因各對應一句，`WAF_WEBHOOK_INVALID` 對應「請輸入有效的 Webhook 網址」。

#### Scenario: 接收端回 503

- **WHEN** `test` 回 `{ok:false, reason:"http", httpStatus:503}`，按測試
- **THEN** 顯示「無法送出測試。接收端回應 HTTP 503」

#### Scenario: 只帶合格的數字欄

- **WHEN** 開啟、網址有效、時間窗 10、門檻 0（儲存停用），按測試
- **THEN** `test` 請求帶 `url` 與 `windowMinutes=10`、不帶 `threshold`，表單門檻仍是 0
- **WHEN** 門檻改成空白、時間窗改成 1441，按測試
- **THEN** 請求只帶 `url`

#### Scenario: 可按的條件與 4 種失敗原因

- **WHEN** 對話框開著
- **THEN** 「測試傳送」只在設定載入成功、是超管、不在儲存或測試傳送中、網址不是空白且合格時可按，帶去掉前後空白的 `url`
- **AND** `timeout` 顯示「接收端未在時間內回應」、`unreachable` 顯示「無法連到接收端」、`blocked` 顯示「不允許傳送到這個位址」、`http` 顯示「接收端回應 HTTP <狀態碼>」
- **AND** 正式與測試的 Webhook 傳送失敗只呈現這 4 種原因，不呈現接收端回應內容或網址；輸入錯誤、請求失敗或未知的原因值改用網址提示或通用錯誤提示，不算第五種原因

### Requirement: 非超管看到無法設定

`settings` 回 `success=false`、`status "401"` 時，對話框 MUST 顯示「目前無法設定 Webhook 通知」，設定欄位、「儲存」與「測試傳送」停用；「取消」只關閉對話框。

#### Scenario: 非超管開對話框

- **WHEN** 非超管開對話框
- **THEN** 看到提醒、不能儲存與測試，設定欄位停用
- **WHEN** 按「取消」
- **THEN** 只關閉對話框
