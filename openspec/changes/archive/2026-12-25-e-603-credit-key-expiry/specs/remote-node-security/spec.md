## ADDED Requirements

### Requirement: 節點可換新 creditKey

`POST /adminPage/login/renewCredit`（表單 `creditKey`）MUST 以有效的 key 換一把有效 7 天的新 key，舊 key 在 2 小時後失效；2 小時內再用同一把舊 key 換新，MUST 回同一把新 key。無效的 key、非 POST、查詢字串帶 `creditKey` 都 MUST 回 `success=false`、`msg` 為 `loginStr.creditInvalid`，不新增也不修改任何 key。

#### Scenario: 以有效的 key 換新

- **WHEN** 帳號 A 有有效 key `k1`，POST `renewCredit`（`creditKey=k1`）
- **THEN** 回 `success=true`、`obj.creditKey=k2`（`k2≠k1`）；用 `k2` POST `/adminPage/remote/version` 回版本 JSON。

#### Scenario: 寬限內重複換新

- **WHEN** `k1` 已換成 `k2`，1 小時後再 POST `renewCredit`（`creditKey=k1`）
- **THEN** 回 `k2`，`Credit` 筆數不變。

#### Scenario: 寬限過後舊 key 失效

- **WHEN** `k1` 已換成 `k2`，2 小時後用 `k1` POST `/adminPage/remote/version`
- **THEN** 不回版本 JSON（被導向登入頁）；用 `k2` 仍回版本 JSON。

#### Scenario: 無效的 key 不能換新

- **WHEN** `k9` 不存在或已過期，POST `renewCredit`（`creditKey=k9`）
- **THEN** `success=false`、`msg` 為 `loginStr.creditInvalid`；`Credit` 筆數不變。

#### Scenario: 非 POST 或 key 放在查詢字串

- **WHEN** `k1` 有效，GET `renewCredit?creditKey=k1`，或 POST `renewCredit?creditKey=k1`
- **THEN** `success=false`；`k1` 照舊有效、沒有新 key。

### Requirement: 主控端每天換新節點的 creditKey

主控端 MUST 每小時檢查一次，對 `creditRenewTime` 為空或已滿 24 小時的伺服器節點 POST 節點的 `renewCredit`（表單 `creditKey`、網址沒有查詢字串、逾時 3 秒、不跟隨轉址）。成功才換掉資料庫裡的 key；404 或 `success=false` 時保留原 key、24 小時後再試；其他失敗保留原 key、下一個小時再試。

#### Scenario: 換新成功

- **WHEN** 節點 `creditKey=k1`、`creditRenewTime` 為空，stub 回新 key `k2`，執行換新
- **THEN** 資料庫 `creditKey=k2`、`creditRenewTime` 為執行時間；stub 收到 `POST /adminPage/login/renewCredit`，網址不含 `?`，表單 `creditKey=k1`。

#### Scenario: 節點沒有換新端點

- **WHEN** stub 回 404，執行換新，1 小時後再執行一次
- **THEN** `creditKey` 仍為 `k1`，`creditRenewTime` 為第一次的執行時間；第二次執行時 stub 收到 0 個請求。

#### Scenario: 節點拒絕換新

- **WHEN** stub 回 200 且 `success=false`，執行換新
- **THEN** `creditKey` 仍為 `k1`，`creditRenewTime` 為執行時間。

#### Scenario: 其他失敗不改資料

- **WHEN** stub 回 500、302 或延遲 5 秒，執行換新
- **THEN** `creditKey` 仍為 `k1`、`creditRenewTime` 不變，不丟例外；302 的轉址目標收到 0 個請求。

#### Scenario: 滿 24 小時才換新

- **WHEN** `creditRenewTime` 分別為 23 小時 59 分前與 24 小時前，執行換新
- **THEN** 前者 stub 收到 0 個請求，後者收到 1 個。

#### Scenario: 一個節點失敗不影響其他節點

- **WHEN** 兩個節點，一個 stub 關閉、一個回 `k2`，執行換新
- **THEN** 回 `k2` 的那個更新，另一個不變。

#### Scenario: 沒有 key 的節點不送請求

- **WHEN** 節點的 `creditKey` 為空，執行換新
- **THEN** 沒有對它送任何請求。

#### Scenario: 以啟動參數關閉換新

- **WHEN** 以 `--project.skipCreditRenew=true` 啟動、節點 `creditRenewTime` 為空，執行每小時任務
- **THEN** stub 收到 0 個請求，`creditKey`、`creditRenewTime` 不變。

### Requirement: 轉發使用資料庫裡最新的 creditKey

主控端切到節點後轉發請求（含上傳），送出的 `creditKey` MUST 是資料庫裡該節點目前的值；資料庫已沒有該節點時 MUST 不轉發，session 改回本機。

#### Scenario: 切換後 key 換新

