# conf-backup-restore Specification

## Purpose

記錄 conf 頁備份對話框的列表、內容、對比、還原、刪除與清空，以及後端還原前保存現況、記錄操作日誌與拒絕還原無法備份的 conf.d 內容。

## Requirements

### Requirement: bak/pageData 可讀

GET /adminPage/bak/pageData MUST 允許不帶 CSRF header 讀取，依 time 由新至舊分頁，每筆僅有 id、time。

#### Scenario: 已有 12 份時間相差至少 1 秒的備份，以 curr=2、limit=10 讀取

- **WHEN** 已有 12 份時間相差至少 1 秒的備份，以 curr=2、limit=10 讀取
- **THEN** success:true，count 為 12，records 有 2 筆。

### Requirement: 還原前保存現況並記操作日誌

/adminPage/conf 的備份對話框還原前 MUST 保存目前主檔與 conf.d 的子檔，包括手動新增的檔案；還原成功後記錄改前、改後主檔內容及帳號。

#### Scenario: 主檔為 A，conf.d 含 a.conf、manual.conf，還原時間與現在至少差 1 秒且主檔為 B 的備份

- **WHEN** 操作者是超管，且備份通過校驗或沒有設定執行檔；主檔為 A，conf.d 含 a.conf、manual.conf，還原時間與現在至少差 1 秒且主檔為 B 的備份
- **THEN** 列表多一份時間為剛才的備份，主檔為 A，含原有兩個子檔及其完整內容。目標主檔為 B，新增的日誌記錄 A、B 及目前登入者。

#### Scenario: 至少 1 秒後再還原剛保存的備份

- **WHEN** 操作者是超管，且備份通過校驗或沒有設定執行檔；至少 1 秒後再還原剛保存的備份
- **THEN** 主檔回到 A，manual.conf 回復。

#### Scenario: 登入者透過 API 帶 adminName=spoofed 還原

- **WHEN** 操作者是超管，且備份通過校驗或沒有設定執行檔；登入者透過 API 帶 adminName=spoofed 還原
- **THEN** 操作日誌以 session 帳號記錄。

### Requirement: conf.d 有無法備份的內容時拒絕還原

在 /adminPage/conf 還原時，後端 MUST 在寫入前檢查 conf.d。若本身為符號連結或不是一般目錄，或內有子目錄、非一般檔案、無法備份的檔名，則拒絕還原。

#### Scenario: conf.d 內有 njs/main.js 或 conf.d 本身連至另一目錄時，在備份對話框還原

- **WHEN** conf.d 內有 njs/main.js 或 conf.d 本身連至另一目錄時，在備份對話框還原
- **THEN** 顯示 bakStr.restoreConfdUnsupported；目標主檔、conf.d、njs/main.js、連結及其指向的內容保持原狀，備份與操作日誌筆數不變。

#### Scenario: conf.d 不存在且備份含子檔

- **WHEN** 操作者是超管，且備份通過校驗或沒有設定執行檔；conf.d 不存在且備份含子檔
- **THEN** 成功還原，建立 conf.d 並寫入備份的子檔。

### Requirement: 還原後刷新目標檔案

/adminPage/conf 的備份對話框 MUST 在成功還原後刷新右側與備份列表。

#### Scenario: 在對話框還原內容不同的備份

- **WHEN** 操作者是超管，且備份通過校驗或沒有設定執行檔；在對話框還原內容不同的備份
- **THEN** 顯示 bakStr.operationSuccess；保持對話框開啟即可看到右側已是還原後內容，列表重讀後多出還原前的備份，頁面無 JavaScript 錯誤。

### Requirement: 舊版備份頁照舊可用

系統 MUST 保留 /adminPage/bak 的舊版入口及舊 conf 頁的備份 iframe。

#### Scenario: 開啟 /adminPage/conf?legacy=1 並按 bakStr.bakFile

- **WHEN** 操作者是超管，且備份通過校驗或沒有設定執行檔；開啟 /adminPage/conf?legacy=1 並按 bakStr.bakFile
- **THEN** iframe 載入 /adminPage/bak，可讀列表、內容、對比、還原及刪除。還原後右側重載，列表多一份還原前備份，操作日誌多一筆。

#### Scenario: 直接開啟 /adminPage/bak

- **WHEN** 直接開啟 /adminPage/bak
- **THEN** 顯示舊版備份頁。

### Requirement: 備份列表與操作

/adminPage/conf 的備份對話框每列 MUST 提供 bakStr.content、bakStr.compare、bakStr.restore、commonStr.del，另提供 bakStr.clear。

#### Scenario: 按內容

- **WHEN** 按內容
- **THEN** 以標題 commonStr.preview 唯讀顯示該份主檔；若 bak/content 回 success:true 但缺 obj 或連線中斷，顯示 commonStr.errorInfo，不開視窗。

