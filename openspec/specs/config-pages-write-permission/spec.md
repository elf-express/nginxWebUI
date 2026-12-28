# config-pages-write-permission Specification

## Purpose

記錄負載均衡、stream、基礎參數、參數模板四頁的寫入權限與唯讀呈現：四頁的寫入只有超管能做，受限帳號只能看，參數模板另有唯讀檢視；頁面、後台端點、API 與遠端模式的結果一致。

## Requirements

### Requirement: 受限帳號不能寫入四頁

受限帳號（`Admin.type=1`）呼叫負載均衡、stream、基礎參數、參數模板四頁的 20 個後台寫入端點時 MUST 都得到「401 那組回應」，資料不變。「401 那組回應」＝HTTP 200、`{success:false, status:"401", msg:<loginStr.notPermission>}`。後台寫入都帶合法 CSRF。`upstreamStatus`、`upstreamOver` 收進清單，controller 原檢查保留。

#### Scenario: 受限帳號逐一呼叫 20 個端點

- **WHEN** 有起始資料，設定 `mail=a@b.c`；受限帳號逐一 POST 這 20 個端點：
  - `/adminPage/upstream/addOver`
  - `/adminPage/upstream/saveBlock`
  - `/adminPage/upstream/del`
  - `/adminPage/upstream/setMonitor`
  - `/adminPage/upstream/setOrder`
  - `/adminPage/upstream/editDescr`
  - `/adminPage/upstream/upstreamStatus`
  - `/adminPage/upstream/upstreamOver`
  - `/adminPage/stream/addOver`
  - `/adminPage/stream/saveBlock`
  - `/adminPage/stream/addTemplate`
  - `/adminPage/stream/del`
  - `/adminPage/stream/setOrder`
  - `/adminPage/stream/addGiudeOver`
  - `/adminPage/basic/addOver`
  - `/adminPage/basic/setOrder`
  - `/adminPage/basic/del`
  - `/adminPage/basic/setModuleEnable`
  - `/adminPage/template/addOver`
  - `/adminPage/template/del`
- **THEN** 都是 401 那組回應，超管重讀與送出前相同，`upstreamStatus` 的回應不含 `a@b.c`。

#### Scenario: 路徑大小寫混用或結尾加斜線

- **WHEN** 受限帳號把路徑改成大小寫混用、結尾加 `/` 再送
- **THEN** 都是 401 那組回應。

#### Scenario: 超管新增四類資料

- **WHEN** 超管不帶 `id` 呼叫四個 `addOver`
- **THEN** 成功，四類各多 1 筆。

#### Scenario: 排序被拒後超管照常排序

- **WHEN** 受限帳號的三條 `setOrder` 被拒、順序不變後，超管以同 `id`、`count` 送
- **THEN** 兩筆都交換。

### Requirement: 受限帳號的 API token 不能寫入

受限帳號（已開 API）的 token 呼叫負載均衡、基礎參數、stream、額外參數的 9 個寫入 API 時 MUST 得到 401 那組回應：HTTP 200、`{success:false, status:"401", msg:<loginStr.notPermission>}`。

#### Scenario: 受限帳號的 token 逐一呼叫 9 個寫入 API

- **WHEN** 受限帳號（已開 API）的 token 逐一呼叫這 9 個 API：
  - `/api/upstream/insertOrUpdate`
  - `/api/upstream/delete`
  - `/api/upstream/insertOrUpdateServer`
  - `/api/basic/insertOrUpdateBasic`
  - `/api/basic/delBasic`
  - `/api/basic/insertOrUpdateStream`
  - `/api/basic/delStream`
  - `/api/param/insertOrUpdate`
  - `/api/param/del`
- **THEN** 都是 401 那組回應（不是 `apiStr.wrongToken`），資料不變。

#### Scenario: 受限帳號的 token 仍可讀取

