## ADDED Requirements

### Requirement: 登入後開 API 說明頁

已登入（session 或 creditKey，超管或受限帳號）以 GET 或 HEAD 開 `/doc/api.html` 或舊網址 `/doc.html`（比對前轉小寫、去掉結尾斜線）時，系統 MUST 交給本機處理，MUST NOT 回 405、MUST NOT 轉發給節點或比對節點版本；`/doc.html` 轉到 `/doc/api.html`。沒登入時 MUST 轉到 `/adminPage/login`。「相近網址照舊拒絕」所列四個 GET MUST 回 405。僅以 session 登入、不帶 CSRF token 的 POST 照舊被拒。

#### Scenario: 登入後開說明頁

- **WHEN** 已登入，GET `/doc/api.html`
- **THEN** HTTP 200，`content-type` 含 `text/html`，`#toctitle` 文字是 `API Reference`，頁面標題是 `nginxWebUI`。

#### Scenario: 從選單開說明頁

- **WHEN** 已登入、視窗 1440 寬，開 `/adminPage/basic`，按選單的 `a[href="/doc/api.html"]`
- **THEN** 連結的 `target` 是 `_blank`、`rel` 是 `noopener noreferrer`；新分頁的網址路徑是 `/doc/api.html`，`#toctitle` 文字是 `API Reference`。

#### Scenario: 舊網址轉到說明頁

- **WHEN** 已登入，開 `/doc.html`（跟隨轉址）
- **THEN** HTTP 200，`#toctitle` 文字是 `API Reference`，最後網址路徑是 `/doc/api.html`。

#### Scenario: 遠端模式不轉發

- **WHEN** 超管已切到節點 N，開 `/doc/api.html` 與 `/doc.html`
- **THEN** 兩個請求都在本機處理，N 收到 0 個請求，AppFilter 本身不轉址；舊網址由本機控制器轉址。

#### Scenario: 沒登入

- **WHEN** 沒登入，GET `/doc/api.html` 與 `/doc.html`
- **THEN** 都轉到 `/adminPage/login`。

#### Scenario: 相近網址照舊拒絕

- **WHEN** 已登入，GET `/doc/api.html;x=1`、`/doc/api.html/x`、`/doc/api.htmlx`、`/x/doc/api.html`
- **THEN** 都回 405。
