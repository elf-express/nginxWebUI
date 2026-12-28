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
