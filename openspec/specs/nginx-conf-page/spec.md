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

Vue conf 頁 MUST 依語系顯示介面文字。簡中、繁中與英文 properties 均包含 confStr.replaceConfirm 和 bakStr.restoreConfdUnsupported。

#### Scenario: lang=en_US 時開啟對比、校驗、診斷卡片、替換確認、重載、測試連線、編輯模式確認、啟停對話框及停止確認

- **WHEN** lang=en_US 時開啟對比、校驗、診斷卡片、替換確認、重載、測試連線、編輯模式確認、啟停對話框及停止確認
- **THEN** h1、按鈕、標籤和提示均無 CJK 字元。

#### Scenario: 以英文開啟備份列表、內容、對比、還原與清空確認

- **WHEN** 以英文開啟備份列表、內容、對比、還原與清空確認
- **THEN** 按鈕、標籤、提示均無 CJK 字元。

### Requirement: 路徑設定

/adminPage/conf MUST 依 conf/pageData 顯示 confStr.nginxExe（必填星號）、confStr.nginxDir、confStr.target（必填星號）。POST saveCmd 時一次送 nginxExe、nginxDir、nginxPath。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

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

開關 MUST 以 confStr.decompose 為標籤，文字為 commonStr.open／commonStr.close，初值來自設定。切換時 POST decompose（true 或 false），成功後重載左右面板。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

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

confStr.verifyFile MUST 先檢查三個路徑，通過才 POST checkDetail，送 nginxPath、nginxExe、nginxDir、json。結果對話框顯示純文字指令、校驗結果及輸出；有符合規則的診斷時顯示 confStr.diagTitle，卡片依規則順序顯示 diag* 標題、擷取片段及 diag*Tip 建議。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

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

按 aiStr.fixButton MUST 發出帶有 {json, editMode} 的 nwu:ai-conf-fix。收到 nwu:ai-conf-apply 時同步寫回 detail.handled，在主檔或指定子檔替換最接近指定行的原文，再重新校驗。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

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

confStr.replaceFile MUST 在 nginxPath 為空時提示 confStr.jserror2，有路徑時先以 confStr.replaceConfirm 確認。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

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

confStr.reload MUST 先檢查路徑，通過即 POST reload，送 nginxPath、nginxExe、nginxDir，沒有確認框。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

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

confStr.editMode MUST 在 confStr.editModeConfirm 確認後把右側主檔與子檔複製到左側，子檔按檔名對應。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 確認進入

- **WHEN** 確認進入
- **THEN** 顯示 confStr.editModeActive 橫幅及 confStr.exitEdit，隱藏 confStr.editMode，左側外框變橘色。

#### Scenario: 按 confStr.exitEdit 並確認 confStr.exitEditConfirm

- **WHEN** 按 confStr.exitEdit 並確認 confStr.exitEditConfirm
- **THEN** 退出後恢復按鈕及外觀，左側重載 loadConf 的生成設定。進入或退出時取消確認，內容與狀態均維持原狀。

### Requirement: 啟動與停止

confStr.start／confStr.stop MUST 先 POST getLastCmd，type 分別為 cmdStart／cmdStop，再開 confStr.runCmd 對話框。選項使用有文字標籤且可用鍵盤選取的 radio。「一般」以目前 nginxExe、nginxPath、nginxDir 組成，僅非空目錄帶 -p。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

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

/adminPage/conf 的 bakStr.bakFile 按鈕 MUST 開啟標題為 bakStr.bakFile 的對話框。上方有紅色 bakStr.clear，表格欄位為 commonStr.createTime、commonStr.operation，時間由新至舊。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 共有 12 份備份時開啟對話框

- **WHEN** 共有 12 份備份時開啟對話框
- **THEN** 以對話框呈現列表，預設每頁 10 筆，可換頁、跳頁及更改每頁筆數。

#### Scenario: 讀取失敗

- **WHEN** 讀取失敗
- **THEN** 顯示 commonStr.errorInfo 與重新載入按鈕。

### Requirement: 指令與 nginx 輸出在後端跳脫

`conf/check`（`obj` 是字串）、`checkDetail`（`obj.html`）、`checkBase`、`reload`、`runCmd`，以及 `http/saveEnable` 預檢失敗的 `msg`，其中的指令與程式輸出（含例外文字與逾時的部分輸出） MUST 都先跳脫，外層的 `<span class='blue'>`、`<br>` 結構不變；`conf/replace` 遇到未預期的例外 MUST 只回 `confStr.error3`。

#### Scenario: `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管帶合法的 `json` POST `conf/checkDetail`

- **WHEN** `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管帶合法的 `json` POST `conf/checkDetail`
- **THEN** `obj.passed` 是 false、`obj.timedOut` 是 false，`obj.html` 以 `<span class='blue'>` 開頭，含 `&lt;img` 與 `&quot;foo&quot;`，不含 `<img`；同樣 POST `conf/check`，`obj` 這個字串符合相同的斷言。

#### Scenario: `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管 POST `http/saveEnable`

- **WHEN** `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管 POST `http/saveEnable`
- **THEN** `success:false`，`msg` 以 `serverStr.httpParamPrecheckFail` 開頭，含 `&lt;img`、不含 `<img`。

#### Scenario: 寫檔時丟出訊息為 `<b>x</b>` 的例外，超管 POST `conf/replace`

- **WHEN** 寫檔時丟出訊息為 `<b>x</b>` 的例外，超管 POST `conf/replace`
- **THEN** `success:false`，`msg` 完全等於 `confStr.error3`。

### Requirement: 畫面把已跳脫的輸出還原成原字元

Vue 與舊頁顯示指令結果時，使用者看到的 MUST 是原本的字元，不是字元實體，也不會被當成 HTML；診斷卡片照舊出現。

#### Scenario: `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 `/adminPage/conf` 按校驗

- **WHEN** `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 `/adminPage/conf` 按校驗
- **THEN** 結果對話框的輸出文字含 `unknown directive "foo" <img src=x onerror=window.__x=1>`，不含 `&lt;`、`&quot;`，出現片段為 `foo` 的診斷卡片，`window.__x` 是 undefined。

#### Scenario: `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 `/adminPage/conf?legacy=1` 按校驗

