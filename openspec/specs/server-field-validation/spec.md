# server-field-validation Specification

## Purpose

反向代理 server 與 location 的文字欄位在後台、對外 API、設定檔匯入寫入前的檢查規則，以及啟動時對既有資料的唯讀掃描。

## Requirements

### Requirement: server 欄位不合格時不存檔

後台 POST `addOver` MUST 在寫入前依序檢查 server 的 `id`、`serverName`、`listen`、`rewriteListen`、`protocols`、`pem`、`key`、`descr`，遇到第一個不合格的欄位就回 `success:false`、`msg` 為 `<serverStr.invalidField> <欄位>`，資料庫不變。原有檢查與埠數上限在這項檢查之前，訊息不變。null 與空字串不檢查，只由空格組成的值不合格。`serverName` MUST 先正規化再檢查，存的是正規化後的值。各欄位 MUST 符合下列情境的規則，`descr` 依「描述不合格時不存檔」。

#### Scenario: 安全詞與引號詞

- **WHEN** 欄位的規則要求安全詞或引號詞
- **THEN** 安全詞的長度至少 1，不含空白字元、控制字元（U+0000–U+001F、U+007F）與 `;`，`{`、`}` 只能以 `${名稱}`（名稱為 `[A-Za-z0-9_]+`）的形式出現，第一個字元不是 `"`、`'`、`#`，最後一個字元不是 `\`、`}`
- **AND** 引號詞的頭尾是同一種引號（`"` 或 `'`），長度至少 3，中間不含該引號、空白、控制字元與 `;`，也不以 `\` 結尾，中間可以有 `{`、`}`

#### Scenario: 名稱與長度的規則

- **WHEN** 送出 `id`、`serverName` 或其他文字欄位
- **THEN** `id` 符合 `^[0-9A-Za-z_-]{1,64}$`，`serverName` 去掉頭尾空白、把連續空白併成一個空格後，以空格切開的每段都是安全詞或引號詞
- **AND** `descr` 以外的欄位不超過 4,096 字元，`serverName` 以正規化後的值計算，`serverName` 與 `descr` 以外的欄位不含控制字元

#### Scenario: 監聽、協定與憑證路徑的規則

- **WHEN** 送出 `listen`、`rewriteListen`、`protocols`、`pem` 或 `key`
- **THEN** `listen` 與啟用中的 `rewriteListen` 的主機段依 `server-listen-validation`，`rewriteListen` 不論是否啟用都是安全詞
- **AND** `protocols` 以空格切開後每段都是 `SSLv2`、`SSLv3`、`TLSv1`、`TLSv1.1`、`TLSv1.2` 或 `TLSv1.3`，`pem`、`key` 不含 `{`、`}`

#### Scenario: 名稱含分號

- **WHEN** `serverName` 為 `a.test; error_log /tmp/x`
- **THEN** `msg` 結尾是 `serverName`，server 筆數不變

#### Scenario: 監聽主機段含注入內容

- **WHEN** `listen` 為 `1.2.3.4; error_log /tmp/x:80` 或 `a.com { } server {:80`
- **THEN** `msg` 結尾是 `listen`

#### Scenario: 停用中的轉址埠

- **WHEN** `ssl=0`、`rewriteListen` 為 `80; x`
- **THEN** `msg` 結尾是 `rewriteListen`

#### Scenario: 其他欄位

- **WHEN** `protocols` 為 `TLSv1.2 TLSv9`、兩個空格或一個換行，或 `pem` 為 `/a/{b}.pem`，或新增時 `id` 為 `x y`
- **THEN** `msg` 結尾分別是 `protocols`、`pem`、`id`

#### Scenario: 原有檢查在前

- **WHEN** `listen` 為 `abc`
- **THEN** 仍回 `serverStr.listenInvalid`

### Requirement: 合法的寫法照樣能存

符合欄位規則的值 MUST 存檔成功。

#### Scenario: 正規表示式名稱

- **WHEN** `serverName` 為 `waf-skip.test ~^waf\d+\.test$`
- **THEN** 存檔成功，預覽有 `server_name waf-skip.test ~^waf\d+\.test$;`

#### Scenario: 引號與空白

- **WHEN** `serverName` 為 `"~^www\d{1,3}\.example\.com$"`，或 TCP server 的 `serverName` 為 ` a.test \t b.test`（`\t` 是 Tab）
- **THEN** 都存檔成功，後者存成 `a.test b.test`

#### Scenario: location 的合法寫法

- **WHEN** location `path` 為 `~ ^/api/(v1|v2)/`、`~ "^/[0-9]{3}/"`、`= /`、`^~ /static/` 或 `@fallback`，`headerHost` 為 `$host:$server_port`，`rootPage` 為 `index.html  index.htm`（兩個空格），`rootPath` 為 `/www/a;b`
- **THEN** 都存檔成功

#### Scenario: 變數的位置

- **WHEN** location `value` 為 `http://up/${uri}/`
- **THEN** 存檔成功，改成 `http://up/${uri}` 時 `msg` 結尾是 `location[1].value`

### Requirement: location 欄位不合格時不存檔

`addOver` 的 `locationJson` 有欄位不合格時 MUST 回 `success:false`、`msg` 為 `<serverStr.invalidField> location[N].<欄位>`，N 是送出順序、從 1 起算，server 與 location 都不寫入。

