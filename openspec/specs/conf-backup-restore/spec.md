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

### Requirement: 舊備份網址轉到啟用配置頁

GET 或帶有效 `_csrf` 的 POST `/adminPage/bak`（已切到遠端節點時由主控端轉址、不轉發給節點）MUST 回 302 到 `/adminPage/conf`，不帶 hash，不自動開備份對話框；`/adminPage/bak/pageData` 等資料端點不變。

#### Scenario: 直接開啟 /adminPage/bak

- **WHEN** 已登入，直接開啟 `/adminPage/bak`
- **THEN** 回 302，網址變成 `/adminPage/conf`（沒有 hash），備份對話框沒有開；GET `bak/pageData` 仍回 `success:true`。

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

### Requirement: 還原結果在畫面上說清楚

略過校驗與校驗失敗 MUST 都讓使用者看得到。

#### Scenario: 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管在 Vue 備份對話框還原主檔為 `BAD` 的備份

- **WHEN** 目前主檔是 `A`，`nginxExe` 是空的（`nginxDir` 同時指到不存在的資料夾），超管在 Vue 備份對話框還原主檔為 `BAD` 的備份
- **THEN** 顯示 `bakStr.operationSuccess`，另有一則獨立的警告，文字是 `bakStr.restoreCheckSkipped`。

#### Scenario: 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，超管在 Vue 備份對話框還原主檔為 `BAD` 的備份

- **WHEN** 假 nginx 會讀它被指定的設定檔與同層 `conf.d`，任一個含 `BAD` 就輸出 `[emerg] <b>bad</b>` 並以 1 結束，否則輸出 `test is successful`；`nginxExe` 指到假 nginx，目前主檔是 `A`，超管在 Vue 備份對話框還原主檔為 `BAD` 的備份
- **THEN** 對話框逐行顯示 `bakStr.restoreCheckFail` 與 `[emerg] <b>bad</b>`（文字），畫面沒有 `<br>`、`&lt;` 字樣，列表筆數不變。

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

### Requirement: 還原途中引用的檔案保持完整

還原進行中，主設定檔還是舊內容時，它引用且原本存在的子檔 MUST 都存在而且完整；主設定檔換成備份的內容後，它引用且在備份裡的子檔 MUST 都存在而且完整；主設定檔本身 MUST 是完整的舊內容或完整的新內容。下列情況不在此限：主設定檔的暫時檔建立不了、權限套用不了或換不上去，因而退回直接覆寫時，主設定檔可能被讀到半份；備份裡的檔名和 `conf.d` 裡的只有大小寫不同時，該名稱會短暫不存在。還原成功後 `conf.d` 與主設定檔 MUST 等於備份內容（主設定檔是符號連結且它指向的實體檔在 `conf.d` 裡時，該實體檔保留並更新為備份的主設定檔內容，不算多餘項目）。

#### Scenario: 還原時 `a.conf` 的新內容寫到一半的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；在 `a.conf` 的新內容寫到一半的時點讀正式路徑。
- **THEN** 主檔、`a.conf`、`c.conf` 都是完整的舊內容。

#### Scenario: 還原時 `a.conf` 的新內容寫完的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；在 `a.conf` 的新內容寫完的時點讀正式路徑。
- **THEN** 主檔與 `c.conf` 是完整的舊內容，`a.conf` 是完整的新內容。

#### Scenario: 還原時 `b.conf` 的新內容寫完的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；在 `b.conf` 的新內容寫完的時點讀正式路徑。
- **THEN** 主檔與 `c.conf` 是完整的舊內容，`a.conf`、`b.conf` 是完整的新內容。

#### Scenario: 還原時主檔的新內容寫到一半的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；在主檔的新內容寫到一半的時點讀正式路徑。
- **THEN** 主檔是完整的舊內容，它引用的 `a.conf`、`c.conf` 都完整。

#### Scenario: 還原時主檔的新內容寫完的時點

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；在主檔的新內容寫完的時點讀正式路徑。
- **THEN** 主檔、`a.conf`、`b.conf` 都是完整的新內容，`c.conf` 還在。

#### Scenario: 還原後只剩備份裡的檔

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；`conf.d` 另有不在備份裡的 `old.conf`；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗。
- **THEN** 還原成功；`conf.d` 只有 `a.conf`、`b.conf`，主檔與子檔等於備份；新增一份還原前的快照與一筆操作日誌。

#### Scenario: `conf.d` 有無法備份的內容

