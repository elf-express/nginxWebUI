## ADDED Requirements

### Requirement: 116 失敗時的遮罩截圖附遮罩框座標並以 CSS 像素截圖

`116-legacy-flag-vue-only.spec.js` 的 `afterEach` 在測試失敗時 MUST 用 `scale: 'css'` 截遮罩圖、記下每個遮罩元素的 `boundingBox`，附上 `e613-masked-failure`（PNG）與 `e613-mask-boxes`（JSON）；截圖失敗時附 `e613-masked-failure-error`。遮罩選取器、32 字元文字的標記與 `maskColor` 不變。

#### Scenario: 失敗時的附件

- **WHEN** 暫時讓「admin legacy flag hides totp secret」在金鑰顯示時失敗、`deviceScaleFactor` 設 2（不提交），看該則的附件
- **THEN** 有 `e613-masked-failure` 與 `e613-mask-boxes`；JSON 至少一筆，每筆有 `sel`、`x`、`y`、`width`、`height`；PNG 寬度等於頁面的 CSS 寬度

#### Scenario: 沒有暫時改動時整支通過

- **WHEN** 修改後、不加任何暫時改動，跑整支 `116`
- **THEN** 0 failed
