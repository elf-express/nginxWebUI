## ADDED Requirements

### Requirement: 匯入前檢查 server 與 location 資料

系統 MUST 讓 `export/dataImport`（`format=json` 與舊頁兩種送法）在寫入任何資料之前，依下列「檢查順序」與「欄位檢查的規則」情境檢查 `serverList`、`locationList` 的每一筆（location 含 `descr`）。整理後仍有一筆不合格就 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packServerInvalid`，只指出清單名、第幾筆（從 1 起算）、欄位名，MUST NOT 回顯輸入值。`paramList` 不檢查。

本 capability 中 server 與 location 各需求的「基本包」是 `{"basicList":[],"serverList":[{"id":"1001","serverName":"a.test","listen":"80"}],"locationList":[{"id":"2001","serverId":"1001","path":"/","value":"http://10.0.0.1:80"}]}`。

#### Scenario: 情境的共同前提

- **WHEN** server 與 location 各需求的情境沒有另外寫前提或動作
- **THEN** 前提是本機有 1 筆 basic，動作是超管以 `format=json` 匯入照情境改過的基本包（情境寫出整包時照寫）
- **AND** 「被拒 `[清單, 筆, 欄位]`」指 `success:false`、`msg` 為 `exportStr.packServerInvalid` 填入這三個值、沒有呼叫 `setAsycPack`、basic 仍是 1 筆
- **AND** 「收到」指成功，且 `setAsycPack` 收到的是寫出的值

#### Scenario: 檢查順序

- **WHEN** 資料匯入或同步接收端（含本機同步目標）收到一包資料
- **THEN** 依序做解析、`checkRaw`、結構檢查（只讀原始 `JSONObject`）、`toBean`、`checkBeans`、`ImportFileGuard.check`、整理與欄位檢查（先 `serverList` 由第 1 筆起，再 `locationList`）、`setAsycPack`，任一步不合格就停止，都在刪表之前
- **AND** 成功回應與超管、解析、`toBean`、寫入失敗的處理不變
- **AND** 站台與密碼的檔案路徑都不合格時仍先報站台，server 欄位與密碼名稱都不合格時先報 `passwordList`

#### Scenario: 欄位檢查的規則

- **WHEN** 檢查整理後的 server 或 location
- **THEN** 各欄位依 `server-field-validation` 的規則，回報第一個不合格的欄位名，不看站台類型與 location 的 `type`，必填只有 `path`，server 的 `id` 每筆都檢查
- **AND** 判斷轉址是否啟用時，`proxyType` 為 null 當 0，只用來判斷、不改資料
- **AND** 需要改存的 `pem`、`key` 不檢查原值，null 的 server 回 `id`、不丟例外

#### Scenario: 欄位含注入內容

- **WHEN** `serverName` 改為 `a.test; error_log /tmp/x`
- **THEN** 被拒 `[serverList, 1, serverName]`，`msg` 不含 `error_log`
- **AND** `path` 改為 `/ { return 200 x; } location /b` 時被拒 `[locationList, 1, path]`，兩者同時時被拒 `[serverList, 1, serverName]`

#### Scenario: location 的描述與必填欄位

- **WHEN** location 的 `descr` 含 `\u0000`
- **THEN** 被拒 `[locationList, 1, descr]`
- **AND** 拿掉 `path` 時被拒 `[locationList, 1, path]`

#### Scenario: 舊頁匯入

- **WHEN** 舊頁（multipart、不帶 `format`）上傳 `serverName` 為 `a.test; error_log /tmp/x` 的基本包
- **THEN** 回 `<script>window.parent.finisheUpload("…");</script>`，內容含 `serverList`、`serverName`，basic 仍是 1 筆

#### Scenario: 不檢查參數清單

- **WHEN** JUnit，基本包加 `"templateList":[]` 與一筆 `paramList`（`serverId` 為 `1001`、`name` 為 `error_log`、`value` 為 `/tmp/x`）
- **THEN** `setAsycPack` 呼叫 1 次

#### Scenario: 合格的包原樣寫入

- **WHEN** 匯入原樣的基本包
- **THEN** 收到的各欄位與檔案相同

### Requirement: 同步接收端與本機同步目標檢查 server 與 location 資料

系統 MUST 讓 `/adminPage/remote/setAsycPack` 與主控端 `remote/asyc` 的 `local` 目標，在寫入任何資料之前，用與「匯入前檢查 server 與 location 資料」相同的一套整理與檢查，不合格就整包拒絕。整理 MUST 在接收端進行，來源端不檢查也不整理，送出的 `json` 不變。

#### Scenario: 接收端收到不合格的包

- **WHEN** 超管 POST `remote/setAsycPack`，`json` 為 `serverName` 是 `a.test; error_log /tmp/x` 的基本包
- **THEN** 被拒 `[serverList, 1, serverName]`

#### Scenario: 本機目標收到不合格的包

- **WHEN** JUnit，來源回同一包，執行 `asyc(<來源>, {"local"}, {"server"})`
- **THEN** 本機 `setAsycPack` 沒有被呼叫，`msg` 含 `remoteStr.asycLocalFail` 包住的 `exportStr.packServerInvalid`

#### Scenario: 在接收端整理

- **WHEN** JUnit，來源回基本包且 `value` 為 `http://10.0.0.1:80;`，目標是 `local` 與在線節點 A
- **THEN** A 收到的 `json` 與來源字串相同，本機收到 `http://10.0.0.1:80`

