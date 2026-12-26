## ADDED Requirements

### Requirement: 測試檔自己開的頁面要關掉

`tests/e2e/` 的測試檔用 `browser.newPage()` 或 `browser.newContext()` 自己開的頁面與 context MUST 在該檔的測試結束時關閉；開頁之後的準備或清理失敗也要關。

#### Scenario: 依序跑 45、46、47

- **WHEN** 1 個 worker、`trace: 'on'`，依序跑 45、46、47
- **THEN** 全部通過、exit 0；46 每一則的 trace 沒有 45 開的頁面的紀錄，47 每一則的 trace 沒有 45、46 開的頁面的紀錄。

#### Scenario: 開頁後的準備或清理失敗

- **WHEN** 45 或 46 的 `beforeAll` 在開頁後失敗，或 45 清資料時失敗，接著執行收尾
- **THEN** 頁面仍被關閉。由 PR 審查讀程式核對，因為測試失敗時 Playwright 會換新的 worker，從 trace 看不出差別。