- **WHEN** `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 `/adminPage/conf?legacy=1` 按校驗
- **THEN** 彈窗的文字含 `unknown directive "foo" <img src=x onerror=window.__x=1>`，不含 `&lt;`、`&quot;`，出現片段為 `foo` 的診斷卡片，彈窗裡沒有 `img` 元素，`window.__x` 是 undefined。

#### Scenario: `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 Vue http 頁的參數啟用面板存檔

- **WHEN** `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 Vue http 頁的參數啟用面板存檔
- **THEN** 對話框逐行顯示，含 `<img` 字樣的文字，不含 `&lt;`。

#### Scenario: 呼叫 `toResultText('a &amp;lt; b')`

- **WHEN** 呼叫 `toResultText('a &amp;lt; b')`
- **THEN** `lines` 等於 `['a &lt; b']`。

#### Scenario: 呼叫 `parseCommandOutput("<span class='blue'>本機> </span>a &lt;b&gt;<br><span class='blue'>節點> </span>fail")`

- **WHEN** 呼叫 `parseCommandOutput("<span class='blue'>本機> </span>a &lt;b&gt;<br><span class='blue'>節點> </span>fail")`
- **THEN** 得到兩行；第一行第二段的 `text` 是 `a <b>`，兩行第一段的 `emphasis` 都是 true。

### Requirement: API 的指令輸出維持純文字

`/api/nginx/runNginxCmd` MUST 去掉標籤後把字元實體還原一層；選單端點不受影響。

#### Scenario: 內部執行結果是 `<span class='blue'>x</span><br>a &lt;b&gt; &quot;c&quot;`，以超管的 token 呼叫 `/api/nginx/runNginxCmd`

- **WHEN** 內部執行結果是 `<span class='blue'>x</span><br>a &lt;b&gt; &quot;c&quot;`，以超管的 token 呼叫 `/api/nginx/runNginxCmd`
- **THEN** `obj` 含 `a <b> "c"`，不含 `&lt;`、`<span`；`/api/nginx/getNginxStartCmd` 的回應與修改前相同。

### Requirement: 設定檔路徑只收 .conf 結尾且不在校驗暫存目錄內的檔案

`nginxPath` 的最後一段 MUST 以 `.conf` 結尾（不分大小寫，前面至少一個字元），且真實路徑 MUST NOT 在 `{home}temp/` 之內；新輸入與已存值都適用。舊值：只要是存在的檔案、路徑不含禁用字元就接受。原因：任何一次校驗都會刪掉整個 `{home}temp/`，設定檔放在裡面就做不到「校驗沒通過就不動」。遷移方式：升級前存的值不符合時不會被改掉，請超管到生成設定頁改成正確路徑。

#### Scenario: 伺服器上有 `<資料目錄>/e599/secret.txt`，內容 `S3CRET`，超管 POST `conf/saveCmd`（`nginxPath` 為該檔）

- **WHEN** 伺服器上有 `<資料目錄>/e599/secret.txt`，內容 `S3CRET`，超管 POST `conf/saveCmd`（`nginxPath` 為該檔）
- **THEN** `success:false`、`msg` 是 `confStr.nginxPathInvalid`、`obj` 沒有 `nginxPath` 的值，setting 的 `nginxPath` 不變。

#### Scenario: `<資料目錄>/e599/` 有 `Nginx.CONF`，超管 POST `conf/saveCmd`（`nginxPath` 為該檔）

- **WHEN** `<資料目錄>/e599/` 有 `Nginx.CONF`，超管 POST `conf/saveCmd`（`nginxPath` 為該檔）
- **THEN** `success:true` 並存入。

#### Scenario: `<資料目錄>/e599/` 有名為 `.conf` 的檔，超管 POST `conf/saveCmd`（`nginxPath` 為該檔）

- **WHEN** `<資料目錄>/e599/` 有名為 `.conf` 的檔，超管 POST `conf/saveCmd`（`nginxPath` 為該檔）
- **THEN** 被拒。

#### Scenario: 先按一次校驗讓 `{home}temp/nginx.conf` 存在，超管 POST `conf/saveCmd`（`nginxPath` 為該檔，或為指向它的符號連結 `<資料目錄>/e599/t.conf`）

- **WHEN** 先按一次校驗讓 `{home}temp/nginx.conf` 存在，超管 POST `conf/saveCmd`（`nginxPath` 為該檔，或為指向它的符號連結 `<資料目錄>/e599/t.conf`）
- **THEN** 被拒。

#### Scenario: 超管 POST `conf/reload`（`nginxPath` 為 `<資料目錄>/e599/secret.txt`）

- **WHEN** 超管 POST `conf/reload`（`nginxPath` 為 `<資料目錄>/e599/secret.txt`）
- **THEN** 回 `confStr.nginxPathInvalid`，沒有執行重載。

### Requirement: 既有不合格的路徑啟動時記錄並拒用

啟動檢查 MUST 對 `nginxPath`、`nginxExe`、`nginxDir` 三鍵，非空且不合格的各記一行 WARN（有鍵名、沒有值），不改值；之後 MUST NOT 以該值讀檔、寫檔、啟動或重載，校驗與 `conf/pageData` 照舊。舊值：啟動不檢查這三鍵（只有 Linux 的自動重啟在不合格時記一行）；不合格的已存 `nginxPath` 照樣被 `loadOrg`、`remote/readContent` 讀出、被替換與還原寫入。原因：執行檔規則同一版變嚴，三鍵一起記比較不會漏看；`conf/pageData` 照舊回該值，讓超管看得到並改掉。遷移方式：請超管到生成設定頁改成正確路徑。

#### Scenario: 伺服器上有 `<資料目錄>/e599/secret.txt`，內容 `S3CRET`，setting `nginxPath` 直接存成該檔後啟動

- **WHEN** 伺服器上有 `<資料目錄>/e599/secret.txt`，內容 `S3CRET`，setting `nginxPath` 直接存成該檔後啟動
- **THEN** 啟動檢查恰好記一行含 `nginxPath`、不含 `secret.txt` 的 WARN，setting 的值不變；`conf/pageData` 照舊回該值；`conf/loadOrg`（帶同值）回 `success:false`、`confStr.nginxPathInvalid`，回應不含 `S3CRET`；直接呼叫 `remote/readContent`，回應內文等於 `remoteStr.noFile`；主控端對這個節點按「內容」，顯示的也是 `remoteStr.noFile`；`conf/replace`、`bak/replace`、不帶參數的 `conf/reload` 回 `confStr.nginxPathInvalid`，`secret.txt` 內容不變，同層沒有多出 `conf.d`；帶合法 `json` 的 `conf/checkDetail` 照常回校驗結果。

### Requirement: 執行檔須可執行且不在上傳與暫存目錄

`nginxExe` 是檔案路徑時，除了檔名規則，還 MUST 有執行權限，且真實路徑 MUST NOT 在系統暫存目錄、上傳暫存根目錄、`{home}cert/` 之內；裸命令名照舊。舊值：檔案路徑只要求檔名是 `nginx`、`openresty`（或加 `.exe`）且檔案存在。原因：上傳的檔案都放在這三處，寫入時沒有執行權限；兩道檢查都留，日後上傳位置或權限改了仍擋得住。遷移方式：執行檔若填檔案路徑，請確認有執行權限，並放在這三個目錄之外。

#### Scenario: `{home}cert/nginx` 存在且權限 755，超管 POST `conf/saveCmd`（`nginxExe` 為該檔）

- **WHEN** `{home}cert/nginx` 存在且權限 755，超管 POST `conf/saveCmd`（`nginxExe` 為該檔）
- **THEN** `success:false`、`obj` 沒有 `nginxExe` 的值；POST `conf/checkDetail` 帶該路徑，回 `confStr.nginxPathInvalid`，該檔沒有被執行。

#### Scenario: `<資料目錄>/e599/bin/nginx` 權限 644，超管把 `nginxExe` 存成該檔，之後把權限改成 755 再存一次

- **WHEN** `<資料目錄>/e599/bin/nginx` 權限 644，超管把 `nginxExe` 存成該檔，之後把權限改成 755 再存一次
- **THEN** 權限 644 時被拒；改成 755 後接受。

#### Scenario: `<資料目錄>/e599/link/nginx` 是符號連結，指向系統暫存目錄裡權限 755 的檔，超管把 `nginxExe` 存成該連結

- **WHEN** `<資料目錄>/e599/link/nginx` 是符號連結，指向系統暫存目錄裡權限 755 的檔，超管把 `nginxExe` 存成該連結
- **THEN** 被拒。

#### Scenario: 超管存 `nginxExe=nginx`

- **WHEN** 超管存 `nginxExe=nginx`
- **THEN** 接受。

#### Scenario: `{home}cert/` 目錄不存在，超管把 `nginxExe` 存成權限 755 的 `<資料目錄>/e599/bin/nginx`

- **WHEN** `{home}cert/` 目錄不存在，超管把 `nginxExe` 存成權限 755 的 `<資料目錄>/e599/bin/nginx`
- **THEN** 照樣被接受。

### Requirement: 周邊設定檔只在不存在時建立

替換與啟動釋出 `conf.zip` 的 8 個檔時，系統 MUST 逐一只在目標不存在時寫出。舊值：每次替換都覆寫設定檔同層的 8 個檔；啟動時只要 `{home}fastcgi.conf` 不存在就整包覆寫。原因：啟動流程只看 `fastcgi.conf` 一個檔，缺了它就整包覆寫其餘 7 個。遷移方式：不需要；既有的周邊檔保留，只補上缺的。

#### Scenario: 設定檔同層已有內容為 `# mine` 的 `fastcgi.conf`，沒有 `mime.types`，超管替換兩次

