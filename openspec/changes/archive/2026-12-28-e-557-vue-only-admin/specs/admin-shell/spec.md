## MODIFIED Requirements

### Requirement: 外框資料端點

系統 MUST 提供 GET `/adminPage/shell/bootstrap`，回 `success:true`，`obj` 恰有 `projectName`、`currentVersion`、`brand`、`lang`、`messages`、`admin`、`node`、`update`、`menu` 九個鍵，`admin` 恰有 `name`、`type`。選單 MUST 依 session 帳號過濾，不受 `showAdmin` 參數影響；未登入時 MUST 轉到登入頁，回應沒有選單資料。

#### Scenario: 超管取得外框資料

- **WHEN** 超管登入後 GET `/adminPage/shell/bootstrap`
- **THEN** `success:true`。`obj` 恰有 `projectName`、`currentVersion`、`brand`、`lang`、`messages`、`admin`、`node`、`update`、`menu` 九個鍵；`admin` 恰有 `name`、`type`。

#### Scenario: 選單與群組的欄位

- **WHEN** 超管登入後 GET `/adminPage/shell/bootstrap`
- **THEN** `menu` 恰有 `home`、`groups`；每個群組恰有 `key`、`labelKey`、`icon`、`items`。

#### Scenario: 選單項目的欄位與連結

- **WHEN** 超管登入後 GET `/adminPage/shell/bootstrap`
- **THEN** `home` 與每個項目都恰有 `key`、`labelKey`、`path`、`icon`、`target`、`activePaths`；`path` 都以 `/` 開頭、不以 `//` 開頭、不含主機；API 文件項目為 `/doc/api.html`、`target` 為 `_blank`；`home` 加各組項目共 18 項，各組項目與需求「選單分組與順序」所列相同，不比順序。

#### Scenario: 受限帳號的選單

- **WHEN** 受限帳號登入後 GET `/adminPage/shell/bootstrap`
- **THEN** 選單沒有 `/adminPage/admin` 與 `/adminPage/sso`，其餘項目與超管相同。

#### Scenario: 網址帶 showAdmin

- **WHEN** 登入後 GET `/adminPage/shell/bootstrap?showAdmin=true`
- **THEN** 結果與不帶 `showAdmin` 相同。

#### Scenario: 未登入

- **WHEN** 未登入 GET `/adminPage/shell/bootstrap`
- **THEN** 302 到登入頁，回應沒有選單資料。

### Requirement: 教學在 Vue 外框內開啟

Vue 外框 MUST 以自己的對話框顯示教學：圖片網址依需求「教學圖依語言顯示」，`img` 的 `alt` 為 `commonStr.userTutorial`；按 Esc MUST 關閉對話框，焦點回到教學鈕。

#### Scenario: 打開教學

- **WHEN** 登入後開 `/adminPage/basic`，按 `commonStr.userTutorial`
- **THEN** 對話框顯示教學圖（網址依需求「教學圖依語言顯示」），`img` 的 `alt` 為 `commonStr.userTutorial`，頁面沒有 pageerror，`typeof window.showHelp` 為 `undefined`。

#### Scenario: 按 Esc 關閉

- **WHEN** 教學對話框開著時按 Esc
- **THEN** 對話框關閉，焦點回到教學鈕。

### Requirement: 語言對話框由 Vue 外框提供

Vue 外框 MUST 以自己的對話框切換語言：標題為 `commonStr.changeLang`，三個選項為 `简体中文`、`繁體中文`、`English`，目前語言已選取；送出時 POST `login/changeLang` 後整頁重新載入；回 `success:false` 時 MUST 顯示 `msg`，對話框保持開啟。

#### Scenario: 打開語言對話框

- **WHEN** 超管開 `/adminPage/basic`，按語言鈕
- **THEN** 對話框標題為 `commonStr.changeLang`，三個選項文字為 `简体中文`、`繁體中文`、`English`，目前語言已選取。

#### Scenario: 切換成英文

- **WHEN** 超管開 `/adminPage/basic`，按語言鈕，選 `English` 按 `commonStr.submit`
- **THEN** 送出 POST `login/changeLang`、`lang=en_US`；整頁重新載入後外框文字為英文，`typeof window.changeLang` 為 `undefined`。

#### Scenario: 關閉不送出