- **WHEN** 負載均衡 `U1` 有參數 `P1` 與兩個子節點；同一個 token 呼叫 `getPage`、`getBasic`、`getStream`、`getList`（`upstreamId=U1`）、`getServerByUpstreamId`
- **THEN** 成功，有 `P1` 與兩個子節點。

#### Scenario: 超管的 token 照常寫入

- **WHEN** 超管的 token 以 `/api/upstream/insertOrUpdate` 改 `U1` 的名稱
- **THEN** 成功。

#### Scenario: 停用 API 或無效的 token

- **WHEN** 帳號被改成 `api:'false'` 後的舊 token、或無效 token，呼叫 `getBasic`、`insertOrUpdateBasic`
- **THEN** 回 `apiStr.wrongToken`（既有）。

### Requirement: 受限帳號仍可檢視

四頁的網址與讀取端點 MUST 對受限帳號照常回應：四頁的 `pageData`、`detail`；`upstream/parseBlock`、`blockPreview`、`getDescr`；`stream/parseBlock`、`previewBlock`；`template/allowedDefs`、`getTemplate`；`main/preview`；`/api/upstream/getPage`、`getServerByUpstreamId`；`/api/basic/getBasic`、`getStream`；`/api/param/getList`。`previewBlock`、`main/preview` 在 CrowdSec 啟用時會寫 bouncer 設定檔，仍算讀取。

#### Scenario: 受限帳號開四頁

- **WHEN** 受限帳號 GET `/adminPage/upstream`、`/adminPage/stream`、`/adminPage/basic`、`/adminPage/template`，各再加 `?legacy=1` 送一次
- **THEN** 8 次都回 HTTP 200 的 HTML，內容都有 `id="app"`。

#### Scenario: 受限帳號與超管讀到相同的內容

- **WHEN** 受限帳號與超管以相同頁碼、搜尋、`limit` 呼叫四個 `pageData`，並呼叫 `getTemplate`、`allowedDefs`、`upstream/detail`
- **THEN** 四個 `pageData` 的列與順序相同；`getTemplate`、`allowedDefs`、`upstream/detail` 與超管相同結構。

### Requirement: 遠端模式在主控端擋下

主控端登入受限帳號時，本規格寫入清單內的請求 MUST 在轉發前被拒；受限 `creditKey` 直接到含本規格清單的節點時 MUST 由節點過濾器拒絕。401 那組回應＝HTTP 200、`{success:false, status:"401", msg:<loginStr.notPermission>}`。

#### Scenario: 遠端模式下受限帳號的寫入不轉發

- **WHEN** 遠端模式、session 是受限帳號，呼叫 `upstream/addOver`、`stream/saveBlock`、`basic/setModuleEnable`、`template/del`、`upstreamOver`；另以 session 是超管呼叫 `upstream/addOver`
- **THEN** 受限帳號都得到 401 那組回應，對節點 0 次；超管的 `upstream/addOver` 照常轉發。

#### Scenario: 節點依 creditKey 所屬帳號判斷

- **WHEN** 沒有 session 與 `token`，`creditKey` 屬受限帳號，呼叫 `upstream/addOver`、`upstreamStatus`、`upstreamOver`；另以屬超管的 `creditKey` 呼叫
- **THEN** 屬受限帳號的都得到 401 那組回應；屬超管的進 controller。

### Requirement: Vue 四頁對受限帳號唯讀

負載均衡、stream、基礎參數、參數模板四個 Vue 頁 MUST 只在本機角色（`protectionCert/role`）回布林 `superAdmin === true` 時可寫，其餘都唯讀。頁面資料不等角色；角色失敗不提示錯誤、不重試。等待、受限或角色無效時，「受限帳號與超管開四頁」表中「不在」的 0 個、「照常可用」可用、開關停用，操作欄保留。只供寫入的視窗（編輯、區塊編輯、精靈、選模板、描述、監控設定）確認超管前與唯讀時不掛載（`open=false` 不算）。提示（`spaStr.readOnlyConfigPages`）MUST 只在資料成功、角色有結果且不可寫時出現 1 個，放清單（模板頁是分組）之前，基礎參數頁放麵包屑下方。超管照原有條件、沒有提示。

