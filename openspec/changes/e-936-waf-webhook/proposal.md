## Why

[Linear Spec E-936](https://linear.app/elf-express/issue/E-936) 定案的目標：WAF 攔截量超過管理者自己設定的門檻時，系統用 Webhook 通知，不用一直盯著後台。這些行為要寫進現況規格。本 change 由 [Linear Plan E-948](https://linear.app/elf-express/issue/E-948) 轉錄已定案的驗收條件。

## What Changes

- 新增 capability `waf-webhook-notification`：13 條需求，涵蓋 Webhook 設定的預設值、權限與檢查，超過門檻的判斷、冷卻、固定 JSON、傳送限制與失敗紀錄，測試傳送，以及設定對話框。

## Impact

- `openspec/specs/` 沒有 WAF Webhook 通知的規則；歸檔時新增 `waf-webhook-notification` 一份現況規格。
- 其他現況規格不改。
- 本 change 只動 `openspec/`；程式由 E-952、E-945、E-953、E-946 修改。
