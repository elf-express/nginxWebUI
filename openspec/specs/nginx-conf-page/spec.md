# nginx-conf-page Specification

## Purpose

記錄後台啟用配置頁（/adminPage/conf）的路徑設定、生成設定與目標檔案、拆分子檔、對比、校驗與診斷、AI 修正事件、替換與確認、重載、測試連線、編輯模式、拆分設定、啟停與狀態，以及如何以純文字呈現後端結果。

## Requirements

### Requirement: conf/pageData 可讀，不寫設定

GET /adminPage/conf/pageData MUST 允許不帶 CSRF header 讀取，且不修改設定表的三個路徑值。

#### Scenario: nginxPath 指向存在的檔案且 decompose 設為 true 時讀取

- **WHEN** nginxPath 指向存在的檔案且 decompose 設為 true 時讀取
- **THEN** 回傳 success:true，obj 恰有 nginxPath、nginxExe、nginxDir、decompose（布林 true）、tmp（以 temp/nginx.conf 結尾）。將 decompose 設為 false 後再讀取，該欄為布林 false。

### Requirement: 程式碼編輯器共用元件

編輯器 MUST 使用 CodeMirror 的 nginx 模式、monokai 主題、行號、lineWrapping:false、tabSize:4、indentUnit:4、matchBrackets:true。

#### Scenario: 掛載並提供文字，之後變更 v-model

- **WHEN** 掛載並提供文字，之後變更 v-model
- **THEN** 編輯器反映初值與更新；readonly 時為唯讀，隱藏後重新顯示時呼叫 refresh。

#### Scenario: 全域 CodeMirror 不存在

- **WHEN** 全域 CodeMirror 不存在
- **THEN** 顯示 commonStr.errorInfo，不拋例外。

#### Scenario: 開啟 /adminPage/conf

- **WHEN** 開啟 /adminPage/conf
- **THEN** 右側目標編輯器包含 .CodeMirror 與 cm-s-monokai，有行號及 nginx 關鍵字語法高亮 token。

### Requirement: conf 有 Vue 版並預設顯示

系統 MUST 預設顯示 Vue 啟用配置頁，並保留舊版入口。

#### Scenario: 開啟 /adminPage/conf

- **WHEN** 開啟 /adminPage/conf
- **THEN** #app h1 顯示 menuStr.conf，沒有 #cmdForm。

#### Scenario: 開啟 /adminPage/conf?legacy=1

- **WHEN** 開啟 /adminPage/conf?legacy=1
- **THEN** 舊頁包含 #nginxContent 與 #cmdForm。

### Requirement: conf 讀取失敗的處理

conf 頁 MUST 依失敗的資源與狀態選擇回到舊版或提供重試。

#### Scenario: 開啟 /adminPage/conf，conf bundle 回 404 或 /adminPage/i18n 回 500

- **WHEN** 開啟 /adminPage/conf，conf bundle 回 404 或 /adminPage/i18n 回 500
- **THEN** 顯示舊頁，網址含 legacy=1。

#### Scenario: conf/pageData 回 500

- **WHEN** conf/pageData 回 500
- **THEN** 顯示 spaStr.loadFailed，服務恢復後按 spaStr.reload 即可正常顯示。

#### Scenario: conf/pageData 回 404

- **WHEN** conf/pageData 回 404
- **THEN** 自動回舊頁。

### Requirement: 英文語系沒有中文殘留（conf）

Vue conf 頁 MUST 依語系顯示介面文字；「沒有更早的備份」後端訊息除外。簡中、繁中與英文 properties 均包含 confStr.replaceConfirm 和 bakStr.restoreConfdUnsupported。

#### Scenario: lang=en_US 時開啟對比、校驗、診斷卡片、替換確認、重載、測試連線、編輯模式確認、啟停對話框及停止確認

- **WHEN** lang=en_US 時開啟對比、校驗、診斷卡片、替換確認、重載、測試連線、編輯模式確認、啟停對話框及停止確認
- **THEN** h1、按鈕、標籤和提示均無 CJK 字元。

#### Scenario: 以英文開啟備份列表、內容、對比、還原與清空確認

- **WHEN** 以英文開啟備份列表、內容、對比、還原與清空確認
- **THEN** 按鈕、標籤、提示均無 CJK 字元，但可顯示後端的「沒有更早的備份」。

### Requirement: 路徑設定

/adminPage/conf MUST 依 conf/pageData 顯示 confStr.nginxExe（必填星號）、confStr.nginxDir、confStr.target（必填星號）。POST saveCmd 時一次送 nginxExe、nginxDir、nginxPath。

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

### Requirement: 右側目標檔案與拆分子檔

/adminPage/conf 右側 MUST 在 confStr.target 下以灰底唯讀編輯器顯示 loadOrg 的目標檔案。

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

### Requirement: 左側生成設定與拆分子檔

頁面 MUST 以 confStr.build 與 tmp 路徑為左側標題，提供可編輯的主檔及拆分子檔。

#### Scenario: 開啟 /adminPage/conf

- **WHEN** 開啟 /adminPage/conf
- **THEN** 左側顯示 conf/loadConf 的 conf，可編輯。

