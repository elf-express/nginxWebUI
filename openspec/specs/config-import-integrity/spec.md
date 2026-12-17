# config-import-integrity Specification

## Purpose

設定資料匯入、節點同步（接收端與本機目標）寫入前對 upstream 資料的檢查、寫入失敗的回報方式，以及啟動時對既有 upstream 資料的檢查。

## Requirements

### Requirement: 匯入前檢查 upstream 資料

系統 MUST 讓 `export/dataImport`（`format=json` 與舊頁兩種送法）在寫入任何資料之前，依「逐欄規則」檢查 `upstreamList`、`upstreamServerList`；任一筆不合格就 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packUpstreamInvalid`，指出清單名、第幾筆（從 1 起算）、欄位名（舊頁的回應形式見「舊匯入頁回呼帶失敗訊息」）。

#### Scenario: 節點 port 不合格

- **WHEN** 本機有 1 筆 basic、1 筆 upstream，超管 POST `dataImport`（`format=json`），檔案為 `{"basicList":[],"upstreamList":[{"name":"api","proxyType":0}],"upstreamServerList":[{"server":"10.0.0.1","port":80},{"server":"10.0.0.2","port":"80abc"}]}`
- **THEN** `success:false`、`msg` 等於 `exportStr.packUpstreamInvalid` 填入 `upstreamServerList`、`2`、`port` 的結果；本機 basic 仍是 1 筆；upstream 仍是原本那 1 筆。

#### Scenario: 節點 status 含注入內容

- **WHEN** 同上，第 1 筆節點改成 `"status":"down;\nproxy_pass http://evil;#"`、第 2 筆改合格
- **THEN** `msg` 指出 `upstreamServerList`、`1`、`status`。

#### Scenario: upstream name 含注入內容

- **WHEN** 同上，`upstreamList` 第 1 筆 name 為 `a {} server { listen 8888; } upstream b`
- **THEN** `msg` 指出 `upstreamList`、`1`、`name`。

#### Scenario: 節點元素為空字串

- **WHEN** 同上，`upstreamServerList` 改為 `[{"server":"10.0.0.1","port":80},""]`
- **THEN** `msg` 指出 `upstreamServerList`、`2`、`port`；資料不變。

#### Scenario: upstream 元素不是物件

- **WHEN** 同上，`upstreamList` 改為 `[1]`
- **THEN** `msg` 指出 `upstreamList`、`1`、`name`；資料不變。
- **AND** `upstreamList` 改為 `[[1]]` 時同樣被拒。

### Requirement: 同步接收端檢查 upstream 資料

系統 MUST 讓 `/adminPage/remote/setAsycPack` 在寫入任何資料之前用同一套規則檢查；不合格就 MUST 整包拒絕，回 `exportStr.packUpstreamInvalid`。

#### Scenario: 接收端收到不合格的包

- **WHEN** 本機有 1 筆 basic，超管 POST `remote/setAsycPack`，`json` 為「匯入前檢查 upstream 資料」第一個情境的檔案內容
- **THEN** `success:false`、`msg` 指出 `upstreamServerList`、`2`、`port`；本機 basic 仍是 1 筆。

### Requirement: 本機同步目標檢查 upstream 資料

系統 MUST 讓主控端 `remote/asyc` 的目標含 `local` 時，寫進本機前用同一套規則檢查；不合格就 MUST NOT 寫入本機。

#### Scenario: 本機目標收到不合格的包

- **WHEN** JUnit，來源回傳的同步包為 `upstreamList: []`、`upstreamServerList` 第 1 筆 `port: 0`（`upstreamList` 必須存在，否則依「`UpstreamPackValidator`」不檢查節點），執行 `asyc(<來源>, {"local"}, {"upstream"})`
- **THEN** 本機 `ConfService.setAsycPack` 沒有被呼叫；回應 `success:false`，`msg` 含 `exportStr.packUpstreamInvalid` 填入 `upstreamServerList`、`1`、`port` 的結果。

### Requirement: block 模式列依區塊規則檢查

系統 MUST 讓 `configMode` 為 `block` 的 upstream 列依序檢查：`proxyType` 不合格時回 `proxyType`（不再查後面兩項）；name 為 null 或 `trim()` 後空白時回 `name`；其餘一律交給 `NginxBlockCodec.validate("upstream " + trim 後的 name, rawContent, context)`（context 依 `proxyType`：1 為 `stream-upstream`，其餘為 `http-upstream`），它拒絕時（包含 name 含 `/`、`\`、空白等）一律回 `rawContent`。合格時 name MUST 存成 `trim()` 後的值，`rawContent` 為 null 時 MUST 存成 `""`（同 `saveBlock`）。legacy 欄位規則 MUST NOT 套用在 block 列。

#### Scenario: rawContent 跳出 upstream 區塊

- **WHEN** 匯入檔 `upstreamList` 第 1 筆為 `{"name":"api","proxyType":0,"configMode":"block","rawContent":"server a:1;\n}\nserver {\n listen 9999;\n}\nupstream z {"}`、`upstreamServerList` 為 `[]`
- **THEN** 被拒，`msg` 指出 `upstreamList`、`1`、`rawContent`；資料不變。

#### Scenario: block 列不檢查 tactics

- **WHEN** 同上，`rawContent` 改為 `"\n    hash $remote_addr;\n    server backend:8080;\n"`、`tactics` 為 `"not-a-tactic"`
- **THEN** 匯入成功（block 列不查 tactics），該筆 `configMode` 為 `block`、`rawContent` 與檔案相同。

#### Scenario: name 不合格的欄位名

- **WHEN** 同上，name 改為 `"a/b"`
- **THEN** 被拒，欄位 `rawContent`。
- **AND** name 改為 `"  "` 時被拒，欄位 `name`。
- **AND** name 為 `"  "` 且 `proxyType` 為 2 時被拒，欄位 `proxyType`。

#### Scenario: name 前後空白與 rawContent 為 null

- **WHEN** 同上，name 改為 `" api "`、`rawContent` 改為 `null`
- **THEN** 匯入成功；資料庫該筆 name 為 `api`、`rawContent` 為 `""`。

### Requirement: 空值與必填欄位規則

系統 MUST 讓非必填欄位的 null 與 `""` 放行；`Upstream.name`、`UpstreamServer.server`、`UpstreamServer.port` 為必填，null 或 `""` MUST 一律拒絕。合格的資料 MUST 就地套用 `UpstreamInputValidator.normalize` 後寫入（不套用服務層 `UpstreamService.addOver` 的其他改動）。

#### Scenario: 舊備份的空值放行並補預設

- **WHEN** E2E，匯入檔 `{"upstreamList":[{"id":"u1","name":"old_api","proxyType":0,"tactics":null,"descr":null}],"upstreamServerList":[{"id":"s1","upstreamId":"u1","server":"10.0.0.1","port":80,"status":"","weight":"","param":null},{"id":"s2","upstreamId":"u1","server":"10.0.0.2","port":81,"status":null}]}`
- **THEN** 匯入成功；經正式 `SqlHelper` 寫入後 `s1.status` 與 `s2.status` 都是 `none`，`old_api` 的 `tactics` 為 null。

#### Scenario: 正規化後寫入

- **WHEN** 匯入檔 name 為 `" api "`、節點 param 為 `"max_fails=1  backup"`
- **THEN** 匯入成功；資料庫 name 為 `api`、param 為 `max_fails=1 backup`。

#### Scenario: 必填欄位為空

- **WHEN** 節點 `server` 為 `""`（`port` 合法）
- **THEN** 被拒，欄位 `server`。
- **AND** `port` 缺（`server` 合法）時被拒，欄位 `port`。
- **AND** upstream `name` 為 null（`proxyType` 合法）時被拒，欄位 `name`。

#### Scenario: proxyType 缺與不合格

- **WHEN** upstream `proxyType` 缺
- **THEN** 匯入成功、資料庫為 0。
- **AND** `proxyType` 為 `"abc"` 時被拒，欄位 `proxyType`。

### Requirement: upstream 清單結構不完整時整包拒絕

系統 MUST 在同步包原始 JSON 的 `upstreamList` 存在且不是 null 時，於 `toBean` 之前確認 `upstreamList` 是 JSON 陣列、`upstreamServerList` 存在且是 JSON 陣列；不符就 MUST 整包拒絕，回 `exportStr.packUpstreamListInvalid`。`upstreamList` 缺或為 null 時 MUST NOT 檢查 upstream 兩張清單。

#### Scenario: 缺少 upstreamServerList

- **WHEN** 本機有 1 筆 basic、1 筆 upstream 與 1 筆節點，匯入 `{"basicList":[],"upstreamList":[{"name":"api","proxyType":0}]}`
- **THEN** `success:false`、`msg` 為 `exportStr.packUpstreamListInvalid` 填入 `upstreamServerList`；basic、upstream、節點都與匯入前相同。

#### Scenario: upstreamList 不是陣列

- **WHEN** 同一份本機資料，匯入 `{"upstreamList":"","upstreamServerList":[]}`
- **THEN** `success:false`、`msg` 為 `exportStr.packUpstreamListInvalid` 填入 `upstreamList`；upstream 仍是 1 筆。
- **AND** `"upstreamList":{"name":"a","proxyType":0}` 同樣被拒。

#### Scenario: upstreamList 缺時不檢查

- **WHEN** 匯入 `{"basicList":<目前的 basic>,"upstreamServerList":[{"server":""}]}`
- **THEN** 匯入成功（upstream 段不寫入，兩步都不檢查）。

### Requirement: 只接受正式鍵名

系統 MUST 讓匯入、同步接收端與本機目標共用的檢查，在 `toBean` 之前拒絕會被 hutool 名稱轉換填進 upstream 清單或其欄位的非正式鍵名（別名，定義見「`UpstreamPackValidator`」的鍵名規則），包括正式鍵與別名同時存在的情況。頂層別名 MUST 回 `exportStr.packUpstreamListInvalid`（填正式清單名），元素裡的別名 MUST 回 `exportStr.packUpstreamInvalid`（填清單名、第幾筆、正式欄位名）；訊息 MUST NOT 含別名鍵本身。

#### Scenario: 頂層別名取代正式鍵

- **WHEN** 本機有 1 筆 upstream，匯入（`format=json`）`{"upstream_list":[{"name":"x","proxyType":0}],"upstreamServerList":[]}`
- **THEN** `success:false`、`msg` 為 `exportStr.packUpstreamListInvalid` 填入 `upstreamList`；upstream 仍是原本那 1 筆。

#### Scenario: 正式鍵與別名並存

- **WHEN** 同上，檔案改為 `{"upstreamList":[{"name":"good","proxyType":0}],"upstream_list":[{"name":"evil","proxyType":0}],"upstreamServerList":[]}`
- **THEN** 同樣被拒。

#### Scenario: 元素裡的別名

- **WHEN** 匯入 `{"upstreamList":[{"name":"a","proxy_type":"abc"}],"upstreamServerList":[]}`
- **THEN** `msg` 指出 `upstreamList`、`1`、`proxyType`。
- **AND** 節點用 `max_fails: "80abc"` 時指出 `upstreamServerList`、`1`、`maxFails`。

#### Scenario: 同步接收端與本機目標共用檢查

- **WHEN** JUnit，`RemoteController.setAsycPack` 收到 `{"upstream_list":[]}`（接收端與本機目標共用這個方法）
- **THEN** `success:false`、`msg` 為 `exportStr.packUpstreamListInvalid` 填入 `upstreamList`，`ConfService.setAsycPack` 沒被呼叫。

#### Scenario: 本系統匯出的檔案照常匯入

- **WHEN** 匯入本系統匯出的檔案（`getAsycPack` → `JSONUtil.toJsonStr`，只有正式鍵名）
- **THEN** 匯入成功（`62-spa-export.spec.js` 照舊通過）。

### Requirement: 啟動時列出不合格的既有 upstream 資料

系統 MUST 在每次啟動時以同一套規則掃 Upstream、UpstreamServer 兩表，每一筆不合格的資料 MUST 寫一行 `logger.warn`，含 upstream 名稱、節點（`server:port`）、id 與欄位名；值 MUST 經「啟動檢查」的格式化規則，確保一筆一行；最後 MUST 寫一行 `Upstream data check: <N> invalid row(s)`。

#### Scenario: 列出 name 與 server 為 null 的資料

- **WHEN** JUnit，資料庫有 name 為 null 的 legacy upstream（id `u2`，`proxyType` 0）、`server` 為 null 的節點（id `s3`，`port` 80，父 upstream 為 `api`），執行 `UpstreamDataScan.run`
- **THEN** 回 2 行：`Invalid upstream data: upstream null (id=u2) field name; edit it on the Upstream page`、`Invalid upstream data: upstream "api" server null:80 (id=s3) field server; edit it on the Upstream page`。

#### Scenario: proxyType 為 null 或非 0／1

- **WHEN** JUnit，資料庫有 `proxyType` 為 null（id `u4`、name `old`）與 `proxyType` 為 2（id `u5`、name `x`）的 legacy upstream
- **THEN** 各回一行，欄位 `proxyType`（例：`Invalid upstream data: upstream "old" (id=u4) field proxyType; edit it on the Upstream page`）；`rawContent` 為 null 的 block 列不回任何行。

#### Scenario: 父 upstream 缺失與換行字元

- **WHEN** JUnit，節點的父 upstream 不存在
- **THEN** 該行寫 `upstream (missing)`。
- **AND** 父 upstream 存在但 name 為 null 時寫 `upstream null`。
- **AND** name 為 `"a\nb"`、id 為 `"u\n9"` 時，該行不含換行字元。

#### Scenario: 重跑結果相同

- **WHEN** JUnit，對同一份資料（只有第一個情境的 2 筆）呼叫 `UpstreamDataScan.report` 兩次，用捕捉日誌的 Logger
- **THEN** 兩次都寫這 2 行 `warn` 與 `Upstream data check: 2 invalid row(s)`。這只驗證掃描沒有一次性閘門、重跑結果相同，不代表驗過實際重啟。

#### Scenario: E2E 啟動資料合格

- **WHEN** E2E 伺服器啟動（資料都合格）
- **THEN** `tests/e2e/helpers.js` 存下的本次啟動 stdout 含 `Upstream data check: 0 invalid row(s)`、不含 `Invalid upstream data:`。

### Requirement: 啟動檢查只讀不改

系統 MUST 讓啟動檢查不修改任何資料、不改變 `buildConf` 的結果；檢查本身出錯時 MUST 只記錄一行警告，啟動照常完成。

#### Scenario: 掃描前後資料相同

- **WHEN** JUnit，資料庫有 `status` 為 `""` 與 name 為 null 的資料，執行 `UpstreamDataScan.run`
- **THEN** 執行前後，每一筆的每一個欄位都相同（`status` 仍為 `""`），`SqlHelper` 的寫入方法都沒有被呼叫。

#### Scenario: 檢查本身出錯

- **WHEN** JUnit，`findAll` 丟出 `RuntimeException("x\ny")` 的 `SqlHelper`，呼叫 `UpstreamDataScan.report`
- **THEN** 回 -1、不往外丟，只寫一行以 `Upstream data check failed: ` 開頭、不含換行的 `warn`（`InitConfig` 只呼叫 `report`，所以啟動照常）。

### Requirement: 新增字串三語同步

系統 MUST 讓三份 `messages*.properties` 都有 `exportStr.packUpstreamInvalid`、`exportStr.packUpstreamListInvalid`、`exportStr.packWriteFail`、`remoteStr.asycLocalFail`，值與「已決定的做法／i18n」的表相同。

#### Scenario: 四個鍵三語齊全

- **WHEN** 讀三份檔案
- **THEN** 四個鍵都存在；`messages_en_US.properties` 的四個值不含 CJK 字元；簡中與繁中的值用 `\uXXXX` 寫，解碼後與表相同；`I18nControllerTest.allLanguagesHaveSameKeys` 通過。

### Requirement: 匯入寫入失敗回報段落

系統 MUST 在 `export/dataImport` 呼叫 `ConfService.setAsycPack` 時，任何一段寫入向外拋出例外，`format=json` 都回 `success:false`、`msg` 為 `exportStr.packWriteFail`，`{0}` 為失敗段落的 AsycPack 欄位名；舊頁的回應形式見「舊匯入頁回呼帶失敗訊息」。已寫入的前段 MUST NOT 復原。`serverList` 段 pem／key 寫檔在內層自己吞掉的錯誤（`ConfService.java:2020-2031`，`E-602`）不在此列，照舊回成功。

#### Scenario: stream 段寫入失敗

- **WHEN** JUnit，`Stream` 的 `insertAll` 丟例外
- **THEN** `setAsycPack` 丟 `AsycPackWriteException`，`getSegment()` 為 `streamList`；`dataImport`（`format=json`）回 `success:false`，`msg` 等於 `exportStr.packWriteFail` 填入 `streamList`；Upstream 表已是包裡的資料、Template 表沒有被刪。

#### Scenario: 缺 paramList

- **WHEN** JUnit，匯入 `{"templateList":[]}`（沒有 `paramList`；替身的 `insertAll(null)` 照正式 `SqlHelper` 丟例外）
- **THEN** `msg` 指出 `paramList`。

### Requirement: 同步接收端寫入失敗回報段落

系統 MUST 讓 `/adminPage/remote/setAsycPack` 的寫入向外拋出例外時回 `success:false`、`msg` 為 `exportStr.packWriteFail`；pem／key 內層吞掉的錯誤不在此列。

#### Scenario: 接收端寫入 certList 失敗

- **WHEN** JUnit，`ConfService.setAsycPack` 丟 `AsycPackWriteException("certList", …)`，呼叫 `setAsycPack(json, "admin")`
- **THEN** 回 `success:false`，`msg` 等於 `exportStr.packWriteFail` 填入 `certList`。

### Requirement: 本機同步目標回報失敗

系統 MUST 讓 `remote/asyc` 的本機目標寫入被拒或失敗時，整體回 `success:false`，`msg` 以 `remoteStr.asycLocalFail`（`{0}` 為本機的錯誤訊息，經 `HtmlUtil.escape`）開頭；同一次的其他目標 MUST 照常處理，遠端也失敗時接上 `remoteStr.asycPartialFail` 那句；`obj.failed` MUST 只列遠端節點。

#### Scenario: 本機失敗、遠端照推

- **WHEN** JUnit，本機 `ConfService.setAsycPack` 丟 `AsycPackWriteException("streamList", …)`，目標為 `local` 與在線節點 A
- **THEN** A 收到 1 次推送；回應 `success:false`，`msg` 等於 `remoteStr.asycLocalFail` 填入「`exportStr.packWriteFail` 填入 `streamList`」的結果，`obj.failed` 為空陣列。

#### Scenario: 本機失敗加離線節點

- **WHEN** 同上，目標再加離線節點 C
- **THEN** `msg` 為上一句、一個半形空白、`remoteStr.asycPartialFail` 填入 C 的位址；`obj.failed` 只有 C。

#### Scenario: 本機寫入成功

- **WHEN** 本機寫入成功、只同步到 `local`
- **THEN** 照舊 `success:true`。

### Requirement: 同步失敗顯示接收端原因

系統 MUST 在主控端同步到遠端節點失敗時，若接收端回 HTTP 2xx、JSON 物件、`success` 不是布林 true、`msg` 是非空字串，將 `asycPartialFail` 裡該節點寫成 `ip:port (原因)`，原因 MUST 按 Unicode code point 取前 200 個，整段組好後 MUST 經 `HtmlUtil.escape` 一次；其他失敗 MUST 照舊只寫 `ip:port`。`obj.failed` 每筆的鍵 MUST 照舊是 `id`、`ip`、`port`、`descr`。

#### Scenario: 原因經 escape

- **WHEN** JUnit，節點 B 回 HTTP 200 `{"success":false,"msg":"<b>why</b>"}`
- **THEN** `msg` 含 `127.0.0.1:<B 的 port> (&lt;b&gt;why&lt;/b&gt;)`，不含 `<b>`。

#### Scenario: 原因按 code point 截斷

- **WHEN** JUnit，`msg` 的第 200 個 code point 是 U+1F600
- **THEN** 原因含完整的 U+1F600、不含第 201 個 code point 之後的字。

#### Scenario: 節點回 HTTP 500

- **WHEN** 節點 B 回 HTTP 500
- **THEN** `msg` 與現在相同（`RemoteControllerAsycReportTest.reportsFailedNodesOnly` 不改斷言照舊通過）。

#### Scenario: Vue 同步視窗顯示原因

- **WHEN** E2E，stub 節點的 `setAsycPack` 回 `{"success":false,"msg":"stub-reason"}`
- **THEN** Vue 同步視窗的錯誤 Alert 顯示 `<stub 位址> (stub-reason)`。

### Requirement: 舊匯入頁回呼帶失敗訊息

系統 MUST 讓舊頁（`dataImport` 不帶 `format`）被拒或寫入向外拋出例外時，回 `<script>window.parent.finisheUpload(<訊息>);</script>`，訊息 MUST 是 JS 字串常值且 `<` 換成 `\u003c`；舊匯出頁的 `finisheUpload(msg)` 有訊息時 MUST 以 `layer.alert` 顯示。成功時的回應 MUST 逐字不變。

#### Scenario: 舊頁上傳不合格檔案

- **WHEN** 超管以 multipart、不帶 `format` 上傳含 `port: "80abc"` 的檔案
- **THEN** `content-type` 為 `text/html;charset=utf-8`，內容符合 `<script>window.parent.finisheUpload("…upstreamServerList…port…");</script>`；資料不變。

#### Scenario: 訊息中的 script 結尾被跳脫

- **WHEN** JUnit，以注入的測試翻譯讓訊息含 `</script><b>`
- **THEN** 原始回應字串不含字面的 `</script><b>`，含跳脫後的 `\u003c/script>\u003cb>`（以原始字串比對，不經 JS 或 JSON 解碼）。

#### Scenario: 舊匯出頁顯示失敗訊息

- **WHEN** `?legacy=1` 舊頁選同一份檔案並確認
- **THEN** 出現 `layer.alert`，內容含 `upstreamServerList`，沒有 `exportStr.importSuccess` 的提示。

#### Scenario: 成功時回應不變

- **WHEN** `62-spa-export.spec.js` 的「legacy multipart import keeps the HTML iframe callback」上傳 `{}`
- **THEN** 內容 `trim()` 後仍是 `<script>window.parent.finisheUpload();</script>`。

### Requirement: 同步接收端拒絕無法解析的資料

系統 MUST 讓 `/adminPage/remote/setAsycPack` 的 `json` 為 null 或空白、`JSONUtil.parseObj` 解析不了（例如 `[]`），或 `toBean` 轉 `AsycPack` 時丟例外（upstream 以外的清單形狀不對）時，回 `success:false`、`msg` 為 `commonStr.errorInfo`，且 MUST NOT 寫入。「是不是 JSON 物件」以 hutool 能不能解析為準（見「三個入口的行為」）。

#### Scenario: json 為空字串

- **WHEN** 超管 POST `remote/setAsycPack`，`json` 為空字串
- **THEN** `success:false`、`msg` 為 `commonStr.errorInfo` 的翻譯。

#### Scenario: json 為空陣列

- **WHEN** `json` 為 `[]`
- **THEN** 同上。

#### Scenario: 其他清單形狀不對

- **WHEN** `json` 為 `{"basicList":"x"}`
- **THEN** 同上，本機 basic 不變。

### Requirement: 不再接受含不合格 upstream 的資料

系統 MUST NOT 再讓含不合格 upstream 資料（含 block 列與 legacy 列）的匯入檔與同步包寫入；這類資料 MUST 以拒絕結果回報，指出清單、筆數與欄位。

#### Scenario: 含注入 param 的舊備份被拒

- **WHEN** 以 `E-586` 之前的版本匯出、含 `"param":"backup;\n}\nserver {\n listen 9999;\n location / { return 200 x; }\n}\nupstream z {"` 節點的備份，匯入
- **THEN** `success:false`、欄位 `param`。

#### Scenario: 改成合格值後可匯入

- **WHEN** 把同一筆的 `param` 改成 `backup` 後再匯入
- **THEN** 匯入成功。
