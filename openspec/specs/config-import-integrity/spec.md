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

### Requirement: 目錄內的站台憑證照原路徑寫

`serverList` 每筆的 `pem`、`key` 各自判斷：內容（`pemStr`、`keyStr`）不空白、路徑在固定目錄內時，系統 MUST 照原路徑寫檔，資料庫存原路徑；不在時照「匯入不寫目錄外的站台憑證」改存。路徑或內容空白時不寫檔、不改存。照原路徑寫時，檔案寫到正規化後的路徑（`\` 換成 `/`、轉成絕對路徑並正規化），資料庫照存匯入檔的原值。

固定目錄是 `<home>/cert/`、`<home>/.acme.sh/`、`<home>/importCert/`。「在固定目錄內」須符合全部條件：

- `\` 換成 `/`、轉成絕對路徑並正規化後，在固定目錄底下且不是目錄本身；解析失敗算不在。
- 不含控制字元（`\u0000`–`\u001F`、`\u007F`）、空白字元（`\s`）與 `?`、`<`、`>`、`|`、`"`、`#`、`&`、`;`、`'`、`` ` ``、`{`、`}`、`$`。
- 目標檔與固定目錄以下各層已存在的目錄都不是符號連結（固定目錄本身與上層不檢查）。

#### Scenario: cert 目錄內的憑證

- **WHEN** 匯入檔 `serverList` 某筆 `pem` 為 `<home>/cert/a.pem`、`pemStr` 為 `x`
- **THEN** `<home>/cert/a.pem` 內容為 `x`；資料庫存 `<home>/cert/a.pem`。

#### Scenario: ACME 萬用字元憑證目錄

- **WHEN** 在 Linux 上，`pem` 為 `<home>/.acme.sh/*.example.com_ecc/fullchain.cer`、`pemStr` 不空白
- **THEN** 照原路徑寫。

#### Scenario: 路徑含 nginx 設定檔會刪掉的字元

- **WHEN** `pem` 為 `<home>/cert/a b.pem`、id `1001`、`pemStr` 為 `x`
- **THEN** 不算目錄內，改存到 `<home>/importCert/1001.pem`；`<home>/cert/a b.pem`、`<home>/cert/ab.pem` 都不存在；資料庫存新路徑 `<home>/importCert/1001.pem`。
- **AND** `pem` 改為 `<home>/cert/a&b.pem` 時，同樣改存到 `<home>/importCert/1001.pem`；`<home>/cert/a&b.pem`、`<home>/cert/ab.pem` 都不存在；資料庫存新路徑 `<home>/importCert/1001.pem`。

### Requirement: 改存的檔不被同一包的 certZip 刪掉

系統 MUST 在同一包同時帶需要改存的站台與 `certZip` 時，讓改存的檔在匯入結束後仍在。

#### Scenario: 同一包帶改存站台與 certZip

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`，同一包另帶 `certZip`
- **THEN** 匯入成功後 `<home>/importCert/1001.pem` 仍在、內容為 `x`。

### Requirement: 改存目標是符號連結時不寫入

需要改存的站台，其 `<home>/importCert/<server id>.pem`（或 `.key`）已存在而且是符號連結時，系統 MUST NOT 寫到連結指向的位置，也 MUST NOT 刪除該連結；該檔單筆寫入失敗、不往外丟例外，匯入照常完成，資料庫存新路徑。

#### Scenario: 改存目標事先是連結

- **WHEN** JUnit，暫存 home，`<home>/importCert/1001.pem` 事先是指向 `<tmp>/t.pem`（內容 `old`）的連結；匯入 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`
- **THEN** 沒有丟例外；`<tmp>/t.pem` 內容仍是 `old`；連結仍在；`insertAll` 收到的 `pem` 為 `<home>/importCert/1001.pem`；`/etc/cron.d/e602` 不存在。

### Requirement: 需要改存的站台 id 不合格時整包拒絕

