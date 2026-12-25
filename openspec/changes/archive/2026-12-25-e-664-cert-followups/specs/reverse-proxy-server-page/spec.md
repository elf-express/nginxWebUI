## ADDED Requirements

### Requirement: 舊頁照字面顯示憑證路徑與選單

`/adminPage/server?legacy=1` MUST 照字面顯示 server 的 pem、key 路徑、選憑證帶入的路徑、檔案選擇器選到的路徑，以及憑證選單的 id 與網域，不執行其中的 HTML。「沒有執行」＝操作後 `window.__x` 仍是 undefined。

#### Scenario: 憑證選單的 id 與網域含標記

- **WHEN** 一筆 `type=1` 憑證，id 是 `f">` 接 `<img src=x onerror=window.__x=1>`、網域是 `</option></select>` 接 `<img src=x onerror=window.__x=1>`，開頁
- **THEN** 沒有執行；`#certId` 有一個選項，`value` 等於那個 id、文字等於那個網域。

#### Scenario: 選憑證帶入的路徑含標記

- **WHEN** 手動憑證的檔名是 `<img src=x onerror=window.__x=1>` 接 `.pem`、`<img src=x onerror=window.__x=1>` 接 `.key`，在 server 表單選擇憑證、選這筆、確定
- **THEN** `#pemPath`、`#keyPath` 的文字是完整路徑；沒有執行。

#### Scenario: 編輯時的路徑含標記

- **WHEN** 一筆 server 的 `pem`、`key` 是上一例的兩個路徑，按編輯
- **THEN** 兩個文字是這兩個路徑；沒有執行。

#### Scenario: 檔案選擇器選到的路徑含標記

- **WHEN** 伺服器上有檔名 `<img src=x onerror=window.__x=1>` 接 `.pem` 的檔，用 pem 的選擇路徑選它、再用 key 的選擇路徑選它
- **THEN** `#pemPath`、`#keyPath` 的文字依序是完整路徑；沒有執行。

#### Scenario: 路徑都空

- **WHEN** server 的 `pem`、`key` 都空，按編輯
- **THEN** 表單打開，兩個文字是空的。
