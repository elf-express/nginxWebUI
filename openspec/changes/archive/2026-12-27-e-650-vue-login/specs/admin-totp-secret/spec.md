## Purpose

管理員帳號的 TOTP 金鑰、自動登入憑證與 API token 在列表、明細、二維碼、測試驗證碼與畫面上的處理方式。

## MODIFIED Requirements

### Requirement: 已啟用帳號照常登入與重新綁定

已啟用兩步驗證的帳號 MUST 在新版仍以原金鑰登入；在改密碼對話框停用再啟用兩步驗證時 MUST 產生新金鑰，舊金鑰失效。金鑰格式與 `changePassOver` 不變；登入時比對當期與前後各一個時間窗的碼，同一時間窗的碼只收一次。

#### Scenario: 以原金鑰登入

- **WHEN** 帳號 A 已啟用、金鑰 `K`，以 A 的名稱、密碼與 `K` 的當期碼登入
- **THEN** 登入成功。

#### Scenario: 停用再啟用後換新金鑰

- **WHEN** root 以 `changePassOver` 把 A 的 `auth` 設 false 再設 true，再以 `totpSecret` 取得 `K2`
- **THEN** `K2` 不等於 `K`；以 `K` 算出、且不在 `K2` 前後三個時間窗內的碼登入失敗；以 `K2` 的當期碼登入成功。
