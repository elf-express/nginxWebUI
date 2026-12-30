# admin-shell Specification

## Purpose

記錄後台外框的資料端點、選單、header、載入失敗時顯示的訊息與照字面顯示，也就是後台各頁共用的外框的行為；後台只有 Vue 外框，沒有舊外框可以退回。

## Requirements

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

### Requirement: 外框資料在主控端產生

遠端模式下，系統 MUST 在主控端產生外框資料，MUST NOT 把 `/adminPage/shell/bootstrap` 轉發給節點：header 的目前使用者、外框語言與選單都取自主控端；`node.label` 為節點的描述，沒有描述或描述全是空白時為 `ip:port`。

#### Scenario: 切到有描述的節點

- **WHEN** 超管切到有描述的 stub 節點後開 `/adminPage/basic`
- **THEN** stub 收到 0 個 `/adminPage/shell/bootstrap` 請求；header 的目前使用者是主控端的登入帳號；外框語言是主控端的語言，選單是主控端的選單；`node.label` 為 stub 的描述。

#### Scenario: 切到沒有描述的節點

- **WHEN** 超管切到沒有描述或描述全是空白的 stub 節點後開 `/adminPage/basic`
- **THEN** `node.label` 為 `ip:port`。

### Requirement: 外框選單由端點資料產生

Vue 外框 MUST 依 `/adminPage/shell/bootstrap` 的 `menu` 產生選單：項目文字為該項目 `labelKey` 的翻譯、連結為 `path`，群組標題為該群組 `labelKey` 的翻譯；每個選單連結的 `href` MUST 是同源、以 `/` 開頭的路徑。

#### Scenario: 首頁項目取自端點

- **WHEN** `shell/bootstrap` 回的 `menu.home` 的 `labelKey` 為 `menuStr.basic`、`path` 為 `/adminPage/basic?x=1`
- **THEN** 外框選單第一項顯示 `menuStr.basic` 的翻譯、連結為 `/adminPage/basic?x=1`；每個選單連結的 `href` 都是同源、以 `/` 開頭的路徑。

#### Scenario: 群組標題取自端點

- **WHEN** `shell/bootstrap` 回的第一個群組的 `labelKey` 為 `menuStr.remoteTitle`
- **THEN** 該群組標題顯示 `menuStr.remoteTitle` 的翻譯。

### Requirement: 頂端列顯示目前節點

Vue 外框的頂端列 MUST 在本機與遠端都顯示目前管理的節點名稱，選單裡 MUST NOT 顯示。名稱為去掉前後空白的 `node.label`；空字串或全是空白時，`node.kind` 為 `local` 顯示 `shellStr.nodeLocal`、為 `remote` 顯示 `shellStr.nodeUnnamed` 的翻譯。遠端的圖示與本機不同。該處不是按鈕也不是連結。

#### Scenario: 本機

- **WHEN** 本機開 `/adminPage/basic`（1440px）
- **THEN** 頂端列顯示 `remoteStr.local` 的翻譯；選單的群組標題沒有這個文字。

#### Scenario: 遠端節點有描述

- **WHEN** 超管切到有描述的 stub 節點，開 `/adminPage/basic`（1440px）
- **THEN** 頂端列顯示該描述；遠端的圖示與本機不同，前面有 `shellStr.nodeRemote` 的翻譯。

#### Scenario: 遠端節點沒有描述

- **WHEN** 超管切到沒有描述或描述全是空白的 stub 節點，開 `/adminPage/basic`（1440px）
- **THEN** 頂端列顯示 `ip:port`；遠端的圖示與本機不同，前面有 `shellStr.nodeRemote` 的翻譯。

#### Scenario: 收合側欄

- **WHEN** 按選單鈕收合側欄
- **THEN** 頂端列仍顯示節點名稱。

#### Scenario: 1280px 長名稱

- **WHEN** 1280px、節點描述 60 個字，分別用三種語言開頁
- **THEN** 頂端列的項目互不重疊，頁面沒有橫向捲動。

#### Scenario: 360px 長名稱

- **WHEN** 360px，節點描述為 60 個字
- **THEN** 頂端列看得到節點名稱（以省略號截斷），頁面沒有橫向捲動，選單鈕與「更多」鈕都在畫面內；聚焦節點名稱時 Tooltip 顯示完整描述。

#### Scenario: 名稱前後有空白

- **WHEN** `shell/bootstrap` 的 `node.label` 為「 n1 」（前後有空白）
- **THEN** 頂端列顯示 `n1`。

