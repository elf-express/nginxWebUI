## MODIFIED Requirements

### Requirement: http 預覽

http 頁 MUST 提供唯讀的生成設定預覽：POST `main/preview` 並帶 `type=http`，以標題 `commonStr.preview` 的唯讀程式碼區顯示傳回的設定文字，有行號、不折行，沒有副標。

#### Scenario: 按 commonStr.preview

- **WHEN** 按 commonStr.preview
- **THEN** POST main/preview 並帶 type=http，在標題為 commonStr.preview 的唯讀程式碼區顯示傳回的設定文字。

#### Scenario: 預覽的標題、行號與副標

- **WHEN** 在 http 頁按預覽
- **THEN** 送出 `type=http` 的 `main/preview`，標題「Preview」（英文語系），內容等於傳回的設定文字，每行有行號，沒有副標。
