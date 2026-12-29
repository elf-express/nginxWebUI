## ADDED Requirements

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
