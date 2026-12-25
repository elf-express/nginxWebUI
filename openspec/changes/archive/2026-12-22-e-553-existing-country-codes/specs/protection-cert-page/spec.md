## MODIFIED Requirements

### Requirement: 產生 nginx 設定時略過不合格的國家代碼

產生 `geo_http.conf` 與 IP 查詢判斷國家時，系統 MUST 用同一套規則讀取資料庫裡既有的國家代碼：countries 以逗號切開，每段去掉前後空白，空的段落不算；剛好兩個 ASCII 英文字母的才合格，不必在系統的國家清單裡；合格的 MUST 轉成大寫，同一個 map 內重複的只輸出一次；其他的略過，合格的代碼正常輸出。全域與站台規則、封鎖（`mode=1`）與允許（`mode=0`）模式都 MUST 套用這套規則。讀取時 MUST NOT 修改資料庫裡的值。

#### Scenario: 資料庫有不合格的代碼

- **WHEN** 資料庫裡全域規則 `enable=true`、countries 是 `tw, PR ,TW,tw,<img>,A;},TWN`，產生 `geo_http.conf`
- **THEN** 封鎖模式（`mode=1`）的國家 map 恰有 `default 0;`、`TW 1;`、`PR 1;` 三行；允許模式（`mode=0`）恰有 `default 1;`、`TW 0;`、`PR 0;` 三行。檔案不含 `<img>`、`;}`，資料庫的值不變。

#### Scenario: 同時有站台規則

- **WHEN** 除了上一個情境的全域規則，另有站台規則 `serverId=s1`、`mode=1`、`enable=true`，countries 是 `jp,JP,tw`，產生 `geo_http.conf`
- **THEN** 站台的 map 恰有 `default 0;`、`JP 1;`、`TW 1;` 三行，全域的 map 與上一個情境相同。

#### Scenario: 沒有合格的代碼

- **WHEN** countries 是 `<img>,A;}`，產生 `geo_http.conf`
- **THEN** 國家 map 只有 default 一行：封鎖模式是 `default 0;`（全部放行），允許模式是 `default 1;`（全部封鎖）。

#### Scenario: IP 查詢與產生的 map 一致

- **WHEN** 在上面三個情境的資料下，以國家是 `TW`、`PR`、`JP` 的 IP 各做一次 IP 查詢
- **THEN** 每個站台的國家判定（封鎖或放行）都與該站台套用的 map 結果相同。

#### Scenario: nginx 載入產生的設定

- **WHEN** 把第一個情境產生的設定交給有 geoip2 模組的 nginx，並以不在白名單的 IP 送請求
- **THEN** `nginx -t` exit 0；封鎖模式下 `TW`、`PR` 回 403，`JP` 不是 403；允許模式下 `TW`、`PR` 不是 403，`JP` 回 403。
