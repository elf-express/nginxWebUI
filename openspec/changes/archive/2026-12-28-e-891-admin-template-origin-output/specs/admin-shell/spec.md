## MODIFIED Requirements

### Requirement: 模板照字面輸出網址來源

模板 MUST 跳脫網址來源 `ctx` 與 `spaEntry` 後才輸出，值裡的 `'`、`"`、`<` MUST NOT 以未跳脫的形式出現在輸出。

#### Scenario: ctx 含引號與角括號

- **WHEN** ctx 為 `//a'"<b>`，逐一渲染 `adminPage/` 底下的每一個模板（`spa_mount.html` 另給 `spaEntry`）
- **THEN** 每一份輸出都沒有未跳脫的 `'"<b>`。

#### Scenario: 一般的網址來源照常輸出

- **WHEN** ctx 為 `//a.test:8080`，逐一渲染 `adminPage/` 底下的每一個模板
- **THEN** 除了不輸出網址來源的 `index.html`、`shell.html`，每一份輸出都含 `//a.test:8080/`。

#### Scenario: 一般網址下各頁的資源照常載入

- **WHEN** 以一般網址登入後，逐一開 18 個登入後的後台頁（`/adminPage/` 下的 `monitor`、`basic`、`http`、`stream`、`upstream`、`server`、`conf`、`template`、`protectionCert`、`crowdsecGuard`、`siteResource`、`log`、`operateLog`、`export`、`remote`、`admin`、`sso`，以及 `/adminPage/log/tail?id=<任意值>`；登入殼與 noServer 殼除外）
- **THEN** 每一頁都向同源的 `/js/spa/<入口>.css` 與 `/js/spa/<入口>.js` 各發出請求，入口腳本回 200。

#### Scenario: spaEntry 含雙引號

- **WHEN** `spaEntry` 含 `"`，渲染 `spa_mount.html`
- **THEN** 輸出裡的 `"` 已跳脫。
