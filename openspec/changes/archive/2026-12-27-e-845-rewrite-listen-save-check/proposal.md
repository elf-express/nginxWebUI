## Why

管理員在反向代理開啟 SSL 與 HTTP 轉 HTTPS 時，轉址監聽埠填了產生不出設定的寫法（多個埠如 `80,81`、由大到小的範圍如 `90-80`，或開了 IPv6 卻填 `unix:` 開頭），要在存檔當下就被擋下並看到該怎麼填；不再是存檔成功、之後這個站台卻整個沒有出現在 nginx 設定裡。

## What Changes

1. 後台存檔（`/adminPage/server/addOver`）在現有檢查都通過之後多一道：轉址埠要通過產生設定用的同一個判斷。
2. 對外 API（`/api/server/insertOrUpdate`）同樣多這一道，條件照現有的部分更新規則。
3. 新訊息鍵 `serverStr.rewriteListenInvalid`（三語）。
4. Vue 版反向代理表單送出前做對應的檢查並顯示新訊息。
5. 同步單元測試、E2E 與規格差異。

- [Linear Spec E-845](https://linear.app/elf-express/issue/E-845)
- [Linear Plan E-846](https://linear.app/elf-express/issue/E-846)
- [Linear Plan E-847](https://linear.app/elf-express/issue/E-847)
