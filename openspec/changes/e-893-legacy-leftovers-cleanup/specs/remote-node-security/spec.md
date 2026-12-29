## MODIFIED Requirements

### Requirement: 切換節點前檢查在線與版本

`change` 切到遠端節點前，後端 MUST 以 1 秒逾時探測該節點的版本；探測失敗回 `remoteStr.changeOffline`，版本字串與本機不完全相同時回 `remoteStr.changeVersionDiff`（帶兩邊版本），兩者都不改 session。切回本機（`id` 找不到節點）不探測、照舊成功。

#### Scenario: 節點離線

- **WHEN** 節點 A 的 stub 已關閉，目前在本機，`change`（`id=A`）
- **THEN** 回 `remoteStr.changeOffline`，`shell/bootstrap` 的 `node.kind` 仍為 `local`。

#### Scenario: 節點版本不同

- **WHEN** A 的 stub 回 `version=0.0.1`，本機版號為 `pom.xml` 的 project version，`change`（`id=A`）
- **THEN** `success:false`，`msg` 含 `0.0.1` 與本機版號，session 仍在本機。

#### Scenario: 節點版本相同

- **WHEN** A 的 stub 回的版本與本機相同，`change`（`id=A`）
- **THEN** 成功，session 切到 A。

#### Scenario: 從離線節點切回本機

- **WHEN** 目前在 A，A 的 stub 已關閉，`change`（`id=local`）
- **THEN** 成功切回本機。
