# remote-batch-command Specification

## Purpose

記錄遠端伺服器頁「批次指令」接受哪些指令、拒絕時的回應，以及選單提供的選項

規格來源見 [E-575 的「影響的規格」與驗收條件](https://linear.app/elf-express/issue/E-575)。

## Requirements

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

### Requirement: 批次指令的更新指令不允許

系統 MUST 遵守下列規則。`cmd=update` 對本機與遠端節點都回 `remoteStr.cmdInvalid`，不會有任何請求打到節點的 `/adminPage/conf/update`。

#### Scenario: 更新請求優先拒絕

- **WHEN** 選取本機與一個 stub 節點，`cmd=update`、`interval=99`
- **THEN** 回 `remoteStr.cmdInvalid`（不是 `intervalRange`）；stub 的 `/adminPage/conf/update` 收到 0 個請求。

### Requirement: 批次指令選單不提供更新版本

系統 MUST NOT 提供批次指令的更新選項或確認框：Vue `CmdModal` 的指令選單沒有 `update`，也不顯示 `remoteStr.updateConfirm` 確認框。原因：後端已不允許這個指令。遷移方式：節點升級依發版說明手動進行。

#### Scenario: 選單沒有更新選項

- **WHEN** 超管登入，開 `/adminPage/remote` 的批次指令視窗
- **THEN** 選單依序是 `check`、`replace`、`reload` 的翻譯與啟停群組，文字為「更新版本」的選項數量是 0。

### Requirement: 批次指令照勾選的先後執行

遠端伺服器頁「批次指令」視窗按執行時，送出的 `remoteId` 與結果視窗每行的順序 MUST 等於勾選的先後；本機（`local`）MUST 和其他伺服器一樣照勾的先後，MUST NOT 固定排第一。取消勾選會移除那台，再勾回來排到最後；勾群組會把其中還沒勾的伺服器照樹狀順序接在最後，已勾的不動。

#### Scenario: 勾選先後決定執行順序

- **WHEN** 超管登入，有群組 G（節點 B、C）與無群組的節點 A，開批次指令，依序勾 A、本機、G，取消本機再勾本機，選 `check` 按執行
- **THEN** `cmdOver` 的 `remoteId` 依序是 A、G 在 `getCmdRemote` 裡的兩台、`local`；結果視窗 4 行同順序。

#### Scenario: 先勾節點再勾本機

- **WHEN** 有節點 A，開批次指令，先勾 A 再勾本機，以預設 `check` 按執行
- **THEN** 結果第 1 行是 A 的 `<位址>> ok`，第 2 行是本機。
