## Requirements

### Requirement: 受限帳號不能在三頁寫入、執行與還原

非超管呼叫這 20 個端點 MUST 一律得到 `{success:false, status:"401", msg:<loginStr.notPermission>}`，不做任何事：`/adminPage/conf/` 的 `saveCmd`、`replace`、`runCmd`、`reload`、`decompose`、`check`、`checkDetail`、`checkBase`；`/adminPage/bak/` 的 `replace`、`del`、`delAll`；`/adminPage/http/` 的 `addOver`、`del`、`addGiudeOver`、`setOrder`、`setEnable`、`saveEnable`、`saveBlock`；`/adminPage/ai/` 的 `fixConf`、`applyFix`。可讀端點照舊。舊值：任何登入帳號都能呼叫。原因：受限帳號（`Admin.type=1`）在三頁（http 參數、生成設定、備份）只能看。遷移方式：寫入與執行改由超管操作；主控端以節點的受限帳號登記時，請改用節點的超管帳號重新登記。

#### Scenario: 受限帳號帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次）

- **WHEN** 受限帳號帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次）
- **THEN** 都被拒；setting、http 參數、備份、主檔、`conf.d` 都不變，假 nginx 沒有被執行。

#### Scenario: 受限帳號呼叫照舊可讀的端點

- **WHEN** 受限帳號呼叫照舊可讀的端點
- **THEN** http、conf 兩頁帶不帶 `?legacy=1` 都回 Vue 頁（HTTP 200），conf 頁首有 `spaStr.readOnlyConf`；GET `/adminPage/bak` 回 302，`Location` 是 `/adminPage/conf`；`/adminPage/conf/` 的 `pageData`、`nginxStatus`、`loadConf`、`loadOrg`、`getLastCmd`、`testConnectivity`，`/adminPage/bak/` 的 `pageData`、`content`、`getCompare`，`/adminPage/http/` 的 `pageData`、`detail`、`mapDetail`、`parseBlock`，`/adminPage/ai/status`、`/adminPage/remote/readContent`，`/api/nginx/` 的 `nginxStatus`、`getNginxStartCmd`、`getNginxStopCmd`，以及 `/api/basic/getHttp`，都與超管得到相同結構的成功回應；例外是 nginx 沒在執行時，`/api/nginx/nginxStatus` 對兩者都回 `success:false` 與 `confStr.stopped`。

#### Scenario: 受限帳號已用 `remote/change` 切到遠端節點，POST `conf/replace`

- **WHEN** 受限帳號已用 `remote/change` 切到遠端節點，POST `conf/replace`
- **THEN** 在主控端就被拒，節點沒有收到請求。

#### Scenario: 沒有 session，以受限帳號的 creditKey 直接 POST 節點的 `conf/checkBase`

- **WHEN** 沒有 session，以受限帳號的 creditKey 直接 POST 節點的 `conf/checkBase`
- **THEN** 被拒。

#### Scenario: 超管帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次）

- **WHEN** 超管帶合法的 CSRF 與有效參數逐一 POST 這 20 個端點（路徑大小寫混用、結尾加 `/` 各試一次）
- **THEN** 與修改前相同。
