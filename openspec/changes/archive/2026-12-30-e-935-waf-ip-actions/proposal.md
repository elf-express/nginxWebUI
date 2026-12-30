## Why

[Linear Spec E-935](https://linear.app/elf-express/issue/E-935) 定案：管理者要能在 WAF 事件頁當場封鎖或放行 IP 與網段，並讓短時間內被擋太多次的 IP 自動封鎖。這些行為要寫進現況規格。本 change 由 [Linear Plan E-944](https://linear.app/elf-express/issue/E-944) 轉錄已定案的驗收條件。

## What Changes

- 新增 capability `waf-ip-actions`：6 條需求，涵蓋影響範圍預覽、逐項執行與回報、網段放行、事件列與勾選、貼上與確認、CrowdSec 不可用時停用。
- 新增 capability `waf-auto-ban`：4 條需求，涵蓋設定的讀取與儲存、同步後自動封鎖、設定面板、封鎖名單標示。

## Impact

- `openspec/specs/` 沒有本次 WAF 批次操作與自動封鎖的規則；歸檔時新增 `waf-ip-actions` 與 `waf-auto-ban` 兩份現況規格。
- `waf-events`、`crowdsec-lapi-errors` 不改。
- 本 change 只動 `openspec/`；程式由 E-940、E-941、E-942、E-943、E-954 修改。
