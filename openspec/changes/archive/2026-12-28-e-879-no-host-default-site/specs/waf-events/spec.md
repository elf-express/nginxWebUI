## ADDED Requirements

### Requirement: 首頁儀表板 WAF 選站台時沒有 Host 的事件算進預設站台

選了站台 S 時，host 為 null 或空白的 WAF 事件 MUST 以預設站台為候選：只有 S 時計入 `blocks`、不標 `ambiguous_host`；不含 S 時不計入、不標；兩個以上含 S 時不計入並標 `ambiguous_host`。

#### Scenario: 只有一個預設站台

- **WHEN** 80 埠 A（預設）與 B，一筆沒有 Host 的事件，選 A
- **THEN** `blocks` 1、沒有 `ambiguous_host`。
- **WHEN** 選 B
- **THEN** `blocks` 0、沒有 `ambiguous_host`。

#### Scenario: host 為空字串

- **WHEN** 一筆 host 為空字串的事件，選 A
- **THEN** `blocks` 1。

#### Scenario: 多個預設站台

- **WHEN** 80 埠預設 A、443 埠預設 C，一筆沒有 Host 的事件，選 A
- **THEN** `blocks` 0、有 `ambiguous_host`。
