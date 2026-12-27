## ADDED Requirements

### Requirement: 模組與寄信開關失敗只撥回失敗那筆

基礎參數頁的模組開關 MUST 先送自己那一筆 `basic/setModuleEnable`，成功後才逐筆送相依模組；任一筆失敗就停止，前面成功的保留、失敗那筆回到切換前。負載均衡頁的寄信開關失敗時 MUST 撥回那一列。全部成功時每個自動連動的模組提示一次 `moduleStr.depAutoEnabled` 或 `moduleStr.depAutoDisabled`。

#### Scenario: 相依模組那一筆失敗

- **WHEN** `m1`＝`ngx_stream_module.so`、`m2`＝依賴它的 `ngx_stream_geoip2_module.so`，兩個都關，第 2 筆請求回失敗，超管在 `/adminPage/basic` 打開 `m2`
- **THEN** 依序送出 `m2=1`、`m1=1` 共 2 筆，最後 `m2` 開、`m1` 關，錯誤訊息 1 次，沒有 `depAutoEnabled` 提示。

## MODIFIED Requirements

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
| 基礎參數 | 新增、批次刪除、勾選欄；每列編輯、刪除、上移、下移 | 模組開關 | 模組表、重新載入 |
| 參數模板 | 新增、批次刪除、勾選欄；每列編輯、刪除 | 無 | 分組收合、每列「檢視參數模板」 |

#### Scenario: 寄信開關與監控按鈕的原有條件

- **WHEN** 不論可不可寫，有 `block` 列；`upstreamMonitor` 為 false；`pageData.superAdmin` 與本機角色四種組合
- **THEN** `block` 列的寄信開關停用；`upstreamMonitor` false 沒有這欄；只有兩者都 true 才有監控按鈕，節點 false、本機 true 時新增與編輯仍在。

## REMOVED Requirements

### Requirement: 舊四頁被拒時看得到訊息

**Reason**: 舊四頁刪除。

**Migration**: 無，受限帳號在 Vue 四頁看不到寫入入口（「Vue 四頁對受限帳號唯讀」），直接送請求照樣被拒（「受限帳號不能寫入四頁」，含 `basic/setModuleEnable`）。
