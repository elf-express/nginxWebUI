## ADDED Requirements

### Requirement: 統計卡依內容區寬度排列

上排統計卡 MUST 依內容區寬度排成 8、4 或 2 欄，頁面不出現橫向捲軸。

#### Scenario: 內容區夠寬

- **WHEN** 視窗 1440、AI 面板收合，打開監控首頁
- **THEN** 8 張卡排成一列，順序是請求數、獨立 IP、4xx 回應、5xx 回應、WAF 攔截、CPU 使用率、記憶體使用、磁碟使用。

#### Scenario: AI 面板展開

- **WHEN** 視窗 1440、AI 面板展開（內容區約 910），打開監控首頁
- **THEN** 8 張卡排成 4 欄兩列。

#### Scenario: 內容區很窄

- **WHEN** 內容區寬度小於 600，打開監控首頁
- **THEN** 8 張卡排成 2 欄。

## MODIFIED Requirements

### Requirement: 監控首頁有 Vue 版並預設顯示

開 `/adminPage/monitor` 時不論網址有沒有 `legacy=1`，系統 MUST 顯示監控首頁的 Vue 版：載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`，麵包屑為 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 內有 8 張統計卡，頁面沒有 `data-testid="monitor-grid"` 與網速圖。

#### Scenario: 預設網址

- **WHEN** 開 `/adminPage/monitor`
- **THEN** 載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`（zh_TW「系統執行狀態」），麵包屑 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 有 8 張統計卡，沒有 `data-testid="monitor-grid"`，沒有網速圖。

#### Scenario: 帶 legacy=1

- **WHEN** 已登入，開 `/adminPage/monitor?legacy=1`
- **THEN** 載入 `/js/spa/` 的 monitor 入口，`#app h1` 為 `menuStr.monitor`，`#netDiv`、`#nginxGuideDiv` 各 0 個。

### Requirement: 監控讀取端點

系統 MUST 提供 GET `monitor/pageData`，超管與受限帳號都回 `success:true`；`obj` 恰有 `disks`、`diskSummary`、`isInit`、`nginxExe`、`nginxDir`；`disks` 每筆恰有 `path`、`used`、`total`、`percent`，`percent` 是 0–100 的數字；`diskSummary` 是 `null` 或恰有 `used`、`total`、`percent`。

#### Scenario: 超管讀取

- **WHEN** 超管 GET `monitor/pageData`
- **THEN** `success:true`，`obj` 恰有 `disks`、`diskSummary`、`isInit`、`nginxExe`、`nginxDir`；`disks` 每筆恰有 `path`、`used`、`total`、`percent`，`percent` 是 0–100 的數字。

#### Scenario: 受限帳號讀取

- **WHEN** 受限帳號 GET `monitor/pageData`
- **THEN** `success:true`。

#### Scenario: 同一裝置的多個掛載點

- **WHEN** 同一裝置有 9 個掛載點，各為已用 6.6 GiB、總共 26.7 GiB，另有一筆 `overlay`，GET `monitor/pageData`
- **THEN** `diskSummary` 是 `used` 6.6 GiB、`total` 26.7 GiB、`percent` 等於該裝置的百分比；`disks` 仍有全部筆數。

#### Scenario: 兩個容量相同的裝置

- **WHEN** 兩個不同裝置的容量與已用量都相同，GET `monitor/pageData`
- **THEN** `diskSummary` 的 `total` 是兩者相加。

#### Scenario: 只有一筆 overlay

- **WHEN** 只有一筆 `overlay` 掛在 `/`，GET `monitor/pageData`
- **THEN** `diskSummary` 用這一筆。

#### Scenario: 沒有任何檔案系統

- **WHEN** 沒有任何檔案系統，GET `monitor/pageData`
- **THEN** `diskSummary` 是 `null`。

### Requirement: 系統監控卡

Vue 版 MUST 把 CPU 卡與記憶體卡顯示為上排統計卡的第 6、7 張，值分別是 `monitor/load` 的 `cpuRatio`、`memRatio`，副標是核心數／執行緒數、已用／總共；沒有進度條。

#### Scenario: 打開 Vue 版

- **WHEN** 打開 Vue 版，`load` 回 `cpuRatio` `0.75%`、`memRatio` `44.81%`
- **THEN** CPU 卡顯示 `0.75%` 與核心數／執行緒數，記憶體卡顯示 `44.81%` 與已用／總共；頁面沒有 `data-testid="monitor-grid"`。

#### Scenario: 數值更新

- **WHEN** `load` 依序回兩組不同的數字，等到第二次回應
- **THEN** 兩張卡是第二組。

#### Scenario: load 還沒回應

- **WHEN** `load` 還沒回應
- **THEN** CPU 卡與記憶體卡的值是「—」，沒有副標。

### Requirement: 磁碟用量

Vue 版 MUST 以上排第 8 張硬碟卡只顯示 `diskSummary` 的使用率與「( 已用:X / 總共:Y )」，不列掛載點。

#### Scenario: 兩筆磁碟

- **WHEN** `pageData` 回兩筆磁碟與 `diskSummary`
- **THEN** 硬碟卡只有一組整體數字，頁面沒有這兩個路徑。

#### Scenario: 沒有磁碟