#### Scenario: 等待角色

- **WHEN** 資料已回、角色未回；負載均衡的 `upstreamMonitor` true，`legacy`（`monitor:0`）與 `block` 各一列，`pageData.superAdmin` true；基礎參數的 `isLinux` true，兩模組在 `modulesOnDisk`
- **THEN** 寫入控制項 0、沒有提示；負載均衡的寄信開關停用、點了不送、沒有監控按鈕；基礎參數的模組開關停用、點了不送。

#### Scenario: 等待後角色回 false

- **WHEN** 接上，角色回 `false`
- **THEN** 其餘不變，1 個提示。

#### Scenario: 等待後角色回 true

- **WHEN** 從掛載起記錄，角色回 `true`；點 `legacy` 列的寄信開關、點 `ngx_stream_module.so` 的模組開關
- **THEN** 寫入入口照原有條件出現，沒有 `tpl-view`，提示從未出現；`setMonitor`（該列 id、`monitor:1`）1 次；`setModuleEnable`（`enable:1`）1 次，只有它變開。

#### Scenario: 角色失敗或格式不符

- **WHEN** 角色失敗、沒有 `obj`、`{}`、`superAdmin` 為 `null`、`"true"`、`1`
- **THEN** `loadRole()` 正常結束，同受限、1 個提示、沒有錯誤通知、角色請求 1 次。

#### Scenario: 角色先回、資料未回

- **WHEN** 角色先回 `false`、資料未回，之後回空清單；另一次角色先回 `true`
- **THEN** 角色 `false` 時先沒有提示，回空清單後 1 個；角色 `true` 時照原載入畫面，提示從未出現。

#### Scenario: 資料第一次失敗後重新載入

- **WHEN** 角色 `false`、`pageData` 第一次失敗，再重新載入成功；另以角色 `true` 重做
- **THEN** 第一次是原失敗畫面、沒有提示；重新載入成功後 1 個提示（角色 `true` 時 0 個），`pageData` 2 次、角色 1 次。

#### Scenario: 角色請求只送一次

- **WHEN** 搜尋、換頁；連續 `loadRole()` 兩次；`fetchCanWrite` 丟例外
- **THEN** 角色請求仍 1 次；兩次 `loadRole()` 得同一個 Promise；`fetchCanWrite` 丟例外仍正常結束、唯讀。

#### Scenario: 受限帳號與超管開四頁

- **WHEN** 真頁，四頁各 2 筆（負載均衡 1 筆有描述）；受限帳號開四頁，再由超管開四頁
- **THEN** 受限帳號：下表「不在」的都 0，描述是純文字或空白，「照常可用」的可用（預覽開得了也關得掉），模板列有數量、定義標籤與 1 顆 `tpl-view`，各 1 個提示。超管：沒有提示，新增、編輯、刪除在。

| 頁 | 唯讀時不在（條件渲染） | 顯示但停用 | 照常可用 |
| -- | -- | -- | -- |
| 負載均衡 | 區塊新增、新增、批次刪除、勾選欄；每列編輯、複製、刪除、上移、下移；描述編輯入口（有描述顯示純文字）；監控按鈕 | 寄信開關 | 搜尋、換頁、每列預覽、監控狀態文字 |
| stream | 區塊新增、新增參數、精靈、選模板、批次刪除、勾選欄；每列編輯、刪除、上移、下移 | 無 | 工具列預覽 |
| 基礎參數 | 新增、批次刪除、勾選欄；每列編輯、刪除、上移、下移 | 模組開關 | 「舊版」連結、模組表、重新載入 |
| 參數模板 | 新增、批次刪除、勾選欄；每列編輯、刪除 | 無 | 分組收合、每列「檢視參數模板」 |

#### Scenario: 寄信開關與監控按鈕的原有條件

