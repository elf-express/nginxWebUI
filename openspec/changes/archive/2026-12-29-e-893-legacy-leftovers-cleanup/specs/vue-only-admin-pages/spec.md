## MODIFIED Requirements

### Requirement: 不提供舊頁資源與舊頁專用入口

系統 MUST NOT 提供舊頁的靜態檔與只有舊頁在叫的後端入口：`/js/adminPage/` 底下的檔案、`lib/ztree`、`lib/auto-line-number`、`lib/echarts`、`lib/vue`、`lib/base64`、`/js/spa/dashboard.js`、`/img/向导.png`，以及 `log/tailCmd`、`login/getLocalType`；後台頁不載入 layui 的 JS。`lib/jsdifflib`、`lib/codemirror` 與 `/doc/api.html` 照舊提供。

#### Scenario: 請求舊靜態檔與舊入口

- **WHEN** 超管已登入，GET `/js/adminPage/base.js`、帶有效 `_csrf` POST `/adminPage/log/tailCmd`、GET `/img/向导.png`、GET 與帶有效 `_csrf` POST `/adminPage/login/getLocalType`
- **THEN** 都回 HTTP 404。

#### Scenario: 後台頁不載入 layui

- **WHEN** 超管已登入，開 `/adminPage/conf`
- **THEN** 網址含 `layui` 的 JS 請求 0 次，`lib/codemirror` 的請求回 200。