需要改存的那一筆 `id` 不符合 `^[0-9A-Za-z_-]{1,64}$` 時，系統 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packFileInvalid`，指出 `serverList`、第幾筆（從 1 起算）、`id`。不需要改存的站台，檔案路徑檢查照舊不看 `id`；`id` 不是空白又不符格式時，改由「匯入前檢查 server 與 location 資料」拒絕，回 `[serverList, 筆, id]`。

#### Scenario: 需要改存的站台 id 含路徑字元

- **WHEN** 本機有 1 筆 basic；匯入檔 `serverList` 第 2 筆 id `../1`、`pem` 為 `/tmp/a.pem`、`pemStr` 為 `x`，`locationList` 為 `[]`
- **THEN** `success:false`、`msg` 指出 `serverList`、`2`、`id`；本機 basic 仍是 1 筆；`/tmp/a.pem` 與 `<home>/importCert/` 底下都沒有新檔。

#### Scenario: 不需要改存時不檢查 id

- **WHEN** 匯入檔 `serverList` 第 2 筆 id `../1`、`pem` 為 `/tmp/a.pem`、`pemStr` 為空字串（不需要改存），`locationList` 為 `[]`
- **THEN** 被拒 `[serverList, 2, id]`，再拿掉該筆的 `id` 則匯入成功。

### Requirement: 密碼名稱不合格時整包拒絕

`passwordList` 某筆 `name` 為 null、空字串、含 `..`、`/`、`\`，或含 `` [\s?<>|"#&;'`] `` 任一字元時，系統 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packFileInvalid`，指出 `passwordList`、第幾筆（從 1 起算）、`name`。同一包的 `serverList` 與 `passwordList` 都不合格時，MUST 先報 `serverList`。

#### Scenario: 名稱含上層目錄

- **WHEN** 本機有 1 筆 basic；匯入檔 `passwordList` 第 1 筆 `name` 為 `../x`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；本機 basic 仍是 1 筆。

#### Scenario: 名稱含空白

- **WHEN** 本機有 1 筆 basic；匯入檔 `passwordList` 第 1 筆 `name` 為 `a b`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；本機 basic 仍是 1 筆。

#### Scenario: 站台與密碼都不合格時先報站台

- **WHEN** `serverList` 第 2 筆需要改存且 id 不合格，`passwordList` 第 1 筆 `name` 也不合格
- **THEN** `msg` 指出 `serverList`、`2`、`id`。

### Requirement: 密碼檔目標是符號連結時整包拒絕

`passwordList` 某筆 `pathStr` 不空白，而 `<home>/password/<name>` 已存在而且是符號連結時，系統 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packFileInvalid`，指出 `passwordList`、第幾筆（從 1 起算）、`name`；連結指向的檔 MUST 不變。

#### Scenario: 密碼檔位置是連結

- **WHEN** JUnit，暫存 home，`<home>/password/u1` 是指向 `<tmp>/t`（內容 `old`）的連結；匯入檔 `passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為 `u1:abc`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；`setAsycPack` 沒有被呼叫；`<tmp>/t` 內容仍是 `old`。

#### Scenario: 密碼內容為空時不檢查連結

- **WHEN** `<home>/password/u1` 是指向 `<tmp>/t`（內容 `old`）的連結；匯入檔 `passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為空字串
- **THEN** 匯入成功；`<tmp>/t` 內容仍是 `old`。

### Requirement: 同步接收端與本機目標同樣檢查

系統 MUST 讓 `/adminPage/remote/setAsycPack` 與 `remote/asyc` 的本機目標，對「需要改存的站台 id 不合格時整包拒絕」「密碼名稱不合格時整包拒絕」兩條的不合格包同樣整包拒絕；寫入時 MUST 同樣改存站台憑證、重算密碼路徑。

#### Scenario: 接收端收到不合格的密碼名稱

- **WHEN** 本機有 1 筆 basic，超管 POST `remote/setAsycPack`，`json` 的 `passwordList` 第 1 筆 `name` 為 `../x`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；本機 basic 仍是 1 筆。

#### Scenario: 本機目標收到不合格的密碼名稱

- **WHEN** JUnit，執行 `asyc(<來源>, {"local"}, {"password"})`，來源回傳的包 `passwordList` 第 1 筆 `name` 為 `../x`
- **THEN** 本機 `ConfService.setAsycPack` 沒有被呼叫；回應 `success:false`，`msg` 含 `remoteStr.asycLocalFail` 包住的 `exportStr.packFileInvalid`。

#### Scenario: 接收端改存目錄外的站台憑證

