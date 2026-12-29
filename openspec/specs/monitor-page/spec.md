# monitor-page Specification

## Purpose

記錄後台監控首頁（`/adminPage/monitor`）的系統監控卡、磁碟用量、輪詢、初始化引導、嵌入的儀表板、權限與字典，以及頁面載入失敗或節點版本過舊時畫面顯示的訊息。

## Requirements

### Requirement: 監控首頁有 Vue 版並預設顯示

開 `/adminPage/monitor` 時不論網址有沒有 `legacy=1`，系統 MUST 顯示監控首頁的 Vue 版：載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`，麵包屑為 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 內有 8 張統計卡，頁面沒有 `data-testid="monitor-grid"` 與網速圖。

#### Scenario: 預設網址

- **WHEN** 開 `/adminPage/monitor`
- **THEN** 載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`（zh_TW「系統執行狀態」），麵包屑 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 有 8 張統計卡，沒有 `data-testid="monitor-grid"`，沒有網速圖。

#### Scenario: 帶 legacy=1

- **WHEN** 已登入，開 `/adminPage/monitor?legacy=1`
- **THEN** 載入 `/js/spa/` 的 monitor 入口，`#app h1` 為 `menuStr.monitor`，`#netDiv`、`#nginxGuideDiv` 各 0 個。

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

### Requirement: 初始化引導

超管開 Vue 版、`isInit:false` 時，系統 MUST 自動打開標題為 `monitorStr.init` 的對話框：第一步預選 `monitorStr.install0`；選 `monitorStr.install1` 進第二步，執行檔與目錄兩欄預填 `pageData` 的值，各有可用鍵盤操作的選檔鈕；執行檔或目錄空白時分別提示 `monitorStr.exeAlert`、`monitorStr.dirAlert`；送出成功 MUST 整頁重新載入。第二步兩欄照字面帶入 `nginxExe`、`nginxDir`，不執行其中的 HTML。

#### Scenario: 自動打開

- **WHEN** 超管、`isInit:false`，開 Vue 版
- **THEN** 自動開對話框，標題 `monitorStr.init`，預選 `monitorStr.install0`。

#### Scenario: 第一步直接送出

- **WHEN** 在初始化對話框第一步直接按 `commonStr.submit`
- **THEN** 送出 `nginxExe=nginx`、`nginxDir=`；回 `success:true` 後整頁重新載入。

#### Scenario: 進第二步

- **WHEN** 改選 `monitorStr.install1` 提交
- **THEN** 進第二步，兩欄預填 `pageData` 的值，各有可用鍵盤操作的選檔鈕。

#### Scenario: 執行檔空白

- **WHEN** 在第二步清空執行檔提交
- **THEN** 顯示 `monitorStr.exeAlert`，沒有請求。

#### Scenario: 目錄空白

- **WHEN** 在第二步清空目錄提交
- **THEN** 顯示 `monitorStr.dirAlert`。

#### Scenario: 回上一步

- **WHEN** 在第二步按 `commonStr.back`
- **THEN** 回到第一步。

#### Scenario: nginx 目錄含標記

- **WHEN** DB 的 `nginxDir` 為 `"><img src=x onerror=window.__x=1>`、`nginxExe` 留空，超管開 Vue 版、引導進第二步
- **THEN** 目錄欄的值等於原字串，`window.__x` 為 undefined。

### Requirement: 受限帳號在未初始化時只看到提示

受限帳號開 Vue 版、`isInit:false` 時，系統 MUST NOT 顯示初始化對話框與 `monitorStr.init` 鈕，頁首 MUST 顯示 `monitorStr.initPendingReadOnly`；統計卡照常更新，選單可點到其他頁。

#### Scenario: 受限帳號開未初始化的監控首頁

- **WHEN** 受限帳號，`isInit:false`，開 Vue 版
- **THEN** 沒有對話框與 `monitorStr.init` 鈕，頁首顯示 `monitorStr.initPendingReadOnly`，CPU 卡 3 秒內有值，選單可點到其他頁。

### Requirement: 首頁儀表板嵌在監控首頁

Vue 版 MUST 在 `#dashboardApp` 顯示儀表板各區塊，`dashboardStr.title` 為 h2，整頁只有一個 h1（`menuStr.monitor`）。

#### Scenario: Vue 版

- **WHEN** 開 Vue 版
- **THEN** `#dashboardApp` 有儀表板各區塊，`dashboardStr.title` 是 h2，整頁只有一個 h1（`menuStr.monitor`）。

### Requirement: 受限帳號看不到 QPS 停用與重試

Vue 版 MUST 只對超管顯示 QPS 的停用與重試鈕；受限帳號 MUST NOT 看到這兩個鈕，其餘照常。

#### Scenario: 受限帳號

- **WHEN** 受限帳號開 Vue 版，QPS 回應讓停用與重試的條件成立
- **THEN** 頁面沒有這兩個鈕，其餘照常。

#### Scenario: 超管

- **WHEN** 超管開 Vue 版，QPS 回應讓停用與重試的條件成立
- **THEN** 頁面有這兩個鈕。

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

### Requirement: 監控首頁字典取自主控端

遠端模式下，Vue 版監控首頁 MUST 由主控端提供字典：`/adminPage/i18n` 請求帶 `X-Local-Page: monitor`，由主控端回應、MUST NOT 轉發給節點；畫面 MUST NOT 出現 `monitorStr.`、`dashboardStr.` 開頭的原始鍵名。

#### Scenario: 節點字典缺少監控與儀表板的鍵

