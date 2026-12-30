# admin-login Specification

## Purpose

記錄後台登入頁與 noServer 頁的行為：兩頁都是 Vue 版，網址帶 `legacy=1` 也一樣，載入失敗時留在原頁顯示訊息；登入、兩步驗證、初始化、登出與切換語言的規則，noServer 頁的切回本機與登出，以及台灣用語與英文文案。

## Requirements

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

### Requirement: 登入頁公開資料端點

系統 MUST 提供未登入也能 GET 的 `/adminPage/login/pageData`，回 `success:true`，`obj` 恰有 `initialized`、`lang`、`ssoConfigured`、`messages`；`messages` 的鍵都以 `loginStr.`、`commonStr.`、`spaStr.`、`shellStr.` 開頭；回應 MUST NOT 含目前版號；`ssoConfigured` 表示 SSO 是否已設定。

#### Scenario: 未登入讀取

- **WHEN** 未登入 GET `/adminPage/login/pageData`
- **THEN** `success:true`，`obj` 恰有 `initialized`、`lang`、`ssoConfigured`、`messages`；`messages` 的鍵都以 `loginStr.`、`commonStr.`、`spaStr.`、`shellStr.` 開頭；回應不含目前版號。

#### Scenario: SSO 未設定

- **WHEN** SSO 未設定，GET `/adminPage/login/pageData`
- **THEN** `ssoConfigured` 為 `false`。

#### Scenario: SSO 已設定

- **WHEN** 以 `sso/*` 設好 SSO 後，GET `/adminPage/login/pageData`
- **THEN** `ssoConfigured` 為 `true`。

### Requirement: 登入表單

Vue 登入頁 MUST 以 `loginStr.title1` 為標題，提供帳號（`#name`）、密碼（`#pass`）、驗證碼（`#code`）三欄，各有對應的 `<label for>`；`#passToggle` 是切換顯示密碼的按鈕，驗證碼圖可以更換。帳號、密碼、驗證碼都對時依序送 `getAuth`、`login`，成功後到 `/adminPage/monitor`；帳號或密碼錯時在卡片頂部的 Alert（`role="alert"`）顯示 `loginStr.backError2`、換驗證碼圖並清空 `#code`。

#### Scenario: 標題、欄位與登入按鈕

- **WHEN** 開 Vue 登入頁
- **THEN** 標題為 `loginStr.title1`，三欄各有 `<label for>`，以按鈕角色、名稱符合 `/登入|登录/` 找得到登入鈕。

#### Scenario: 顯示與隱藏密碼

- **WHEN** 按 `#passToggle`（按鈕，`aria-label` 為 `loginStr.showPass`），再按一次
- **THEN** 第一次按後 `#pass` 變 `type=text`、`#passToggle` 的 `aria-pressed=true`；再按後 `#pass` 回 `type=password`。

#### Scenario: 更換驗證碼圖

- **WHEN** 按 `commonStr.refreshCaptcha` 按鈕
- **THEN** 驗證碼圖片的網址改變。

#### Scenario: 填對登入

- **WHEN** 填對帳號、密碼、驗證碼並登入
- **THEN** 依序送出 `getAuth`、`login`，到 `/adminPage/monitor`。

#### Scenario: 帳號或密碼錯

- **WHEN** 帳號或密碼填錯、驗證碼填對並登入
- **THEN** Alert 為 `loginStr.backError2`，換了驗證碼圖，`#code` 清空。

### Requirement: 兩步驗證在同一張卡片的第二步

已啟用兩步驗證的帳號通過帳號、密碼、驗證碼後，Vue 登入頁 MUST 在同一張卡片顯示第二步，MUST NOT 開對話框：顯示 `loginStr.step2` 與 `loginStr.googleAuth`，帳號、密碼、驗證碼三欄不可見，焦點在 `#codeInput`；按 `commonStr.close` 回第一步，不送 `login`，三欄的值都保留。

#### Scenario: 進第二步

