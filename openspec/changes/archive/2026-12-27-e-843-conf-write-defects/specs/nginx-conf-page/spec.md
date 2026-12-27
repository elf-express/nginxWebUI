## ADDED Requirements

### Requirement: 替換等不到共用鎖時留下紀錄

替換（`/adminPage/conf/replace` 與 `/api/nginx/replace`）等共用鎖逾時或等待中被中斷時，伺服器日誌 MUST 有一行 WARN，含 `op=replace`、`reason=timeout` 或 `reason=interrupted`，逾時 MUST 另含 `limit=<秒數>s`；回應與零寫入照「替換與重載互相等待」 MUST 不變，日誌 MUST NOT 含設定內容。

#### Scenario: 在「啟用配置」頁替換時等鎖逾時留下紀錄

- **WHEN** 等鎖時限設 1 秒，重載指令持鎖停住；超管 POST `/adminPage/conf/replace`。
- **THEN** 回 `confStr.busyRetry`，正式主檔與 `conf.d` 沒有變；日誌恰有一行 WARN 含 `op=replace`、`reason=timeout`、`limit=1s`。

#### Scenario: 用 API 替換時等鎖逾時留下紀錄

- **WHEN** 等鎖時限設 1 秒，重載指令持鎖停住；以有寫入權限的 token POST `/api/nginx/replace`。
- **THEN** 回 `confStr.busyRetry` 的文字；日誌恰有一行 WARN 含 `op=replace`、`reason=timeout`、`limit=1s`。

#### Scenario: 替換等鎖時被中斷留下紀錄

- **WHEN** 替換排在共用鎖上等待；等待的執行緒被中斷。
- **THEN** 回 `confStr.stoppedRetry`，中斷旗標仍在；日誌恰有一行 WARN 含 `op=replace`、`reason=interrupted`。

#### Scenario: 替換成功時沒有等鎖紀錄

- **WHEN** 共用鎖沒有人持有；超管送出替換並成功。
- **THEN** 日誌沒有含 `op=replace` 的 WARN。

### Requirement: 重載指令有時限

`/adminPage/conf/reload` 發出的重載指令 MUST 最多執行 60 秒（系統屬性 `nginxwebui.reloadTimeoutSeconds` 可覆寫；不是正整數時 MUST 用 60 並記 WARN）。逾時時指令與它的子程序 MUST 被停掉、共用鎖 MUST 放開，MUST 回 `success:false`、`msg` 等於 `confStr.reloadTimeout`，並記一行含 `reload`、`limit=<秒數>s` 的 WARN；限時執行回報輸出讀不完或讀取出錯時 MUST 同樣處理。未逾時的結果 MUST 照舊。等待中被中斷時 MUST 保留中斷旗標、放開共用鎖，回應 MUST 含 `confStr.reloadFail`。經同一個方法的 `/api/nginx/reload`、憑證續簽與遠端批次 MUST 一併適用。

#### Scenario: 重載指令逾時

- **WHEN** 時限設 1 秒，重載指令換成會跑 30 秒的指令；超管 POST `/adminPage/conf/reload`。
- **THEN** 10 秒內回 `success:false`、`msg` 等於 `confStr.reloadTimeout`；那個指令的程序已不存在；日誌恰有一行 WARN 含 `reload`、`limit=1s`，不含 `nginx -t`。

#### Scenario: 重載逾時之後替換

- **WHEN** 時限設 1 秒，重載指令換成會跑 30 秒的指令，超管 POST `/adminPage/conf/reload` 已回逾時；回應之後超管 POST `/adminPage/conf/replace`。
- **THEN** 不必等就成功（共用鎖已放開）。

#### Scenario: 用 API 重載時逾時

- **WHEN** 時限設 1 秒，重載指令換成會跑 30 秒的指令；以 token POST `/api/nginx/reload`。
- **THEN** `success:false`。

#### Scenario: 重載指令在時限內成功

- **WHEN** 重載指令 1 秒內結束、輸出不含 `[error]` 與 `[emerg]`（正式時限）；POST `/adminPage/conf/reload`。
- **THEN** `success:true`，內容含 `confStr.reloadSuccess` 與輸出，與現在相同。

#### Scenario: 重載時限的設定值不是正整數

- **WHEN** `nginxwebui.reloadTimeoutSeconds` 設成 `abc` 或 `0`；呼叫讀取重載時限的方法。
- **THEN** 得到 60，日誌有一行含這個屬性名稱的 WARN。

#### Scenario: 等重載指令時被中斷

- **WHEN** 重載指令執行中；等待的執行緒被中斷。
- **THEN** 回 `success:true`、內容含 `confStr.reloadFail`，中斷旗標仍在，共用鎖已放開。

#### Scenario: 重載指令的輸出讀取出錯

- **WHEN** 限時執行回報輸出讀取出錯（例外訊息含 `nginx -t`）；POST `/adminPage/conf/reload`。
- **THEN** `success:false`、`msg` 等於 `confStr.reloadTimeout`；恰有一行 WARN 含 `reload` 與 `limit=`，該行與附帶的例外都不含 `nginx -t`；共用鎖已放開。

### Requirement: 校驗例外沒有訊息時不顯示 null

`conf/checkBase`、`conf/check`、`conf/checkDetail` 執行 `nginx -t` 時丟出沒有訊息的例外（逾時例外除外），輸出 MUST 當成空字串；回應 MUST NOT 含字面 `null`，其餘 MUST 照舊。

#### Scenario: 校驗目前設定時丟出沒有訊息的例外

- **WHEN** `nginxExe` 非空，`checkBase` 的執行換成丟 `new RuntimeException()`；超管 POST `/adminPage/conf/checkBase`。
- **THEN** `success:false`，`msg` 含 `confStr.verifyFail`，不含 `null`。

#### Scenario: 校驗送出的設定時丟出沒有訊息的例外

- **WHEN** `NginxTestService` 的執行換成丟 `new RuntimeException()`；超管 POST `/adminPage/conf/checkDetail`，再 POST `/adminPage/conf/check`。
- **THEN** `checkDetail` 的 `obj.passed` 是 false，`obj.html` 含 `confStr.verifyFail`、不含 `null`；`check` 的回應也不含 `null`。

#### Scenario: 校驗時丟出有訊息的例外

- **WHEN** 例外訊息是 `boom`；超管 POST `/adminPage/conf/checkDetail`，再 POST `/adminPage/conf/check`。
- **THEN** 輸出含 `boom`（照舊）。
