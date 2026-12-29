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

### Requirement: 挑戰頁重試測試等錯誤頁載完才按 Try again

`tests/e2e/challenge-worker.spec.js` 的「review: expired ticket retry returns to original query for a fresh challenge」在 `/verify` 回 429 之後、按「Try again」之前 MUST 等到網址路徑是 `/verify` 且該頁 `load` 事件已觸發；這則測試把 `/client.js` 的回應延遲 200ms。不用固定秒數的等待，不靠重試；`cloudflare/challenge-worker/src/` 不改。

#### Scenario: client.js 延遲時重試換頁

- **WHEN** `/client.js` 延遲 200ms，跑這則測試
- **THEN** 通過，按下後換到 `https://origin.example/cart?q=one%20two%26three`，看得到標題 `Returned`。

#### Scenario: 拿掉等錯誤頁載完

- **WHEN** 同樣延遲，暫時拿掉「等錯誤頁載完」那一行，跑這則測試（反向檢查，不提交）
- **THEN** 失敗，等不到 `Returned`。

#### Scenario: 整支檔案與重跑 50 次

- **WHEN** 跑整支 `challenge-worker.spec.js`，再把這則 `--repeat-each=50`
- **THEN** 全部通過。

#### Scenario: cloudflare 沒有變更

- **WHEN** 比對寫這個變更的提交，看 `cloudflare/`
- **THEN** 沒有任何變更。

### Requirement: 被截斷文字的焦點測試在 focus 前把滑鼠移離提示框

`tests/e2e/120-truncated-text-focus.spec.js` 裡每一處「用 focus 叫出 tooltip，之後把焦點移走並斷言 tooltip 消失」的流程（`focusShows`、「focused cell keeps its tab stop until blur」、「heading is re-judged on resize and keeps focus」），在 focus 之前 MUST 先呼叫同檔的 `moveAway(page)`（把滑鼠移到 (0, 0) 並確認沒有 tooltip）。只新增行：既有的行不刪不改，不加固定秒數的等待、不靠重試、不加長逾時；`frontend/` 與 `src/` 不改。

#### Scenario: 修改前量失敗率

- **WHEN** 在還沒修改的檔案上，於 `192.168.25.237` 把「cell is re-judged when the window narrows」`--repeat-each=200` 跑完
- **THEN** 至少 1 次失敗，錯誤是 `focusShows` 的 `expect(tip(page)).toHaveCount(0)` 逾時、`.ant-tooltip:visible` 是 1；記下失敗次數 k（修改前的對照，不提交任何東西）。

#### Scenario: 修改後重跑 N 次

- **WHEN** 修改後把同一則重跑 N 次（N = 1000 ÷ k 無條件進位，至少 200）
- **THEN** N passed、0 failed。

#### Scenario: 整支檔重跑 20 輪

- **WHEN** 修改後整支 `120-truncated-text-focus.spec.js` 用 `--repeat-each=20` 跑
- **THEN** 160 passed、0 failed。

#### Scenario: 只新增行

- **WHEN** 比對本單對這支檔的 diff，看刪除的行與新增的行
- **THEN** 沒有刪除或改寫的行；新增的行不含 `expect(`、`waitForTimeout`、`timeout`、`retries`。

#### Scenario: 產品程式不變

- **WHEN** 比對本單的提交，看 `frontend/` 與 `src/`
- **THEN** 沒有任何變更。

### Requirement: 防護與憑證的國家規則測試等地區面板展開完才點國家

`92-spa-protection-cert-frame.spec.js` 的 `expand()` 在面板出現 `.ant-collapse-item-active` 後，MUST 再等該面板的 `.ant-collapse-content` 沒有 `ant-motion-collapse` 才返回；不加固定秒數的等待、不靠重試、不加長逾時，`frontend/` 與 `src/` 不改。

#### Scenario: 修改前記下失敗次數

- **WHEN** 檔案還沒修改，在 `192.168.25.237` 把「geo submit and clear」`--repeat-each=200` 跑完
- **THEN** 記下失敗次數 k（k 是 0 時報告寫「修改前未重現」，照樣往下）

#### Scenario: 修改後同一則重跑

