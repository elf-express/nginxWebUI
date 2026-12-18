## ADDED Requirements

### Requirement: 目錄內的站台憑證照原路徑寫

`serverList` 每筆的 `pem`、`key` 各自判斷：內容（`pemStr`、`keyStr`）不空白、路徑在固定目錄內時，系統 MUST 照原路徑寫檔，資料庫存原路徑；不在時照「匯入不寫目錄外的站台憑證」改存。路徑或內容空白時不寫檔、不改存。照原路徑寫時，檔案寫到正規化後的路徑（`\` 換成 `/`、轉成絕對路徑並正規化），資料庫照存匯入檔的原值。

固定目錄是 `<home>/cert/`、`<home>/.acme.sh/`、`<home>/importCert/`。「在固定目錄內」須符合全部條件：

- `\` 換成 `/`、轉成絕對路徑並正規化後，在固定目錄底下且不是目錄本身；解析失敗算不在。
- 不含控制字元（`\u0000`–`\u001F`、`\u007F`）、空白字元（`\s`）與 `?`、`<`、`>`、`|`、`"`、`#`、`&`、`;`、`'`、`` ` ``、`{`、`}`、`$`。
- 目標檔與固定目錄以下各層已存在的目錄都不是符號連結（固定目錄本身與上層不檢查）。

#### Scenario: cert 目錄內的憑證

- **WHEN** 匯入檔 `serverList` 某筆 `pem` 為 `<home>/cert/a.pem`、`pemStr` 為 `x`
- **THEN** `<home>/cert/a.pem` 內容為 `x`；資料庫存 `<home>/cert/a.pem`。

#### Scenario: ACME 萬用字元憑證目錄

- **WHEN** 在 Linux 上，`pem` 為 `<home>/.acme.sh/*.example.com_ecc/fullchain.cer`、`pemStr` 不空白
- **THEN** 照原路徑寫。

#### Scenario: 路徑含 nginx 設定檔會刪掉的字元

- **WHEN** `pem` 為 `<home>/cert/a b.pem`、id `1001`、`pemStr` 為 `x`
- **THEN** 不算目錄內，改存到 `<home>/importCert/1001.pem`；`<home>/cert/a b.pem`、`<home>/cert/ab.pem` 都不存在；資料庫存新路徑 `<home>/importCert/1001.pem`。
- **AND** `pem` 改為 `<home>/cert/a&b.pem` 時，同樣改存到 `<home>/importCert/1001.pem`；`<home>/cert/a&b.pem`、`<home>/cert/ab.pem` 都不存在；資料庫存新路徑 `<home>/importCert/1001.pem`。

### Requirement: 改存的檔不被同一包的 certZip 刪掉

系統 MUST 在同一包同時帶需要改存的站台與 `certZip` 時，讓改存的檔在匯入結束後仍在。

#### Scenario: 同一包帶改存站台與 certZip

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`，同一包另帶 `certZip`
- **THEN** 匯入成功後 `<home>/importCert/1001.pem` 仍在、內容為 `x`。

### Requirement: 改存目標是符號連結時不寫入

需要改存的站台，其 `<home>/importCert/<server id>.pem`（或 `.key`）已存在而且是符號連結時，系統 MUST NOT 寫到連結指向的位置，也 MUST NOT 刪除該連結；該檔單筆寫入失敗、不往外丟例外，匯入照常完成，資料庫存新路徑。

#### Scenario: 改存目標事先是連結

- **WHEN** JUnit，暫存 home，`<home>/importCert/1001.pem` 事先是指向 `<tmp>/t.pem`（內容 `old`）的連結；匯入 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`
- **THEN** 沒有丟例外；`<tmp>/t.pem` 內容仍是 `old`；連結仍在；`insertAll` 收到的 `pem` 為 `<home>/importCert/1001.pem`；`/etc/cron.d/e602` 不存在。

### Requirement: 需要改存的站台 id 不合格時整包拒絕