- **WHEN** 設定檔同層已有內容為 `# mine` 的 `fastcgi.conf`，沒有 `mime.types`，超管替換兩次
- **THEN** `fastcgi.conf` 仍是 `# mine`，`mime.types` 被建立；接著按校驗，`{home}temp/` 裡仍有完整 8 個檔。

#### Scenario: `{home}` 有內容為 `# mine` 的 `mime.types`、沒有 `fastcgi.conf`，啟動

- **WHEN** `{home}` 有內容為 `# mine` 的 `mime.types`、沒有 `fastcgi.conf`，啟動
- **THEN** `mime.types` 不變，`fastcgi.conf` 被建立。

#### Scenario: `{home}` 是空的，啟動

- **WHEN** `{home}` 是空的，啟動
- **THEN** 8 個檔都在。

### Requirement: 路徑存檔不合法時回失敗

`conf/saveCmd` 有非空的值不合格時 MUST 回 `success:false`、`msg`＝`confStr.nginxPathInvalid`，`obj` 留著合格的鍵，合格的欄位照舊存；沒送的鍵不動、不算失敗；空字串清空並算成功。舊值：一律 `success:true`、沒有 `msg`，不合格的鍵與沒送的鍵在 `obj` 都沒有值。原因：錯誤要有明確訊息；保留 `obj` 讓 Vue 仍能標出是哪一欄。遷移方式：不需要，既有資料不動。

#### Scenario: 超管 POST `conf/saveCmd`（`nginxDir` 為存在的資料夾、`nginxExe=/bin/sh`）

- **WHEN** 超管 POST `conf/saveCmd`（`nginxDir` 為存在的資料夾、`nginxExe=/bin/sh`）
- **THEN** `success:false`、`msg` 是 `confStr.nginxPathInvalid`、`obj.nginxDir` 有值、`obj.nginxExe` 沒有值；setting 的 `nginxDir` 已更新、`nginxExe` 不變。

#### Scenario: 超管 POST `conf/saveCmd`，只送合格的 `nginxPath`

- **WHEN** 超管 POST `conf/saveCmd`，只送合格的 `nginxPath`
- **THEN** `success:true`，`nginxExe`、`nginxDir` 不變。

#### Scenario: 超管 POST `conf/saveCmd`，只送 `nginxDir=`（空字串）

- **WHEN** 超管 POST `conf/saveCmd`，只送 `nginxDir=`（空字串）
- **THEN** `success:true`，setting 的 `nginxDir` 變成空的。

#### Scenario: 在 Vue 的 `nginxExe` 欄輸入 `/bin/sh`

- **WHEN** 在 Vue 的 `nginxExe` 欄輸入 `/bin/sh`
- **THEN** 欄位下顯示 `confStr.nginxPathInvalid`，沒有另外跳出請求失敗的通知。