- **WHEN** 超管按語言鈕後按 `commonStr.close`
- **THEN** 沒有送出請求。

#### Scenario: 切換失敗

- **WHEN** 超管在語言對話框送出，`login/changeLang` 回 `{success:false,msg:"x"}`
- **THEN** 顯示 `x`，對話框仍開著。

### Requirement: 登出由 Vue 外框處理

Vue 外框 MUST 自己處理登出：先以 `baseStr.exit` 確認；確定後清掉 localStorage 的 `autoKey`、`time`，送出帶 CSRF token 的 POST `login/loginOut`，最後停在 `/adminPage/login`；取消時 MUST NOT 送出請求。

#### Scenario: 取消登出

- **WHEN** `typeof window.loginOut` 為 `undefined`，localStorage 有 `autoKey`、`time`，按 `commonStr.exit` 後在確認框按取消
- **THEN** 確認框顯示 `baseStr.exit`；沒有請求，仍在原頁、仍登入。

#### Scenario: 確定登出

- **WHEN** `typeof window.loginOut` 為 `undefined`，localStorage 有 `autoKey`、`time`，按 `commonStr.exit` 後在確認框按確定
- **THEN** localStorage 沒有 `autoKey`、`time`；送出的是帶 CSRF token 的 POST `login/loginOut`；最後停在 `/adminPage/login`。

#### Scenario: 登出後再開後台頁

- **WHEN** 登出後再開 `/adminPage/basic`
- **THEN** 被導回 `/adminPage/login`。

### Requirement: Vue 外框載入失敗顯示訊息

`/adminPage/shell/bootstrap` 失敗、`adminShell.js` 載入失敗或 `menu.groups` 為空陣列時，系統 MUST 在外框的位置顯示外框載入失敗訊息與重新載入鈕，頁面內容區照常顯示，`body` 沒有 `data-admin-shell="active"`，MUST NOT 換頁或在網址加 `legacy=1`；訊息取自字典（三語），拿不到字典時為內建英文句。

#### Scenario: 三種失敗

- **WHEN** 分別讓 `shell/bootstrap` 回 500、`adminShell.js` 回 404、`shell/bootstrap` 回 `menu.groups` 為空陣列，開 `/adminPage/basic`
- **THEN** 三種都有外框載入失敗訊息與重新載入鈕，`#app` 裡的基礎參數頁內容照常顯示，`body` 沒有 `data-admin-shell="active"`；`.layui-header`、`.layui-side` 數量為 0，網址不變。

### Requirement: 外框照字面顯示資料

Vue 外框 MUST 照字面顯示管理員名稱、Nginx 模組、節點名稱與字典文字，MUST NOT 渲染或執行其中的 HTML；字典值含 `'`、`</script>` 時頁面 MUST NOT 產生 pageerror。

#### Scenario: 名稱、模組與節點名稱含標記

- **WHEN** DB 裡一個管理員名稱為 `<img src=x onerror=window.__x=1>`；stub 節點的 `nginxInfo` 回模組 `<b>m</b>`、描述為 `<i>n</i>`；以該帳號登入、切到 stub、打開模組清單
- **THEN** 名稱、模組、節點名稱都照字面顯示，`window.__x` 仍為 undefined，頁面沒有被渲染出來的 `<b>`、`<i>`、`<img>`。

#### Scenario: 字典值含引號與結束標籤

- **WHEN** `nginxStr.moduleCount` 的字典值為 `'</script><b>x</b>`，登入後開 `/adminPage/basic`
- **THEN** 頁面沒有 pageerror，Nginx 版本鈕照字面顯示該值，頁面沒有被渲染出來的 `<b>`。

### Requirement: 模板照字面輸出網址來源

模板 MUST 跳脫網址來源 `ctx` 與 `spaEntry` 後才輸出，值裡的 `'`、`"`、`<` MUST NOT 以未跳脫的形式出現在輸出。

#### Scenario: ctx 含引號與角括號

- **WHEN** 以 ctx `//a'"<b>` 渲染 `common.html`、`shell.html`、`spa_mount.html`、監控首頁殼 `monitor/spa.html`（含 head 的 CSS `<link>`）這 4 個模板
- **THEN** 輸出沒有未跳脫的 `'"<b>`。

