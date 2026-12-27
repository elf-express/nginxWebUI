## Requirements

<!-- replaces: 舊版備份頁照舊可用 -->
### Requirement: 舊備份網址轉到啟用配置頁

GET 或帶有效 `_csrf` 的 POST `/adminPage/bak`（已切到遠端節點時由主控端轉址、不轉發給節點）MUST 回 302 到 `/adminPage/conf`，不帶 hash，不自動開備份對話框；`/adminPage/bak/pageData` 等資料端點不變。

#### Scenario: 直接開啟 /adminPage/bak

- **WHEN** 已登入，直接開啟 `/adminPage/bak`
- **THEN** 回 302，網址變成 `/adminPage/conf`（沒有 hash），備份對話框沒有開；GET `bak/pageData` 仍回 `success:true`。

### Requirement: 還原結果在畫面上說清楚

略過校驗與校驗失敗 MUST 都讓使用者看得到。

#### Scenario: 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管在 Vue 備份對話框還原主檔為 `BAD` 的備份

- **WHEN** 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管在 Vue 備份對話框還原主檔為 `BAD` 的備份
- **THEN** 顯示 `bakStr.operationSuccess`，另有一則獨立的警告，文字是 `bakStr.restoreCheckSkipped`。

#### Scenario: 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，超管在 Vue 備份對話框還原主檔為 `BAD` 的備份

- **WHEN** 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，超管在 Vue 備份對話框還原主檔為 `BAD` 的備份
- **THEN** 對話框逐行顯示 `bakStr.restoreCheckFail` 與 `[emerg] <b>bad</b>`（文字），畫面沒有 `<br>`、`&lt;` 字樣，列表筆數不變。
