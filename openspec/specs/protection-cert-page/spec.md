# protection-cert-page Specification

## Purpose

記錄後台「防護與憑證」頁（`/adminPage/protectionCert`）的行為：分頁與 hash，載入失敗與遠端節點版本過舊時顯示的訊息，舊網址 `/adminPage/cert`、`/adminPage/denyAllow` 轉到本頁；IP 資料庫的狀態與下載；國家存取控制規則的編輯；黑白名單與 IP 標籤編輯器；ASN 防護檔位、名錄與封鎖意圖；憑證列表、表單、申請與續簽；金鑰不出現在畫面與讀取回應；後端與使用者資料一律照字面顯示；受限帳號只能看，寫入與下載端點限超管；本頁各端點的輸入驗證與錯誤回應（國家代碼、來源 URL、名單類型、封鎖意圖、手動憑證檔、下載）。

## Requirements

### Requirement: 防護與憑證有 Vue 版並預設顯示

系統 MUST 在 `/adminPage/protectionCert` 預設提供 Vue 版防護與憑證頁，並載入 `/js/spa/` 下的 protectionCert 入口。

#### Scenario: 開啟防護與憑證頁

- **WHEN** 開啟 `/adminPage/protectionCert`
- **THEN** 載入 `/js/spa/` 下的 protectionCert 入口；`#app h1` 為 `menuStr.protectionCert`，麵包屑為 `commonStr.home` / `menuStr.protectionCert`；頁面沒有 `.layui-tab`、`#daWindowDiv`、`#certWindowDiv`。

### Requirement: 防護與憑證能回舊頁

請求帶 `legacy=1`，或帶 `certKeywords` 參數（值是空字串也算）時，系統 MUST 提供 layui 舊頁。

#### Scenario: 以 legacy=1 開啟

- **WHEN** 開啟 `/adminPage/protectionCert?legacy=1`
- **THEN** 顯示舊頁，有 `.layui-tab` 與 6 個 `.layui-tab-title li`，沒有 `#app`。

#### Scenario: 在舊頁搜尋憑證

- **WHEN** 在舊頁的憑證分頁輸入關鍵字按「搜尋」（POST `/adminPage/protectionCert`，不帶 `legacy=1`）
- **THEN** 回到舊頁並顯示篩選結果，不是 Vue 版。

### Requirement: 防護與憑證載入失敗顯示訊息

入口、分塊或 `/adminPage/i18n` 載入失敗時，Vue 版 MUST 顯示載入失敗訊息與重新載入鈕（有字典用三語，字典失敗用內建英文句），網址不加 `legacy=1`、不導向。`pageData`、`certPage` 回 404：遠端節點模式顯示「節點版本過舊，請先升級」（三語）、不自動重新載入（畫面有手動的重新載入鈕）；本機模式同其他讀取失敗。

#### Scenario: pageData 回 500

- **WHEN** `protectionCert/pageData` 回 500
- **THEN** 顯示 `spaStr.loadFailed`；服務恢復後按 `spaStr.reload`，正常顯示。

#### Scenario: 入口或分塊載入失敗

- **WHEN** 開啟本頁時，protectionCert 的入口或分塊載入失敗
- **THEN** 顯示載入失敗訊息與重新載入鈕，網址不加 `legacy=1`、不導向。

#### Scenario: 語系載入失敗

- **WHEN** 開啟本頁時，`/adminPage/i18n` 載入失敗
- **THEN** 顯示內建英文句的載入失敗訊息與重新載入鈕，網址不加 `legacy=1`、不導向。

#### Scenario: 遠端節點回 404

- **WHEN** 已切到遠端節點，`pageData` 或 `certPage` 回 404
- **THEN** 顯示「節點版本過舊，請先升級」，網址不含 `legacy=1`，不自動重新載入；回 404 的是 `pageData` 時，`pageData` 只請求 1 次。

#### Scenario: 本機回 404

- **WHEN** 本機模式，`pageData` 或 `certPage` 回 404
- **THEN** 同其他讀取失敗：`pageData` 顯示 `spaStr.loadFailed`，`certPage` 顯示 `commonStr.errorInfo`；兩者都可按 `spaStr.reload` 重新載入。

### Requirement: 6 個分頁與 hash

Vue 版 MUST 恰有 6 個分頁，標題依序為 `geoipStr.title`、`denyAllowStr.blackTab`、`denyAllowStr.whiteTab`、`geoStr.title`、`asnStr.title`、`menuStr.cert`，對應的 hash 依序為 `#geoip`、`#deny`、`#allow`、`#geo`、`#asn`、`#cert`。除了下載成功後固定寫成 `#geoip`，只有切換分頁才改寫網址的 hash。

#### Scenario: 不帶 hash 開啟

- **WHEN** 開啟 `/adminPage/protectionCert`
- **THEN** 6 個分頁依序顯示，選在第 1 個，網址不帶 hash。

#### Scenario: 切換分頁後重新整理

- **WHEN** 點第 6 個分頁，再重新整理
- **THEN** 網址 hash 為 `#cert`，重新整理後仍在憑證分頁。

#### Scenario: 以 hash 開啟

- **WHEN** 以 `#asn` 開啟
- **THEN** 停在 ASN 分頁。

#### Scenario: 不認得的 hash

- **WHEN** 以 `#foo` 開啟
- **THEN** 停在第 1 個分頁，網址不改。

#### Scenario: 同頁改 hash

- **WHEN** 頁面已開啟，把 hash 改成 `#deny`
- **THEN** 切到黑名單分頁。

### Requirement: pageData 可讀，結構固定

GET `/adminPage/protectionCert/pageData` MUST 允許不帶 CSRF header 讀取，回 `success:true`，`obj` 頂層恰有 `geoipDbInfos`、`blackList`、`whiteList`、`asnSourceUrls` 四個鍵。名單每筆有 `id`、`name`、`ipCount`；有抓取時間時另含 `lastFetchAtStr`，恰為四個鍵；沒有抓取時間時不含 `lastFetchAtStr` 這個鍵，不是 null。名單不含任何 IP。

#### Scenario: 已有黑名單與白名單時讀取

- **WHEN** 黑名單有一筆（3 個 IP、`lastFetchAt` 有值）、白名單有一筆（沒有 `lastFetchAt`），不帶 CSRF header 讀取
- **THEN** `success:true`，`obj` 頂層恰有 `geoipDbInfos`、`blackList`、`whiteList`、`asnSourceUrls`；黑名單那筆恰有 `id`、`name`、`ipCount`、`lastFetchAtStr`，`ipCount` 為 3，`lastFetchAtStr` 格式為 `yyyy-MM-dd HH:mm`；白名單那筆只有 `id`、`name`、`ipCount`，不含 `lastFetchAtStr` 鍵；回應不含任何 IP。

#### Scenario: IP 資料庫與資料來源的結構

- **WHEN** 讀取 `pageData`
- **THEN** `geoipDbInfos` 有 4 筆，`key` 依序為 `country`、`city`、`asn` 與 Cloudflare 那筆；`asnSourceUrls` 恰有 `lens`、`meta`、`blocks`、`tools`。

### Requirement: certPage 可讀、分頁、不含金鑰

GET `/adminPage/protectionCert/certPage` MUST 允許不帶 CSRF header 讀取，接受 `curr`、`limit`、`keywords`，回傳 `records`、`count`、`curr`、`limit`。每筆 MUST NOT 含 17 個機密欄位（`aliKey`、`aliSecret`、`dpId`、`dpKey`、`tencentSecretId`、`tencentSecretKey`、`cfEmail`、`cfKey`、`cfToken`、`gdKey`、`gdSecret`、`hwUsername`、`hwPassword`、`hwDomainName`、`awsAccessKeyId`、`awsSecretAccessKey`、`ipv64Token`）的值，只以 `<欄位名>Set` 布林旗標表示有沒有設定。`domain` 回原值，不加加密方式；`type` 不為 1 且有 `makeTime` 時，`endTime` 為 `makeTime + 7776000000`。

#### Scenario: 讀第 2 頁

- **WHEN** 資料庫有 3 筆憑證，不帶 CSRF header 以 `curr=2`、`limit=2` 讀取
- **THEN** `count` 為 3，`records` 有 1 筆。

#### Scenario: 讀取有金鑰的憑證

- **WHEN** 其中一筆的 17 個機密欄位都填 `e576-secret-<欄位名>`，`type=0`、`encryption=ECC`、有 `makeTime`，不帶 `curr` 讀取
- **THEN** 回應文字不含 `e576-secret`；那筆有 `aliSecretSet: true`，`domain` 不含 `(ECC)`，`endTime` 等於 `makeTime + 7776000000`。

#### Scenario: 以關鍵字篩選

- **WHEN** 帶 `keywords=<其中一筆網域的片段>` 讀取
- **THEN** 只回符合的憑證。

### Requirement: 英文語系沒有中文殘留（防護與憑證）

Vue 版 MUST 依介面語言顯示所有介面文字與國名；來自資料的名單名稱與後端字串除外。

#### Scenario: 以英文切過 6 個分頁

- **WHEN** 介面語言為英文，逐一切過 6 個分頁，並打開每個分頁的新增對話框
- **THEN** h1、分頁標題、按鈕、欄位標籤、表頭、提示、國家清單裡的國名都沒有 CJK 字元。

### Requirement: 只有圖示的控制項有可存取名稱

Vue 版 `#app` 內與對話框內的每個按鈕、勾選框與開關 MUST 有可存取名稱。

#### Scenario: 按鈕與連結

- **WHEN** 開啟本頁與其中的對話框
- **THEN** 每個按鈕都有可存取名稱，沒有 `javascript:` 連結。

#### Scenario: 勾選框與開關

- **WHEN** 逐一切過分頁並打開對話框
- **THEN** 每個勾選框（全選、列勾選）與開關（自動續簽、舊版 ASN 規則的啟用）都有可存取名稱。

### Requirement: 不載入外部資源

防護與憑證頁 MUST NOT 對外部主機發出請求。

#### Scenario: 開啟防護與憑證頁

- **WHEN** 超管已登入，開啟 `/adminPage/protectionCert` 並逐一切過 6 個分頁
- **THEN** 對非本站主機的請求數是 0。

### Requirement: 角色旗標只看本機登入

GET `/adminPage/protectionCert/role` MUST 允許不帶 CSRF header 讀取，依本機登入的帳號回 `superAdmin`，在遠端模式下也不轉發。

#### Scenario: 超管與受限帳號讀取

- **WHEN** 超管與受限帳號分別登入後讀取，不帶 CSRF header
- **THEN** 超管得到 `{success:true, obj:{superAdmin:true}}`；受限帳號得到 `superAdmin:false`。

#### Scenario: 遠端模式下讀取

- **WHEN** session 有 `remote`（遠端模式）時讀取
- **THEN** 不轉發，回本機帳號的角色。

