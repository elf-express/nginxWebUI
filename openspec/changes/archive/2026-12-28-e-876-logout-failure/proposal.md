## Why

管理者按登出而登出請求沒送到或伺服器回錯誤時，外框與 noServer 提示頁原本照樣換到登入頁，使用者分不出登出有沒有成功。現況規格沒有寫這個情況。

## What Changes

- 新增 capability `logout-failure`：外框與 noServer 提示頁在登出沒有成功時留在原頁、顯示錯誤，可以再按一次。
- 登出成功時的結果仍由 `admin-shell` 與 `admin-login` 規定，這兩份現況規格不改。

## Impact

- 規格：新增 `openspec/specs/logout-failure/`（歸檔時建立）。
- 程式與測試：由 `E-877` 修改，本 change 只寫規格差異。
- Linear：[Spec E-876](https://linear.app/elf-express/issue/E-876)、[Plan E-878](https://linear.app/elf-express/issue/E-878)。
