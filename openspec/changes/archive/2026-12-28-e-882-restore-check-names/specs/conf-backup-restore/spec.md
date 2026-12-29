## MODIFIED Requirements

### Requirement: 還原前校驗備份內容

已存的 `nginxExe` 非空時，`bak/replace` 寫檔前 MUST 先對備份的主檔與子檔做一次暫存校驗（子項照備份裡的名稱寫入，與還原寫回的名稱相同），沒通過就什麼都不動；`nginxExe` 是空的就略過並註明。新鍵：`bakStr.restoreCheckFail`＝「這份備份沒有通過 nginx -t 校驗，未還原：／这份备份没有通过 nginx -t 校验，未还原：／This backup did not pass nginx -t. Nothing was restored:」；`bakStr.restoreCheckSkipped`＝「未設定 nginx 執行檔，這次還原沒有做語法校驗。／未设置 nginx 执行文件，这次还原没有做语法校验。／The nginx executable is not set, so this restore was not syntax-checked.」。

#### Scenario: 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，有一份主檔為 `BAD` 的備份，超管 POST `bak/replace`

- **WHEN** 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，有一份主檔為 `BAD` 的備份，超管 POST `bak/replace`
- **THEN** `success:false`，`msg` 以 `bakStr.restoreCheckFail` 開頭、含 `&lt;b&gt;bad`；主檔仍是 `A`，`conf.d` 不變，備份筆數與操作日誌筆數不變。

#### Scenario: 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，備份主檔是 `GOOD`、子檔 `a.conf` 含 `BAD`，超管 POST `bak/replace`

- **WHEN** 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，備份主檔是 `GOOD`、子檔 `a.conf` 含 `BAD`，超管 POST `bak/replace`
- **THEN** `success:false`，`msg` 以 `bakStr.restoreCheckFail` 開頭、含 `&lt;b&gt;bad`；主檔仍是 `A`，`conf.d` 不變，備份筆數與操作日誌筆數不變。

#### Scenario: 目前主檔是 `A`，超管 POST `bak/replace` 時校驗逾時

- **WHEN** 目前主檔是 `A`，超管 POST `bak/replace` 時校驗逾時
- **THEN** `success:false`，`msg` 以 `confStr.verifyTimeout` 開頭；主檔仍是 `A`，`conf.d` 不變，備份筆數與操作日誌筆數不變。

#### Scenario: 目前主檔是 `A`，`nginxExe=nginx` 而系統沒有這個命令，超管 POST `bak/replace`

- **WHEN** 目前主檔是 `A`，`nginxExe=nginx` 而系統沒有這個命令，超管 POST `bak/replace`
- **THEN** `success:false`、`msg` 以 `bakStr.restoreCheckFail` 開頭；主檔仍是 `A`，`conf.d` 不變，備份筆數與操作日誌筆數不變。

#### Scenario: 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，備份主檔與子檔都不含 `BAD`，超管 POST `bak/replace`

- **WHEN** 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，備份主檔與子檔都不含 `BAD`，超管 POST `bak/replace`
- **THEN** `success:true` 且沒有 `obj`，主檔變成備份內容，多一份還原前的備份與一筆操作日誌。

#### Scenario: 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管還原主檔為 `BAD` 的備份

- **WHEN** 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管還原主檔為 `BAD` 的備份
- **THEN** `success:true`，`obj` 等於 `bakStr.restoreCheckSkipped`，主檔變 `BAD`，多一份還原前的備份與一筆操作日誌，伺服器日誌有一行含備份 id 的 WARN，`{home}temp/` 沒有被改寫。

#### Scenario: 目前主檔是 `A`，`nginxExe` 存的是 `{home}cert/nginx`，超管 POST `bak/replace`

- **WHEN** 目前主檔是 `A`，`nginxExe` 存的是 `{home}cert/nginx`，超管 POST `bak/replace`
- **THEN** 回 `confStr.nginxPathInvalid`，主檔不變。

## ADDED Requirements

### Requirement: 還原前校驗用寫回的檔名

已存的 `nginxExe` 非空時，`bak/replace` 的還原前校驗 MUST 把每個子項照備份裡的名稱寫進暫存 `conf.d`，與還原寫回的名稱相同；主檔引用的檔對不上時照校驗沒通過處理，什麼都不動。替換與 `conf/check*` 的暫存校驗照舊把空格換成底線。

#### Scenario: 假 nginx 對主檔 `include conf.d/<名稱>;` 指到不存在的檔回報失敗；目前主檔是 `A`，備份主檔是 `include conf.d/my_site.conf;`、子項只有 `my site.conf`（內容 `S1`），超管 POST `/adminPage/bak/replace`

