# access-log-site-attribution Specification

## Purpose

記錄 nginxWebUI 依站台篩選 access.log 的被擋請求與流量統計時，怎麼判斷一行屬於哪個站台，特別是請求沒有 Host 時算進預設站台，以及日誌沒有站台欄位時怎麼處理。

## Requirements

### Requirement: 「最近被擋下的 IP」選站台時沒有 Host 的請求算進預設站台

選了站台時，access.log 有站台欄位但值為空或 `-` 的被擋請求 MUST 在該站台是預設站台時列出，不是時不列；沒有站台欄位的行選了站台時仍不列；沒選站台時照舊全部列出；有任一行帶站台欄位（值為空或 `-` 也算）時 `hostSupported` 為 true。

#### Scenario: host 為 - 的 444 依預設站台列出

- **WHEN** 80 埠有站台 A（預設）與 B，日誌一行 host `-` 的 444，選 A
- **THEN** 列出這個 IP。
- **WHEN** 選 B
- **THEN** 不列。

#### Scenario: 沒有標預設時第一個站台是預設

- **WHEN** 80 埠沒有標預設、A 是第一個，一行 host 為空的 403，選 A
- **THEN** 列出。

#### Scenario: 沒有站台欄位的行

- **WHEN** 日誌一行沒有站台欄位的 444，選 A
- **THEN** 不列。
- **WHEN** 不選站台
- **THEN** 列出。

#### Scenario: 只有 host 為 - 的行時仍支援站台欄位

- **WHEN** 日誌只有 host `-` 的行，用任一讀取版本讀取
- **THEN** `hostSupported` 為 true（舊值 false）。

### Requirement: 首頁儀表板流量選站台時沒有 Host 的請求算進預設站台

選了站台 S 時，有站台欄位但值為空或 `-` 的行 MUST 以預設站台為候選：只有 S 時計入、不標 `ambiguous_host`；不含 S 時不計入、不標；兩個以上含 S 時不計入並標 `ambiguous_host`。沒有站台欄位的行照舊不計入並標 `ambiguous_host`。

#### Scenario: 只有一個預設站台

- **WHEN** 80 埠 A（預設）與 B，一行 host `-`，選 A
- **THEN** `requests` 1、reasons 沒有 `ambiguous_host`。
- **WHEN** 選 B
- **THEN** `requests` 0、沒有 `ambiguous_host`。

#### Scenario: 多個預設站台

- **WHEN** 80 埠預設 A、443 埠預設 C，一行 host `-`，選 A
- **THEN** `requests` 0、有 `ambiguous_host`。

#### Scenario: 沒有站台欄位的行

- **WHEN** 一行沒有站台欄位，選 A
- **THEN** `requests` 0、有 `ambiguous_host`。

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