#### Scenario: 攔截 `conf/saveCmd` 回 `{success:false, status:"401", msg:"X"}`

- **WHEN** 攔截 `conf/saveCmd` 回 `{success:false, status:"401", msg:"X"}`
- **THEN** Vue 以一般錯誤顯示 `X`，不標任何欄位。

### Requirement: 路徑不合格訊息說明新規則

`confStr.nginxPathInvalid` MUST 改成說明新規則的句子，三語都換：路徑不可含特殊字元或空白，檔案必須存在；設定檔須以 .conf 結尾且不可位於校驗暫存目錄；執行檔須可執行且不可位於上傳或暫存目錄；路徑須與產生設定頁已儲存的路徑一致。舊值：舊句只說特殊字元或空白、檔案存在與路徑一致，沒有 .conf 與執行檔規則。原因：訊息要與實際行為一致，三種語言都有。遷移方式：不需要，只換訊息文字。各語言的新句與取代的舊句見情境。

#### Scenario: 語系為 `zh_TW` 時路徑不合格

- **WHEN** 語系為 `zh_TW` 時路徑不合格
- **THEN** 顯示「路徑不可含特殊字元或空白，檔案必須存在；設定檔須以 .conf 結尾且不可位於校驗暫存目錄；執行檔須可執行且不可位於上傳或暫存目錄；路徑須與產生設定頁已儲存的路徑一致。」，取代舊句「路徑不可含特殊字元或空白，檔案必須存在，且路徑須與產生設定頁已儲存的路徑一致。」。

#### Scenario: 語系為簡中時路徑不合格

- **WHEN** 語系為簡中時路徑不合格
- **THEN** 顯示「路径不能含特殊字符或空白，文件必须存在；配置文件必须以 .conf 结尾且不能位于校验临时目录；执行文件必须可执行且不能位于上传或临时目录；路径必须与生成配置页面保存的路径一致。」，取代舊句「路径不能含特殊字符或空白，文件必须存在，并且路径必须与生成配置页面保存的路径一致。」。

#### Scenario: 語系為 `en_US` 時路徑不合格

- **WHEN** 語系為 `en_US` 時路徑不合格
- **THEN** 顯示「Paths cannot contain special characters or whitespace and files must exist. The config file must end with .conf and must not be inside the check temp directory. The executable must be executable and must not be inside an upload or temp directory. Paths must match those saved on the configuration generation page.」，取代舊句「Paths cannot contain special characters or whitespace. Files must exist and paths must match those saved on the configuration generation page.」。

#### Scenario: 語系切到 `en_US`，在 Vue 的設定檔欄輸入存在的 `x.txt`

- **WHEN** 語系切到 `en_US`，在 Vue 的設定檔欄輸入存在的 `x.txt`
- **THEN** 欄位下顯示新的英文句子。

### Requirement: 移除舊版路徑欄位的逐字存檔

舊版生成設定頁的三個路徑欄位 MUST NOT 每打一個字就送一次 `conf/saveCmd`。舊值：每打一個字就送一次。原因：每個字元都存檔，中途的不完整路徑必然不合格，既沒辦法顯示錯誤，也白送請求。遷移方式：欄位內容變更並離開欄位時存一次，不合格時顯示後端的 `msg`；存檔還沒回來時，替換與選完檔案後的重新載入會等它回來；校驗、重載、啟停照舊直接用欄位上的值，不依賴存檔。

#### Scenario: 超管在 `/adminPage/conf?legacy=1` 的設定檔欄逐字輸入一個存在的 `.conf` 路徑

- **WHEN** 超管在 `/adminPage/conf?legacy=1` 的設定檔欄逐字輸入一個存在的 `.conf` 路徑
- **THEN** 輸入過程沒有 `conf/saveCmd` 請求，離開欄位後只送一次並存入。

#### Scenario: 超管在 `/adminPage/conf?legacy=1` 的設定檔欄改成輸入存在的 `x.txt` 後離開欄位

- **WHEN** 超管在 `/adminPage/conf?legacy=1` 的設定檔欄改成輸入存在的 `x.txt` 後離開欄位
- **THEN** 顯示 `confStr.nginxPathInvalid`，setting 不變。

#### Scenario: 超管在 `/adminPage/conf?legacy=1` 改完設定檔欄位後直接按替換並確認

- **WHEN** 超管在 `/adminPage/conf?legacy=1` 改完設定檔欄位後直接按替換並確認
- **THEN** `conf/saveCmd` 的回應先回來，之後才送 `conf/replace`；若存檔回應沒有 `nginxPath` 的值，不送 `conf/replace`。

#### Scenario: 超管在 `/adminPage/conf?legacy=1` 用選擇檔案選一個合格的設定檔，而當時 `nginxExe` 欄位的值不合格

- **WHEN** 超管在 `/adminPage/conf?legacy=1` 用選擇檔案選一個合格的設定檔，而當時 `nginxExe` 欄位的值不合格
- **THEN** 存一次（`success:false`、`obj.nginxPath` 有值），右側照樣重新載入。

### Requirement: 舊版生成設定頁開頁不寫設定

GET `/adminPage/conf?legacy=1` MUST 只讀。舊值：把 `nginxPath`、`nginxExe`、`nginxDir` 經 `ToolUtils.handleConf` 整理後寫回 setting。原因：若寫回，開一次舊頁就會把不合格的值改寫掉，和「不改值」衝突。遷移方式：不需要，既有資料不動。

#### Scenario: setting `nginxPath` 是 `/tmp/conf};/nginx.conf`，開 `/adminPage/conf?legacy=1`

- **WHEN** setting `nginxPath` 是 `/tmp/conf};/nginx.conf`，開 `/adminPage/conf?legacy=1`
- **THEN** 欄位顯示整理後的值，setting 仍是原字串。

### Requirement: 替換的操作人以驗證過的帳號為準

`conf/replace` 的操作日誌帳號 MUST 依序取登入 session、token、最後才是請求的 `adminName`（沒帶就用 creditKey 對應的帳號）。舊值：請求帶了 `adminName` 就用它，不管有沒有登入。原因：有 session 或 token 時帳號已驗證過；只有兩者都沒有（節點間以 creditKey 呼叫）才需要請求的 `adminName`，`/api/nginx/replace` 也照舊記操作日誌。遷移方式：不需要，既有資料不動。

