## ADDED Requirements

### Requirement: http 端點缺參數或資料不存在時回明確錯誤

`http/addGiudeOver` 沒帶 `logStatus`、`mimeTypes` 時 MUST 視為 false；沒帶 `json` MUST 回 `commonStr.IncompleteEntry`；`http/detail` 的 id 查不到 MUST 回新鍵 `httpStr.paramNotExist`＝「找不到這筆參數，可能已被刪除。／找不到这条参数，可能已被删除。／This parameter no longer exists.」。舊值：`addGiudeOver` 丟 NullPointerException、回應內容是空的；`detail` 回 `success:true` 但沒有 `obj`。原因：錯誤要有明確訊息，與實際行為一致。遷移方式：不需要，既有資料不動。

#### Scenario: 超管 POST `http/addGiudeOver`（只帶 `json=[]`）

- **WHEN** 超管 POST `http/addGiudeOver`（只帶 `json=[]`）
- **THEN** `success:true`，沒有新增 `access_log`、`include mime.types` 與 WebSocket 相關參數。

#### Scenario: 超管 POST `http/addGiudeOver`，不帶任何參數

- **WHEN** 超管 POST `http/addGiudeOver`，不帶任何參數
- **THEN** `success:false`、`commonStr.IncompleteEntry`。

#### Scenario: GET `http/detail?id=nope`

- **WHEN** GET `http/detail?id=nope`
- **THEN** `success:false`、`httpStr.paramNotExist`；Vue 與舊頁按編輯時顯示這句、不開表單。

### Requirement: 移除由請求指定 http 參數的分組與排序

`http/addOver` 與 `/api/basic/insertOrUpdateHttp` MUST NOT 再從請求取 `groupName`、`seq`；`http/addOver` 另外 MUST NOT 再取 `unit`、`enable`；`id` 有值但查不到時 MUST NOT 新增。舊值：這些欄位都從請求取，`id` 查不到時會新增。原因：可以把參數塞進鎖定組、改排序、繞過啟用規則或自訂主鍵，而且沒有任何前端會送。遷移方式：啟用狀態用 `http/setEnable` 或參數啟用面板，排序用 `http/setOrder`；對外 API 的 `unit`、`enable` 照舊可用；既有資料不動。

#### Scenario: 超管 POST `http/addOver`（`name=t1`、`value=1`、`groupName=base`、`seq=1`、`enable=false`）

- **WHEN** 超管 POST `http/addOver`（`name=t1`、`value=1`、`groupName=base`、`seq=1`、`enable=false`）
- **THEN** 成功；新紀錄的 `groupName` 是空的、`enable` 是 true、`seq` 不是 1。

#### Scenario: 有一筆屬於動態組 `g`、已停用、`unit=k` 的參數，超管 POST `http/addOver`（帶它的 `id`、新的 `value`、`groupName=base`、`seq=1`、`enable=true`）

- **WHEN** 有一筆屬於動態組 `g`、已停用、`unit=k` 的參數，超管 POST `http/addOver`（帶它的 `id`、新的 `value`、`groupName=base`、`seq=1`、`enable=true`）
- **THEN** 值更新，`groupName` 仍是 `g`、`seq` 不變、仍是停用、`unit` 仍是 `k`。

#### Scenario: 以 token 呼叫 `/api/basic/insertOrUpdateHttp`（`name=t2`、`value=1`、`unit=k`、`enable=false`、`groupName=base`）

- **WHEN** 以 token 呼叫 `/api/basic/insertOrUpdateHttp`（`name=t2`、`value=1`、`unit=k`、`enable=false`、`groupName=base`）
- **THEN** 成功，`unit` 是 `k`、`enable` 是 false、`groupName` 是空的；再以它的 `id` 只帶新的 `name`、`value` 呼叫一次，`unit`、`enable` 不變。

#### Scenario: `http/addOver` 與 `/api/basic/insertOrUpdateHttp` 帶 `id=nope`