### Requirement: 受限帳號只能看防護與憑證

受限帳號開啟 Vue 版時，系統 MUST 在頁首顯示 `spaStr.readOnly`，不顯示或停用寫入與下載的控制項，並保留所有檢視功能。超管 MUST 看不到這行提示，且控制項都在。

#### Scenario: 頁首提示與檢視功能

- **WHEN** 受限帳號登入，開啟 Vue 版並逐一切過 6 個分頁
- **THEN** 頁首有 `spaStr.readOnly`；表格、搜尋、翻頁、切分頁、「重新驗證全部」、名錄搜尋都能使用。

#### Scenario: IP 資料庫分頁

- **WHEN** 受限帳號開啟 IP 資料庫分頁
- **THEN** 4 顆下載鈕都不顯示，`geoipStr.reverifyAll` 可用。

#### Scenario: 國家存取控制分頁

- **WHEN** 受限帳號開啟國家存取控制分頁
- **THEN** 模式與國家勾選框停用；`geoStr.selectAll`、已選徽章的移除、`commonStr.submit`、`geoStr.clearAll` 不顯示；搜尋與大洲的展開、收合可用。

#### Scenario: 黑名單與白名單分頁

- **WHEN** 受限帳號開啟黑名單或白名單分頁，並按某列的「編輯」
- **THEN** 新增、批量刪除、列勾選框、刪除不顯示；「編輯」開出唯讀對話框，所有欄位停用，不顯示標籤的 ×、批量匯入與提交，只有關閉鈕。

#### Scenario: ASN 分頁

- **WHEN** 受限帳號開啟 ASN 分頁
- **THEN** 防護檔位的 radio 停用；同步名錄、產生候選、加入封鎖意圖（名錄列與手動輸入）、推送、撤銷不顯示；名錄搜尋與翻頁可用。

#### Scenario: 舊版 ASN 規則區

- **WHEN** 受限帳號在有舊版規則時開啟 ASN 分頁，並按某列的「編輯」
- **THEN** 新增、批量刪除、刪除不顯示，啟用開關停用；「編輯」開出唯讀對話框，欄位都停用，只有關閉鈕。

#### Scenario: 憑證分頁

- **WHEN** 受限帳號開啟憑證分頁，並按某列的「編輯」
- **THEN** 新增、批量刪除、列勾選框、申請、續簽、取得 DNS 記錄、下載、複製、刪除不顯示，自動續簽開關停用；搜尋與翻頁可用；「編輯」開出唯讀表單，欄位都停用，機密欄位為空，只有關閉鈕。

#### Scenario: 超管登入

- **WHEN** 超管登入並開啟 Vue 版
- **THEN** 沒有 `spaStr.readOnly` 提示，上列控制項都在。

### Requirement: IP 資料庫表格

IP 資料庫分頁 MUST 顯示恰好 4 列，依序為 `Country`、`City`、`ASN`、`Cloudflare IP`；8 欄表頭依序為 `geoipStr.database`、`geoipStr.buildDate`、`geoipStr.filePath`、`geoipStr.fileSize`、`geoipStr.lastModified`、`geoipStr.updateWay`、`geoipStr.status`、`commonStr.operation`。

#### Scenario: 開啟 IP 資料庫分頁

- **WHEN** 沒有設定 `geoip.fetchTime`，開啟 IP 資料庫分頁
- **THEN** 4 列與 8 欄依序顯示；Cloudflare 列的建置日期為 `--`；更新方式為 `geoipStr.scheduleValue` 代入 `03:00`；每列有一顆 `geoipStr.download` 鈕；工具列有 `geoipStr.reverifyAll` 鈕。

### Requirement: IP 資料庫狀態徽章與原因

每列 MUST 以徽章顯示資料庫檔案的狀態，待確認時在下方逐行顯示原因。

#### Scenario: 檔案不存在

- **WHEN** Country 檔不存在
- **THEN** 該列狀態為灰色的 `geoipStr.notDownloaded`。

#### Scenario: 資料庫損毀

- **WHEN** Country 庫的檔案存在但已損毀
- **THEN** 該列狀態為 `geoipStr.statusWarn`（「待確認」），下方有一行 `· ` 接「無法讀取版本,檔案可能損壞」（依語系）。

#### Scenario: 檔案正常

- **WHEN** 資料庫檔案正常
- **THEN** 該列狀態為 `geoipStr.statusOk`。

### Requirement: 手動下載與更新 Cloudflare

手動下載 MUST 先以 `geoipStr.downloadConfirm` 確認，`{0}` 代入 `country`、`city`、`asn` 或 `Cloudflare`。

#### Scenario: 取消下載

- **WHEN** 按 Country 列的下載，確認框顯示「手動下載 (country) ?」（依語系），按取消
- **THEN** 沒有送出請求。

#### Scenario: 下載成功

- **WHEN** 在 Country 列的確認框按確定，`geoip/download` 回成功
- **THEN** 送出 `db=country`；進行中 5 顆按鈕（4 顆下載鈕與 `geoipStr.reverifyAll`）都停用，並顯示 `geoipStr.downloading`；之後顯示 `geoipStr.downloadSuccess`，約 1 秒後整頁重新載入，網址 hash 為 `#geoip`。

#### Scenario: 下載失敗

- **WHEN** `geoip/download` 回 `success:false, msg:"X<b>1</b>"`
- **THEN** 顯示字面的 `X<b>1</b>`，不重新載入。

#### Scenario: 網路錯誤

- **WHEN** 下載請求發生網路錯誤
- **THEN** 顯示 `geoipStr.downloadFail`。

#### Scenario: 更新 Cloudflare

- **WHEN** 按 Cloudflare 列的下載，確認框顯示「手動下載 (Cloudflare) ?」（依語系），按確定
- **THEN** 送出 `geoip/downloadCloudflare`。

### Requirement: 缺少 geoip2 模組時顯示警告

國家存取控制分頁 MUST 在確定缺少 geoip2 模組時只顯示警告；無法確定時仍提供表單。

#### Scenario: 缺少模組

- **WHEN** `geo/hasGeoIp2` 回 `{success:true,obj:false}`
- **THEN** 分頁顯示 `geoStr.noGeoip`，沒有模式、搜尋、國家清單與按鈕。

#### Scenario: 查詢失敗

- **WHEN** `geo/hasGeoIp2` 回 500
- **THEN** 顯示表單。

### Requirement: 國家清單、模式與已選徽章

國家存取控制分頁 MUST 依全域規則帶入模式與已選國家，並以 6 個大洲分組列出國家，大洲依序為 `geoStr.asia`、`geoStr.europe`、`geoStr.northAmerica`、`geoStr.southAmerica`、`geoStr.oceania`、`geoStr.africa`。

#### Scenario: 已有白名單規則

- **WHEN** 全域規則為白名單 `TW,JP`，開啟分頁
- **THEN** 模式選在 `geoStr.allow`；6 個大洲預設全部收合，展開一個時其他收起；已選徽章依序為 `TW ×`、`JP ×`。

#### Scenario: 移除已選國家

- **WHEN** 已選 `TW`、`JP`，點 `JP ×`
- **THEN** 只剩 `TW ×`，亞洲面板裡 JP 的勾選框取消勾選。

#### Scenario: 沒有規則

- **WHEN** 沒有全域規則，開啟分頁
- **THEN** 模式選在 `geoStr.allow`，已選顯示 `--`。

### Requirement: 大洲全選

每個大洲的標題列 MUST 有獨立的 `geoStr.selectAll` 按鈕，按下時加入該大洲的全部國家，不影響其他大洲的已選國家，也不展開或收合面板。

#### Scenario: 全選亞洲

- **WHEN** 已選 `US`，按亞洲標題列的 `geoStr.selectAll`
- **THEN** 亞洲 51 國全部加入，`US` 仍在；面板的展開狀態不變。

### Requirement: 國家規則提交與清除

`commonStr.submit` MUST 送出 `geo/addOver`，帶 `id`、`mode`、`countries`、`enable`；`geoStr.clearAll` MUST 只清畫面上的已選國家，不送請求。

#### Scenario: 提交規則

- **WHEN** 勾選 `TW`、`JP`，模式選 `geoStr.deny`，按 `commonStr.submit`
- **THEN** 送出 `geo/addOver`：`id` 為目前規則的 id、`mode=1`、`countries=TW,JP`、`enable=true`；送出中提交鈕停用；之後顯示 `geoStr.saved`，GET `geo/detail` 回 `mode:1`、`countries:"TW,JP"`。

#### Scenario: 清除後提交

- **WHEN** 按 `geoStr.clearAll`，再按 `commonStr.submit`
- **THEN** 清除後已選顯示 `--`，沒有送出請求；提交時送出 `countries=`（空字串）。

#### Scenario: 提交時伺服器錯誤

- **WHEN** `geo/addOver` 回 HTTP 500
- **THEN** 顯示錯誤提示。

### Requirement: 名單表格與工具列

黑名單與白名單分頁 MUST 各有 `commonStr.add`、`commonStr.delAll` 與說明 `denyAllowStr.globalNote`；表頭依序為全選、`denyAllowStr.name`、`denyAllowStr.ipCount`、`denyAllowStr.lastFetchAt`、`denyAllowStr.scope`、`commonStr.operation`。

#### Scenario: 黑名單有資料

- **WHEN** 黑名單有一筆 `bl-a`（2 個 IP、`lastFetchAt` 有值），開啟黑名單分頁
- **THEN** 工具列、說明與表頭依序顯示；`bl-a` 列的 IP 數量為 2，上次更新為 `yyyy-MM-dd HH:mm` 格式，生效範圍為 `denyAllowStr.globalScope`，有 `commonStr.edit`、`commonStr.del`。

#### Scenario: 白名單沒有抓取時間

- **WHEN** 白名單有一筆 `wl-a`（沒有 `lastFetchAt`），開啟白名單分頁
- **THEN** `wl-a` 的上次更新為 `denyAllowStr.neverFetched`。

#### Scenario: 沒有資料

- **WHEN** 兩份名單都沒有資料
- **THEN** 兩個分頁都顯示 `commonStr.noData`。

### Requirement: 名單對話框欄位

名單對話框的欄位 MUST 依序為 `denyAllowStr.name`、`denyAllowStr.sourceUrl`（placeholder `denyAllowStr.sourceUrlTip`）、`denyAllowStr.fetchTime`（placeholder `denyAllowStr.fetchTimeTip`）、IP 區塊（標籤 `denyAllowStr.ipTip`、提示 `denyAllowStr.formatHint`）。

#### Scenario: 新增

- **WHEN** 在黑名單分頁按 `commonStr.add`
- **THEN** 對話框標題為 `commonStr.add`，欄位依序顯示；IP 區塊有搜尋框（placeholder `denyAllowStr.searchIp`）、統計、`denyAllowStr.batchImport` 鈕、輸入框（placeholder `denyAllowStr.inputPlaceholder`）；按鈕為 `commonStr.submit`、`commonStr.close`。

