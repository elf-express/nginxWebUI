## Why

`E-864` 後續清單第 1、2 項指出：管理員在「CrowdSec 防護」的「最近被擋下的 IP」與首頁儀表板選了站台時，沒有 Host 的請求與 WAF 事件沒有照 `E-864` 驗收條件第 7 項的規則以預設站台為候選，會被漏掉或一律標成分不出站台。現在 `openspec/specs/` 沒有這兩處的站台規則。

## What Changes

- 規格 `waf-events` 新增 1 條：首頁儀表板 WAF 區塊選站台時，沒有 Host 的事件以預設站台為候選。
- 新增規格 `access-log-site-attribution`，收 2 條：「最近被擋下的 IP」與首頁儀表板流量區塊選站台時，沒有 Host 的請求算進預設站台。
- 程式與測試由 `E-880` 修改；本 change 只記錄規格差異。

## Capabilities

### New Capabilities

- `access-log-site-attribution`: 依站台篩選 access.log 的被擋請求與流量統計時，怎麼判斷一行屬於哪個站台。

### Modified Capabilities

- `waf-events`: 新增首頁儀表板 WAF 區塊對沒有 Host 事件的站台歸屬。

## Impact

- 影響範圍：`BlockedRequestLogReader`、`CrowdSecGuardController`、`DashboardService`、「CrowdSec 防護」的「最近被擋下的 IP」與首頁儀表板。
- 資料表、日誌格式與語系檔不變。
- Linear：Spec `E-879`，Plan `E-880`、`E-881`。
