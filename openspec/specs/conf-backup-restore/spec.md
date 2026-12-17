# conf-backup-restore Specification

## Purpose

記錄 conf 頁備份對話框的列表、內容、對比、還原、刪除與清空，以及後端還原前保存現況、記錄操作日誌與拒絕還原無法備份的 conf.d 內容。

## Requirements

### Requirement: bak/pageData 可讀

GET /adminPage/bak/pageData MUST 允許不帶 CSRF header 讀取，依 time 由新至舊分頁，每筆僅有 id、time。

#### Scenario: 已有 12 份時間相差至少 1 秒的備份，以 curr=2、limit=10 讀取

- **WHEN** 已有 12 份時間相差至少 1 秒的備份，以 curr=2、limit=10 讀取
- **THEN** success:true，count 為 12，records 有 2 筆。

### Requirement: 還原前保存現況並記操作日誌

/adminPage/conf 的備份對話框還原前 MUST 保存目前主檔與 conf.d 的子檔，包括手動新增的檔案；還原成功後記錄改前、改後主檔內容及帳號。

#### Scenario: 主檔為 A，conf.d 含 a.conf、manual.conf，還原時間與現在至少差 1 秒且主檔為 B 的備份

- **WHEN** 主檔為 A，conf.d 含 a.conf、manual.conf，還原時間與現在至少差 1 秒且主檔為 B 的備份
- **THEN** 列表多一份時間為剛才的備份，主檔為 A，含原有兩個子檔及其完整內容。目標主檔為 B，新增的日誌記錄 A、B 及目前登入者。

#### Scenario: 至少 1 秒後再還原剛保存的備份

- **WHEN** 至少 1 秒後再還原剛保存的備份
- **THEN** 主檔回到 A，manual.conf 回復。

#### Scenario: 登入者透過 API 帶 adminName=spoofed 還原

- **WHEN** 登入者透過 API 帶 adminName=spoofed 還原
- **THEN** 操作日誌以 session 帳號記錄。

### Requirement: conf.d 有無法備份的內容時拒絕還原

在 /adminPage/conf 還原時，後端 MUST 在寫入前檢查 conf.d。若本身為符號連結或不是一般目錄，或內有子目錄、非一般檔案、無法備份的檔名，則拒絕還原。

#### Scenario: conf.d 內有 njs/main.js 或 conf.d 本身連至另一目錄時，在備份對話框還原

- **WHEN** conf.d 內有 njs/main.js 或 conf.d 本身連至另一目錄時，在備份對話框還原
- **THEN** 顯示 bakStr.restoreConfdUnsupported；目標主檔、conf.d、njs/main.js、連結及其指向的內容保持原狀，備份與操作日誌筆數不變。

#### Scenario: conf.d 不存在且備份含子檔

- **WHEN** conf.d 不存在且備份含子檔
- **THEN** 成功還原，建立 conf.d 並寫入備份的子檔。

### Requirement: 還原後刷新目標檔案

/adminPage/conf 的備份對話框 MUST 在成功還原後刷新右側與備份列表。

#### Scenario: 在對話框還原內容不同的備份

- **WHEN** 在對話框還原內容不同的備份
- **THEN** 顯示 bakStr.operationSuccess；保持對話框開啟即可看到右側已是還原後內容，列表重讀後多出還原前的備份，頁面無 JavaScript 錯誤。

### Requirement: 舊版備份頁照舊可用

系統 MUST 保留 /adminPage/bak 的舊版入口及舊 conf 頁的備份 iframe。

#### Scenario: 開啟 /adminPage/conf?legacy=1 並按 bakStr.bakFile

- **WHEN** 開啟 /adminPage/conf?legacy=1 並按 bakStr.bakFile
- **THEN** iframe 載入 /adminPage/bak，可讀列表、內容、對比、還原及刪除。還原後右側重載，列表多一份還原前備份，操作日誌多一筆。

#### Scenario: 直接開啟 /adminPage/bak

- **WHEN** 直接開啟 /adminPage/bak
- **THEN** 顯示舊版備份頁。

### Requirement: 備份列表與操作

/adminPage/conf 的備份對話框每列 MUST 提供 bakStr.content、bakStr.compare、bakStr.restore、commonStr.del，另提供 bakStr.clear。

#### Scenario: 按內容

- **WHEN** 按內容
- **THEN** 以標題 commonStr.preview 唯讀顯示該份主檔；若 bak/content 回 success:true 但缺 obj 或連線中斷，顯示 commonStr.errorInfo，不開視窗。

#### Scenario: 按對比

- **WHEN** 按對比
- **THEN** DiffModal 依序以上一份、本份備份時間為兩欄標題，顯示兩份內容的差異。最舊一份收到 success:false 時顯示後端 msg，不開對比。

#### Scenario: 按還原、刪除或清空

- **WHEN** 按還原、刪除或清空
- **THEN** 分別以 bakStr.restoreNotice、commonStr.confirmDel、bakStr.clearNotice 確認；取消均不送請求。確認還原成功顯示 bakStr.operationSuccess，確認刪除後該筆消失，確認清空後列表為空。
