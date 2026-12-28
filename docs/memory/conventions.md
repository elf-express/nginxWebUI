# Conventions / 專案慣例

> 從 [CLAUDE.md](../../CLAUDE.md) 進來的。核心六原則留在 CLAUDE.md，這裡是各層的細則。

## Frontend

- Use Layui components; refresh `select` / `checkbox` with `form.render()`.
- JS lives per page (e.g. `static/js/adminPage/server/index.js`); reachable at URL `/js/...` (not `/static/js/...`).
- **i18n key convention:** `<page>Str.<field>`（例如 `serverStr.add`、`geoipStr.download`）。Controller 注入 `MessageUtils m`；template 用 `${serverStr.xxx}`。
- JS i18n globals（`commonStr`、`geoipStr` 等）在 [common.html](../../src/main/resources/WEB-INF/view/adminPage/common.html) 由 `messageHeaders` 自動產生 —— 新前綴只要加進 properties 就會自動出現。

### Vue 頁（`frontend/`）

- 所有使用者可見字串一律走 `t()`（`src/shared/i18n.ts`），字典來源仍是三份 `messages*.properties`。`t()` 只支援 `{0}`/`{1}` 取代；不用 vue-i18n，因為它的編譯器把 `@ | {` 當語法，而既有 property 值含這些字元。
- 整頁 SPA（`admin`、`basic`、`conf`、`export`、`http`、`log`、`operateLog`、`protectionCert`、`remote`、`server`、`siteResource`、`sso`、`stream`、`template`、`upstream`，加上 `log/tail` 的 `logTail`）都保留 `?legacy=1` 逃生口，舊模板與舊 `static/js/adminPage/<page>/` 也都留著；`bootstrap.ts` 在字典載入或掛載失敗時自動退回 `?legacy=1`，殼（共用的 `spa_mount.html`；`basic/spa.html` 與 `log/tailSpa.html` 是各自手寫的）在 entry 載入失敗時也退回。分頁型頁面（`admin`、`log`、`operateLog`、`server`）另放行舊頁 laypage 的分頁 POST（controller 裡的 `legacyPaging`）：只限沒有帶 `legacy` 參數、且 `curr`、`limit`、`_csrf` 都有的 POST，`legacy` 是空字串或 `0` 都算帶了，不走這個例外。`protectionCert` 另外只要帶 `certKeywords`（舊頁的憑證搜尋表單，空字串也算）就回舊頁。
- 嵌在 Layui 舊頁裡的 Vue 頁沒有 legacy 可退，失敗時只在容器顯示 `data-load-failed` 的文字（整頁不是 SPA）：「CrowdSec 防護」頁 `/adminPage/crowdsecGuard`（入口 `crowdsecGuard`）用 `bootstrap(GuardPage, '#crowdsecGuardApp', onFail)` 傳自訂 `onFail`，分頁內用 `<h2>`（頁面已有 `<h1>`）；監控頁 `/adminPage/monitor` 的儀表板（入口 `dashboard`）不用共用 `bootstrap`，自帶 `mountDashboard()`。CSS 一律以 `<link href="/js/spa/<entry>.css">` 掛在 head。
- `#app` 內要有 `<h1>`；純圖示按鈕要有文字或 `aria-label`（A11y 底線）。
- antd 會在兩個 CJK 字之間插空格（「提交」的 accessible name 是「提 交」），Playwright 用 `/提\s*交/`。antd `Space` 換行模式會用 CSS-in-JS 給 `margin-bottom:-8px`，蓋掉 scoped 的 margin，間距放在外層 wrapper div。

