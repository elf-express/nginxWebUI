## MODIFIED Requirements

### Requirement: 載入失敗的重新載入鈕有可見的焦點外框

載入失敗訊息區塊（同時帶 `data-load-failed` 與 `role="alert"` 的元素）裡的重新載入鈕以鍵盤聚焦（`:focus-visible`）時，MUST 顯示 2px 實線、顏色 `#1677ff`、`outline-offset` 2px 的外框；頁面區（掛載點 `#app`、`#logTailApp`、`#crowdsecGuardApp`）與外框失敗列一致。只帶 `data-load-failed`、沒有 `role="alert"` 的元素裡的按鈕 MUST NOT 套用這條規則。

#### Scenario: 入口載入失敗的三種頁面殼

- **WHEN** 分別讓 `server.js`、`basic.js`、`logTail.js` 載入失敗，開 `/adminPage/server`、`/adminPage/basic`、`/adminPage/log/tail`，等失敗訊息出現後按 Tab，直到焦點在該頁掛載點（依序 `#app`、`#app`、`#logTailApp`）裡 `[data-load-failed][role="alert"]` 的按鈕
- **THEN** 按鈕符合 `:focus-visible`，computed `outline-style` 是 `solid`、`outline-width` 是 `2px`、`outline-color` 是 `rgb(22, 119, 255)`、`outline-offset` 是 `2px`

#### Scenario: 字典載入失敗

- **WHEN** `/adminPage/i18n` 回 500，開 `/adminPage/basic`，按 Tab 到 `#app [data-load-failed][role="alert"]` 的按鈕
- **THEN** 按鈕符合 `:focus-visible`，computed `outline-style` 是 `solid`、`outline-width` 是 `2px`、`outline-color` 是 `rgb(22, 119, 255)`、`outline-offset` 是 `2px`

#### Scenario: 平常就帶屬性的掛載點

- **WHEN** 開 `/adminPage/crowdsecGuard`，頁面畫好後在 `#crowdsecGuardApp` 裡最前面插入一個只帶 `data-load-failed`、沒有 `role` 的 `<div>`，裡面放一顆 `<button type="button">`，按 Tab 直到焦點在這顆按鈕上
- **THEN** 按鈕符合 `:focus-visible`，computed `outline-style` 是 `none`

#### Scenario: 外框失敗列不變

- **WHEN** 跑 `shell stylesheet failure shows the message` 裡既有的 `focus outline` 斷言
- **THEN** 照舊通過

#### Scenario: CrowdSec 防護頁入口載入失敗

- **WHEN** 讓 `crowdsecGuard.js` 載入失敗，開 `/adminPage/crowdsecGuard`，等失敗訊息出現後按 Tab，直到焦點在 `#crowdsecGuardApp` 裡 `[data-load-failed][role="alert"]` 的按鈕
- **THEN** 按鈕符合 `:focus-visible`，computed `outline-style` 是 `solid`、`outline-width` 是 `2px`、`outline-color` 是 `rgb(22, 119, 255)`、`outline-offset` 是 `2px`
