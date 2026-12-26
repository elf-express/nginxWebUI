# conf-write-permission Specification

## Purpose

記錄 http 參數、生成設定、備份三頁與對應 API 的寫入、執行與還原只給超級管理員，以及受限帳號在 Vue 版看到的唯讀畫面。

## Requirements

### Requirement: 受限帳號不能在三頁寫入、執行與還原

非超管呼叫這 20 個端點 MUST 一律得到 `{success:false, status:"401", msg:<loginStr.notPermission>}`，不做任何事：`/adminPage/conf/` 的 `saveCmd`、`replace`、`runCmd`、`reload`、`decompose`、`check`、`checkDetail`、`checkBase`；`/adminPage/bak/` 的 `replace`、`del`、`delAll`；`/adminPage/http/` 的 `addOver`、`del`、`addGiudeOver`、`setOrder`、`setEnable`、`saveEnable`、`saveBlock`；`/adminPage/ai/` 的 `fixConf`、`applyFix`。可讀端點照舊。舊值：任何登入帳號都能呼叫。原因：受限帳號（`Admin.type=1`）在三頁（http 參數、生成設定、備份）只能看。遷移方式：寫入與執行改由超管操作；主控端以節點的受限帳號登記時，請改用節點的超管帳號重新登記。

#### Scenario: 受限帳號帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次）

- **WHEN** 受限帳號帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次）
- **THEN** 都被拒；setting、http 參數、備份、主檔、`conf.d` 都不變，假 nginx 沒有被執行。

#### Scenario: 受限帳號呼叫照舊可讀的端點

- **WHEN** 受限帳號呼叫照舊可讀的端點
- **THEN** 三頁網址（含 `?legacy=1`）回 HTML；`/adminPage/conf/` 的 `pageData`、`nginxStatus`、`loadConf`、`loadOrg`、`getLastCmd`、`testConnectivity`，`/adminPage/bak/` 的 `pageData`、`content`、`getCompare`，`/adminPage/http/` 的 `pageData`、`detail`、`mapDetail`、`parseBlock`，`/adminPage/ai/status`、`/adminPage/remote/readContent`，`/api/nginx/` 的 `nginxStatus`、`getNginxStartCmd`、`getNginxStopCmd`，以及 `/api/basic/getHttp`，都與超管得到相同結構的成功回應。

#### Scenario: 受限帳號開 `/adminPage/conf?legacy=1` 按校驗

- **WHEN** 受限帳號開 `/adminPage/conf?legacy=1` 按校驗
- **THEN** 顯示 `loginStr.notPermission`，沒有接著送 `conf/check`；按替換、重載、啟動，開 `/adminPage/bak` 按還原，開 `/adminPage/http?legacy=1` 新增與批量輸入，都顯示同一句並停止，資料不變。

#### Scenario: 受限帳號已用 `remote/change` 切到遠端節點，POST `conf/replace`

- **WHEN** 受限帳號已用 `remote/change` 切到遠端節點，POST `conf/replace`
- **THEN** 在主控端就被拒，節點沒有收到請求。

#### Scenario: 沒有 session，以受限帳號的 creditKey 直接 POST 節點的 `conf/checkBase`

- **WHEN** 沒有 session，以受限帳號的 creditKey 直接 POST 節點的 `conf/checkBase`
- **THEN** 被拒。

#### Scenario: 超管帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次），並開 `/adminPage/conf?legacy=1` 按校驗、替換、重載、啟動，開 `/adminPage/bak` 按還原，開 `/adminPage/http?legacy=1` 新增與批量輸入

- **WHEN** 超管帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次），並開 `/adminPage/conf?legacy=1` 按校驗、替換、重載、啟動，開 `/adminPage/bak` 按還原，開 `/adminPage/http?legacy=1` 新增與批量輸入
- **THEN** 與修改前相同。

### Requirement: 受限帳號的 API token 不能寫入

`/api/nginx/replace`、`check`、`reload`、`runNginxCmd` 與 `/api/basic/insertOrUpdateHttp`、`delHttp`，token 屬於受限帳號時 MUST 回 `loginStr.notPermission`。舊值：任何已開啟 API 的帳號的 token 都能呼叫。原因：受限帳號（`Admin.type=1`）在三頁只能看，對應的 API 一併限制。遷移方式：這些寫入端點改用超管的 token。

#### Scenario: 受限帳號已開啟 API，以它的 token 逐一呼叫這 6 個端點

- **WHEN** 受限帳號已開啟 API，以它的 token 逐一呼叫這 6 個端點
- **THEN** 都被拒，資料不變；同一個 token 呼叫 `/api/nginx/nginxStatus`、`/api/basic/getHttp` 照舊成功；以超管的 token 呼叫 `/api/basic/insertOrUpdateHttp` 照舊成功。

### Requirement: 受限帳號的 Vue 三頁唯讀呈現

受限帳號開 Vue 版三頁（http 參數、生成設定、備份）時 MUST 看得到內容，沒有可以送出寫入的控制項；角色還沒取得或取得失敗時也是這樣。新鍵：`spaStr.readOnlyConf`＝「僅可檢視；修改、執行指令、替換、重載與還原限超級管理員／仅可查看；修改、执行命令、替换、重载与还原限超级管理员／View only. Editing, running commands, replace, reload and restore are limited to super admins.」。

#### Scenario: 受限帳號開 `/adminPage/http`

- **WHEN** 受限帳號開 `/adminPage/http`
- **THEN** 頁首顯示 `spaStr.readOnlyConf`；新增、編輯、刪除、上移下移、精靈、參數啟用面板的存檔、map 的新增編輯刪除都不顯示，啟用開關為停用；預覽與列表照常。

#### Scenario: 受限帳號開 `/adminPage/conf`

- **WHEN** 受限帳號開 `/adminPage/conf`
- **THEN** 頁首顯示 `spaStr.readOnlyConf`；三個路徑欄位、旁邊的選擇路徑按鈕與拆分開關為停用，校驗、替換、重載、啟動停止、編輯模式不顯示；左右兩側內容、對比、測試連線、nginx 狀態照常；備份對話框每列只有「內容」「對比」，沒有還原、刪除、清空。

#### Scenario: 超管開 `/adminPage/http` 與 `/adminPage/conf`

- **WHEN** 超管開 `/adminPage/http` 與 `/adminPage/conf`
- **THEN** 沒有 `spaStr.readOnlyConf` 那一句，控制項與修改前相同。

#### Scenario: 攔截 `protectionCert/role` 使其失敗，超管開 `/adminPage/conf`

- **WHEN** 攔截 `protectionCert/role` 使其失敗，超管開 `/adminPage/conf`
- **THEN** 頁首顯示 `spaStr.readOnlyConf`；三個路徑欄位、旁邊的選擇路徑按鈕與拆分開關為停用，校驗、替換、重載、啟動停止、編輯模式不顯示；左右兩側內容、對比、測試連線、nginx 狀態照常；備份對話框每列只有「內容」「對比」，沒有還原、刪除、清空。恢復後重新整理，沒有那一句，控制項與修改前相同。
