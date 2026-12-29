# sso-settings-page Specification

## Purpose

記錄後台 SSO 設定頁（`/adminPage/sso`）的欄位與儲存行為，包含回呼位址欄開頁時的預填值、能不能編輯，以及儲存時送出的內容。

## Requirements

### Requirement: SSO 回呼位址可編輯

SSO 頁的回呼位址欄 MUST 可以編輯，儲存時送出欄位上的值。`pageData` 成功取得非空白字串的 `callbackUrl` 時 MUST 原樣帶入。缺欄、空字串或純空白時，首次開頁 MUST 使用目前 origin 加 `/adminPage/sso/code`，存後重載則 MUST 保留欄位現值。

#### Scenario: 改成別的位址後儲存

- **WHEN** 超管開 `/adminPage/sso`，把回呼位址改成 `https://sso.example.test/adminPage/sso/code` 後儲存
- **THEN** `sso/save` 送出的 `callbackUrl` 等於這個值。

#### Scenario: 重新開頁

- **WHEN** 已存完整 SSO 設定（回呼位址是 `https://old.example.org/callback`），超管在 `/adminPage/sso` 把它改成 `https://sso.example.test/adminPage/sso/code` 存檔，再重載頁面
- **THEN** 回呼位址欄是新值；`redirect?hop=1` 的 `redirect_uri` 是新值。

#### Scenario: 開頁帶入存過的位址

- **WHEN** 已存的回呼位址是 `https://old.example.org/callback`，超管開 `/adminPage/sso`
- **THEN** 回呼位址欄是 `https://old.example.org/callback`，沒有 `readonly`。

#### Scenario: 沒存過時預填目前網址

- **WHEN** `pageData` 回應的 `callbackUrl` 是 `''`，超管開 `/adminPage/sso`
- **THEN** 回呼位址欄是目前網址的 origin 加 `/adminPage/sso/code`。

#### Scenario: 首次開頁依 pageData 的值預填

- **WHEN** 首次開頁，`pageData` 的 `callbackUrl` 分別是存過的網址、`''`、`'   '`、不帶這個欄位
- **THEN** 帶存過的網址時，回呼位址欄是該網址；其餘三種都是目前 origin 加 `/adminPage/sso/code`。

#### Scenario: 存後重載缺值時保留手填值

- **WHEN** 手填 `https://typed.example.test/adminPage/sso/code`（不同於目前 origin）存檔，重載的 `pageData` 的 `callbackUrl` 分別是 `''`、`'   '`、不帶這個欄位
- **THEN** 三種情況下，回呼位址欄都仍是手填值。

#### Scenario: 存後重載取得新值

- **WHEN** 手填回呼位址後存檔，重載的 `pageData` 回 `callbackUrl` 為 `https://next.example.test/adminPage/sso/code`
- **THEN** 回呼位址欄是 `https://next.example.test/adminPage/sso/code`。

### Requirement: SSO 設定資料回傳已存的回呼位址

`GET /adminPage/sso/pageData` 的 `obj` MUST 含 `callbackUrl`，值等於設定 `sso_callbackUrl` 存的原樣，沒存過時是 `""`；MUST NOT 含 `clientSecret`。

#### Scenario: 存過完整設定後讀取

- **WHEN** 已存 `codeUrl` 為 `https://id.example.org/auth`、`tokenUrl` 為 `https://id.example.org/token`、`userinfoUrl` 為 `https://id.example.org/user`、`jsonpath` 為 `$.user`、`clientID` 為 `e544-client`、`clientSecret` 為 `e544-secret`、`callbackUrl` 為 `https://old.example.org/callback`，再 `GET /adminPage/sso/pageData`
- **THEN** `obj` 等於上述 `codeUrl`、`tokenUrl`、`userinfoUrl`、`jsonpath`、`clientID` 五個欄位的值，加 `clientSecretSet: true`、`needsResave: false`、`callbackUrl: 'https://old.example.org/callback'`。

#### Scenario: 沒存過、存過與前後帶空白的值

- **WHEN** 依序在沒存過回呼位址時、用 `save` 存 `http://127.0.0.1/adminPage/sso/code` 後、把設定 `sso_callbackUrl` 直接設成前後帶空白的值後，各讀一次 `pageData`
- **THEN** `callbackUrl` 依序是 `""`、`http://127.0.0.1/adminPage/sso/code`、前後空白都保留的原值；`obj` 沒有 `clientSecret`。

### Requirement: 儲存時回呼位址空白就拒絕

`POST /adminPage/sso/save` 的 `callbackUrl` 是 `null`、`""` 或只有空白時，系統 MUST 回 `success: false`：其他 URL 格式有效時，`msg` 為 `ssoStr.callbackRequired`；其他 URL 格式也錯時，沿用既有 `ssoStr.urlInvalid`。兩種情況都 MUST NOT 寫入任何設定（含 `needsResave`）。回呼有效時，其餘五個必要欄位 MUST 可清空以停用 SSO（`configured()` 與登入頁 `pageData` 的 `ssoConfigured` 為 false）。留白 `clientSecret` MUST 保留已存密鑰。