#### Scenario: 超管登入後 POST `conf/replace`（多帶 `adminName=spoofed`）

- **WHEN** 超管登入後 POST `conf/replace`（多帶 `adminName=spoofed`）
- **THEN** 成功，新增的操作日誌帳號是該超管的名稱。

#### Scenario: 以超管的 token 呼叫 `/api/nginx/replace`（多帶 `adminName=spoofed`）

- **WHEN** 以超管的 token 呼叫 `/api/nginx/replace`（多帶 `adminName=spoofed`）
- **THEN** 操作日誌帳號是該超管的名稱。

#### Scenario: 沒有 session，以有效的 creditKey POST `conf/replace`，一次帶 `adminName=alice`、一次不帶 `adminName`

- **WHEN** 沒有 session，以有效的 creditKey POST `conf/replace`，一次帶 `adminName=alice`、一次不帶 `adminName`
- **THEN** 帶 `adminName=alice` 時帳號記 `alice`；不帶 `adminName` 時記 creditKey 對應的帳號。

### Requirement: 替換成功訊息與實際一致

`confStr.replaceSuccess` MUST 改為「替換成功，已將本次寫入的內容存成備份／替换成功，已将本次写入的内容存成备份／Replaced. The content just written was saved as a backup.」。舊值：「替換成功，原文件已備份／替换成功，原文件已备份／Replace success」。原因：訊息要與實際行為一致，存成備份的是這次寫入的內容；備份行為不改，改前內容已記在操作日誌。遷移方式：不需要，只換訊息文字。

#### Scenario: 主檔是 `A`，超管登入後替換成 `B`（與上一份備份相隔至少 1 秒）

- **WHEN** 主檔是 `A`，超管登入後替換成 `B`（與上一份備份相隔至少 1 秒）
- **THEN** 顯示新訊息；備份列表最新一筆的內容是 `B`，操作日誌記有 `A` 與 `B`。

### Requirement: 替換途中引用的檔案保持完整

`conf.d` 是一般資料夾時，替換進行中，主設定檔還是舊內容時，它引用且原本存在的子檔 MUST 都存在而且完整；主設定檔換成新內容後，它引用且在這次清單裡的子檔 MUST 都存在而且完整；主設定檔本身 MUST 是完整的舊內容或完整的新內容。下列情況不在此限：主設定檔的暫時檔建立不了、權限套用不了或換不上去，因而退回直接覆寫時，主設定檔可能被讀到半份；`conf.d` 本身是符號連結或一般檔案時，會先移除它再重建；送來的檔名在 `conf.d` 裡是子資料夾或符號連結，或只有大小寫不同時，該名稱會短暫不存在。

#### Scenario: 替換時 `a.conf` 的新內容寫到一半的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；在 `a.conf` 的新內容寫到一半的時點讀正式路徑。
- **THEN** 主檔、`a.conf`、`c.conf` 都是完整的舊內容。

#### Scenario: 替換時 `a.conf` 的新內容寫完的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；在 `a.conf` 的新內容寫完的時點讀正式路徑。
- **THEN** 主檔與 `c.conf` 是完整的舊內容，`a.conf` 是完整的新內容。

#### Scenario: 替換時 `b.conf` 的新內容寫完的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；在 `b.conf` 的新內容寫完的時點讀正式路徑。
- **THEN** 主檔與 `c.conf` 是完整的舊內容，`a.conf`、`b.conf` 是完整的新內容。

#### Scenario: 替換時主檔的新內容寫到一半的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；在主檔的新內容寫到一半的時點讀正式路徑。
- **THEN** 主檔是完整的舊內容，它引用的 `a.conf`、`c.conf` 都完整。

#### Scenario: 替換時主檔的新內容寫完的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；在主檔的新內容寫完的時點讀正式路徑。
- **THEN** 主檔、`a.conf`、`b.conf` 都是完整的新內容，`c.conf` 還在。

#### Scenario: 替換成沒有子檔的設定

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者送出替換，新主檔不引用子檔、清單是空的；在主檔的新內容寫到一半的時點讀正式路徑，完成後再讀一次。
- **THEN** 寫到一半時主檔是完整的舊內容，`a.conf`、`c.conf` 完整；完成後主檔是完整的新內容，`conf.d` 存在且是空的。

### Requirement: 替換完成後的結果不變

替換成功後，`conf.d` MUST 只包含這次送來的子檔，檔名是送來的名稱把空格換成底線（含大小寫），內容等於送來的內容；名稱重複時以後面的為準。其他檔案與子資料夾 MUST 已被刪除（主設定檔是符號連結時，它的實體檔與連結鏈在 `conf.d` 裡的連結、資料夾除外），而且沒有留下暫時檔。`conf.d` 本身是懸空的符號連結時不在此限。移除符號連結時 MUST NOT 變更連結指向的檔案、資料夾與裡面的內容。

#### Scenario: 清單以外的檔案與子資料夾被刪除

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 另有不在清單的 `old.conf` 與子資料夾 `stale/`；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功；`conf.d` 只有 `a.conf`、`b.conf`；新增一份備份與一筆操作日誌。

#### Scenario: 檔名的空格換成底線

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者送出替換，清單有 `my site.conf`。
- **THEN** `conf.d` 裡的檔名是 `my_site.conf`。

#### Scenario: `conf.d` 不存在

- **WHEN** `conf.d` 不存在；有寫入權限的操作者送出替換，清單是 `a.conf`。
- **THEN** 替換成功，`conf.d` 被建立，只有 `a.conf`。

#### Scenario: 原本的子檔唯讀

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個，其中 `a.conf` 唯讀；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功，`a.conf` 是完整的新內容。

#### Scenario: 主檔是符號連結且有自訂權限

- **WHEN** 主檔是符號連結，指向權限 `640` 的檔；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功；主檔仍是同一個連結，指向的檔是完整的新內容，權限仍是 `640`。

#### Scenario: 主檔不能用暫時檔換上去但可以直接寫

- **WHEN** 主檔的暫時檔建立不了、權限套用不了、換不上去，三種各測一次，主檔都可以直接寫；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 三種都替換成功，主檔是完整的新內容。

#### Scenario: 新主檔引用不在清單的檔