#### Scenario: 編輯

- **WHEN** 在有 2 個 IP 的 `bl-a` 列按編輯
- **THEN** 標題為 `commonStr.edit`，名稱、來源 URL、抓取時間、兩個 IP 標籤都帶入。

### Requirement: IP 標籤編輯器

IP 標籤編輯器 MUST 在按 Enter 或逗號時把輸入的內容加成標籤，一次輸入多個時以空白、逗號、分號切開。`all`、IPv4（每段不超過 255，前綴 0 到 32）與寬鬆比對的 IPv6 標為有效，其餘標為無效；重複的 IP 不加入。統計 MUST 顯示 `denyAllowStr.totalIps`，有無效 IP 時加上 `denyAllowStr.invalidIps`，搜尋時加上 `denyAllowStr.matchedCount`。

#### Scenario: 輸入一個 IP

- **WHEN** 在新增對話框輸入 `1.1.1.1` 按 Enter
- **THEN** 出現一個有效標籤。

#### Scenario: 一次輸入多個 IP

- **WHEN** 已有標籤 `1.1.1.1`，輸入 `2.2.2.2,3.3.3.3;4.4.4.4` 按 Enter
- **THEN** 再出現三個有效標籤。

#### Scenario: 輸入無效 IP

- **WHEN** 已有 4 個有效標籤，輸入 `999.1.1.1` 按逗號
- **THEN** 出現一個無效標籤，統計為 `denyAllowStr.totalIps: 5` 加 `denyAllowStr.invalidIps: 1`。

#### Scenario: 貼上多行

- **WHEN** 貼上 `5.5.5.5\n6.6.6.6`（`\n` 為換行）
- **THEN** 自動切成兩個標籤。

#### Scenario: 輸入重複的 IP

- **WHEN** 已有標籤 `1.1.1.1`，再輸入 `1.1.1.1` 按 Enter
- **THEN** 不新增，標籤總數不變。

#### Scenario: 搜尋標籤

- **WHEN** 已有標籤 `1.1.1.1`、`2.2.2.2`、`3.3.3.3`，搜尋 `2.2`
- **THEN** 只顯示 `2.2.2.2`，統計含 `denyAllowStr.matchedCount` 代入 1。

#### Scenario: 移除標籤

- **WHEN** 點標籤 `2.2.2.2` 的 ×
- **THEN** 該標籤移除；× 按鈕的可存取名稱是 `denyAllowStr.removeIp` 代入 `2.2.2.2`。

### Requirement: 批量匯入

IP 標籤編輯器 MUST 支援以文字或檔案批量匯入，跳過已存在的 IP；同時有檔案與文字時只處理檔案。

#### Scenario: 開啟批量匯入

- **WHEN** 按 `denyAllowStr.batchImport`
- **THEN** 對話框標題為 `denyAllowStr.batchImport`，有文字框（placeholder `denyAllowStr.batchPlaceholder`）與檔案欄（接受 `.txt,.csv`，旁註為 `denyAllowStr.importFile` 接 ` (.txt / .csv)`）。

#### Scenario: 以文字匯入

- **WHEN** 已有標籤 `1.1.1.1`，文字框填 `7.7.7.7\n8.8.8.8, 1.1.1.1`（`\n` 為換行）並提交
- **THEN** 加入 `7.7.7.7`、`8.8.8.8` 兩個標籤，顯示 `denyAllowStr.importedCount` 代入 2。

#### Scenario: 同時有檔案與文字

- **WHEN** 選了含 `9.9.9.9` 的檔案又填了文字，提交
- **THEN** 只加入 `9.9.9.9`。

### Requirement: 名單提交的檢查順序

名單對話框提交時 MUST 依序檢查名稱、有沒有 IP 或來源 URL、每日抓取時間格式、有沒有無效 IP，通過才送出 `denyAllow/addOver`。

#### Scenario: 名稱空白

- **WHEN** 名稱空白，按提交
- **THEN** 顯示 `serverStr.noFill`，沒有送出請求。

#### Scenario: 沒有 IP 也沒有來源 URL

- **WHEN** 有名稱、沒有標籤、沒有來源 URL，按提交
- **THEN** 顯示 `denyAllowStr.emptyList`，沒有送出請求。

#### Scenario: 抓取時間格式不合格

- **WHEN** 名稱已填，有 1 個無效 IP，每日抓取時間填 `25:00`，按提交
- **THEN** 抓取時間欄位下方顯示 `denyAllowStr.fetchTimeTip`，沒有無效 IP 的確認框，沒有送出請求。

#### Scenario: 有無效 IP

- **WHEN** 名稱已填，每日抓取時間留空或格式合格，有 1 個無效 IP，按提交
- **THEN** 顯示確認框 `denyAllowStr.invalidWarn` 代入 1，按鈕為 `commonStr.submit`、`commonStr.close`；按 `commonStr.close` 沒有送出請求，按 `commonStr.submit` 才送出。

#### Scenario: 連續按提交

- **WHEN** 連按兩次提交
- **THEN** 送出中提交鈕停用，只送出一次。

#### Scenario: 後端拒絕或 HTTP 錯誤

- **WHEN** 提交後回 `success:false`，或發生 HTTP 錯誤
- **THEN** `success:false` 時顯示字面的 `msg`；HTTP 錯誤時顯示 `commonStr.errorInfo`。

### Requirement: 黑白衝突提示

新增或編輯名單時，若 IP 已存在於另一類名單，系統 MUST 拒絕儲存並顯示衝突的 IP。

#### Scenario: 黑名單新增白名單已有的 IP

- **WHEN** 白名單已有 `10.0.0.1`，在黑名單新增同一 IP 並按提交
- **THEN** 顯示 `denyAllowStr.typeConflict`（`{ips}` 為 `10.0.0.1`），對話框不關閉，黑名單沒有新增。

### Requirement: 刪除與批量刪除

刪除名單前 MUST 以 `commonStr.confirmDel` 確認；批量刪除 MUST 先檢查有沒有勾選。

#### Scenario: 刪除一筆

- **WHEN** 在 `bl-a` 列按 `commonStr.del`，於確認框 `commonStr.confirmDel` 按確定
- **THEN** `bl-a` 消失，仍在黑名單分頁。

#### Scenario: 沒有勾選

- **WHEN** 什麼都沒勾就按 `commonStr.delAll`
- **THEN** 提示 `commonStr.unselected`，沒有確認框。

#### Scenario: 批量刪除兩筆

- **WHEN** 勾兩筆按批量刪除並確定
- **THEN** 送出 `denyAllow/del`，`id` 為兩個 id 以逗號串接，兩筆都消失。

### Requirement: ASN 橫幅與防護檔位

ASN 分頁 MUST 顯示 `asnStr.phase1Banner`；CrowdSec 未設定時顯示 `asnStr.crowdsecRequired`；檔位為 manual 或 strict 時顯示 `asnStr.bulkPushWarn`。防護檔位的 radio 依序為 `asnStr.profileLight`、`asnStr.profileManual`、`asnStr.profileStrict`，並顯示目前檔位的說明。

#### Scenario: light 且 CrowdSec 未設定

- **WHEN** 檔位為 light、CrowdSec 未設定，開啟 ASN 分頁
- **THEN** 顯示 `asnStr.phase1Banner` 與 `asnStr.crowdsecRequired`，不顯示 `asnStr.bulkPushWarn`；light 被選，說明為 `asnStr.profileLightTip`。

#### Scenario: 切到 manual

- **WHEN** 選 manual
- **THEN** 不跳確認，送出 `asn/setProfile`（`profile=manual`），顯示 `asnStr.bulkPushWarn`，說明變成 `asnStr.profileManualTip`。

### Requirement: 切回 light 的確認

從 manual 或 strict 切回 light 時，系統 MUST 先以標題 `asnStr.switchLightTitle`、內容 `asnStr.switchLightMsg` 的確認框詢問既有封鎖的處理方式。

#### Scenario: CrowdSec 已設定

- **WHEN** 檔位為 manual，`asn/profile` 回 `crowdsecConfigured:true`，選 light
- **THEN** 確認框有三個按鈕：`asnStr.switchLightKeep`、`asnStr.switchLightRevoke`、`commonStr.close`。

#### Scenario: 關閉確認框

- **WHEN** 在確認框按 `commonStr.close`
- **THEN** radio 回到 manual，沒有送出請求。

#### Scenario: 立即撤銷

- **WHEN** 在確認框按 `asnStr.switchLightRevoke`
- **THEN** 送出 `profile=light`、`revokeMode=revoke`。

#### Scenario: CrowdSec 未設定

- **WHEN** CrowdSec 未設定，從 manual 選 light
- **THEN** 確認框只有 `asnStr.switchLightKeep` 與 `commonStr.close` 兩個按鈕。

### Requirement: 名錄同步與進度

ASN 分頁 MUST 顯示名錄的同步狀態；同步中每 2 秒以 POST 送一次 `asn/syncStatus`，結束後停止。

#### Scenario: 從未同步

- **WHEN** 名錄從未同步
- **THEN** 狀態文字為 `asnStr.neverSynced`。

#### Scenario: 同步成功

- **WHEN** 按「同步名錄」，`asn/syncMeta` 回成功，`asn/syncStatus` 先回 `{syncing:true,processed:5}`，再回 `{syncing:false,lastSyncAt:<時間>}`
- **THEN** 顯示 `asnStr.syncStarted`；同步中狀態為 `asnStr.syncing` 代入 5，「同步名錄」鈕停用，每 2 秒送一次 `asn/syncStatus`；結束後顯示 `asnStr.syncDone` 與 `asnStr.lastSync`，停止輪詢，名錄重新讀取。

#### Scenario: 同步失敗

- **WHEN** `lastSyncError` 為 `"<b>x</b>"`
- **THEN** 顯示 `asnStr.syncFailed`，錯誤照字面顯示。

### Requirement: 名錄搜尋與分頁

名錄表頭 MUST 依序為 `asnStr.asn`、`asnStr.handle`、`asnStr.description`、`asnStr.country`、`asnStr.category`、`commonStr.operation`，每頁 10 筆，搜尋時回到第 1 頁。

#### Scenario: 第 1 頁

- **WHEN** 名錄有 25 筆，開啟 ASN 分頁
- **THEN** 第 1 頁有 10 筆，頁資訊為 `asnStr.pageInfo` 代入 1、3、25；「上一頁」停用。

#### Scenario: 下一頁

- **WHEN** 在第 1 頁按「下一頁」
- **THEN** 顯示第 2 頁。

#### Scenario: 以國家搜尋

- **WHEN** 國家欄輸入 `tw` 按 Enter
- **THEN** 送出 `countryCode=TW`、`curr=1`。

#### Scenario: 類別選項