欄位 MUST 符合下列規則，安全詞與引號詞同「server 欄位不合格時不存檔」。除了 `path` 必填，沒有值的欄位不檢查，有值就檢查，不看 location 類型。以下欄位都不含控制字元，不超過 4,096 字元，不得只有空格。

- `path` 是一個安全詞或引號詞，前面可以加 `=`、`~`、`~*` 或 `^~` 與空格。
- `value`、`upstreamPath`、`headerHost`、`returnUrl` 是安全詞。
- `upstreamType` 是 `http` 或 `https`，`rootType` 是 `root` 或 `alias`。
- `rootPath` 不含大括號。
- `rootPage` 以空格分開的每一段都是安全詞。

#### Scenario: 指出第幾筆

- **WHEN** 第 1 筆 `path` 為 `/ { } location /x`，或第 2 筆 `value` 為 `http://a; x`
- **THEN** `msg` 結尾分別是 `location[1].path`、`location[2].value`

#### Scenario: 其他欄位

- **WHEN** 第 1 筆 `upstreamType` 為 `http://evil;#`、`rootPage` 為 `index.html; x` 或 `returnUrl` 為 `https://a.test/}`
- **THEN** `msg` 結尾分別是 `location[1].upstreamType`、`location[1].rootPage`、`location[1].returnUrl`

#### Scenario: 路徑沒加引號或空白

- **WHEN** 第 1 筆 `path` 為 `~ ^/[0-9]{3}/`（沒加引號）或空字串
- **THEN** `msg` 結尾是 `location[1].path`

### Requirement: 描述不合格時不存檔

`server/editDescr`、`server/setLocationDescr`、`addOver` 的 `serverJson` 與 `/api/server/insertOrUpdateLocation` 送出的 `descr` 超過 1,000 字元，或含換行、Tab 以外的控制字元時，系統 MUST 回 `success:false`、`msg` 為 `<serverStr.invalidField> descr`，資料不變。`\r\n` 先換成 `\n` 再檢查與存檔。`addOver` 的 `locationJson` 帶的 `descr` 不驗也不採用。

#### Scenario: 超過長度

- **WHEN** `editDescr` 的 `descr` 為 1,001 個字
- **THEN** 回 `success:false`，該 server 的描述不變

#### Scenario: 控制字元

- **WHEN** `setLocationDescr` 的 `descr` 含 U+0000
- **THEN** 回 `success:false`

#### Scenario: 換行

- **WHEN** `descr` 為 `第一行\r\n第二行`
- **THEN** 成功，存成 `第一行\n第二行`

#### Scenario: 既有的長描述

- **WHEN** 某 location 的舊描述有 1,500 個字，編輯這個 server 只改 `path`
- **THEN** 成功，描述原樣保留

#### Scenario: locationJson 帶描述

- **WHEN** `addOver` 的 `locationJson` 某筆帶 `descr` 為 `x`，而對回的舊描述是 `d`
- **THEN** 存檔後描述為 `d`

### Requirement: 對外 API 套同一套規則，只檢查有送的欄位

POST `/api/server/insertOrUpdate` 與 `/api/server/insertOrUpdateLocation` 送出的欄位不合格時 MUST 回 `success:false`、`msg` 為 `<serverStr.invalidField> <欄位>`。沒送的欄位不檢查，原有的必填檢查不變。

#### Scenario: 只送不合格的名稱

- **WHEN** `insertOrUpdate` 只送 `id` 與 `serverName` 為 `a; b`
- **THEN** 回 `success:false`，`msg` 結尾是 `serverName`

#### Scenario: 既有資料不擋其他欄位

- **WHEN** 資料庫裡某 server 的 `serverName` 已是 `a; b`，只送 `id` 與 `descr` 為 `x`
- **THEN** 成功

#### Scenario: 名稱空白

- **WHEN** `insertOrUpdate` 的 `serverName` 為 ` a.test  b.test`
- **THEN** 存成 `a.test b.test`

#### Scenario: location 的 server 不存在

- **WHEN** `insertOrUpdateLocation` 的 `serverId` 不存在
- **THEN** 回 `success:false`、`msg` 為 `serverStr.notExist`，location 筆數不變

#### Scenario: location 路徑

- **WHEN** `insertOrUpdateLocation` 的 `path` 為 `/ { }`
- **THEN** `msg` 結尾是 `path`，`path` 為空時仍回 `path` 加 `apiStr.notFill`

### Requirement: 啟動時列出不合格的既有資料

啟動時 MUST 對每筆有問題的 server、location 各記一行警告，寫出 id 與第一個不合格的欄位、不含欄位的值，最後記一行 info。掃描不修改資料，掃描失敗不影響啟動。

#### Scenario: 名稱不合格

- **WHEN** 資料有一筆 `serverName` 為 `a; b` 的 server（id `s1`）
- **THEN** 記一行警告，含 `server s1 field serverName`，不含 `a; b`，資料不變

#### Scenario: 沒有不合格資料

- **WHEN** 所有資料都合格
- **THEN** 沒有警告行，info 為 `Server data check: 0 issue(s)`

#### Scenario: 掃描失敗

- **WHEN** 查詢丟例外
- **THEN** 記一行 `Server data check failed` 開頭的警告，不往外丟

#### Scenario: 監聽埠與欄位都有問題

- **WHEN** `s1` 的 `listen` 是 `1-5000`、`serverName` 是 `a; b`
- **THEN** 只有一行，含 `server s1 listen cannot be generated, field serverName is invalid`，info 為 `Server data check: 1 issue(s)`