- **WHEN** `conf.d` 含子資料夾 `stale/`、含指向外部檔的符號連結子項、本身是符號連結、本身是一般檔案，四種各測一次；有寫入權限的操作者還原。
- **THEN** 四種都在前置檢查就被拒絕，回 `bakStr.restoreConfdUnsupported`，校驗沒有執行；主檔、`conf.d` 與連結指向的內容都維持原狀，沒有新快照與操作日誌。

#### Scenario: 還原時主檔的實體檔在 `conf.d` 裡

- **WHEN** 主檔是指向 `conf.d/main.conf` 的符號連結；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗。
- **THEN** 還原成功；連結還在，`main.conf` 是備份的主檔內容，`conf.d` 另外只有 `a.conf`、`b.conf`。

### Requirement: 還原與重載互相等待

還原取得鎖之後的重查、快照、寫檔與操作日誌 MUST NOT 與替換、本程式發出的重載指令、狀態端點的套用或回復交錯。還原 MUST 最多等這把鎖 30 秒；逾時、等待中被中斷、取得鎖後主檔路徑或還原來源的內容已變時，MUST NOT 變更正式主檔、正式 `conf.d`、快照與操作日誌，並回可重試的訊息；還原只在兩次成功讀到的來源相同時才寫入，寫入的內容 MUST 是鎖外讀到的那一份（有校驗時就是校驗過的那一份）；讀到差異（包含第一次沒有子項、第二次有子項）、找不到備份或讀取失敗時 MUST 停止，不建立快照、不變更正式檔案、不記日誌（舊行為：不互相等待）。

#### Scenario: 還原進行中收到重載

- **WHEN** 有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗，停在寫檔途中；另一個請求 POST `/adminPage/conf/reload`，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；之後放行還原。
- **THEN** 放行前重載指令呼叫 0 次；放行還原後執行 1 次。

#### Scenario: 重載進行中收到還原

- **WHEN** 重載指令執行中停住；有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；在等待共用鎖的時限（正式預設 30 秒）內放行重載。
- **THEN** 等待期間沒有新快照，檔案沒有變；放行重載後，還原執行 1 次並成功。

#### Scenario: 狀態端點套用或回復中收到還原

- **WHEN** 狀態端點套用中停住、回復中停住，兩種各測一次；有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；之後放行狀態端點。
- **THEN** 兩種都一樣：等待期間還原沒有建立新快照，也沒有寫入正式主檔與正式 `conf.d`；放行後還原執行 1 次並成功。

#### Scenario: 替換進行中收到還原

- **WHEN** 替換停在寫檔途中；有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；之後放行替換。
- **THEN** 等待期間沒有還原的新快照；放行後替換先完成，還原才存快照，快照的主檔與子檔等於替換後的內容。

#### Scenario: 在備份對話框還原時等待共用鎖逾時

- **WHEN** 重載指令執行超過還原等待共用鎖的時限（正式預設 30 秒）；有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），在備份對話框按還原；重載結束後再還原一次。
- **THEN** 第一次畫面顯示 `confStr.busyRetry` 的文字，正式主檔、正式 `conf.d`、備份（含快照）與操作日誌都沒有變；重載結束後這些仍沒有變；再還原一次就成功。

#### Scenario: 還原等待共用鎖時被中斷

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；等待的執行緒被中斷。
- **THEN** `success:false`，訊息是 `confStr.stoppedRetry`，中斷旗標仍是設定狀態；還原停止：沒有新快照、沒有寫入正式主檔與正式 `conf.d`、沒有操作日誌。

#### Scenario: 還原等待共用鎖時 `conf.d` 多了子資料夾

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；`conf.d` 被放進子資料夾，之後還原取得鎖。
- **THEN** 回 `bakStr.restoreConfdUnsupported`，沒有新快照，檔案沒有變。

#### Scenario: 還原等待共用鎖時主檔路徑被改掉

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；設定的主檔路徑被改掉，之後還原取得鎖。
- **THEN** `success:false`，訊息是 `confStr.stoppedRetry`，沒有新快照，新舊兩個路徑的檔案都沒有變。

#### Scenario: 還原等待共用鎖時備份被刪除

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；那份備份被刪除，之後還原取得鎖；有子項與沒有子項的備份各測一次。
- **THEN** 兩種都回 `bakStr.fileNotExist`，沒有新快照，檔案沒有變。

