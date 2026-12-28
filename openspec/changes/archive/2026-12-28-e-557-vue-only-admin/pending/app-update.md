## Requirements

### Requirement: 新版提示只給下載連結

系統 MUST 遵守下列規則。有新版時，Vue 外框顯示一個連結，`href` 為檢查得到的 Release 網址、`target="_blank"`、`rel="noopener noreferrer"`，文字為「`commonStr.newVersion` 版號 `commonStr.goDownload`」；畫面上沒有任何會觸發伺服器動作的更新按鈕或對話框。

#### Scenario: Vue 顯示下載連結

- **WHEN** `shell/bootstrap` 回的 `update` 為 `version=9.9.9`、`url=https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9`，開 Vue 外框的後台頁
- **THEN** 顯示連結，屬性如上；點擊後原頁沒有送出任何 `/adminPage/` POST。

#### Scenario: 窄螢幕鍵盤與滑鼠操作

- **WHEN** 精簡版面（窄螢幕）
- **THEN** 「更多」選單裡是同一個連結，點擊整列或按 Enter 都開這個連結，不送任何 `/adminPage/` 請求。
