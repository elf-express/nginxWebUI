## ADDED Requirements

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
