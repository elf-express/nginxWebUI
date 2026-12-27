## MODIFIED Requirements

### Requirement: server 設定預覽

預覽 MUST POST `main/preview`，帶 `id` 及 `type=server`，以標題 `commonStr.preview` 加副標（server 的域名）的唯讀程式碼區顯示回傳的設定文字，有行號、不折行。域名去除空白後為空時不顯示副標。

#### Scenario: 檢視設定

- **WHEN** 按預覽
- **THEN** 以標題 `commonStr.preview` 加副標（server 的域名）的唯讀程式碼區顯示回傳的設定文字

#### Scenario: 有域名的 server

- **WHEN** server 的域名為 `a.example.com`，按預覽
- **THEN** 標題「Preview」，副標 `a.example.com`，內容有行號

#### Scenario: 在 upstream 按預覽

- **WHEN** 在 upstream 按預覽
- **THEN** 沒有副標

#### Scenario: 域名為空的 TCP server

- **WHEN** TCP server 的域名為空，按預覽
- **THEN** 沒有副標，不顯示 `serverStr.all`