需要改存的那一筆 `id` 不符合 `^[0-9A-Za-z_-]{1,64}$` 時，系統 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packFileInvalid`，指出 `serverList`、第幾筆（從 1 起算）、`id`。不需要改存的站台不檢查 `id`。

#### Scenario: 需要改存的站台 id 含路徑字元

- **WHEN** 本機有 1 筆 basic；匯入檔 `serverList` 第 2 筆 id `../1`、`pem` 為 `/tmp/a.pem`、`pemStr` 為 `x`
- **THEN** `success:false`、`msg` 指出 `serverList`、`2`、`id`；本機 basic 仍是 1 筆；`/tmp/a.pem` 與 `<home>/importCert/` 底下都沒有新檔。

#### Scenario: 不需要改存時不檢查 id

- **WHEN** 匯入檔 `serverList` 第 2 筆 id `../1`、`pem` 為 `/tmp/a.pem`、`pemStr` 為空字串（不需要改存）
- **THEN** 匯入成功。

### Requirement: 密碼名稱不合格時整包拒絕

`passwordList` 某筆 `name` 為 null、空字串、含 `..`、`/`、`\`，或含 `` [\s?<>|"#&;'`] `` 任一字元時，系統 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packFileInvalid`，指出 `passwordList`、第幾筆（從 1 起算）、`name`。同一包的 `serverList` 與 `passwordList` 都不合格時，MUST 先報 `serverList`。

#### Scenario: 名稱含上層目錄

- **WHEN** 本機有 1 筆 basic；匯入檔 `passwordList` 第 1 筆 `name` 為 `../x`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；本機 basic 仍是 1 筆。

#### Scenario: 名稱含空白

- **WHEN** 本機有 1 筆 basic；匯入檔 `passwordList` 第 1 筆 `name` 為 `a b`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；本機 basic 仍是 1 筆。

#### Scenario: 站台與密碼都不合格時先報站台

- **WHEN** `serverList` 第 2 筆需要改存且 id 不合格，`passwordList` 第 1 筆 `name` 也不合格
- **THEN** `msg` 指出 `serverList`、`2`、`id`。

### Requirement: 密碼檔目標是符號連結時整包拒絕

`passwordList` 某筆 `pathStr` 不空白，而 `<home>/password/<name>` 已存在而且是符號連結時，系統 MUST 整包拒絕、不呼叫 `ConfService.setAsycPack`，回 `exportStr.packFileInvalid`，指出 `passwordList`、第幾筆（從 1 起算）、`name`；連結指向的檔 MUST 不變。

#### Scenario: 密碼檔位置是連結

- **WHEN** JUnit，暫存 home，`<home>/password/u1` 是指向 `<tmp>/t`（內容 `old`）的連結；匯入檔 `passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為 `u1:abc`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；`setAsycPack` 沒有被呼叫；`<tmp>/t` 內容仍是 `old`。

#### Scenario: 密碼內容為空時不檢查連結

- **WHEN** `<home>/password/u1` 是指向 `<tmp>/t`（內容 `old`）的連結；匯入檔 `passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為空字串
- **THEN** 匯入成功；`<tmp>/t` 內容仍是 `old`。

### Requirement: 同步接收端與本機目標同樣檢查

系統 MUST 讓 `/adminPage/remote/setAsycPack` 與 `remote/asyc` 的本機目標，對「需要改存的站台 id 不合格時整包拒絕」「密碼名稱不合格時整包拒絕」兩條的不合格包同樣整包拒絕；寫入時 MUST 同樣改存站台憑證、重算密碼路徑。

#### Scenario: 接收端收到不合格的密碼名稱

- **WHEN** 本機有 1 筆 basic，超管 POST `remote/setAsycPack`，`json` 的 `passwordList` 第 1 筆 `name` 為 `../x`
- **THEN** `success:false`、`msg` 指出 `passwordList`、`1`、`name`；本機 basic 仍是 1 筆。

#### Scenario: 本機目標收到不合格的密碼名稱

- **WHEN** JUnit，執行 `asyc(<來源>, {"local"}, {"password"})`，來源回傳的包 `passwordList` 第 1 筆 `name` 為 `../x`
- **THEN** 本機 `ConfService.setAsycPack` 沒有被呼叫；回應 `success:false`，`msg` 含 `remoteStr.asycLocalFail` 包住的 `exportStr.packFileInvalid`。

#### Scenario: 接收端改存目錄外的站台憑證

- **WHEN** 超管 POST `remote/setAsycPack`，`json` 的 `serverList` 第 1 筆 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`
- **THEN** 成功；`<home>/importCert/1001.pem` 內容為 `x`；`/etc/cron.d/e602` 不存在。

### Requirement: setAsycPack 本身不寫目錄外的檔

不經匯入與同步兩個入口、直接呼叫 `ConfService.setAsycPack` 時，密碼 `name` 不合格、密碼檔目標是符號連結（`pathStr` 不空白），或需要改存的站台 id 不合格，系統 MUST 丟 `AsycPackWriteException`，密碼的段落為 `passwordList`、站台的段落為 `serverList`；固定目錄外 MUST NOT 有新檔。

#### Scenario: 直接呼叫時名稱含上層目錄

