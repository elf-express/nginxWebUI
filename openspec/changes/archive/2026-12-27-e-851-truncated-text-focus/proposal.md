- [Linear Spec E-851](https://linear.app/elf-express/issue/E-851)
- [Linear Plan E-852](https://linear.app/elf-express/issue/E-852)

## Why

測試連線結果的每一格都可 focus，只用鍵盤的管理員要按很多次 Tab 才到「關閉」鈕；「啟用配置」頁兩個主檔標題被「…」截斷時看不到完整路徑。

## What Changes

- 測試連線對話框只有文字實際被截斷的格子可 focus 並有 tooltip。
- 「啟用配置」頁左右兩個主檔標題被截斷時可 focus，滑鼠移上與鍵盤 focus 都以 tooltip 顯示整句標題。

## Impact

- 規格 `admin-ui-layout`：修改「測試連線對話框版面」，新增「啟用配置主檔標題被截斷時顯示全文」。
- 只改前端呈現：`ConnectivityModal.vue`、`GeneratedPanel.vue`、`TargetPanel.vue` 與共用的截斷判斷；不新增端點、資料、文案鍵。
