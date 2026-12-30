# vue-only-admin-pages Specification

## Purpose

記錄後台只有 Vue 一套前端之後各頁共同的行為：網址帶 `legacy=1` 不起作用、頁面載入失敗時顯示的訊息、節點版本過舊的提示、舊網址轉址，以及不再提供的舊頁資源與舊頁專用入口。

## Requirements

### Requirement: 後台頁一律顯示 Vue 版

admin、basic、conf、export、http、log、logTail、monitor、operateLog、protectionCert、remote、server、siteResource、sso、stream、template、upstream 這 17 頁的網址 MUST 一律回 Vue 頁；網址帶 `legacy=1`、或以舊頁的分頁表單 POST（admin、operateLog、log、server 帶 `curr`、`limit` 與有效的 `_csrf`）時也一樣，這些參數不起作用；基礎參數頁沒有「舊版」連結。

#### Scenario: 17 頁帶 legacy=1

- **WHEN** 超管已登入，逐一 GET 這 17 個網址並加上 `?legacy=1`
- **THEN** 17 個回應都是 HTTP 200、載入 `/js/spa/` 下的入口、內容不含 `/js/adminPage/`；掛載點在即時日誌頁是 `id="logTailApp"`，其餘 16 頁是 `id="app"`。

### Requirement: Vue 頁載入失敗顯示訊息

「後台頁一律顯示 Vue 版」所列的 17 頁，任一頁的入口程式、分塊或 `/adminPage/i18n` 載入失敗時，頁面區 MUST 顯示載入失敗訊息與重新載入鈕；網址不變、不加 `legacy=1`、不自動重新載入。字典可用時訊息與按鈕取自字典（三語），字典本身載入失敗時顯示內建英文句 `Failed to load the page.` 與 `Reload`。

#### Scenario: 入口載入失敗

- **WHEN** 站台資源頁的入口回 404，開 `/adminPage/siteResource`
- **THEN** 頁面區有載入失敗訊息與重新載入鈕，網址仍是 `/adminPage/siteResource`，同一入口只請求 1 次。

#### Scenario: 儀表板分塊載入失敗

- **WHEN** 儀表板分塊回 404，開 `/adminPage/monitor`
- **THEN** 儀表板的位置有載入失敗訊息，不是空白。

### Requirement: 即時日誌頁讀取失敗顯示訊息

即時日誌頁（logTail）在下列兩種情況 MUST 留在原頁、不加 `legacy=1`：入口載入失敗照「Vue 頁載入失敗顯示訊息」；已切到遠端節點、還沒成功讀到過資料時，資料端點回 404 顯示「節點版本過舊，請先升級」與手動的重新載入鈕，不再自動重試。其餘的資料端點失敗顯示後端訊息與 `logStr.retry`，並每秒自動再試。

#### Scenario: 遠端節點的資料端點回 404

- **WHEN** 已切到遠端節點，即時日誌的資料端點回 404，開即時日誌頁
- **THEN** 顯示「節點版本過舊，請先升級」，網址不含 `legacy=1`，該端點只請求 1 次。

### Requirement: 節點版本過舊的提示有三語

「節點版本過舊」提示 MUST 有三語：zh_TW「節點版本過舊，請先升級」、zh_CN「节点版本过旧，请先升级」、en_US `This node runs an older version. Upgrade it first.`；外框載入失敗訊息 MUST 有三語：zh_TW「選單與頁首載入失敗」、zh_CN「菜单与页首载入失败」、en_US `Failed to load the menu and header.`。這兩句的文字 MUST 由主控端提供，不取自節點的字典；三份 `messages*.properties` 的鍵集合相同。

#### Scenario: 英文介面連到舊版節點

- **WHEN** 語系 en_US、已切到遠端節點、`server/pageData` 回 404，開 `/adminPage/server`
- **THEN** 畫面文字為 `This node runs an older version. Upgrade it first.`。

### Requirement: 舊網址轉到站台資源頁

GET 或帶有效 `_csrf` 的 POST `/adminPage/www`、`/adminPage/password` MUST 回 302 到 `/adminPage/siteResource`，不帶 hash；已切到遠端節點時由主控端轉址、不轉發給節點；這兩個前綴下的資料端點（例如 `/adminPage/www/addOver`）不變。

#### Scenario: 本機開舊網址

- **WHEN** 已登入，不跟隨轉址，分別 GET `/adminPage/www`、`/adminPage/password`
- **THEN** 都回 302，`Location` 的路徑是 `/adminPage/siteResource`，不含 `#`。

#### Scenario: 切到遠端節點後開舊網址

- **WHEN** 已登入並切到遠端節點，不跟隨轉址，分別 GET `/adminPage/www`、`/adminPage/password`
- **THEN** 都回 302，`Location` 的路徑是 `/adminPage/siteResource`，不含 `#`；節點沒有收到這兩個請求。

### Requirement: 不提供舊頁資源與舊頁專用入口

系統 MUST NOT 提供舊頁的靜態檔與只有舊頁在叫的後端入口：`/js/adminPage/` 底下的檔案、`lib/ztree`、`lib/auto-line-number`、`lib/echarts`、`lib/vue`、`lib/base64`、`lib/layui`（CSS 與字型）、`/css/adminPage/base.css`、`/js/spa/dashboard.js`、`/img/向导.png`，以及 `log/tailCmd`、`login/getLocalType`；後台頁不發出任何網址含 `layui` 的請求。`lib/jsdifflib`、`lib/codemirror` 與 `/doc/api.html` 照舊提供。

#### Scenario: 請求舊靜態檔與舊入口

- **WHEN** 超管已登入，GET `/js/adminPage/base.js`、帶有效 `_csrf` POST `/adminPage/log/tailCmd`、GET `/img/向导.png`、GET 與帶有效 `_csrf` POST `/adminPage/login/getLocalType`、GET `/lib/layui/css/layui.css`、`/lib/layui/font/iconfont.woff2`、`/css/adminPage/base.css`
- **THEN** 都回 HTTP 404。

#### Scenario: 後台頁不載入 layui

- **WHEN** 超管已登入，開 `/adminPage/conf`
- **THEN** 網址含 `layui` 的請求（任何類型）0 次，`lib/codemirror` 的請求回 200。