- **WHEN** 已啟用兩步驗證的帳號填對帳號、密碼、驗證碼並登入
- **THEN** 卡片顯示 `loginStr.step2` 與 `loginStr.googleAuth`，三欄不可見，沒有 `[role="dialog"]`；焦點在 `#codeInput`，它有 `inputmode="numeric"`、`autocomplete="one-time-code"`、`maxlength="6"`。

#### Scenario: 按 Enter 送出兩步驗證碼

- **WHEN** 在第二步的 `#codeInput` 填當期的兩步驗證碼並按 Enter
- **THEN** 登入成功。

#### Scenario: 關閉第二步

- **WHEN** 在第二步按 `commonStr.close`
- **THEN** 回第一步，沒有送出 `login`，帳號、密碼、驗證碼三欄的值都在。

### Requirement: 初始化管理員表單

`login/pageData` 回 `initialized:false` 時，Vue 登入頁 MUST 在同一張卡片顯示初始化表單：`loginStr.title2`、帳號、密碼、重複密碼、`loginStr.tips`、驗證碼、語言鈕、`loginStr.add`。帳號空、密碼空、兩次密碼不同時顯示欄位錯誤、不送請求；合格時送 `addAdmin`，帶 `name`、`pass`、`code`，成功整頁重新載入，失敗顯示後端訊息、不重新載入。語言鈕能以 POST `changeLang` 切換語言，成功整頁重新載入。

#### Scenario: 顯示初始化表單

- **WHEN** `login/pageData` 回 `initialized:false`，開 Vue 登入頁
- **THEN** 同一張卡片有 `loginStr.title2`、帳號、密碼、重複密碼、`loginStr.tips`、驗證碼、語言鈕、`loginStr.add`，沒有 `#name` 與 `[role="dialog"]`。

#### Scenario: 欄位檢查不通過

- **WHEN** 分別以帳號空、密碼空、兩次密碼不同送出
- **THEN** `#adminName`、`#adminPass`、`#repeatPass` 下方各為 `loginStr.error1`、`loginStr.error2`、`loginStr.error3`，沒有請求。

#### Scenario: 初始化成功

- **WHEN** 填合格的內容送出，`addAdmin` 回成功
- **THEN** `addAdmin` 帶 `name`、`pass`、`code`，整頁重新載入。

#### Scenario: 初始化失敗

- **WHEN** 填合格的內容送出，`addAdmin` 回 `{success:false,msg:"x"}`
- **THEN** 卡片頂部的 Alert 為 `x`，沒有重新載入。

#### Scenario: 切換語言

- **WHEN** 按語言鈕，選 `English` 提交
- **THEN** 送出 POST `changeLang`，`lang=en_US`；成功後整頁重新載入。

### Requirement: 登入頁照字面顯示資料

Vue 登入頁 MUST 照字面顯示後端回的訊息，不當成 HTML 執行。

#### Scenario: 訊息含 HTML

- **WHEN** `getAuth` 回 `msg` 為 `<img src=x onerror=window.__x=1>`
- **THEN** 卡片頂部的 Alert 照字面顯示這段文字，`window.__x` 仍是 undefined。

### Requirement: 欄位錯誤與送出中狀態

Vue 登入頁前端檢查的錯誤 MUST 顯示在該欄下方（antd 錯誤狀態，該欄 `aria-invalid="true"`）；後端 `msg` MUST 顯示在卡片頂部的 Alert（`role="alert"`），等於字典 `loginStr.backError1` 時改顯示在驗證碼欄下方；送出中按鈕 MUST 為 `disabled`、有 loading、文字不變。

#### Scenario: 帳號或密碼留空

- **WHEN** 登入表單帳號留空送出，或密碼留空送出，之後補上
- **THEN** 帳號留空時 `#name` 為無效狀態、下方顯示 `loginStr.error1`、沒有請求；密碼留空時 `#pass` 下方顯示 `loginStr.error2`；補上後錯誤消失。

#### Scenario: 登入時驗證碼錯

- **WHEN** `getAuth` 回 `loginStr.backError1`
- **THEN** 訊息在 `#code` 下方，`#code` 有 `aria-invalid="true"`，沒有 Alert。

