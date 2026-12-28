## ADDED Requirements

### Requirement: 登入失效時外框不顯示載入失敗訊息
Vue 外框取 `/adminPage/shell/bootstrap` 的請求被轉到 `/adminPage/login` 開頭的網址時，這不算外框載入失敗，系統 MUST NOT 在外框的位置顯示外框載入失敗訊息與重新載入鈕；`#adminShellApp` MUST 維持隱藏、沒有 `data-shell-failed`，`body` 沒有 `data-admin-shell="active"`，瀏覽器轉到登入頁。其他原因的外框失敗仍顯示訊息。

#### Scenario: 外框資料請求送出前登入失效
- **WHEN** 已登入、視窗 1440 寬，往 `/adminPage/login` 的文件導覽先被測試扣住，開 `/adminPage/basic`，在 `/adminPage/shell/bootstrap` 請求送到伺服器之前清掉瀏覽器的 cookie（伺服器對它回 302 到 `/adminPage/login`）
- **THEN** 外框資料請求被攔到 1 次、回應的最終網址是 `/adminPage/login`；回應結束且原頁再跑過一輪畫面更新後，原頁 `#adminShellApp` 裡出現過 `[data-load-failed]` 的次數是 0，`#adminShellApp` 仍是 `hidden`、沒有 `data-shell-failed`；放行導覽後停在 `/adminPage/login`

#### Scenario: 還沒修改的程式是對照
- **WHEN** 在還沒修改的程式上跑同一支 E2E `--repeat-each=10`
- **THEN** 10 次都失敗在「次數是 0」的斷言，紀錄到的文字含 `Failed to load the menu and header.`（修改前的對照，不提交任何東西）

#### Scenario: 修改後同一支 E2E 全過
- **WHEN** 修改後跑同一支 E2E `--repeat-each=10`
- **THEN** 10 passed、0 failed

#### Scenario: 外框資料請求以登入失效 reject
- **WHEN** `#adminShellApp` 是 `hidden`，`fetchBootstrap` 以 `SessionExpiredError` reject，呼叫 `startAdminShell`
- **THEN** 回 `false`；`#adminShellApp` 仍是 `hidden`、沒有 `data-shell-failed`，文件裡 `[data-load-failed]` 0 個，`body` 沒有 `data-admin-shell`，`window.__adminShellBooted` 是 `undefined`，`console.error` 被呼叫 0 次，`window` 的 `resize` 發出 0 次，頁面 `#unsaved` 的值仍是 `initial`

#### Scenario: 樣式也同時載入失敗
- **WHEN** `fetchBootstrap` 以 `SessionExpiredError` reject，`loadStylesheet` 也 reject，呼叫 `startAdminShell`
- **THEN** 結果與「外框資料請求以登入失效 reject」相同：回 `false`；`#adminShellApp` 仍是 `hidden`、沒有 `data-shell-failed`，文件裡 `[data-load-failed]` 0 個，`body` 沒有 `data-admin-shell`，`window.__adminShellBooted` 是 `undefined`，`console.error` 被呼叫 0 次，`window` 的 `resize` 發出 0 次，頁面 `#unsaved` 的值仍是 `initial`

#### Scenario: 其他原因的失敗仍顯示訊息
- **WHEN** `fetchBootstrap` 以一般的 `Error` reject，呼叫 `startAdminShell`
- **THEN** 回 `false`，外框的位置有一組訊息與按鈕，文字是內建英文 `Failed to load the menu and header.` 與 `Reload`（既有測試 `shows the failure message when bootstrap rejects` 不改、照舊通過）