### Requirement: 匯入時先整理頭尾空白與結尾分號

系統 MUST 在欄位檢查前逐筆整理 server 與 location 的文字欄位，再檢查並寫入整理後的值，整理後仍不合格就整包拒絕。整理 MUST 只處理非 null 的字串，而且重複整理的結果不變。各欄位的整理方式依下列「一般整理」「站台名稱的整理」「描述的整理」「不整理的欄位」情境。

#### Scenario: 一般整理

- **WHEN** 整理 server 的 `listen`、`rewriteListen`、`protocols`，或 location 的 `path`、`value`、`upstreamType`、`upstreamPath`、`headerHost`、`returnUrl`、`rootType`、`rootPage`
- **THEN** 去掉開頭的空白字元，再從結尾往前去掉連續的空白字元與 `;`（可交錯）
- **AND** 空白字元只指空格、Tab、`\n`、`\r`（nginx 認的四種），其他控制字元、全形空白、開頭分號、中間的空白與分號、引號都不動

#### Scenario: 站台名稱的整理

- **WHEN** 整理 `serverName`
- **THEN** 先做與後台存檔相同的正規化（`ConfValueUtils.normalizeServerName`），再從結尾往前去掉連續的 `;` 與不大於 U+0020 的字元

#### Scenario: 描述的整理

- **WHEN** 整理 server 或 location 的 `descr`
- **THEN** `\r\n` 改成 `\n`，重複到沒有為止，整段只有空格時存成空字串，其他不動

#### Scenario: 不整理的欄位

- **WHEN** 欄位是 server 的 `id`、`pem`、`key`，location 的 `rootPath`，或上面三個情境沒有列出的其他欄位
- **THEN** 不整理

#### Scenario: 尾端空白

- **WHEN** `value` 為 `http://10.0.0.1:80` 且尾端多一個空格
- **THEN** 收到 `http://10.0.0.1:80`

#### Scenario: 結尾分號

- **WHEN** `value` 結尾加 `;`、`serverName` 為 `a.test;`、location 加 `returnUrl` 為 `https://b.test/` 且尾端多一個空格
- **THEN** 收到 `http://10.0.0.1:80`、`a.test`、`https://b.test/`

#### Scenario: 名稱與描述

- **WHEN** `serverName` 依序為空格、`a.test`、換行、`b.test`、空格、`;`、空格，server 的 `descr` 為 `a\r\nb`，location 的 `descr` 為三個空格
- **THEN** 收到 `a.test b.test`、`a\nb`、空字串

#### Scenario: 名稱尾端的控制字元與引號

- **WHEN** `serverName` 為 `a.test` 接 `\u0000`、`;`
- **THEN** 收到 `a.test`，再整理一次不變
- **AND** `serverName` 為 `"a.test";` 時收到 `"a.test"`

#### Scenario: 路徑與首頁