#### Scenario: 初始化時驗證碼錯

- **WHEN** `addAdmin` 回 `loginStr.backError1`
- **THEN** 訊息在 `#adminCode` 下方。

#### Scenario: 送出中

- **WHEN** `getAuth`、`addAdmin`、`login` 的回應各延遲 2 秒
- **THEN** 期間對應的登入鈕、`loginStr.add` 鈕、`commonStr.submit` 鈕為 `disabled` 且有 loading，登入鈕名稱仍符合 `/登入|登录/`；回應後可再按。

### Requirement: 登入殼照字面輸出網址來源

Vue 登入頁與 noServer 頁的 HTML 殼 `login/spa.html`、`login/noServerSpa.html` 輸出網址前綴 ctx 時（含 CSS `<link>`）MUST 跳脫，不得讓 ctx 的內容變成 HTML。

#### Scenario: ctx 含引號與標籤

- **WHEN** 以 ctx `//a'"<b>` 渲染 `login/spa.html`、`login/noServerSpa.html`
- **THEN** 兩份輸出（含 CSS `<link>`）都沒有未跳脫的 `'"<b>`。

### Requirement: 兩步驗證輸錯後可以重試

Vue 登入頁在第二步送出的 `login` 失敗時，卡片 MUST 回第一步，清空並聚焦 `#code`、換驗證碼圖、顯示後端訊息，使用者可以重填後登入。

#### Scenario: 輸錯後重試

- **WHEN** 已啟用兩步驗證的帳號在第二步輸錯碼送出，再重填驗證碼與正確的兩步驗證碼
- **THEN** 輸錯後顯示 `loginStr.backError6`、回第一步、換了驗證碼圖，焦點在空的 `#code`；重填後登入成功。

### Requirement: 登入表單按 Enter 送出且不重複送出

Vue 登入表單的帳號、密碼、驗證碼三欄按 Enter MUST 送出；輸入法組字中按 Enter MUST NOT 送出；送出中再按 MUST NOT 再送。

#### Scenario: 帳號欄按 Enter

- **WHEN** 三欄都填好，在 `#name` 按 Enter
- **THEN** 送出 `getAuth`。

#### Scenario: 組字中按 Enter

- **WHEN** 欄位觸發 `compositionstart` 後按 Enter
- **THEN** 沒有請求。

#### Scenario: 送出中連按

- **WHEN** `getAuth` 的回應延遲 2 秒，連按 Enter 3 次
- **THEN** 只有 1 個 `getAuth` 請求。

### Requirement: 記住我只在勾選時保存

`login` MUST 只在帶 `remember=1` 且登入成功時回 `autoKey`。Vue 登入頁有勾「記住我」時把 `autoKey` 與 `time` 存進 localStorage，沒勾時兩個都移除。

#### Scenario: 沒勾記住我

- **WHEN** 在 Vue 登入頁不勾 `#remember` 登入成功
- **THEN** 回應沒有 `autoKey`，localStorage 沒有 `autoKey` 與 `time`，資料庫的 `autoKey` 不變。

#### Scenario: 有勾記住我

- **WHEN** 在 Vue 登入頁勾 `#remember` 登入成功
- **THEN** `login` 的參數有 `remember=1`；回應有 `autoKey`，localStorage 有 `autoKey` 與 `time`。

### Requirement: 自動登入時不顯示登入表單

localStorage 有 7 天內的 `autoKey` 時，Vue 登入頁 MUST 只顯示 loading 並送 `autoLogin`；失敗（含網路錯誤、HTTP 500）時 MUST 移除 `autoKey`、`time`，再顯示登入表單。

#### Scenario: 憑證有效

- **WHEN** localStorage 有 7 天內且有效的 `autoKey`，開 Vue 登入頁
- **THEN** 過程中 `#name` 不可見，最後到 `/adminPage/monitor`。

#### Scenario: 憑證無效

- **WHEN** localStorage 有 7 天內但無效的 `autoKey`，開 Vue 登入頁，之後重新整理
- **THEN** 顯示登入表單，`autoKey`、`time` 都移除；重新整理後沒有送 `autoLogin`。

