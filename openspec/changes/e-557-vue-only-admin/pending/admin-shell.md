## Purpose

記錄後台外框的資料端點、選單、header、載入失敗時顯示的訊息與照字面顯示，也就是後台各頁共用的外框的行為；後台只有 Vue 外框，沒有舊外框可以退回。

## Requirements

<!-- replaces: Vue 外框不讀頁面種子與舊選單 DOM -->
### Requirement: 不提供頁面種子與舊選單

系統 MUST NOT 提供 `#adminShellSeed` 頁面種子，後台頁的 HTML MUST NOT 含舊選單 `.layui-side`。原因：遠端模式下種子與舊選單由節點產生，外框資料會錯位。遷移方式：外框改讀 `GET /adminPage/shell/bootstrap`。

#### Scenario: 頁面沒有種子

- **WHEN** 開 `/adminPage/basic`
- **THEN** HTML 沒有 `#adminShellSeed`，也沒有 `.layui-side`。