#### Scenario: 名稱為空

- **WHEN** `shell/bootstrap` 的 `node.label` 為空字串或全是空白
- **THEN** `node.kind` 為 `local` 時顯示 `shellStr.nodeLocal`、為 `remote` 時顯示 `shellStr.nodeUnnamed` 的翻譯。

#### Scenario: 無障礙名稱

- **WHEN** 檢查無障礙樹中頂端列的節點名稱
- **THEN** 名稱本機為 `shellStr.nodeAriaLocal`、遠端為 `shellStr.nodeAriaRemote`（含完整名稱）的翻譯，不是按鈕也不是連結。

### Requirement: 外框 header 的節點資料取自目前節點

Vue 外框 header 的 GeoIP 徽章與 Nginx 版本 MUST 取自目前節點的 `geoip/versions` 與 `monitor/nginxInfo`。`geoip/versions` 失敗時 MUST 只在 GeoIP 區顯示 `shellStr.loadError` 與 `shellStr.retry`，其餘部分照常顯示；按重試 MUST 重新讀取。

#### Scenario: 本機

- **WHEN** 本機開後台頁
- **THEN** header 的 GeoIP 徽章與 `geoip/versions` 的回應相同，Nginx 版本與 `monitor/nginxInfo` 的相同。

#### Scenario: 遠端節點

- **WHEN** 超管切到 stub 節點後開後台頁
- **THEN** stub 收到 `geoip/versions`、`monitor/nginxInfo`，header 顯示 stub 回的值。

#### Scenario: GeoIP 讀取失敗後重試

- **WHEN** `geoip/versions` 回 500，之後改回正常並按重試
- **THEN** 失敗時 GeoIP 區顯示 `shellStr.loadError` 與 `shellStr.retry`，其餘部分照常；按重試後顯示徽章。

### Requirement: 外框字典不受頁面字典影響

Vue 外框的選單與 header 文字 MUST 使用主控端字典的翻譯，不受節點回的頁面字典影響；畫面 MUST NOT 出現 `shellStr.`、`menuStr.` 開頭的原始鍵名。

#### Scenario: 節點字典缺少外框的鍵

- **WHEN** 遠端模式，stub 的 `/adminPage/i18n` 回一份沒有 `shellStr.*`、`menuStr.*` 的字典，開一個轉發頁
- **THEN** 外框的選單與 header 文字仍是主控端字典的翻譯，畫面沒有出現 `shellStr.`、`menuStr.` 開頭的原始鍵名。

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

### Requirement: 受限帳號看不到語言切換

Vue 外框 MUST 只對超管顯示語言鈕；受限帳號在寬版與窄版（含「更多」選單）都 MUST NOT 有語言鈕。

#### Scenario: 受限帳號

- **WHEN** 受限帳號開 `/adminPage/basic`，寬版（1440px）與窄版（360px，含「更多」選單）
- **THEN** 兩種版面都沒有語言鈕。

#### Scenario: 超管

- **WHEN** 超管開 `/adminPage/basic`，寬版（1440px）與窄版（360px，含「更多」選單）
- **THEN** 兩種版面都有語言鈕。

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

### Requirement: 選單分組與順序

Vue 外框的選單 MUST 最上面是監控首頁，不屬於任何群組；其下四組依序如下：

- `menuStr.groupConfig`：`basic`、`http`、`stream`、`upstream`、`server`、`conf`、`template`。
- `menuStr.groupSecurity`：`protectionCert`、`crowdsecGuard`、`siteResource`。
- `menuStr.groupObservability`：`log`、`operateLog`、`export`。
- `menuStr.remoteTitle`：`remote`、`admin`、`sso`、`doc`。

#### Scenario: 超管的選單

- **WHEN** 超管開 `/adminPage/monitor`
- **THEN** 選單第一項是監控首頁，不在任何群組裡，為選中狀態、底色 `#e6f4ff`；群組標題與各組項目的順序與本需求所列相同。

#### Scenario: 受限帳號的選單

- **WHEN** 受限帳號開 `/adminPage/monitor`
- **THEN** 「系統管理」（`menuStr.remoteTitle`）只有 `remote`、`doc`，其餘與超管相同。

#### Scenario: 繁體中文的群組標題

- **WHEN** 切成 zh_TW，1440px 開 `/adminPage/monitor`
- **THEN** 四個群組標題依序為「設定」、「安全與資源」、「觀測與資料」與 `menuStr.remoteTitle` 的翻譯，量 `.shell-group-label` 都沒有被截斷。