- **WHEN** `http/addOver` 與 `/api/basic/insertOrUpdateHttp` 帶 `id=nope`
- **THEN** `success:false`、`httpStr.paramNotExist`，筆數不變。

#### Scenario: 對區塊模式的紀錄送 `http/addOver`

- **WHEN** 對區塊模式的紀錄送 `http/addOver`
- **THEN** 照舊回 `blockEditorStr.legacyOverwriteBlocked`。

### Requirement: 舊版 http 頁批次刪除失敗訊息有三語

舊版 http 頁（`src/main/resources/static/js/adminPage/http/index.js`）的批次刪除在回應 `success:false` 且沒有 `msg`、以及連線失敗時 MUST 都顯示 `commonStr.errorInfo`；有 `msg` 照舊顯示 `msg`。舊值：前者顯示空的訊息，後者寫死「请求失败，请刷新重试」。原因：錯誤訊息三種語言都要有。遷移方式：不需要，只換訊息文字。

#### Scenario: 語系 `en_US`，攔截 `http/del` 回 HTTP 200 的 `{success:false}`，在舊頁批次刪除

- **WHEN** 語系 `en_US`，攔截 `http/del` 回 HTTP 200 的 `{success:false}`，在舊頁批次刪除
- **THEN** 顯示 `commonStr.errorInfo` 的英文。

#### Scenario: 語系 `en_US`，攔截 `http/del` 使連線中斷，在舊頁批次刪除

- **WHEN** 語系 `en_US`，攔截 `http/del` 使連線中斷，在舊頁批次刪除
- **THEN** 顯示 `commonStr.errorInfo` 的英文。

## MODIFIED Requirements

### Requirement: map 編輯錯誤帶行列

http/saveBlock 與 http/parseBlock MUST 為語法錯誤回傳格式化的 blockEditorStr.invalidBlock 與錯誤位置。`http/saveBlock` 以超管為前提，受限帳號送出時回無權限、不解析內容（見 `conf-write-permission`）；`http/parseBlock` 照舊任何登入帳號可用。

#### Scenario: POST 的 rawContent 在第 2 行有未配對的大括號

- **WHEN** POST 的 rawContent 在第 2 行有未配對的大括號
- **THEN** 兩個端點都回 success:false、msg、obj.line 為 2、obj.column 為數字。

#### Scenario: 使用保留變數 $nwu_allowlist

- **WHEN** 使用保留變數 $nwu_allowlist
- **THEN** msg 為 httpMapStr.reservedVariable 的文字，沒有 obj.line。

#### Scenario: 在 ?legacy=1 的 map 編輯器送出錯誤內容

- **WHEN** 在 ?legacy=1 的 map 編輯器送出錯誤內容
- **THEN** 舊頁顯示錯誤文字。

### Requirement: http 工具列齊全

http 工具列 MUST 提供新增、精靈、參數啟用面板與預覽。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 開啟 Vue http 頁

- **WHEN** 開啟 Vue http 頁
- **THEN** 四顆按鈕分別顯示 httpStr.add、httpStr.guide、serverStr.httpParm、commonStr.preview，沒有批量輸入、模板、黑白名單或批量刪除按鈕。

### Requirement: http 參數啟用開關

參數列開關 MUST 顯示 commonStr.open 或 commonStr.close，切換時 POST setEnable，送出 id 與 enable（1 或 0）。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 切換成功

- **WHEN** 切換成功
- **THEN** 狀態更新，不顯示成功提示。

#### Scenario: 回傳 success:false 或連線中斷

- **WHEN** 回傳 success:false 或連線中斷
- **THEN** 開關恢復原狀態；有後端 msg 時顯示該訊息，缺少訊息或連線中斷時顯示 commonStr.errorInfo。

### Requirement: http 參數新增與編輯

httpStr.add MUST 開啟標題為 httpStr.add 的空白表單，commonStr.edit MUST 以 GET detail 取得資料後開啟標題為 httpStr.edit 的表單。名稱使用單行輸入，值使用多行輸入。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 新增 name=test_a、value=1 或編輯其值送出

