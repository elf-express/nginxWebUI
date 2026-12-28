# logout-failure Specification

## Purpose

管理者按登出而登出沒有成功時（請求沒送到，或伺服器回錯誤），後台外框與 noServer 提示頁要留在原頁、顯示錯誤並可以再按一次；登出成功時的結果由 `admin-shell` 與 `admin-login` 規定。

## Requirements

### Requirement: 外框登出沒有成功時留在原頁

Vue 外框的登出在確認後送出的 POST `login/loginOut` 沒有被帶到 `/adminPage/login` 時（請求沒送到、HTTP 4xx 或 5xx、回應沒有轉址），系統 MUST 留在原頁、MUST NOT 換到登入頁，並顯示 1 則錯誤提示，文字取自外框字典（沒有後端訊息時是 `commonStr.errorInfo`）；確認框關閉，登出鈕 MUST 仍可按，再按並確定會再送一次請求。被帶到 `/adminPage/login` 時照舊停在登入頁、不顯示錯誤。兩種結果下 localStorage 的 `autoKey`、`time` 都已清掉。

#### Scenario: HTTP 500 時留在原頁，再按一次登出成功

- **WHEN** 已登入、視窗 1440 寬、localStorage 有 `autoKey`、`time`，`loginOut` 的請求被攔下回 HTTP 500，開 `/adminPage/basic`，按 `commonStr.exit` 再按確定
- **THEN** 網址仍是 `/adminPage/basic`；`.ant-message-error` 1 則，文字等於 `/adminPage/shell/bootstrap` 字典的 `commonStr.errorInfo`；確認框已關閉；`autoKey`、`time` 都不在。
- **WHEN** 接著不再攔，再按 `commonStr.exit` 與確定
- **THEN** `loginOut` 共送出 2 次，第 2 次回 302，停在 `/adminPage/login`。

#### Scenario: 請求中斷時留在原頁

- **WHEN** 同上，但 `loginOut` 的請求被中斷（沒有送到伺服器），按 `commonStr.exit` 再按確定
- **THEN** 網址仍是 `/adminPage/basic`，`.ant-message-error` 1 則。

#### Scenario: 修改前的程式跑同一支 E2E 失敗

- **WHEN** 還沒修改的程式，跑同一支 E2E
- **THEN** 失敗在「網址仍是 `/adminPage/basic`」的斷言（修改前的對照，不提交任何東西）。

#### Scenario: 四種失敗時 logout 拒絕且不換頁

- **WHEN** fetch 分別為丟 `TypeError`、回 HTTP 500、回 HTTP 403、回沒有轉址的 HTTP 200 `{"success":true}`（4 種），呼叫 `shell/api.ts` 的 `logout(navigate)`
- **THEN** 4 種都 reject，`navigate` 被呼叫 0 次，送出 1 次 POST `/adminPage/login/loginOut`、`X-CSRF-Token` 等於 cookie `NWUI_CSRF`。

#### Scenario: 被帶到登入頁時 logout 完成

- **WHEN** fetch 回被轉到 `http://localhost/adminPage/login` 的回應，呼叫 `logout(navigate)`
- **THEN** resolve，`navigate` 的呼叫是 `[['/adminPage/login']]`。

#### Scenario: 提示文字取自外框字典且可以再按

- **WHEN** 外框字典的 `commonStr.errorInfo` 是 `Shell error`、頁面字典同一個鍵是 `Page error`，localStorage 有 `autoKey`、`time`、`other`，fetch 丟 `TypeError`，在頁首按登出再按確定
- **THEN** 錯誤提示 1 則、文字 `Shell error`，`navigate` 0 次；請求送出當下 `autoKey`、`time` 已是 `null`，`other` 還在。
- **WHEN** 再按登出與確定
- **THEN** fetch 共被呼叫 2 次。

### Requirement: noServer 登出沒有成功時留在原頁

登入後的 `/adminPage/login/noServer` 按「登出」送出的 POST `/adminPage/login/loginOut` 沒有被帶到 `/adminPage/login` 時（請求沒送到、HTTP 4xx 或 5xx、回應沒有轉址），頁面 MUST 留在原頁、MUST NOT 換到登入頁，並在頁內的 `.ant-alert-error` 顯示錯誤（沒有後端訊息時是 `commonStr.errorInfo`）；「切回本機」與「登出」MUST 都恢復可按，再按「登出」會清掉錯誤並再送一次請求。被帶到 `/adminPage/login` 時照舊到登入頁、不顯示錯誤。兩種結果下 localStorage 的 `autoKey`、`time` 都已清掉。

#### Scenario: HTTP 500 時留在原頁，再按一次登出成功

- **WHEN** 已登入，`loginOut` 的請求被攔下回 HTTP 500，開 `/adminPage/login/noServer`，按 `[data-no-server-logout]`
- **THEN** 網址仍是 `/adminPage/login/noServer`；`.ant-alert-error` 的文字等於 `/adminPage/login/pageData` 字典的 `commonStr.errorInfo`；`[data-no-server-local]`、`[data-no-server-logout]` 都沒有 `disabled`、沒有 `ant-btn-loading`。
- **WHEN** 接著不再攔，再按 `[data-no-server-logout]`
- **THEN** `loginOut` 共送出 2 次，第 2 次回 302，停在 `/adminPage/login`。

#### Scenario: 請求中斷時留在原頁

- **WHEN** 同上，但 `loginOut` 的請求被中斷，按 `[data-no-server-logout]`
- **THEN** 網址仍是 `/adminPage/login/noServer`，`.ant-alert-error` 看得見。

#### Scenario: 修改前的程式跑同一支 E2E 失敗

- **WHEN** 還沒修改的程式，跑同一支 E2E
- **THEN** 失敗在「網址仍是 `/adminPage/login/noServer`」的斷言（修改前的對照，不提交任何東西）。

#### Scenario: 四種失敗時 logout 拒絕且不換頁

- **WHEN** localStorage 有 `autoKey`、`time`、`other`；fetch 分別為丟 `TypeError`、回 HTTP 500、回 HTTP 403、回沒有轉址的 HTTP 200 `{"success":true}`（4 種），呼叫 `pages/noServer/api.ts` 的 `logout(navigate)`
- **THEN** 4 種都 reject，`navigate` 0 次；送出 1 次 POST、`_csrf` 與 `X-CSRF-Token` 都等於 cookie `NWUI_CSRF`；請求送出當下 localStorage 只剩 `other`。

#### Scenario: 被帶到登入頁時 logout 完成

- **WHEN** fetch 回被轉到 `http://localhost/adminPage/login` 的回應，呼叫 `logout(navigate)`
- **THEN** resolve，`navigate` 的呼叫是 `[['/adminPage/login']]`（既有測試 `redirect to the login page` 那一列，照舊通過）。

#### Scenario: 頁內顯示錯誤且可以再按

- **WHEN** 字典的 `commonStr.errorInfo` 是「出錯了」，fetch 第 1 次丟 `TypeError`、第 2 次回被轉到登入頁的回應，掛載 `NoServerPage`，按登出
- **THEN** `.ant-alert-error` 的文字是「出錯了」，`location.href` 仍是 `http://localhost/adminPage/login/noServer`，兩個按鈕都沒有 `disabled`。
- **WHEN** 再按登出
- **THEN** fetch 共 2 次，`location.href` 是 `/adminPage/login`，沒有 `.ant-alert`。
