## MODIFIED Requirements

### Requirement: 轉發頁面前比對節點版本

已切到遠端節點時，主控端在轉發後台頁面請求（回 HTML 的頁面網址）之前 MUST 比對節點版本，比對規則與「切換節點前檢查在線與版本」相同；版本不同時 MUST NOT 轉發，改由主控端顯示「節點版本過舊，請先升級」（三語，文字來自主控端）與「切回本機」按鈕，按下後回到本機模式並重新載入同一頁。版本相同時照舊轉發；節點連不上或取不到版本時照「節點連不上」的處理（轉到 noServer），不轉發。這個提示頁不掛 Vue 外框。

#### Scenario: 節點版本變成與主控不同

- **WHEN** 已切到節點 N，之後 N 回報的版本變成與主控不同，開 `/adminPage/server`
- **THEN** N 沒有收到這個頁面請求，畫面顯示「節點版本過舊，請先升級」與切回本機按鈕。

#### Scenario: 按切回本機

- **WHEN** 在這個提示頁按切回本機按鈕
- **THEN** 回到本機模式，`/adminPage/server` 顯示本機的列表。

#### Scenario: CrowdSec 防護頁也先比對

- **WHEN** 已切到節點 N，之後 N 回報的版本變成與主控不同，開 `/adminPage/crowdsecGuard`
- **THEN** N 只收到版本查詢、沒有收到這個頁面請求，畫面顯示「節點版本過舊，請先升級」與切回本機按鈕；按切回本機後回到本機的 `/adminPage/crowdsecGuard`。
