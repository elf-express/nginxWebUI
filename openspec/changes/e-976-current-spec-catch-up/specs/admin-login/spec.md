## ADDED Requirements

### Requirement: noServer 頁從上一頁回來時按鈕可以再按

`/adminPage/login/noServer` 按「切回本機」或「登出」成功離開後，瀏覽器以上一頁從 bfcache 還原這一頁時（`pageshow` 的 `persisted` 為 `true`），頁面 MUST 把兩個按鈕恢復可按（都沒有 `disabled`、`ant-btn-loading`），並 MUST 清掉頁內錯誤；`persisted` 不是 `true` 的 `pageshow` MUST NOT 改變按鈕狀態；不是從 bfcache 回來時照舊重新載入。

#### Scenario: 切回本機後按上一頁

- **WHEN** 已登入、本機模式、bfcache 開，開 noServer 頁，按「切回本機」到 `/adminPage/monitor` 後按上一頁
- **THEN** 網址是 `/adminPage/login/noServer`、頁面沒有重新載入，兩個按鈕可按；再按「切回本機」，`remote/change` 共送出 2 次，到 `/adminPage/monitor`。

#### Scenario: 登出後按上一頁

- **WHEN** 同上，改按「登出」到 `/adminPage/login` 後按上一頁
- **THEN** 頁面沒有重新載入，兩個按鈕可按、沒有錯誤提示；再按「登出」，`loginOut` 共送出 2 次，停在 `/adminPage/login`。

#### Scenario: 沒有 bfcache 時重新載入

- **WHEN** bfcache 關，同情境「切回本機後按上一頁」做到按上一頁
- **THEN** 頁面重新載入，兩個按鈕可按。