- **WHEN** `path` 為 `/api` 且尾端多一個空格，`rootPage` 為前後各一個空格的 `index.html index.htm`
- **THEN** 收到 `/api`、`index.html index.htm`

#### Scenario: 合法寫法照存

- **WHEN** `path` 為 `= /api`，`serverName` 為 `"a.test"`，或 `path` 為 `~ "^/a{2}$"`
- **THEN** 成功，原值照存

#### Scenario: 名稱整理後仍不合格

- **WHEN** `serverName` 為 `a\u0000b.test;` 或 `a.test; b.test;`
- **THEN** 被拒，欄位 `serverName`

#### Scenario: 其他欄位整理後仍不合格

- **WHEN** `value` 為 `"http://10.0.0.1:80"`（含引號）、`value` 為 `\u0000` 開頭的 `http://a`、`value` 為 `http://a` 接 `\u001F`，或 location 加 `rootPage` 為 `"index.html"`（含引號）
- **THEN** 都被拒，欄位依序是 `value`、`value`、`value`、`rootPage`

#### Scenario: 用不到的欄位也檢查

- **WHEN** location 的 `type` 為 1、`rootPath` 為 `/data/www`、`value` 為 `http://a b`
- **THEN** 被拒 `[locationList, 1, value]`
- **AND** 同樣的 location 改 `value` 為 `http://old.test/;` 時，收到 `http://old.test/`

#### Scenario: 站台 id 與憑證路徑不整理

- **WHEN** server 的 `id` 為 `1001` 且尾端多一個空格
- **THEN** 被拒 `[serverList, 1, id]`
- **AND** `id` 照舊、加 `pem` 為 `/data/a.pem` 且尾端多一個空格（沒有 `pemStr`）時成功，`pem` 原值照存

#### Scenario: 缺欄位時保持 null

- **WHEN** server 拿掉 `serverName` 與 `descr`
- **THEN** 成功，兩者都是 null

### Requirement: server 與 location 清單結構不完整時整包拒絕

系統 MUST 在原始 JSON 的 `serverList` 存在且不是 null 時，於 `toBean` 之前確認 `serverList` 是 JSON 陣列、`locationList` 存在且是 JSON 陣列。`serverList` 不是陣列，或 `locationList` 缺、為 null、不是陣列時，MUST 整包拒絕，回 `exportStr.packServerListInvalid` 填入該清單名。`serverList` 缺或為 null 時 MUST NOT 檢查清單結構、列與欄位，`locationList` 也不看。

#### Scenario: 缺少 locationList

- **WHEN** 本機各有 1 筆 basic、server、location，匯入 `{"basicList":[],"serverList":[{"id":"1001","listen":"80"}]}`
- **THEN** `success:false`、`msg` 為 `exportStr.packServerListInvalid` 填入 `locationList`，三者不變

#### Scenario: serverList 不是陣列

- **WHEN** 同一份本機資料，匯入 `{"serverList":"","locationList":[]}`，或 `serverList` 為 `{"id":"1"}`
- **THEN** `msg` 為 `exportStr.packServerListInvalid` 填入 `serverList`，server 仍是 1 筆

#### Scenario: 沒有 serverList

- **WHEN** 同一份本機資料，匯入 `{"locationList":[{"path":"/ {"}]}`
- **THEN** 成功，server 與 location 不變

### Requirement: server 與 location 的列必須是 JSON 物件

系統 MUST 在 `toBean` 之前依序檢查 `serverList`、`locationList` 的每個元素，元素不是 JSON 物件時整包拒絕，回 `exportStr.packServerInvalid`：`serverList` 的元素回欄位 `id`，`locationList` 的元素（含 null）回欄位 `path`。`serverList` 的 null 元素 MUST 放行給檔案路徑檢查，照舊回 `exportStr.packFileInvalid`。同包另有其他列的問題時先報那個問題，不報 `serverList` 的 null 元素。

#### Scenario: server 元素不是物件

- **WHEN** 匯入 `{"basicList":[],"serverList":[{"id":"1001","listen":"80"},""],"locationList":[]}`
- **THEN** 被拒 `[serverList, 2, id]`
- **AND** `serverList` 為 `[1]` 時被拒 `[serverList, 1, id]`

