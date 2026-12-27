## Why

CI 與測試主機上有三個和產品無關的偶發失敗或殘留：E2E 登入在冷啟動時搶在驗證碼圖載完之前送出、TOTP QR 單元測試偶爾解不出 QR、獨立測試站台跑完留下還活著的程序與資料目錄。三件都只改測試程式。

## What Changes

- E2E 的登入輔助函式與錯誤密碼測試等驗證碼圖載完才送出。
- TOTP QR 單元測試以純條碼模式解碼。
- 獨立測試站台停止時等程序結束並刪除自己的資料目錄，啟動中途失敗時做同樣的收尾。

## Impact

- 新規格 `test-flake-guards`；`e2e-run-leftovers` 新增一條需求，既有需求不改。
- 只動測試程式，不改產品行為。
- [Linear Spec E-853](https://linear.app/elf-express/issue/E-853)
- [Linear Plan E-854](https://linear.app/elf-express/issue/E-854)
- [Linear Plan E-855](https://linear.app/elf-express/issue/E-855)
- [Linear Plan E-857](https://linear.app/elf-express/issue/E-857)
