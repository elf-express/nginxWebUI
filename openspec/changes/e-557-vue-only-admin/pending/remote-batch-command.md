## Requirements

### Requirement: 批次指令選單不提供更新版本

系統 MUST NOT 提供批次指令的更新選項或確認框：Vue `CmdModal` 的指令選單沒有 `update`，也不顯示 `remoteStr.updateConfirm` 確認框。原因：後端已不允許這個指令。遷移方式：節點升級依發版說明手動進行。

#### Scenario: 選單沒有更新選項

- **WHEN** 超管登入，開 `/adminPage/remote` 的批次指令視窗
- **THEN** 選單依序是 `check`、`replace`、`reload` 的翻譯與啟停群組，文字為「更新版本」的選項數量是 0。