### Requirement: SSO 按鈕只在已設定時顯示

Vue 登入頁 MUST 只在 `login/pageData` 的 `ssoConfigured=true` 時顯示 SSO 按鈕，文字 `loginStr.ssoLogin`，連到同源的 `/adminPage/sso/redirect`。

#### Scenario: SSO 未設定

- **WHEN** SSO 未設定，開 Vue 登入頁
- **THEN** 沒有 SSO 按鈕。

#### Scenario: SSO 已設定

- **WHEN** `login/pageData` 回 `ssoConfigured:true`，開 Vue 登入頁
- **THEN** 有文字為 `loginStr.ssoLogin` 的 SSO 按鈕，`href` 為同源的 `/adminPage/sso/redirect`。

### Requirement: 初始化密碼規則前後端一致

Vue 初始化表單的密碼 MUST 有大寫字母、小寫字母與數字，長度 8–100 字，與後端 `addAdmin` 的規則相同；不合時顯示 `loginStr.tips`、不送請求。

#### Scenario: 缺大寫字母

- **WHEN** 初始化密碼填 `abcd1234` 送出
- **THEN** 顯示 `loginStr.tips`，沒有請求。

#### Scenario: 合格密碼

- **WHEN** 初始化密碼填 `Abcd1234`，其他欄位合格，送出
- **THEN** 送出 `addAdmin`。

### Requirement: 初始化只能建立一個超管

`addAdmin` 的「是否已有管理員」檢查與寫入 MUST 是原子的：同時多個請求最多建立一個管理員，其餘回 `loginStr.backError4`。

#### Scenario: 兩個請求同時初始化

- **WHEN** 還沒有管理員，兩個請求各用自己的 session 與正確驗證碼同時呼叫 `addAdmin`
- **THEN** 管理員只有 1 筆，其中一個請求回 `loginStr.backError4`。

### Requirement: 初始化需要驗證碼

`addAdmin` MUST 帶正確的圖形驗證碼 `code`，否則回 `loginStr.backError1`、不建立管理員；驗證碼比對後 MUST 銷毀。初始化表單 MUST 有驗證碼欄。

#### Scenario: 不帶驗證碼

- **WHEN** 還沒有管理員，呼叫 `addAdmin` 不帶 `code`
- **THEN** 回 `loginStr.backError1`，管理員 0 筆。

#### Scenario: 驗證碼正確

- **WHEN** 還沒有管理員，呼叫 `addAdmin` 帶正確的 `code` 與合格的名稱、密碼
- **THEN** 初始化成功。

### Requirement: 登入失敗次數限制

同一名稱在 `login`、`getAuth`、`getCredit` 合計連續 5 次帳密或兩步驗證碼錯，MUST 鎖 15 分鐘。檢查順序：驗證碼、鎖定、密碼、兩步驗證碼。鎖住時驗證碼正確的請求回 `loginStr.locked`（含剩餘分鐘）；驗證碼錯回 `loginStr.backError1`、不計數；`login`、`getCredit` 成功歸零。不存在的名稱 MUST 同樣計數鎖定，相同失敗歷程的狀態碼、訊息、剩餘分鐘與帳號存不存在無關。名稱表以去前後空白的名稱為鍵，決定對外回應，最多 10,000 個：滿了只清最後失敗已滿 15 分鐘的，沒得清就不記新名稱。既有帳號另以帳號 id 計數鎖定，沒有上限、不被清；名稱沒記進名稱表而帳號已鎖時不回 `loginStr.locked`，正確帳密也登不進，回應同密碼錯 `loginStr.backError2`，照樣做一次密碼比對。登入以輸入原值比對帳號名稱。

#### Scenario: 連錯 5 次後鎖定

- **WHEN** 某帳號以正確驗證碼、錯密碼呼叫 `getAuth` 5 次，第 6 次用正確密碼
- **THEN** 第 6 次回 `loginStr.locked`；另一個帳號不受影響。