- **WHEN** 打開類別下拉
- **THEN** 選項為 `asnStr.allCategories` 與 hosting、isp、business、education_research、government_admin。

### Requirement: 封鎖意圖

ASN 分頁 MUST 只在檔位為 manual 或 strict 時允許加入封鎖意圖，並以 `/^\d+$/` 檢查手動輸入的 ASN。推送 MUST 只在檔位為 manual 或 strict 且 CrowdSec 已設定時可用。

#### Scenario: light 檔位

- **WHEN** 檔位為 light
- **THEN** 名錄每列的「加入封鎖意圖」鈕與意圖標題列的 `asnStr.addIntent` 鈕都停用。

#### Scenario: 輸入無效的 ASN

- **WHEN** 檔位為 manual，按 `asnStr.addIntent` 輸入 `AS1`
- **THEN** 提示 `asnStr.invalidAsn`。

#### Scenario: 加入意圖

- **WHEN** 檔位為 manual，按 `asnStr.addIntent` 輸入 `13335`，時長保持 `24h`
- **THEN** 送出 `asn/addIntent`（`asn=13335`、`duration=24h`、`note=`），意圖表多一列，狀態為 `pending`，最後推送為 `--`。

#### Scenario: CrowdSec 未設定

- **WHEN** CrowdSec 未設定
- **THEN** 推送停用；撤銷只在該列推送過（狀態為 `active`、`failed`，或 `pending` 且 `lastPushAt` 有值）時停用，從沒開始推送的 `pending` 與 `candidate` 仍可撤銷。

#### Scenario: 推送

- **WHEN** 檔位為 manual、CrowdSec 已設定，按某列的推送
- **THEN** 送出中該按鈕停用。

#### Scenario: 撤銷

- **WHEN** CrowdSec 已設定，按某列的撤銷
- **THEN** 先以 `commonStr.confirmDel` 確認，再送出 `asn/revokeIntent`（`id`）。

### Requirement: 依類別產生候選

ASN 分頁 MUST 只在檔位為 strict 時顯示 `asnStr.suggestHosting`，按下後先以 `asnStr.suggestConfirm` 確認。

#### Scenario: 按鈕顯示條件

- **WHEN** 檔位分別為 strict 與 manual
- **THEN** strict 時顯示 `asnStr.suggestHosting`，manual 時不顯示。

#### Scenario: 產生候選

- **WHEN** 檔位為 strict，按 `asnStr.suggestHosting` 並在 `asnStr.suggestConfirm` 確認框按確定，後端回 `{added:3,capped:true}`
- **THEN** 送出 `asn/suggestCandidates`（`category=hosting`），顯示 `asnStr.suggestAdded` 代入 3，後面接 `asnStr.suggestCapped`。

### Requirement: 資料來源連結

ASN 分頁底部 MUST 在 `asnStr.sources` 後顯示 4 個連結。

#### Scenario: 開啟 ASN 分頁

- **WHEN** 開啟 ASN 分頁
- **THEN** 連結文字依序為 `asnStr.sourceLens`、`asnStr.sourceMeta`、`asnStr.sourceBlocks`、`asnStr.sourceTools`，href 依序等於 `pageData` 的 `asnSourceUrls` 的 `lens`、`meta`、`blocks`、`tools`，都有 `target="_blank"` 與 `rel="noopener noreferrer"`。

### Requirement: 舊版 ASN 規則區

ASN 分頁 MUST 在 `asn/list` 有資料時顯示可展開的 `asnStr.legacyTitle` 區塊；為空時，超管仍看到這個區塊，內有 `commonStr.add` 與 0 列的表格，受限帳號不顯示區塊。

#### Scenario: 超管沒有舊版規則

- **WHEN** 超管已登入、`asn/list` 為空，開 ASN 分頁，在 `asnStr.legacyTitle` 區塊按 `commonStr.add`，填合格的 ASN 並提交
- **THEN** 新增前區塊內有 `commonStr.add` 與 0 列的表格；提交後 `asn/list` 的筆數由 0 變 1，區塊的表格有 1 列。

#### Scenario: 受限帳號沒有舊版規則

- **WHEN** 受限帳號已登入、`asn/list` 為空，開 ASN 分頁
- **THEN** 不顯示 `asnStr.legacyTitle` 區塊。

#### Scenario: 有舊版規則

- **WHEN** 有一筆舊版規則
- **THEN** 顯示可展開的 `asnStr.legacyTitle` 區塊，內有 `commonStr.add`、`commonStr.delAll` 與表格，欄位為全選、`asnStr.asn`、`asnStr.orgName`、`asnStr.enable`、`commonStr.operation`。

#### Scenario: 編輯規則

- **WHEN** 按某列的編輯，ASN 填 `x` 並提交
- **THEN** 對話框標題為 `asnStr.editTitle`，提示 `asnStr.invalidAsn`。

#### Scenario: 切換啟用

- **WHEN** 切換某列的啟用開關
- **THEN** 送出 `asn/setEnable`。

#### Scenario: 沒有勾選就批量刪除

- **WHEN** 沒有勾選就按批量刪除
- **THEN** 提示 `commonStr.unselected`。

### Requirement: 憑證工具列、表格與分頁

憑證分頁 MUST 有 `certStr.add`、`commonStr.delAll`、關鍵字框、`commonStr.search` 與說明 `certStr.tips`；表頭依序為全選、`certStr.domain`、`certStr.getWay`、`certStr.dnsProvider`、`certStr.signTime`、`certStr.certPath`、`certStr.isAuto`、`commonStr.operation`；列表可翻頁看到全部憑證。

#### Scenario: 翻到第 2 頁

- **WHEN** 資料庫有 12 筆憑證，開啟憑證分頁並翻到第 2 頁
- **THEN** 工具列與表頭依序顯示，第 2 頁顯示第 11、12 筆。

#### Scenario: 搜尋

- **WHEN** 在第 2 頁輸入其中一筆網域，按 `commonStr.search`
- **THEN** 回到第 1 頁，只剩符合的憑證，網址 hash 仍為 `#cert`。

#### Scenario: 沒有資料

- **WHEN** 沒有憑證可顯示
- **THEN** 顯示 `commonStr.noData`。

### Requirement: 憑證列的顯示與操作條件

憑證列 MUST 依 `type`、`pem`、`key` 決定顯示與操作：`type` 為 0 或 2 時，網域後加上 `(<encryption>)`，並有自動續簽開關；`type` 為 0 或 2 且 `pem` 為空時有 `commonStr.apply`，`pem` 有值時有 `certStr.renew`；`type` 為 2 時有 `certStr.hostRecords`；`pem` 與 `key` 都有值時有 `certStr.download`；`commonStr.edit`、`commonStr.clone`、`commonStr.del` 每列都有。只有 `type` 為 0 時顯示 DNS 服務商。

#### Scenario: 尚未申請的 DNS 服務商憑證

- **WHEN** 憑證為 `type=0`、`dnsType=cf`、`encryption=RSA`、`pem` 為空、`autoRenew=1`
- **THEN** 網域欄為 `<網域>(RSA)`；取得方式為 `certStr.byApply`；DNS 服務商為「Cloudflare Global」；自動續簽開關為開；操作有 `commonStr.apply`、`commonStr.edit`、`commonStr.clone`、`commonStr.del`，沒有 `certStr.renew`、`certStr.download`、`certStr.hostRecords`。

#### Scenario: 已簽發的 DNS 驗證憑證

- **WHEN** 憑證為 `type=2`，有 `pem` 與 `key`
- **THEN** 操作有 `certStr.hostRecords`、`certStr.renew`、`certStr.download`，沒有 `commonStr.apply`；DNS 服務商欄空白。

#### Scenario: 手動上傳的憑證

- **WHEN** 憑證為 `type=1`
- **THEN** 取得方式為 `certStr.manualUp`，沒有自動續簽開關。

#### Scenario: 簽發與到期時間

- **WHEN** 憑證為 `type=0` 且有 `makeTime`
- **THEN** 簽發欄有兩行，到期時間為簽發時間加 90 天。

#### Scenario: 憑證路徑

- **WHEN** 憑證有 `pem` 與 `key`
- **THEN** 路徑欄為 `pem: <pem>` 與 `key: <key>` 兩行，路徑照字面顯示。

### Requirement: 憑證表單三種取得方式

憑證表單 MUST 依取得方式顯示對應欄位，取得方式預設為 `certStr.byDns (certStr.recommend)`。

#### Scenario: 開啟新增表單

- **WHEN** 按 `certStr.add`
- **THEN** 標題為 `certStr.add`；網域的 placeholder 為 `certStr.support`；取得方式為 `certStr.byDns (certStr.recommend)`，該方式只顯示加密方式，預設 RSA。

#### Scenario: 切到 DNS 服務商申請

- **WHEN** 取得方式切到 `certStr.byApply`
- **THEN** 顯示 DNS 服務商下拉，共 9 項，依序為 ali、dp、tencent、cf、cfToken、gd、hw、aws、ipv64，並顯示 ali 的 `Ali_Key`、`Ali_Secret`。

#### Scenario: 逐一切換 9 家 DNS 服務商

- **WHEN** 在 DNS 服務商下拉逐一選擇
- **THEN** 只顯示該服務商的欄位，如下表。

| 服務商 | 欄位 |
| -- | -- |
| ali | `Ali_Key`、`Ali_Secret` |
| dp | `DP_Id`、`DP_Key` |
| tencent | `Tencent_SecretId`、`Tencent_SecretKey` |
| cf | `CF_Email`、`CF_Key` |
| cfToken | `CF_Token`、`CF_Account_ID`、`CF_Zone_ID` |
| gd | `GD_Key`、`GD_Secret` |
| hw | `HW_Username`、`HW_Password`、`HW_DomainName` |
| aws | `aws_access_key_id`、`aws_secret_access_key` |
| ipv64 | `IPv64_Token` |

#### Scenario: 切到手動上傳

- **WHEN** 取得方式切到 `certStr.manualUp`
- **THEN** 加密方式隱藏，顯示 pem 與 key 的上傳與選擇、簽發時間、到期時間。

### Requirement: 憑證機密欄位不顯示明文

憑證表單 MUST 在開啟時讓 17 個機密欄位都是空的；已設定的欄位以 placeholder `certStr.secretSet` 表示。`Ali_Secret`、`DP_Key`、`Tencent_SecretKey`、`CF_Key`、`CF_Token`、`GD_Secret`、`HW_Password`、`aws_secret_access_key`、`IPv64_Token` 這 9 個輸入框 MUST 是 `type="password"`、`autocomplete="new-password"`。

#### Scenario: 編輯已設定金鑰的憑證

- **WHEN** 資料庫有 `dnsType=ali`、兩個金鑰都有值的憑證，按該列的 `commonStr.edit`
- **THEN** `Ali_Secret` 框的 `type` 是 `password`、`autocomplete` 是 `new-password`、值為空、placeholder 為 `certStr.secretSet`；`Ali_Key` 的值為空、placeholder 為 `certStr.secretSet`。