- **WHEN** 超管 POST `remote/setAsycPack`，`json` 的 `serverList` 第 1 筆 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`
- **THEN** 成功；`<home>/importCert/1001.pem` 內容為 `x`；`/etc/cron.d/e602` 不存在。

### Requirement: setAsycPack 本身不寫目錄外的檔

不經匯入與同步兩個入口、直接呼叫 `ConfService.setAsycPack` 時，密碼 `name` 不合格、密碼檔目標是符號連結（`pathStr` 不空白），或需要改存的站台 id 不合格，系統 MUST 丟 `AsycPackWriteException`，密碼的段落為 `passwordList`、站台的段落為 `serverList`；固定目錄外 MUST NOT 有新檔。

#### Scenario: 直接呼叫時名稱含上層目錄

- **WHEN** JUnit，暫存 home，`passwordList` 第 1 筆 `name` 為 `../x`、`pathStr` 為 `x`，直接呼叫 `setAsycPack`
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `passwordList`；`<home>/x`（`<home>/password/../x` 正規化後的位置）不存在；`<home>/password/` 底下與暫存 home 的上層目錄都沒有新增檔案。

#### Scenario: 直接呼叫時密碼檔位置是連結

- **WHEN** JUnit，暫存 home，`<home>/password/u1` 是指向 `<tmp>/t`（內容 `old`）的連結，`passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為 `u1:abc`，直接呼叫 `setAsycPack`
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `passwordList`；`<tmp>/t` 內容仍是 `old`。

### Requirement: 壓縮檔項目不寫到目錄外

`acmeZip`、`certZip` 內含名稱帶 `../` 或絕對路徑的項目時，系統 MUST NOT 寫到 `<home>/.acme.sh/`、`<home>/cert/` 以外；匯入 MUST 回 `exportStr.packWriteFail`，段落為 `acmeZip` 或 `certZip`。

#### Scenario: certZip 含上層目錄項目

- **WHEN** JUnit，暫存 home，`certZip` 為含項目 `../evil.txt` 的 zip 的 Base64
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `certZip`；`<home>/evil.txt` 不存在。

#### Scenario: acmeZip 含上層目錄項目

- **WHEN** JUnit，暫存 home，`acmeZip` 為含項目 `../evil.txt` 的 zip 的 Base64
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `acmeZip`；`<home>/evil.txt` 不存在。

### Requirement: 新增字串三語同步（packFileInvalid）

系統 MUST 讓三份 `messages*.properties` 都有 `exportStr.packFileInvalid`，值如下：

- `messages_zh_TW.properties`：`檔案路徑資料不合格，已整包拒絕，沒有寫入任何資料：{0} 第 {1} 筆，欄位 {2}`
- `messages.properties`（簡中）：`文件路径数据不合格，已整包拒绝，没有写入任何数据：{0} 第 {1} 笔，字段 {2}`
- `messages_en_US.properties`：`Invalid file path data. The whole package was rejected and nothing was written: {0} item {1}, field {2}`

#### Scenario: packFileInvalid 三語齊全

- **WHEN** 讀三份檔案
- **THEN** 鍵都存在；en_US 的值不含 CJK 字元；簡中與繁中用 `\uXXXX` 寫，解碼後與上列的值相同；`I18nControllerTest.allLanguagesHaveSameKeys` 通過。

### Requirement: 相對路徑的 home 也照固定目錄判斷

`home` 是相對路徑時，系統 MUST 把匯入檔的 `pem`／`key` 解析成絕對路徑後再判斷：在固定目錄內就照原路徑寫、資料庫存原值、不改存；不在固定目錄內的照舊改存，資料庫存 `homeConfig.home` 開頭的新路徑。密碼檔的符號連結檢查與寫檔 MUST 用同一個解析後的路徑。

相對路徑與固定目錄都用 hutool `FileUtil.getAbsolutePath(<字串>)` 的結果再正規化，與程式其他地方讀寫同一個路徑字串時的位置相同；`java -jar` 執行時等於以工作目錄解析。

#### Scenario: 相對 home 內的憑證不改存

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`；`serverList` 第 1 筆 id `1001`、`pem` 為 `<rel>/cert/a.pem`、`pemStr` 為 `x`
- **THEN** `FileUtil.file("<rel>/cert/a.pem")` 內容為 `x`；`insertAll` 收到的 `pem` 為 `<rel>/cert/a.pem`；`FileUtil.file("<rel>/importCert/1001.pem")` 不存在。

#### Scenario: 相對 home 外的憑證改存

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`；`serverList` 第 1 筆 id `1001`、`pem` 為暫存目錄外的絕對路徑 `<out>/e602.pem`、`pemStr` 為 `x`
- **THEN** `FileUtil.file("<rel>/importCert/1001.pem")` 內容為 `x`；`<out>/e602.pem` 不存在；`insertAll` 收到的 `pem` 為 `<rel>/importCert/1001.pem`。

