## Why

送 PR 的人會因為 `tests/e2e/120-truncated-text-focus.spec.js` 的「cell is re-judged when the window narrows」偶爾失敗而看到假的紅燈、要重跑 CI。原因是滑鼠停在提示框會出現的位置，補發的 `mouseenter` 把 `ant-design-vue` 收起提示框的計時器清掉；是測試寫法的問題，不是產品壞掉。

## What Changes

- 三處「用 focus 叫出 tooltip、之後移走焦點並斷言消失」的流程，在 focus 之前先呼叫 `moveAway(page)`。

## Impact

- `test-flake-guards` 新增一條需求，既有需求不改。
- 只動一支 E2E 測試檔，不改產品行為與設定。
- [Linear Spec E-870](https://linear.app/elf-express/issue/E-870)
- [Linear Plan E-871](https://linear.app/elf-express/issue/E-871)
