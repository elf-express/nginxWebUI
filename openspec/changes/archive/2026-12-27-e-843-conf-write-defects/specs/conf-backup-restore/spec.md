## ADDED Requirements

### Requirement: 還原等不到共用鎖時留下紀錄

還原（`/adminPage/bak/replace`）等共用鎖逾時或等待中被中斷時，伺服器日誌 MUST 有一行 WARN，含 `op=restore`、`reason=timeout` 或 `reason=interrupted`、`bak=<備份 id>`，逾時 MUST 另含 `limit=<秒數>s`；回應與零變更照「還原與重載互相等待」 MUST 不變。

#### Scenario: 還原等鎖逾時留下紀錄

- **WHEN** 等鎖時限設 1 秒，重載指令持鎖停住，有一份備份 X；超管還原 X。
- **THEN** 回 `confStr.busyRetry`，沒有新快照；日誌恰有一行 WARN 含 `op=restore`、`reason=timeout`、`limit=1s`、`bak=<X 的 id>`。

#### Scenario: 還原等鎖時被中斷留下紀錄

- **WHEN** 還原 X 排在共用鎖上等待；等待的執行緒被中斷。
- **THEN** 回 `confStr.stoppedRetry`；日誌恰有一行 WARN 含 `op=restore`、`reason=interrupted`、`bak=<X 的 id>`。

### Requirement: 還原失敗時留下紀錄

還原在校驗備份、讀現況、存快照、寫檔任一階段因例外或讀不到而回 `commonStr.errorInfo` 時，伺服器日誌 MUST 有一行 WARN，含 `bak=<備份 id>` 與 `stage=check`、`stage=read-current`、`stage=snapshot`、`stage=write` 之一，有例外時 MUST 帶例外；本程式組的文字 MUST NOT 含主檔、子檔與備份的內容；回應、快照保留與零操作日誌照「還原寫入失敗時保留快照」 MUST 不變。

#### Scenario: 還原寫檔失敗留下紀錄

- **WHEN** `conf.d` 有 `a.conf`、`c.conf`；超管還原備份 X（子項 `a.conf`、`b.conf`，主檔內容含字串 `SECRET_MARK`），`b.conf` 寫到一半時失敗。
- **THEN** 回 `commonStr.errorInfo`，快照保留；日誌恰有一行 WARN 含 `bak=<X 的 id>`、`stage=write` 並帶該例外，擷取到的日誌不含 `SECRET_MARK`。

#### Scenario: 還原存快照失敗留下紀錄

- **WHEN** 存快照時丟 `RuntimeException`；超管還原 X。
- **THEN** 回 `commonStr.errorInfo`，正式主檔與 `conf.d` 沒有變；日誌恰有一行 WARN 含 `bak=<X 的 id>`、`stage=snapshot`。

#### Scenario: 還原讀現況失敗留下紀錄

- **WHEN** 讀目前主檔時丟 `IOException`；超管還原 X。
- **THEN** 回 `commonStr.errorInfo`，沒有新快照；日誌恰有一行 WARN 含 `bak=<X 的 id>`、`stage=read-current`。

#### Scenario: 還原前校驗丟例外留下紀錄

- **WHEN** `nginxExe` 非空，校驗備份時丟 `RuntimeException`；超管還原 X。
- **THEN** 回 `commonStr.errorInfo`，沒有新快照、檔案沒有變；日誌恰有一行 WARN 含 `bak=<X 的 id>`、`stage=check`。

#### Scenario: 還原成功時沒有失敗紀錄

- **WHEN** 還原成功。
- **THEN** 日誌沒有含 `stage=` 的 WARN。

### Requirement: 替換建立的備份照寫入的檔名存子檔

替換建立備份時，每個子項的名稱 MUST 是實際寫進 `conf.d` 的檔名（空格已換成底線）；還原這份備份後，`conf.d` 的檔名與內容 MUST 等於替換完成當時（清單裡有名稱換成底線後重複的除外）。既有備份 MUST NOT 轉換，還原 MUST 照備份裡的名稱寫入。

#### Scenario: 替換的子檔名含空格

- **WHEN** `conf.d` 是空的一般資料夾；超管 POST `/adminPage/conf/replace`，主檔引用 `conf.d/my_site.conf`，清單是 `my site.conf`（內容 `S1`）。
- **THEN** 新備份的子項只有一筆，名稱是 `my_site.conf`、內容 `S1`。

#### Scenario: 還原子檔名原本含空格的替換備份

- **WHEN** `conf.d` 是空的一般資料夾，超管 POST `/adminPage/conf/replace`，主檔引用 `conf.d/my_site.conf`，清單是 `my site.conf`（內容 `S1`）；之後把 `conf.d` 換成別的內容，再還原那份備份（已校驗通過或依規定免校驗）。
- **THEN** `conf.d` 只有 `my_site.conf`，內容 `S1`，沒有 `my site.conf`。

#### Scenario: 還原含手動放置、檔名有空格的快照

- **WHEN** 管理員手動在 `conf.d` 放了 `my site.conf`；超管還原任一份備份，再還原剛才自動保存的快照。
- **THEN** 快照子項名稱是 `my site.conf`，還原後 `conf.d` 有 `my site.conf`、沒有 `my_site.conf`（照舊）。

### Requirement: 還原校驗例外沒有訊息時不顯示 null

還原前校驗執行 `nginx -t` 時丟出沒有訊息的例外，回應 `msg` MUST 以 `bakStr.restoreCheckFail` 開頭、MUST NOT 含字面 `null`，其餘照「還原前校驗備份內容」 MUST 不變。

#### Scenario: 還原前校驗丟出沒有訊息的例外

- **WHEN** 目前主檔是 `A`，`nginxExe` 非空，`NginxTestService` 的執行換成丟 `new RuntimeException()`；超管 POST `/adminPage/bak/replace`。
- **THEN** `success:false`，`msg` 以 `bakStr.restoreCheckFail` 開頭、不含 `null`；主檔仍是 `A`，備份筆數與操作日誌筆數不變。
