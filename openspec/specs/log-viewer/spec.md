# log-viewer Specification

## Purpose

記錄日誌檢視器如何把錯誤日誌與存取日誌的每一行拆成欄位顯示、無法辨識的行怎麼處理，以及隨內容區寬度切換的排法。

## Requirements

### Requirement: 錯誤日誌分欄顯示

`role` 是 `error` 時每行 MUST 拆成時間、等級、程序、訊息四欄，有欄位標題，等級有顏色。時間 MUST 顯示到分鐘（`YYYY-MM-DD HH:mm`，照日誌寫的當地時間，不含秒）；認不出形狀的時間照原文。

#### Scenario: 一般錯誤行

- **WHEN** 行是 `2026/12/27 10:52:16 [error] 31#31: invalid PID number "" in "/run/nginx/nginx.pid"`，看該列
- **THEN** 時間 `2026-12-27 10:52`、等級 `error`（紅）、程序 `31#31`、訊息 `invalid PID number "" in "/run/nginx/nginx.pid"`。

#### Scenario: 其他等級

- **WHEN** 等級是 `[trace]`，看該列
- **THEN** 仍是四欄，等級顯示 `trace`、灰色。

### Requirement: 存取日誌分欄顯示

`role` 是 `access` 時每行 MUST 拆成九欄，有欄位標題，狀態碼有顏色。時間 MUST 顯示到分鐘（`YYYY-MM-DD HH:mm`，照日誌寫的當地時間，不含秒與時區）；認不出形狀的時間照原文。行帶 GeoIP 國家代碼（兩個英文字母）且查得到國家名稱時，來源 IP 格 MUST 是 IP、一個空白、國家代碼與名稱（名稱照介面語系）；沒有 GeoIP 欄位、代碼是 `-` 或查不到時 MUST 只顯示 IP。

#### Scenario: 內建格式的行

- **WHEN** 行是 `192.168.25.23 - - [27/Dec/2026:16:07:56 +0800] "POST /register HTTP/1.1" 404 18 "-" "claude-code/2.1.358" "-" "-" "-" "-" "mcp.8591.cc.cd"`，看該列
- **THEN** 時間 `2026-12-27 16:07`、來源 IP `192.168.25.23`、方法 `POST`、路徑 `/register`、狀態碼 `404`（橘）、大小 `18 B`、來源頁 `-`、User-Agent `claude-code/2.1.358`、Host `mcp.8591.cc.cd`。

#### Scenario: combined 格式的行

- **WHEN** 行是 `combined` 格式（User-Agent 之後沒有欄位），看該列
- **THEN** Host 顯示「—」。

#### Scenario: User-Agent 之後只有一個欄位

- **WHEN** User-Agent 之後只有一個欄位 `"203.0.113.9"`，看該列
- **THEN** 整行顯示原文，不拆欄。

#### Scenario: 帶國家代碼的行

- **WHEN** 介面語系是英文，行是情境「內建格式的行」那一行，但來源 IP 換成 `203.0.113.7`、User-Agent 後第一個欄位換成 `"TW"`，看該列
- **THEN** 時間 `2026-12-27 16:07`、來源 IP `203.0.113.7 TW Taiwan`，仍是九欄；同一份日誌的 `combined` 行來源 IP 只顯示 IP。

### Requirement: 無法辨識的行顯示原文

格式不符的行 MUST 整行顯示原文並標 `logStr.rawLine`，表格上方顯示無法辨識的行數；不丟行。

#### Scenario: 夾雜一行無法辨識的續行

- **WHEN** 10 行可辨識、1 行是 `lua entry thread aborted` 開頭的續行，看表格
- **THEN** 共 11 列，該行橫跨所有欄並標「原文」，上方顯示 `logStr.unparsedNotice` 且數字是 1，行數文字是 11。

#### Scenario: 複製含無法辨識行的內容

- **WHEN** 10 行可辨識、1 行是 `lua entry thread aborted` 開頭的續行，按「複製顯示內容」
- **THEN** 剪貼簿是 11 行原始文字，以換行分隔、結尾沒有換行。

#### Scenario: 整份是自訂 JSON 格式

- **WHEN** 整份是自訂 JSON 格式，看表格
- **THEN** 每行都是原文列，欄位標題仍在。

### Requirement: 自動換行

自動換行 MUST 預設 error.log 開、access.log 關；關閉時被截斷的格子用滑鼠提示看全文，不是 Tab 停留點。

#### Scenario: 兩種日誌的預設值

- **WHEN** 先看 access.log 分頁再切到 error.log 分頁，看「自動換行」開關
- **THEN** 前者關、後者開。

#### Scenario: 表格格子不是 Tab 停留點

- **WHEN** access.log、自動換行關、500 行，從工具列按 Tab
- **THEN** 焦點不會停在任何表格格子上。

### Requirement: 檢視器隨內容區寬度切換排法

access.log MUST 在內容區 900 以上用表格、以下用卡片；error.log 的界線是 700；頁面不出現橫向捲軸。

#### Scenario: 內容區約 910

- **WHEN** 視窗 1440、AI 面板展開（內容區約 910），看 access.log
- **THEN** 九欄表格，時間、來源 IP、方法、狀態碼、大小不被截斷。

#### Scenario: 內容區約 750

- **WHEN** 視窗 1280、AI 面板展開（內容區約 750），看兩種日誌
- **THEN** access.log 是卡片、九個欄位都在；error.log 是四欄表格。

#### Scenario: 內容區 360

- **WHEN** 內容區 360，看兩種日誌
- **THEN** 都是卡片，頁面沒有橫向捲軸。

### Requirement: 檢視器的既有控制照舊

暫停顯示、跟隨最新內容、複製顯示內容、自動換行四個控制 MUST 都在；選取文字或向上捲時畫面內容不被換掉；缺檔、無法讀取、空日誌、讀取失敗的訊息照舊。

#### Scenario: 選取文字時內容不被換掉

- **WHEN** 選取表格裡一段文字後等 3 秒（期間有新行），看表格
- **THEN** 內容沒有變，選取還在。

#### Scenario: 暫停與恢復顯示

- **WHEN** 按「暫停顯示」後等 3 秒，看表格
- **THEN** 內容沒有變；按「恢復顯示」後更新。

#### Scenario: 讀取失敗

- **WHEN** `tailData` 回 500，看檢視器
- **THEN** 上方有錯誤訊息與 `logStr.retry`，原有內容還在。

#### Scenario: 整頁檢視器

- **WHEN** 開 `/adminPage/log/tail?id=<手動日誌 id>`，看頁面
- **THEN** 同一個檢視器整頁顯示。

#### Scenario: 遠端節點版本過舊

- **WHEN** 已切到遠端節點、`tailData` 回 404，分別開 `/adminPage/log/tail?id=<手動日誌 id>` 與日誌頁裡該日誌的分頁，各停留 5 秒
- **THEN** 都顯示「節點版本過舊，請先升級」與重新載入鈕，網址沒有變，`tailData` 各只請求 1 次。

#### Scenario: 識別值無效

- **WHEN** 開 `/adminPage/log/tail?id=nope`，看頁面
- **THEN** 顯示 `logStr.invalidId` 的文字，網址沒有變。
