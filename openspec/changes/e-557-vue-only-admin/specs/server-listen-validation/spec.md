## MODIFIED Requirements

### Requirement: 後台存檔擋下不合規的監聽埠

後台的 POST `addOver` MUST 在寫入前檢查 HTTP、TCP、UDP 的 `listen`。只有 `proxyType=0`、`ssl=1`、`rewrite=1` 且 `rewriteListen` 非空時才檢查轉址埠。 格式檢查 MUST 取最後一個 `:` 後的埠字串，沒有 `:` 時取整串，主機段另外檢查。以逗號分隔，不得有空項，每項為 `N` 或 `N-M`，端點為 1–65535 的十進位整數，不含空白或正負號，範圍可遞增或遞減。

格式檢查通過後，`listen` 展開後超過 4,096 個埠 MUST 回 `success:false`、`msg` 為 `serverStr.listenTooMany`。有 `:` 時 MUST 檢查最後一個 `:` 之前的主機段，不合格回 `<serverStr.invalidField> listen`。轉址埠在上述條件成立時同樣檢查主機段，回 `<serverStr.invalidField> rewriteListen`。

#### Scenario: 監聽埠格式

- **WHEN** 送出 `abc`、`0`、`65536`、`80 `、`80,`、`+80`、`127.0.0.1`、空字串或 null
- **THEN** 各回 `success:false`、`msg` 為 `serverStr.listenInvalid`，不寫入資料庫

#### Scenario: 合法格式

- **WHEN** 送出 `80`、`80-90`、`90-80`、`80,81` 或 `[::1]:8443`
- **THEN** 均可存檔

#### Scenario: 轉址條件

- **WHEN** HTTP 開啟 SSL 和轉址，送出 `rewriteListen=abc`
- **THEN** 拒絕寫入並回 `serverStr.listenInvalid`，留空則成功且不產生該行轉址監聽設定

#### Scenario: 未使用轉址

- **WHEN** `ssl=0`、`rewrite=0`、`serverJson` 缺少 `rewrite` 或類型為 TCP／UDP
- **THEN** 即使 `rewriteListen=abc` 也可存檔

#### Scenario: 主機段的寫法

- **WHEN** `listen` 或要檢查的 `rewriteListen` 有主機段
- **THEN** 主機段是 `*`、`[A-Za-z0-9._-]{1,253}`，或帶方括號的 IPv6 `\[[0-9A-Fa-f:.]{2,45}(%[A-Za-z0-9._-]{1,32})?\]` 才合格

#### Scenario: 監聽主機段

- **WHEN** 送出 `listen` 為 `a b:80`
- **THEN** `msg` 結尾是 `listen`，`[::1]:8443`、`*:80`、`my-host.example:80` 則成功

#### Scenario: 轉址主機段

- **WHEN** `ssl=1`、`rewrite=1`，送出 `rewriteListen` 為 `[zz]:80`
- **THEN** `msg` 結尾是 `rewriteListen`，`rewriteListen` 為 `abc` 時仍回 `serverStr.listenInvalid`

#### Scenario: 埠數上限

- **WHEN** 送出 `listen` 為 `1-4097`、`4097-1`、`1-2000,3000-5096`（共 4,097 個）或 `127.0.0.1:1-4097`
- **THEN** 都回 `serverStr.listenTooMany`，不寫入資料庫，`1-4096` 則成功