#### Scenario: location 元素為 null

- **WHEN** `locationList` 為 `[null]`
- **THEN** 被拒 `[locationList, 1, path]`

#### Scenario: server 元素為 null

- **WHEN** 匯入 `{"basicList":[],"serverList":[null],"locationList":[]}`
- **THEN** `msg` 為 `exportStr.packFileInvalid` 填入 `serverList`、`1`、`id`，basic 仍是 1 筆

### Requirement: server 與 location 只接受正式鍵名

系統 MUST 在 `toBean` 之前拒絕別名鍵（不是屬性名、但經 hutool 名稱轉換後是），包括與正式鍵並存的情況。頂層有 `serverList` 或 `locationList` 的別名鍵 MUST 最先檢查，回 `exportStr.packServerListInvalid` 填正式清單名。元素裡有該類別任一屬性的別名鍵 MUST 回 `exportStr.packServerInvalid`，填清單名、第幾筆、正式欄位名。訊息 MUST NOT 含別名鍵。不是別名的未知鍵不管。

#### Scenario: 頂層別名

- **WHEN** 本機有 1 筆 basic、1 筆 server，匯入 `{"server_list":[{"id":"9","listen":"81"}],"locationList":[]}`，或基本包加 `"server_list":[]`
- **THEN** `msg` 為 `exportStr.packServerListInvalid` 填入 `serverList`，server 不變

#### Scenario: 元素裡的別名

- **WHEN** 鍵 `serverName` 改成 `server_name`
- **THEN** 被拒 `[serverList, 1, serverName]`
- **AND** location 加 `return_url` 時被拒 `[locationList, 1, returnUrl]`

#### Scenario: 匯出再匯入

- **WHEN** 資料庫的 server、location 都合格，文字欄位等於整理後的值，`pem`、`key` 不需要改存，有預設值的欄位不是 null，依序匯出、原樣匯入、再匯出
- **THEN** 成功，兩份清單除 `createTime`、`updateTime` 外相同

### Requirement: 不因監聽埠格式或數量拒絕整包

系統 MUST NOT 在匯入與同步時檢查 `listen`、`rewriteListen` 的埠段格式與 4,096 個埠的上限，壞埠的站台只是不產生設定。兩者的其他欄位規則 MUST 照舊，`rewriteListen` 的主機段在轉址啟用時才檢查。

#### Scenario: 監聽埠不合格也收

- **WHEN** 4 筆 server 的 `listen` 依序為 `abc`、`80,`、`0-10`、`1-5000`
- **THEN** 依序收到這 4 個值
- **AND** `listen` 為開頭一個空格的 `0.0.0.0:80` 時收到 `0.0.0.0:80`

#### Scenario: 監聽的其他規則照舊

- **WHEN** `listen` 為 `80` 接換行與 `server_tokens off`，或為 `a{b:80`
- **THEN** 被拒 `[serverList, 1, listen]`

#### Scenario: 轉址沒啟用

- **WHEN** 加 `rewriteListen` 為 `abc`
- **THEN** 成功
- **AND** `rewriteListen` 為 `80 default_server` 時被拒 `[serverList, 1, rewriteListen]`

#### Scenario: 轉址啟用

- **WHEN** `proxyType` 為 0、`listen` 為 `443`、`ssl` 為 1、`rewrite` 為 1、`rewriteListen` 為 `65536`（P 包）
- **THEN** 收到 `65536`
- **AND** 同一包的 `rewriteListen` 改為 `a{b:80` 時被拒 `[serverList, 1, rewriteListen]`

#### Scenario: 沒有 proxyType

- **WHEN** `ssl` 為 1、`rewrite` 為 1、`rewriteListen` 為 `a$b:80`、沒有 `proxyType`（Q 包）
- **THEN** 被拒 `[serverList, 1, rewriteListen]`，`rewrite` 改為 0 時成功

#### Scenario: 同步接收端相同

- **WHEN** 超管 POST `remote/setAsycPack` 送出 P 包或 Q 包
- **THEN** P 包成功，寫入 `65536`，Q 包被拒 `[serverList, 1, rewriteListen]`、沒有寫入任何資料，Q 包的 `rewrite` 改為 0 時成功