- **WHEN** JUnit，暫存 home，`passwordList` 第 1 筆 `name` 為 `../x`、`pathStr` 為 `x`，直接呼叫 `setAsycPack`
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `passwordList`；`<home>/x`（`<home>/password/../x` 正規化後的位置）不存在；`<home>/password/` 底下與暫存 home 的上層目錄都沒有新增檔案。

#### Scenario: 直接呼叫時密碼檔位置是連結

- **WHEN** JUnit，暫存 home，`<home>/password/u1` 是指向 `<tmp>/t`（內容 `old`）的連結，`passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為 `u1:abc`，直接呼叫 `setAsycPack`
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `passwordList`；`<tmp>/t` 內容仍是 `old`。

### Requirement: 壓縮檔項目不寫到目錄外

`acmeZip`、`certZip` 內含名稱帶 `../` 或絕對路徑的項目時，系統 MUST NOT 寫到 `<home>/.acme.sh/`、`<home>/cert/` 以外；匯入 MUST 回 `exportStr.packWriteFail`，段落為 `acmeZip` 或 `certZip`。

#### Scenario: certZip 含上層目錄項目

- **WHEN** JUnit，暫存 home，`certZip` 為含項目 `../evil.txt` 的 zip 的 Base64
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `certZip`；`<home>/evil.txt` 不存在。

#### Scenario: acmeZip 含上層目錄項目

- **WHEN** JUnit，暫存 home，`acmeZip` 為含項目 `../evil.txt` 的 zip 的 Base64
- **THEN** 丟 `AsycPackWriteException`，`getSegment()` 為 `acmeZip`；`<home>/evil.txt` 不存在。

### Requirement: 新增字串三語同步（packFileInvalid）

系統 MUST 讓三份 `messages*.properties` 都有 `exportStr.packFileInvalid`，值如下：

- `messages_zh_TW.properties`：`檔案路徑資料不合格，已整包拒絕，沒有寫入任何資料：{0} 第 {1} 筆，欄位 {2}`
- `messages.properties`（簡中）：`文件路径数据不合格，已整包拒绝，没有写入任何数据：{0} 第 {1} 笔，字段 {2}`
- `messages_en_US.properties`：`Invalid file path data. The whole package was rejected and nothing was written: {0} item {1}, field {2}`

#### Scenario: packFileInvalid 三語齊全

- **WHEN** 讀三份檔案
- **THEN** 鍵都存在；en_US 的值不含 CJK 字元；簡中與繁中用 `\uXXXX` 寫，解碼後與上列的值相同；`I18nControllerTest.allLanguagesHaveSameKeys` 通過。

### Requirement: 相對路徑的 home 也照固定目錄判斷

`home` 是相對路徑時，系統 MUST 把匯入檔的 `pem`／`key` 解析成絕對路徑後再判斷：在固定目錄內就照原路徑寫、資料庫存原值、不改存；不在固定目錄內的照舊改存，資料庫存 `homeConfig.home` 開頭的新路徑。密碼檔的符號連結檢查與寫檔 MUST 用同一個解析後的路徑。

相對路徑與固定目錄都用 hutool `FileUtil.getAbsolutePath(<字串>)` 的結果再正規化，與程式其他地方讀寫同一個路徑字串時的位置相同；`java -jar` 執行時等於以工作目錄解析。

#### Scenario: 相對 home 內的憑證不改存

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`；`serverList` 第 1 筆 id `1001`、`pem` 為 `<rel>/cert/a.pem`、`pemStr` 為 `x`
- **THEN** `FileUtil.file("<rel>/cert/a.pem")` 內容為 `x`；`insertAll` 收到的 `pem` 為 `<rel>/cert/a.pem`；`FileUtil.file("<rel>/importCert/1001.pem")` 不存在。

#### Scenario: 相對 home 外的憑證改存

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`；`serverList` 第 1 筆 id `1001`、`pem` 為暫存目錄外的絕對路徑 `<out>/e602.pem`、`pemStr` 為 `x`
- **THEN** `FileUtil.file("<rel>/importCert/1001.pem")` 內容為 `x`；`<out>/e602.pem` 不存在；`insertAll` 收到的 `pem` 為 `<rel>/importCert/1001.pem`。

#### Scenario: 相對路徑跳出固定目錄時改存

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`；`serverList` 第 1 筆 id `1001`、`pem` 為 `<rel>/cert/../a.pem`、`pemStr` 為 `x`
- **THEN** `FileUtil.file("<rel>/importCert/1001.pem")` 內容為 `x`；`insertAll` 收到的 `pem` 為 `<rel>/importCert/1001.pem`；`FileUtil.file("<rel>/a.pem")` 不存在。

#### Scenario: 相對 home 下密碼檔位置是連結