#### Scenario: 編輯後改為新增

- **WHEN** 關閉編輯表單後按 `certStr.add`
- **THEN** 機密欄位的 placeholder 為空，只有 `HW_Username`、`HW_DomainName` 的 placeholder 為 `hw_xxxxxxxxxxxxxxx_xx`。

#### Scenario: 回應不含金鑰

- **WHEN** 在本頁瀏覽、編輯與新增憑證
- **THEN** 本頁所有請求的回應都不含金鑰原值。

### Requirement: 憑證必填看旗標

憑證表單 MUST 只在必填的機密欄位為空且尚未設定時視為缺漏。

#### Scenario: 已設定的金鑰留空

- **WHEN** 編輯已設定阿里雲金鑰的憑證，兩格留空送出
- **THEN** 沒有 `commonStr.IncompleteEntry` 提示，請求成功。

#### Scenario: 切到未設定的服務商

- **WHEN** 編輯已設定阿里雲金鑰的憑證，切到未設定的 GoDaddy，兩格留空送出
- **THEN** 提示 `commonStr.IncompleteEntry`，沒有送出請求。

#### Scenario: 新增騰訊雲憑證

- **WHEN** 新增時選 `tencent`，兩格留空送出
- **THEN** 提示 `commonStr.IncompleteEntry`。

#### Scenario: 網域空白

- **WHEN** 新增時網域空白送出
- **THEN** 提示 `certStr.error1`。

### Requirement: 憑證複製

複製憑證 MUST 送出整份表單加 `cloneFrom`（來源憑證的 id），`id` 與機密欄位為空；來源只以 id 傳給後端，空白的機密欄位由後端從來源帶入，金鑰不經過瀏覽器。

#### Scenario: 複製阿里雲憑證

- **WHEN** 來源為 `dnsType=ali`、兩個金鑰有值，按 `commonStr.clone`，在 `serverStr.confirmClone` 確認框按確定，把網域改成 `clone.example.com` 送出
- **THEN** 對話框標題為 `certStr.edit`，機密欄位為空，網域可改；送出時表單其餘欄位照送，`cloneFrom` 為來源 id，`id` 與機密欄位為空；新紀錄的 `cert/detail` 的 `aliKeySet`、`aliSecretSet` 為 true；請求與回應都不含來源金鑰原值。

### Requirement: 手動上傳與選擇檔案

取得方式為 `certStr.manualUp` 時，pem 與 key MUST 各自可以上傳檔案或選擇伺服器上已有的檔案。

#### Scenario: 上傳 pem 並選擇 key

- **WHEN** 上傳 pem，`main/upload` 回票證路徑；key 以「選擇已有檔案」選 `/tmp/x.key`，再送出
- **THEN** pem 顯示檔名，key 顯示完整路徑 `/tmp/x.key`；送出的 `pem` 為票證路徑、`key` 為 `/tmp/x.key`。

#### Scenario: 檔名含標記

- **WHEN** 上傳的檔名為 `<img src=x onerror=alert(1)>.pem`
- **THEN** 檔名照字面顯示。

#### Scenario: 上傳被拒

- **WHEN** `main/upload` 回 `success:false`
- **THEN** 顯示 `commonStr.errorInfo`。

### Requirement: 申請與續簽

申請 MUST 先以 `certStr.confirm1` 確認，續簽 MUST 先以 `certStr.confirm2` 確認；等待中全部申請與續簽鈕停用並顯示載入中。

#### Scenario: 申請成功

- **WHEN** 在 `type=2`、沒有 pem 的列按 `commonStr.apply`，於 `certStr.confirm1` 確認框按確定，`cert/apply` 延遲 2 秒後回成功
- **THEN** 送出 `id`、`type=issue`；等待中全部申請與續簽鈕停用、顯示載入中；之後以對話框顯示 `certStr.applySuccess`，按確定後列表重新讀取，網址 hash 仍為 `#cert`。

#### Scenario: 續簽成功

- **WHEN** 按 `certStr.renew`，於 `certStr.confirm2` 確認框按確定，後端回成功
- **THEN** 送出 `type=renew`，顯示 `certStr.renewSuccess`。

#### Scenario: 申請或續簽失敗

- **WHEN** `cert/apply` 回 `success:false, msg:"<b>fail</b>"`
- **THEN** 以純文字顯示 `<b>fail</b>`。

### Requirement: 取得 DNS 記錄

取得 DNS 記錄 MUST 先以 `certStr.hostRecords` 確認，再以對話框照字面顯示後端回傳的記錄。

#### Scenario: 顯示 DNS 記錄

- **WHEN** 在 `type=2` 的列按 `certStr.hostRecords`，於文字為 `certStr.hostRecords` 的確認框按確定，`cert/getTxtValue` 回 `[{domain:"_acme-challenge.a.com",type:"CNAME",value:"<i>x</i>.auth"}]`
- **THEN** 對話框標題為 `certStr.hostRecords`，說明為 `certStr.dnsDescr`，表頭為 `certStr.records`、`certStr.recordsType`、`certStr.recordsValue`，有一列三欄，`value` 照字面顯示。

### Requirement: 憑證下載、自動續簽與刪除

憑證列 MUST 提供下載、自動續簽開關與刪除；刪除前以 `commonStr.confirmDel` 確認。

#### Scenario: 下載

- **WHEN** 在有 pem 與 key 的列按 `certStr.download`
- **THEN** 開啟 `cert/download?id=<id>`。

#### Scenario: 切換自動續簽

- **WHEN** 把開啟中的自動續簽開關切為關
- **THEN** 送出 `cert/setAutoRenew`（`id`、`autoRenew=0`）。

#### Scenario: 切換自動續簽失敗

- **WHEN** `cert/setAutoRenew` 回 `success:false`
- **THEN** 開關回到原狀態並顯示錯誤。

#### Scenario: 刪除

- **WHEN** 按刪除並在 `commonStr.confirmDel` 確認框按確定
- **THEN** 該列消失，網址 hash 仍為 `#cert`。

#### Scenario: 沒有勾選就批量刪除

- **WHEN** 沒有勾選就按批量刪除
- **THEN** 提示 `commonStr.unselected`，沒有確認框。

### Requirement: 後端與使用者資料照字面顯示

Vue 版 MUST 以純文字顯示後端回傳與使用者輸入的資料，不執行也不渲染其中的 HTML。

#### Scenario: 資料含 HTML 標記

- **WHEN** 有一份名單的名稱為 `<img src=x onerror=window.__x=1>`、另一份白名單有含 `"<b>"` 的 IP、有一筆網域合法但 pem 路徑含 `<i>` 的憑證，切過 6 個分頁並觸發一次黑白衝突訊息
- **THEN** 畫面照字面顯示這些字串，`window.__x` 仍為 undefined，頁面沒有因此渲染出 `<b>`、`<i>`、`<img>` 元素。

### Requirement: 舊頁照字面顯示資料

`/adminPage/protectionCert?legacy=1`、`/adminPage/denyAllow`、`/adminPage/cert` MUST 照字面顯示名單名稱、國家代碼、憑證路徑、憑證 id、搜尋關鍵字與 DNS 記錄，不執行其中的 HTML 或 JavaScript。「沒有執行」＝操作後 `window.__x` 仍是 undefined。

#### Scenario: 資料含可執行的標記

- **WHEN** 名單名稱、資料庫裡國家規則的 countries、手動憑證的 pem 路徑都是 `<img src=x onerror=window.__x=1>`，在 `/adminPage/protectionCert?legacy=1`、`/adminPage/denyAllow`、`/adminPage/cert` 切過相關分頁，並打開已選國家與 DNS 記錄
- **THEN** 字串照字面顯示，`window.__x` 仍為 undefined。

#### Scenario: 搜尋關鍵字含可執行的標記

- **WHEN** 開啟 `/adminPage/protectionCert?legacy=1&certKeywords=<img src=x onerror=window.__x=1>`
- **THEN** 關鍵字照字面顯示，`window.__x` 仍為 undefined。

#### Scenario: 憑證 id 跳出屬性

- **WHEN** 網域 `i4-attr.example.com`、id 是 `f">` 接 `<img src=x onerror=window.__x=1>`，開舊防護與憑證頁的憑證分頁、再開 `/adminPage/cert`
- **THEN** 兩頁都沒有執行；這一列勾選框的 `value` 等於那個 id。

#### Scenario: 憑證 id 跳出 JavaScript 字串

- **WHEN** 網域 `i4-js.example.com`、id 是 `f');window.__x=1;('`，兩頁各按這一列的編輯
- **THEN** 沒有執行；對話框顯示，隱藏 id 等於那個 id 原樣，`#domain` 是 `i4-js.example.com`；沒開或開錯都不通過。

### Requirement: 舊獨立頁網址轉到防護與憑證頁

GET 或帶有效 `_csrf` 的 POST `/adminPage/cert` 與 `/adminPage/denyAllow`（已切到遠端節點時由主控端轉址、不轉發給節點）MUST 回 302 到 `/adminPage/protectionCert`，不帶 hash、不自動開對話框；這兩個前綴下的資料端點（例如 `/adminPage/cert/download`）不變。

#### Scenario: 舊獨立頁網址轉址

- **WHEN** 超管已登入，不跟隨轉址，分別 GET `/adminPage/cert`、`/adminPage/denyAllow`
- **THEN** 都回 302，`Location` 的路徑是 `/adminPage/protectionCert`，不含 `#`。

#### Scenario: 資料端點不轉址

- **WHEN** 超管已登入，請求這兩個前綴下的資料端點（例如 `/adminPage/cert/download`）
- **THEN** 不轉址到 `/adminPage/protectionCert`，照資料端點原本的行為回應。

### Requirement: 分頁在操作後不跳回第 1 個

Vue 版 MUST 在新增、提交、加入、刪除與搜尋後停在原分頁，不整頁重新載入。

#### Scenario: 在各分頁操作

- **WHEN** 在黑名單分頁新增一筆、在國家存取控制分頁提交、在 ASN 分頁加入意圖、在憑證分頁刪除一筆並搜尋
- **THEN** 每次操作後仍停在原分頁，網址 hash 不變，沒有整頁重新載入。

### Requirement: 重新驗證全部以回應更新表格

`geoipStr.reverifyAll` MUST 讀取 GET `geoip/versions`，以回應更新表格，不整頁重新載入。

#### Scenario: 重新驗證成功

- **WHEN** 按 `geoipStr.reverifyAll`
- **THEN** 顯示 `geoipStr.reverifying`，送出 GET `geoip/versions`，表格依回應更新，沒有整頁重新載入。

#### Scenario: 重新驗證失敗

- **WHEN** `geoip/versions` 回 500
- **THEN** 顯示 `commonStr.errorInfo`。