#### Scenario: 英文的群組標題

- **WHEN** 切成 en_US，1440px 開 `/adminPage/monitor`
- **THEN** 四個群組標題依序為 `Configuration`、`Security & Files`、`Logs & Data` 與 `menuStr.remoteTitle` 的翻譯，量 `.shell-group-label` 都沒有被截斷。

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

### Requirement: upstream 配置的選單名稱

簡中與 zh_TW 的 `menuStr.upstream` MUST 為「upstream配置」，選單、該頁 h1 與麵包屑都用這個值；en_US 為 `Upstream configuration`。

#### Scenario: 繁體中文的 upstream 頁

- **WHEN** 切成 zh_TW 開 `/adminPage/upstream`
- **THEN** 選單項目與 h1 都是「upstream配置」，選單項目的文字沒有被截斷（`.ant-menu-title-content` 的 `scrollWidth` 不大於 `clientWidth`）。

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

### Requirement: 受限帳號看得到品牌 logo

登入的帳號都 MUST 能 GET `/adminPage/admin/logo`；其他 `admin/*` 端點 MUST 只限超管。

#### Scenario: 受限帳號看 logo

- **WHEN** 上傳 logo 後，受限帳號開 `/adminPage/basic`
- **THEN** header 的 logo 圖片載入成功（`naturalWidth>0`），網址符合 `/adminPage/admin/logo?v=\d+`。

#### Scenario: 受限帳號上傳 logo

- **WHEN** 受限帳號 POST `admin/uploadLogo`
- **THEN** 被擋下。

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

### Requirement: Host 標頭格式不合時不進入頁面網址

`X-Forwarded-Host`（逗號清單取第一個）、`Host`（加 `X-Forwarded-Port`）、請求網址的主機 MUST 依序採用，每一層都用與 `?ctx=` 相同的格式驗（主機名允許底線），不合格就改用下一層；`X-Forwarded-Port` 不是 1–65535 的整數時只忽略這個埠；全部不合格時 `ctx` 為空字串，頁面網址成為同源相對路徑，MUST NOT 回 500。

#### Scenario: X-Forwarded-Host 含標記

- **WHEN** `X-Forwarded-Host: a"><script>`
- **THEN** 頁面 `ctx` 為 `Host` 的值。

#### Scenario: X-Forwarded-Host 為逗號清單

- **WHEN** `X-Forwarded-Host: proxy.test, other`
- **THEN** 頁面 `ctx` 為 `//proxy.test`。

#### Scenario: X-Forwarded-Port

- **WHEN** `Host: x` 加 `X-Forwarded-Port: 8443`；另一次加 `X-Forwarded-Port: 99999`
- **THEN** 前者 `ctx` 為 `//x:8443`；後者為 `//x`（忽略埠）。

#### Scenario: 主機名含底線

- **WHEN** `X-Forwarded-Host: my_node.test`
- **THEN** 頁面 `ctx` 為 `//my_node.test`。

#### Scenario: 全部不合格

- **WHEN** 三個標頭與請求網址的主機都不合格
- **THEN** `ctx` 為空字串，回應 200。

### Requirement: `ctx` 來源改變後遠端轉發照常

轉發給節點的網址 MUST 由節點位址加原請求的路徑組出，與 `ctx` 取自哪一層無關。

#### Scenario: 經代理開遠端頁

- **WHEN** 超管切到 stub 節點，帶 `X-Forwarded-Host: proxy.test`（與請求網址的主機不同）開 `/adminPage/basic`
- **THEN** stub 收到 `/adminPage/basic` 的請求，頁面正常顯示，主控端沒有收到轉給自己的請求。

#### Scenario: 主機名含底線

- **WHEN** 超管切到 stub 節點，帶 `X-Forwarded-Host: my_node.test` 開 `/adminPage/basic`
- **THEN** stub 收到 `/adminPage/basic` 的請求，頁面正常顯示，主控端沒有收到轉給自己的請求。

#### Scenario: ctx 為空字串

- **WHEN** `ctx` 為空字串時以 `buildUrl` 組出轉發網址
- **THEN** 網址是節點的 protocol、ip、port 加 `/adminPage/basic` 與四個參數。

### Requirement: 外框的可存取名稱與互動元件

