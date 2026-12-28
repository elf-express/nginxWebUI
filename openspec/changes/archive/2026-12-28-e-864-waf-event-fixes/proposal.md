## Why

`E-409` 第 5～17 項指出 nginxWebUI 的 WAF 事件功能有下列問題：vpatch 與 CRS alert 差一秒就拆成兩列、同一事件的規則重複列出、沒有 Host 的事件在站台篩選找不到、IP 部分字串篩選不照字面、同步錯誤與缺口講不清楚、IP 查詢分不出 WAF 事件讀取失敗，以及相關測試缺口。現在 `openspec/specs/` 沒有 WAF 相關規格。

## What Changes

- 新增規格 `waf-events`，收 `E-864` 驗收條件「新增」的 16 條：alert 解析與合併、同步錯誤碼與缺口記錄、事件 API 參數範圍、站台與 IP 篩選，以及 WAF 事件頁、IP 查詢與首頁儀表板的顯示。
- 程式與測試由 `E-865`～`E-868` 修改；本 change 只記錄規格差異。

## Capabilities

### New Capabilities

- `waf-events`: CrowdSec AppSec 的 WAF alert 同步成 WAF 事件時的解析與合併、同步錯誤與缺口記錄，以及事件頁與 IP 查詢的篩選和顯示。

### Modified Capabilities

無。

## Impact

- 影響範圍：`WafAlertParser`、`WafEventService`、`WafEventSyncService`、`CrowdSecClient`、`CrowdSecGuardController`、`DashboardService` 與「CrowdSec 防護」前端頁面。
- 資料表與索引不變；已入庫的事件與規則列不清理、不改寫。
- Linear：Spec `E-864`，Plan `E-865`、`E-866`、`E-867`、`E-868`、`E-869`。