#### Scenario: 按對比

- **WHEN** 按對比
- **THEN** DiffModal 依序以上一份、本份備份時間為兩欄標題，顯示兩份內容的差異。最舊一份收到 success:false 時顯示後端 msg，不開對比。

#### Scenario: 按還原、刪除或清空

- **WHEN** 操作者是超管，且備份通過校驗或沒有設定執行檔；按還原、刪除或清空
- **THEN** 分別以 bakStr.restoreNotice、commonStr.confirmDel、bakStr.clearNotice 確認；取消均不送請求。確認還原成功顯示 bakStr.operationSuccess，確認刪除後該筆消失，確認清空後列表為空。

### Requirement: 還原前校驗備份內容

已存的 `nginxExe` 非空時，`bak/replace` 寫檔前 MUST 先對備份的主檔與子檔做一次與 `conf/checkDetail` 相同的暫存校驗，沒通過就什麼都不動；`nginxExe` 是空的就略過並註明。新鍵：`bakStr.restoreCheckFail`＝「這份備份沒有通過 nginx -t 校驗，未還原：／这份备份没有通过 nginx -t 校验，未还原：／This backup did not pass nginx -t. Nothing was restored:」；`bakStr.restoreCheckSkipped`＝「未設定 nginx 執行檔，這次還原沒有做語法校驗。／未设置 nginx 执行文件，这次还原没有做语法校验。／The nginx executable is not set, so this restore was not syntax-checked.」。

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

### Requirement: 還原結果在畫面上說清楚

略過校驗與校驗失敗 MUST 都讓使用者看得到。

#### Scenario: 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管在 Vue 備份對話框還原主檔為 `BAD` 的備份

- **WHEN** 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管在 Vue 備份對話框還原主檔為 `BAD` 的備份
- **THEN** 顯示 `bakStr.operationSuccess`，另有一則獨立的警告，文字是 `bakStr.restoreCheckSkipped`。

#### Scenario: 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，超管在 Vue 備份對話框還原主檔為 `BAD` 的備份

- **WHEN** 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，超管在 Vue 備份對話框還原主檔為 `BAD` 的備份
- **THEN** 對話框逐行顯示 `bakStr.restoreCheckFail` 與 `[emerg] <b>bad</b>`（文字），畫面沒有 `<br>`、`&lt;` 字樣，列表筆數不變。

#### Scenario: 從 `/adminPage/conf?legacy=1` 的備份視窗（iframe）還原

- **WHEN** 從 `/adminPage/conf?legacy=1` 的備份視窗（iframe）還原
- **THEN** 還原成功時外層右側重新載入；略過時訊息同時含 `bakStr.operationSuccess` 與 `bakStr.restoreCheckSkipped`；失敗時以 `layer.alert` 顯示，彈窗裡沒有 `b` 元素。

#### Scenario: 單獨開 `/adminPage/bak` 還原成功

- **WHEN** 單獨開 `/adminPage/bak` 還原成功
- **THEN** 顯示成功訊息，頁面沒有 JavaScript 錯誤。

### Requirement: 備份端點對不存在的 id 回明確錯誤

`bak/getCompare`、`bak/replace`、`bak/content` 的 `id` 沒帶或查不到時 MUST 回 `success:false`、`msg`＝`bakStr.fileNotExist`。舊值：`getCompare` 丟 NullPointerException、回應內容是空的；`replace` 在設定檔路徑合格時同樣；`content` 回 `success:true` 但沒有 `obj`。原因：錯誤要有明確訊息，與實際行為一致。遷移方式：不需要，既有資料不動。

#### Scenario: 設定檔路徑合格，超管分別以 `id=nope`、不帶 `id` 打三個端點

- **WHEN** 設定檔路徑合格，超管分別以 `id=nope`、不帶 `id` 打三個端點
- **THEN** 都是 HTTP 200、`success:false`、`msg` 是 `bakStr.fileNotExist`；主檔與備份筆數不變。

### Requirement: 沒有更早備份的訊息有三語

`bak/getCompare` 的這一筆存在、但沒有更早的備份時 MUST 回新鍵 `bakStr.noPrevious`＝「沒有更早的備份檔案／没有更早的备份文件／There is no earlier backup.」。舊值：三種語言都回寫死的「没有更早的备份文件」。原因：錯誤訊息三種語言都要有。遷移方式：不需要，只換訊息文字。

#### Scenario: 只有一份備份，分別在語系 `zh_TW` 與 `en_US` 按對比

- **WHEN** 只有一份備份，分別在語系 `zh_TW` 與 `en_US` 按對比
- **THEN** 語系 `zh_TW` 顯示「沒有更早的備份檔案」；語系 `en_US` 顯示英文句「There is no earlier backup.」。