- **WHEN** 假 nginx 對主檔 `include conf.d/<名稱>;` 指到不存在的檔回報失敗；目前主檔是 `A`，備份主檔是 `include conf.d/my_site.conf;`、子項只有 `my site.conf`（內容 `S1`），超管 POST `/adminPage/bak/replace`
- **THEN** `success:false`，`msg` 以 `bakStr.restoreCheckFail` 開頭、含 `my_site.conf`；主檔仍是 `A`，`conf.d` 不變，備份筆數與操作日誌筆數不變。

#### Scenario: 同一個假 nginx；備份主檔是 `include conf.d/*.conf;`、子項 `my site.conf`，還原

- **WHEN** 同一個假 nginx；備份主檔是 `include conf.d/*.conf;`、子項 `my site.conf`，還原
- **THEN** `success:true`；暫存校驗時 `{home}temp/conf.d` 的檔名是 `my site.conf`，還原後 `conf.d` 只有 `my site.conf`。

#### Scenario: Vue 版 `/adminPage/conf` 的備份對話框，還原第一個情境那份備份

- **WHEN** Vue 版 `/adminPage/conf` 的備份對話框，還原第一個情境那份備份
- **THEN** 對話框錯誤區顯示 `bakStr.restoreCheckFail` 的文字與含 `my_site.conf` 的輸出行；主檔仍是 `A`。

#### Scenario: 超管 POST `/adminPage/conf/replace`，清單是 `my site.conf`

- **WHEN** 超管 POST `/adminPage/conf/replace`，清單是 `my site.conf`
- **THEN** 磁碟與新備份的子項都是 `my_site.conf`（照舊）。

### Requirement: 讀備份子項失敗時留下紀錄

`bak/replace` 讀備份子項丟例外或讀到的筆數少於資料表裡的筆數時 MUST 回 `success:false`、`msg` 等於 `commonStr.errorInfo`，伺服器日誌 MUST 有一行 WARN，含 `bak=<備份 id>`、`stage=read-backup` 並帶例外；主檔、`conf.d`、備份與操作日誌都不變。

#### Scenario: 讀備份 X 的子項時丟 `RuntimeException`，超管 POST `/adminPage/bak/replace`

- **WHEN** 讀備份 X 的子項時丟 `RuntimeException`，超管 POST `/adminPage/bak/replace`
- **THEN** `success:false`、`msg` 等於 `commonStr.errorInfo`；日誌恰有一行 WARN 含 `bak=<X 的 id>`、`stage=read-backup` 並帶該例外；沒有新快照，主檔與 `conf.d` 沒有變。

#### Scenario: 備份 X 有 2 筆子項，讀子項只回 1 筆，同樣的請求

- **WHEN** 備份 X 有 2 筆子項，讀子項只回 1 筆，同樣的請求
- **THEN** 同上的回應與一行 `stage=read-backup` 的 WARN；沒有跑校驗。

#### Scenario: E2E 暫時讓 `bak_sub` 表讀不到，同樣的請求

- **WHEN** E2E 暫時讓 `bak_sub` 表讀不到，同樣的請求
- **THEN** HTTP 200、JSON `success:false`、`msg` 等於 `commonStr.errorInfo` 的文字；改回後還原同一份備份成功。

### Requirement: 操作日誌寫不進去時照實回報還原結果

還原已寫回、寫操作日誌丟例外時 MUST 回 `success:true`，`obj` 等於 `bakStr.restoreLogMissing`（`nginxExe` 是空的時為 `bakStr.restoreCheckSkipped`、空格、`bakStr.restoreLogMissing`），伺服器日誌 MUST 有一行以 `Restored backup` 開頭的 WARN，含 `bak=<備份 id>`、`stage=operate-log` 並帶例外，MUST NOT 含 `Restore failed`；快照與寫回的結果保留。

#### Scenario: 目前主檔是 `A`，備份 X 主檔是 `B` 且校驗通過，寫操作日誌時丟 `RuntimeException`，超管還原 X

- **WHEN** 目前主檔是 `A`，備份 X 主檔是 `B` 且校驗通過，寫操作日誌時丟 `RuntimeException`，超管還原 X
- **THEN** `success:true`、`obj` 等於 `bakStr.restoreLogMissing`；主檔是 `B`，多一份快照，操作日誌筆數不變；日誌恰有一行 WARN 含 `bak=<X 的 id>`、`stage=operate-log`。

#### Scenario: 同上但 `nginxExe` 是空的

- **WHEN** 同上但 `nginxExe` 是空的
- **THEN** `obj` 等於 `bakStr.restoreCheckSkipped + " " + bakStr.restoreLogMissing`。

#### Scenario: 寫操作日誌成功

- **WHEN** 寫操作日誌成功
- **THEN** 回應與現在相同，日誌沒有含 `stage=operate-log` 的 WARN。

#### Scenario: E2E 暫時讓 `operate_log` 表寫不進去，在 Vue 備份對話框還原

- **WHEN** E2E 暫時讓 `operate_log` 表寫不進去，在 Vue 備份對話框還原
- **THEN** 出現「成功」與 `bakStr.restoreLogMissing` 的警告；主檔變成備份內容。