#### Scenario: 開啟拆分，展開一個預設收合的生成子檔後編輯，再收合並按替換

- **WHEN** 開啟拆分，展開一個預設收合的生成子檔後編輯，再收合並按替換
- **THEN** 列出各生成子檔標題，送出的 subContent 含剛才的修改。

### Requirement: 拆分設定開關

開關 MUST 以 confStr.decompose 為標籤，文字為 commonStr.open／commonStr.close，初值來自設定。切換時 POST decompose（true 或 false），成功後重載左右面板。

#### Scenario: 切換為開再切回關

- **WHEN** 切換為開再切回關
- **THEN** 兩側先出現子檔標題，關閉後子檔消失。

#### Scenario: 編輯模式中切換

- **WHEN** 編輯模式中切換
- **THEN** 提示 confStr.exitEditConfirm，維持原開關狀態且不送請求。

### Requirement: 對比

confStr.compare MUST 用 jsdifflib 表格對比右側目標主檔與左側生成主檔。

#### Scenario: 左側改一行後按對比

- **WHEN** 左側改一行後按對比
- **THEN** 對話框基準欄為 confStr.target，內容來自右側；新文字欄為 confStr.build，內容來自左側，並標示變更行。

### Requirement: 校驗與錯誤診斷

confStr.verifyFile MUST 先檢查三個路徑，通過才 POST checkDetail，送 nginxPath、nginxExe、nginxDir、json。結果對話框顯示純文字指令、校驗結果及輸出；有符合規則的診斷時顯示 confStr.diagTitle，卡片依規則順序顯示 diag* 標題、擷取片段及 diag*Tip 建議。

#### Scenario: nginxPath 空、nginxExe 空，或 nginxExe 含 / 或反斜線而 nginxDir 空

- **WHEN** nginxPath 空、nginxExe 空，或 nginxExe 含 / 或反斜線而 nginxDir 空
- **THEN** 分別顯示 confStr.jserror2、confStr.jserror3、confStr.jserror4，不送請求。

#### Scenario: checkDetail 回 passed:false，html 含 unknown directive "foo" 及 host not found in upstream "bar"

- **WHEN** checkDetail 回 passed:false，html 含 unknown directive "foo" 及 host not found in upstream "bar"
- **THEN** 顯示 confStr.verifyFail 與文字輸出，依序出現片段 foo、bar 的兩張卡片。輸出內的 img 與綠色 span 標記照字面顯示，window.__x 保持未定義，文字不著色。

#### Scenario: checkDetail 失敗（含 404）或回應缺 passed

- **WHEN** checkDetail 失敗（含 404）或回應缺 passed
- **THEN** 改送 check，顯示結果與符合規則的診斷。check 回 success:false 時顯示 msg，無 msg 則顯示 commonStr.errorInfo。

#### Scenario: 校驗未通過

- **WHEN** 校驗未通過
- **THEN** 只有未逾時且 __nwuAiFixReady 表示 AI 面板就緒時顯示 aiStr.fixButton；timedOut:true 或未設定就緒狀態時隱藏。

### Requirement: AI 修正事件

按 aiStr.fixButton MUST 發出帶有 {json, editMode} 的 nwu:ai-conf-fix。收到 nwu:ai-conf-apply 時同步寫回 detail.handled，在主檔或指定子檔替換最接近指定行的原文，再重新校驗。

#### Scenario: 有多處相同原文或目標子檔已收合

- **WHEN** 有多處相同原文或目標子檔已收合
- **THEN** 只修改指定行附近的原文，保留其他手動變更；收合子檔也能套用。

#### Scenario: 頁面找不到原文

- **WHEN** 頁面找不到原文
- **THEN** writtenBack 為真時重新載入生成設定再校驗；無從套用時顯示 aiStr.applyNotFound。

#### Scenario: 一般或編輯模式要求修正

- **WHEN** 一般或編輯模式要求修正
- **THEN** 一般模式支援寫回，編輯模式不寫回。舊版遠端無詳細校驗時退回 check，AI 回覆無效後可重試。

### Requirement: 替換

confStr.replaceFile MUST 在 nginxPath 為空時提示 confStr.jserror2，有路徑時先以 confStr.replaceConfirm 確認。

#### Scenario: 取消或確認替換

- **WHEN** 取消或確認替換
- **THEN** 取消不送請求；確認才 POST replace。json 包含 nginxPath、Base64 編碼的 nginxContent、依顯示順序排列的 subName 陣列及對應的 Base64 subContent 陣列。成功顯示 obj 的 confStr.replaceSuccess，重載右側後內容等於左側。

#### Scenario: 在編輯模式成功替換

- **WHEN** 在編輯模式成功替換
- **THEN** 退出編輯模式並重載左側生成設定。

#### Scenario: 替換失敗

- **WHEN** 替換失敗
- **THEN** 對話框照字面顯示 msg。

### Requirement: 重載

confStr.reload MUST 先檢查路徑，通過即 POST reload，送 nginxPath、nginxExe、nginxDir，沒有確認框。

#### Scenario: nginxPath 空、nginxExe 空，或 nginxExe 含 / 或反斜線而 nginxDir 空