#### Scenario: 鎖住時驗證碼錯

- **WHEN** 帳號已鎖，以錯的驗證碼呼叫 `getAuth`
- **THEN** 回 `loginStr.backError1`。

#### Scenario: 鎖定滿 15 分鐘

- **WHEN** 帳號鎖定後過了 15 分鐘，以正確密碼登入
- **THEN** 登入成功。

#### Scenario: 只有驗證碼錯不會鎖定

- **WHEN** 某帳號驗證碼錯 10 次，再以正確的驗證碼與密碼登入
- **THEN** 登入成功。

#### Scenario: 名稱表記滿不影響已有紀錄的名稱

- **WHEN** 帳號 A 已鎖、帳號 B 錯 4 次、某個不存在的名稱也已鎖，再以不存在的名稱在 15 分鐘內把名稱表記滿 10,000 個
- **THEN** A 用正確密碼仍回 `loginStr.locked`；B 再錯 1 次即鎖；記滿前已鎖的不存在名稱仍回 `loginStr.locked`，剩餘分鐘與 A 相同。

#### Scenario: 名稱表記滿後的既有帳號

- **WHEN** 名稱表記滿後，沒失敗過的既有帳號 C 先以正確密碼登入，再錯 5 次，接著以正確密碼登入，滿 15 分鐘後再以正確密碼登入
- **THEN** 第一次成功；錯 5 次後的正確密碼回 `loginStr.backError2`、沒有登入；滿 15 分鐘後成功。

#### Scenario: 名稱表記滿後看不出帳號是否存在

- **WHEN** 名稱表記滿後，既有帳號 D 與不存在的名稱 X 同時各錯 6 次；過了 15 分鐘，兩者各再錯 5 次，然後各送第 6 次
- **THEN** 前 6 次兩者每次都回 `loginStr.backError2`；過了 15 分鐘後的第 6 次兩者都回 `loginStr.locked`，剩餘分鐘相同。

#### Scenario: 名稱表沒記滿時看不出帳號是否存在

- **WHEN** 名稱表沒記滿，既有帳號與不存在的名稱各錯 6 次
- **THEN** 第 6 次兩者都回 `loginStr.locked`，剩餘分鐘相同。

#### Scenario: 名稱前後空白合併計數

- **WHEN** 以 ` bob`（前面有一個空白）錯 5 次，再以 `bob` 與正確密碼登入
- **THEN** 回 `loginStr.locked`。

#### Scenario: 以輸入原值比對名稱

- **WHEN** 帳號 `bob` 沒有失敗紀錄，以 ` bob`（前面有一個空白）與正確密碼登入
- **THEN** 結果依資料庫以輸入原值比對名稱而定，不先去空白；SQLite 為帳密錯。

### Requirement: 自動登入憑證有期限

`autoLogin` MUST 只接受距最後核發或使用 7 天內的 `autoKey`，通過時把時間更新為現在；沒有時間紀錄的 `autoKey` MUST 視為過期。

#### Scenario: 超過 7 天

- **WHEN** 帳號的 `autoKeyTime` 是 8 天前，以它的 `autoKey` 呼叫 `autoLogin`
- **THEN** 失敗。

#### Scenario: 7 天內

- **WHEN** 帳號的 `autoKeyTime` 是 6 天前，以它的 `autoKey` 呼叫 `autoLogin`
- **THEN** 成功，`autoKeyTime` 更新為現在。

#### Scenario: 沒有時間紀錄

- **WHEN** 帳號的 `autoKeyTime` 是 null，以它的 `autoKey` 呼叫 `autoLogin`
- **THEN** 失敗。

### Requirement: 記住我在多台裝置互不影響

帶 `remember=1` 登入時，期限內的 `autoKey` MUST 沿用、不換新；SSO 登入 MUST NOT 改 `autoKey`。

#### Scenario: 兩台裝置都勾記住我

- **WHEN** 裝置 A 勾記住我登入取得 `autoKey` 為 `K`，裝置 B 再以同一帳號勾記住我登入
- **THEN** B 也取得 `K`，A 以 `K` 呼叫 `autoLogin` 成功。

