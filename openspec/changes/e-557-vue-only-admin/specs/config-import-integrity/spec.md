## MODIFIED Requirements

### Requirement: 匯入前檢查 upstream 資料

系統 MUST 讓 `export/dataImport` 只接受 `format=json`；不帶或不是 `json` 時回 JSON `success:false`、不寫入任何資料、沒有 `<script>` 回呼。`format=json` 時 MUST 在寫入任何資料之前，依「逐欄規則」檢查 `upstreamList`、`upstreamServerList`；任一筆不合格就 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packUpstreamInvalid`，指出清單名、第幾筆（從 1 起算）、欄位名。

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

#### Scenario: 不帶 format=json

- **WHEN** 本機有 1 筆 basic，超管不帶 `format` POST `dataImport`，檔案為 `{"basicList":[]}`
- **THEN** 回應是 JSON，`success:false`，不含 `finisheUpload`，basic 仍是 1 筆。

### Requirement: 匯入寫入失敗回報段落

系統 MUST 在 `export/dataImport` 呼叫 `ConfService.setAsycPack` 時，任何一段寫入向外拋出例外，`format=json` 都回 `success:false`、`msg` 為 `exportStr.packWriteFail`，`{0}` 為失敗段落的 AsycPack 欄位名。已寫入的前段 MUST NOT 復原。`serverList` 段 pem／key 寫檔在內層自己吞掉的錯誤（`ConfService.java:2020-2031`，`E-602`）不在此列，照舊回成功。

#### Scenario: stream 段寫入失敗

- **WHEN** JUnit，`Stream` 的 `insertAll` 丟例外
- **THEN** `setAsycPack` 丟 `AsycPackWriteException`，`getSegment()` 為 `streamList`；`dataImport`（`format=json`）回 `success:false`，`msg` 等於 `exportStr.packWriteFail` 填入 `streamList`；Upstream 表已是包裡的資料、Template 表沒有被刪。

#### Scenario: 缺 paramList

- **WHEN** JUnit，匯入 `{"templateList":[]}`（沒有 `paramList`；替身的 `insertAll(null)` 照正式 `SqlHelper` 丟例外）
- **THEN** `msg` 指出 `paramList`。

## REMOVED Requirements

### Requirement: 舊匯入頁回呼帶失敗訊息

**Reason**: 這個回應只給舊匯出頁的 iframe 用，舊頁與這個後端分支一起刪。

**Migration**: 匯入一律帶 `format=json`，結果看 JSON 的 `success` 與 `msg`。