- **WHEN** 遠端模式，stub 的字典沒有 `monitorStr.*`、`dashboardStr.*`，打開 Vue 版
- **THEN** 主控端收到帶 `X-Local-Page: monitor` 的 `/adminPage/i18n`，stub 收到 0 個；畫面沒有這兩個前綴的原始鍵名。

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

### Requirement: 網速以位元組計算並排除虛擬介面

`monitor/network` 的 `send`、`receive` MUST 加總非 loopback、名稱不以 `veth`、`docker`、`br-`、`virbr` 開頭的介面，以兩次取樣的位元組差 ÷ 秒數 ÷ 1024 計算（`kB/s`，兩位小數），MUST NOT 依賴 `ifconfig`。

#### Scenario: 排除 loopback 與虛擬介面

- **WHEN** 介面 `eth0` 1 秒收 2048 位元組、`lo` 與 `veth0` 各收 1 MiB
- **THEN** `receive` 為 `2.00`。

#### Scenario: 沒有 ifconfig 的容器

- **WHEN** 在沒有 `ifconfig` 的容器裡用 `curl` 下載 10 MB
- **THEN** `receive` 大於 0。

### Requirement: 網速端點不阻塞

`monitor/network` MUST 除啟動後第一次外都立刻回應，距上次取樣不到 1 秒時回上次結果。

#### Scenario: 連續請求

- **WHEN** 第二次起連續請求 `monitor/network` 10 次
- **THEN** 每次都小於 500ms。

#### Scenario: 取樣間隔內重複請求

- **WHEN** 0.5 秒內呼叫兩次
- **THEN** 兩次回同一組數值。

### Requirement: CPU 使用率格式

`monitor/load` 的 `cpuRatio` MUST 用 `0.00` 加 `%`、`memRatio` MUST 用 `0.00%`，小於 1 補 0；取值丟例外時 MUST 回 `success:false`、`msg` 為 `commonStr.errorInfo`。

#### Scenario: 小於 1 的比例

- **WHEN** CPU 閒置 99.5、記憶體用掉 0.005
- **THEN** `cpuRatio`、`memRatio` 都是 `0.50%`。

#### Scenario: 取值丟例外

- **WHEN** 取系統資訊時丟例外
- **THEN** 回 `success:false`。

### Requirement: 初始化引導可以關閉

Vue 版的初始化引導 MUST 可用關閉鈕或 Esc 關掉，之後頁首顯示 `monitorStr.initPending` 與 `monitorStr.init` 鈕，按了 MUST 重開引導。

#### Scenario: 按 Esc 關閉

- **WHEN** 超管、`isInit:false`，引導打開時按 Esc
- **THEN** 引導關閉，頁首出現 `monitorStr.initPending`，其餘卡片可操作。

#### Scenario: 重開引導

- **WHEN** 引導關閉後按 `monitorStr.init`
- **THEN** 引導重新打開。

### Requirement: 初始化引導送出失敗時顯示訊息

`addNginxGiudeOver` 回 `success:false` 時，Vue 版 MUST 顯示後端 `msg`、對話框不關；HTTP 錯誤時 MUST 顯示 `commonStr.errorInfo`。

#### Scenario: 後端拒絕

- **WHEN** 送出引導，回 `{success:false,msg:"bad path"}`
- **THEN** 顯示 `bad path`，對話框不關，沒有 pageerror。

#### Scenario: HTTP 錯誤

- **WHEN** 送出引導，回 500
- **THEN** 顯示 `commonStr.errorInfo`。

### Requirement: nginx 路徑設定與 QPS 停用重試限超管

`monitor/addNginxGiudeOver`、`dashboard/qpsRetry`、`dashboard/qpsDisable` MUST 只有超管能用，其餘帳號回 `{success:false, status:"401", msg:<loginStr.notPermission>}`，MUST NOT 執行 controller。

#### Scenario: 受限帳號送出

- **WHEN** 受限帳號帶有效 CSRF token POST 三個端點
- **THEN** 都回 `loginStr.notPermission`，狀態沒變。

#### Scenario: 遠端模式受限帳號

- **WHEN** 遠端模式，受限帳號帶有效 CSRF token POST `addNginxGiudeOver`
- **THEN** stub 收到 0 個請求。

#### Scenario: 超管送出

- **WHEN** 超管帶有效 CSRF token POST 三個端點
- **THEN** 都成功。

### Requirement: 監控首頁的台灣用語與英文文案

`monitorStr` 的 zh_TW、en_US MUST 為下列值，簡中不改。zh_TW：`cpuRatio`「CPU 使用率」、`memUse`「記憶體使用」、`threadCount`「執行緒數」、`diskUse`「磁碟使用」、`init`「初始化 Nginx 設定」、`exe`「執行檔」；en_US：`cpuRatio` `CPU usage`、`install` `How Nginx is installed on this host`。

#### Scenario: 字典值

- **WHEN** 讀 zh_TW、en_US 兩份 properties
- **THEN** 這些鍵等於本需求所列的值。

#### Scenario: 繁體中文畫面

- **WHEN** zh_TW 開 Vue 版
- **THEN** 有「CPU 使用率」「記憶體使用」，沒有「內存」「線程」「磁盤」。

### Requirement: 監控首頁不再提供 4 個沒用的字典鍵

三份 properties MUST NOT 有 `monitorStr.dirTips`、`exeTips`、`join`、`pathAlert`。原因：沒有程式或測試引用；遷移方式：無。

#### Scenario: 字典沒有這 4 個鍵

- **WHEN** 讀三份 properties
- **THEN** 沒有這 4 個鍵，三份的鍵集合相同。

#### Scenario: 沒有其他引用

- **WHEN** 在 properties 以外的檔案搜尋這 4 個鍵
- **THEN** 0 筆。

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
