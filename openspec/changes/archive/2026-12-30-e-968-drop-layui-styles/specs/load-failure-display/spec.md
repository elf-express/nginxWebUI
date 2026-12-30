## ADDED Requirements

### Requirement: 外框載入失敗時內容區貼齊左右緣

外框載入失敗（`#adminShellApp` 帶 `data-shell-failed`）時，內容區（`.page-shell-body`）MUST 貼齊視窗左緣、右緣到視窗右緣，任何視窗寬度都一樣。

#### Scenario: 桌面寬度

- **WHEN** 視窗 1440×900，`adminShell.css` 回 404，開 `/adminPage/server?e379=1`，等外框失敗訊息出現
- **THEN** `.page-shell-body` 的 `getBoundingClientRect()` `left` 是 0、`right` 是 1440，`#app h1` 可見

#### Scenario: 手機寬度

- **WHEN** 同一頁把視窗改成 360×900 再量
- **THEN** `left` 是 0、`right` 是 360；`document.elementFromPoint(100, 300)` 在 `.page-shell-body` 裡面

## MODIFIED Requirements

### Requirement: 外框載入失敗訊息留在外框列內

外框載入失敗時，訊息區塊（`#adminShellApp [data-load-failed]`）與裡面的訊息文字、重新載入鈕 MUST 都在頂端 60px 高的外框列內、不超出視窗左右；文字與按鈕不重疊；三者都不與內容區（`.page-shell-body`）和 `#specsnap-fab` 重疊。1440 與 360 寬都成立。

#### Scenario: 兩種寬度的版面

- **WHEN** 英文語系，`adminShell.css` 回 404，開 `/adminPage/server?e379=1`，分別在 1440×900 與 360×900 量 `#adminShellApp`、訊息區塊、區塊裡的 `p` 與 `button`、`.page-shell-body`、`#specsnap-fab`
- **THEN** 區塊、`p`、`button` 的寬高都大於 0，`top` 不小於 0、`bottom` 不大於 60、`left` 不小於 0、`right` 不大於視窗寬度；`p` 與 `button` 不重疊；區塊、`p`、`button` 都不與 `.page-shell-body`、`#specsnap-fab` 重疊

#### Scenario: 量得到訊息區塊超出外框列

- **WHEN** 只在測試主機的副本把 `shell.html` 的 `height: 100%` 改成 `height: 80px`（不提交）、重新打包、跑這一則版面測試
- **THEN** 失敗在訊息區塊的 `bottom`（80 大於 60），`p` 與 `button` 原有的斷言仍通過；改回後整則通過

## REMOVED Requirements

### Requirement: 外框載入失敗時內容區貼齊左緣

**Reason**: 它的「有舊側欄時左緣維持 200px」只為舊頁的 `.layui-side`，舊頁已在 `E-827` 拿掉；內容區也改名。

**Migration**: 由新增的「外框載入失敗時內容區貼齊左右緣」取代，桌面與手機兩個情境照舊。
