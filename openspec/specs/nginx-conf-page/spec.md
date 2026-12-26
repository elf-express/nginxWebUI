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
