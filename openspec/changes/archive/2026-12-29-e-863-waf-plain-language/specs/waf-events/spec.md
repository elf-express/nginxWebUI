## ADDED Requirements

### Requirement: 事件 API 逐筆附處理提示

事件 API 的 `obj` MUST 多 `hintsKnown`、`banStatusKnown`（布林），每筆多 `hints`（代碼陣列）。計數失敗一律回 `[]`；計數成功時，只記錄的事件先放 `logged`，已封鎖再接 `alreadyBanned`；擋下事件依 `suggestBan`、`falsePositive`、`alreadyBanned` 順序放入符合的代碼，沒有任何代碼才放 `noAction`；IP 查詢的最近事件欄位不變。

#### Scenario: 只有一筆擋下事件

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，一筆擋下事件、沒有其他事件，呼叫事件 API
- **THEN** `hints` 是 `["noAction"]`、兩個布林都是 true。

#### Scenario: IP 查詢的最近事件不帶提示

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，一筆擋下事件、沒有其他事件，查詢該 IP
- **THEN** IP 查詢回應的事件沒有 `hints`。

### Requirement: 建議封鎖的門檻

擋下事件的 IP 在窗口內擋下事件達 10 筆，且不在封鎖名單，符合上述條件時 `hints` MUST 包含 `suggestBan`。窗口是事件時間往前 86,400,000 毫秒到該時間，含兩端、含該事件本身；筆數是事件筆數（合併後的一列算一次）；同一 IP 比 `ipKey`；只算 `action` 是 `block` 的事件；以全表（保留期內）計算，不受頁面的站台、類別、結果、IP、期間篩選影響。

#### Scenario: 第 10 筆達門檻

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，同 IP 擋下事件 10 筆、間隔 1 分鐘，都在第 10 筆往前 24 小時內、依時間先後編號，查詢
- **THEN** 第 10 筆有 `suggestBan`、第 9 筆沒有。

#### Scenario: 最早一筆超出窗口 1 毫秒

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，同 IP 擋下事件 10 筆、依時間先後編號，前 9 筆中最早一筆早於第 10 筆的時間 t 86,400,001 毫秒，其他都在 t 往前 24 小時內，查詢
- **THEN** 第 10 筆沒有 `suggestBan`。

#### Scenario: 其中一筆是只記錄

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，同 IP 事件 10 筆、間隔 1 分鐘，都在第 10 筆往前 24 小時內、依時間先後編號，前 9 筆中 1 筆是只記錄、其他都是擋下，查詢
- **THEN** 第 10 筆沒有 `suggestBan`。

### Requirement: 可能是誤擋的門檻

擋下事件的任一條規則，在窗口內同站台、同路徑的擋下事件中出現在 5 個以上不同 `ipKey`，符合上述條件時 `hints` MUST 包含 `falsePositive`。窗口是事件時間往前 86,400,000 毫秒到該時間，含兩端、含該事件本身；同站台是同 `host`（都空白算相同）；同路徑是 `uri` 去掉 `?` 起的查詢字串後相同；事件命中多條規則時，任一條達門檻就算；只算 `action` 是 `block` 的事件；以全表（保留期內）計算，不受頁面的站台、類別、結果、IP、期間篩選影響。

#### Scenario: 第 5 個不同 IP 達門檻

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，規則 942100、同 `host` 的 `/login?a=N` 被 5 個不同 IP 各擋 1 次，都在第 5 筆往前 24 小時內、依時間先後編號，查詢
- **THEN** 第 5 筆有 `falsePositive`、第 4 筆沒有。

#### Scenario: 同一 IP 擋 5 次

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，規則 942100、同 `host` 的 `/login?a=N` 被同一 IP 擋 5 次，都在第 5 筆往前 24 小時內、依時間先後編號，查詢
- **THEN** 沒有 `falsePositive`。

#### Scenario: 其中一筆是別的路徑

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，規則 942100、同 `host` 的 `/login?a=N` 被 5 個不同 IP 各擋 1 次，都在第 5 筆往前 24 小時內、依時間先後編號，前 4 筆中 1 筆路徑改成 `/login2`，查詢
- **THEN** 第 5 筆沒有 `falsePositive`。

