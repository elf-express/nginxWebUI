## Requirements

### Requirement: 匯入前檢查 server 與 location 資料

系統 MUST 讓 `export/dataImport`（`format=json`）在寫入任何資料之前，依下列「檢查順序」與「欄位檢查的規則」情境檢查 `serverList`、`locationList` 的每一筆（location 含 `descr`）。整理後仍有一筆不合格就 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packServerInvalid`，只指出清單名、第幾筆（從 1 起算）、欄位名，MUST NOT 回顯輸入值。`paramList` 不檢查。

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

#### Scenario: 不檢查參數清單

- **WHEN** JUnit，基本包加 `"templateList":[]` 與一筆 `paramList`（`serverId` 為 `1001`、`name` 為 `error_log`、`value` 為 `/tmp/x`）
- **THEN** `setAsycPack` 呼叫 1 次

#### Scenario: 合格的包原樣寫入

- **WHEN** 匯入原樣的基本包
- **THEN** 收到的各欄位與檔案相同
