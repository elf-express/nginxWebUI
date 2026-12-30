# waf-events Specification

## Purpose

記錄 nginxWebUI 把 CrowdSec AppSec 的 WAF alert 同步成 WAF 事件時，怎麼解析與合併同一個請求、怎麼記錄同步錯誤與缺口，以及 WAF 事件頁與 IP 查詢怎麼依站台、IP 篩選並顯示結果。

## Requirements

### Requirement: vpatch 與 CRS 跨一秒併成同一事件

同 IP、方法、網址，時間差一秒以內（秒數相差 0 或 1），一筆只有 vpatch 規則、另一筆只有 CRS 規則的兩個 alert MUST 併成一個事件，不論先後入庫或同批；事件已同時有兩種來源時 MUST NOT 再以跨秒規則與其他事件合併；與被併入那筆同一秒、同 IP／方法／網址的 alert 仍照原本同秒規則併進同一個事件；差兩秒以上照舊各一列。

#### Scenario: 同一批跨一秒併成一列

- **WHEN** vpatch 在第 s 秒、CRS 在第 s+1 秒，同一批，同步
- **THEN** 一列，兩條規則都在，結果是擋下。

#### Scenario: CRS 先入庫 vpatch 晚一輪

- **WHEN** CRS 先入庫，下一輪才來 vpatch（差一秒），同步
- **THEN** 仍是一列，新增事件數 0。

#### Scenario: 兩筆 vpatch 差一秒

- **WHEN** 兩筆都是 vpatch，差一秒，同步
- **THEN** 兩列。

#### Scenario: 差兩秒

- **WHEN** vpatch 與 CRS 差兩秒，同步
- **THEN** 兩列。

#### Scenario: 併入後同秒的 CRS 再併入

- **WHEN** vpatch 第 s 秒、CRS 第 s+1 秒已併成一列，再來一筆同請求第 s+1 秒的 CRS alert，同步
- **THEN** 仍是一列。

#### Scenario: 前後一秒都有可併的事件

- **WHEN** 同請求已有兩個只有 CRS 的事件在第 s-1 秒與第 s+1 秒，新來一筆第 s 秒的 vpatch，同步
- **THEN** 併進第 s-1 秒那列，共兩列。

### Requirement: 同一事件的規則不重複列出

事件頁與 IP 查詢回傳的同一事件規則 MUST 每個規則名稱只出現一次（留最早存入的那列）；資料庫的規則列與規則調整頁的命中次數不變。

#### Scenario: 同秒兩次請求命中同一規則

- **WHEN** 同秒、同網址兩次請求都命中 CRS 942100，查事件頁
- **THEN** 一列，942100 只出現一次；規則調整頁 942100 命中 2 次。

### Requirement: alert 欄位截斷保留完整字元與主機名稱

截斷網址、UA、說明、host、方法時 MUST NOT 留下半個 surrogate pair；截完的 host MUST NOT 以「.」結尾，去完為空就當沒有 host。

#### Scenario: UA 截斷點落在 emoji 中間

- **WHEN** UA 第 512、513 個字元是一個 emoji，解析
- **THEN** UA 長 511，結尾不是孤立的高位代理。

#### Scenario: host 截斷點落在尾點

- **WHEN** host 第 255 個字元是「.」，解析
- **THEN** host 長 254，不以「.」結尾。

### Requirement: 解析失敗的 alert 留下除錯紀錄

一頁中單一 alert 解析失敗時 MUST 略過它並記一則 debug，只含 alert id 與例外類別名稱；同一頁其他 alert 照常解析。

#### Scenario: 一頁中單一 alert 壞掉

- **WHEN** 一頁三個 alert，第二個 meta 格式壞掉，解析
- **THEN** 回兩筆，debug 紀錄一則，內容含第二個的 id、不含它的 meta。

### Requirement: WAF alert 解析的欄位來源

解析 MUST 照下列取值：UA 超過 512 字截成 512、規則說明超過 500 字截成 500；IPv6 來源 IP 原樣保留；`target_fqdn` 為 `[v6]`（無埠）時 host 是方括號內的位址；多個 events 時 host 取第一個有 `target_fqdn` 的。

#### Scenario: IPv6 來源與方括號 host

- **WHEN** 來源 IP `2001:db8::5`，`target_fqdn` `[2001:db8::1]`，解析
- **THEN** ip `2001:db8::5`、host `2001:db8::1`。

#### Scenario: 多個 events 取第一個 target_fqdn

- **WHEN** 兩個 events 的 `target_fqdn` 依序是 `a.example.test`、`b.example.test`，解析
- **THEN** host `a.example.test`。

#### Scenario: UA 與說明超長

- **WHEN** UA 600 字、說明 600 字，解析
- **THEN** 長度 512、500。

