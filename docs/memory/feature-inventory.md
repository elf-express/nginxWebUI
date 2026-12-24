# Feature inventory / 功能盤點

> 從 [CLAUDE.md](../../CLAUDE.md) 進來的。這是「這個 fork 相對上游多了什麼」的清單。

**UI/UX：** 主要管理頁面的 Vue 3 全新介面（整頁 SPA：admin／basic／conf／export／http／log＋logTail／operateLog／protectionCert／remote／server／siteResource／sso／stream／template／upstream，`?legacy=1` 回舊版；內嵌於 Layui 頁：crowdsecGuard、monitor 的 dashboard；外框 adminShell）· 批量參數輸入 · TLS 預設值修正 · conf 縮排 + CodeMirror 語法highlight · 登入密碼顯示切換 ·
預設 http 參數／模板 · HTTP 參數分組（`HttpController.GROUP_DEFS`）· 模板分組 ·
**模板自動套用多選標籤**（`Template.def` 經 `TemplateDefUtils`：`http`/`server`/`server1`/`server2`/`stream`/`location`/`upstream`）·
IP/DenyAllow 標籤化 · 編輯模式 · conf 錯誤診斷 · 語言切換（國旗 SVG）· 品牌 logo 上傳 + header 200×60 對齊 ·
HTTP 參數面板 phase 2/3：三態啟用模式 + nginx 模組可用性過濾（specs 28–31；5.2.7 起面板移至 http 參數配置頁 ——
全域設定歸全域頁，server 精靈只留逐站步驟①Location ②server 參數）。 **AI 協助修正 nginx 設定（E-383）**：生成 conf 頁 `nginx -t` 失敗時交給內網 OpenAI 相容服務，右側面板顯示改前／改後並可寫回；見 [docs/ai-conf-fix.md](../ai-conf-fix.md)。

**Accessibility（Wave 1/2 稽核，持續中）：** 全站偽連結 `<a href="javascript:">` → `<button>` 遷移
（header、sidebar、表格操作、modal、captcha）· 語意地標（`<nav>` sidebar、關鍵頁 `<h1>`）· icon 按鈕 `aria-label`。
由 specs 27-a11y-buttons 加上 crawler 式斷言把關。

**Security：** CrowdSec（IDS + bouncer）·
**自架驗證頁**（CrowdSec 判可疑的 IP 先走 ALTCHA 驗證或外部驗證站，不通過才封鎖；[docs/crowdsec-challenge.md](../crowdsec-challenge.md)）· GeoIP2 國家封鎖 ·
**ASN 大區段封鎖走 CrowdSec range**（ipverse as-metadata catalog `AsMeta` + as-ip-blocks prefix 抓取；
防護 profile `light`/`manual`/`strict` 存在 `protection.profile`；intent `AsBlockIntent` 的 reason 是
`nginxwebui:as-ban:AS{n}`；AsnRule 的 nginx `$blocked_asn` map 已棄用，只能透過 `asn.nginxMapEnabled` opt-in）·
Protection Cert · Real-IP 模組 ·
**DenyAllow 黑／白名單 —— 全站自動生效**（`type` deny/allow，`@InitValue("deny")`；
種入 6 條惡意 IP feed 規則 + 每日 URL 更新 + 非同步首次抓取；規則透過 `ConfService.buildDenyAllow`
在 http/stream 層自動套用 —— allow 先於 deny、預設 allow、**沒有 per-server 綁定**
（舊綁定 UI 已於 5.2.6 移除，Settings/欄位保留但不讀）；存檔時拒絕跨型別 IP 衝突；
CrowdSec 誤判白名單可選擇同步到 DenyAllow allow）·
**CrowdSec 防護頁 WAF 事件（E-394）：** `WafEventSyncService` 每分鐘第 30 秒以 machine JWT 拉 `GET /v1/alerts`（`include_capi=false`、
`since`／`until` 秒數，重疊 5 分鐘、alert id 去重）寫入 `WafEvent`＋`WafEventRule`；同請求（IP＋方法＋網址＋秒）的 vpatch 與 CRS 併一列；
保留 `crowdsecWafRetentionDays`（預設 30）每天 03:40 清理；缺口判斷見 `WafEventSyncService` 類別註解；crowdsec image 的
`config.yaml.local` 把 `db_config.flush.max_items` 調到 50000 ·
**CrowdSec 防護頁 WAF 規則（E-395）：** 分類（已知漏洞依產品、CRS 依攻擊類型）與單條規則的處理方式（已知漏洞：擋／只記錄／停用；CRS：記錄並累計／只記錄／停用）、
站台排除（站台的 `server_name` 展開成 `req.Host` 條件）；預設只列近 7 天有命中的規則。設定正本在 `WafRuleSetting`，`WafTuningService` 產生自訂 appsec-config
`nginxwebui/custom` 寫進共用 volume `nginxwebui_waf`（nginxwebui 掛 `/home/nginxWebUI/crowdsec-waf`、crowdsec 掛 `/nwu-waf`），crowdsec 容器內的 `nwu-waf-watch.sh`
用 `crowdsec -t` 驗證通過才 SIGHUP 重新載入，失敗還原並把原因寫回 `result.json` 顯示在畫面；WAF 事件分頁的「誤判？調整規則」跳到該規則，只記錄的 vpatch 規則在同步事件顯示為「只記錄」；
規則調整寫入操作日誌 ·
**防火牆頁 = 6 個 tab**（IP 資料庫／黑名單／白名單／GeoIP 國家／ASN／Protection Cert）。

