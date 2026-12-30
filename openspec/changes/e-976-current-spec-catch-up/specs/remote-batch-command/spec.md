## ADDED Requirements

### Requirement: 批次指令照勾選的先後執行

遠端伺服器頁「批次指令」視窗按執行時，送出的 `remoteId` 與結果視窗每行的順序 MUST 等於勾選的先後；本機（`local`）MUST 和其他伺服器一樣照勾的先後，MUST NOT 固定排第一。取消勾選會移除那台，再勾回來排到最後；勾群組會把其中還沒勾的伺服器照樹狀順序接在最後，已勾的不動。

#### Scenario: 勾選先後決定執行順序

- **WHEN** 超管登入，有群組 G（節點 B、C）與無群組的節點 A，開批次指令，依序勾 A、本機、G，取消本機再勾本機，選 `check` 按執行
- **THEN** `cmdOver` 的 `remoteId` 依序是 A、G 在 `getCmdRemote` 裡的兩台、`local`；結果視窗 4 行同順序。

#### Scenario: 先勾節點再勾本機

- **WHEN** 有節點 A，開批次指令，先勾 A 再勾本機，以預設 `check` 按執行
- **THEN** 結果第 1 行是 A 的 `<位址>> ok`，第 2 行是本機。