> 注意：新增任何使用者可見字串，必須同步改三份 properties：`messages.properties`（簡）、
> `messages_zh_TW.properties`（繁）、`messages_en_US.properties`（英）。CJK 值用 `\uXXXX` escape（檔案是 ISO-8859-1）。
> 行尾不可以是 `\`（會被當成續行，吞掉下一個 key）；JUnit `I18nControllerTest.allLanguagesHaveSameKeys` 守三份 key 一致。

## Backend

- **後台請求的方法與 CSRF 規則（E-161，`AppFilter` → `AdminCsrfGuard`）：** `/adminPage/**` 的 GET/HEAD 只放行 `AdminCsrfGuard.SAFE_GET_PATHS` 列的唯讀端點，其餘回 405；非 GET 一律要帶與 session 綁定的 token（header `X-CSRF-Token` 或表單欄位 `_csrf`），否則 403。新端點預設只收 POST；要開放 GET 必須確認它不改資料、不觸發動作，再加進白名單（`AdminCsrfGuardTest` 會檢查白名單都是真路由、名稱不像變更動作）。前端不用自己處理：舊頁由 `base.js` 自動帶（jQuery AJAX、POST 表單），Vue 頁由 `shared/http.ts` 的 `post()` 帶；自己寫 `fetch` 才要加 `csrfToken()`。session cookie 與 `NWUI_CSRF` 都是 `SameSite=Strict`。

- Controllers 分兩處：`controller/adminPage/`（頁面控制器，含 CrowdSec / Geo / Asn / ProtectionCert / SiteResource / Geoip）與 `controller/api/`（REST API：basic/cert/denyAllow/nginx/param/password/server/upstream/www 的 `*Api` 加上 `Token` / `Upload`）—— `controller/` 根目錄不放東西。
- Services：`@Component` + `@Inject SqlHelper sqlHelper;`。持久化一律走 `SqlHelper`（自寫 ORM，不是 JPA —— 見 [stack-and-layout.md](stack-and-layout.md) 的 cheatsheet）。
- 主鍵：一律 `SnowFlakeUtils.getId()`（snowflake；存成 String，產生時是 Long）。
- 初始化邏輯在 `InitConfig.java`；執行期設定走 `app.yml` 或啟動參數。
- **Seed-on-empty pattern：** 這個 fork 會帶合理預設，使用者不必從零開始 —— 例如 `InitConfig.start()` 在表為空時透過 `DenyAllowService.defaultBlocklistRules()` 種入 6 條惡意 IP 黑名單（由 `denyAllowSeeded` setting flag 把關；非同步首次抓取填 IP）。任何「空 DB ≈ 壞掉的體驗」的新功能都套用同一模式。

## Testing（詳見 [docs/superpowers/plans/playwright-guide.md](../superpowers/plans/playwright-guide.md)）

- Specs 在 `tests/e2e/`，編號 `01-login` … `97-modal-animation-click`，外加不編號的獨立 spec（`flag-svg-integrity`、`block-editor-compatibility`、`stream-block-editor`、`upstream-block-editor`、`challenge-worker`）。同號多檔的有 `35`（asn-catalog-profile／mcp）、`45`（admin-page-superadmin-only／remote-group-isolation）、`46`（admin-csrf／remote-src-ssrf）、`48`（dashboard／dashboard-qps-api／vue-admin-shell）、`61`（admin-transport／check-temp-lock）、`73`（mail-pass-outputs／spa-remote）、`79`（remote-permissions／spa-server-list）、`80`（remote-node-credentials／spa-server-form）、`81`（disable-online-update／spa-server-location）、`85`（import-upstream-guard／spa-conf-backup）、`86`（geoip-unreadable／spa-conf-actions）、`90`（import-file-paths／upstream-null-proxy-type-scan）、`92`（server-field-validation／spa-protection-cert-frame）、`93`（server-conf-import／spa-protection-deny-asn）、`94`（confirm-animation-click／server-cert-upload／spa-protection-cert-tab），下一支新 spec 是 `132`。Vue 頁的 spec 一律用 `spa-` 前綴（`37-spa-basic`、`62-spa-export`、`63-spa-operate-log`、`64-spa-log`、`65-spa-sso`、`66-spa-admin`、`68-spa-template`、`69-spa-site-resource`、`70-spa-upstream`、`72-spa-stream`、`73-spa-remote`、`74-spa-remote-ops`、`79-spa-server-list`、`80-spa-server-form`、`81-spa-server-location`、`82-spa-http`、`85-spa-conf-backup`、`86-spa-conf-actions`、`92-spa-protection-cert-frame`、`93-spa-protection-deny-asn`、`94-spa-protection-cert-tab`、`95-spa-protection-cert-default`）。AI 相關 E2E 用 `tests/e2e/fixtures/fake-openai.js` 與 `fixtures/fake-nginx/`，不連真的模型與 nginx。
- **測試密碼不寫死（E-775）：** 帳密從 repo 根目錄 `.env.test` 讀，沒有就讀 `.env.test.example`，環境變數優先。E2E 用 `tests/e2e/test-env.js`（`TEST_PASS` 來自 `NWU_TEST_ADMIN_PASS`，臨時帳號、遠端節點等用 `fixturePass('<標籤>')`），JUnit 用 `com.cym.testsupport.TestEnv`（`get`／`fixturePass`）。新測試不要再寫 `pass: '...'` 這種字面值，GitGuardian 會判成外洩密碼。
- **後台 POST 要帶 CSRF token（E-161）：** 測試直接打後台 POST 端點用 `helpers.js` 的 `csrfPost(page, url, opts)`（自己開的 `request.newContext` 用 `apiPost(api, url, opts)`），不要用裸的 `post`（會回 403）；在頁面內用 `fetch` 時 header 帶 `'X-CSRF-Token': csrfToken()`。
- `35-mcp`、`39-crowdsec-tab`、`41-crowdsec-waf-events` 會自己另起 server（18081 + `--mcp.token`、18082 + `CROWDSEC_*` 環境變數、18083 + 指向檔內假 LAPI 的 `CROWDSEC_*`，資料各落在已被 gitignore 的 `test-data/mcp/`、`test-data/crowdsec/`、`test-data/waf/`）。`35-mcp` 的共用實例（18080）沒帶 token，所以它同時守得住「未啟用時 404」；`39-crowdsec-tab` 的共用實例（18080）沒設定 CrowdSec，用來驗「未設定」提示與 ASN 橫幅可見。`128-waf-notices` 不自起 server，用共用實例（18080）並以 `page.route` 攔截 API。
- 自起 server 的埠一檔一個、不可重複（同機平行跑時，撞埠的 spec 可能連到別支的 server 而誤通過）：18081 `35-mcp`、18082 `39-crowdsec-tab`、18083／18087 `41-crowdsec-waf-events`、18084 `42-crowdsec-waf-rules`、18085 `90-upstream-null-proxy-type-scan`（資料在 `test-data/upstream-null-scan/`）、18086 `40-crowdsec-guard`、18088 `86-geoip-unreadable`、18089 `99-cert-api-remote-forward`、18090～18093 `100-config-pages-readonly-role`（fixture `e647-instance.js`）、18097 `124-e2e-instance-cleanup`、18098 `125-waf-event-merge`、18099 `126-waf-sync-status`、18100 `109-e618-endpoint-gaps`、18101 `110-e618-default-geo-rule`、18102 `127-waf-site-ip-filter`、18103 `131-no-host-default-site`；18094～18096 在 `e2e-run-leftovers` 檢查範圍內不可用。新增前先 `grep -rn "1808[0-9]" tests/e2e` 確認。
- **PG smoke：** `npm run test:pg` —— docker 起 postgres:18-alpine（port 15432），跑 01+33 驗證 PostgreSQL 上的登入與 server 儲存（主套件只跑 SQLite，跨 DB 行為差異靠這層抓）。
- **部署容器檢查：** `npm run test:realip` —— 只跑 09-realip（docker exec 檢查 realip.conf、mmdb、cron），要先有名為 `nginxwebui` 的容器；`test:fast` 不含這支。CI 的 image job 用剛建的映像起容器並設 `E2E_REQUIRE_CONTAINER=1`，容器沒起來就失敗而不是 skip。
- 簡/繁按鈕文字用 regex 比對：`/批量輸入|批量输入/`。
- Layui 元件用 `page.evaluate()` 驅動。
- 日常只跑相關 spec，例如 `npm run test:fast -- 82-spa-http`（headless），push 後由 CI 跑全套。`npm test` 僅供展示錄影（headed + slowMo 1200 ms），速度較慢。用 `npm run report` 檢視報告（http://localhost:9400）。
  > 注意：設定檔在 `tests/e2e/playwright.config.js`，根目錄沒有 —— 裸跑 `npx playwright test <file>` 不帶 `--config`，globalSetup 不會起 server。一律走 npm script 或自己加 `--config=`。
- **JUnit 5 單元測試**（`src/test/java`，走 `solon-test`）：`NginxConfChecker`、`NginxDocParser`、`TemplateDefUtils`、`NetGuard`、ASN／GeoIP／CrowdSec 服務等純邏輯。`mvn test`（全部）· `mvn test -Dtest=NetGuardTest`（單一類別）；注意 mvn 現在也會跑前端的 npm ci／build／Vitest，只想跑 Java 測試時加 `-Dskip.npm` 略過 npm ci／build／test 三步（install-node 仍會執行，已裝過則秒過）；但 `clean` 之後略過 build 產出的 jar 不含 Vue bundle，各整頁 SPA 會自動回舊版，要跑 E2E 不可加。CI 在 PR 與 push 時都會跑：`build.yml` 的 Build & Test job 跑這層與 Node 單元測試；E2E job 把 Playwright SQLite 全套依耗時表 `tests/e2e/shard-weights.json` 分 12 片（`E2E_SHARD=<k>/12`）、PostgreSQL smoke 另一片並行跑，任一失敗即中斷。CI 用的 `playwright.fast.config.js` 與 `playwright.pg.config.js` 只在失敗時留 screenshot／trace／video，本機 `npm test` 仍全程錄。新 spec 不可依賴其他 spec 檔留下的資料：分片後同一片裡只有部分檔案。最慢的片比最快的片多超過 2 分鐘時重產耗時表：每次 CI 用 `gh run view <id> --log > <紀錄檔>` 存紀錄，再跑 `node scripts/e2e-shard-weights.js <紀錄檔…> > tests/e2e/shard-weights.json`；腳本失敗時表已被 `>` 清空，先 `git restore tests/e2e/shard-weights.json` 再重跑。
- **前端單元測試（Vitest）：** `cd frontend && npm test`；`mvn test` 的 test phase 也會跑（`-DskipTests` 會跳過，`-Dmaven.test.skip=true` 則不會）。
- **Node 單元測試：** `npm run test:unit`（`node --test tests/unit/**/*.test.js`），守 docs 腳本（`translate-docs`、`fence-code-blocks`）。

> 注意：測試會自動啟動獨立 server（port 18080）+ 獨立 SQLite，不碰 `./dev-home/`。
> `tests/e2e/helpers.js` 動態解析 `target/nginxWebUI-*.jar`，所以跑測試前要先 `mvn package`。
> 推論：跑過 `mvn clean` 之後 jar 會消失，Playwright 會起不來 —— 先 `mvn -o package -DskipTests` 再跑。

## Docker（詳見 [docs/superpowers/plans/docker-guide.md](../superpowers/plans/docker-guide.md) —— 部分已被取代）

- container_name：扁平命名 `nginxwebui`（app）/ `nginxwebui-<service>`（sidecar）—— 自 5.1.0 起不帶版本後綴。
- volume 命名：`nginxwebui_{purpose}_data`（明寫 `name:` 以避開 compose 專案前綴）。
- healthcheck + 啟動順序是必要的；`entrypoint.sh` 必須是 LF（`.gitattributes` 強制）。
- **兩個自建 image：** `nginxwebui`（根目錄 Dockerfile）+ `nginxwebui-crowdsec`（`docker/crowdsec/Dockerfile` = 官方 crowdsec base + 烤進設定）。CrowdSec 透過 compose **profile** `security` opt-in；預設 `docker compose up -d` 只起 nginxwebui + postgres。
- 容器側 GeoIP 更新：[scripts/update-geoip-cf.sh](../../scripts/update-geoip-cf.sh) —— 下載 GeoLite2 Country/City/ASN mmdb + Cloudflare ips-v4/v6 到 `/etc/nginx/geoip`（entrypoint 啟動跑一次 + crontab 每週三、六；7 天內已更新則跳過，避免每次 restart 重抓 ~80 MB）。
- **nginx modules（精簡集，~31 個 `.so`）：** 根目錄 [Dockerfile](../../Dockerfile) 安裝一組精選的 `nginx-mod-*`。**不要**把這些沒人維護／高風險的套件加回去：`upstream_fair`、舊版 `geoip`/`stream_geoip`（`.dat`）、`perl`、`upload`/`uploadprogress`、`zip`/`untar`/`slowfs`、`echo`、`dav_ext`、`fancyindex`、`xslt`、`shibboleth`、`log_zmq`、`accounting`、`redis2`。
- **`load_module` 順序**由 `NginxService.MODULE_CATALOG` 決定（NDK→Lua 生態 → stream/mail/rtmp → geoip2 → js/keyval → compress → filters → dynamic upstream → 功能模組）。`getEnabledModulePaths()` 依 **catalog 順序**而非 DB `seq`（避免相依性斷裂）。Migration `moduleCatalogHardened20260812` 清掉過時的模組列並重新排序。
- **不要在 image 裡裸跑 `nginx -t`**（不帶 `-c`）—— Alpine 的 `/etc/nginx/nginx.conf` 會自動 include 套件設定，而其 lua/lua_upstream 順序是壞的。要測 UI 產生的設定請用：`nginx -t -c /home/nginxWebUI/temp/nginx.conf -p /home/nginxWebUI/temp/`。

## Parameter templates / 參數模板（`Template.def`）

- **多選自動套用的 context** 存在 `Template.def`，格式是小寫逗號分隔的標籤（由 `TemplateDefUtils` 正規化）。
- **UI：** [adminPage/template](../../src/main/resources/WEB-INF/view/adminPage/template/index.html) 上的標籤晶片 —— 人類標籤 + 灰色內部代碼。
- **鍵值對照（內部 → 意義）：**

  | key | meaning |
  |-----|---------|
  | `http` | 全域 `http { }`（zones、map、log_format、geoip2…）—— 由 `ConfService` 注入 |
  | `server` | 每個 **HTTP** `server { }`（站台／反向代理）—— `ParamService` |
  | `server1` | 每個 **TCP** stream `server { }`（L4，無 location）—— `ParamService` |
  | `server2` | 每個 **UDP** stream `server { }` —— `ParamService` |
  | `stream` | 全域 `stream { }`（例如 `limit_conn_zone`）—— `ConfService` |
  | `location` | 每個 `location { }` —— `ParamService` |
  | `upstream` | 每個 HTTP `upstream { }` —— `ParamService` |

- `def` 為空 = 只能透過「選擇參數模板」手動套用。
- **標籤鎖（read-only disabled）：** `TemplateDefUtils.allowedContexts(params)` 是**唯一真實來源**。UI 呼叫 `POST /adminPage/template/allowedDefs`（debounced）把非法標籤變灰／`disabled`；**存檔路徑**跑 `normalizeAndFilter`。不要在 JS 裡再複製一份 HTTP_ONLY 清單。
- **stream 安全性：** ConfService 自動注入 `stream{}` 時會略過 HTTP-only 指令（`if`、`add_header`…）；並在 `limit_conn` 之前先輸出 `limit_conn_zone`。Migration `streamDefTemplatesSanitized20260812` 清掉 GeoIP／`if` 模板上誤設的 `def=stream`；只有 Connection Limit（stream 層）保留 `def=stream`，stream-server 的限制改用 `server1`。
- **不要**把 HTTP 的 `if` / `$request` log_format 放進 stream 模板。見 [docs/nginx結構.md](../nginx結構.md)。
