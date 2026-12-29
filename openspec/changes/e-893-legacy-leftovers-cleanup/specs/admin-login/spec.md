## MODIFIED Requirements

### Requirement: 登入相關端點只接受 POST

`/adminPage/login/` 底下的 `login`、`getAuth`、`getCredit`、`autoLogin`、`addAdmin`、`changeLang`、`loginOut` MUST 只接受 POST，GET 回 405；`getCode`、`getRemoteCode`、`pageData`，以及登入頁與 noServer 兩頁，MUST 可以 GET。

#### Scenario: 以 GET 登入

- **WHEN** GET `/adminPage/login/login?name=…&pass=…&code=…`
- **THEN** 回 405，沒有登入。

#### Scenario: 以 GET 取驗證碼圖

- **WHEN** GET `/adminPage/login/getCode`
- **THEN** 回驗證碼圖。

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