Vue 外框的每個按鈕，可存取名稱 MUST 包含它的可見文字；MUST NOT 有巢狀的互動元件；切換鈕 MUST 帶狀態；選單與抽屜的名稱不重複讀出。

#### Scenario: 寬版按鈕名稱

- **WHEN** 1440px 開後台頁
- **THEN** 語言鈕的名稱為「`commonStr.changeLang`: 繁體中文」；Nginx 版本鈕的名稱包含畫面上的「Nginx 版本號」文字。

#### Scenario: 沒有巢狀互動元件且切換鈕帶狀態

- **WHEN** 寬版與窄版（含打開的「更多」選單）開後台頁
- **THEN** 整頁的 `[role=menuitem] button` 數量都是 0；AI 面板切換鈕有 `aria-expanded`；選單切換鈕的 `aria-controls` 指向選單容器。

#### Scenario: 「更多」選單的項目

- **WHEN** 360px 開「更多」
- **THEN** 每個 `role=menuitem` 都有動作。

#### Scenario: 左側抽屜

- **WHEN** 開左側抽屜
- **THEN** 無障礙樹中導覽區的名稱只出現一次。

### Requirement: 教學圖依語言顯示

Vue 外框的教學對話框 MUST 依目前語言顯示 `/img/help/zh.svg`、`/img/help/zh_TW.svg` 或 `/img/help/en_US.svg`。三份是本機 SVG，內容是四個分支與各項說明，翻成該語言（zh_TW 台灣用語、en_US 沒有 CJK 字），用系統字型、不引用外部資源。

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

### Requirement: 選單的台灣用語

zh_TW 的 `menuStr.monitor` MUST 為「系統執行狀態」、`menuStr.sso` MUST 為「SSO 登入設定」，選單用這兩個值；其他語言不變。

#### Scenario: 繁體中文的選單

- **WHEN** 切成 zh_TW，超管開 `/adminPage/basic`
- **THEN** 選單有「系統執行狀態」與「SSO 登入設定」，沒有「運行」「登錄」。

### Requirement: 不提供頁面種子與舊選單

系統 MUST NOT 提供 `#adminShellSeed` 頁面種子，後台頁的 HTML MUST NOT 含舊選單 `.layui-side`。原因：遠端模式下種子與舊選單由節點產生，外框資料會錯位。遷移方式：外框改讀 `GET /adminPage/shell/bootstrap`。

#### Scenario: 頁面沒有種子

- **WHEN** 開 `/adminPage/basic`
- **THEN** HTML 沒有 `#adminShellSeed`，也沒有 `.layui-side`。

### Requirement: 登入失效時外框不顯示載入失敗訊息
Vue 外框取 `/adminPage/shell/bootstrap` 的請求被轉到 `/adminPage/login` 開頭的網址時，這不算外框載入失敗，系統 MUST NOT 在外框的位置顯示外框載入失敗訊息與重新載入鈕；`#adminShellApp` MUST 維持隱藏、沒有 `data-shell-failed`，`body` 沒有 `data-admin-shell="active"`，瀏覽器轉到登入頁。其他原因的外框失敗仍顯示訊息。

#### Scenario: 外框資料請求送出前登入失效
- **WHEN** 已登入、視窗 1440 寬，往 `/adminPage/login` 的文件導覽先被測試扣住，開 `/adminPage/basic`，在 `/adminPage/shell/bootstrap` 請求送到伺服器之前清掉瀏覽器的 cookie（伺服器對它回 302 到 `/adminPage/login`）
- **THEN** 外框資料請求被攔到 1 次、回應的最終網址是 `/adminPage/login`；回應結束且原頁再跑過一輪畫面更新後，原頁 `#adminShellApp` 裡出現過 `[data-load-failed]` 的次數是 0，`#adminShellApp` 仍是 `hidden`、沒有 `data-shell-failed`；放行導覽後停在 `/adminPage/login`

#### Scenario: 還沒修改的程式是對照
- **WHEN** 在還沒修改的程式上跑同一支 E2E `--repeat-each=10`
- **THEN** 10 次都失敗在「次數是 0」的斷言，紀錄到的文字含 `Failed to load the menu and header.`（修改前的對照，不提交任何東西）

#### Scenario: 修改後同一支 E2E 全過
- **WHEN** 修改後跑同一支 E2E `--repeat-each=10`
- **THEN** 10 passed、0 failed