#### Scenario: 備份的主筆已刪、子項還在

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗）；還原取得鎖後，這份備份的單筆刪除停在「主筆已刪、子項還在」，還原重讀來源。
- **THEN** 回 `bakStr.fileNotExist`；還原停止：沒有新快照、沒有寫入正式主檔與正式 `conf.d`、沒有操作日誌。

#### Scenario: 等待共用鎖期間子項被清空

- **WHEN** 清空全部停在「主筆全刪、子項還沒刪」，這時替換建立新備份 X（主筆與子項 a、b）並放開共用鎖；另一個停住的重載接著持有共用鎖；有寫入權限的操作者還原 X（備份已校驗通過或依規定免校驗），在鎖外讀到子項 a、b，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；放行清空，子項全刪；再放行重載，還原取得鎖。
- **THEN** 第一次讀到 a、b，第二次讀到零筆，主筆還在；回 `confStr.stoppedRetry`；還原停止：沒有新快照、沒有寫入正式主檔與正式 `conf.d`、沒有操作日誌。

#### Scenario: 鎖內重讀子項之後才被清空

- **WHEN** 清空全部停在「主筆全刪、子項還沒刪」，這時替換建立新備份 X（主筆與子項 a、b）並放開共用鎖；另一個停住的重載接著持有共用鎖；有寫入權限的操作者還原 X（備份已校驗通過或依規定免校驗），在鎖外讀到子項 a、b，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；放行重載，還原取得鎖；清空的第二步（刪除子項）停到還原在鎖內重讀子項之後、重讀主筆之前才放行。
- **THEN** 兩次都讀到 a、b，主筆還在；還原執行 1 次並成功，寫入的是鎖外讀到的完整 a、b；資料庫裡 X 只剩主筆。

#### Scenario: 鎖外讀取之前子項就被清空

- **WHEN** 清空全部停在「主筆全刪、子項還沒刪」，這時替換建立新備份 X（主筆與子項 a、b）並放開共用鎖；另一個停住的重載接著持有共用鎖；清空的第二步（刪除子項）在還原的鎖外讀取之前就完成；有寫入權限的操作者還原 X，在鎖外讀到主筆與零筆子項，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；再放行重載，還原取得鎖。
- **THEN** 兩次都讀到零筆，主筆還在；依規定校驗通過或免校驗後照 X 還原，`conf.d` 是空的。這是既有行為：已經不完整的備份無法辨認，仍會照它還原。

#### Scenario: 備份還在建立，零筆子項變成一筆

- **WHEN** 清空全部停在「主筆全刪、子項還沒刪」，這時替換建立新備份 X，存好主筆與子項 a 後停住並持有共用鎖；放行清空，a 被刪掉；有寫入權限的操作者還原 X，在鎖外讀到主筆與零筆子項，備份已校驗通過或依規定免校驗，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；放行替換，存入子項 b 並放開共用鎖，還原取得鎖。
- **THEN** 第一次讀到零筆，第二次讀到 b，主筆還在；回 `confStr.stoppedRetry`；還原停止：沒有新快照、沒有寫入正式主檔與正式 `conf.d`、沒有操作日誌，也沒有改用新讀到的 b。

#### Scenario: 備份建立後又被清空，兩次都是零筆子項

- **WHEN** 清空全部停在「主筆全刪、子項還沒刪」，這時替換建立新備份 X，存好主筆後停住並持有共用鎖；有寫入權限的操作者還原 X，在鎖外讀到主筆與零筆子項，已確認排在替換、還原、重載與狀態端點共用的鎖上等待；放行替換，存完 a、b 並放開共用鎖，另一個停住的重載接著持有共用鎖；放行清空，a、b 被刪掉；再放行重載，還原取得鎖。
- **THEN** 兩次都讀到零筆，主筆還在；依規定校驗通過或免校驗後照 X 還原，`conf.d` 是空的，不當成子項變少。這是既有行為：已經不完整的備份無法辨認，仍會照它還原。

#### Scenario: 重讀子項時轉換失敗

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗）；還原取得鎖後重讀子項，第二筆轉換失敗。
- **THEN** 回 `commonStr.errorInfo`；還原停止：沒有新快照、沒有寫入正式主檔與正式 `conf.d`、沒有操作日誌。

#### Scenario: 等待共用鎖期間備份多了一筆子項

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；同一個備份 ID 的子項多了一筆（模擬鎖外讀到時備份還沒建完），之後還原取得鎖。
- **THEN** `success:false`，訊息是 `confStr.stoppedRetry`；還原停止：沒有新快照、沒有寫入正式主檔與正式 `conf.d`、沒有操作日誌，也沒有改用新內容。

