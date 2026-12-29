# load-failure-display Specification

## Purpose

記錄後台載入失敗畫面的呈現：外框載入失敗時內容區與失敗訊息的位置、彼此不遮住，以及頁面區與外框的重新載入鈕在鍵盤聚焦時看得見焦點；什麼情況算載入失敗、顯示哪些文字由其他規格規定。

## Requirements

### Requirement: 外框載入失敗時內容區貼齊左緣

外框載入失敗（`#adminShellApp` 帶 `data-shell-failed`）而且 `.layui-body` 前面沒有同層的 `.layui-side` 時，內容區（`.layui-body`）MUST 貼齊視窗左緣、右緣到視窗右緣，任何視窗寬度都一樣；`.layui-body` 前面有同層的 `.layui-side`（舊側欄）時，內容區左緣維持 200px。

#### Scenario: 桌面寬度

- **WHEN** 視窗 1440×900，`adminShell.css` 回 404，開 `/adminPage/server?e379=1`，等外框失敗訊息出現
- **THEN** `.layui-body` 的 `getBoundingClientRect()` `left` 是 0、`right` 是 1440，`#app h1` 可見

#### Scenario: 手機寬度

- **WHEN** 同一頁把視窗改成 360×900 再量
- **THEN** `left` 是 0、`right` 是 360；`document.elementFromPoint(100, 300)` 在 `.layui-body` 裡面

#### Scenario: 有舊側欄

- **WHEN** 同一頁（外框仍是失敗狀態）在 `.layui-body` 前面插入一個同層的 `<div class="layui-side">`，之後把它拿掉
- **THEN** 插入時 `.layui-body` 的 computed `left` 是 `200px`；拿掉後是 `0px`

### Requirement: 外框載入失敗訊息留在外框列內

外框載入失敗時，訊息區塊（`#adminShellApp [data-load-failed]`）與裡面的訊息文字、重新載入鈕 MUST 都在頂端 60px 高的外框列內、不超出視窗左右；文字與按鈕不重疊；三者都不與內容區（`.layui-body`）和 `#specsnap-fab` 重疊。1440 與 360 寬都成立。

#### Scenario: 兩種寬度的版面

- **WHEN** 英文語系，`adminShell.css` 回 404，開 `/adminPage/server?e379=1`，分別在 1440×900 與 360×900 量 `#adminShellApp`、訊息區塊、區塊裡的 `p` 與 `button`、`.layui-body`、`#specsnap-fab`
- **THEN** 區塊、`p`、`button` 的寬高都大於 0，`top` 不小於 0、`bottom` 不大於 60、`left` 不小於 0、`right` 不大於視窗寬度；`p` 與 `button` 不重疊；區塊、`p`、`button` 都不與 `.layui-body`、`#specsnap-fab` 重疊

#### Scenario: 量得到訊息區塊超出外框列

- **WHEN** 只在測試主機的副本把 `shell.html` 的 `height: 100%` 改成 `height: 80px`（不提交）、重新打包、跑這一則版面測試
- **THEN** 失敗在訊息區塊的 `bottom`（80 大於 60），`p` 與 `button` 原有的斷言仍通過；改回後整則通過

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