### Requirement: 國名依介面語言顯示

國家清單 MUST 以「代碼加上介面語言的國名」顯示每個國家。

#### Scenario: 三種介面語言

- **WHEN** 介面語言分別為英文、繁中、簡中，查看國家清單裡的 TW
- **THEN** 英文為 `TW Taiwan`；繁中為 `TW 台灣`；簡中為 `createCountryLabel('zh')('TW')` 的結果，國名取自 `Intl.DisplayNames('zh-CN')`。

### Requirement: 搜尋國家時展開有結果的大洲

搜尋國家時，系統 MUST 展開所有有符合國家的大洲，並隱藏沒有符合的大洲。

#### Scenario: 只有一個大洲符合

- **WHEN** 搜尋 `japan`
- **THEN** 只有亞洲顯示而且展開，裡面只有 JP。

#### Scenario: 多個大洲符合

- **WHEN** 搜尋 `a`
- **THEN** 每個有符合國家的大洲都展開。

#### Scenario: 清空搜尋

- **WHEN** 清空搜尋字
- **THEN** 6 個大洲全部顯示、全部收合，一次只能展開一個。

### Requirement: 國家分頁的讀取錯誤有提示

國家清單讀不到時，國家存取控制分頁 MUST 顯示 `commonStr.errorInfo` 與重新載入鈕。

#### Scenario: 國家清單讀取失敗

- **WHEN** `geo/countries` 回 `{success:true,obj:null}` 或 500
- **THEN** 分頁顯示 `commonStr.errorInfo` 與重新載入鈕，沒有 JavaScript 例外。

### Requirement: 每日抓取時間補零

名單對話框送出時 MUST 把合法的每日抓取時間補成兩位數的 `HH:mm`，不合法的時間不送出。

#### Scenario: 一位數的小時

- **WHEN** 抓取時間填 `3:00` 送出
- **THEN** 送出的 `fetchTime` 為 `03:00`，`denyAllow/detail` 讀回 `03:00`。

#### Scenario: 不合法的時間

- **WHEN** 名稱與 IP 都已填，抓取時間填 `25:00` 並提交
- **THEN** 不送出，欄位下方顯示 `denyAllowStr.fetchTimeTip`。

#### Scenario: 留空

- **WHEN** 抓取時間留空送出
- **THEN** 送出空字串。

### Requirement: 還沒按 Enter 的 IP 一併送出

名單對話框提交時 MUST 先把 IP 輸入框裡還沒加入的內容加成標籤，再一併送出。

#### Scenario: 直接提交輸入框的內容

- **WHEN** 在 IP 輸入框打 `1.2.3.4`，不按 Enter 直接按提交
- **THEN** 送出的 `ip` 含 `1.2.3.4`。

### Requirement: 批量刪除先檢查勾選

批量刪除 MUST 先檢查有沒有勾選，再顯示確認框。

#### Scenario: 什麼都沒勾

- **WHEN** 分別在黑名單、白名單、憑證、舊版 ASN 規則區，什麼都沒勾就按批量刪除
- **THEN** 提示 `commonStr.unselected`，沒有確認框。

### Requirement: 手動上傳要同時有 pem 與 key

取得方式為 `certStr.manualUp` 時，表單 MUST 要求 pem 與 key 都有值且不相同，才送出請求。

#### Scenario: 只有 pem

- **WHEN** 只選 pem 送出
- **THEN** 提示 `commonStr.IncompleteEntry`，沒有送出請求。

#### Scenario: 兩個都空

- **WHEN** pem 與 key 都空，送出
- **THEN** 提示 `commonStr.IncompleteEntry`。

#### Scenario: 兩個相同

- **WHEN** pem 與 key 選同一路徑，送出
- **THEN** 提示 `certStr.error5`。

### Requirement: 換了 pem 就重讀到期日

編輯手動憑證時，只要以上傳或選檔換了 pem，表單 MUST 清空簽發與到期時間，由後端從新檔讀取。

#### Scenario: 上傳到期日不同的憑證

- **WHEN** 編輯手動憑證，上傳新的 pem 與 key（到期日與原本的不同）並送出
- **THEN** 換檔後簽發與到期欄位被清空；送出後 `cert/detail` 的 `endTime` 為新檔 X.509 的 `notAfter`。

### Requirement: 送出失敗後再送時間正確

憑證表單每次送出 MUST 把有填的簽發與到期時間換算成毫秒數字，沒填的送空字串；送出失敗後再送也一樣。

#### Scenario: 網域重複後改網域再送

- **WHEN** 取得方式為 `certStr.manualUp`，填了簽發與到期時間，第一次送出因網域與既有的重複而回 `certStr.nameRepetition`，改網域再送
- **THEN** 第二次送出的 `makeTime`、`endTime` 為換算後的毫秒數字，不是 `NaN`。

#### Scenario: 時間沒填

- **WHEN** 取得方式為 `certStr.manualUp`，簽發與到期時間沒填，送出
- **THEN** 送出的 `makeTime`、`endTime` 為空字串。

### Requirement: 騰訊雲金鑰必填

新增憑證選 `tencent` 時，表單 MUST 要求 `Tencent_SecretId` 與 `Tencent_SecretKey` 都有值。

#### Scenario: 騰訊雲金鑰留空

- **WHEN** 新增憑證，取得方式為 `certStr.byApply`，服務商為 `tencent`，兩格留空送出
- **THEN** 提示 `commonStr.IncompleteEntry`，沒有送出請求。

### Requirement: 開關失敗回到原狀態

憑證的自動續簽開關與舊版 ASN 規則的啟用開關，MUST 在儲存失敗時回到切換前的狀態。

#### Scenario: 後端拒絕切換

- **WHEN** `cert/setAutoRenew` 或 `asn/setEnable` 回 `success:false`
- **THEN** 對應的開關回到切換前，並顯示 `msg`。

### Requirement: 上傳失敗有提示

憑證檔上傳失敗時，表單 MUST 顯示 `commonStr.errorInfo`。

#### Scenario: 上傳端點回 500

- **WHEN** `main/upload` 回 500
- **THEN** 顯示 `commonStr.errorInfo`。

### Requirement: 沒有 pem 的憑證可以編輯

系統 MUST 讓 `pem` 或 `key` 為空（null、缺欄、空字串）的憑證能開編輯表單，開出的是那一筆；取得方式為手動上傳（`type=1`）時，一邊缺值，另一邊的檔名照常顯示；`cert/detail` 回 `obj:null` 時顯示 `commonStr.errorInfo`。

#### Scenario: 編輯沒有 pem 的憑證

- **WHEN** 有一筆經 `/api/cert/addOver` 建立、不帶 pem 的 `type=0` 憑證，按編輯
- **THEN** 對話框正常開啟，pem 與 key 的顯示為空。

#### Scenario: 讀不到憑證

- **WHEN** 按編輯，`cert/detail` 回 `obj:null`
- **THEN** 顯示 `commonStr.errorInfo`。

#### Scenario: 缺一欄或兩欄空字串的憑證

- **WHEN** 只缺 key、只缺 pem、兩欄空字串的 `type=0` 憑證各一筆，在憑證分頁逐筆按編輯
- **THEN** 三次對話框都開啟，網域欄的值是該筆網域，沒有 `commonStr.errorInfo` 提示。

#### Scenario: 手動上傳的憑證只缺 key

- **WHEN** 一筆 `type=1`、只缺 key 的憑證，在憑證分頁按編輯
- **THEN** 對話框開啟，網域欄的值是該筆網域，沒有 `commonStr.errorInfo` 提示；`.pem-path` 的文字是它的 pem 檔名，`.key-path` 是空的。

### Requirement: 寫入與下載限超管

`/adminPage/` 下的 IP 資料庫、國家規則、黑白名單、ASN 與憑證的寫入與下載端點 MUST 只允許超管使用。有登入 session 時以 session 的帳號判斷，沒有 session 時以 `creditKey` 對應的帳號判斷。被擋下時回 `success:false`、`status:"401"`、`msg` 為 `loginStr.notPermission`，不執行該端點。

#### Scenario: 受限帳號送寫入或下載請求

- **WHEN** 受限帳號以登入的 session，對下表每個端點送出合法請求
- **THEN** 回 `success:false`、`msg` 為 `loginStr.notPermission`；資料庫、設定檔、下載內容都沒有產生。

| 類別 | `/adminPage/` 下限超管的端點 |
| -- | -- |
| IP 資料庫 | `geoip/download`、`geoip/downloadCloudflare` |
| 國家規則 | `geo/addOver`、`geo/del` |
| 黑白名單 | `denyAllow/addOver`、`denyAllow/del` |
| ASN | `asn/setProfile`、`asn/syncMeta`、`asn/addIntent`、`asn/pushIntent`、`asn/revokeIntent`、`asn/suggestCandidates`、`asn/addOver`、`asn/del`、`asn/setEnable` |
| 憑證 | `cert/addOver`、`cert/del`、`cert/setAutoRenew`、`cert/apply`、`cert/getTxtValue`、`cert/download` |

#### Scenario: 超管送同一批請求

- **WHEN** 超管以登入的 session，對同樣的端點送出合法請求
- **THEN** 正常處理。

#### Scenario: 受限帳號讀取

- **WHEN** 受限帳號讀取 `protectionCert/pageData`、`protectionCert/certPage`、`protectionCert/role`、`geoip/versions`、`geo/list`、`geo/detail`、`geo/hasGeoIp2`、`geo/countries`、`denyAllow/detail`、`asn/list`、`asn/catalog`、`asn/syncStatus`、`asn/profile`、`asn/intents`、`cert/detail`
- **THEN** 正常回 `success:true`。

#### Scenario: 遠端模式

- **WHEN** 遠端模式下，受限帳號送 `geo/addOver`，不論有沒有另帶超管的 `creditKey`
- **THEN** 主控端直接回 `loginStr.notPermission`，沒有轉發。

#### Scenario: 沒有 session 只帶 creditKey

- **WHEN** 不帶 session，分別帶受限帳號與超管的 `creditKey` 送出請求
- **THEN** 受限帳號的 `creditKey` 被擋；超管的 `creditKey` 正常處理。

### Requirement: API 的寫入與下載限超管的 token

`/api/denyAllow/insertOrUpdate`、`/api/denyAllow/del`、`/api/cert/addOver`、`/api/cert/getTxtValue`、`/api/cert/setAutoRenew`、`/api/cert/del`、`/api/cert/apply`、`/api/cert/download` MUST 只接受超管的 token。

#### Scenario: 受限帳號的 token 寫入或下載

- **WHEN** 受限帳號開了 API，帶它的 token 呼叫上列端點
- **THEN** 回 `loginStr.notPermission`，沒有寫入。

#### Scenario: 受限帳號的 token 讀取

- **WHEN** 帶受限帳號的 token 呼叫 `/api/cert/getPage`、`/api/denyAllow/getList`
- **THEN** 正常回應。