- **WHEN** 不論可不可寫，有 `block` 列；`upstreamMonitor` 為 false；`pageData.superAdmin` 與本機角色四種組合
- **THEN** `block` 列的寄信開關停用；`upstreamMonitor` false 沒有這欄；只有兩者都 true 才有監控按鈕，節點 false、本機 true 時新增與編輯仍在。

### Requirement: 參數模板的唯讀檢視

不可寫的帳號 MUST 能逐條看模板參數但不能改。唯讀（含等待）時每列只有 `templateStr.view`（`tpl-view`），開檢視視窗：標題同鍵、寬 `min(850px, 92vw)`、頁尾只有 `commonStr.close`，過高時窗內捲動，不呼叫 `allowedDefs`、`addOver`、`del`。上半部取清單那一列：名稱、分組、自動套用到（每層一個標籤，文字同清單頁，未知值原樣顯示；沒有就 `templateStr.defNone`）、參數數量（只用 `paramCount`）；窄螢幕一列一項。下半部每次開窗取一次 `detail`，照 `paramList` 順序、不分頁，欄 `commonStr.name`、`commonStr.value`，值保留換行。

#### Scenario: 檢視含引用的模板

- **WHEN** 超管建模板 B，再以 `template/addOver` 建模板 A（分組 `ro-group`、一個 `def`、1 筆一般與 1 筆引用 B）；受限帳號按 A 的 `tpl-view`
- **THEN** `detail` 1 次；顯示名稱、`ro-group`、層級標籤、數量 2、一般列；引用列是 B 的名稱加 `templateStr.template` 標籤、值 `—`；沒有輸入、寫入請求或以 B 再查。

#### Scenario: 關閉檢視視窗

- **WHEN** 按「關閉」、Esc、右上角
- **THEN** 關閉，焦點回到 `tpl-view`。

#### Scenario: 載入中與空清單

- **WHEN** `detail` 未回；另一次回空 `paramList`
- **THEN** 未回時上半部已有、表格 loading；空 `paramList` 顯示 `commonStr.noData`。

#### Scenario: 分組名稱

- **WHEN** `groupName` 為 `null`、空字串、三個空白；內建鍵；`ro-group`
- **THEN** 依序顯示 `templateGroup.custom`；翻譯名稱；原樣。

#### Scenario: 引用列缺欄

- **WHEN** 引用列 `name`、`value` 為 null；`templateName` 為空字串、空白、null、缺欄
- **THEN** `name`、`value` 為 null 仍是引用列；`templateName` 為空字串、空白、null、缺欄時顯示 `templateValue`。

#### Scenario: 讀取失敗

- **WHEN** `detail` 回 `success:false` 有 `msg`、沒有 `msg`、沒轉址的 HTTP 401、非 JSON、斷線
- **THEN** 視窗開著，`role="alert"` 1 個（第一種是 `msg`，其餘 `commonStr.errorInfo`），`notifyError` 1 次，沒有 `commonStr.noData`，不重試。

#### Scenario: 被轉址

- **WHEN** 被轉址到登入頁或 `/login/noServer`
- **THEN** 共用層轉頁，沒有窗內錯誤與通知。

#### Scenario: 窄螢幕與長值

- **WHEN** 寬 375px、值是 500 個連續字元加換行
- **THEN** 格內折行，視窗不超出畫面，「關閉」按得到。

#### Scenario: 晚到的回應

- **WHEN** 開 A 未回，關閉改開 B，A 先或後結束（成功、失敗）；同一列開兩次；關窗、離頁或變超管後 A 才回
- **THEN** 只顯示 B，不清 B 的 loading、不動焦點、不通知；同一列開兩次只採第二次；關窗、離頁或變超管後不重開、不通知。

#### Scenario: 檢視時角色才回

- **WHEN** 角色未回時開 A，之後角色回 `false`、失敗，或回 `true`
- **THEN** 回 `false` 或失敗照開；回 `true` 時關窗、不開編輯，焦點在 A 的「編輯」。

