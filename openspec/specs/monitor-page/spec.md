# monitor-page Specification

## Purpose

記錄後台監控首頁（`/adminPage/monitor`）的系統監控卡、磁碟用量、網速圖、輪詢、初始化引導、嵌入的儀表板、權限與字典，以及頁面載入失敗或節點版本過舊時畫面顯示的訊息。

## Requirements

### Requirement: 監控首頁有 Vue 版並預設顯示

開 `/adminPage/monitor` 而網址沒有 `legacy=1` 時，系統 MUST 顯示監控首頁的 Vue 版：載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`，麵包屑為 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 在系統監控卡之上。

#### Scenario: 預設網址

- **WHEN** 開 `/adminPage/monitor`
- **THEN** 載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`（zh_TW「系統執行狀態」），麵包屑 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 在系統監控卡之上。

### Requirement: 監控首頁能回舊頁

開 `/adminPage/monitor?legacy=1` 時，系統 MUST 顯示舊監控頁：有 `#netDiv` 與 layui 進度條、沒有 `#app`，網速圖會畫。

#### Scenario: 帶 legacy=1

- **WHEN** 開 `/adminPage/monitor?legacy=1`
- **THEN** 顯示舊頁（有 `#netDiv`、layui 進度條、沒有 `#app`），網速圖會畫。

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

系統 MUST 提供 GET `monitor/pageData`，超管與受限帳號都回 `success:true`；`obj` 恰有 `disks`、`isInit`、`nginxExe`、`nginxDir`；`disks` 每筆恰有 `path`、`used`、`total`、`percent`，`percent` 是 0–100 的數字。

#### Scenario: 超管讀取

- **WHEN** 超管 GET `monitor/pageData`
- **THEN** `success:true`，`obj` 恰有 `disks`、`isInit`、`nginxExe`、`nginxDir`；`disks` 每筆恰有 `path`、`used`、`total`、`percent`，`percent` 是 0–100 的數字。

#### Scenario: 受限帳號讀取

- **WHEN** 受限帳號 GET `monitor/pageData`
- **THEN** `success:true`。

### Requirement: 系統監控卡

Vue 版 MUST 顯示 CPU 卡與記憶體卡，並隨 `monitor/load` 的回應更新：CPU 卡顯示 `monitorStr.cpuRatio`、核心數與執行緒數；記憶體卡顯示 `monitorStr.memUse` 與「已用 / 總共」；進度條有 `role="progressbar"` 與 `aria-valuenow`。

#### Scenario: 打開 Vue 版

- **WHEN** 打開 Vue 版
- **THEN** 3 秒內 CPU 卡顯示 `monitorStr.cpuRatio`、核心數與執行緒數，進度條有 `role="progressbar"` 與 `aria-valuenow`；記憶體卡顯示 `monitorStr.memUse` 與「已用 / 總共」。

#### Scenario: 數值更新

- **WHEN** `load` 依序回兩組不同的數字
- **THEN** 卡片更新成第二組。

### Requirement: 磁碟用量

Vue 版 MUST 依 `pageData` 的 `disks` 逐筆顯示「路徑 (已用 / 總共)」與值等於 `percent` 的進度條，標頭只有 `monitorStr.diskUse`、沒有空括號；沒有磁碟時 MUST 顯示 `commonStr.noData`。

#### Scenario: 兩筆磁碟

- **WHEN** `pageData` 回兩筆磁碟
- **THEN** 每筆顯示「路徑 (已用 / 總共)」與值等於 `percent` 的進度條，標頭只有 `monitorStr.diskUse`、沒有空括號。

#### Scenario: 沒有磁碟

- **WHEN** `pageData` 回 `disks:[]`
- **THEN** 顯示 `commonStr.noData`。

### Requirement: 網速圖

Vue 版 MUST 以 `monitor/network` 的回應畫網速圖：標題 `monitorStr.netStatistics`，圖例 `monitorStr.send`、`monitorStr.receive`，y 軸帶 `kB/s`；只保留最後 10 點，x 軸是瀏覽器時區的 `HH:mm:ss`；容器 `role="img"`，`aria-label` 含最新的發送與接收值。

#### Scenario: 打開 Vue 版

- **WHEN** 打開 Vue 版
- **THEN** 網速圖標題 `monitorStr.netStatistics`，圖例 `monitorStr.send`、`monitorStr.receive`，y 軸帶 `kB/s`；容器 `role="img"`，`aria-label` 含最新發送與接收值。

#### Scenario: 超過 10 點

- **WHEN** `network` 連續回 12 次
- **THEN** 圖上只有最後 10 點，x 軸是瀏覽器時區的 `HH:mm:ss`。

### Requirement: 初始化引導

