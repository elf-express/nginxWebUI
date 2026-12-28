# sso-settings-page Specification

## Purpose

記錄後台 SSO 設定頁（`/adminPage/sso`）的欄位與儲存行為，包含回呼位址欄開頁時的預填值、能不能編輯，以及儲存時送出的內容。

## Requirements

### Requirement: SSO 回呼位址可編輯

SSO 頁的回呼位址欄 MUST 可以編輯，開頁時預填「目前網址的 origin 加 `/adminPage/sso/code`」，儲存時送出欄位上的值。

#### Scenario: 改成別的位址後儲存

- **WHEN** 超管開 `/adminPage/sso`，把回呼位址改成 `https://sso.example.test/adminPage/sso/code` 後儲存
- **THEN** `sso/save` 送出的 `callbackUrl` 等於這個值。

#### Scenario: 重新開頁

- **WHEN** 超管儲存後重新開 `/adminPage/sso`
- **THEN** 回呼位址欄回到目前網址的預填值、沒有 `readonly` 屬性。