### Requirement: LAPI 回 5xx 時同步錯誤碼為連不上

拉 alert 時 LAPI 回 5xx，同步 MUST 失敗並記錯誤碼 `crowdsec_lapi_unavailable`，與登入回 5xx 相同；其他非 2xx MUST 記 `crowdsec_error`；重新登入後仍 401 MUST 維持 `crowdsec_machine_unauthorized`。

#### Scenario: 拉 alert 回 503

- **WHEN** 假 LAPI 的 `/v1/alerts` 回 503，立即同步
- **THEN** `status` 的 `lastError` 是 `crowdsec_lapi_unavailable`，成功水位不變。

#### Scenario: 拉 alert 回 400

- **WHEN** `/v1/alerts` 回 400，立即同步
- **THEN** `lastError` 是 `crowdsec_error`。

#### Scenario: 所有 JWT 都回 401

- **WHEN** 假 LAPI 設成所有 JWT 都回 401（`rejectAllJwt`），同步
- **THEN** `lastError` 是 `crowdsec_machine_unauthorized`。

### Requirement: 同步缺口逐段記錄

每次發現缺口 MUST 加進缺口清單，與重疊或相接的舊缺口合成一段，最多 20 段（超過丟最舊）；`status` MUST 回保留期內的 `gaps`（由舊到新，每段 `from`、`to`），`gapFrom`／`gapTo` 是最新一段，沒有缺口時 `gaps` 為空陣列。只有舊版設定時當成一段。

#### Scenario: 兩段不重疊的缺口

- **WHEN** 先後記兩段不重疊的缺口，讀 `status`
- **THEN** `gaps` 兩段由舊到新，`gapFrom`／`gapTo` 等於第二段。

#### Scenario: 兩段重疊的缺口

- **WHEN** 第二段與第一段重疊，讀 `status`
- **THEN** `gaps` 一段，涵蓋兩段。

#### Scenario: 超過保留期的缺口

- **WHEN** 第一段的 `to` 早於保留期起點，讀 `status`
- **THEN** `gaps` 只剩第二段。

#### Scenario: 超過 20 段

- **WHEN** 連續記 21 段，讀 `status`
- **THEN** 20 段，最舊那段不在。

### Requirement: 首頁儀表板的缺口標示看每一段

首頁儀表板的 WAF 區塊 MUST 在查詢期間與 `gaps` 任一段重疊時標 `sync_gap`，不只看最新一段。

#### Scenario: 只有較舊那段落在查詢期間

- **WHEN** 兩段缺口，只有較舊那段落在查詢期間，讀儀表板
- **THEN** 理由含 `sync_gap`。

#### Scenario: 兩段都不在查詢期間

- **WHEN** 兩段都不在查詢期間，讀儀表板
- **THEN** 理由不含 `sync_gap`。

### Requirement: 翻頁拉取的起點固定

同一輪同步的每一頁 MUST 用送出當下的時間重算 `since`，讓每頁的起點都是本輪的 `from`。

#### Scenario: 翻第二頁時時鐘前進

- **WHEN** 第一頁送出後時鐘前進 120 秒再送第二頁，看第二頁的 `since`
- **THEN** 比第一頁多 120 秒。

### Requirement: 重啟後第一次同步失敗記 warn

同步失敗時，錯誤碼與本次執行中上次記過的相同才記 debug，否則記 warn；程式重啟後第一次失敗 MUST 記 warn，成功後再失敗也記 warn。

#### Scenario: 重啟後第一次失敗

- **WHEN** 設定裡已有 `crowdsec_error`，新的服務實例同步又失敗同一個碼，看紀錄
- **THEN** 一則 warn。

#### Scenario: 同一實例連續兩次同一個碼

- **WHEN** 同一實例連續兩次同一個碼
- **THEN** 第一次 warn、第二次 debug。

### Requirement: WAF 事件 API 的參數範圍

`events` 的 `limit` 為空、0 或負數 MUST 用 20，大於 200 用 200；`page` 為空、0 或負數用 1。`retention` 只收 1～365 的整數（可有前後空白），其他回錯誤訊息 `crowdsecGuardStr.wafRetentionInvalid`，設定不變。

#### Scenario: limit 夾值

- **WHEN** `limit` 依序 null、0、-5、500、200，呼叫 `events`
- **THEN** 查詢的 limit 是 20、20、20、200、200。

#### Scenario: retention 收值範圍

- **WHEN** `retention` 依序 `0`、`366`、`abc`、`1.5`、空字串，各呼叫一次
- **THEN** 都回錯誤，保留天數不變。
- **WHEN** 前後各帶一個空格的 `30`
- **THEN** 成功、保留 30 天。

### Requirement: 沒有 Host 的事件算進預設站台

