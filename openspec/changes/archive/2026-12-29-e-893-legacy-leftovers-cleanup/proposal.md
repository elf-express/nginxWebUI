## Why

Vue 遷移刪掉舊頁之後，repo 還留著只有舊頁在用的字典鍵、端點與圖檔，現況規格也仍寫著它們。本 change 處理 `E-557` 後續清單第 8、9 項影響到的現況規格，依 [Linear Spec E-893](https://linear.app/elf-express/issue/E-893) 已定案的驗收條件轉錄，計畫見 [Linear Plan E-898](https://linear.app/elf-express/issue/E-898)。

## What Changes

- 刪掉 `login/getLocalType` 端點與 `/img/向导.png`，兩者改列為不提供的舊入口與舊頁資源。
- 選單資料的 `icon` 不再帶 `layui-icon-` 前綴；收到帶前綴的值仍對到同一個圖示。
- 刪掉字典鍵 `loginStr.error4`，登入頁文案需求的鍵數跟著減少。
- 只修改既有需求，沒有新增或移除需求。

## Impact

影響的 capability：

- `admin-login`
- `admin-shell`
- `remote-node-security`
- `shell-menu-icons`
- `vue-only-admin-pages`