- **WHEN** nginxPath 空、nginxExe 空，或 nginxExe 含 / 或反斜線而 nginxDir 空
- **THEN** 依序對應 confStr.jserror2、confStr.jserror3、confStr.jserror4，擋下請求。

#### Scenario: 重載回傳結果

- **WHEN** 重載回傳結果
- **THEN** 對話框以純文字顯示指令、confStr.reloadSuccess 或 confStr.reloadFail 與輸出，套用診斷卡片；找不到 /run/nginx.pid 時顯示 confStr.diagPidError。

#### Scenario: reload 回 success:false

- **WHEN** reload 回 success:false
- **THEN** 顯示 msg，沒有 msg 時顯示 commonStr.errorInfo。

### Requirement: 測試連線

confStr.testConn MUST POST testConnectivity，無目標時顯示 confStr.testConnNoTarget，失敗顯示 msg 或 commonStr.errorInfo。

#### Scenario: 回傳一筆 OK 與一筆 FAIL

- **WHEN** 回傳一筆 OK 與一筆 FAIL
- **THEN** 表格欄位為 confStr.testConnServer、confStr.testConnLocation、confStr.testConnDest、confStr.testConnStatus。OK 綠色，FAIL 紅色且該列有醒目底色；下方 confStr.testConnSummary 顯示 1 OK / 1 FAIL。server 名稱的 `<b>` 照字面顯示。

### Requirement: 編輯模式

confStr.editMode MUST 在 confStr.editModeConfirm 確認後把右側主檔與子檔複製到左側，子檔按檔名對應。

#### Scenario: 確認進入

- **WHEN** 確認進入
- **THEN** 顯示 confStr.editModeActive 橫幅及 confStr.exitEdit，隱藏 confStr.editMode，左側外框變橘色。

#### Scenario: 按 confStr.exitEdit 並確認 confStr.exitEditConfirm

- **WHEN** 按 confStr.exitEdit 並確認 confStr.exitEditConfirm
- **THEN** 退出後恢復按鈕及外觀，左側重載 loadConf 的生成設定。進入或退出時取消確認，內容與狀態均維持原狀。

### Requirement: 啟動與停止

confStr.start／confStr.stop MUST 先 POST getLastCmd，type 分別為 cmdStart／cmdStop，再開 confStr.runCmd 對話框。選項使用有文字標籤且可用鍵盤選取的 radio。「一般」以目前 nginxExe、nginxPath、nginxDir 組成，僅非空目錄帶 -p。

#### Scenario: 按停止

- **WHEN** 按停止
- **THEN** 依序列出「一般」（exe -s stop [-p dir]）、pkill nginx、taskkill /f /im nginx.exe、systemctl stop nginx、service nginx stop、net stop nginx。若上次選 systemctl stop nginx 就預選它，沒有相符選項就選「一般」。

#### Scenario: 按啟動

- **WHEN** 按啟動
- **THEN** 依序列出「一般」（exe -c path [-p dir]）、systemctl start nginx、service nginx start、net start nginx。預選上次相符的選項，否則選「一般」。

#### Scenario: 送出選項

- **WHEN** 送出選項
- **THEN** 停止先以 confStr.confirmStop 確認，取消不送出；啟動直接送出。POST runCmd 包含 type（cmdStop 或 cmdStart）和 cmd（一般為 stopNormal 或 startNormal，其餘用選項原文）。對話框以純文字顯示結果及診斷卡片，3 秒後重新讀取 nginx 狀態。輸出為 nginx.pid 錯誤時顯示 confStr.diagPidError。

#### Scenario: getLastCmd 或 runCmd 回 success:false

- **WHEN** getLastCmd 或 runCmd 回 success:false
- **THEN** 顯示 msg，沒有 msg 時顯示 commonStr.errorInfo。

### Requirement: nginx 狀態

頁面 MUST 開頁時 POST nginxStatus，顯示 confStr.nginxStatus 與狀態，除啟停後的更新外不輪詢。

#### Scenario: nginx 停止，或回應為預期格式的綠色 running 標記

- **WHEN** nginx 停止，或回應為預期格式的綠色 running 標記
- **THEN** 分別顯示紅色 confStr.stopped 或綠色 confStr.running。

#### Scenario: 回應不符狀態格式

- **WHEN** 回應不符狀態格式
- **THEN** 照字面顯示，不著色；開頁後 10 秒內未啟停即沒有額外的 nginxStatus 請求。

### Requirement: 備份對話框的入口與列表

/adminPage/conf 的 bakStr.bakFile 按鈕 MUST 開啟標題為 bakStr.bakFile 的對話框。上方有紅色 bakStr.clear，表格欄位為 commonStr.createTime、commonStr.operation，時間由新至舊。

#### Scenario: 共有 12 份備份時開啟對話框

- **WHEN** 共有 12 份備份時開啟對話框
- **THEN** 以對話框呈現列表，預設每頁 10 筆，可換頁、跳頁及更改每頁筆數。

#### Scenario: 讀取失敗

- **WHEN** 讀取失敗
- **THEN** 顯示 commonStr.errorInfo 與重新載入按鈕。