- **WHEN** `conf.d` 有 `old.conf`；有寫入權限的操作者送出替換，新主檔引用 `old.conf`，清單只有 `a.conf`、`b.conf`。
- **THEN** 替換成功，`old.conf` 不在清單裡，照既有規則被刪掉。

#### Scenario: 清單的檔名原本是子資料夾

- **WHEN** `conf.d` 裡的 `b.conf` 是子資料夾；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功，`b.conf` 是一般檔案、內容是完整的新內容。

#### Scenario: 清單的檔名原本是指向外部檔案的符號連結

- **WHEN** `conf.d` 裡的 `b.conf` 是符號連結，指向 `conf.d` 以外的某個檔；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功，`b.conf` 是一般檔案、內容是完整的新內容；原本指向的檔內容不變。

#### Scenario: 移除指向外部資料夾的符號連結

- **WHEN** `conf.d` 裡的 `b.conf` 與不在清單的 `shared` 都是符號連結，分別指向兩個外部資料夾，裡面各有檔案；不在清單的子資料夾 `stale/` 裡也有一個指向第三個外部資料夾的符號連結；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功；`conf.d` 只有 `a.conf`、`b.conf` 兩個一般檔案，三個外部資料夾的檔案都還在、內容不變。

#### Scenario: `conf.d` 是指向資料夾的符號連結

- **WHEN** `conf.d` 是符號連結，指向另一個資料夾；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功；`conf.d` 變成一般資料夾，裡面是這次清單的檔；原本指向的資料夾還在，檔案與內容不變。

#### Scenario: `conf.d` 是一般檔案

- **WHEN** `conf.d` 是一般檔案；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功，`conf.d` 變成一般資料夾，裡面是這次清單的檔。

#### Scenario: `conf.d` 是指向一般檔案的符號連結

- **WHEN** `conf.d` 是符號連結，指向一般檔案；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功，`conf.d` 變成一般資料夾，裡面是這次清單的檔；原本指向的檔內容不變。

#### Scenario: 只改檔名大小寫

- **WHEN** 檔案系統不分大小寫，`conf.d` 有 `a.conf`；有寫入權限的操作者送出替換，清單是 `A.conf`。
- **THEN** 替換成功；`conf.d` 只有一個檔，檔名是 `A.conf`，內容是完整的新內容。

#### Scenario: 主檔的實體檔在 `conf.d` 裡

- **WHEN** 主檔是指向 `conf.d/main.conf` 的符號連結；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功；連結還在，`main.conf` 是完整的新主檔內容，`conf.d` 另外只有 `a.conf`、`b.conf`。

#### Scenario: 主檔的多層連結鏈經過 `conf.d`

- **WHEN** 主檔 `nginx.conf` 是指向 `conf.d/m.conf` 的符號連結；`conf.d/m.conf` 指向 `real-dir/main.conf`，`conf.d/real-dir` 指向 `../real`，實體檔是 `conf.d` 外的 `real/main.conf`；`conf.d` 原有 `a.conf`、`c.conf`，另有不在清單的 `alias.conf`（指向 `m.conf`）；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 替換成功；`conf.d` 只有 `a.conf`、`b.conf`、`m.conf`、`real-dir`；`m.conf`、`real-dir` 仍是指向原目標的符號連結，`real/main.conf` 的內容是新主檔，`alias.conf` 與原有的 `c.conf` 已刪除；主檔可讀且內容是新主檔。

### Requirement: 替換與重載互相等待

替換的寫檔 MUST NOT 與本程式發出的重載指令、狀態端點的套用或回復交錯。替換 MUST 最多等 30 秒；逾時、等待中被中斷、取得鎖後主檔路徑已變時，MUST NOT 變更正式主檔、正式 `conf.d`、備份與操作日誌，後台 MUST 回可重試的訊息；`/api/nginx/replace` 只有逾時回可重試的訊息，另外兩種照舊回「替换失败」（舊行為：不互相等待）。

#### Scenario: 替換進行中收到重載