- **WHEN** 修改後，同一則重跑 N 次（N = 1000 ÷ k 無條件進位，至少 200；k 是 0 時 200）
- **THEN** N passed、0 failed、0 skipped

#### Scenario: 修改後整支 92 重跑

- **WHEN** 修改後，整支 `92` `--repeat-each=5`
- **THEN** 0 failed、0 skipped

### Requirement: 登入初始化測試等換語言後重載的 pageData 回來才結束

`114-spa-login.spec.js` 的「vue init form」MUST 在按下換語言的「提交」之前開始等路徑 `/adminPage/login/pageData` 的回應，並在測試結束前等到；不改 `mockPageData` 與既有斷言。

#### Scenario: 反向檢查修改前失敗

- **WHEN** 暫時在 `mockPageData` 的 `route.fetch()` 前加 100ms 延遲、還沒修改測試，「vue init form」`--repeat-each=10` 跑滿十次
- **THEN** 至少一次失敗，每次失敗的錯誤都含 `route.fetch: Test ended.` 或 `route.fetch: Target page, context or browser has been closed`；同一次失敗裡另外列出、訊息結尾是 `Test ended.` 或 `Target page, context or browser has been closed` 的錯誤照樣計入並記下原文；十次全過、有一次失敗不含前面兩種錯誤、出現這兩種結尾以外的錯誤、漏跑或跳過都停下回報（反向檢查，不提交）。只有錯誤是 `App failed to start within timeout` 且一則都沒執行的批次不計，留輸出與負載後重跑，同一個批次連續兩次就停下回報

#### Scenario: 同樣延遲下修改後通過

- **WHEN** 同樣的 100ms 延遲、修改後，同一個篩選 `--repeat-each=10` 跑滿十次
- **THEN** exit 0、10 passed、0 failed、0 skipped（不計的批次同上一個情境）

#### Scenario: 拿掉延遲後重跑

- **WHEN** 拿掉延遲、修改後，這則 `--repeat-each=200`，整支 `114` `--repeat-each=5`
- **THEN** 0 failed、0 skipped

### Requirement: 改過全域語言的 E2E 收尾改回預設語言

`43-vue-log-tail.spec.js` 的 `logApp` 收尾 MUST 把語言設成 `zh`；`65-spa-sso.spec.js` 的 `beforeEach` 登入後 MUST 把語言設成 `zh`。

#### Scenario: 修改前的對照

- **WHEN** 還沒修改，同一次執行依序跑 `43`、`65`
- **THEN** `65` 至少 1 則失敗，記下失敗的測試名（修改前的對照，不提交）

#### Scenario: 修改後依序連跑

- **WHEN** 修改後，同一次執行依序跑 `43`、`65`，連跑 3 次
- **THEN** 每次 0 failed

#### Scenario: 修改後單跑 65

- **WHEN** 修改後，單跑 `65`
- **THEN** 0 failed

#### Scenario: PR CI 全部完成

- **WHEN** `E-887` 的 PR CI 的 12 片 E2E 全部完成
- **THEN** 全綠；有別支因語言失敗時停下回報 `Dispatcher`，不改那支檔（`E-885` 已決定的做法第 14 點）

### Requirement: 舊頁檔案清單測試略過點檔

`legacy-files-removed.test.js` 的 `filesUnder()` MUST 略過名稱以 `.` 開頭的檔案與資料夾，同檔有一則測試驗這件事。

#### Scenario: 暫存資料夾有點檔

- **WHEN** 暫存資料夾有 `a.txt`、`.DS_Store`、`.hidden/b.txt`、`sub/c.txt`、`sub/.DS_Store`，呼叫 `filesUnder()`
- **THEN** 只回 `a.txt` 與 `sub/c.txt`

#### Scenario: 舊頁目錄有 .DS_Store

- **WHEN** `adminPage/` 與 `adminPage/admin/` 各放一個 `.DS_Store`，跑 `node --test tests/unit/legacy-files-removed.test.js`
- **THEN** 全過，exit 0（跑完刪掉這兩個檔）

#### Scenario: 沒有點檔

- **WHEN** 沒有點檔，跑 `npm run test:unit`
- **THEN** 全過，exit 0
