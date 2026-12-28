## Purpose

記錄負載均衡、stream、基礎參數、參數模板四頁的寫入權限與唯讀呈現：四頁的寫入只有超管能做，受限帳號只能看，參數模板另有唯讀檢視；頁面、後台端點、API 與遠端模式的結果一致。

## Requirements

### Requirement: 受限帳號仍可檢視

四頁的網址與讀取端點 MUST 對受限帳號照常回應：四頁的 `pageData`、`detail`；`upstream/parseBlock`、`blockPreview`、`getDescr`；`stream/parseBlock`、`previewBlock`；`template/allowedDefs`、`getTemplate`；`main/preview`；`/api/upstream/getPage`、`getServerByUpstreamId`；`/api/basic/getBasic`、`getStream`；`/api/param/getList`。`previewBlock`、`main/preview` 在 CrowdSec 啟用時會寫 bouncer 設定檔，仍算讀取。

#### Scenario: 受限帳號開四頁

- **WHEN** 受限帳號 GET `/adminPage/upstream`、`/adminPage/stream`、`/adminPage/basic`、`/adminPage/template`，各再加 `?legacy=1` 送一次
- **THEN** 8 次都回 HTTP 200 的 HTML，內容都有 `id="app"`。

#### Scenario: 受限帳號與超管讀到相同的內容

- **WHEN** 受限帳號與超管以相同頁碼、搜尋、`limit` 呼叫四個 `pageData`，並呼叫 `getTemplate`、`allowedDefs`、`upstream/detail`
- **THEN** 四個 `pageData` 的列與順序相同；`getTemplate`、`allowedDefs`、`upstream/detail` 與超管相同結構。