#### Scenario: spaEntry 含雙引號

- **WHEN** `spaEntry` 含 `"`，渲染 `spa_mount.html`
- **THEN** 輸出裡的 `"` 已跳脫。

### Requirement: 選單一次只展開一組

Vue 外框的選單 MUST 任一時刻恰有一組展開；每次載入頁面 MUST 展開目前頁所在的那一組。點其他群組的標題（滑鼠、Enter 或空白鍵）MUST 改展開該組、收合原本那組，不換頁；點已展開的群組標題時該組保持展開。

#### Scenario: 開操作日誌

- **WHEN** 開 `/adminPage/operateLog`
- **THEN** 只有「觀測與資料」展開，操作日誌為選中狀態且看得到。

#### Scenario: 開子頁

- **WHEN** 開舊網址 `/adminPage/cert`
- **THEN** 網址變成 `/adminPage/protectionCert`，只有「安全與資源」展開。

#### Scenario: 開監控首頁

- **WHEN** 開 `/adminPage/monitor`
- **THEN** 只有「設定」展開。

#### Scenario: 點群組標題

- **WHEN** 在 `/adminPage/basic` 點「系統管理」標題，再點一次「系統管理」標題
- **THEN** 第一次點後「系統管理」展開、「設定」收合，沒有換頁；第二次點後「系統管理」仍展開。

#### Scenario: 用鍵盤切換群組

- **WHEN** 在 `/adminPage/basic` 的「系統管理」標題上按 Enter 或空白鍵，再按一次
- **THEN** 結果與用滑鼠點相同；`aria-expanded` 只有一個標題是 `true`。

#### Scenario: 窄版抽屜

- **WHEN** 360px 開左側抽屜
- **THEN** 只展開目前頁所在的那一組。

### Requirement: 子頁高亮所屬選單項目

Vue 外框 MUST 依各選單項目的 `path` 與 `activePaths` 比對網址路徑，高亮目前頁所屬的項目。

#### Scenario: 憑證子頁

- **WHEN** 打開舊網址 `/adminPage/cert`
- **THEN** 網址變成 `/adminPage/protectionCert`，「防護與憑證」高亮。

#### Scenario: 日誌即時檢視

- **WHEN** 以網址路徑 `/adminPage/log/tail`（該頁本身沒有外框）比對選單項目
- **THEN** 對到「Nginx 日誌」。

#### Scenario: 網址帶查詢字串

- **WHEN** 打開 `/adminPage/basic?x=1`
- **THEN** 「基礎參數」高亮。

### Requirement: 反向代理改了主機或埠時外框照常載入

Vue 外框 MUST 以同源相對路徑載入入口與組選單連結，與 `ctx` 的主機無關。頁面內容使用 `ctx` 的部分不在本需求範圍。

#### Scenario: 經反向代理改了主機與埠

- **WHEN** 請求帶 `X-Forwarded-Host: proxy.test:8443`（瀏覽器網址的主機是 `127.0.0.1`），開 `/adminPage/basic`
- **THEN** `body[data-admin-shell="active"]`；`adminShell.css` 從同源載入；header 國旗圖的 `src` 以 `/img/` 開頭；選單連結都是同源相對路徑，點第一項會到該頁。

### Requirement: 外框不另外查節點名稱

Vue 外框的節點名稱 MUST 取自 `/adminPage/shell/bootstrap` 的 `node.label`，MUST NOT 呼叫 `login/getLocalType`。

#### Scenario: 開後台頁

- **WHEN** 開 `/adminPage/basic`
- **THEN** 整頁送出 0 次 `login/getLocalType`；頂端列的名稱（不含遠端前綴）是 `node.label` 依需求「頂端列顯示目前節點」處理後的文字：去掉前後空白，空字串或全是空白時本機為 `shellStr.nodeLocal`、遠端為 `shellStr.nodeUnnamed` 的翻譯。

### Requirement: 外框啟用後圖表寬度配合內容區

Vue 外框每次成功啟用、版面生效後，MUST 恰發出一次 window `resize`，讓依視窗大小重算的圖表改用新的內容區寬度；啟用失敗時 MUST NOT 發出。

#### Scenario: 圖表比外框先畫好