- **WHEN** `pageData` 的 `diskSummary` 是 `null`
- **THEN** 硬碟卡的值是「—」，副標是 `commonStr.noData`。

#### Scenario: 路徑含標記

- **WHEN** `pageData` 回一筆 `path` 為 `<img src=x onerror=window.__x=1>` 的磁碟，開 Vue 版
- **THEN** 頁面沒有這段原字串、沒有 `src="x"` 的 `img`，`window.__x` 為 undefined。

#### Scenario: 整體使用率

- **WHEN** `pageData` 回 `diskSummary` `{used:"6.6 GiB", total:"26.7 GiB", percent:24.81}` 與 9 筆 `disks`，打開 Vue 版
- **THEN** 硬碟卡顯示 `24.81%` 與「( 已用:6.6 GiB / 總共:26.7 GiB )」，頁面沒有任何掛載點路徑。

#### Scenario: 沒有 diskSummary 欄位

- **WHEN** `pageData` 沒有 `diskSummary` 欄位，打開 Vue 版
- **THEN** 值是「—」，副標是 `commonStr.noData`，沒有錯誤訊息。

### Requirement: 遠端模式標示系統監控的節點

遠端模式下，Vue 版 MUST 在統計卡列上方顯示 `monitorStr.nodeNote`，CPU、記憶體、磁碟三張卡各有 `monitorStr.nodeTag`，`{0}` 都是節點的描述；本機 MUST NOT 顯示兩者。`monitorStr.nodeNote`、`monitorStr.nodeTag` 的文字：zh_TW「CPU、記憶體與磁碟資料來自節點 {0}」「節點 {0}」，en_US `CPU, memory, and disk data are from node {0}`、`Node {0}`，簡中 `CPU、内存与磁盘数据来自节点 {0}`、`节点 {0}`。

#### Scenario: 遠端節點

- **WHEN** 超管切到遠端節點後打開 Vue 版
- **THEN** 統計卡列上方有「CPU、記憶體與磁碟資料來自節點 <描述>」，後三張卡各有「節點 <描述>」，前五張沒有。

#### Scenario: 本機

- **WHEN** 本機打開 Vue 版
- **THEN** 沒有 `monitorStr.nodeNote` 這行，也沒有小標。

#### Scenario: 字典值

- **WHEN** 讀三份 properties 的 `monitorStr.nodeNote`、`monitorStr.nodeTag`
- **THEN** 等於本需求所列的值，三份的鍵集合相同。

### Requirement: 輪詢不重疊並在分頁隱藏時暫停

`load` MUST 在上一次結束 1 秒後再發；分頁隱藏時 MUST 暫停，回到前景立刻發一次；離開頁面 MUST NOT 再發。Vue 版 MUST NOT 發 `monitor/network`。

#### Scenario: 回應很慢

- **WHEN** `load` 每次延遲 3 秒
- **THEN** 最多一個 `load` 在途。

#### Scenario: 分頁隱藏後恢復

- **WHEN** 分頁 hidden 等 5 秒，再恢復 visible
- **THEN** hidden 期間沒有新的 `load`；恢復 visible 後 1 秒內送一個。

#### Scenario: 不請求網速

- **WHEN** 打開 Vue 版停留 10 秒
- **THEN** `monitor/network` 0 次。

### Requirement: 讀取失敗時顯示錯誤

`load` 失敗時，統計卡列下方 MUST 顯示 `spaStr.loadFailed` 與 `spaStr.reload` 鈕並停止輪詢，CPU、記憶體卡保留上次的值，按鈕重新開始。

#### Scenario: 網速讀取失敗

- **WHEN** 打開 Vue 版停留 10 秒
- **THEN** 沒有送出 `monitor/network`，也沒有網速的錯誤列。

#### Scenario: 恢復後重新載入

- **WHEN** `load` 失敗後改回正常，按 `spaStr.reload`
- **THEN** 兩張卡更新，錯誤列消失。

#### Scenario: 系統資訊讀取失敗

- **WHEN** `load` 先成功一次再回 `success:false`
- **THEN** 統計卡列下方出現錯誤列與 `spaStr.reload` 鈕，兩張卡仍是上次的值，6 秒內沒有新的 `load`。

#### Scenario: 第一次就失敗

- **WHEN** `load` 第一次就失敗
- **THEN** 兩張卡的值是「—」。

### Requirement: 受限帳號在未初始化時只看到提示

受限帳號開 Vue 版、`isInit:false` 時，系統 MUST NOT 顯示初始化對話框與 `monitorStr.init` 鈕，頁首 MUST 顯示 `monitorStr.initPendingReadOnly`；統計卡照常更新，選單可點到其他頁。

#### Scenario: 受限帳號開未初始化的監控首頁

- **WHEN** 受限帳號，`isInit:false`，開 Vue 版
- **THEN** 沒有對話框與 `monitorStr.init` 鈕，頁首顯示 `monitorStr.initPendingReadOnly`，CPU 卡 3 秒內有值，選單可點到其他頁。

## REMOVED Requirements

### Requirement: 網速圖

**Reason**: Eddie 決定「整個拿掉，不再顯示網速統計」。

**Migration**: 無。

### Requirement: 網速圖的提示、顏色與縮放

**Reason**: 隨網速圖一併移除。

**Migration**: 無。