#### Scenario: 超管的 token

- **WHEN** 帶超管的 token 呼叫上列端點
- **THEN** 正常處理。

### Requirement: 國家規則只接受合法的國家代碼

`geo/addOver` MUST 只從請求取 `id`、`mode`、`countries`、`enable`。`countries` 以逗號分隔，每個代碼都要是兩個大寫英文字母，而且在系統的國家清單裡，空字串也接受；`mode` 只能是 `0` 或 `1`。不合格時回 `success:false`，不寫資料庫。

#### Scenario: 含不合格的代碼

- **WHEN** 超管 POST `geo/addOver`，`countries=TW,xx,A;}`
- **THEN** 回 `success:false`，`msg` 為 `geoStr.invalidCountries`，`{0}` 為 `xx,A;}`；資料庫不變。

#### Scenario: 合法或空的代碼

- **WHEN** 超管分別以 `countries=TW,JP` 與 `countries=` 送出
- **THEN** 兩次都成功；後者存下的規則 countries 為空。

#### Scenario: 不合法的 mode

- **WHEN** 超管以 `mode=2` 送出
- **THEN** 回 `success:false`，資料庫不變。

#### Scenario: 請求帶 serverId

- **WHEN** 新增規則時帶 `serverId=abc`；另外編輯一筆 `serverId=s1` 的規則時帶 `serverId=abc`
- **THEN** 新增的規則 `serverId` 為空；編輯的規則 `serverId` 仍是 `s1`。

### Requirement: 產生 nginx 設定時略過不合格的國家代碼

產生 `geo_http.conf` 與 IP 查詢判斷國家時，系統 MUST 用同一套規則讀取資料庫裡既有的國家代碼：countries 以逗號切開，每段去掉前後空白，空的段落不算；剛好兩個 ASCII 英文字母的才合格，不必在系統的國家清單裡；合格的 MUST 轉成大寫，同一個 map 內重複的只輸出一次；其他的略過，合格的代碼正常輸出。全域與站台規則、封鎖（`mode=1`）與允許（`mode=0`）模式都 MUST 套用這套規則。讀取時 MUST NOT 修改資料庫裡的值。

#### Scenario: 資料庫有不合格的代碼

- **WHEN** 資料庫裡全域規則 `enable=true`、countries 是 `tw, PR ,TW,tw,<img>,A;},TWN`，產生 `geo_http.conf`
- **THEN** 封鎖模式（`mode=1`）的國家 map 恰有 `default 0;`、`TW 1;`、`PR 1;` 三行；允許模式（`mode=0`）恰有 `default 1;`、`TW 0;`、`PR 0;` 三行。檔案不含 `<img>`、`;}`，資料庫的值不變。

#### Scenario: 同時有站台規則

- **WHEN** 除了上一個情境的全域規則，另有站台規則 `serverId=s1`、`mode=1`、`enable=true`，countries 是 `jp,JP,tw`，產生 `geo_http.conf`
- **THEN** 站台的 map 恰有 `default 0;`、`JP 1;`、`TW 1;` 三行，全域的 map 與上一個情境相同。

#### Scenario: 沒有合格的代碼

- **WHEN** countries 是 `<img>,A;}`，產生 `geo_http.conf`
- **THEN** 國家 map 只有 default 一行：封鎖模式是 `default 0;`（全部放行），允許模式是 `default 1;`（全部封鎖）。

#### Scenario: IP 查詢與產生的 map 一致

- **WHEN** 在上面三個情境的資料下，以國家是 `TW`、`PR`、`JP` 的 IP 各做一次 IP 查詢
- **THEN** 每個站台的國家判定（封鎖或放行）都與該站台套用的 map 結果相同。

#### Scenario: nginx 載入產生的設定

- **WHEN** 把第一個情境產生的設定交給有 geoip2 模組的 nginx，並以不在白名單的 IP 送請求
- **THEN** `nginx -t` exit 0；封鎖模式下 `TW`、`PR` 回 403，`JP` 不是 403；允許模式下 `TW`、`PR` 不是 403，`JP` 回 403。

### Requirement: GeoIP 手動下載與排程不同時進行

手動下載與排程下載 MUST 共用 `geoipDownloading` 鎖，同一時間只有一個下載在進行。

#### Scenario: 排程下載中

- **WHEN** `geoipDownloading` 為 true（排程下載中），POST `geoip/download`（`db=city`）或 `geoip/downloadCloudflare`
- **THEN** 回 `success:false`、`msg` 為 `geoipStr.busy`，沒有發出下載。

#### Scenario: 鎖釋放後

- **WHEN** 鎖釋放後再送出下載
- **THEN** 正常下載。

### Requirement: 來源 URL 擋內部位址

系統 MUST 在存檔與抓取前檢查名單的來源 URL，抓取時每一次轉址（最多 5 次）也都要檢查。只允許 http 與 https，並擋下 link-local、any-local、multicast 與雲端 metadata 位址；網址格式不合法或主機無法解析時也擋；loopback 與私有 IPv4 不擋。

#### Scenario: 網址格式不合法或主機無法解析

- **WHEN** 存檔時 `sourceUrl` 的格式不合法，或主機名稱無法解析
- **THEN** 回 `denyAllowStr.sourceUrlBlocked`，沒有抓取，也沒有存檔。

#### Scenario: 來源 URL 本身被擋

- **WHEN** 存檔時 `sourceUrl` 為 `http://169.254.169.254/latest/meta-data/` 或 `file:///etc/passwd`
- **THEN** 回 `denyAllowStr.sourceUrlBlocked`，沒有發出請求，也沒有存檔。

#### Scenario: 轉址到被擋的位址

- **WHEN** 存檔時，`sourceUrl` 的伺服器以 302 轉到 `http://169.254.169.254/`
- **THEN** 轉址後的請求沒有發出，當成抓取失敗：名單仍存檔，`ip` 為表單內容。

#### Scenario: 排程抓取

- **WHEN** 排程抓取的名單，來源 URL 本身或轉址後的位址被擋
- **THEN** 不會連到被擋的位址。

### Requirement: 抓回來的 IP 也檢查黑白衝突

從來源 URL 抓回的 IP 若已存在於另一類名單，系統 MUST NOT 寫入名單。

#### Scenario: 手動存檔時抓回衝突的 IP

- **WHEN** 白名單有 `10.0.0.1`，新增黑名單，`sourceUrl` 抓回 `10.0.0.1`
- **THEN** 回 `denyAllowStr.typeConflict`，沒有存檔。

#### Scenario: 排程抓回衝突的 IP

- **WHEN** 白名單有 `10.0.0.1`，既有黑名單的排程抓取抓回 `10.0.0.1`
- **THEN** 黑名單保留原 IP，並寫 log。

### Requirement: 名單類型只能是 deny 或 allow

`denyAllow/addOver` MUST 只接受 `type` 為 `deny` 或 `allow`。沒帶 `type` 或值為空時，新增（不帶 `id`）存成 `deny`；編輯（帶 `id`）沿用資料庫原本合法的類型，原本類型不合法或找不到那筆才存成 `deny`。

#### Scenario: 其他類型

- **WHEN** `denyAllow/addOver` 帶 `type=foo`
- **THEN** 回 `success:false`，沒有存檔。

#### Scenario: 新增時不帶類型

- **WHEN** `denyAllow/addOver` 不帶 `id`，也不帶 `type`
- **THEN** 存成 `deny`。

#### Scenario: 編輯時不帶類型

- **WHEN** 資料庫那筆的類型為 `allow`，`denyAllow/addOver` 帶它的 `id`、不帶 `type`
- **THEN** 類型仍是 `allow`。

#### Scenario: 編輯時不帶類型，而且沒有合法的原類型

- **WHEN** `denyAllow/addOver` 帶 `id`、不帶 `type`，資料庫那筆的類型不是 `deny` 或 `allow`，或找不到那筆
- **THEN** 存成 `deny`。

### Requirement: 名單的刪除與讀取回錯誤而不是 500

`denyAllow/del` 沒帶 `id`，或 `denyAllow/detail` 找不到名單時，系統 MUST 回 `success:false`、`commonStr.errorInfo`。

#### Scenario: 刪除不帶 id

- **WHEN** `denyAllow/del` 不帶 `id`
- **THEN** 回 `success:false`，HTTP 狀態為 200。

#### Scenario: 讀取不存在的名單

- **WHEN** `denyAllow/detail` 帶不存在的 id
- **THEN** 回 `success:false`。

### Requirement: API 新增名單衝突時回失敗

`/api/denyAllow/insertOrUpdate` MUST 以外層的 `success` 與 `msg` 回報存檔結果。

#### Scenario: 與另一類名單衝突

- **WHEN** `/api/denyAllow/insertOrUpdate` 送出與另一類名單衝突的 IP
- **THEN** 外層為 `success:false`，`msg` 為 `denyAllowStr.typeConflict`。

### Requirement: 同一 ASN 不能重複加入封鎖意圖

同一 ASN 已有狀態不是 `revoked` 的意圖時，`asn/addIntent` MUST 拒絕再加入。

#### Scenario: 已有 pending 意圖

- **WHEN** ASN 13335 已有 `pending` 意圖，再以 `asn/addIntent` 加入 13335
- **THEN** 回 `success:false`、`asnStr.duplicate`，意圖數不變。

#### Scenario: 撤銷後再加入

- **WHEN** ASN 13335 的意圖已撤銷成 `revoked`，再加入 13335
- **THEN** 成功。

### Requirement: 撤銷沒推送過的意圖不呼叫 CrowdSec

帶意圖 `id` 呼叫 `asn/revokeIntent` 時，若該 ASN 沒有推送過的意圖，系統 MUST 直接標成 `revoked`，不呼叫 CrowdSec LAPI。推送過包含狀態 `active`、`failed`，或狀態 `pending` 且 `lastPushAt` 有值；只有 `candidate`，或 `pending` 且 `lastPushAt` 為空，才算沒推送過。

#### Scenario: 從沒推送過

- **WHEN** ASN 只有 `candidate`，或只有 `lastPushAt` 為空的 `pending`（例如剛以 `asn/addIntent` 加入），帶意圖 `id` 呼叫 `asn/revokeIntent`
- **THEN** 意圖變成 `revoked`，沒有呼叫 LAPI。

#### Scenario: 推送過或推送中

- **WHEN** ASN 有 `active` 意圖，或有 `pending` 且 `lastPushAt` 有值的意圖（推送進行中或中途中止），帶意圖 `id` 呼叫 `asn/revokeIntent`
- **THEN** 呼叫 LAPI。

### Requirement: 名錄同步失敗只顯示固定代碼

名錄同步失敗時，`lastSyncError` MUST 為固定代碼 `sync_failed`，原始例外只寫進 log。

#### Scenario: 例外訊息含主機名稱