以站台篩選 WAF 事件時，host 為 null 或空白的事件 MUST 算進每個 listen 端點的預設站台，總數與分頁照原排序；不是預設站台的不列入。

#### Scenario: 預設站台與非預設站台

- **WHEN** 80 埠有站台 A（預設）與 B，一筆沒有 Host 的事件，篩 A
- **THEN** 列出、總數含它。
- **WHEN** 篩 B
- **THEN** 不列出。

#### Scenario: 沒有標預設時取第一個

- **WHEN** 80 埠沒有標預設、A 是第一個，篩 A
- **THEN** 列出。

### Requirement: IP 部分字串篩選照字面比對

IP 篩選不是單一 IP 時 MUST 列出 ip 含這段文字的事件，不分大小寫，`%`、`_`、`\` 都當一般字元；SQLite、PostgreSQL、MySQL 結果相同。

#### Scenario: 部分字串比對

- **WHEN** 事件 ip `203.0.113.5`、`203.0.113.15`，輸入 `.113.1`，篩選
- **THEN** 只列 `203.0.113.15`。

#### Scenario: 萬用字元當一般字元

- **WHEN** 輸入 `_` 或 `%`，篩選
- **THEN** 0 筆。

#### Scenario: 不分大小寫

- **WHEN** 事件 ip `2001:db8::abcd`，輸入 `:DB8::`，篩選
- **THEN** 列出。

### Requirement: IP 查詢回報 WAF 事件讀取失敗

`ipLookup` MUST 回 `wafEventsFailed`：讀 WAF 事件失敗時 `true` 且 `wafEvents` 為空，成功時 `false`；IP 查詢主結果不受影響。

#### Scenario: 讀 WAF 事件丟例外

- **WHEN** 讀 WAF 事件丟例外，呼叫 `ipLookup`
- **THEN** `success` true、`wafEventsFailed` true、`wafEvents` 空。

#### Scenario: 讀取成功但沒有事件

- **WHEN** 正常、沒有事件
- **THEN** `wafEventsFailed` false、`wafEvents` 空。

### Requirement: WAF 事件頁逐段顯示同步缺口與上次失敗

WAF 事件分頁 MUST 為 `gaps` 每段顯示一則缺口提示（文字含該段起訖時間），沒有 `gaps` 欄位時用 `gapFrom`／`gapTo` 顯示一則；設定好 machine 憑證且有 `lastError` 時 MUST 顯示上次同步失敗與對應原因。

#### Scenario: 兩段缺口各顯示一則

- **WHEN** `status` 回兩段 `gaps`，開 WAF 事件分頁
- **THEN** 兩則 `.waf-notice-gap`，各含自己的起訖時間。

#### Scenario: lastError 對應的文字

- **WHEN** `lastError` 為 `crowdsec_lapi_unavailable`，開分頁
- **THEN** `.waf-notice-error` 顯示「連不上」的文字。
- **WHEN** 為 `crowdsec_error`
- **THEN** 顯示「同步失敗」的文字。

### Requirement: IP 查詢畫面顯示 WAF 事件讀取失敗

`wafEventsFailed` 為 `true` 時，IP 查詢的 WAF 區塊 MUST 顯示 `crowdsecGuardStr.wafRecentFailed`，MUST NOT 顯示「沒有 WAF 事件」。

#### Scenario: 讀取失敗

- **WHEN** `ipLookup` 回 `wafEventsFailed: true`，查 IP
- **THEN** 看到「讀取 WAF 事件失敗」，沒有「沒有 WAF 事件」。

#### Scenario: 讀取成功但沒有事件

- **WHEN** 回 `false`、沒有事件，查 IP
- **THEN** 看到「沒有 WAF 事件」。

### Requirement: 首頁儀表板 WAF 選站台時沒有 Host 的事件算進預設站台

選了站台 S 時，host 為 null 或空白的 WAF 事件 MUST 以預設站台為候選：只有 S 時計入 `blocks`、不標 `ambiguous_host`；不含 S 時不計入、不標；兩個以上含 S 時不計入並標 `ambiguous_host`。

#### Scenario: 只有一個預設站台

- **WHEN** 80 埠 A（預設）與 B，一筆沒有 Host 的事件，選 A
- **THEN** `blocks` 1、沒有 `ambiguous_host`。
- **WHEN** 選 B
- **THEN** `blocks` 0、沒有 `ambiguous_host`。

#### Scenario: host 為空字串

- **WHEN** 一筆 host 為空字串的事件，選 A
- **THEN** `blocks` 1。

#### Scenario: 多個預設站台

- **WHEN** 80 埠預設 A、443 埠預設 C，一筆沒有 Host 的事件，選 A
- **THEN** `blocks` 0、有 `ambiguous_host`。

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