超管開 Vue 版、`isInit:false` 時，系統 MUST 自動打開標題為 `monitorStr.init` 的對話框：第一步預選 `monitorStr.install0`；選 `monitorStr.install1` 進第二步，執行檔與目錄兩欄預填 `pageData` 的值，各有可用鍵盤操作的選檔鈕；執行檔或目錄空白時分別提示 `monitorStr.exeAlert`、`monitorStr.dirAlert`；送出成功 MUST 整頁重新載入。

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

### Requirement: 受限帳號在未初始化時只看到提示

受限帳號開 Vue 版、`isInit:false` 時，系統 MUST NOT 顯示初始化對話框與 `monitorStr.init` 鈕，頁首 MUST 顯示 `monitorStr.initPendingReadOnly`；監控卡與網速圖照常更新，選單可點到其他頁。

#### Scenario: 受限帳號開未初始化的監控首頁

- **WHEN** 受限帳號，`isInit:false`，開 Vue 版
- **THEN** 沒有對話框與 `monitorStr.init` 鈕，頁首顯示 `monitorStr.initPendingReadOnly`；監控卡與網速圖照常更新，選單可點到其他頁。

### Requirement: 首頁儀表板嵌在監控首頁

Vue 版 MUST 在 `#dashboardApp` 顯示儀表板各區塊，`dashboardStr.title` 為 h2，整頁只有一個 h1（`menuStr.monitor`）。

#### Scenario: Vue 版

- **WHEN** 開 Vue 版
- **THEN** `#dashboardApp` 有儀表板各區塊，`dashboardStr.title` 是 h2，整頁只有一個 h1（`menuStr.monitor`）。

### Requirement: 受限帳號看不到 QPS 停用與重試

Vue 版與 `?legacy=1` 都 MUST 只對超管顯示 QPS 的停用與重試鈕；受限帳號 MUST NOT 看到這兩個鈕，其餘照常。

#### Scenario: 受限帳號

- **WHEN** 受限帳號分別開 Vue 版與 `?legacy=1`，QPS 回應讓停用與重試的條件成立
- **THEN** 兩種頁面都沒有這兩個鈕，其餘照常。

#### Scenario: 超管

- **WHEN** 超管分別開 Vue 版與 `?legacy=1`，QPS 回應讓停用與重試的條件成立
- **THEN** 兩種頁面都有這兩個鈕。

### Requirement: 遠端模式標示系統監控的節點

遠端模式下，Vue 版 MUST 在系統監控卡上方顯示 `monitorStr.nodeNote`，`{0}` 為節點的描述；本機 MUST NOT 顯示這行。

#### Scenario: 遠端節點

- **WHEN** 超管切到 stub 後開 Vue 版
- **THEN** 系統監控卡上方顯示 `monitorStr.nodeNote`，`{0}` 為 stub 的描述。

#### Scenario: 本機

- **WHEN** 本機開 Vue 版
- **THEN** 沒有 `monitorStr.nodeNote` 這行。

### Requirement: 監控首頁字典取自主控端

遠端模式下，Vue 版監控首頁 MUST 由主控端提供字典：`/adminPage/i18n` 請求帶 `X-Local-Page: monitor`，由主控端回應、MUST NOT 轉發給節點；畫面 MUST NOT 出現 `monitorStr.`、`dashboardStr.` 開頭的原始鍵名。

#### Scenario: 節點字典缺少監控與儀表板的鍵

- **WHEN** 遠端模式，stub 的字典沒有 `monitorStr.*`、`dashboardStr.*`，打開 Vue 版
- **THEN** 主控端收到帶 `X-Local-Page: monitor` 的 `/adminPage/i18n`，stub 收到 0 個；畫面沒有這兩個前綴的原始鍵名。

### Requirement: 舊監控頁照字面顯示資料

舊監控頁 MUST 照字面顯示 `disk.path`、`nginxExe`、`nginxDir`，MUST NOT 執行其中的 HTML。

#### Scenario: nginx 目錄含標記

- **WHEN** DB 的 `nginxDir` 設成 `"><img src=x onerror=window.__x=1>`、`nginxExe` 留空，超管開 `?legacy=1`、引導切到第二步
- **THEN** 目錄欄位照字面顯示，`window.__x` 仍為 undefined。

#### Scenario: 模板渲染含標記的值

- **WHEN** 渲染 `monitor/index.html`，`disk.path`、`nginxExe`、`nginxDir` 各為 `<b>x</b>`
- **THEN** 輸出沒有未跳脫的 `<b>`。

### Requirement: 輪詢不重疊並在分頁隱藏時暫停

`load`、`network` MUST 分別在上一次結束 1 秒、2 秒後再發；分頁隱藏時 MUST 暫停，回到前景立刻各發一次；離開頁面 MUST NOT 再發。