#### Scenario: 其他 URL 有效時送空白回呼

- **WHEN** 其他 URL 有效，帶 CSRF 標頭對 `/adminPage/sso/save` 分別送出回呼 `''`、`'   '`
- **THEN** 回 `success: false`，`msg` 是字典的 `ssoStr.callbackRequired`；`pageData` 的 `callbackUrl` 不變。

#### Scenario: 其他 URL 也錯時送空白回呼

- **WHEN** 對 `/adminPage/sso/save` 送出 `codeUrl` 為 `not-a-url`、回呼為 `''`
- **THEN** `msg` 是字典的 `ssoStr.urlInvalid`（`{0}` 換成 `ssoStr.codeAddr`）；`pageData` 的 `obj` 不變。

#### Scenario: 清空五個欄位後登入頁停用 SSO

- **WHEN** 先存完整設定，讀 `GET /adminPage/login/pageData`；再存 `codeUrl`、`tokenUrl`、`userinfoUrl`、`jsonpath`、`clientID` 都是 `''`、回呼有效的設定，再讀一次（兩次都是伺服器真的登入頁資料，不是假造的回應）
- **THEN** 第一次讀到的 `ssoConfigured` 是 true；第二次儲存成功，之後讀到的 `ssoConfigured` 是 false。

#### Scenario: 被拒時所有設定不變

- **WHEN** 先存完整設定，再分別送出：回呼 `""`、`"   "`、`null` 各一次（其他 6 個參數換新值）；`sso_needsResave` 是 `1` 時送出空白回呼；`tokenUrl` 為 `http://0.0.0.0/t`、回呼 `""`
- **THEN** 回呼 `""`、`"   "`、`null` 三次都失敗，訊息是 `ssoStr.callbackRequired`，7 個設定（`sso_codeUrl`、`sso_tokenUrl`、`sso_userinfoUrl`、`sso_jsonpath`、`sso_clientID`、`sso_clientSecret`、`sso_callbackUrl`）不變；`sso_needsResave` 被拒後仍是 `1`；`tokenUrl` 為 `http://0.0.0.0/t` 那次的訊息是 `ssoStr.urlInvalid`（`ssoStr.tokenAddr`），7 個設定不變。

#### Scenario: 回呼有效時清空五個欄位

- **WHEN** `codeUrl`、`tokenUrl`、`userinfoUrl`、`jsonpath`、`clientID` 存 `""`，回呼存新值 `http://127.0.0.1/adminPage/sso/code2`
- **THEN** 儲存成功，這 5 個鍵是 `""`、回呼是新值、`clientSecret` 不變，`configured()` 為 false。

#### Scenario: 只留白 clientSecret

- **WHEN** 已存過 `clientSecret`，只留白 `clientSecret`（分別是 `""`、`null`），其他欄位與回呼有效
- **THEN** 儲存成功，`sso_clientSecret` 仍是存過的值。

#### Scenario: 三份字典都有必填訊息

- **WHEN** 讀取三份字典 `messages.properties`、`messages_en_US.properties`、`messages_zh_TW.properties`
- **THEN** 三份都有 `ssoStr.callbackRequired`，英文不含漢字。

### Requirement: 回呼位址空白時不送出

回呼位址欄是空的或只有空白時按提交，頁面 MUST NOT 送 `sso/save`，MUST 顯示 1 則 `.ant-message-error`，文字是字典的 `ssoStr.callbackRequired`；欄位與其他 5 個欄位不變，提交鈕可再按。其他 5 個欄位清空、回呼位址有值時 MUST 照常送出。

#### Scenario: 清空回呼位址後按提交

- **WHEN** 已存 `codeUrl` 為 `https://id.example.org/auth`、`tokenUrl` 為 `https://id.example.org/token`、`userinfoUrl` 為 `https://id.example.org/user`、`jsonpath` 為 `$.user`、`clientID` 為 `e544-client`、`clientSecret` 為 `e544-secret`、`callbackUrl` 為 `https://old.example.org/callback`，超管開 `/adminPage/sso`，把回呼位址分別填成 `''`、`'   '`，各按一次提交
- **THEN** 訊息文字等於 `/adminPage/i18n` 的 `ssoStr.callbackRequired`，`sso/save` 請求 0 個；登入轉址的 `redirect_uri` 仍是 `https://old.example.org/callback`，其他 5 個欄位仍是上述的值。

#### Scenario: 空白時只提示不進入儲存狀態

- **WHEN** 開頁後把回呼位址分別設成 `''`、`'   '`，按提交
- **THEN** `fetch` 只有 `pageData` 1 次；`message.error` 的呼叫是 `[['ssoStr.callbackRequired']]`，`message.success` 0 次；提交鈕沒有 `ant-btn-loading`，欄位不變。

#### Scenario: 清空其他欄位仍可送出

- **WHEN** 其他 5 個欄位設成 `''`、回呼位址留預填值，按提交
- **THEN** 送出 `sso/save`，5 個欄位是 `''`，`callbackUrl` 是目前網址的預填值。
