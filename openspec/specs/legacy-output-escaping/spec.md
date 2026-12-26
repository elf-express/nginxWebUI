# legacy-output-escaping Specification

## Purpose

記錄後台舊版頁面（`?legacy=1` 的 http 參數頁、生成設定頁、備份頁與模板選擇視窗）把資料庫、檔案與使用者輸入照字面顯示、不當成 HTML 執行的行為。

## Requirements

### Requirement: 舊版 http 頁與備份頁照字面顯示資料

舊版 http 頁（`src/main/resources/WEB-INF/view/adminPage/http/index.html`）的分組名稱、說明、`data-group`（含參數啟用面板的勾選框）、參數名稱與值，以及舊版備份頁（`src/main/resources/WEB-INF/view/adminPage/bak/index.html`）的備份時間 MUST 都以 `?html` 輸出；分組全選 MUST NOT 把組名拼進選擇器。

#### Scenario: 資料庫預先有一筆參數 `name=<img src=x onerror=window.__x=1>`、`value=</td><script>window.__y=1</script>`、`groupName="><b id=g1>`，超管開 `/adminPage/http?legacy=1`

- **WHEN** 資料庫預先有一筆參數 `name=<img src=x onerror=window.__x=1>`、`value=</td><script>window.__y=1</script>`、`groupName="><b id=g1>`，超管開 `/adminPage/http?legacy=1`
- **THEN** 三個值以文字出現在表格，`window.__x`、`window.__y` 是 undefined，頁面沒有 `#g1`，該列勾選框的 `data-group` 屬性值等於原組名。

#### Scenario: 資料庫預先有一筆參數 `name=<img src=x onerror=window.__x=1>`、`value=</td><script>window.__y=1</script>`、`groupName="><b id=g1>`，另有兩筆屬於組名 `it's` 的參數，超管在 `/adminPage/http?legacy=1` 勾該組的全選

- **WHEN** 資料庫預先有一筆參數 `name=<img src=x onerror=window.__x=1>`、`value=</td><script>window.__y=1</script>`、`groupName="><b id=g1>`，另有兩筆屬於組名 `it's` 的參數，超管在 `/adminPage/http?legacy=1` 勾該組的全選
- **THEN** 兩筆都被勾起，頁面沒有 JavaScript 錯誤。

#### Scenario: 資料庫預先有一筆備份，`time` 是 `<i id=t1>x</i>`，超管開 `/adminPage/bak`

- **WHEN** 資料庫預先有一筆備份，`time` 是 `<i id=t1>x</i>`，超管開 `/adminPage/bak`
- **THEN** 時間欄顯示這串文字，頁面沒有 `#t1`。

### Requirement: 舊版生成設定頁照字面顯示子檔與路徑

舊版生成設定頁由 `loadConf`、`loadOrg` 放進頁面的子檔名稱與內容 MUST NOT 當 HTML 解析，收合 MUST NOT 把檔名拼進事件字串；三個路徑欄位的 `value` MUST 以 `?html` 輸出。

#### Scenario: 攔截 `conf/loadConf` 與 `conf/loadOrg`，回應的子檔清單含 `<i id=n1>.conf`（內容 `</textarea><img src=x onerror=window.__x=1>`）與 `a');window.__q=1;('.conf`，超管開 `/adminPage/conf?legacy=1`

- **WHEN** 攔截 `conf/loadConf` 與 `conf/loadOrg`，回應的子檔清單含 `<i id=n1>.conf`（內容 `</textarea><img src=x onerror=window.__x=1>`）與 `a');window.__q=1;('.conf`，超管開 `/adminPage/conf?legacy=1`
- **THEN** 兩側的子檔標題是檔名的文字、內容框的值等於原文，頁面沒有 `#n1`，`window.__x` 是 undefined；點第二個子檔的標題可以收合再展開，`window.__q` 是 undefined。

#### Scenario: 不攔截 `conf/loadConf` 與 `conf/loadOrg`，超管在 `/adminPage/conf?legacy=1` 開啟拆分後替換一次，再重新開頁

- **WHEN** 不攔截 `conf/loadConf` 與 `conf/loadOrg`，超管在 `/adminPage/conf?legacy=1` 開啟拆分後替換一次，再重新開頁
- **THEN** 右側照常顯示實際產生的子檔名稱與內容。

#### Scenario: setting `nginxDir` 直接存成 `"><i id=p1>`，超管開 `/adminPage/conf?legacy=1`

- **WHEN** setting `nginxDir` 直接存成 `"><i id=p1>`，超管開 `/adminPage/conf?legacy=1`
- **THEN** 頁面沒有 `#p1`。

### Requirement: 模板選擇視窗照字面顯示模板名稱

模板選擇視窗（`src/main/resources/static/js/adminPage/select_template.js`）的選項，與選用後放進表單的名稱、隱藏欄位 MUST 都經 `escapeHtml`。

#### Scenario: 有一個模板名稱是 `</option><img src=x onerror=window.__x=1>`，超管在 `/adminPage/server?legacy=1` 開模板選擇視窗並選用它

- **WHEN** 有一個模板名稱是 `</option><img src=x onerror=window.__x=1>`，超管在 `/adminPage/server?legacy=1` 開模板選擇視窗並選用它
- **THEN** 選項文字與表單列顯示的名稱都等於原名稱，`window.__x` 是 undefined；upstream、stream 舊頁結果相同。

### Requirement: http 舊頁不再載入模板選擇元件

舊版 http 頁 MUST NOT 引入模板選擇元件：移除 `src/main/resources/WEB-INF/view/adminPage/http/index.html` 對 `/adminPage/select_template.html` 的引入。舊值：該頁引入這個元件。原因：該頁沒有使用入口，只是每次開頁多打一次 `template/getTemplate`。遷移方式：不需要；server、upstream、stream 舊頁照舊引入。

#### Scenario: 超管開 `/adminPage/http?legacy=1`

- **WHEN** 超管開 `/adminPage/http?legacy=1`
- **THEN** 沒有 `template/getTemplate` 請求，新增、編輯、精靈、參數面板、map 照常可用，頁面沒有 JavaScript 錯誤。
