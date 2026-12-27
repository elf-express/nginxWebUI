# e2e-ci-sharding Specification

## Purpose

記錄 nginxWebUI 在 CI 上把 Playwright E2E 的 SQLite 全套分成多片並行時，怎麼依各測試檔的耗時分配到各片、怎麼確保每個測試檔只跑一次，以及耗時表怎麼更新。只規範測試與 CI，不改產品行為。

## Requirements

### Requirement: E2E 依耗時分成 12 片

`build.yml` 的 SQLite E2E MUST 分成 `1/12` 到 `12/12` 共 12 片（加原本的 `pg` 片）。每片的檔案依版控裡的耗時表分配：由重到輕，每個檔放進目前合計最小的片，耗時相同依檔名、合計相同取編號小的片；表外的檔用表內耗時的中位數，表內已不存在的檔忽略。

#### Scenario: 對 dev 開 PR 的 E2E job

- **WHEN** 對 `dev` 開 PR，CI 執行
- **THEN** 有 `E2E (1/12)` 到 `E2E (12/12)` 與 `E2E (pg)` 共 13 個 E2E job，全部成功。

#### Scenario: 各片的時間與平衡

- **WHEN** 同一次 PR CI，比較 12 片
- **THEN** 最慢一片的 job ≤ 10 分鐘（基線 13.4～15.0 分鐘）；各片 Playwright 總結時間最慢減最快記錄在測試報告（基線 3.5～6.5 分鐘），超過 2 分鐘時報告寫「建議重產耗時表」。

#### Scenario: 表裡沒有的檔

- **WHEN** 單元測試給一個表裡沒有的檔，算 12 片
- **THEN** 它剛好在一片裡，計入的耗時是中位數。

#### Scenario: 表裡多一個已不存在的檔

- **WHEN** 單元測試的耗時表多一個已不存在的檔，算 12 片
- **THEN** 不報錯，結果與表裡沒有那一筆時相同。

### Requirement: 每個 E2E 檔在各片中只跑一次

設了 `E2E_SHARD=k/n` 時，`playwright.fast.config.js` MUST 只跑第 k 片的檔；n 片的聯集 MUST 等於不設時快速設定會跑的全部檔（`tests/e2e/*.spec.js` 排除 `09-realip.spec.js`），沒有重複、沒有空片。值不合法時在跑任何測試前報錯。不設時行為不變。

#### Scenario: 實際檔案分 12 片的聯集

- **WHEN** 單元測試對 `tests/e2e/` 實際的檔案，k 從 1 到 12 各算一次後合起來
- **THEN** 等於全部 144 個（以 PR head 的實際數量為準）、每檔出現一次、每片至少一個檔。

#### Scenario: PR CI 的測試總數

- **WHEN** PR 的 head 上不設 `E2E_SHARD` 跑 `--list` 得到 N，再加總 PR CI 12 片的 passed、skipped、flaky、failed
- **THEN** 合計等於 N，failed 0。

#### Scenario: E2E_SHARD 值不合法

- **WHEN** `E2E_SHARD` 為 `0/12`、`13/12`、`3`、`a/b`，各執行一次 `npx playwright test -c tests/e2e/playwright.fast.config.js --list`
- **THEN** exit 不是 0、訊息含收到的值，沒有列出或執行任何測試。

#### Scenario: 不設 E2E_SHARD

- **WHEN** 不設 `E2E_SHARD`，執行 `npm run test:fast -- 82-spa-http --list`
- **THEN** 列出的測試與改之前相同。

### Requirement: 耗時表由 CI 紀錄重新產生

repo MUST 有一支腳本，讀 CI E2E 工作的紀錄（`gh run view --log` 的輸出），依每則測試結果行的時間戳算出耗時、依檔加總，多次紀錄時每檔只平均有出現的那幾次，取整數秒，寫出耗時表；不需要在本機跑 E2E。`docs/memory/conventions.md` 寫出更新的指令。

#### Scenario: 一段紀錄的秒數

- **WHEN** 單元測試給一段含 `Running 3 tests` 一行、兩個檔、三則測試結果的紀錄，執行腳本
- **THEN** 輸出兩個檔的秒數，等於各自相鄰時間戳差的加總取整數。

#### Scenario: 檔只出現在其中一段紀錄

- **WHEN** 給兩段紀錄，其中一個檔只出現在第二段，執行腳本
- **THEN** 那個檔的值等於第二段的值，不是除以 2。

#### Scenario: 用 E-861 PR CI 的兩次紀錄重算

- **WHEN** 對提交的耗時表，用同一支腳本對 E-861 PR CI `52159031139` 第 1 次與重跑的 E2E 紀錄重算
- **THEN** 結果與提交的表相同，檔數 143（那次 CI 跑的檔）。
