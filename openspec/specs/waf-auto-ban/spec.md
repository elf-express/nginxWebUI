# waf-auto-ban Specification

## Purpose

記錄 nginxWebUI 依 WAF 事件自動封鎖短時間內被擋太多次的 IP：設定怎麼存與驗證、每次同步後怎麼挑出與封鎖 IP，以及畫面與封鎖名單怎麼標示。

## Requirements

### Requirement: 自動封鎖設定的讀取與儲存

設定 MUST 預設關閉，從沒存過時回 10、20、4；儲存時時間窗 1～1440、次數 1～100000、時數 1～8760 的整數，不論開關都驗，無效 MUST 不存並回 `wafPositiveInteger`；讀取 MUST 回 `available`（machine 憑證與 bouncer 金鑰都有時為 true）。

#### Scenario: 全新資料庫的預設值

- **WHEN** 全新資料庫，讀設定
- **THEN** 關閉、10、20、4。

#### Scenario: 次數填 0

- **WHEN** 次數填 0，儲存
- **THEN** 失敗、設定不變。

### Requirement: 每次同步後自動封鎖達門檻的 IP

啟用時，每次同步成功後 MUST 算時間窗內 `action=block` 的事件數，達門檻、不是 loopback、不在白名單、本機名單沒有涵蓋它的封鎖的 IP，以 scenario `nginxwebui:waf-auto-ban` 封鎖設定的時數並各寫一則紀錄；同一 IP 被自動封鎖後只算之後的事件；一次最多 100 個；失敗 MUST NOT 改變同步結果。

#### Scenario: 達門檻自動封鎖

- **WHEN** 門檻 20、10 分鐘、4 小時，某 IP 10 分鐘內 20 筆擋下，同步
- **THEN** 假 LAPI 收到該 IP、`4h`、`nginxwebui:waf-auto-ban`；紀錄 `[CrowdSec] auto-ban 198.51.100.24 4h (WAF blocks: 20 in 10 min)`。

#### Scenario: 只記錄的事件不算

- **WHEN** 19 筆擋下加 5 筆只記錄，同步
- **THEN** 不封。

#### Scenario: 白名單與 loopback 不封

- **WHEN** 該 IP 在白名單，或是 `127.0.0.1`，同步
- **THEN** 不封。

#### Scenario: 手動解除後不馬上再封

- **WHEN** 自動封鎖後手動解除，之後沒有新事件，下一次同步
- **THEN** 不封。

#### Scenario: 關閉時不封

- **WHEN** 自動封鎖關閉，同步
- **THEN** 不封。

### Requirement: 自動封鎖設定面板

WAF 事件頁 MUST 有「自動封鎖」按鈕，開面板顯示開關、三欄與 `wafAutoBanAllowlist`；開啟時顯示 `wafAutoBanOnRule`（填入時數、次數、分鐘），關閉時顯示 `wafAutoBanOff`；從沒存過時另顯示 `wafAutoBanDefaults`；欄位無效標在欄位旁（`wafPositiveInteger`）；載入、載入失敗（可重試）、儲存中、儲存成功、儲存失敗、`available: false`（整個停用並顯示 `wafAutoBanUnavailable`）各有畫面。

#### Scenario: 開啟時顯示規則

- **WHEN** 設定為開、10、20、4，開面板
- **THEN** 顯示「同一 IP 在 10 分鐘內被 WAF 擋下至少 20 次時，封鎖 4 小時」。

#### Scenario: 欄位無效不送出

- **WHEN** 次數改 0，按「儲存」
- **THEN** 欄位旁顯示「請輸入大於 0 的整數」，沒有送出。

### Requirement: 封鎖名單標示自動封鎖

社群分類優先；本機 scenario 完全等於 `nginxwebui:waf-auto-ban` 的封鎖，「來源」MUST 顯示 `wafAutoBanSource`，其他值 MUST 照既有 `sourceKeyOf`；解除照既有按鈕。

#### Scenario: 四種來源依序標示

- **WHEN** 本機名單依序有 `nginxwebui:waf-auto-ban`、`nginxwebui:as-ban:123`、`nginxwebui:manual:appsec`、`nginxwebui:manual`，開封鎖名單
- **THEN** 來源依序「自動封鎖」、ASN、WAF、「手動」。

#### Scenario: 加尾碼不算自動封鎖

- **WHEN** 本機 scenario 是 `nginxwebui:waf-auto-ban:x`，開封鎖名單
- **THEN** 來源不是「自動封鎖」（照既有判斷為「手動」）。
