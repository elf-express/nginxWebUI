# list-keyword-search Specification

## Purpose

記錄後台列表的關鍵字搜尋（反向代理、upstream、憑證、ASN 清單等經共用部分字串查詢的搜尋與篩選）怎麼比對輸入的文字，特別是 `%`、`_`、`\`、`!` 這些在 SQL LIKE 有特殊意思的字元，以及三種資料庫的結果要一致。

## Requirements

### Requirement: 關鍵字搜尋的特殊字元照字面比對

透過共用部分字串查詢（`ConditionWrapper.like`）做的搜尋與篩選，MUST 把輸入的 `%`、`_`、`\`、`!` 當一般字元，只回傳欄位真的含這段文字的資料；空字串條件命中非 NULL 的欄位、不命中 NULL。只含 ASCII、大小寫相同的資料與輸入，SQLite、PostgreSQL、MySQL MUST 得到相同結果；大小寫照各資料庫既有行為。

#### Scenario: 底線照字面

- **WHEN** 反向代理描述 `e890_a1` 與 `e890xa1`，清單搜尋 `e890_a1`
- **THEN** 只列 `e890_a1`。
- **WHEN** upstream 名稱分別以 `e890-up_1`、`e890-upx1` 結尾，以前者的完整名稱搜尋
- **THEN** 只列前者。

#### Scenario: 百分號照字面

- **WHEN** 反向代理描述 `e890-100%off` 與 `e890-100off`，清單搜尋 `0%o`
- **THEN** 只列 `e890-100%off`。

#### Scenario: 三種資料庫一致

- **WHEN** 欄位與條件依序是 `a_b`／`a_b`、`axb`／`a_b`、`100%`／`0%`、`100`／`%`、`a\b`／`a\b`、`ab`／`a\b`、`a!b`／`!`、`a%b`／`!%`、`abc`／空字串、NULL／空字串，分別在 SQLite、PostgreSQL、MySQL 查詢
- **THEN** 三種資料庫都只有第 1、3、5、7、9 組命中。
