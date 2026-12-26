## MODIFIED Requirements

### Requirement: 批次指令只收選單內的指令

系統 MUST 遵守下列規則。`/adminPage/remote/cmdOver` 的 `cmd` 必須完全等於 `check`、`replace`、`reload`，或 `startNginx ` 加上請求當下啟動清單的其中一項、`stopNginx ` 加上停止清單的其中一項；不符合時回 `remoteStr.cmdInvalid`，不對任何節點發請求、不執行本機指令、不等待。

#### Scenario: 本機與節點同步啟動

- **WHEN** 目標含本機時，操作者是超管；選取本機與一個 stub 節點，`cmd=startNginx systemctl start nginx`
- **THEN** 本機呼叫 `runCmd("systemctl start nginx", null)`；stub 收到 `POST /adminPage/conf/runCmd`，表單 `cmd=systemctl start nginx`。

#### Scenario: 拒絕選單以外的指令

- **WHEN** 選取一個 stub 節點，`cmd=../main/autoUpdate`、`startNginx rm -rf /`、` check`、null 分別送出
- **THEN** 都回 `remoteStr.cmdInvalid`；stub 收到 0 個請求。

#### Scenario: 固定指令行為不變

- **WHEN** 目標含本機時，操作者是超管；`cmd=check`、`replace`、`reload`
- **THEN** 與修改前相同的執行與回應。
