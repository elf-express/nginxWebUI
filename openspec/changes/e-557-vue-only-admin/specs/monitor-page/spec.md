## MODIFIED Requirements

### Requirement: 監控首頁有 Vue 版並預設顯示

開 `/adminPage/monitor` 時不論網址有沒有 `legacy=1`，系統 MUST 顯示監控首頁的 Vue 版：載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`，麵包屑為 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 在系統監控卡之上。

#### Scenario: 預設網址

- **WHEN** 開 `/adminPage/monitor`
- **THEN** 載入 `/js/spa/` 的 monitor 入口；`#app h1` 為 `menuStr.monitor`（zh_TW「系統執行狀態」），麵包屑 `commonStr.home` / `menuStr.monitor`；沒有 `#netDiv`、`#nginxGuideDiv`；`#dashboardApp` 在系統監控卡之上。

#### Scenario: 帶 legacy=1

- **WHEN** 已登入，開 `/adminPage/monitor?legacy=1`
- **THEN** 載入 `/js/spa/` 的 monitor 入口，`#app h1` 為 `menuStr.monitor`，`#netDiv`、`#nginxGuideDiv` 各 0 個。

### Requirement: 磁碟用量

Vue 版 MUST 依 `pageData` 的 `disks` 逐筆顯示「路徑 (已用 / 總共)」與值等於 `percent` 的進度條，標頭只有 `monitorStr.diskUse`、沒有空括號；沒有磁碟時 MUST 顯示 `commonStr.noData`。磁碟路徑照字面顯示、不執行其中的 HTML。

#### Scenario: 兩筆磁碟

- **WHEN** `pageData` 回兩筆磁碟
- **THEN** 每筆顯示「路徑 (已用 / 總共)」與值等於 `percent` 的進度條，標頭只有 `monitorStr.diskUse`、沒有空括號。

#### Scenario: 沒有磁碟

- **WHEN** `pageData` 回 `disks:[]`
- **THEN** 顯示 `commonStr.noData`。

#### Scenario: 路徑含標記

- **WHEN** `pageData` 回一筆 `path` 為 `<img src=x onerror=window.__x=1>` 的磁碟，開 Vue 版
- **THEN** 該列文字含這段原字串，頁面沒有 `src="x"` 的 `img`，`window.__x` 為 undefined。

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

### Requirement: 受限帳號看不到 QPS 停用與重試

Vue 版 MUST 只對超管顯示 QPS 的停用與重試鈕；受限帳號 MUST NOT 看到這兩個鈕，其餘照常。

#### Scenario: 受限帳號

- **WHEN** 受限帳號開 Vue 版，QPS 回應讓停用與重試的條件成立
- **THEN** 頁面沒有這兩個鈕，其餘照常。

#### Scenario: 超管

- **WHEN** 超管開 Vue 版，QPS 回應讓停用與重試的條件成立
- **THEN** 頁面有這兩個鈕。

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

## REMOVED Requirements

### Requirement: 監控首頁能回舊頁

**Reason**: 舊監控頁刪除，`legacy=1` 不再有作用。

**Migration**: 帶 `legacy=1` 開啟時看到 Vue 版，寫進「監控首頁有 Vue 版並預設顯示」。

### Requirement: 舊監控頁照字面顯示資料

**Reason**: 舊監控頁與模板 `monitor/index.html` 刪除。

**Migration**: Vue 版顯示同樣三項資料，照字面顯示的情境加進「磁碟用量」與「初始化引導」。

### Requirement: 舊監控頁的引導只對超管彈出

**Reason**: 舊監控頁刪除。

**Migration**: 無，Vue 版已由「初始化引導」與「受限帳號在未初始化時只看到提示」規定。

### Requirement: 舊後台頁不再全部載入 echarts

**Reason**: 舊頁全部刪除，載入 echarts 4 的只有 `monitor/index.html`；Vue 網速圖用打包進去的 echarts。

**Migration**: 無。

## RENAMED Requirements

- FROM: `### Requirement: 監控首頁載入失敗自動回舊頁`
- TO: `### Requirement: 監控首頁載入失敗顯示訊息`