#### Scenario: 之後以 SSO 登入

- **WHEN** 帳號的 `autoKey` 為 `K`，同一帳號以 SSO 登入
- **THEN** 資料庫的 `autoKey` 仍是 `K`。

### Requirement: 切換全站語言限超管

`changeLang` MUST 帶有效的 CSRF token，否則回 403。已有管理員時 MUST 只有超管能切換，還沒有管理員時任何人都可以，其餘回 `success:false`、`loginStr.notPermission`；語言值不合法時回 `success:true`。被拒或語言值不合法時，語言設定 MUST 不變。

#### Scenario: 受限帳號與未登入

- **WHEN** 已有管理員，受限帳號、未登入者各帶有效 token POST `changeLang`（`lang=en_US`）
- **THEN** 兩者都回 `success:false`、`loginStr.notPermission`，語言設定不變。

#### Scenario: 超管切換

- **WHEN** 超管帶有效 token POST `changeLang`（`lang=en_US`）
- **THEN** 成功，語言設定改變。

#### Scenario: 超管不帶 token

- **WHEN** 超管不帶 token POST `changeLang`
- **THEN** 回 403，語言設定不變。

#### Scenario: 還沒有管理員

- **WHEN** 還沒有管理員，未登入先 GET `/adminPage/login` 取得 `NWUI_CSRF`，再分別帶 token、不帶 token POST `changeLang`
- **THEN** 帶 token 成功；不帶 token 回 403。

#### Scenario: 語言值不合法

- **WHEN** 超管帶有效 token POST `changeLang`（`lang=xx`）
- **THEN** 回 `success:true`，語言設定不變。

### Requirement: 登出只接受帶 CSRF token 的 POST

`/adminPage/login/loginOut` MUST 只接受帶有效 CSRF token 的 POST，清掉帳號的 `autoKey` 與 `autoKeyTime`、清空 session，302 到 `/adminPage/login`；沒有 session 時直接 302 到 `/adminPage/login`；後台切到遠端節點時也 MUST NOT 把登出轉發給遠端節點。

#### Scenario: 錯誤的方法或缺少 token

- **WHEN** 已登入，以 GET 呼叫 `loginOut`，或以 POST 不帶 token 呼叫
- **THEN** GET 回 405，不帶 token 的 POST 回 403，兩者之後都仍是登入狀態。

#### Scenario: 帶 token 登出

- **WHEN** 已登入，帶有效 token POST `loginOut`
- **THEN** 302 到 `/adminPage/login`，session 失效，資料庫的 `autoKey` 為空。

#### Scenario: 未登入時登出

- **WHEN** 未登入 POST `loginOut`
- **THEN** 302 到 `/adminPage/login`，沒有 500。

#### Scenario: 遠端模式登出

- **WHEN** 後台已切到遠端節點，帶有效 token POST `loginOut`
- **THEN** 遠端節點收到 0 個請求。

### Requirement: 管理員名稱格式檢查