### Requirement: 已封鎖與不用處理

IP 在本機封鎖名單（相同或網段涵蓋）的擋下事件 MUST 有 `alreadyBanned`、MUST NOT 有 `suggestBan`；擋下事件沒有其他代碼時是 `["noAction"]`。

#### Scenario: 網段涵蓋的 IP 擋下 10 次

- **WHEN** 計數成功、本機封鎖名單可讀且有 `198.51.100.0/24`，`198.51.100.24` 擋下 10 次，都在第 10 筆往前 24 小時內、依時間先後編號，查詢
- **THEN** 第 10 筆是 `["alreadyBanned"]`。

#### Scenario: 已封鎖同時可能是誤擋

- **WHEN** 計數成功、本機封鎖名單可讀且有 `198.51.100.0/24`，`198.51.100.24` 擋下 10 次，在第 10 筆之前再讓 4 個其他 IP 在同 `host`、去掉查詢字串後同路徑被同一規則各擋 1 次，都在第 10 筆往前 24 小時內、依時間先後編號，查詢
- **THEN** 第 10 筆是 `["falsePositive","alreadyBanned"]`。

### Requirement: 只記錄事件的提示

只記錄的事件 MUST 是 `["logged"]`，IP 在名單時 `["logged","alreadyBanned"]`，不判斷兩個門檻。

#### Scenario: 擋下 8 筆、只記錄 1 筆、再擋下 1 筆

- **WHEN** 計數成功、本機封鎖名單可讀且是空的，同 IP 依序擋下 8 筆、只記錄 1 筆、擋下 1 筆，都在最後一筆往前 24 小時內、依時間先後編號，查詢
- **THEN** 只記錄那筆是 `["logged"]`，最後一筆沒有 `suggestBan`。

### Requirement: 讀不到封鎖名單時照常判斷

`canRead()` 為否或 LAPI 連不上時 MUST 回 `banStatusKnown` false、不給 `alreadyBanned`，`suggestBan` 不看名單，API 仍成功。

#### Scenario: 未設 bouncer key

- **WHEN** 未設 bouncer key、同 IP 擋下 10 筆，查詢
- **THEN** `success` true、第 10 筆有 `suggestBan`。

### Requirement: 讀不到計數時不給提示

計數查詢失敗時 MUST 回 `hintsKnown` false、每筆 `hints` 是空陣列，事件照常回傳。

#### Scenario: 計數查詢丟例外

- **WHEN** 讓計數查詢丟例外，查詢
- **THEN** `success` true、`records` 筆數不變、每筆 `hints` 是 `[]`。

### Requirement: 事件規則附產品與 CVE

事件 API 每條規則 MUST 多 `product`（目錄 label 中「 - 」前的文字，沒有是 null）與 `cves`（目錄的 CVE，沒有是空陣列）；CRS 規則、目錄讀不到或沒有該規則時是 null 與空陣列。

#### Scenario: 目錄有該規則

- **WHEN** 目錄有 `crowdsecurity/vpatch-CVE-2017-9841`（label `PHPUnit - RCE`），查詢命中它的事件
- **THEN** `product` 是 `PHPUnit`、`cves` 是 `["CVE-2017-9841"]`。

#### Scenario: 刪掉目錄

- **WHEN** 刪掉目錄，查詢命中 `crowdsecurity/vpatch-CVE-2017-9841` 的事件
- **THEN** `product` 與 `cves` 是 null 與 `[]`。

### Requirement: 事件頁白話說明欄

事件表格 MUST 在規則欄後加「發生什麼事」欄，顯示第一條規則類別的白話名稱與解釋；沒有規則時顯示「這筆事件沒有可顯示的規則明細」。

#### Scenario: 命中 CRS 942100 的事件

- **WHEN** 一筆命中 CRS 942100 的事件，開事件分頁
- **THEN** 該列有「竄改資料庫查詢」與「辨識可能改變網站讀寫資料庫內容的輸入」。

