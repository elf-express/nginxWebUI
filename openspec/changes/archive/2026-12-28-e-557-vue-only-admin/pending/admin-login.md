## Purpose

記錄後台登入頁與 noServer 頁的行為：兩頁都是 Vue 版，網址帶 `legacy=1` 也一樣，載入失敗時留在原頁顯示訊息；登入、兩步驗證、初始化、登出與切換語言的規則，noServer 頁的切回本機與登出，以及台灣用語與英文文案。

## Requirements

### Requirement: 記住我只在勾選時保存

`login` MUST 只在帶 `remember=1` 且登入成功時回 `autoKey`。Vue 登入頁有勾「記住我」時把 `autoKey` 與 `time` 存進 localStorage，沒勾時兩個都移除。

#### Scenario: 沒勾記住我

- **WHEN** 在 Vue 登入頁不勾 `#remember` 登入成功
- **THEN** 回應沒有 `autoKey`，localStorage 沒有 `autoKey` 與 `time`，資料庫的 `autoKey` 不變。

#### Scenario: 有勾記住我

- **WHEN** 在 Vue 登入頁勾 `#remember` 登入成功
- **THEN** `login` 的參數有 `remember=1`；回應有 `autoKey`，localStorage 有 `autoKey` 與 `time`。

### Requirement: 初始化需要驗證碼

`addAdmin` MUST 帶正確的圖形驗證碼 `code`，否則回 `loginStr.backError1`、不建立管理員；驗證碼比對後 MUST 銷毀。初始化表單 MUST 有驗證碼欄。

#### Scenario: 不帶驗證碼

- **WHEN** 還沒有管理員，呼叫 `addAdmin` 不帶 `code`
- **THEN** 回 `loginStr.backError1`，管理員 0 筆。

#### Scenario: 驗證碼正確

- **WHEN** 還沒有管理員，呼叫 `addAdmin` 帶正確的 `code` 與合格的名稱、密碼
- **THEN** 初始化成功。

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

### Requirement: 匿名頁不洩漏版本號與節點名稱

靜態資源網址 `?v=` 用的 `jsrandom` MUST 是啟動時產生的隨機字串，不是版號；`getLocalType` 在沒有登入 session 時 MUST 回 `success:false`，不回節點名稱。

#### Scenario: 匿名開登入頁

- **WHEN** 未登入 GET `/adminPage/login`
- **THEN** 回應不含目前版號。

#### Scenario: 重新啟動

- **WHEN** 重新啟動服務
- **THEN** `jsrandom` 的值改變。

#### Scenario: 匿名查節點

- **WHEN** 未登入 POST `/adminPage/login/getLocalType`
- **THEN** 回 `success:false`，沒有節點描述。