- **WHEN** 新增 name=test_a、value=1 或編輯其值送出
- **THEN** POST addOver（id、name、value），成功後自訂組出現新列或更新值，失敗顯示回傳的 msg。

#### Scenario: 名稱空白

- **WHEN** 名稱空白
- **THEN** 顯示 httpStr.noname，不送出請求。

#### Scenario: detail 讀取失敗

- **WHEN** detail 讀取失敗
- **THEN** 顯示 commonStr.errorInfo，不開表單。

### Requirement: http 參數刪除

刪除參數前 MUST 顯示 commonStr.confirmDel 確認框。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 確認刪除

- **WHEN** 確認刪除
- **THEN** POST del 並送出 id，成功後該筆消失，不整頁重新載入。

#### Scenario: 取消刪除

- **WHEN** 取消刪除
- **THEN** 不送出請求。

### Requirement: http 參數上移下移

參數排序 MUST 以 POST setOrder 更新組內順序。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 按上移或下移

- **WHEN** 按上移或下移
- **THEN** 上移送 count=-1，下移送 count=1，列在組內隨之移動。

### Requirement: http 精靈送出

精靈 MUST POST addGiudeOver，json 每筆鍵順序為 name、value、unit。依序送 keepalive_timeout（s）、gzip（空字串）、gzip_min_length（k）、gzip_comp_level（空字串）、client_max_body_size（m）、client_header_buffer_size（k）、client_body_buffer_size（m）、server_names_hash_bucket_size（空字串）、proxy_headers_hash_max_size（空字串）、proxy_headers_hash_bucket_size（空字串），最後為 gzip_types（空字串）。不驗證數值。gzip 勾選送 on，否則送 off。另送布林 mimeTypes、logStatus、webSocket。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 用預設值送出

- **WHEN** 用預設值送出
- **THEN** 十項值依序為 75、on、4、4、1024、32、8、512、51200、6400，gzip_types 的值為 `application/javascript application/x-javascript text/javascript text/css application/json application/xml `，每個 MIME 含尾端一個空格。三個旗標依序為 true、false、false；成功後重新讀取列表。

#### Scenario: 只勾 css，或取消全部 MIME

- **WHEN** 只勾 css，或取消全部 MIME
- **THEN** 只勾 css 時送 `text/css `；全部取消時略過 gzip_types。其餘組合依 js、css、json、xml 順序串接所選 MIME。

#### Scenario: 原先沒有 $connection_upgrade 的 map，勾 WebSocket 送出兩次後預覽

- **WHEN** 原先沒有 $connection_upgrade 的 map，勾 WebSocket 送出兩次後預覽
- **THEN** main/preview 帶 type=http 的設定文字只出現一次 `map $http_upgrade $connection_upgrade` 區塊，內含 `default upgrade;` 與 `'' close;` 規則。

### Requirement: 參數啟用面板

serverStr.httpParm MUST 開啟面板，按分組順序列出全部非 map 參數的名稱、值，依 enable 勾選。標頭有 serverStr.httpParamDesc 與紅字 serverStr.httpParamGlobalHint，右側有 serverStr.httpParamNote1 至 serverStr.httpParamNote3 與 serverStr.httpParamPhase2，按鈕為 commonStr.submit、commonStr.close。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 開啟面板並取消、再勾回一項

- **WHEN** 開啟面板並取消、再勾回一項
- **THEN** serverStr.httpParamApply 和 serverStr.httpParamUnit 之間的數字等於已勾列數，立刻減一再加一。base、realip 勾選框不可變更，鎖頭圖示有可讀名稱及 serverStr.httpParamLockedTip 說明。

#### Scenario: Linux 缺少 geoip 或 brotli 所需模組

- **WHEN** Linux 缺少 geoip 或 brotli 所需模組
- **THEN** 對應列顯示紅色 serverStr.httpParamModuleMissing 及 serverStr.httpParamModuleMissingTip 說明；isLinux=false 時沒有紅色標籤。

### Requirement: 參數啟用面板存檔