**GeoIP DB 模組（v5.2.0+）：** header 以 2×2 grid 顯示 Country/City/ASN/Cloudflare 狀態
（4 列直排會撐破 60px header）（`GeoipService` 透過 maxmind-db；build-date 以檔案 mtime 為 key 快取 ——
避免每個 request 重讀 ~80MB mmdb）· ProtectionCert Tab-1 的 IP 資料庫表格
（版本／排程／手動下載／狀態交叉驗證：`GeoipService.evaluateStatus` + `reverifyAll` + 每檔的 stat/status 欄位）·
**Cloudflare Real-IP 自動下載**（`/adminPage/geoip/downloadCloudflare` → `realip.conf`，同表格內有 Cloudflare 狀態列）·
`GeoipController` 的 `/adminPage/geoip/{versions,download,downloadCloudflare,…}` · Java/Hutool 下載（jar + Docker）。

**nginx 模組（Docker slim）：** ~31 個動態模組；`MODULE_CATALOG` 決定載入順序；
已剔除無維護／高風險模組（fair、舊 geoip、perl、upload*…）。
Stream 連線數限制模板用 zone 名 `s_conn_perip`（不可與 HTTP 的 `conn_limit` 撞名）。

**Monitoring/Ops：** nginx 模組自動偵測（`/adminPage/monitor/nginxInfo`）· Site Resource · 連通性測試。

**首頁全站 QPS（E-485）：** 本機 nginx `stub_status` 每 5 秒取樣，顯示近 60 秒速率與 15 分鐘趨勢（看遠端節點時只顯示提示）。
主設定檔 http 區塊尾端多一個只綁 `127.0.0.1` 的監控 server（預設埠 18081，`StatusEndpointApplier` 套用／移除）；
升級後每分鐘檢查一次，「磁碟主檔等於產生結果」時自動套用並 reload，否則留在 pending；使用者按「替換文件」後即使沒按「重新裝載」，約一分鐘內也會自動套用並 reload，尚未 reload 的變更會一起生效；
首頁可停用／重試。設定鍵 `qpsMonitorState`（`pending`／`applying`／`applied`／`failed:<原因>`／`disabled`）·
`qpsMonitorToken` · `qpsMonitorPort`（目前沒有改埠的 UI）；套用前的主檔與 conf.d 備份在 home 目錄的 `bak-qps/`，不會自動刪除。
已知限制：套用後該埠是 nginx 啟動時要 bind 的埠，非 Docker 環境若被其他程式占用，nginx 會起不來，可改 `qpsMonitorPort`。

**http map 區（E-494）：** http 參數頁底部的 map 區，`Http.configMode=block` 的列以 `RawBlockRenderer`（context `http-map`）原文輸出到 http{}。
未分組的舊 `name=map` 列照舊產生，也列在 map 區，編輯儲存後轉成區塊模式；有 groupName 的（如 geoip 群組的 ASN map）仍留在參數分組。
輸出變數不可用系統保留的 `$nwu_allowlist`、`$blocked_asn`、`$geo_block_*`、`$geo_deny_*`，也不可與其他 map 重複。
WebSocket 精靈只在沒有任何 map 定義 `$connection_upgrade` 時新增一筆，`HttpService.setAll` 不再依名稱配對 map。

**nginx docs MCP：** 見 [mcp.md](mcp.md)。

**Deploy/Test：** 測試用驗證碼 · Compose stack（PG18 + CrowdSec）·
**CrowdSec = 自建 `nginxwebui-crowdsec`（官方 base + 烤 config）** · 可選的 `security` profile ·
**人工 v* tag 觸發 `release.yml` 發版：確認該提交的 `ci` 已通過後，CI 版本閘控建 2 個 image（nginxwebui + nginxwebui-crowdsec，amd64）+ GitHub Release；版號經 PR、tag 由人在 release 建立**
（細節見 [release-flow.md](release-flow.md)）· **geoip MMDB 在建置期烤進 image（離線可用）** ·
`.gitattributes` LF · Playwright E2E 套件（離線 CDN 守衛 + a11y crawler）·
**存檔路徑強化（5.2.6）：** `nginx -t` precheck 15 秒逾時 + 無法執行／逾時→SKIPPED 不回滾（修死鎖）·
realip.conf 啟動 placeholder · ORM 綁定正規化（Boolean→'1'/'0' + 啟動 migration）+ DML SQLException 不再靜默 ·
geoip2+map 變數多時自動補 http 的 `variables_hash_max_size`/`variables_hash_bucket_size` 預設。
