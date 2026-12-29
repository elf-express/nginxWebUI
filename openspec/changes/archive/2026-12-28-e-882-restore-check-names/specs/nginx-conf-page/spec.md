## ADDED Requirements

### Requirement: 沒有執行檔設定時校驗指令不顯示 null

資料庫沒有 `nginxExe` 設定列時，`conf/checkBase`，以及不帶 `nginxExe` 的 `conf/check`、`conf/checkDetail`，回應裡的指令 MUST 與 `nginxExe` 為空字串時相同，MUST NOT 含字面 `null`；照舊不執行、回校驗失敗。

#### Scenario: 設定表沒有 `nginxExe` 這列，超管 POST `/adminPage/conf/checkBase`

- **WHEN** 設定表沒有 `nginxExe` 這列，超管 POST `/adminPage/conf/checkBase`
- **THEN** `success:false`，`msg` 含 `confStr.verifyFail`、不含 `null`、不含 `confStr.nginxPathInvalid`，指令與 `nginxExe` 存空字串時逐字相同。

#### Scenario: 同上，超管 POST `/adminPage/conf/checkDetail`（不帶 `nginxExe`，帶合法 `json`）

- **WHEN** 同上，超管 POST `/adminPage/conf/checkDetail`（不帶 `nginxExe`，帶合法 `json`）
- **THEN** `obj.passed` 是 false，`obj.html` 不含 `null`。

#### Scenario: `nginxExe` 存空字串，POST `checkBase`

- **WHEN** `nginxExe` 存空字串，POST `checkBase`
- **THEN** 與現在相同（`78` 的既有測試照舊通過）。
