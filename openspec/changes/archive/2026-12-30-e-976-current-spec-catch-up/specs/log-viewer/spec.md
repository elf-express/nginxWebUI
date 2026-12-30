## MODIFIED Requirements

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