#### Scenario: 相對路徑跳出固定目錄時改存

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`；`serverList` 第 1 筆 id `1001`、`pem` 為 `<rel>/cert/../a.pem`、`pemStr` 為 `x`
- **THEN** `FileUtil.file("<rel>/importCert/1001.pem")` 內容為 `x`；`insertAll` 收到的 `pem` 為 `<rel>/importCert/1001.pem`；`FileUtil.file("<rel>/a.pem")` 不存在。

#### Scenario: 相對 home 下密碼檔位置是連結

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`，`FileUtil.file("<rel>/password/u1")` 是指向 `<out>/t`（內容 `old`）的連結；`passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為 `u1:abc`
- **THEN** 整包檢查回 `passwordList`、`1`、`name`；`<out>/t` 內容仍是 `old`。

### Requirement: 匯入不寫目錄外的站台憑證

`export/dataImport` 收到 `serverList` 某筆 `pem` 或 `key` 不在固定目錄內（判斷見「目錄內的站台憑證照原路徑寫」）、內容不空白時，系統 MUST 把內容寫到 `<home>/importCert/<server id>.pem`（或 `.key`），資料庫裡該筆的 `pem`（或 `key`）存成新路徑；原路徑 MUST NOT 被建立或覆蓋。

#### Scenario: 指到主機其他位置的憑證

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`
- **THEN** 匯入成功；`<home>/importCert/1001.pem` 內容為 `x`；`/etc/cron.d/e602` 不存在；資料庫該筆 `pem` 為 `<home>/importCert/1001.pem`。

#### Scenario: 以上層目錄跳出固定目錄

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `<home>/cert/../../e602.pem`、`pemStr` 為 `x`
- **THEN** 匯入成功；改存到 `<home>/importCert/1001.pem`、內容為 `x`；`<home>/cert/../../e602.pem` 不存在；資料庫該筆 `pem` 為 `<home>/importCert/1001.pem`。

#### Scenario: 另一台主機的資料目錄

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為另一台主機的 `/home/a/nginxWebUI/cert/x.pem`、`pemStr` 為 `x`
- **THEN** 改存到 `<home>/importCert/1001.pem`；資料庫該筆 `pem` 存新路徑 `<home>/importCert/1001.pem`。

#### Scenario: 固定目錄內的符號連結

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `<home>/cert/l.pem`、`pemStr` 為 `x`，而 `l.pem` 是指向 `<tmp>/t.pem`（內容 `old`）的符號連結
- **THEN** 改存到 `<home>/importCert/1001.pem`、內容為 `x`；`<tmp>/t.pem` 內容仍是 `old`；資料庫該筆 `pem` 為 `<home>/importCert/1001.pem`。

### Requirement: 密碼檔一律存在

系統 MUST 在匯入時不採用 `passwordList` 的 `path`，以 `<home>/password/<name>` 寫檔並存進資料庫。`pathStr` 空白時不寫檔，資料庫仍存 `<home>/password/<name>`。

#### Scenario: 匯入檔指定系統檔案

- **WHEN** `passwordList` 第 1 筆 `name` 為 `u1`、`path` 為 `/root/.ssh/authorized_keys`、`pathStr` 為 `u1:abc`
- **THEN** 匯入成功；`<home>/password/u1` 內容為 `u1:abc`；`/root/.ssh/authorized_keys` 未被改動；資料庫該筆 `path` 為 `<home>/password/u1`。

#### Scenario: 匯入檔指定不存在的位置

- **WHEN** `passwordList` 某筆 `name` 為 `u1`、`path` 為 `/tmp/e602-old`、`pathStr` 為 `u1:abc`
- **THEN** `/tmp/e602-old` 不存在；`<home>/password/u1` 內容為 `u1:abc`。

#### Scenario: 密碼內容為空

- **WHEN** `passwordList` 某筆 `name` 為 `u1`、`path` 為 `/tmp/e602-old`、`pathStr` 為空
- **THEN** 不寫檔；資料庫該筆 `path` 仍為 `<home>/password/u1`。

### Requirement: 不再接受密碼名稱不合格的匯入檔與同步包

`passwordList` 有一筆 `name` 不合格（見「密碼名稱不合格時整包拒絕」）的匯入檔與同步包，系統 MUST NOT 再寫入；MUST 以拒絕結果回報，指出 `passwordList`、第幾筆、`name`。

#### Scenario: 名稱不合格的舊備份被拒

- **WHEN** 以尚未檢查密碼名稱的舊版本匯出、`passwordList` 第 1 筆 `name` 為 `../x` 的備份，匯入
- **THEN** `success:false`，`msg` 指出 `passwordList`、`1`、`name`。

#### Scenario: 改成合格名稱後可匯入

- **WHEN** 把該備份 `passwordList` 第 1 筆的 `name` 由 `../x` 改成 `x` 後再匯入
- **THEN** 匯入成功，`<home>/password/x` 存在。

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
