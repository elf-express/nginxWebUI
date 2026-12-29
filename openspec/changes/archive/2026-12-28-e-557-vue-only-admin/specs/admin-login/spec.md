## ADDED Requirements

### Requirement: noServer 頁有切回本機與登出

登入後的 `/adminPage/login/noServer` MUST 在 `#app` 內提供「切回本機」與「登出」兩個按鈕（三語），頁面 MUST NOT 載入 Vue 外框 `adminShell`。「切回本機」按下後 session 回到本機模式並離開 noServer 頁；「登出」送帶有效 `_csrf` 的 POST `/adminPage/login/loginOut`，成功後到 `/adminPage/login`。

#### Scenario: 節點連不上

- **WHEN** 已切到節點 N，N 連不上，開 `/adminPage/server`
- **THEN** 轉到 `/adminPage/login/noServer`，`#app` 內有 2 個按鈕，網址含 `adminShell` 的請求 0 次。

#### Scenario: 按切回本機

- **WHEN** 在 noServer 頁按「切回本機」，再開 `/adminPage/server`
- **THEN** 回 HTTP 200、顯示本機的列表。

#### Scenario: 按登出

- **WHEN** 在 noServer 頁按「登出」
- **THEN** `loginOut` 是 POST、帶 `_csrf`、回 302，之後開 `/adminPage/server` 被導到 `/adminPage/login`。

## MODIFIED Requirements

### Requirement: 登入頁與 noServer 有 Vue 版並預設顯示

`/adminPage/login` 與登入後的 `/adminPage/login/noServer` MUST 一律顯示 Vue 版，網址帶 `legacy=1` 也一樣、該參數不起作用；登入頁載入 login 入口，有 `#name`、`#pass`、`#code`、`#codeImg`，沒有 `#windowDiv`；noServer 在 `.ant-result` 內顯示 h1 `commonStr.error` 與內文 `loginStr.remoteError`，頁面 MUST NOT 含舊 header `.layui-header` 與舊選單 `.layui-side`，不載入 `adminShell`。

#### Scenario: 未登入開登入頁

- **WHEN** 未登入開 `/adminPage/login`
- **THEN** 載入 login 入口，有 `#name`、`#pass`、`#code`、`#codeImg`，沒有 `#windowDiv`。

#### Scenario: 登入後開 noServer

- **WHEN** 登入後開 `/adminPage/login/noServer`
- **THEN** `.ant-result` 內 h1 為 `commonStr.error`、內文為 `loginStr.remoteError`；沒有載入 `adminShell`（頁面沒有 `#adminShellApp` 或它是隱藏的）。

#### Scenario: 帶 `legacy=1` 仍是 Vue 版

- **WHEN** 未登入 GET `/adminPage/login?legacy=1`；登入後開 `/adminPage/login/noServer?legacy=1`
- **THEN** 前者回 HTTP 200，HTML 含 `id="app"` 與 `/js/spa/login.js`，`id="windowDiv"` 與 `/js/adminPage/` 各出現 0 次；後者 `#app .ant-result h1` 為 `commonStr.error`，`.layui-header`、`.layui-side` 數量都是 0。

### Requirement: 登入頁與 noServer 載入失敗顯示訊息

Vue 登入頁的 `login.js`、`/adminPage/login/pageData`，或 noServer 頁的 `noServer.js`、`/adminPage/login/pageData` 載入失敗時，系統 MUST 在原頁顯示載入失敗訊息與重新載入鈕，網址不變，MUST NOT 加 `legacy=1`、不自動重新載入；訊息與按鈕在字典可用時取自字典（三語），拿不到字典時為內建英文句 `Failed to load the page.` 與 `Reload`；Vue 登入頁 MUST NOT 請求 `/adminPage/i18n`。noServer 頁載入失敗時頁面 MUST 另有不靠 Vue 的登出鈕（頁面殼裡的表單，送帶有效 `_csrf` 的 POST `loginOut`）。

#### Scenario: 登入頁載入失敗

- **WHEN** 開 `/adminPage/login`，分別讓 `login.js` 回 404、`login/pageData` 回 500
- **THEN** 兩次都有載入失敗訊息與重新載入鈕，網址仍是 `/adminPage/login`、不含 `legacy=1`，`#windowDiv` 數量 0；`/adminPage/i18n` 請求 0 次，失敗的那個資源只請求 1 次。

