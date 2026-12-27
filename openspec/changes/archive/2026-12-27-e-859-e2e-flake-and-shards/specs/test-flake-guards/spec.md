## ADDED Requirements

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