- **WHEN** 有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`，停在寫檔途中；另一個請求 POST `/adminPage/conf/reload`，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；之後放行替換。
- **THEN** 放行前重載指令呼叫 0 次；放行替換後執行 1 次。

#### Scenario: 重載進行中收到替換

- **WHEN** 重載指令執行中停住；有寫入權限的操作者 POST `/adminPage/conf/replace`，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；在等待共用鎖的時限（正式預設 30 秒）內放行重載。
- **THEN** 等待期間主檔與 `conf.d` 沒有變；放行重載後，替換執行 1 次並成功。

#### Scenario: 狀態端點套用中收到替換

- **WHEN** 狀態端點套用中停住；有寫入權限的操作者 POST `/adminPage/conf/replace`，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；之後放行狀態端點。
- **THEN** 等待期間替換沒有寫入正式主檔與正式 `conf.d`；放行後替換執行 1 次並成功。

#### Scenario: 狀態端點回復中收到替換

- **WHEN** 狀態端點套用失敗，回復中停住；有寫入權限的操作者 POST `/adminPage/conf/replace`，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；之後放行狀態端點。
- **THEN** 等待期間替換沒有寫入正式主檔與正式 `conf.d`；放行後替換執行 1 次並成功。

#### Scenario: 在「啟用配置」頁替換時等待共用鎖逾時

- **WHEN** 重載指令執行超過替換等待共用鎖的時限（正式預設 30 秒）；有寫入權限的操作者在「啟用配置」頁按替換；重載結束後再按一次替換。
- **THEN** 第一次畫面顯示 `confStr.busyRetry` 的文字，正式主檔、正式 `conf.d`、備份（含快照）與操作日誌都沒有變；重載結束後這些仍沒有變；再按一次替換就成功。

#### Scenario: 用 API 替換時等待共用鎖逾時

- **WHEN** 重載指令執行超過替換等待共用鎖的時限（正式預設 30 秒）；以有寫入權限的 token POST `/api/nginx/replace`。
- **THEN** `success:false`，訊息是 `confStr.busyRetry` 的文字，沒有寫入正式主檔與正式 `conf.d`。

#### Scenario: 替換等待共用鎖時被中斷

- **WHEN** 有寫入權限的操作者送出替換，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；等待的執行緒被中斷。
- **THEN** `success:false`，訊息是 `confStr.stoppedRetry`，中斷旗標仍是設定狀態，沒有寫入正式主檔與正式 `conf.d`；走 `/api/nginx/replace` 時回「替换失败」。

#### Scenario: 替換等待共用鎖時主檔路徑被改掉

- **WHEN** 有寫入權限的操作者送出替換，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；設定的主檔路徑被改掉，之後替換取得鎖。
- **THEN** `success:false`，訊息是 `confStr.stoppedRetry`，新舊兩個路徑的檔案都沒有變；走 `/api/nginx/replace` 時回「替换失败」。

#### Scenario: 狀態端點持有鎖時寫自己的暫存區

- **WHEN** 狀態端點持有替換、還原、重載與狀態端點共用的鎖，這時寫自己的暫存區。
- **THEN** 照常完成，不會卡住。

### Requirement: 替換失敗時留下可辨認的狀態

替換在寫檔或清除階段失敗時 MUST 回 `success:false`，MUST NOT 新增備份或操作日誌；已經換上的檔 MUST 是完整的新內容，只有主檔直接覆寫到一半時主檔可能不完整，或如後文所述主檔懸空。更新子檔時失敗，還沒開始處理的其他項目 MUST 維持原狀；正在處理的那一個，一般檔案在換上去之前失敗 MUST 維持原狀，原本是子資料夾、符號連結或只有大小寫不同的項目則是：寫暫時檔失敗，原項目 MUST 不變；移除原項目時失敗，子資料夾可能已刪掉一部分；移除後、換上前失敗，該名稱不存在；換上的動作本身報錯，該名稱不存在或是完整的新內容。`conf.d` 本身是符號連結或一般檔案時：移除失敗，原項目 MUST 還在；移除後失敗，`conf.d` 不存在，或是只含新子檔的一般資料夾。主檔路徑經過 `conf.d` 這個連結時，移除後到主檔更新前失敗，主檔會懸空（原實體檔完整），見做法 8(a)；此情況不列驗收。清除階段失敗時，多餘項目可能已刪掉一部分。之後的備份或日誌階段失敗時 MUST 回 `success:false`，已生效的設定檔 MUST 維持不變。

#### Scenario: 子檔寫到一半時失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 另有不在清單的 `old.conf` 與子資料夾 `stale/`；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；`b.conf` 的新內容寫到一半時失敗。
- **THEN** 主檔是完整的舊內容，`a.conf` 是完整的新內容，`b.conf` 不存在（原本就沒有），`c.conf`、`old.conf`、`stale/` 都還在；沒有新增備份與操作日誌，沒有留下暫時檔。

#### Scenario: 主檔寫到一半時失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 另有不在清單的 `old.conf` 與子資料夾 `stale/`；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；主檔的新內容寫到一半時失敗。
- **THEN** 主檔是完整的舊內容，沒有退回直接覆寫；`a.conf`、`b.conf` 是完整的新內容，不在清單的 `c.conf`、`old.conf`、`stale/` 都還在；沒有新增備份與操作日誌，沒有留下暫時檔。

#### Scenario: 主檔退回直接覆寫後寫到一半失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 另有不在清單的 `old.conf` 與子資料夾 `stale/`；用注入只讓主檔的暫時檔建立失敗、不改資料夾權限；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；主檔退回直接覆寫後寫到一半失敗。
- **THEN** `a.conf`、`b.conf` 是完整的新內容，不在清單的 `c.conf`、`old.conf`、`stale/` 都還在；主檔可能不完整，不檢查它的完整性；沒有新增備份與操作日誌。

#### Scenario: 主檔不可寫

- **WHEN** 主檔已存在但不可寫；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`。
- **THEN** 主檔與 `conf.d` 完全沒有變；沒有新增備份與操作日誌。

#### Scenario: 清除不在清單的項目時失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 另有不在清單的 `old.conf` 與子資料夾 `stale/`；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；刪除 `old.conf` 時失敗。
- **THEN** 主檔、`a.conf`、`b.conf` 都是完整的新內容；沒有新增備份與操作日誌。

#### Scenario: 同名子資料夾，暫時檔寫到一半時失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 裡的 `b.conf` 是含有檔案的子資料夾；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；`b.conf` 的新內容寫到一半時失敗。
- **THEN** `b.conf` 仍是原本的子資料夾、內容不變；`a.conf` 是完整的新內容，主檔是完整的舊內容，`c.conf` 還在；沒有新增備份與操作日誌。

#### Scenario: 同名子資料夾，移除後、換上前失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 裡的 `b.conf` 是含有檔案的子資料夾；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；移除 `b.conf` 之後、把新檔換上去之前失敗。
- **THEN** `b.conf` 不存在；`a.conf` 是完整的新內容，主檔是完整的舊內容，`c.conf` 還在；沒有新增備份與操作日誌。

#### Scenario: 同名子資料夾，換上的動作本身報錯

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 裡的 `b.conf` 是含有檔案的子資料夾；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；換上 `b.conf` 的動作本身報錯。
- **THEN** `success:false`；`b.conf` 只能是不存在或完整的新內容，不可以是半份或原本的子資料夾；`a.conf` 是完整的新內容，主檔是完整的舊內容，`c.conf` 還在；沒有新增備份與操作日誌。

#### Scenario: `conf.d` 是一般檔案，子檔寫到一半時失敗

- **WHEN** `conf.d` 是一般檔案；有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；`b.conf` 的新內容寫到一半、還沒換上去時失敗。
- **THEN** `conf.d` 是一般資料夾，只有 `a.conf`，沒有 `b.conf` 與暫時檔；主檔是完整的舊內容；沒有新增備份與操作日誌。

#### Scenario: 存備份子項時失敗

- **WHEN** 有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；存第二筆備份子項時失敗。
- **THEN** `success:false`；主檔與 `conf.d` 是完整的新內容；備份主筆與第一筆子項留著；沒有操作日誌。

#### Scenario: 寫操作日誌時失敗

- **WHEN** 有寫入權限的操作者送出替換，新主檔引用 `a.conf`、`b.conf`，清單依序是 `a.conf`（內容改過）、`b.conf`；寫操作日誌時失敗。
- **THEN** `success:false`；主檔與 `conf.d` 是完整的新內容；備份完整保留；沒有操作日誌。

