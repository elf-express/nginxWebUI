## ADDED Requirements

### Requirement: 只有內建格式的第 5 個尾端欄位算站台欄位

讀「最近被擋下的 IP」與儀表板的 access.log 時，User-Agent 後剛好 5 個引號欄位的行，第 5 個 MUST 當站台欄位；0、1、4 個欄位的行 MUST 照常讀取、算沒有站台欄位，MUST NOT 把那一欄當站台；2、3、6 個欄位的行不讀。0、1、4 欄的行按無站台欄位處理。選站台時最近被擋下的 IP 不列該行，儀表板不計入並標 `ambiguous_host`。整份都無站台欄位時 `hostSupported` 為 false。

#### Scenario: User-Agent 後只有一個欄位的被擋請求

- **WHEN** 日誌只有一行 444，來源為 `203.0.113.34`，User-Agent 後只接一欄 `198.51.100.9`，不選站台
- **THEN** 列出 `203.0.113.34`，站台為空，`hostSupported` 為 false；畫面顯示 `crowdsecGuardStr.noHostColumn` 的文字，那一列站台欄是「—」。
- **WHEN** 80 埠只有站台 A（預設），選 A
- **THEN** 不列。

#### Scenario: User-Agent 後只有一個欄位的流量

- **WHEN** 一行 200，User-Agent 後只接 `"shop.example.test"`，站台 S 的名稱是它，儀表板選 S
- **THEN** `requests` 0、reasons 有 `ambiguous_host`；不選站台時 `requests` 1。

#### Scenario: 其他欄位數

- **WHEN** User-Agent 後有 2、3 或 6 個欄位
- **THEN** 這一行不讀。