- **WHEN** 1440px 開監控首頁，請求趨勢圖與攔截趨勢圖都畫好後外框才啟用
- **THEN** 兩張圖都不超出自己的容器，`#dashboardApp` 沒有橫向溢出。

#### Scenario: 啟用成功

- **WHEN** 外框啟用成功
- **THEN** 恰發出 1 次 `resize`，發出時外框已顯示、內容區的左右邊距已套用。

#### Scenario: 已啟用時再啟動

- **WHEN** 外框已啟用時再啟動一次
- **THEN** `resize` 仍共 1 次。

#### Scenario: 啟用失敗

- **WHEN** 端點失敗、樣式載入失敗、沒有選單項目或掛載丟錯
- **THEN** 發出 0 次 `resize`，看得到外框載入失敗訊息，`.layui-side` 數量為 0。

### Requirement: 網址來源參數只接受節點轉發

`?ctx=` MUST 只在請求以有效 `creditKey` 認證、而且解碼後符合 `//host[:port]` 格式時採用，否則忽略。

#### Scenario: 未登入帶 ctx

- **WHEN** 未登入 GET `/adminPage/login?ctx=Ly9ldmlsLmV4YW1wbGU=`（`//evil.example`）
- **THEN** 回應 HTML 不含 `evil.example`。

#### Scenario: 已登入帶格式不合的 ctx

- **WHEN** 已登入開 `/adminPage/basic?ctx=<Base64("//a\"><script>")>`
- **THEN** 回應 HTML 不含該值。

#### Scenario: 節點轉發

- **WHEN** 主控端轉發到 stub 的頁面
- **THEN** stub 回的 HTML 裡 `ctx` 為主控端的 `//host:port`。

### Requirement: 教學圖依語言顯示

Vue 外框的教學對話框 MUST 依目前語言顯示 `/img/help/zh.svg`、`/img/help/zh_TW.svg` 或 `/img/help/en_US.svg`。三份是本機 SVG，內容照 `/img/向导.png` 的四個分支與各項說明翻成該語言（zh_TW 台灣用語、en_US 沒有 CJK 字），用系統字型、不引用外部資源。

#### Scenario: 繁體中文

- **WHEN** zh_TW 按教學
- **THEN** `img` 的 `src` 為 `/img/help/zh_TW.svg`，`naturalWidth>0`。

#### Scenario: 英文

- **WHEN** 切 en_US 按教學
- **THEN** `src` 為 `/img/help/en_US.svg`；取回的 SVG 沒有 CJK 字，也沒有 `<image`、`@import`、`url(`。

### Requirement: GeoIP 徽章沒有版本時顯示翻譯文字

Vue 外框的 GeoIP 徽章在資料庫存在但沒有版本時 MUST 顯示 `geoipStr.statusOk`（zh_TW「正常」、en_US `OK`）。

#### Scenario: 資料庫存在但沒有版本

- **WHEN** `geoip/versions` 回一筆存在、沒有版本，分別用 zh_TW 與 en_US
- **THEN** zh_TW 顯示「正常」；en_US 顯示 `OK`。

## REMOVED Requirements

### Requirement: 舊外框照字面顯示資料

**Reason**: 舊 header 與外框回退都拿掉，對象不存在。

**Migration**: 名稱與模組由需求「外框照字面顯示資料」涵蓋，字典值的情境移到該需求。

### Requirement: 選單權限不看網址參數

**Reason**: `menu.html` 拿掉，沒有舊選單可判斷。

**Migration**: 無（Vue 外框的選單依需求「外框資料端點」只看 session 帳號）。

### Requirement: 繁體中文的語系名稱

**Reason**: 用 `langType` 這個頁面變數的只有舊 header（`header.html`）與舊登入頁（`login/index.html`），兩者都拿掉。

**Migration**: Vue 外框語言鈕的名稱由 `admin-shell`「外框的可存取名稱與互動元件」保證（「`commonStr.changeLang`: 繁體中文」），語言對話框的選項文字由「語言對話框由 Vue 外框提供」保證。

## RENAMED Requirements

- FROM: `### Requirement: Vue 外框載入失敗回到舊外框`
- TO: `### Requirement: Vue 外框載入失敗顯示訊息`

- FROM: `### Requirement: Vue 外框不讀頁面種子與舊選單 DOM`
- TO: `### Requirement: 不提供頁面種子與舊選單`