#### Scenario: 外框資料請求以登入失效 reject
- **WHEN** `#adminShellApp` 是 `hidden`，`fetchBootstrap` 以 `SessionExpiredError` reject，呼叫 `startAdminShell`
- **THEN** 回 `false`；`#adminShellApp` 仍是 `hidden`、沒有 `data-shell-failed`，文件裡 `[data-load-failed]` 0 個，`body` 沒有 `data-admin-shell`，`window.__adminShellBooted` 是 `undefined`，`console.error` 被呼叫 0 次，`window` 的 `resize` 發出 0 次，頁面 `#unsaved` 的值仍是 `initial`

#### Scenario: 樣式也同時載入失敗
- **WHEN** `fetchBootstrap` 以 `SessionExpiredError` reject，`loadStylesheet` 也 reject，呼叫 `startAdminShell`
- **THEN** 結果與「外框資料請求以登入失效 reject」相同：回 `false`；`#adminShellApp` 仍是 `hidden`、沒有 `data-shell-failed`，文件裡 `[data-load-failed]` 0 個，`body` 沒有 `data-admin-shell`，`window.__adminShellBooted` 是 `undefined`，`console.error` 被呼叫 0 次，`window` 的 `resize` 發出 0 次，頁面 `#unsaved` 的值仍是 `initial`

#### Scenario: 其他原因的失敗仍顯示訊息
- **WHEN** `fetchBootstrap` 以一般的 `Error` reject，呼叫 `startAdminShell`
- **THEN** 回 `false`，外框的位置有一組訊息與按鈕，文字是內建英文 `Failed to load the menu and header.` 與 `Reload`（既有測試 `shows the failure message when bootstrap rejects` 不改、照舊通過）

### Requirement: 頁面殼的版面與基礎樣式

後台頁的版面與基礎樣式 MUST 由 `css/adminPage/page-shell.css` 提供，頁面殼用 `page-shell`、`page-shell-frame`、`page-shell-body`；計算後的值與拿掉 layui 前相同。

#### Scenario: 17 個頁面殼的版面

- **WHEN** 超管登入、外框正常，開 17 個頁面殼
- **THEN** 每頁 `body.page-shell` 的 `overflow-x` 是 `hidden`；`.page-shell-frame > .page-shell-body` 恰 1 個，`position` 是 `absolute`、`z-index` 是 `900`、`box-sizing` 是 `border-box`；`.page-shell-body` 的 `getBoundingClientRect()` `top`、`left`、`right` 分別等於 `body` 上 `--admin-shell-top`、`--admin-shell-left` 的值與視窗寬減 `--admin-shell-right`；HTML 不含 `layui-layout` 與 `layui-body`

#### Scenario: 20 頁的基礎樣式

- **WHEN** 在 20 個載入 `common.html` 的頁（17 個頁面殼、`/adminPage/login`、`/adminPage/login/noServer`、`/adminPage/log/tail?id=<任意值>`）的 `body` 末端插入 `a`、`ul>li`、`h1`、`p`、`textarea[placeholder]` 探針，量計算後樣式
- **THEN** `body` 的 `font-size` 是 `14px`、`line-height` 是 `normal`、`color` 是 `rgba(0, 0, 0, 0.85)`、`margin` 是 `0px`；`a` 的 `color` 是 `rgb(51, 51, 51)`、`text-decoration-line` 是 `none`；`li` 的 `list-style-type` 是 `none`；`h1` 的 `font-weight` 是 `700`、`margin` 是 `0px`；`p` 的 `margin` 是 `0px`；`textarea` 的 `resize` 是 `none`，placeholder 顏色是 `rgb(187, 187, 187)`；`body` 的 `font-family` 與開工 SHA 量到的字串相同

#### Scenario: 不再請求舊樣式檔

- **WHEN** 開同上 20 頁並記錄所有請求
- **THEN** 網址含 `/lib/layui/` 或 `/css/adminPage/base.css` 的請求 0 次，`/css/adminPage/page-shell.css` 回 200；另以 API request 直接 GET `/css/adminPage/base.css` 得到 HTTP 404（不算進頁面請求）

#### Scenario: 量測按鈕的圖示

- **WHEN** 同上 20 頁，量測按鈕 `#specsnap-fab` 掛上後
- **THEN** 它的唯一子元素是 `svg`，`aria-hidden` 是 `true`，`getBoundingClientRect()` 寬高都是 16、中心與按鈕中心相差不到 1px，`fill` 的計算值是 `rgb(255, 255, 255)`；頁面上 `.layui-icon` 的元素 0 個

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