#### Scenario: 回應很慢

- **WHEN** `load` 每次延遲 3 秒
- **THEN** 最多一個 `load` 在途。

#### Scenario: 分頁隱藏後恢復

- **WHEN** 分頁 hidden 等 5 秒，再恢復 visible
- **THEN** hidden 期間沒有新請求；恢復 visible 後 1 秒內 `load`、`network` 各送一個。

### Requirement: 讀取失敗時顯示錯誤

`load` 或 `network` 失敗時，該卡片 MUST 顯示 `spaStr.loadFailed` 與 `spaStr.reload` 鈕並停該條輪詢，按鈕重新開始。

#### Scenario: 網速讀取失敗

- **WHEN** `network` 回 500
- **THEN** 網速卡顯示 `spaStr.loadFailed`，6 秒內沒有新的 `network`。

#### Scenario: 恢復後重新載入

- **WHEN** `network` 失敗後改回正常，按 `spaStr.reload`
- **THEN** 網速圖繼續更新。

#### Scenario: 系統資訊讀取失敗

- **WHEN** `load` 回 `success:false`
- **THEN** CPU 與記憶體卡顯示 `spaStr.loadFailed` 與 `spaStr.reload` 鈕，並停 `load` 的輪詢。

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

### Requirement: 網速圖的提示、顏色與縮放

網速圖的 tooltip MUST 依顯示中的 series 逐列列出；兩條線 MUST 用紫 `rgba(108,80,243)` 與綠 `rgba(0,202,149)`，填色透明度 0.3；容器寬度改變時圖表 MUST 跟著調整。

#### Scenario: 關掉一條線後 hover

- **WHEN** 關掉 `monitorStr.send` 再 hover
- **THEN** 只有一列 `monitorStr.receive`，值正確，沒有 pageerror。

#### Scenario: 視窗變窄

- **WHEN** 視窗由 1440px 改成 1000px
- **THEN** canvas 變窄。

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

### Requirement: 舊監控頁的引導只對超管彈出

nginx 路徑未設定時，舊監控頁 MUST 只對超管彈出引導。

#### Scenario: 受限帳號

- **WHEN** 受限帳號，nginx 路徑未設定，開 `?legacy=1`
- **THEN** 沒有引導彈窗，網速圖照常。

#### Scenario: 超管

- **WHEN** 超管，nginx 路徑未設定，開 `?legacy=1`
- **THEN** 彈出引導。

### Requirement: 監控首頁的台灣用語與英文文案

`monitorStr` 的 zh_TW、en_US MUST 為下列值，舊頁與 Vue 版共用，簡中不改。zh_TW：`cpuRatio`「CPU 使用率」、`memUse`「記憶體使用」、`threadCount`「執行緒數」、`diskUse`「磁碟使用」、`init`「初始化 Nginx 設定」、`exe`「執行檔」；en_US：`cpuRatio` `CPU usage`、`install` `How Nginx is installed on this host`。

#### Scenario: 字典值

- **WHEN** 讀 zh_TW、en_US 兩份 properties
- **THEN** 這些鍵等於本需求所列的值。

#### Scenario: 繁體中文畫面

- **WHEN** zh_TW 開 Vue 版
- **THEN** 有「CPU 使用率」「記憶體使用」，沒有「內存」「線程」「磁盤」。

### Requirement: 舊後台頁不再全部載入 echarts

除舊監控頁外，系統 MUST NOT 載入 echarts 4（`lib/echarts/echarts.min.js`）。原因：約 379KB 經 `script.html` 進每個舊頁，只有舊監控頁用；遷移方式：舊監控頁在自己的模板載入。

#### Scenario: 其他舊頁

- **WHEN** 開 `/adminPage/basic?legacy=1`
- **THEN** 沒有請求 `echarts.min.js`，`window.echarts` 為 undefined。

#### Scenario: 舊監控頁

- **WHEN** 開 `/adminPage/monitor?legacy=1`
- **THEN** 有請求 `echarts.min.js`，網速圖正常。

### Requirement: 監控首頁不再提供 4 個沒用的字典鍵

三份 properties MUST NOT 有 `monitorStr.dirTips`、`exeTips`、`join`、`pathAlert`，`src/main/resources/static/js/adminPage/monitor/index.js` 也 MUST NOT 有引用 `pathAlert` 的註解行。原因：沒有程式或測試引用；遷移方式：無。

#### Scenario: 字典沒有這 4 個鍵

- **WHEN** 讀三份 properties
- **THEN** 沒有這 4 個鍵，三份的鍵集合相同。

#### Scenario: 沒有其他引用

- **WHEN** 在 properties 以外的檔案搜尋這 4 個鍵
- **THEN** 0 筆。