### Requirement: 事件展開逐條白話說明

展開區 MUST 依原順序逐條列規則名稱與固定句（句型同「規則白話名稱與一句說明」，vpatch 用 API 的 `product`、`cves`）、類別解釋、「查看英文原文」（`message`，空的顯示「沒有可顯示的英文原文」）與「誤判？調整規則」；展開鈕讀屏名稱「展開 {IP} 在 {時間} 的事件」。

#### Scenario: 展開命中兩條規則的事件

- **WHEN** 一筆命中 vpatch-env-access 與 CRS 930130 的事件，展開
- **THEN** 兩列依序，第二列名稱「讀取伺服器檔案・CRS 930130」，英文訊息在展開區內。

### Requirement: 事件頁顯示處理提示

表格 MUST 在結果欄後加「需要處理嗎」欄，依 `hints` 順序顯示標籤（建議封鎖、可能是誤擋、已封鎖、已擋下，不用處理、已記錄，未擋下）；展開區列每個提示的說明句。

#### Scenario: 兩個提示依序顯示

- **WHEN** `hints` 是 `["suggestBan","falsePositive"]`，開事件分頁
- **THEN** 欄內依序「建議封鎖」「可能是誤擋」，展開有兩段說明。

### Requirement: 事件頁提示資料讀不到

`banStatusKnown` 為 false 時頁首 MUST 只出現一則「目前無法確認封鎖狀態」；`hintsKnown` 為 false 時每列「需要處理嗎」是「無法判斷」，結果欄不變。

#### Scenario: 讀不到封鎖名單只提示一則

- **WHEN** 未設 bouncer key、20 筆事件，開事件分頁
- **THEN** 頁首「目前無法確認封鎖狀態」恰 1 則。

#### Scenario: 計數失敗

- **WHEN** 讓計數失敗，開事件分頁
- **THEN** 每列「無法判斷」、結果欄仍是「擋下（403）」或「只記錄」。

### Requirement: 事件頁載入、空與錯誤

載入中 MUST 顯示「正在載入 WAF 事件…」；沒有事件顯示「沒有符合目前篩選條件的 WAF 事件」；失敗顯示「無法載入 WAF 事件」、後端訊息與「重試」，重試沿用目前篩選，成功後讀屏宣布「WAF 事件已載入」。

#### Scenario: 帶類別篩選重試成功

- **WHEN** 選了類別篩選、事件 API 回錯誤，按重試且 API 恢復
- **THEN** 再次請求帶同一類別，`aria-live` 區有「WAF 事件已載入」。

### Requirement: 事件列規則欄摘要

規則欄 MUST 只顯示第一條規則的代號，另有規則時接「另有 1 條規則」或「另有 {N} 條規則」。

#### Scenario: 命中兩條規則的事件

- **WHEN** 一筆命中 vpatch-env-access 與 CRS 930130 的事件，開事件分頁
- **THEN** 規則欄是「vpatch-env-access」與「另有 1 條規則」。

### Requirement: 事件列查IP

WAF 事件列的查詢鈕 MUST 是「查IP」（英文 `Look up`），按下照舊帶到 IP 查詢；「最近被擋下的 IP」與封鎖名單的按鈕不變。

#### Scenario: 事件分頁的按鈕文字

- **WHEN** 開事件分頁
- **THEN** 列上按鈕文字是「查IP」。

#### Scenario: 封鎖名單分頁的按鈕文字

- **WHEN** 開封鎖名單分頁
- **THEN** 仍是「查這個 IP」。

### Requirement: 事件時間到分鐘

事件時間欄與展開鈕讀屏名稱 MUST 是 `YYYY-MM-DD HH:mm`；同頁「上次同步」與狀態提示仍含秒。

#### Scenario: 時間欄不含秒

- **WHEN** 事件時間是本地 2026-12-29 14:52:37，開事件分頁
- **THEN** 時間欄是 `2026-12-29 14:52`。