- **WHEN** 超管切到 stub 節點（當時 `creditKey=k1`），資料庫裡該節點換成 `k2`（換新或編輯節點），同一 session 送一個會轉發的請求
- **THEN** stub 收到的表單 `creditKey=k2`。

#### Scenario: 切換後節點被刪除

- **WHEN** 切到 stub 節點後，該節點從資料庫刪除（另一個 session 刪的），同一 session 送一個會轉發的請求
- **THEN** stub 收到 0 個請求，回應導向 `/adminPage/login/noServer`，之後 session 是本機。

### Requirement: 帳號異動時作廢它的 creditKey

刪除帳號、改密碼、改帳號類型時，該帳號的全部 key MUST 立即失效；`findPass` 重設密碼時全部 key MUST 失效；其他帳號的 key 不受影響。只改兩步驗證、名稱、群組，或登入時的雜湊升級，都 MUST 不作廢。

#### Scenario: 刪除帳號

- **WHEN** 帳號 A、B 各有有效 key，超管刪除 A
- **THEN** A 的 key POST `/adminPage/remote/version` 不回版本 JSON；B 的 key 仍回。

#### Scenario: 改密碼與只關閉兩步驗證

- **WHEN** A 有有效 key，超管改 A 的密碼；另一情況是超管只關閉 A 的兩步驗證（`pass` 為空）
- **THEN** 改密碼後 A 的 key 失效；只關閉兩步驗證時 A 的 key 仍有效。

#### Scenario: 改帳號類型與只改名稱或群組

- **WHEN** A 是受限帳號（`type=1`）且有有效 key，超管把 A 改成超管；另一情況是只改 A 的名稱或群組
- **THEN** 改成超管後 A 的 key 失效；只改名稱或群組時仍有效。

#### Scenario: 刪除自己被擋下

- **WHEN** 超管刪除自己被擋下（`adminStr.cannotDelSelf`）
- **THEN** 自己的 key 仍有效。

#### Scenario: 以 findPass 重設密碼

- **WHEN** 以 `findPass` 啟動
- **THEN** 程序結束後 `Credit` 沒有任何資料。

### Requirement: 升級時既有 creditKey 給 7 天

啟動時，沒有到期時間的既有 key MUST 補成「啟動時間＋7 天」；已有到期時間的不變；再次啟動 MUST 不延長。

#### Scenario: 升級後第一次啟動

- **WHEN** 升級前資料庫有 `k0`（沒有到期時間），新版啟動
- **THEN** `k0` 的到期時間為啟動時間＋7 天，`k0` 可以通過驗證。

#### Scenario: 再次啟動

- **WHEN** 已補過期限，再啟動一次
- **THEN** `k0` 的到期時間不變。

### Requirement: 過期的 creditKey 定期清除

系統 MUST 每天清除一次已過期的 key；未過期的保留。

#### Scenario: 執行每日清除

- **WHEN** 資料庫有一把已過期、一把未過期的 key，執行清除
- **THEN** 只剩未過期的那把。

### Requirement: creditKey 只在期限內、帳號存在時通過驗證

key MUST 存在、未過期，而且核發它的帳號仍存在，才算有效；`AppFilter` 的登入判斷、CSRF 豁免與 `getAdmin()` 都用這個判斷。舊行為：只要 key 存在就當作已登入，帳號刪除後仍通過，`getAdmin()` 回 null。

#### Scenario: key 已過期

- **WHEN** 帳號 A 的 key 已過期，不帶 session POST `/adminPage/remote/version`（表單 `creditKey`）
- **THEN** 不回版本 JSON（被導向登入頁）。

#### Scenario: 核發的帳號已不存在

- **WHEN** 資料庫裡留著帳號已不存在的 key，不帶 session POST `/adminPage/remote/version`（表單 `creditKey`）
- **THEN** 不回版本 JSON。

#### Scenario: key 未過期

- **WHEN** 帳號 A 的 key 未過期，不帶 session POST `/adminPage/remote/version`（表單 `creditKey`）
- **THEN** 回版本 JSON。

### Requirement: getCredit 發出的 creditKey 有效 7 天

`getCredit` 檢查與回應格式不變，任何帳號（含受限帳號）照舊可以取得，但發出的 key MUST 有效 7 天；節點上的權限照舊跟著核發的帳號走。舊行為：發出的 key 永久有效。

#### Scenario: 受限帳號取得 key

- **WHEN** 受限帳號以正確的驗證碼、帳號密碼呼叫 `getCredit`
- **THEN** 回 `success=true` 與 `creditKey`；資料庫該筆到期時間為核發時間＋7 天。

#### Scenario: 受限帳號的 key 權限照舊

- **WHEN** 用受限帳號的 key POST `/adminPage/remote/setAsycPack`
- **THEN** 回 `remoteStr.noPermission`。

#### Scenario: 核發 7 天後失效

- **WHEN** 核發 7 天後，用這把 key POST `/adminPage/remote/version`
- **THEN** 不回版本 JSON。