- **WHEN** 同步時丟出訊息含 `jdbc:secret-host` 的例外，再讀 `asn/syncStatus`
- **THEN** `lastSyncError` 為 `sync_failed`，回應不含 `secret-host`。

### Requirement: 舊版 ASN 規則的編輯與啟用會檢查

編輯舊版 ASN 規則時 MUST 檢查 ASN 是否重複；`asn/setEnable` MUST 在找不到規則時回失敗。

#### Scenario: 改成另一筆已有的 ASN

- **WHEN** 把一筆舊版規則的 ASN 改成另一筆已有的 ASN
- **THEN** 回 `asnStr.duplicate`，沒有存檔。

#### Scenario: 切換不存在的規則

- **WHEN** `asn/setEnable` 帶不存在的 id
- **THEN** 回 `success:false`。

### Requirement: 手動憑證只接受 PEM 憑證與私鑰

`cert/addOver` 與 `/api/cert/addOver` 在 `type=1` 時，MUST 檢查存檔後會留下的那一對 `pem` 與 `key`：兩者都有值，`pem` 能解析成 X.509 PEM 憑證，`key` 有 PEM 私鑰區塊（`-----BEGIN … PRIVATE KEY-----`），兩個檔案都不超過 1 MiB；不符合時不存檔。編輯時沒帶的 `pem`、`key`、`type` 沿用原值。送出合法的一對而沒帶 `endTime`（值為空字串也算）時，`endTime` 存該憑證的 `notAfter`；有帶時存送出的值。`cert/download` MUST 在打包前對兩個檔案再檢查一次。

#### Scenario: 新增時只帶 pem

- **WHEN** 超管以 `type=1` 送 `cert/addOver`，不帶 `id`，只帶 `pem`、沒有 `key`
- **THEN** 回 `commonStr.IncompleteEntry`，沒有存檔。

#### Scenario: 編輯時沒帶檔案與類型

- **WHEN** 超管編輯既有的手動憑證，帶 `id`，沒帶 `pem`、`key`、`type`
- **THEN** 三者沿用原值，並檢查原本的那一對：合格時存檔成功；原本的 pem 檔已不是 PEM 憑證時回 `certStr.invalidPemKey`，沒有存檔。

#### Scenario: 不是憑證或私鑰

- **WHEN** 超管以 `type=1` 送出 `pem=/etc/passwd` 與合法私鑰，或合法憑證與不是私鑰的文字檔
- **THEN** 回 `certStr.invalidPemKey`，沒有存檔。

#### Scenario: 檔案過大

- **WHEN** 任一檔案超過 1 MiB
- **THEN** 回 `certStr.invalidPemKey`。

#### Scenario: 合法的一對，沒帶到期時間

- **WHEN** 超管以 `type=1` 送出合法的憑證與私鑰，沒帶 `endTime`
- **THEN** 存檔成功，`endTime` 為該憑證的 `notAfter`。

#### Scenario: 合法的一對，有帶到期時間

- **WHEN** 超管以 `type=1` 送出合法的憑證與私鑰，並帶 `endTime`
- **THEN** 存檔成功，`endTime` 為送出的值。

#### Scenario: 存檔後檔案被換掉

- **WHEN** 既有紀錄的 pem 檔被換成不是 PEM 的內容，再呼叫 `cert/download`
- **THEN** 回 404。

### Requirement: 憑證下載互不干擾

每次憑證下載 MUST 在記憶體裡打包，不在磁碟建立暫存檔或目錄，結果不受其他下載與設定檢查影響；憑證或檔案不存在回 404。「手動憑證」＝`type=1`、兩個有效的檔；「zip 正確」＝剛好兩項，名稱是 `pem`、`key` 的檔名，內容與來源相同。

#### Scenario: 同時下載兩筆

- **WHEN** 兩筆不同的手動憑證同時各下載 20 次
- **THEN** 每個 zip 只含自己的兩個檔；前後 `<home>/temp` 底下沒有多出項目。

#### Scenario: temp 是一般檔案

- **WHEN** `<home>/temp` 是一般檔案，下載
- **THEN** 成功、zip 正確；它仍是那個檔、內容不變。

#### Scenario: temp 不存在

- **WHEN** `<home>/temp` 不存在，下載
- **THEN** 成功、zip 正確；之後仍不存在。

#### Scenario: 下載時反覆刪除重建 temp

- **WHEN** 一個執行緒下載同一筆 200 次，另一個同時反覆刪除並重建 `<home>/temp`，兩邊等同一個起跑訊號，刪除執行緒在第 200 次結束後才停
- **THEN** 200 次都成功、每次 zip 正確；下載期間完成的刪除重建輪數必須大於 0（下載前後各讀一次，差值大於 0）。

#### Scenario: 下載成功的回應

- **WHEN** 下載成功
- **THEN** 檔名 `cert.zip`、`Content-Type` `application/octet-stream`、兩項名稱是兩個檔名。

#### Scenario: 憑證的檔案有問題

- **WHEN** 五種各自準備：`key` 檔已刪；`key` 空字串；`key` null；`pem` 內容不是憑證；`pem`、`key` 不同目錄但同名，各下載一次
- **THEN** 都 404。

#### Scenario: 憑證不存在

- **WHEN** 下載不存在的 id
- **THEN** 回 404，不是 500。

### Requirement: 取得 DNS 記錄的錯誤回應與 ACME-DNS 註冊網址

`cert/getTxtValue` 找不到憑證時 MUST 回 `success:false`、`commonStr.errorInfo`；註冊 ACME-DNS 帳號 MUST 使用 `http://auth.nginxwebui.cn/register`。

#### Scenario: 憑證不存在

- **WHEN** `cert/getTxtValue` 帶不存在的 id
- **THEN** 回 `success:false`，不是 500。

#### Scenario: 註冊 ACME-DNS 帳號

- **WHEN** 系統註冊 ACME-DNS 帳號
- **THEN** 連線的網址是 `http://auth.nginxwebui.cn/register`。

### Requirement: 申請時不把空金鑰當成字串 null

組出憑證申請的環境變數時，系統 MUST 略過值為 null 的金鑰。

#### Scenario: 其中一個金鑰為 null

- **WHEN** 憑證為 `dnsType=ali`，`aliKey` 有值、`aliSecret` 為 null，組出申請用的環境變數
- **THEN** 結果不含 `Ali_Secret=null`，也沒有 `Ali_Secret` 這一項。

### Requirement: 簡中網域提示的錯字

簡中的憑證網域提示 `certStr.support` MUST 使用 `*.domain.com` 作為泛網域的例子。

#### Scenario: 簡中的憑證表單

- **WHEN** 介面語言為簡中，開啟憑證表單
- **THEN** 網域的 placeholder 含 `*.domain.com`，不含 `*.domain.con`。

### Requirement: API 取得 DNS 記錄失敗時回失敗

`/api/cert/getTxtValue` 取得失敗時 MUST 回外層 `success:false` 與失敗的訊息；成功時回應不變。三例都帶超管 token POST。「訊息值」＝執行時語系下用那個鍵取出的文字。

#### Scenario: 找不到憑證

- **WHEN** `certId=no-such-cert`，沒有這筆
- **THEN** 外層 `success` false，`msg` 是 `commonStr.errorInfo` 的訊息值。

#### Scenario: ACME-DNS 註冊失敗

- **WHEN** 網域 `b3-reg.example.com` 的憑證；設定沒有 `fulldomain`；向 ACME-DNS 註冊連線失敗
- **THEN** 外層 false，`msg` 是 `certStr.error7` 的訊息值；設定仍沒有 `fulldomain`。

#### Scenario: 取得成功

- **WHEN** 網域 `a.example.com`；已有 ACME-DNS 帳號
- **THEN** 外層 true，`obj.success` true，`obj.obj` 一筆：`type` `CNAME`、`domain` `_acme-challenge.a.example.com`、`value` 是帳號的 fulldomain。

### Requirement: 存檔時空白的憑證路徑保留舊值

編輯既有憑證、存檔後類型不是 1（不帶 `type` 用舊類型）時，送來空字串或只有空白的 `pem`、`key`，系統 MUST 保留舊值，兩欄各自判斷；null 照舊保留，非空白照舊寫入。每例一筆自己的憑證（`b7-1.example.com` 起），帶同一個 `id`、`domain`；未另寫的是 `type=0`、舊值 `/h/old.cer`、`/h/old.key`，經後台 `cert/addOver` 送出，存檔後用 `cert/detail` 重查。「手動」＝`type=1`，兩欄指向 `<home>/cert/<網域>/` 底下有效的檔。

#### Scenario: 空白的 key 保留舊值

- **WHEN** 送出 `type=0`、`pem=/h/new.cer`、`key=""`
- **THEN** 成功；`pem` 新值、`key` 舊值。

#### Scenario: 空白的 pem 保留舊值

- **WHEN** 送出 `type=0`、`pem=""`、`key=/h/new.key`
- **THEN** 成功；`pem` 舊值、`key` 新值。

#### Scenario: 兩欄空字串保留舊值

- **WHEN** 送出 `type=0`、兩欄 `""`
- **THEN** 成功；兩欄舊值。

#### Scenario: 兩欄只有空白保留舊值

- **WHEN** 送出 `type=0`、兩欄各兩個半形空白
- **THEN** 成功；兩欄舊值。

#### Scenario: 不帶兩欄保留舊值

- **WHEN** 送出 `type=0`，不帶兩欄
- **THEN** 成功；兩欄舊值。

#### Scenario: 不帶類型時保留舊值

- **WHEN** 送出不帶 `type`（舊類型 0）、兩欄 `""`
- **THEN** 成功；兩欄舊值，`type` 仍 0。

#### Scenario: 手動憑證不帶類型送空白

- **WHEN** 手動；送出不帶 `type`、兩欄 `""`
- **THEN** 失敗，`msg` 是 `commonStr.IncompleteEntry` 的訊息值；三欄不變。

#### Scenario: 手動憑證帶類型 1 送空白

- **WHEN** 手動；送出 `type=1`、兩欄 `""`
- **THEN** 失敗，`msg` 是 `commonStr.IncompleteEntry` 的訊息值；兩欄不變。

#### Scenario: 經 API 把手動憑證改成類型 0

- **WHEN** 手動；帶超管 token 送 `/api/cert/addOver`：`type=0`、`dnsType=ali`、兩欄 `""`
- **THEN** 成功；`type` 變 0，兩欄仍是原路徑。

#### Scenario: 非空白照舊寫入

- **WHEN** 送出 `type=0`、`/h/new.cer`、`/h/new.key`
- **THEN** 成功；兩欄新值。

#### Scenario: 新增時照送出的值存

- **WHEN** 送出不帶 `id`，`domain=b7-new.example.com`、`type=0`、兩欄 `""`
- **THEN** 成功；新那筆兩欄是空字串；其他憑證不變。
