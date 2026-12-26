## ADDED Requirements

### Requirement: 開啟既有帳號不自動補勾

在 Vue 版 `/adminPage/admin` 編輯既有受限帳號時，對話框裡的遠端權限樹 MUST 只勾選 `admin/detail` 回的 `groupIds`，不替它補勾子群組；不改勾選就送出時，存的群組不變。以下情境的群組樹：P 底下有 C1、C2，C1 底下有 G。

#### Scenario: 開啟只存父群組的帳號

- **WHEN** 受限帳號的 `groupIds` 只有 P，超管開啟編輯
- **THEN** 樹上只有 P 勾選，C1、G、C2 未勾。

#### Scenario: 不改勾選直接送出

- **WHEN** 受限帳號的 `groupIds` 只有 P，超管開啟編輯，不改勾選直接送出
- **THEN** `admin/addOver` 的 `parentId` 只有 P，`admin/detail` 的 `groupIds` 仍只有 P。

#### Scenario: 取消父群組再勾回後送出

- **WHEN** 受限帳號的 `groupIds` 只有 P，超管開啟編輯，取消 P 再勾 P 後送出
- **THEN** `groupIds` 是 P、C1、G、C2。

### Requirement: 勾選群組連帶勾選子孫群組

在 Vue 版 `/adminPage/admin` 新增或編輯受限帳號，於遠端權限樹勾選一個群組時，MUST 同時勾選它底下所有層的子群組，上層與同層的群組不變；送出的 `parentId` 是全部被勾選的群組 id。舊行為：只勾選被點的那一個群組，勾 P 只送出 P。以下情境的群組樹：P 底下有 C1、C2，C1 底下有 G。

#### Scenario: 勾選最上層群組

- **WHEN** 四個群組都未勾，勾 P 後送出
- **THEN** 樹上 P、C1、G、C2 都勾選，`admin/addOver` 的 `parentId` 是這 4 個 id（順序不限），`admin/detail` 的 `groupIds` 是這 4 個。

#### Scenario: 勾選中間層群組

- **WHEN** 四個群組都未勾，勾 C1 後送出
- **THEN** 只有 C1、G 勾選，`parentId` 是 C1、G 兩個 id。

#### Scenario: 勾選沒有子群組的群組

- **WHEN** 四個群組都未勾，勾 C2 後送出
- **THEN** 只有 C2 勾選，`parentId` 只有 C2。

#### Scenario: 只勾父群組的受限帳號看得到子群組的節點

- **WHEN** 節點 N 掛在 C2，超管新增受限帳號只勾 P 後送出，以該帳號 GET `/adminPage/remote/allTable`
- **THEN** `data` 含 N（舊行為：不含 N）。

### Requirement: 取消群組連帶取消子孫群組

在 Vue 版 `/adminPage/admin` 新增或編輯受限帳號，於遠端權限樹取消一個群組時，MUST 同時取消它底下所有層的子群組，上層與同層的群組不變；點勾選框與移除選取框上的標籤都一樣。舊行為：只取消被點的那一個群組。以下情境的群組樹：P 底下有 C1、C2，C1 底下有 G。

#### Scenario: 以勾選框取消中間層群組

- **WHEN** P、C1、G、C2 都勾選，取消 C1 後送出
- **THEN** P、C2 仍勾選，C1、G 未勾，`parentId` 是 P、C2 兩個 id。

#### Scenario: 以標籤移除中間層群組

- **WHEN** 四個群組都勾選，移除選取框上 C1 的標籤後送出
- **THEN** `parentId` 是 P、C2 兩個 id。

#### Scenario: 取消最上層群組

- **WHEN** 四個群組都勾選，取消 P 後送出
- **THEN** 四個都未勾，`parentId` 是空字串。

#### Scenario: 取消後看不到該群組的節點

- **WHEN** 節點 N 掛在 C2，受限帳號的 `groupIds` 是 P、C1、G（取消了 C2），以該帳號 GET `/adminPage/remote/allTable`
- **THEN** `data` 不含 N。
