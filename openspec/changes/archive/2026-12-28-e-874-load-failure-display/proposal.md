## Why

後台外框載入失敗時，內容區仍留著舊側欄的 200px 空白，手機寬度下內容只剩 160px；頁面區的載入失敗畫面用鍵盤 Tab 到「重新載入」時看不到焦點。外框失敗訊息區塊本身也沒有被版面測試量到。

## What Changes

- 外框載入失敗而且沒有舊側欄時，內容區貼齊視窗左緣。
- 載入失敗訊息區塊裡的重新載入鈕，鍵盤聚焦時顯示焦點外框。
- 外框失敗的版面測試補量訊息區塊本身。

## Impact

- 新規格 `load-failure-display`。
- `shell.html`、`common.html` 各加一條樣式規則；E2E `48`、`119` 加斷言與測試。不改 Java、前端程式、字典與設定。
- [Linear Spec E-874](https://linear.app/elf-express/issue/E-874)
- [Linear Plan E-875](https://linear.app/elf-express/issue/E-875)