`admin/addOver` 與 `login/addAdmin` MUST 只接受去前後空白後 1–64 字、沒有控制字元、不含 `<>"'&\` 的名稱，否則回 `success:false`、`adminStr.nameInvalid`。只在新增或名稱有改時檢查與去空白；既有資料不遷移，既有的不合格名稱 MUST 仍能登入。

#### Scenario: 名稱含 HTML

- **WHEN** 以名稱 `<img src=x>` 新增管理員
- **THEN** 回 `adminStr.nameInvalid`，沒有新增。

#### Scenario: 名稱前後有空白

- **WHEN** 以名稱 `  bob  `（前後各兩個空白）新增管理員
- **THEN** 存成 `bob`。

#### Scenario: 名稱太長

- **WHEN** 以 65 字的名稱新增管理員
- **THEN** 回 `adminStr.nameInvalid`。

#### Scenario: 既有的不合格名稱

- **WHEN** 既有帳號的名稱不合格，以它登入，或編輯它而不改名稱
- **THEN** 登入成功，編輯存檔成功。

### Requirement: 登入後換 session 識別碼

密碼登入、`autoLogin`、SSO 登入成功時，系統 MUST 換新的 session 識別碼，並重新產生 CSRF token；登入前的識別碼 MUST NOT 帶有登入狀態。

#### Scenario: 登入前的 cookie 不能用

- **WHEN** 記下登入前的 session cookie，登入成功後，另以登入前的 cookie 值請求 `/adminPage/basic`
- **THEN** 登入後的 session cookie 值與登入前不同；以登入前的值請求被導到登入頁。

### Requirement: 登入頁免登入範圍精確比對

後台依路徑可以免登入、免 CSRF 檢查的，MUST 只有 `/adminPage/login`、`/adminPage/login/` 底下，以及精確的 `/adminPage/sso/code`、`/adminPage/sso/redirect`；MUST 以正規化後的路徑判斷，路徑其他位置出現 `adminpage/login` 不算。

#### Scenario: 路徑中間含 adminpage/login

- **WHEN** 未登入 GET `/adminPage/basic/adminpage/login`
- **THEN** 302 到登入頁，沒有執行 controller。

#### Scenario: 登入頁底下的端點

- **WHEN** 未登入 GET `/adminPage/login/pageData`
- **THEN** 回 200。

### Requirement: 登入參數缺漏時回錯誤

`login` 與 `getCredit` 不帶 `code` 時 MUST 回 `loginStr.backError1`；帳號的 `auth` 為 null 時 MUST 當成沒啟用兩步驗證。

#### Scenario: 不帶驗證碼

- **WHEN** 分別呼叫 `login`、`getCredit`，都不帶 `code`
- **THEN** 都回 HTTP 200、`loginStr.backError1`。

#### Scenario: auth 為 null

- **WHEN** 資料庫裡帳號的 `auth` 為 null，以正確的帳號、密碼、驗證碼分別呼叫 `login`、`getCredit`
- **THEN** 都成功。

### Requirement: 登入相關端點只接受 POST

`/adminPage/login/` 底下的 `login`、`getAuth`、`getCredit`、`autoLogin`、`addAdmin`、`changeLang`、`loginOut` MUST 只接受 POST，GET 回 405；`getCode`、`getRemoteCode`、`pageData`，以及登入頁與 noServer 兩頁，MUST 可以 GET。

#### Scenario: 以 GET 登入

- **WHEN** GET `/adminPage/login/login?name=…&pass=…&code=…`
- **THEN** 回 405，沒有登入。

#### Scenario: 以 GET 取驗證碼圖

- **WHEN** GET `/adminPage/login/getCode`
- **THEN** 回驗證碼圖。

### Requirement: 兩步驗證碼不能重複使用

`login`、`getCredit` 對同一帳號，同一或更早時間窗的兩步驗證碼 MUST 只收一次，再用回 `loginStr.backError6` 並計入登入失敗次數；可收的是當期與前後各一個時間窗的碼。使用紀錄每個帳號一筆、沒有上限，MUST NOT 被其他帳號擠掉。管理員頁的 `testAuth` 不受影響。

#### Scenario: 重複使用同一個碼

- **WHEN** 以當期碼登入成功後，用同一個碼再登入，然後用下一個時間窗的碼登入
- **THEN** 同一個碼再登入回 `loginStr.backError6`；下一個時間窗的碼登入成功。

#### Scenario: testAuth 重複使用

- **WHEN** 以同一個碼呼叫 `testAuth` 兩次
- **THEN** 兩次都通過。

#### Scenario: 大量帳號不會擠掉紀錄

- **WHEN** 帳號 A 用過某個時間窗的碼，之後 10,000 個其他帳號各記下同一個時間窗；A 再用該時間窗的碼，第 10,002 個帳號也以該時間窗的碼驗證兩次
- **THEN** A 仍被拒；第 10,002 個帳號首次通過、再用被拒。

### Requirement: 匿名頁不洩漏版本號與節點名稱

靜態資源網址 `?v=` 用的 `jsrandom` MUST 是啟動時產生的隨機字串，不是版號。

#### Scenario: 匿名開登入頁

- **WHEN** 未登入 GET `/adminPage/login`
- **THEN** 回應不含目前版號。

#### Scenario: 重新啟動

- **WHEN** 重新啟動服務
- **THEN** `jsrandom` 的值改變。

#### Scenario: 匿名查節點

- **WHEN** 未登入 POST `/adminPage/login/getLocalType`
- **THEN** 回 HTTP 404，沒有節點描述。

### Requirement: 未登入開 noServer 導向登入頁

沒有登入 session 時，`/adminPage/login/noServer` MUST 302 到 `/adminPage/login`，帶 `legacy=1` 也一樣（該參數不起作用）。

#### Scenario: 未登入

- **WHEN** 未登入 GET `/adminPage/login/noServer` 與 `/adminPage/login/noServer?legacy=1`
- **THEN** 兩者都 302 到 `/adminPage/login`。

#### Scenario: 已登入

- **WHEN** 登入後 GET `/adminPage/login/noServer`
- **THEN** 回 200。

### Requirement: 登入頁的台灣用語與英文文案

`loginStr` 的 zh_TW 10 個鍵與 en_US 4 個鍵 MUST 逐字等於下列情境所列的值，簡中不改。

#### Scenario: 繁體中文字典

- **WHEN** 讀 zh_TW 的 properties
- **THEN** `loginStr.name` 為「帳號」、`loginStr.error1` 為「帳號未填寫」、`loginStr.backError2` 為「帳號或密碼錯誤」、`loginStr.backError5` 為「帳號不存在」、`loginStr.remember` 為「記住我」、`loginStr.authCode` 為「兩步驟驗證碼」、`loginStr.backError6` 為「兩步驟驗證碼不正確」、`loginStr.googleAuth` 為「Google 兩步驟驗證」、`loginStr.remoteError` 為「無法連線到遠端服務」、`loginStr.repeatPass` 為「再次輸入密碼」。

#### Scenario: 英文字典

- **WHEN** 讀 en_US 的 properties
- **THEN** `loginStr.backError2` 為 `Incorrect username or password.`、`loginStr.remember` 為 `Remember me`、`loginStr.repeatPass` 為 `Confirm password`、`loginStr.tips` 為 `The password must be at least 8 characters and include uppercase letters, lowercase letters, and numbers.`。

#### Scenario: 繁體中文畫面

- **WHEN** 語言為 zh_TW，開登入頁
- **THEN** 有 label「帳號」與「記住我」。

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

### Requirement: noServer 頁從上一頁回來時按鈕可以再按

`/adminPage/login/noServer` 按「切回本機」或「登出」成功離開後，瀏覽器以上一頁從 bfcache 還原這一頁時（`pageshow` 的 `persisted` 為 `true`），頁面 MUST 把兩個按鈕恢復可按（都沒有 `disabled`、`ant-btn-loading`），並 MUST 清掉頁內錯誤；`persisted` 不是 `true` 的 `pageshow` MUST NOT 改變按鈕狀態；不是從 bfcache 回來時照舊重新載入。

#### Scenario: 切回本機後按上一頁

- **WHEN** 已登入、本機模式、bfcache 開，開 noServer 頁，按「切回本機」到 `/adminPage/monitor` 後按上一頁
- **THEN** 網址是 `/adminPage/login/noServer`、頁面沒有重新載入，兩個按鈕可按；再按「切回本機」，`remote/change` 共送出 2 次，到 `/adminPage/monitor`。

#### Scenario: 登出後按上一頁

- **WHEN** 同上，改按「登出」到 `/adminPage/login` 後按上一頁
- **THEN** 頁面沒有重新載入，兩個按鈕可按、沒有錯誤提示；再按「登出」，`loginOut` 共送出 2 次，停在 `/adminPage/login`。

#### Scenario: 沒有 bfcache 時重新載入

- **WHEN** bfcache 關，同情境「切回本機後按上一頁」做到按上一頁
- **THEN** 頁面重新載入，兩個按鈕可按。
