# dashboard-waf-trend-range Specification

## Purpose

記錄首頁防護儀表板的「WAF 攔截趨勢」除了頁首的預設區間，怎麼自己輸入幾小時或幾天：查詢端點收什麼、回什麼、什麼時候拒絕，以及畫面上的輸入檢查、套用、停用與錯誤狀態。

## Requirements

### Requirement: WAF 趨勢可以查自訂長度

`GET /adminPage/dashboard/wafTrend` MUST 收 `seconds`（3600 的正整數倍，最長到 WAF 事件保留天數；不帶也算錯）與選填的 `serverId`（規則同 `snapshot`），成功時回應的 `obj` 只含 `generatedAt`、`from`、`to`、`serverId`、`waf` 五鍵，`to - from` 的毫秒值等於 `seconds` × 1000；`seconds` 不合時 MUST 回 `invalid_seconds`，站台不存在時 MUST 回 `invalid_server`。登入後以 GET 查詢 MUST NOT 回 405。

#### Scenario: 查 12 小時

- **WHEN** 已登入，GET `wafTrend?seconds=43200`
- **THEN** 成功，`obj` 的鍵恰是那五個，`to - from` 是 43,200,000。

#### Scenario: seconds 不合

- **WHEN** 已登入，`seconds` 不帶、`0`、`1800`、`5400`、`31622400`
- **THEN** 都回 `invalid_seconds`；`seconds=3600` 成功。

#### Scenario: 站台不存在

- **WHEN** 已登入，`serverId=no-such-site&seconds=3600`
- **THEN** 回 `invalid_server`。

### Requirement: WAF 趨勢可以自訂幾小時或幾天

首頁儀表板「WAF 攔截趨勢」旁的區間 MUST 有三個預設與「自訂」。自訂輸入正整數與單位（小時或天），最長到事件保留天數，套用後 MUST 只換這張圖（以 `wafTrend` 查），WAF 數字、類別與流量區塊照頁首區間；換站台時以同一自訂重查。選預設 MUST 把整個儀表板換成那個區間並離開自訂。輸入不合時套用停用並以 `role="alert"` 顯示錯誤；空白只停用。還沒有 snapshot 時自訂停用。snapshot 的 WAF 區段不可用時四個選項都停用。只有 `wafTrend` 回不可用時仍可選區間。

#### Scenario: 自訂小時與天

- **WHEN** 保留 30 天、頁首 24 小時，自訂 12 小時套用，再自訂 3 天套用
- **THEN** `wafTrend` 依序以 `seconds` 43200、259200 查，圖的區間文字是 `dashboardStr.wafTrendHourSpan`（12）、`dashboardStr.wafTrendDaySpan`（3）；`snapshot` 仍以 86400 查。

#### Scenario: 輸入檢查

- **WHEN** 保留 30 天，單位小時輸入 `0`、`721`，單位天輸入 `0`、`31`
- **THEN** 依序顯示 `dashboardStr.wafTrendInvalid`、`dashboardStr.wafTrendTooLong`（720 小時）、`dashboardStr.wafTrendInvalid`、`dashboardStr.wafTrendTooLong`（30 天），套用停用；輸入 `720` 小時、`30` 天可以套用；空白時套用停用、沒有錯誤。

#### Scenario: 查詢失敗、沒有資料與不可用

- **WHEN** 自訂已套用，`wafTrend` 失敗；之後回全 0；之後回不可用
- **THEN** 依序顯示 `dashboardStr.wafTrendFailed` 與 `commonStr.wafRetry`、`dashboardStr.wafTrendEmpty`、`dashboardStr.wafTrendUnavailable`，後兩者不畫圖。

#### Scenario: 停用

- **WHEN** 尚未套用自訂且還沒有 snapshot，之後 snapshot 的 WAF 區段不可用
- **THEN** 前者自訂停用、三個預設可用，顯示 `dashboardStr.wafTrendRetentionUnknown`；後者四個選項都停用，顯示 `dashboardStr.wafTrendUnavailable`，不查 `wafTrend`。

#### Scenario: 換站台與選預設

- **WHEN** 自訂 12 小時已套用，換站台 S，再選 7 天
- **THEN** 換站台後以 S 與 43200 重查；選 7 天後整個儀表板改 7 天、離開自訂。