#### Scenario: 超管按編輯

- **WHEN** 超管按 A 的「編輯」
- **THEN** 開原本的編輯視窗。

### Requirement: 舊四頁被拒時看得到訊息

受限帳號在舊四頁（`?legacy=1`）寫入被拒時 MUST 出現 `loginStr.notPermission`，資料不變、不重新整理、不重試；不依角色改畫面。在前一次切換已處理完的前提下，兩種開關失敗 MUST 只撥回失敗那筆，前面成功的保留；不加防連點。模組開關先送自己，成功才逐筆送相依模組，失敗只撥回那一筆並停止；寄信開關失敗撥回那一列。超管全部成功時請求、狀態與提示不變。401 那組回應＝HTTP 200、`{success:false, status:"401", msg:<loginStr.notPermission>}`。

#### Scenario: 舊四頁的新增與刪除被拒

- **WHEN** 受限帳號在 upstream 舊頁新增，在 stream、basic、template 舊頁各新增與刪除；另直接 POST `basic/setModuleEnable`
- **THEN** 每次出現該文字，筆數不變；直接 POST 得到 401 那組回應、狀態不變。

#### Scenario: 模組開關逐筆送出與撥回

- **WHEN** `m1`＝`ngx_stream_module.so`、`m2`＝依賴它的 `ngx_stream_geoip2_module.so`；照下表操作並得到各列的回應；斷線只中止目標那筆，訊息是 `commonStr.errorInfo` 對話框
- **THEN** 送出、最後狀態與訊息照下表；每筆成功前它的開關不變，最後狀態指勾選值與外觀；沒全成功的都沒有「已自動…」。

| 操作（起始） | 回應 | 送出 | 最後 `m1`／`m2` | 訊息 |
| -- | -- | -- | -- | -- |
| 開 `m2`（都關） | 拒 | `m2=1` | 關／關 | 拒絕 1 次 |
| 關 `m1`（都開） | 拒 | `m1=0` | 開／開 | 拒絕 1 次 |
| 開 `m2`（都關） | 都成功 | `m2=1`，成功後才 `m1=1` | 開／開 | 第 2 筆成功後 `depAutoEnabled` 1 次 |
| 關 `m1`（都開） | 都成功 | `m1=0`，成功後才 `m2=0` | 關／關 | 第 2 筆成功後 `depAutoDisabled` 1 次 |
| 開 `m2`（都關） | 第 2 筆拒 | `m2=1`、`m1=1` | 關／開 | 拒絕 1 次 |
| 關 `m1`（都開） | 第 2 筆拒 | `m1=0`、`m2=0` | 關／開 | 拒絕 1 次 |
| 開 `m2`（都關） | 第 1 筆斷 | `m2=1` | 關／關 | `errorInfo` 1 次 |
| 開 `m2`（都關） | 第 2 筆斷 | `m2=1`、`m1=1` | 關／開 | `errorInfo` 1 次 |
| 關 `m1`（都開） | 第 1 筆斷 | `m1=0` | 開／開 | `errorInfo` 1 次 |
| 關 `m1`（都開） | 第 2 筆斷 | `m1=0`、`m2=0` | 關／開 | `errorInfo` 1 次 |

#### Scenario: 寄信開關由真實端點拒絕

- **WHEN** 超管開啟監控（`mail=a@b.c`）並建一列；`monitor` 0 時受限帳號打開，`monitor` 1 時受限帳號關閉
- **THEN** 出現該文字，`setMonitor` 1 次且是該列 id；打開的回到關、重讀仍 0，關閉的回到開、仍 1。

#### Scenario: 寄信開關得到模擬回應

- **WHEN** 兩個方向各以模擬回應回成功、回 401 那組回應、斷線
- **THEN** 都只送 1 次。成功：停在新值、沒有錯誤。401 那組回應：該文字 1 次、撥回。斷線：`commonStr.errorInfo` 對話框 1 次、撥回。