- **WHEN** JUnit，`home` 為相對字串 `<rel>/`，`FileUtil.file("<rel>/password/u1")` 是指向 `<out>/t`（內容 `old`）的連結；`passwordList` 第 1 筆 `name` 為 `u1`、`pathStr` 為 `u1:abc`
- **THEN** 整包檢查回 `passwordList`、`1`、`name`；`<out>/t` 內容仍是 `old`。

### Requirement: 匯入不寫目錄外的站台憑證

`export/dataImport` 收到 `serverList` 某筆 `pem` 或 `key` 不在固定目錄內（判斷見「目錄內的站台憑證照原路徑寫」）、內容不空白時，系統 MUST 把內容寫到 `<home>/importCert/<server id>.pem`（或 `.key`），資料庫裡該筆的 `pem`（或 `key`）存成新路徑；原路徑 MUST NOT 被建立或覆蓋。

#### Scenario: 指到主機其他位置的憑證

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `/etc/cron.d/e602`、`pemStr` 為 `x`
- **THEN** 匯入成功；`<home>/importCert/1001.pem` 內容為 `x`；`/etc/cron.d/e602` 不存在；資料庫該筆 `pem` 為 `<home>/importCert/1001.pem`。

#### Scenario: 以上層目錄跳出固定目錄

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `<home>/cert/../../e602.pem`、`pemStr` 為 `x`
- **THEN** 匯入成功；改存到 `<home>/importCert/1001.pem`、內容為 `x`；`<home>/cert/../../e602.pem` 不存在；資料庫該筆 `pem` 為 `<home>/importCert/1001.pem`。

#### Scenario: 另一台主機的資料目錄

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為另一台主機的 `/home/a/nginxWebUI/cert/x.pem`、`pemStr` 為 `x`
- **THEN** 改存到 `<home>/importCert/1001.pem`；資料庫該筆 `pem` 存新路徑 `<home>/importCert/1001.pem`。

#### Scenario: 固定目錄內的符號連結

- **WHEN** 匯入檔 `serverList` 第 1 筆 id `1001`、`pem` 為 `<home>/cert/l.pem`、`pemStr` 為 `x`，而 `l.pem` 是指向 `<tmp>/t.pem`（內容 `old`）的符號連結
- **THEN** 改存到 `<home>/importCert/1001.pem`、內容為 `x`；`<tmp>/t.pem` 內容仍是 `old`；資料庫該筆 `pem` 為 `<home>/importCert/1001.pem`。

### Requirement: 密碼檔一律存在

系統 MUST 在匯入時不採用 `passwordList` 的 `path`，以 `<home>/password/<name>` 寫檔並存進資料庫。`pathStr` 空白時不寫檔，資料庫仍存 `<home>/password/<name>`。

#### Scenario: 匯入檔指定系統檔案

- **WHEN** `passwordList` 第 1 筆 `name` 為 `u1`、`path` 為 `/root/.ssh/authorized_keys`、`pathStr` 為 `u1:abc`
- **THEN** 匯入成功；`<home>/password/u1` 內容為 `u1:abc`；`/root/.ssh/authorized_keys` 未被改動；資料庫該筆 `path` 為 `<home>/password/u1`。

#### Scenario: 匯入檔指定不存在的位置

- **WHEN** `passwordList` 某筆 `name` 為 `u1`、`path` 為 `/tmp/e602-old`、`pathStr` 為 `u1:abc`
- **THEN** `/tmp/e602-old` 不存在；`<home>/password/u1` 內容為 `u1:abc`。

#### Scenario: 密碼內容為空

- **WHEN** `passwordList` 某筆 `name` 為 `u1`、`path` 為 `/tmp/e602-old`、`pathStr` 為空
- **THEN** 不寫檔；資料庫該筆 `path` 仍為 `<home>/password/u1`。

### Requirement: 不再接受密碼名稱不合格的匯入檔與同步包

`passwordList` 有一筆 `name` 不合格（見「密碼名稱不合格時整包拒絕」）的匯入檔與同步包，系統 MUST NOT 再寫入；MUST 以拒絕結果回報，指出 `passwordList`、第幾筆、`name`。

#### Scenario: 名稱不合格的舊備份被拒

- **WHEN** 以尚未檢查密碼名稱的舊版本匯出、`passwordList` 第 1 筆 `name` 為 `../x` 的備份，匯入
- **THEN** `success:false`，`msg` 指出 `passwordList`、`1`、`name`。

#### Scenario: 改成合格名稱後可匯入

- **WHEN** 把該備份 `passwordList` 第 1 筆的 `name` 由 `../x` 改成 `x` 後再匯入
- **THEN** 匯入成功，`<home>/password/x` 存在。
