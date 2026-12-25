## MODIFIED Requirements

### Requirement: 受限帳號的負載均衡頁不顯示監控設定按鈕

Vue upstream 頁 MUST 只在節點旗標（`pageData.superAdmin`）與本機角色都是超管時，才顯示開啟監控設定的按鈕；超管照常顯示且可開啟。upstream 的 `pageData` 照舊回傳布林欄位 `superAdmin`。

#### Scenario: 受限帳號開啟負載均衡頁

- **WHEN** 受限帳號登入，開啟 `/adminPage/upstream`
- **THEN** 頁面沒有監控設定按鈕；`pageData` 的 `superAdmin` 為 false。

#### Scenario: 超管開啟監控設定

- **WHEN** 超管登入，開啟 `/adminPage/upstream`
- **THEN** 有監控設定按鈕，按下後對話框顯示目前的信箱；`pageData` 的 `superAdmin` 為 true。

#### Scenario: 節點旗標是超管、本機角色不是

- **WHEN** `pageData.superAdmin` 為 true、本機角色為 false
- **THEN** 沒有監控設定按鈕。

### Requirement: 負載均衡監控設定限超管

`/adminPage/upstream/upstreamStatus` 與 `upstreamOver` MUST 限超管使用，非超管讀不到信箱、setting 不變；由過濾器在轉發前擋下，回 `status` `"401"`，`msg` 是 `loginStr.notPermission`。

#### Scenario: 受限帳號讀取負載均衡設定

- **WHEN** setting `mail=a@b.c`，受限帳號，POST `upstreamStatus`
- **THEN** 回 `loginStr.notPermission`，回應不含 `a@b.c`。

#### Scenario: 受限帳號修改負載均衡設定

- **WHEN** 受限帳號，POST `upstreamOver`（`mail=x@y.z`、`upstreamMonitor=true`）
- **THEN** 回 `loginStr.notPermission`，setting `mail` 仍為 `a@b.c`、`upstreamMonitor` 不變。

#### Scenario: 超管讀取負載均衡設定

- **WHEN** 超管，POST `upstreamStatus`
- **THEN** `obj.mail` 為 `a@b.c`。

#### Scenario: 本機模式被拒的狀態碼

- **WHEN** 本機模式，受限帳號 POST `upstreamStatus`、`upstreamOver`
- **THEN** `status` 都是 `"401"`。

#### Scenario: 遠端模式在轉發前被拒

- **WHEN** 遠端模式、session 是受限帳號、節點憑證屬超管，POST `upstreamStatus`、`upstreamOver`
- **THEN** 都是 HTTP 200、`{success:false, status:"401", msg:<loginStr.notPermission>}`，對節點 0 次。
