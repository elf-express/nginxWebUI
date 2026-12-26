## Purpose

記錄線上更新端點的停用行為、主控端不轉發更新請求，以及後台新版提示的來源、判斷方式與呈現

規格來源見 [E-575 的「影響的規格」與驗收條件](https://linear.app/elf-express/issue/E-575)。

## MODIFIED Requirements

### Requirement: 新版下載連結只接受團隊 Release 網址

系統 MUST 遵守下列規則。`html_url` 必須完全符合 `^https://github\.com/elf-express/nginxWebUI/releases/[A-Za-z0-9._/-]+$` 且沒有 `.`、`..` 段，否則不顯示提示；Vue 外框讀取 `shell/bootstrap` 的 `update` 時再以 `isReleaseUrl` 檢查一次。

#### Scenario: 其他儲存庫

- **WHEN** `tag_name=v9.9.9`、`html_url=https://github.com/cym1102/nginxWebUI/releases/tag/v9.9.9`，檢查
- **THEN** 沒有新版提示。

#### Scenario: 查詢字串、錯誤主機或上層路徑

- **WHEN** `html_url` 帶 `?x=1`、主機為 `github.com.evil.test`，或路徑含 `/../`，檢查
- **THEN** 沒有新版提示。

#### Scenario: 不安全的 Vue 種子資料

- **WHEN** `shell/bootstrap` 回的 `update.url` 為 `javascript:alert(1)`，外框啟動
- **THEN** 沒有新版連結。

### Requirement: 新版提示只給下載連結

系統 MUST 遵守下列規則。有新版時，舊 header 與 Vue 外框顯示一個連結，`href` 為檢查得到的 Release 網址、`target="_blank"`、`rel="noopener noreferrer"`，文字為「`commonStr.newVersion` 版號 `commonStr.goDownload`」；畫面上沒有任何會觸發伺服器動作的更新按鈕或對話框。

#### Scenario: Vue 顯示下載連結

- **WHEN** `shell/bootstrap` 回的 `update` 為 `version=9.9.9`、`url=https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9`，開 Vue 外框的後台頁
- **THEN** 顯示連結，屬性如上；點擊後原頁沒有送出任何 `/adminPage/` POST。

#### Scenario: 外框回退到舊頁

- **WHEN** 同樣資料、Vue 外框載入失敗回退到舊 header
- **THEN** 舊 header 顯示相同的連結。

#### Scenario: 窄螢幕鍵盤與滑鼠操作

- **WHEN** 精簡版面（窄螢幕）
- **THEN** 「更多」選單裡是同一個連結，點擊整列或按 Enter 都開這個連結，不送任何 `/adminPage/` 請求。
