# test-flake-guards Specification

## Purpose

記錄 nginxWebUI 自動化測試為了不因時間差或隨機輸入而偶發失敗所採用的固定做法：E2E 登入輔助函式等驗證碼圖載完才送出，TOTP QR 單元測試以純條碼模式解碼。只規範測試程式，不改產品行為。

## Requirements

### Requirement: E2E 登入等驗證碼圖載完才送出

`tests/e2e/helpers.js` 的 `login()` 與 `tests/e2e/01-login.spec.js` 的錯誤密碼測試，在填驗證碼與按登入之前 MUST 等 `#codeImg` 載完（`complete` 為真且 `naturalWidth` 大於 0），最多等 15 秒；`helpers.js` 匯出這個等法 `captchaReady(page)`。不用固定秒數的等待，不靠重試。

#### Scenario: 驗證碼圖被扣住後放行

- **WHEN** 測試攔住預設登入頁的 `getCode` 不放行、呼叫 `login(page)`（先不等它）、確認沒有 `getAuth` 請求後放行
- **THEN** 登入成功，落在 `/adminPage/monitor`；`getAuth` 的請求在 `getCode` 回應之後才送出

#### Scenario: 驗證碼圖慢時的錯誤密碼

- **WHEN** 測試攔住預設登入頁的 `getCode` 不放行、跑錯誤密碼的流程（先不等它）、確認沒有 `getAuth` 請求後放行
- **THEN** 頁面顯示密碼錯誤的訊息，不是驗證碼不正確

#### Scenario: 驗證碼圖沒有延後

- **WHEN** `getCode` 沒有延後，跑 `01-login.spec.js` 全部與 `106-import-server-guard.spec.js`
- **THEN** 全部通過

#### Scenario: 驗證碼圖一直不回應

- **WHEN** 測試讓 `getCode` 一直不回應，呼叫 `login(page)`
- **THEN** 約 15 秒後失敗，錯誤訊息看得出是在等驗證碼圖，期間沒有送出 `getAuth`

### Requirement: TOTP QR 測試以純條碼模式解碼

`AdminControllerTest.totpSecretReturnsKeyAndQr` 解碼 QR 時 MUST 帶 `DecodeHintType.PURE_BARCODE`；回應標頭、`key`、PNG、300×300 與「解出的文字等於預期的 `otpauth` URI」這些斷言都保留；產品的 QR 產生程式不改。

#### Scenario: 重跑解碼 2000 次

- **WHEN** 在 `192.168.25.237` 把 `totpSecretReturnsKeyAndQr` 重跑 2000 次
- **THEN** 0 次失敗

#### Scenario: 跑整個測試類別

- **WHEN** 跑 `AdminControllerTest` 整個類別
- **THEN** 全部通過

#### Scenario: 產品程式不變

- **WHEN** 比對該變更的提交，看 `src/main/`
- **THEN** 沒有任何變更
