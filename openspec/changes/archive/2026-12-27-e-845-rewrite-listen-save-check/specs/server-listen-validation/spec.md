## ADDED Requirements

### Requirement: 後台存檔擋下產生不出設定的轉址埠

POST `/adminPage/server/addOver` 在 `proxyType=0`、`ssl=1`、`rewrite=1`、`rewriteListen` 非空且通過現有全部檢查時，MUST 另以產生設定的同一個判斷（`rewriteListenValid`，帶表單的 `ipv6`）檢查 `rewriteListen`。不通過 MUST 回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，不寫入，也不留下其他副作用。`serverStr.rewriteListenInvalid` MUST 有三語。通過存檔的轉址埠，產生設定時 MUST 不會因轉址埠而被略過。

既有條文中轉址埠「以逗號分隔、範圍可遞增或遞減」指格式檢查，與本條不一致時以本條為準。「後台存檔擋下不合規的監聽埠」的「合法格式」情境只適用於 `listen`。

#### Scenario: 產生不出設定的轉址埠

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`ipv6` 為 0 與 1 各一次，`rewriteListen` 分別送 `80,81`、`90-80`、`80-90,100`、`127.0.0.1:80,81`、`[::1]:90-80`
- **THEN** 每個都回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，沒有寫入

#### Scenario: 產生得出設定的轉址埠

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`ipv6` 為 0 與 1 各一次，`rewriteListen` 分別送 `80`、`80-90`、`80-80`、`127.0.0.1:80`、`[::1]:80-90`
- **THEN** 都存檔成功，以這些值產生設定時該筆 `listenValid` 為 true，設定裡有它的 `server` 區塊

#### Scenario: unix 開頭的轉址埠

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，送出 `rewriteListen=unix:80`
- **THEN** `ipv6=0` 存檔成功且產生得出來，`ipv6=1` 回 `serverStr.rewriteListenInvalid`，沒有寫入

#### Scenario: 格式與主機段的錯誤在前

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`rewriteListen` 分別送 `abc`、`[zz]:80`、`[zz]:90-80`
- **THEN** `abc` 的 `msg` 等於 `serverStr.listenInvalid`，另外兩個的 `msg` 結尾是 `rewriteListen`

#### Scenario: 轉址沒有啟用時不檢查

- **WHEN** `ssl=0`、`rewrite=0`、`serverJson` 缺少 `rewrite`，或類型為 TCP／UDP 且指向存在的對應負載均衡，各送一次 `rewriteListen=80,81`
- **THEN** 都存檔成功

#### Scenario: 主要監聽埠的規則不變

- **WHEN** HTTP、`ssl=1`、`rewrite=1`、`rewriteListen` 留空，`listen` 分別送 `80,81`、`90-80`
- **THEN** 都存檔成功

#### Scenario: 訊息有三語

- **WHEN** 從三個訊息檔讀 `serverStr.rewriteListenInvalid`
- **THEN** zh_TW 為「轉址監聽埠只能填一個埠或由小到大的範圍，例如 80、80-90；開啟 IPv6 時不能用 unix: 開頭。」，zh_CN 為「跳转监听端口只能填一个端口或由小到大的范围，例如 80、80-90；开启 IPv6 时不能用 unix: 开头。」，en_US 為「The redirect listen port must be a single port or an ascending range, for example 80 or 80-90. It cannot start with unix: when IPv6 is on.」，英文那一份不含中文字

#### Scenario: 被擋下時不搬憑證檔

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`pem`、`key` 帶兩個有效的上傳代號，送出 `rewriteListen=80,81`
- **THEN** 回 `serverStr.rewriteListenInvalid`，`<home>/cert/` 沒有新檔，兩個代號仍然有效

#### Scenario: 憑證內容的錯誤在前

- **WHEN** HTTP、`listen=443`、`ssl=1`、`rewrite=1`，`pem` 指向的內容不合格，又送出 `rewriteListen=80,81`
- **THEN** 回 `serverStr.certFileInvalid`，沒有寫入

### Requirement: 對外 API 擋下產生不出設定的轉址埠

`/api/server/insertOrUpdate` 在合併後為 HTTP、SSL 與轉址均開啟，且請求帶入非空 `rewriteListen` 並通過現有全部檢查時，MUST 套用「後台存檔擋下產生不出設定的轉址埠」的同一個判斷。`ipv6` MUST 用請求帶的值，沒帶用資料庫值，新建沒帶當 0。不通過 MUST 回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，資料庫不變。請求沒帶 `rewriteListen` 時 MUST 不檢查既有的值。

既有條文中 `rewriteListen`「範圍可遞增或遞減，才算合格」指格式檢查，與本條不一致時以本條為準。

#### Scenario: 產生不出設定的轉址埠

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=80,81`，另一次送 `90-80`
- **THEN** 都回 `success:false`、`msg` 等於 `serverStr.rewriteListenInvalid`，資料庫裡的 `rewriteListen` 不變

#### Scenario: 由小到大的範圍

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=80-90`
- **THEN** 更新成功

#### Scenario: 沒帶 ipv6 時用資料庫的值

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=unix:80`
- **THEN** 既有 `ipv6=1` 時回 `serverStr.rewriteListenInvalid`，既有 `ipv6=0` 時更新成功

#### Scenario: 只更新描述時保留舊值

- **WHEN** 既有資料 `rewriteListen=80,81`、`ssl=1`、`rewrite=1`，只送 `id` 與 `descr`
- **THEN** 更新成功，`rewriteListen` 仍是 `80,81`

#### Scenario: 沒開 SSL 時不檢查

- **WHEN** 既有資料 `ssl=0`，只送 `id` 與 `rewriteListen=80,81`
- **THEN** 更新成功

#### Scenario: 格式的錯誤在前

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`，只送 `id` 與 `rewriteListen=abc`
- **THEN** `msg` 等於 `serverStr.listenInvalid`

#### Scenario: 請求開啟 ipv6

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`、`ipv6=0`，送 `id`、`ipv6=1` 與 `rewriteListen=unix:80`
- **THEN** 回 `serverStr.rewriteListenInvalid`，資料庫不變

#### Scenario: 請求關閉 ipv6

- **WHEN** 既有資料 HTTP、`ssl=1`、`rewrite=1`、`ipv6=1`，送 `id`、`ipv6=0` 與 `rewriteListen=unix:80`
- **THEN** 更新成功

#### Scenario: 新建沒帶 ipv6

- **WHEN** 新建不帶 `ipv6`，送 `listen=443`、`ssl=1`、`rewrite=1`、`rewriteListen=unix:80`
- **THEN** 新增成功