### Requirement: 替換等不到共用鎖時留下紀錄

替換（`/adminPage/conf/replace` 與 `/api/nginx/replace`）等共用鎖逾時或等待中被中斷時，伺服器日誌 MUST 有一行 WARN，含 `op=replace`、`reason=timeout` 或 `reason=interrupted`，逾時 MUST 另含 `limit=<秒數>s`；回應與零寫入照「替換與重載互相等待」 MUST 不變，日誌 MUST NOT 含設定內容。

#### Scenario: 在「啟用配置」頁替換時等鎖逾時留下紀錄

- **WHEN** 等鎖時限設 1 秒，重載指令持鎖停住；超管 POST `/adminPage/conf/replace`。
- **THEN** 回 `confStr.busyRetry`，正式主檔與 `conf.d` 沒有變；日誌恰有一行 WARN 含 `op=replace`、`reason=timeout`、`limit=1s`。

#### Scenario: 用 API 替換時等鎖逾時留下紀錄

- **WHEN** 等鎖時限設 1 秒，重載指令持鎖停住；以有寫入權限的 token POST `/api/nginx/replace`。
- **THEN** 回 `confStr.busyRetry` 的文字；日誌恰有一行 WARN 含 `op=replace`、`reason=timeout`、`limit=1s`。

#### Scenario: 替換等鎖時被中斷留下紀錄

- **WHEN** 替換排在共用鎖上等待；等待的執行緒被中斷。
- **THEN** 回 `confStr.stoppedRetry`，中斷旗標仍在；日誌恰有一行 WARN 含 `op=replace`、`reason=interrupted`。

#### Scenario: 替換成功時沒有等鎖紀錄

- **WHEN** 共用鎖沒有人持有；超管送出替換並成功。
- **THEN** 日誌沒有含 `op=replace` 的 WARN。

### Requirement: 重載指令有時限

`/adminPage/conf/reload` 發出的重載指令 MUST 最多執行 60 秒（系統屬性 `nginxwebui.reloadTimeoutSeconds` 可覆寫；不是正整數時 MUST 用 60 並記 WARN）。逾時時指令與它的子程序 MUST 被停掉、共用鎖 MUST 放開，MUST 回 `success:false`、`msg` 等於 `confStr.reloadTimeout`，並記一行含 `reload`、`limit=<秒數>s` 的 WARN；限時執行回報輸出讀不完或讀取出錯時 MUST 同樣處理。未逾時的結果 MUST 照舊。等待中被中斷時 MUST 保留中斷旗標、放開共用鎖，回應 MUST 含 `confStr.reloadFail`。經同一個方法的 `/api/nginx/reload`、憑證續簽與遠端批次 MUST 一併適用。

#### Scenario: 重載指令逾時

- **WHEN** 時限設 1 秒，重載指令換成會跑 30 秒的指令；超管 POST `/adminPage/conf/reload`。
- **THEN** 10 秒內回 `success:false`、`msg` 等於 `confStr.reloadTimeout`；那個指令的程序已不存在；日誌恰有一行 WARN 含 `reload`、`limit=1s`，不含 `nginx -t`。

#### Scenario: 重載逾時之後替換

- **WHEN** 時限設 1 秒，重載指令換成會跑 30 秒的指令，超管 POST `/adminPage/conf/reload` 已回逾時；回應之後超管 POST `/adminPage/conf/replace`。
- **THEN** 不必等就成功（共用鎖已放開）。

#### Scenario: 用 API 重載時逾時

- **WHEN** 時限設 1 秒，重載指令換成會跑 30 秒的指令；以 token POST `/api/nginx/reload`。
- **THEN** `success:false`。

#### Scenario: 重載指令在時限內成功

- **WHEN** 重載指令 1 秒內結束、輸出不含 `[error]` 與 `[emerg]`（正式時限）；POST `/adminPage/conf/reload`。
- **THEN** `success:true`，內容含 `confStr.reloadSuccess` 與輸出，與現在相同。

#### Scenario: 重載時限的設定值不是正整數

- **WHEN** `nginxwebui.reloadTimeoutSeconds` 設成 `abc` 或 `0`；呼叫讀取重載時限的方法。
- **THEN** 得到 60，日誌有一行含這個屬性名稱的 WARN。

#### Scenario: 等重載指令時被中斷

- **WHEN** 重載指令執行中；等待的執行緒被中斷。
- **THEN** 回 `success:true`、內容含 `confStr.reloadFail`，中斷旗標仍在，共用鎖已放開。

#### Scenario: 重載指令的輸出讀取出錯

- **WHEN** 限時執行回報輸出讀取出錯（例外訊息含 `nginx -t`）；POST `/adminPage/conf/reload`。
- **THEN** `success:false`、`msg` 等於 `confStr.reloadTimeout`；恰有一行 WARN 含 `reload` 與 `limit=`，該行與附帶的例外都不含 `nginx -t`；共用鎖已放開。

### Requirement: 校驗例外沒有訊息時不顯示 null

`conf/checkBase`、`conf/check`、`conf/checkDetail` 執行 `nginx -t` 時丟出沒有訊息的例外（逾時例外除外），輸出 MUST 當成空字串；回應 MUST NOT 含字面 `null`，其餘 MUST 照舊。

#### Scenario: 校驗目前設定時丟出沒有訊息的例外

- **WHEN** `nginxExe` 非空，`checkBase` 的執行換成丟 `new RuntimeException()`；超管 POST `/adminPage/conf/checkBase`。
- **THEN** `success:false`，`msg` 含 `confStr.verifyFail`，不含 `null`。

#### Scenario: 校驗送出的設定時丟出沒有訊息的例外

- **WHEN** `NginxTestService` 的執行換成丟 `new RuntimeException()`；超管 POST `/adminPage/conf/checkDetail`，再 POST `/adminPage/conf/check`。
- **THEN** `checkDetail` 的 `obj.passed` 是 false，`obj.html` 含 `confStr.verifyFail`、不含 `null`；`check` 的回應也不含 `null`。

#### Scenario: 校驗時丟出有訊息的例外

- **WHEN** 例外訊息是 `boom`；超管 POST `/adminPage/conf/checkDetail`，再 POST `/adminPage/conf/check`。
- **THEN** 輸出含 `boom`（照舊）。
