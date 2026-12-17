- [Linear Spec E-590](https://linear.app/elf-express/issue/E-590)
- [Linear Plan E-610](https://linear.app/elf-express/issue/E-610)
- [Linear Plan E-611](https://linear.app/elf-express/issue/E-611)

## Why

`E-586` 只在四個 legacy 寫入入口檢查 upstream 的字串欄位，`E-581` 只在節點入口檢查數值欄位。設定資料匯入（`ExportController.dataImport`）與節點同步（接收端與本機目標，`RemoteController.setAsycPack`）經 `ConfService.setAsycPack` 寫入，不經這些入口，可把未檢查的 upstream 資料寫進資料庫，之後原樣進到 nginx.conf。`setAsycPack` 另外把所有例外吞掉，匯入與同步失敗時畫面仍顯示成功，管理員不知道資料只寫了一半。資料庫裡既有的不合格 upstream 資料沒有任何地方告訴管理員（Spec E-590「目標」）。

## What Changes

- 匯入檔與同步包裡只要有一筆 upstream 資料不合格，整包拒絕、什麼都不寫，並回報是哪一份清單的第幾筆、哪一個欄位（Plan E-610）。
- 寫入中途失敗時不再回成功，回報失敗在哪一段，並提醒之前的段落已寫入；不做交易回復（Plan E-610）。
- 主控端同步失敗時顯示接收端回來的原因；本機同步目標失敗時回報（Plan E-610）。
- 舊匯出頁的 `finisheUpload` 接受失敗訊息並顯示（Plan E-610）。
- 啟動時列出資料庫裡不合格的既有 upstream 資料，只寫日誌，不修改資料、不擋設定檔產生（Plan E-611）。
- 不做（Spec E-590「不做」）：輸出端檢查、交易回復、`setAsycPack` 寫入的其他實體的欄位驗證、匯入可寫任意檔案（`E-602`）、`E-612` 追蹤的三個缺口、跨筆檢查、不修改既有資料。

## Capabilities

### New Capabilities

- `config-import-integrity`：設定資料匯入、節點同步（接收端與本機目標）寫入前對 upstream 資料的檢查、寫入失敗的回報方式，以及啟動時對既有 upstream 資料的檢查。

### Modified Capabilities

無。現有 capability 不受影響。`config-data-export`（`E-576`）與 `remote-node-security`（`E-566`／`E-595`）的需求本單不改，故另開 capability（Spec E-590「影響的規格」）。

## Impact

- 後端：`UpstreamPackValidator`、`AsycPackWriteException`、`ConfService.setAsycPack`、`ExportController.dataImport`、`RemoteController`（`setAsycPack`、`asyc`、`pushAsycPack`）、`UpstreamDataScan`、`InitConfig.start()`。
- 舊前端：`static/js/adminPage/export/index.js`。Vue 前端不改。
- 其他：三份 `messages*.properties`、JUnit、`tests/e2e/`（含 `helpers.js` 存下本次啟動的伺服器輸出）。
- 成功回應的內容與格式不變。舊版（未升級）的節點照舊不檢查、一律回成功，所有受管節點都要升級（Spec E-590「發版說明」）。

## 追溯表

分類欄為 Linear Spec 驗收條件的原分類。本 change 為全新 capability，17 條全部以 `## ADDED Requirements` 記錄生效後的行為。

| 需求名稱 | Linear 原分類 | 舊行為 | 移除原因與遷移方式 | 對應的行為測試 | 負責的 Plan |
| --- | --- | --- | --- | --- | --- |
| 匯入前檢查 upstream 資料 | 新增 | 節點元素 `""`：舊行為（實測）`""` 被 hutool 轉成欄位全空的節點，`server`、`port` 為 null 照存進資料庫，畫面顯示匯入成功。upstream 元素 `[1]`：舊行為 `toBean` 丟 `ConvertException`，Vue 頁顯示 `commonStr.errorInfo`。`[[1]]`：舊行為（實測）轉成 name 為 null 的 upstream 照存，之後 `buildConf` 在 `:281` NPE | | `UpstreamPackValidatorTest`、`AsycPackBindingTest`、`ExportControllerTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 同步接收端檢查 upstream 資料 | 新增 | | | `UpstreamPackValidatorTest`、`RemoteControllerSetAsycPackGuardTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 本機同步目標檢查 upstream 資料 | 新增 | | | `RemoteControllerAsycReportTest`、`UpstreamPackValidatorTest` | E-610 |
| block 模式列依區塊規則檢查 | 新增 | | | `UpstreamPackValidatorTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 空值與必填欄位規則 | 新增 | | | `UpstreamPackValidatorTest`、`85-import-upstream-guard.spec.js` | E-610 |
| upstream 清單結構不完整時整包拒絕 | 新增 | 缺 `upstreamServerList`：舊行為 Upstream 表被換掉、UpstreamServer 表被清空，畫面顯示匯入成功。`"upstreamList":""`：舊行為（實測）hutool 把 `""` 轉成空清單，Upstream 表被清空。`"upstreamList":{"name":"a","proxyType":0}`：舊行為（實測）被轉成一筆 upstream | | `UpstreamPackValidatorTest`、`AsycPackBindingTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 只接受正式鍵名 | 新增 | `upstream_list`：舊行為（實測）被填進 `upstreamList`，Upstream 表被換掉。`upstreamList` 與 `upstream_list` 並存：舊行為（實測）後出現的 `upstream_list` 勝出，寫入的是 `evil`。`proxy_type`：舊行為（實測）`proxy_type` 被填進 `proxyType` 成為 null，寫入時補 0，原始值檢查被繞過 | | `UpstreamPackValidatorTest`、`AsycPackBindingTest`、`RemoteControllerSetAsycPackGuardTest`、`ExportControllerTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 啟動時列出不合格的既有 upstream 資料 | 新增 | | | `UpstreamDataScanTest`、`86-upstream-data-scan.spec.js` | E-611 |
| 啟動檢查只讀不改 | 新增 | | | `UpstreamDataScanTest` | E-611 |
| 新增字串三語同步 | 新增 | | | `I18nControllerTest.allLanguagesHaveSameKeys`（Spec 附件 A 條列的既有測試；任務書的測試清單沒有直接對應此條的項目） | E-610 |
| 匯入寫入失敗回報段落 | 修改 | 例外被 `ConfService.java:2086-2088` 吞掉，一律回成功 | | `ConfServiceAsycPackWriteTest`、`ExportControllerTest` | E-610 |
| 同步接收端寫入失敗回報段落 | 修改 | 一律 `renderSuccess()` | | `RemoteControllerSetAsycPackGuardTest` | E-610 |
| 本機同步目標回報失敗 | 修改 | 本機目標一定成功（`RemoteControllerAsycReportTest.localTargetAlwaysSucceeds`） | | `RemoteControllerAsycReportTest` | E-610 |
| 同步失敗顯示接收端原因 | 修改 | 一律只寫 `ip:port`，接收端的 `msg` 被丟掉 | | `RemoteControllerAsycReportTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 舊匯入頁回呼帶失敗訊息 | 修改 | 一律回 `finisheUpload()`，畫面顯示「匯入成功」 | | `ExportControllerTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 同步接收端拒絕無法解析的資料 | 修改 | `""`、空白、`[]` 由 `parseObj` 丟 `JSONException`，`{"basicList":"x"}` 由 `toBean` 丟 `ConvertException`，都未經處理就拋出 controller、沒有寫入，回應是框架對未處理例外的預設回應（內容沒有實測） | | `RemoteControllerSetAsycPackGuardTest`、`85-import-upstream-guard.spec.js` | E-610 |
| 不再接受含不合格 upstream 的資料 | 移除 | 匯入成功，下次產生設定檔時 http 區塊多出監聽 9999 的 server 區塊（推測，沒跑 NgxDumper） | 原因：`E-581`、`E-586` 只在四個 legacy 入口檢查 upstream 欄位，匯入與同步是另外可以不經欄位檢查、把 upstream 欄位原樣寫進資料庫的路徑（`E-612` 列的 `saveBlock` 等缺口另案處理）。block 列的區塊原文仍可寫任意 upstream 區塊內的指令，本單只擋結構問題（見「不做」）。遷移方式：依錯誤訊息指出的清單、筆數與欄位修改匯入檔後再匯入；節點同步則到來源端的負載均衡頁修改該筆後再同步 | `UpstreamPackValidatorTest`、`ExportControllerTest`、`85-import-upstream-guard.spec.js` | E-610 |
