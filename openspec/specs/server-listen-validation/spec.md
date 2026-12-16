# server-listen-validation Specification

## Purpose

記錄反向代理的監聽埠與轉址埠在後台存檔、對外 API 存檔時的格式檢查，以及產生 nginx 設定時單一 server 出錯不影響其他 server 的行為。

## Requirements

### Requirement: 後台存檔擋下不合規的監聽埠

後台 Vue 版與舊頁的 POST `addOver` MUST 在寫入前檢查 HTTP、TCP、UDP 的 `listen`。只有 `proxyType=0`、`ssl=1`、`rewrite=1` 且 `rewriteListen` 非空時才檢查轉址埠。 格式檢查 MUST 取最後一個 `:` 後的埠字串，沒有 `:` 時取整串，不驗主機段。以逗號分隔，不得有空項，每項為 `N` 或 `N-M`，端點為 1–65535 的十進位整數，不含空白或正負號，範圍可遞增或遞減。

#### Scenario: 監聽埠格式

- **WHEN** 送出 `abc`、`0`、`65536`、`80 `、`80,`、`+80`、`127.0.0.1`、空字串或 null
- **THEN** 各回 `success:false`、`msg` 為 `serverStr.listenInvalid`，不寫入資料庫

#### Scenario: 合法格式

- **WHEN** 送出 `80`、`80-90`、`90-80`、`80,81` 或 `[::1]:8443`
- **THEN** 均可存檔

#### Scenario: 轉址條件

- **WHEN** HTTP 開啟 SSL 和轉址，送出 `rewriteListen=abc`
- **THEN** 拒絕寫入並回 `serverStr.listenInvalid`，留空則成功且不產生該行轉址監聽設定

#### Scenario: 未使用轉址

- **WHEN** `ssl=0`、`rewrite=0`、`serverJson` 缺少 `rewrite` 或類型為 TCP／UDP
- **THEN** 即使 `rewriteListen=abc` 也可存檔

### Requirement: 對外 API 的監聽埠檢查不破壞部分更新

`/api/server/insertOrUpdate` MUST 維持合併檢查順序，缺少的 `proxyType`、`ssl`、`rewrite` 採資料庫值。合併後 `listen` 必填。只檢查請求帶入的非空 `listen`，以及合併後為 HTTP、SSL 與轉址均開啟時請求帶入的非空 `rewriteListen`。格式錯誤回 `serverStr.listenInvalid`，資料庫不變。 格式檢查 MUST 取最後一個 `:` 後的埠字串，沒有 `:` 時取整串，不驗主機段。以逗號分隔，不得有空項，每項為 `N` 或 `N-M`，端點為 1–65535 的十進位整數，不含空白或正負號，範圍可遞增或遞減。

#### Scenario: 必填與格式

- **WHEN** 新建未帶 `listen`
- **THEN** 回 `"listen" + apiStr.notFill`，若帶 `listen=abc` 則回 `serverStr.listenInvalid`

#### Scenario: 僅更新描述

- **WHEN** 既有 `listen=80,` 或 `rewriteListen=80:`，只送 `id` 和 `descr`
- **THEN** 更新成功，監聽與轉址值均保留

#### Scenario: 沿用既有開關

- **WHEN** 對 HTTP、`ssl=1`、`rewrite=1` 的資料送 `rewriteListen=abc`
- **THEN** 回 `serverStr.listenInvalid` 且不寫入，既有 `ssl=0` 時則成功

### Requirement: 單一 server 出錯不再讓整份設定產生失敗

產生設定時 MUST 個別處理 HTTP、TCP、UDP 區塊的 Exception，整筆略過出錯的 server，不建立拆分檔、不令 HTTP 區塊因此出現，其他 server 正常輸出。每筆錯誤各記一筆警告及一行最外層註解，識別資訊只含 id，不含監聽內容。`listen` 為 null、空字串或埠解析會拋例外時，或 HTTP 啟用 SSL、轉址與 IPv6 且非空 `rewriteListen` 在替換 IP 時會拋例外時，`listenValid` MUST 為 false 且略過該筆，其餘為 true。

#### Scenario: 五筆錯誤與兩筆正常資料並存

- **WHEN** 啟用的 HTTP、TCP、UDP 各一筆 `listen=abc`，TCP／UDP 指向存在的對應 upstream，另有 HTTP 空監聽及 HTTP `proxyType=0`、`ssl=1`、`rewrite=1`、`ipv6=1`、`rewriteListen=80:`，再加入正常 HTTP、TCP 各一筆並產生設定
- **THEN** 結果非 null，含兩筆正常區塊，五筆錯誤均為 `listenValid=false`，無其內容或拆分檔，最外層各有一行只標 id、不含 `abc` 的註解

#### Scenario: 只有一筆出錯的 HTTP

- **WHEN** 唯一一筆 HTTP 產生區塊失敗
- **THEN** 設定非 null 且仍有該筆最外層註解

#### Scenario: 單筆預覽

- **WHEN** 預覽 `listenValid=false` 的 server
- **THEN** 回 `success:false` 與 `serverStr.listenInvalid`，id 不存在或其他例外則回 `success:false` 與 `commonStr.errorInfo`

### Requirement: 現在產生得出設定的寬鬆寫法不受影響

產生設定時 MUST 保留能正常輸出的既有監聽寫法及其逐字輸出，不以存檔格式篩除或改寫資料。

#### Scenario: 既有寬鬆格式

- **WHEN** 啟用的 server 分別使用 `80,`、`0-10`、`+80` 並產生設定
- **THEN** `80,` 與 `+80` 各產生 `listen 80;`，`0-10` 依序產生 `listen 0;` 到 `listen 10;` 共 11 行，`listenValid` 均為 true
