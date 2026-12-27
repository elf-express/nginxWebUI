## Purpose

記錄後台監控首頁（`/adminPage/monitor`）的系統監控卡、磁碟用量、網速圖、輪詢、初始化引導、嵌入的儀表板、權限與字典，以及頁面載入失敗或節點版本過舊時畫面顯示的訊息。

## Requirements

<!-- replaces: 監控首頁載入失敗自動回舊頁 -->
### Requirement: 監控首頁載入失敗顯示訊息

`monitor.js`、chunk 或 `/adminPage/i18n` 載入失敗時，頁面區 MUST 顯示失敗訊息與重新載入鈕（字典三語；字典失敗用內建英文句）；`monitor/pageData` 在遠端模式回 404 MUST 顯示「節點版本過舊，請先升級」、不自動重新載入（畫面有手動的重新載入鈕），其餘失敗顯示 `spaStr.loadFailed` 與 `spaStr.reload`；都不加 `legacy=1`、不轉頁。

#### Scenario: 入口或字典失敗

- **WHEN** 開 `/adminPage/monitor?a=1`，分別讓 `monitor.js` 回 404、`/adminPage/i18n` 載入失敗
- **THEN** 頁面區顯示失敗訊息與重新載入鈕（字典失敗時是內建英文句），網址不變。

#### Scenario: 遠端節點 404

- **WHEN** 遠端模式，`monitor/pageData` 回 404
- **THEN** 顯示「節點版本過舊，請先升級」，有手動的重新載入鈕、不自動重新載入，網址不加 `legacy=1`。

#### Scenario: 其他讀取失敗

- **WHEN** `monitor/pageData` 讀取失敗，而且不是遠端模式的 404
- **THEN** 顯示 `spaStr.loadFailed` 與 `spaStr.reload`，網址不加 `legacy=1`。

### Requirement: 首頁儀表板嵌在監控首頁

Vue 版 MUST 在 `#dashboardApp` 顯示儀表板各區塊，`dashboardStr.title` 為 h2，整頁只有一個 h1（`menuStr.monitor`）。

#### Scenario: Vue 版

- **WHEN** 開 Vue 版
- **THEN** `#dashboardApp` 有儀表板各區塊，`dashboardStr.title` 是 h2，整頁只有一個 h1（`menuStr.monitor`）。
