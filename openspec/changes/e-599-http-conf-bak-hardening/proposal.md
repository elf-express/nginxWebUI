- [Linear Spec E-599](https://linear.app/elf-express/issue/E-599)
- [Linear Plan E-633](https://linear.app/elf-express/issue/E-633)
- [Linear Plan E-634](https://linear.app/elf-express/issue/E-634)
- [Linear Plan E-635](https://linear.app/elf-express/issue/E-635)
- [Linear Plan E-743](https://linear.app/elf-express/issue/E-743)
- [Linear Plan E-636](https://linear.app/elf-express/issue/E-636)

## Why

1. 舊頁不再把資料庫、檔案或指令輸出的內容當 HTML 執行。
2. 設定檔路徑只能指到 `.conf` 檔，且不在校驗暫存目錄；執行檔是檔案路徑時要可執行，且不在系統暫存、上傳暫存與憑證目錄。本單擋的是已知能經上傳放進檔案的位置，不保證執行檔的來源。
3. 有設定執行檔時，還原前先校驗備份，沒通過就不動正在用的設定；沒設定時照常還原並明確告知沒有校驗。
4. 受限帳號（`Admin.type=1`）在這三頁只能看。
5. 錯誤有明確訊息，與實際行為一致，三種語言都有。

## What Changes

### 要做

| Plan | 內容 |
| -- | -- |
| `E-633` | 舊頁輸出跳脫、指令輸出跳脫與還原、模板選擇視窗、http 舊頁兩處 |
| `E-634` | `.conf` 規則、執行檔規則、啟動檢查、周邊檔不覆寫、路徑存檔回失敗、舊頁開頁不寫 |
| `E-635` | 還原前校驗、操作人、訊息、缺參數與查不到、http 欄位白名單 |
| `E-743` | 26 條寫入路徑限超管；批次指令目標含本機時限超管；後端權限測試 |
| `E-636` | Vue 三頁唯讀；舊頁被拒時顯示並停止；畫面測試；規格差異與歸檔；後續清單與發版說明留言 |

### 不做

- `/conf/update`（`E-604` 已停用）；D-HC6 的「還原前保存現況並記操作日誌」「`conf.d` 有無法備份的內容時拒絕還原」（`E-600` 已做）。
- 替換與還原「整個刪 `conf.d` 再寫回」不改（Eddie 決定，見 `E-599` 後續清單）；還原前校驗不保證與寫回後的正式檔完全等價（已知限制見 `E-599` 留言 C 的 D 節）。
- 不開 Freemarker 全域 auto-escape、不提早拿掉舊頁（Eddie 決定）；其餘 9 個舊頁 JS 的寫死簡體字（本單只修 http 舊頁一處）。
- 與 `E-621` 有關的後續項目（見 `E-599` 後續清單）。
- `nginxDir` 與 `ToolUtils.handleConf` 的規則、校驗暫存目錄的鎖與位置。
- `/api/basic/` 的 `insertOrUpdateBasic`、`delBasic`、`insertOrUpdateStream`、`delStream`（`E-724`）；其他頁的受限帳號權限（server 屬 `E-596`；stream、upstream、基礎參數、參數模板屬 `E-647`）；檔案樹 `root/getList`、`root/mkdir` 的限制（`E-746`）；`monitor/addNginxGiudeOver`（`E-739`；本單只在 `E-743` 開工時清單還沒有才補，見 `E-599`「AI 的決定」E 節）。

## Impact

ADDED 28、MODIFIED 27、沒有 REMOVED（「移除」組寫成 ADDED，原因與遷移方式寫進內文）。`http-params-page`「http 分組表格」與 `nginx-conf-page`「右側目標檔案與拆分子檔」不改。

### ADDED

名稱＝驗收條件名稱。

| capability | requirement |
| -- | -- |
| `legacy-output-escaping`（新） | 舊版 http 頁與備份頁照字面顯示資料；舊版生成設定頁照字面顯示子檔與路徑；模板選擇視窗照字面顯示模板名稱；http 舊頁不再載入模板選擇元件 |
| `nginx-conf-page` | 指令與 nginx 輸出在後端跳脫；畫面把已跳脫的輸出還原成原字元；API 的指令輸出維持純文字；設定檔路徑只收 .conf 結尾且不在校驗暫存目錄內的檔案；既有不合格的路徑啟動時記錄並拒用；執行檔須可執行且不在上傳與暫存目錄；周邊設定檔只在不存在時建立；路徑存檔不合法時回失敗；路徑不合格訊息說明新規則；移除舊版路徑欄位的逐字存檔；舊版生成設定頁開頁不寫設定；替換的操作人以驗證過的帳號為準；替換成功訊息與實際一致 |
| `conf-backup-restore` | 還原前校驗備份內容；還原結果在畫面上說清楚；備份端點對不存在的 id 回明確錯誤；沒有更早備份的訊息有三語 |
| `http-params-page` | http 端點缺參數或資料不存在時回明確錯誤；移除由請求指定 http 參數的分組與排序；舊版 http 頁批次刪除失敗訊息有三語 |
| `conf-write-permission`（新） | 受限帳號不能在三頁寫入、執行與還原；受限帳號的 API token 不能寫入；受限帳號的 Vue 三頁唯讀呈現 |
| `remote-node-security` | 批次指令以本機為目標時限超管 |

### MODIFIED

貼現況完整原需求再改。

| capability | requirement | 改什麼 |
| -- | -- | -- |
| `remote-batch-command` | 批次指令只收選單內的指令 | 情境「本機與節點同步啟動」「固定指令行為不變」加前提：目標含本機時，操作者是超管 |
| `conf-backup-restore` | 還原前保存現況並記操作日誌；conf.d 有無法備份的內容時拒絕還原；還原後刷新目標檔案；舊版備份頁照舊可用；備份列表與操作 | 會成功還原的情境加前提：操作者是超管，且備份通過校驗或沒有設定執行檔 |
| `nginx-conf-page` | 英文語系沒有中文殘留（conf） | 刪需求句的「；『沒有更早的備份』後端訊息除外」與情境「以英文開啟備份列表、內容、對比、還原與清空確認」結果裡的「，但可顯示後端的『沒有更早的備份』」，該情境結果成為「按鈕、標籤、提示均無 CJK 字元」 |
| `nginx-conf-page` | 路徑設定；拆分設定開關；校驗與錯誤診斷；AI 修正事件；替換；重載；編輯模式；啟動與停止；備份對話框的入口與列表 | 需求內文加一句：寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。情境不改 |
| `http-params-page` | http 工具列齊全；http 參數啟用開關；http 參數新增與編輯；http 參數刪除；http 參數上移下移；http 精靈送出；參數啟用面板；參數啟用面板存檔；http map 區；http map 新增與編輯 | 需求內文加一句：寫入與執行以超管為前提，受限帳號的畫面見 `conf-write-permission`。情境不改 |
| `http-params-page` | map 編輯錯誤帶行列 | 內文加一句：`http/saveBlock` 以超管為前提，受限帳號送出時回無權限、不解析內容（見 `conf-write-permission`）；`http/parseBlock` 照舊任何登入帳號可用。情境不改 |

### 驗收條件分組

- 新增 9：舊版 http 頁與備份頁照字面顯示資料；舊版生成設定頁照字面顯示子檔與路徑；模板選擇視窗照字面顯示模板名稱；指令與 nginx 輸出在後端跳脫；畫面把已跳脫的輸出還原成原字元；API 的指令輸出維持純文字；還原前校驗備份內容；還原結果在畫面上說清楚；受限帳號的 Vue 三頁唯讀呈現
- 修改 16：設定檔路徑只收 .conf 結尾且不在校驗暫存目錄內的檔案；既有不合格的路徑啟動時記錄並拒用；執行檔須可執行且不在上傳與暫存目錄；周邊設定檔只在不存在時建立；路徑存檔不合法時回失敗；路徑不合格訊息說明新規則；舊版生成設定頁開頁不寫設定；替換的操作人以驗證過的帳號為準；替換成功訊息與實際一致；備份端點對不存在的 id 回明確錯誤；http 端點缺參數或資料不存在時回明確錯誤；沒有更早備份的訊息有三語；舊版 http 頁批次刪除失敗訊息有三語；受限帳號不能在三頁寫入、執行與還原；受限帳號的 API token 不能寫入；批次指令以本機為目標時限超管
- 移除 3：移除舊版路徑欄位的逐字存檔；http 舊頁不再載入模板選擇元件；移除由請求指定 http 參數的分組與排序
