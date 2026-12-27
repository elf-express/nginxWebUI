## MODIFIED Requirements

### Requirement: conf 有 Vue 版並預設顯示

系統 MUST 一律顯示 Vue 啟用配置頁；網址帶 `legacy=1` 時也是 Vue 頁，沒有舊版入口。

#### Scenario: 開啟 /adminPage/conf

- **WHEN** 開啟 /adminPage/conf
- **THEN** #app h1 顯示 menuStr.conf，沒有 #cmdForm。

#### Scenario: 開啟 /adminPage/conf?legacy=1

- **WHEN** 開啟 /adminPage/conf?legacy=1
- **THEN** `#app h1` 顯示 `menuStr.conf`，`#cmdForm`、`#nginxContent` 數量都是 0。

### Requirement: 備份對話框的入口與列表

/adminPage/conf 的 bakStr.bakFile 按鈕 MUST 開啟標題為 bakStr.bakFile 的對話框。上方有紅色 bakStr.clear，表格欄位為 commonStr.createTime、commonStr.operation，時間由新至舊。備份時間以文字顯示，不當成 HTML。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 共有 12 份備份時開啟對話框

- **WHEN** 共有 12 份備份時開啟對話框
- **THEN** 以對話框呈現列表，預設每頁 10 筆，可換頁、跳頁及更改每頁筆數。

#### Scenario: 讀取失敗

- **WHEN** 讀取失敗
- **THEN** 顯示 commonStr.errorInfo 與重新載入按鈕。

#### Scenario: 備份時間含標記

- **WHEN** 資料庫有一筆備份，`time` 是 `<i id=t1>x</i>`，超管在 `/adminPage/conf` 開備份對話框
- **THEN** 時間欄顯示這串文字，頁面沒有 `#t1`。

### Requirement: 右側目標檔案與拆分子檔

/adminPage/conf 右側 MUST 在 confStr.target 下以灰底唯讀編輯器顯示 loadOrg 的目標檔案。子檔檔名以文字顯示，收合展開不執行檔名裡的字串。

#### Scenario: nginxPath 指向存在的檔案

- **WHEN** nginxPath 指向存在的檔案
- **THEN** 右側唯讀顯示檔案內容，無法輸入。

#### Scenario: nginxPath 為空

- **WHEN** nginxPath 為空
- **THEN** 對話框顯示 confStr.notExist。

#### Scenario: loadOrg 回 success:false，msg 為 confStr.error2 的文字（例如 nginxPath 指向目錄）

- **WHEN** loadOrg 回 success:false，msg 為 confStr.error2 的文字（例如 nginxPath 指向目錄）
- **THEN** 對話框顯示後端回傳的 msg。

#### Scenario: decompose 為 true 且有三個子檔

- **WHEN** decompose 為 true 且有三個子檔
- **THEN** 主檔下列出三個檔名，初始收合。點標題或按 Enter 只展開該檔並 refresh 編輯器，唯讀顯示 conf.d 內文，再點即收合。即使內容含結束標籤和 img 標記也照字面顯示，window.__x 保持未定義。

#### Scenario: 子檔檔名含標記或引號

- **WHEN** 攔截 `conf/loadConf` 與 `conf/loadOrg`，子檔清單含 `<i id=n1>.conf` 與 `a');window.__q=1;('.conf`，超管開 `/adminPage/conf`，點第二個子檔標題收合再展開
- **THEN** 兩側子檔標題的文字含原檔名，頁面沒有 `#n1`，`window.__q` 是 undefined。

### Requirement: 路徑設定

/adminPage/conf MUST 依 conf/pageData 顯示 confStr.nginxExe（必填星號）、confStr.nginxDir、confStr.target（必填星號）。三個路徑欄位的值以文字放進輸入框，不當成 HTML。POST saveCmd 時一次送 nginxExe、nginxDir、nginxPath。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 輸入存在的 nginxDir 並停止輸入約 500 毫秒

- **WHEN** 輸入存在的 nginxDir 並停止輸入約 500 毫秒
- **THEN** 只送一次 saveCmd，重開仍為該值。

#### Scenario: nginxExe 輸入 /bin/sh

- **WHEN** nginxExe 輸入 /bin/sh
- **THEN** 欄位下顯示 confStr.nginxPathInvalid，保存的值不變。

#### Scenario: 用三欄旁可聚焦、aria-label 為 commonStr.selectPath 的按鈕選 nginxPath

- **WHEN** 用三欄旁可聚焦、aria-label 為 commonStr.selectPath 的按鈕選 nginxPath
- **THEN** 立即存檔，成功後重新載入右側。

#### Scenario: 變更 nginxPath 後 300 毫秒內開啟備份對話框並還原

- **WHEN** 變更 nginxPath 後 300 毫秒內開啟備份對話框並還原
- **THEN** 先送 saveCmd 並等回應，再送 bak/replace，不顯示 confStr.nginxPathInvalid。

#### Scenario: 路徑值含標記

- **WHEN** setting `nginxDir` 直接存成 `"><i id=p1>`，超管開 `/adminPage/conf`
- **THEN** 頁面沒有 `#p1`，`#conf-nginxDir` 仍是一個輸入框。

### Requirement: 替換

confStr.replaceFile MUST 在 nginxPath 為空時提示 confStr.jserror2，有路徑時先以 confStr.replaceConfirm 確認。路徑存檔還沒回來時按替換並確認，MUST 等 `conf/saveCmd` 的回應回來後才送 `conf/replace`。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 取消或確認替換

- **WHEN** 取消或確認替換
- **THEN** 取消不送請求；確認才 POST replace。json 包含 nginxPath、Base64 編碼的 nginxContent、依顯示順序排列的 subName 陣列及對應的 Base64 subContent 陣列。成功顯示 obj 的 confStr.replaceSuccess，重載右側後內容等於左側。

#### Scenario: 在編輯模式成功替換

- **WHEN** 在編輯模式成功替換
- **THEN** 退出編輯模式並重載左側生成設定。

#### Scenario: 替換失敗

- **WHEN** 替換失敗
- **THEN** 對話框照字面顯示 msg。

#### Scenario: 改完設定檔欄位後直接按替換

- **WHEN** 超管在 `/adminPage/conf` 改完設定檔欄位後不等 500 毫秒就按替換並確認
- **THEN** `conf/saveCmd` 的回應先回來，之後才送 `conf/replace`。

## REMOVED Requirements

### Requirement: 移除舊版路徑欄位的逐字存檔

**Reason**: 規定的對象是舊版生成設定頁的欄位，舊頁拿掉後沒有對象。

**Migration**: Vue 頁的存檔時機照「路徑設定」（停止輸入約 500 毫秒送一次 `saveCmd`）。

### Requirement: 舊版生成設定頁開頁不寫設定

**Reason**: 舊版生成設定頁拿掉，`?legacy=1` 顯示的是 Vue 頁。

**Migration**: Vue 頁讀取不寫設定由「conf/pageData 可讀，不寫設定」規定。
