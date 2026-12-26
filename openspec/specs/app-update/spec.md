# app-update Specification

## Purpose

記錄線上更新端點的停用行為、主控端不轉發更新請求，以及後台新版提示的來源、判斷方式與呈現

規格來源見 [E-575 的「影響的規格」與驗收條件](https://linear.app/elf-express/issue/E-575)。

## Requirements

### Requirement: 新版檢查來源為團隊 GitHub Release

系統 MUST 遵守下列規則。版本檢查只向 `https://api.github.com/repos/elf-express/nginxWebUI/releases/latest` 發 GET，不跟隨轉址，連線與讀取逾時各 3 秒，回應上限 256 KiB，只接受 200，使用 JDK 預設的 TLS 驗證；只讀 `tag_name` 與 `html_url` 兩個字串欄位。

#### Scenario: 取得有效的 Release

- **WHEN** 假 GitHub 回 200、`tag_name=v9.9.9`、`html_url=https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9`，目前版號 `5.8.9`，執行檢查
- **THEN** 結果為版號 `9.9.9`、連結為該網址；假 GitHub 收到的請求帶 `User-Agent: nginxWebUI` 與 `Accept: application/vnd.github+json`。

#### Scenario: 拒絕轉址

- **WHEN** 假 GitHub 回 301 指向另一個本機服務，執行檢查
- **THEN** 另一個服務收到 0 個請求，結果維持檢查前的值。

#### Scenario: 限制回應大小與等待時間

- **WHEN** 假 GitHub 回 300 KB 的內容，或延遲 5 秒才回應，執行檢查
- **THEN** 不丟例外，結果維持檢查前的值。

### Requirement: 新版判斷逐段比數字

系統 MUST 遵守下列規則。`tag_name`（可有前導 `v`）與目前版號（不可有 `v`）都必須是三段數字；依主、次、修訂比較，`tag_name` 較大才算有新版；任一邊格式不合就視為沒有新版；檢查成功但沒有新版時清掉先前的結果。

#### Scenario: 修訂或次版號增加

- **WHEN** 目前 `5.8.9`，`tag_name` 分別為 `v5.8.10`、`v5.10.0`，檢查
- **THEN** 都判定有新版。

#### Scenario: 版號相同或較舊

- **WHEN** 目前 `5.8.9`，`tag_name` 分別為 `v5.8.9`、`v4.10.0`、`v5.9.0-rc1`、`latest`，檢查
- **THEN** 都判定沒有新版。

#### Scenario: 目前版號含非數字後綴

- **WHEN** 目前 `5.9.0-SNAPSHOT`，`tag_name=v9.9.9`，檢查後開後台頁
- **THEN** 沒有新版提示，頁面正常、不丟例外。

#### Scenario: 成功檢查後清除舊提示

- **WHEN** 上一次檢查得到 `9.9.9`，這次假 GitHub 回 `tag_name=v5.8.9`，檢查後開後台頁
- **THEN** 沒有新版提示。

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

### Requirement: 版本檢查失敗時安靜略過

系統 MUST 遵守下列規則。連線失敗、逾時、非 200、轉址、過大、不是 JSON、欄位不是字串時，保留上一次成功的結果；從未成功過就沒有結果、不顯示提示；任何頁面都照常顯示。

#### Scenario: 保留上次成功結果

- **WHEN** 上一次檢查得到 `9.9.9`，這次假 GitHub 關閉，執行檢查後開後台頁
- **THEN** 頁面正常，仍顯示 `9.9.9` 的提示。

#### Scenario: 離線首次開啟

- **WHEN** 從未檢查成功、無外網，開後台頁
- **THEN** 頁面正常，沒有提示。

### Requirement: 線上更新端點停用

系統 MUST 遵守下列規則。`POST /adminPage/main/autoUpdate` 與 `POST /adminPage/conf/update` 回 `success=false`、`msg` 為 `confStr.updateDisabled`；不讀 `url`、不連任何外部網址、不寫檔、不啟動程序。

#### Scenario: 受限帳號要求更新

- **WHEN** 受限帳號登入，POST `autoUpdate`，`url` 指向本機 stub 的 `/x.jar`
- **THEN** 回停用訊息；stub 收到 0 個請求；jar 目錄沒有新檔案；服務沒有重啟。

#### Scenario: 節點金鑰要求更新

- **WHEN** 以任一帳號的 `creditKey`（不帶 session）POST `conf/update`
- **THEN** 回停用訊息，沒有任何對外請求。

#### Scenario: 英文停用訊息

- **WHEN** 英文語系
- **THEN** 回應文字不含 CJK。

### Requirement: 遠端模式不轉發更新請求

系統 MUST 遵守下列規則。session 已切到節點時，`/adminPage/main/autoUpdate` 與 `/adminPage/conf/update`（依「已決定的做法」的正規化判斷：大小寫、percent-encoding、反斜線、重複或結尾的 `/`、`;` 之後的內容、`.`／`..` 段都不影響判斷）由主控端本機回應，不轉發給節點；其他路徑的轉發照舊。

#### Scenario: 遠端模式停用更新

- **WHEN** 超管切到 stub 節點，POST `autoUpdate`、`url=http://127.0.0.1:<stub>/x.jar`
- **THEN** 回停用訊息；stub 的 `/adminPage/main/autoUpdate` 收到 0 個請求。

#### Scenario: 忽略大小寫與尾斜線

- **WHEN** 同一 session POST `/adminPage/Main/AutoUpdate/`
- **THEN** stub 收到 0 個請求。

#### Scenario: 正規化路徑後攔截

- **WHEN** 同一 session 以原始路徑 POST `/adminPage%2fmain%2fautoUpdate`、`/adminPage/main/autoUpdat%65`、`//adminPage/main/autoUpdate`、`/adminPage/x/%2e%2e/main/autoUpdate`、`/adminPage/main%5cautoUpdate`、`/adminPage/conf/%75pdate`
- **THEN** stub 對每一個都收到 0 個請求。

#### Scenario: 其他請求照常轉發

- **WHEN** 同一 session POST `/adminPage/conf/checkBase`
- **THEN** stub 照舊收到轉發的請求。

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

### Requirement: 不提供自動更新對話框

系統 MUST NOT 提供舊頁的 `showUpdate`／`autoUpdate` 函式或 Vue 外框的 `update` 動作。拿掉舊頁的 `showUpdate`／`autoUpdate` 前端函式與 Vue 外框的 `update` 動作。原因：它們唯一的作用是把前端拿到的網址 POST 給已停用的 `autoUpdate`。遷移方式：改用新版提示的下載連結，依發版說明手動升級。

#### Scenario: 移除舊頁函式與外框動作

- **WHEN** 開 Vue 外框的後台頁，以及外框回退到舊 header 的後台頁
- **THEN** `window.showUpdate`、`window.autoUpdate` 都是 `undefined`；`runHeaderAction` 不接受 `update`。

### Requirement: 不提供下載替換重啟的程式

系統 MUST NOT 提供`com.cym.utils.UpdateUtils`。刪除 `com.cym.utils.UpdateUtils`。原因：它只服務已停用的 `autoUpdate`，留著就是一段隨時能被接回去的「下載後執行」程式。遷移方式：無（沒有其他呼叫者）；手動換 jar 重啟仍由 `NginxWebUI.killSelf`／`removeJar` 處理。

#### Scenario: 移除更新工具類別

- **WHEN** `Class.forName("com.cym.utils.UpdateUtils")`
- **THEN** 丟 `ClassNotFoundException`。

### Requirement: 不再讀上游 version.json

系統 MUST NOT 提供讀取上游 version.json 的版本檢查。版本檢查不再連 `https://www.nginxwebui.cn/download/version.json`，也不再讀 `docker`、`update` 欄位。原因：這是上游作者的版本，會把團隊版本誤判為過舊並換成上游 jar。遷移方式：改讀團隊 GitHub Release（見新增組）。

#### Scenario: 版本資料只保留版號與連結

- **WHEN** 檢查版本常數與 `Version` 模型
- **THEN** 網址常數為團隊 GitHub API；`Version` 只有 `version`、`url`。