面板 MUST 以 POST saveEnable 送出逗號串接的 checkedIds。成功顯示 obj（serverStr.httpParamSaved 或 serverStr.httpParamPrecheckSkipped），並更新主表格。預檢失敗時以對話框顯示 msg（serverStr.httpParamPrecheckFail 與 nginx -t 輸出）。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 用 saveCmd 清空 nginxExe，取消 gzip 組一項並存檔

- **WHEN** 用 saveCmd 清空 nginxExe，取消 gzip 組一項並存檔
- **THEN** 顯示 serverStr.httpParamPrecheckSkipped，重開面板該項未勾，主表格開關為關。

#### Scenario: geoip 勾兩項後存檔

- **WHEN** geoip 勾兩項後存檔
- **THEN** 顯示 serverStr.httpParamMutexWarn，取消不送請求，確認才送。

#### Scenario: 送出空的 checkedIds

- **WHEN** 送出空的 checkedIds
- **THEN** base、realip 鎖定組仍啟用。

#### Scenario: 失敗 msg 含 X、line1 與 img 標記並以 `<br>` 分隔

- **WHEN** 失敗 msg 含 X、line1 與 img 標記並以 `<br>` 分隔
- **THEN** 對話框顯示三行純文字，img 標記照字面顯示，window.__x 保持未定義。

### Requirement: http map 區

map 區 MUST 顯示 httpMapStr.title 與筆數、httpMapStr.desc、httpMapStr.add，表頭為名稱、值、狀態、操作。每列有開關、編輯與刪除，沒有排序。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 同時有區塊模式與舊格式 map

- **WHEN** 同時有區塊模式與舊格式 map
- **THEN** 以等寬字顯示標題，舊格式有橘色 httpMapStr.legacy 與 httpMapStr.legacyTip 說明；等寬內文保留縮排、換行，`<b>` 照字面顯示。沒有 map 時顯示 commonStr.noData。

#### Scenario: 切換顯示 commonStr.open／commonStr.close 的開關

- **WHEN** 切換顯示 commonStr.open／commonStr.close 的開關
- **THEN** POST setEnable，帶 id 與 enable（1 或 0），成功更新狀態；success:false 時恢復開關並顯示後端 msg，缺少訊息或連線中斷時恢復開關並顯示 commonStr.errorInfo。

#### Scenario: 按刪除

- **WHEN** 按刪除
- **THEN** 顯示 commonStr.confirmDel，確定才 POST del 並帶 id，成功後該筆消失且不整頁重新載入；取消不送請求。

### Requirement: http map 新增與編輯

區塊編輯器 MUST 提供解析（blockEditorStr.parse）、本地預覽、送出與關閉，顯示 blockEditorStr.pasteHelp、httpMapStr.help，後端錯誤以 role=alert 呈現。新增時類型固定 blockEditorStr.contextHttpMap，標題預填 `map `；編輯以 POST mapDetail 取得 header、body、legacy。寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。

#### Scenario: 新增 map $http_x $nwu_test_v，其 default 值為 0

- **WHEN** 新增 map $http_x $nwu_test_v，其 default 值為 0
- **THEN** 列表與預覽皆出現該 map；預覽不呼叫 /adminPage/stream/previewBlock，stream 的預覽仍由後端提供，upstream 與 stream 編輯器保留既有行為。

#### Scenario: 編輯舊格式資料

- **WHEN** 編輯舊格式資料
- **THEN** 顯示 blockEditorStr.snapshot，送出前確認 blockEditorStr.confirmConvert，確認後移除 httpMapStr.legacy 標籤，請求不含 convertLegacy。

#### Scenario: 內文第 2 行缺右大括號

- **WHEN** 內文第 2 行缺右大括號
- **THEN** 顯示錯誤，游標移到第 2 行，保留輸入；保留變數 $nwu_allowlist 顯示 httpMapStr.reservedVariable，重複變數顯示 httpMapStr.duplicateVariable。

#### Scenario: 解析時標題衝突

- **WHEN** 解析時標題衝突
- **THEN** 顯示 blockEditorStr.titleConflict，取消則保留原標題。
