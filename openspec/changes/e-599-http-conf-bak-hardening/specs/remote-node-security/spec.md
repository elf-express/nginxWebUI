## ADDED Requirements

### Requirement: 批次指令以本機為目標時限超管

`remote/cmdOver` 的 `remoteId` 含 `local` 時，非超管 MUST 得到 `remoteStr.noPermission`，整個請求不執行；受限帳號對自己群組的節點照舊。舊值：任何登入帳號都能對本機下批次指令。原因：只擋本機，受限帳號仍能管理自己群組的節點。遷移方式：對本機的批次指令改由超管執行；主控端以節點的受限帳號登記時，請改用節點的超管帳號重新登記。

#### Scenario: 受限帳號的群組裡有 stub 節點 A，POST `remote/cmdOver`（`remoteId` 為 A 與 `local`、`cmd=check`）

- **WHEN** 受限帳號的群組裡有 stub 節點 A，POST `remote/cmdOver`（`remoteId` 為 A 與 `local`、`cmd=check`）
- **THEN** 回 `remoteStr.noPermission`，A 收到 0 個請求，本機沒有執行校驗。

#### Scenario: 受限帳號的群組裡有 stub 節點 A，受限帳號只選 A，POST `remote/cmdOver`（`cmd=check`）

- **WHEN** 受限帳號的群組裡有 stub 節點 A，受限帳號只選 A，POST `remote/cmdOver`（`cmd=check`）
- **THEN** 照舊成功，A 收到 `POST /adminPage/conf/checkBase`。

#### Scenario: 受限帳號送 `remoteId=local`、`cmd=update`

- **WHEN** 受限帳號送 `remoteId=local`、`cmd=update`
- **THEN** 照舊回 `remoteStr.cmdInvalid`。

#### Scenario: 受限帳號的群組裡有 stub 節點 A，超管選 A 與 `local`，POST `remote/cmdOver`（`cmd=check`）

- **WHEN** 受限帳號的群組裡有 stub 節點 A，超管選 A 與 `local`，POST `remote/cmdOver`（`cmd=check`）
- **THEN** 與修改前相同。

#### Scenario: 受限帳號在 Vue 遠端伺服器頁的批次指令視窗勾本機後送出

- **WHEN** 受限帳號在 Vue 遠端伺服器頁的批次指令視窗勾本機後送出
- **THEN** 畫面顯示 `remoteStr.noPermission`，不開結果視窗。
