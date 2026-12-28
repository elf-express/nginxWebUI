## Why

登入已失效的管理者開後台頁時，Vue 外框會先閃出內建英文的「Failed to load the menu and header.」與「Reload」按鈕，之後才轉到登入頁。這不是外框載入失敗，不該顯示訊息。

## What Changes

- 外框取資料的請求被轉到登入頁時，不顯示外框載入失敗訊息與重新載入鈕，直接轉到登入頁。
- 其他原因的外框失敗照舊顯示訊息。

## Impact

- `admin-shell`：新增一條需求「登入失效時外框不顯示載入失敗訊息」，既有需求不改。
- 只改 `frontend/src/shell/bootstrap.ts` 與測試，沒有新文案、不改後端。
- [Linear Spec E-872](https://linear.app/elf-express/issue/E-872)
- [Linear Plan E-873](https://linear.app/elf-express/issue/E-873)