#### Scenario: 等待共用鎖期間備份內容改變

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；同一個備份 ID 的子項內容、子項名稱、子項順序或主筆內容變得不同，四種各測一次，之後還原取得鎖。
- **THEN** 四種都是 `success:false`，訊息是 `confStr.stoppedRetry`；還原停止：沒有新快照、沒有寫入正式主檔與正式 `conf.d`、沒有操作日誌，也沒有改用新內容。

#### Scenario: 還原狀態端點正在建立的備份

- **WHEN** 狀態端點套用中停在「備份主筆已存、子項還沒存完」；有寫入權限的操作者還原這一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；放行套用，還原取得鎖；之後再還原一次。
- **THEN** 還原取得鎖後讀到完整的子項，和鎖外讀到的不同；回 `confStr.stoppedRetry`，沒有新快照，也沒有寫入正式主檔與正式 `conf.d`；再還原一次就成功。

#### Scenario: 等待共用鎖期間備份沒有變

- **WHEN** 有寫入權限的操作者還原一份備份（備份已校驗通過或依規定免校驗），已確認排在替換、還原、重載與狀態端點共用的鎖上等待；期間來源沒有變，之後還原取得鎖。
- **THEN** 還原執行 1 次並成功，寫入的內容等於鎖外讀到的那一份（有校驗時就是校驗過的那一份）。

### Requirement: 還原寫入失敗時保留快照

還原在寫檔或清除階段失敗時 MUST 回 `success:false` 與 `commonStr.errorInfo`，MUST NOT 刪除或修改寫入前建立的快照（使用者同時刪除或清空備份時，快照可能因此消失或缺子項），MUST NOT 記操作日誌；已經換上的檔 MUST 是完整的新內容，只有主檔直接覆寫到一半時主檔可能不完整。更新子檔時失敗，還沒開始處理的其他項目 MUST 維持原狀；正在處理的那一個，換上去之前失敗 MUST 維持原狀；只有大小寫不同時則是：寫暫時檔失敗，原檔 MUST 不變；移除原檔後、換上前失敗，該名稱不存在；換上的動作本身報錯，該名稱不存在或是完整的新內容。

#### Scenario: 還原的子檔寫到一半時失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；`b.conf` 的新內容寫到一半時失敗。
- **THEN** 主檔是完整的舊內容，`a.conf` 是完整的新內容，`b.conf` 不存在（原本就沒有），`c.conf` 還在；快照保留，沒有操作日誌，沒有留下暫時檔。

#### Scenario: 還原的主檔寫到一半時失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；主檔的新內容寫到一半時失敗。
- **THEN** 主檔是完整的舊內容，沒有退回直接覆寫；`a.conf`、`b.conf` 是完整的新內容，`c.conf` 還在；快照保留，沒有操作日誌，沒有留下暫時檔。

#### Scenario: 還原的主檔退回直接覆寫後寫到一半失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；用注入只讓主檔的暫時檔建立失敗、不改資料夾權限；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；主檔退回直接覆寫後寫到一半失敗。
- **THEN** `a.conf`、`b.conf` 是完整的新內容，`c.conf` 還在；主檔可能不完整，不檢查它的完整性；快照保留，內容等於還原前的設定，沒有操作日誌。

#### Scenario: 還原清除不在備份裡的項目時失敗

- **WHEN** `conf.d` 是一般資料夾，有 `a.conf`、`c.conf`，舊主檔以檔名引用這兩個；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；刪除 `c.conf` 時失敗。
- **THEN** 主檔、`a.conf`、`b.conf` 都是完整的新內容；快照保留，沒有操作日誌。

#### Scenario: 還原時主檔不可寫

- **WHEN** 主檔已存在但不可寫；有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗。
- **THEN** 主檔與 `conf.d` 完全沒有變；快照保留，沒有操作日誌。

#### Scenario: 還原寫操作日誌時失敗

- **WHEN** 有寫入權限的操作者還原一份備份，備份的主檔引用 `a.conf`、`b.conf`，子項依序是 `a.conf`（內容改過）、`b.conf`（已先確認 `getSubList` 依這個順序回傳），備份已校驗通過或依規定免校驗；寫操作日誌時失敗。
- **THEN** 主檔與 `conf.d` 等於備份，快照保留，沒有操作日誌；HTTP 狀態與回應內容照實際結果記錄，不當成通過條件。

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