### Requirement: 新增字串三語同步（packServerInvalid 與 packServerListInvalid）

三份 messages MUST 都有 `exportStr.packServerInvalid` 與 `exportStr.packServerListInvalid`，值依下列情境，放在 `exportStr.packFileInvalid` 之後，中文用 `\uXXXX` 寫。

#### Scenario: packServerInvalid 的值

- **WHEN** 讀取 `exportStr.packServerInvalid`
- **THEN** zh_TW 為 `反向代理資料不合格，已整包拒絕，沒有寫入任何資料：{0} 第 {1} 筆，欄位 {2}`
- **AND** zh_CN（`messages.properties`）為 `反向代理数据不合格，已整包拒绝，没有写入任何数据：{0} 第 {1} 笔，字段 {2}`
- **AND** en_US 為 `Invalid reverse proxy data. The whole package was rejected and nothing was written: {0} item {1}, field {2}`

#### Scenario: packServerListInvalid 的值

- **WHEN** 讀取 `exportStr.packServerListInvalid`
- **THEN** zh_TW 為 `反向代理資料不合格，已整包拒絕，沒有寫入任何資料：{0} 缺少、不是陣列，或使用了非標準的鍵名`
- **AND** zh_CN 為 `反向代理数据不合格，已整包拒绝，没有写入任何数据：{0} 缺少、不是数组，或使用了非标准的键名`
- **AND** en_US 為 `Invalid reverse proxy data. The whole package was rejected and nothing was written: {0} is missing, is not an array, or uses a non-standard key name`

#### Scenario: 三份檔案一致

- **WHEN** 讀取三份 messages
- **THEN** 兩個鍵都在，en_US 不含 CJK，簡中與繁中解碼後等於上面的值，`I18nControllerTest.allLanguagesHaveSameKeys` 通過

### Requirement: 不再接受含不合格 server 或 location 的匯入檔與同步包

系統 MUST NOT 再讓整理後仍有一筆不合格 server 或 location 的匯入檔與同步包寫入。原因：這條路徑原本不經欄位檢查，原樣寫進資料庫。遷移方式：依訊息修改匯入檔。同步則在來源端看啟動日誌的 `Server data check:`，到反向代理頁編輯後存檔。用不到的欄位、孤兒 location 或只有備份檔時改 JSON。

#### Scenario: 含注入內容的舊備份

- **WHEN** 匯入這項檢查之前匯出、第 1 筆 `serverName` 為 `a.test; error_log /tmp/x` 的備份
- **THEN** 被拒 `[serverList, 1, serverName]`，改成 `a.test` 後再匯入則成功

## MODIFIED Requirements

### Requirement: 需要改存的站台 id 不合格時整包拒絕

需要改存的那一筆 `id` 不符合 `^[0-9A-Za-z_-]{1,64}$` 時，系統 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packFileInvalid`，指出 `serverList`、第幾筆（從 1 起算）、`id`。不需要改存的站台，檔案路徑檢查照舊不看 `id`；`id` 不是空白又不符格式時，改由「匯入前檢查 server 與 location 資料」拒絕，回 `[serverList, 筆, id]`。

#### Scenario: 需要改存的站台 id 含路徑字元

- **WHEN** 本機有 1 筆 basic；匯入檔 `serverList` 第 2 筆 id `../1`、`pem` 為 `/tmp/a.pem`、`pemStr` 為 `x`，`locationList` 為 `[]`
- **THEN** `success:false`、`msg` 指出 `serverList`、`2`、`id`；本機 basic 仍是 1 筆；`/tmp/a.pem` 與 `<home>/importCert/` 底下都沒有新檔。

#### Scenario: 不需要改存時不檢查 id

- **WHEN** 匯入檔 `serverList` 第 2 筆 id `../1`、`pem` 為 `/tmp/a.pem`、`pemStr` 為空字串（不需要改存），`locationList` 為 `[]`
- **THEN** 被拒 `[serverList, 2, id]`，再拿掉該筆的 `id` 則匯入成功。