#### Scenario: noServer 載入失敗

- **WHEN** 登入後開 `/adminPage/login/noServer`，`noServer.js` 回 404
- **THEN** 有載入失敗訊息與重新載入鈕，網址不變。

#### Scenario: noServer 的 `pageData` 失敗

- **WHEN** `noServer.js` 正常、`login/pageData` 回 500，登入後開 `/adminPage/login/noServer`
- **THEN** 有載入失敗訊息、重新載入鈕與登出鈕，網址不含 `legacy=1`；按登出鈕後到 `/adminPage/login`。

### Requirement: SSO 按鈕只在已設定時顯示

Vue 登入頁 MUST 只在 `login/pageData` 的 `ssoConfigured=true` 時顯示 SSO 按鈕，文字 `loginStr.ssoLogin`，連到同源的 `/adminPage/sso/redirect`。

#### Scenario: SSO 未設定

- **WHEN** SSO 未設定，開 Vue 登入頁
- **THEN** 沒有 SSO 按鈕。

#### Scenario: SSO 已設定

- **WHEN** `login/pageData` 回 `ssoConfigured:true`，開 Vue 登入頁
- **THEN** 有文字為 `loginStr.ssoLogin` 的 SSO 按鈕，`href` 為同源的 `/adminPage/sso/redirect`。

### Requirement: 未登入開 noServer 導向登入頁

沒有登入 session 時，`/adminPage/login/noServer` MUST 302 到 `/adminPage/login`，帶 `legacy=1` 也一樣（該參數不起作用）。

#### Scenario: 未登入

- **WHEN** 未登入 GET `/adminPage/login/noServer` 與 `/adminPage/login/noServer?legacy=1`
- **THEN** 兩者都 302 到 `/adminPage/login`。

#### Scenario: 已登入

- **WHEN** 登入後 GET `/adminPage/login/noServer`
- **THEN** 回 200。

### Requirement: 登入頁的台灣用語與英文文案

`loginStr` 的 zh_TW 11 個鍵與 en_US 5 個鍵 MUST 逐字等於下列情境所列的值，簡中不改。

#### Scenario: 繁體中文字典

- **WHEN** 讀 zh_TW 的 properties
- **THEN** `loginStr.name` 為「帳號」、`loginStr.error1` 為「帳號未填寫」、`loginStr.backError2` 為「帳號或密碼錯誤」、`loginStr.backError5` 為「帳號不存在」、`loginStr.remember` 為「記住我」、`loginStr.authCode` 為「兩步驟驗證碼」、`loginStr.backError6` 為「兩步驟驗證碼不正確」、`loginStr.googleAuth` 為「Google 兩步驟驗證」、`loginStr.remoteError` 為「無法連線到遠端服務」、`loginStr.repeatPass` 為「再次輸入密碼」、`loginStr.error4` 為「密碼複雜度太低」。

#### Scenario: 英文字典

- **WHEN** 讀 en_US 的 properties
- **THEN** `loginStr.backError2` 為 `Incorrect username or password.`、`loginStr.remember` 為 `Remember me`、`loginStr.repeatPass` 為 `Confirm password`、`loginStr.error4` 為 `The password is not complex enough.`、`loginStr.tips` 為 `The password must be at least 8 characters and include uppercase letters, lowercase letters, and numbers.`。

#### Scenario: 繁體中文畫面

- **WHEN** 語言為 zh_TW，開登入頁
- **THEN** 有 label「帳號」與「記住我」。

## REMOVED Requirements

### Requirement: 登入頁與 noServer 能回舊頁

**Reason**: 舊登入頁 `login/index.html`、舊 noServer 頁 `login/noServer.html` 與 `js/adminPage/login/index.js` 拿掉，沒有舊頁可回。

**Migration**: 無（一律用預設網址的 Vue 版；帶 `legacy=1` 的結果由需求「登入頁與 noServer 有 Vue 版並預設顯示」的新情境驗）。

## RENAMED Requirements

- FROM: `### Requirement: 登入頁與 noServer 載入失敗自動回舊頁`
- TO: `### Requirement: 登入頁與 noServer 載入失敗顯示訊息`
