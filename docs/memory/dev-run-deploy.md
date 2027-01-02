# Dev environment, run & deploy / 開發環境、執行與部署

> 從 [CLAUDE.md](../../CLAUDE.md) 進來的。

## Dev Environment

| Tool | Version | Check |
|---|---|---|
| JDK | Java 17 (LTS) | `java -version` |
| Maven | 3.6+ | `mvn -version` |
| Node.js | 24（`frontend-maven-plugin` 自帶 v24.18.0 到 `frontend/node/`，`mvn clean` 不會刪） | `node -v` |
| Git | 2.30+ | `.gitattributes` 強制跨平台 LF |
| Docker (optional) | 20.10+ | 含 Compose v2 |

> 注意：Java 17 是建置目標（2026-07-05 從 Java 8 升級，配合 maxmind-db 4.1.0 需 Java 16+）；
> CI 以 JDK 17 為準（build.yml）。跑 E2E 時 `spawn('java')` 走 PATH，需確保 PATH 的 java 是 17
>（否則 Java 8 跑 Java 17 jar 會 UnsupportedClassVersionError）。

```bash
git clone <repo-url> nginxWebUI && cd nginxWebUI
npm install && npx playwright install --with-deps chromium   # Node deps
mvn clean package -DskipTests                                # → target/nginxWebUI-<version>.jar
```

> 注意：`mvn package` 在 generate-resources 階段會跑 `frontend-maven-plugin`（1.15.1）：安裝 Node、`npm ci --prefer-offline`、`npm run build`（vue-tsc + vite build）。
> 第一次建置會下載 Node 與 npm 依賴，之後 `mvn -o` 可離線；`-DskipTests` 建置時間約 27s → 54s。
> 前端開發：`cd frontend && npm test`（Vitest）· `npm run build` · `npm run typecheck`。

**Orca worktree：** 「工作樹位置」填 `.ocrca\worktrees`（已列入 `.gitignore`）。新 worktree 的初始化腳本在根目錄
[`orca.yaml`](../../orca.yaml)（`scripts.setup`，團隊共用）：`npm ci`、裝 Chromium、建 jar（E2E 依賴它），
主倉庫有 `docker/.env` 時一併複製。主倉庫勿跑 `git clean -x`，會連 worktree 一起刪掉。

### Orca SSH 主機環境

`ssh-host` 讓多個工作區共用既有的 Linux 主機。Orca 直接透過 SSH 連線，主機上不跑 Orca server。
腳本不傳送登入憑證，也不建立或刪除主機（`destroy: none`），不支援休眠或喚醒。

**連線前**，請先在主機主控台執行 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`，
與電腦上 `ssh-keygen -F <主機> -l` 所列的 ED25519 指紋比對。若 `known_hosts` 沒有紀錄或指紋不同，
先停止並請管理員核實。腳本使用 `StrictHostKeyChecking=yes`，拒絕未知或變更的主機金鑰。
電腦需有 Node.js 和 SSH，且能以金鑰免密碼登入（`BatchMode=yes` 不會提示密碼）。主機需先安裝 Git。

**主機一次性準備**（Ubuntu 26.04 amd64）。由管理員安裝套件、設定系統環境，其餘用工作區帳號執行。

| 項目 | 做法 |
|---|---|
| 套件 | `sudo apt install -y git nodejs npm gh openjdk-17-jdk-headless maven`，確認 `java -version` 是 17 |
| 可寫的 npm 全域目錄 | `npm config set prefix ~/.local`，供 setup 安裝 CodeGraph |
| Playwright | 若尚未設定，執行 `echo 'PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64' \| sudo tee -a /etc/environment`，重新登入。專案鎖定的 Playwright 1.58.2 沒有 Ubuntu 26.04 的 Chromium 下載項目 |
| OpenCode | 用官方安裝程式安裝，再執行 `mkdir -p ~/.local/bin && ln -sfn ~/.opencode/bin/opencode ~/.local/bin/opencode`，確認非互動登入 shell 也能找到 `opencode` |
| 登入 | 在主機上依序執行 `gh auth login`、`gh auth setup-git`、`opencode auth login`，由使用者本人完成 |

**在電腦上設定目標**。從 repo 根目錄執行，若檔案已存在，先核對內容，勿覆寫。

```bash
state="${XDG_CONFIG_HOME:-$HOME/.config}/orca-vm/nginxwebui/ssh-state.json"
mkdir -p "$(dirname "$state")"
cp -n scripts/orca-vm/ssh-state.example.json "$state"
```

填入 `host`、`username`、`projectRoot`（主機上的絕對路徑），不要填入密碼或權杖。
設定依序取自非空的 `ORCA_SSH_*` 環境變數、state 檔、預設值。請先確認沒有其他工作區的環境變數覆寫目標。
預設使用本 repo 的 HTTPS 網址、`dev` 分支與 22 埠。

**驗證步驟**

1. 在電腦的工作樹執行 `orca vm recipe doctor ssh-host --repo-path "$PWD" --json`。這一步只查設定與執行權限，預期只有 `recipe.destroy` 警告。
2. 核對目標主機、帳號、路徑與既有 checkout 後，在同一個 shell 執行 `orca vm recipe doctor ssh-host --repo-path "$PWD" --provision --json`。這一步會連線，目錄不存在或為空時會 clone。核對輸出的連線目標。
3. 在主機的專案目錄確認 `git remote -v`、`git branch --show-current`、`git status --porcelain --untracked-files=all` 和 `git rev-parse HEAD`，比對 `git ls-remote origin refs/heads/dev` 的最新提交。確認無誤後以官方 Linux CLI 執行 `orca-ide vm env doctor --run-setup --json`，確認 `setup.run`、`git.push`、`agent.cli` 通過且列出 OpenCode，再確認工作目錄乾淨。

既有 checkout 沿用原本的 `origin`。只有工作目錄乾淨且分支就是 `repoRef` 時才嘗試快轉。
Git 設定隱藏的未追蹤檔也算未提交變更。有變更、分支不符、HEAD 分離或無法快轉時，
腳本保留原本的工作檔與提交，`create` 仍可回報成功，所以不能只看 `ok: true`。
無法列出目錄或 `git status` 失敗時會直接中止，不執行後續 clone 或 fetch。

Orca 的「Run on」選單只讀主要 checkout 的 `orca.yaml`。分支上的 doctor 可先驗證，主要 checkout 更新後選單才會顯示「SSH Host」。

IDE：Main class `com.cym.NginxWebUI` · Program args `--server.port=8080 --project.home=./dev-home/` · JVM args `-Dfile.encoding=UTF-8`。

### 基礎開發環境（沙盒）

開發電腦：**192.168.25.236** 與 **192.168.25.237**（帳號 `elf`，SSH 金鑰登入）。每張單在開發電腦上
從基礎映像開一個沙盒：程式碼以 bind mount 掛入容器、每單自己的 postgres；PR 合併或關單時拆除。

- **基礎映像**：`nginxwebui-dev:1.58.2`（建置檔 [docker/dev.Dockerfile](../../docker/dev.Dockerfile)，
  建置指令見檔頭註解）。內容：Playwright `v1.58.2-noble` 基底（內建 Node 與 Chromium 等 Playwright 瀏覽器）、
  JDK 17（temurin）、Maven 3.9、jq。
- **沙盒 compose**：[docker/dev-sandbox.compose.yml](../../docker/dev-sandbox.compose.yml)，
  每張單以單號為 compose project 名拉起（`-p <單號>`），內含 dev 服務與 postgres 18.6（elf-stack 釘 minor）。
- **多張單隔離**：project 名帶單號，每單自己的 postgres 資料卷與資料庫，互不共用；
  埠一律不 publish 到主機，只在沙盒網路內連（dev 裡連 `jdbc:postgresql://postgres:5432/...`）。
  Maven `~/.m2` 與 npm 快取跨沙盒共用（bind mount 開發機的 `nginxwebui-dev-cache/` 目錄到
  映像內 uid 1000（ubuntu）使用者的 HOME `/home/ubuntu`，`down -v` 刪不到，不必重建依賴）。
  沙盒 dev 以非 root（uid 1000）執行，對齊 CI runner；5 支明寫「要用一般使用者跑」的 JUnit
  也因此照常可跑。

**啟用**（在該單工作樹的 `docker/` 目錄；`SANDBOX_WORKTREE` 預設掛本工作樹，從別處執行時帶絕對路徑。
`SANDBOX_POSTGRES_PASSWORD` 是必帶環境變數，先在 shell export 一次，後面 `up`／`exec`／`down` 都吃得到）：

```bash
export SANDBOX_POSTGRES_PASSWORD=<自訂弱值>   # 沙盒資料庫必帶；不預設在檔案裡（密碼不進版控）
docker build -t nginxwebui-dev:1.58.2 -f dev.Dockerfile .        # 基礎映像沒建過才需要
docker compose -f dev-sandbox.compose.yml -p <單號> up -d
docker compose -f dev-sandbox.compose.yml -p <單號> exec dev bash # 進沙盒
```

> `SANDBOX_POSTGRES_PASSWORD` 帶什麼值都行（開發用弱值即可，沙盒資料庫不 publish 埠、只在沙盒網路內連）；
> E2E 跑 PostgreSQL 時 `E2E_PG_PASS` 帶同一個值。

> **沙盒工作樹請用一般 clone**（`.git` 是樹內目錄）：git worktree 的 `.git` 是指回主倉庫的
> gitdir 檔，只掛工作樹時主倉庫 `.git` 不在容器內，容器內 `git status` 會壞
> （fatal: not a git repository）。要用 Orca worktree 開發時，沙盒工作樹用一般 clone，或進沙盒後再 clone。

**驗證**（沙盒容器內）：

```bash
java -version                 # JDK 17
mvn -version                  # Maven 3.9
node -v
ls /ms-playwright | grep chromium   # 映像內建瀏覽器（如 chromium-1208）
```

> 映像只內建瀏覽器，**不含全域 playwright 套件**：`npx playwright --version` 要在 `npm ci`
> 之後跑（顯示專案釘的 1.58.2）；在乾淨容器裡 bare `npx` 會上網抓最新版，不是映像的版本。

**起 jar 跑 E2E**（沙盒容器內，working_dir `/worktree`；E2E 的 global-setup 自己起 jar，
postgres 連沙盒自己的 postgres，不 publish 埠）：

```bash
mvn -B -q clean package -DskipTests          # 打包 jar（會跑前端 build）
E2E_DB=postgresql \
E2E_PG_URL='jdbc:postgresql://postgres:5432/nginxwebui' \
E2E_PG_USER=nginxwebui E2E_PG_PASS=<同 SANDBOX_POSTGRES_PASSWORD> \
npm run test:fast                            # headless 全套，同 CI 跑法；不帶 E2E_DB 就是 SQLite
```

> 沙盒冷啟動（剛拉起或快取冷的機器）起 jar 較慢，超過預設 20 秒的啟動等待會報
> 「App failed to start within timeout」；此時帶 `E2E_START_TIMEOUT_MS=90000`
> （上限可放寬，見 `tests/e2e/helpers.js`）。跑過一次後通常不需要。

> `npm run test:pg` 不適用沙盒：它會用 docker 另起 postgres 容器，沙盒容器裡沒有 docker；
> 要跑 PostgreSQL 就像上面用 `E2E_DB=postgresql` 指向沙盒自己的 postgres。

**拆除**：PR 合併或關單時，在 `docker/` 目錄執行
`docker compose -f dev-sandbox.compose.yml -p <單號> down -v`（`-v` 連同這張單的 postgres 資料卷一起刪）。

## Run

**最小啟動（SQLite，port 8080）：**

```bash
java -jar -Dfile.encoding=UTF-8 target/nginxWebUI-<version>.jar --server.port=8080 --project.home=./dev-home/
```

首次造訪會引導設定管理員密碼。

**常用啟動參數：**

- PostgreSQL：`--spring.database.type=postgresql --spring.datasource.url=... --spring.datasource.username=... --spring.datasource.password=...`
- 重設密碼：`--project.findPass=true`（印出密碼後結束）
- 測試用驗證碼：`--project.testCaptcha=1234`（CAPTCHA 永遠接受 1234 —— 給 E2E 用）
- 不殺同名 jar 進程：`--project.skipKillSelf=true`（預設啟動時會 kill 其他 `nginxWebUI*.jar` 進程當作舊版本；E2E 另起第二個實例時帶這個）
- 關閉 GeoIP 自動下載：`--project.skipGeoipFetch=true`（預設開啟；排程不再下載 mmdb，E2E 與離線環境用，手動下載不受影響）
- 關閉 ASN 目錄排程同步：`--project.skipAsnMetaSync=true`（預設開啟；排程不再下載 as.json，E2E 與離線環境用，手動同步不受影響）
- 關閉每小時換新節點 creditKey：`--project.skipCreditRenew=true`（預設開啟；E2E 用，正式環境不要帶，否則節點的 key 7 天後失效）
- 跳過引導：`--init.admin=<自訂> --init.pass=<自訂> --init.api=true`
  > 注意：`--init.*` 只在 DB 還沒有任何管理員時生效。自 5.1.0 起 compose 的 `BOOT_OPTIONS` 不再內建 `--init.admin/pass`（首次走 UI 引導）。
- nginx 文件 MCP：`--mcp.token=<token>`（不設就完全不啟用，見 [mcp.md](mcp.md)）

## Docker Compose（建議）

從 `docker/` 執行。部署只需要 `docker-compose.yml` + `.env`（crowdsec 設定已烤進自建 image，不需要 bind-mount）。
預設 `up -d` = nginxwebui + postgres；加 `--profile security` 才起 CrowdSec IDS：

```bash
cd docker
docker compose pull && docker compose up -d     # pull release images (:latest = newest tag)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build   # 從原始碼建 nginxwebui
docker compose ps                                # 全部 healthy
```

**Stack**（見 [docker/docker-compose.yml](../../docker/docker-compose.yml)）：
**常駐** —— nginxwebui（host **12300**→8080、80、443）· postgres:18-alpine。
**profile 可選** —— `security`：crowdsec（自建 `nginxwebui-crowdsec`：官方 v1.8.1 base + 烤 config 與 hub 內容）。
沒有獨立 bouncer 容器：封鎖由 nginxwebui image 內的官方 Lua bouncer（`lua-cs-bouncer` v1.2.3）在 nginx access 階段執行，
順序是白名單 → CrowdSec 連不到超過寬限（預設 120 秒）回 503 → ban 決策回 444 → 保留路徑 `/.well-known/nwu-challenge/`
與 captcha 決策交給自架驗證頁 → AppSec 擋下回 403。驗證頁的判定規則、兩種模式、金鑰與部署注意事項見
[docs/crowdsec-challenge.md](../crowdsec-challenge.md)（E-387）。
LAPI 8080、AppSec 7422 只在 compose 網路內，不 publish。

> 注意：crowdsec config（acquis/profiles/abuseipdb）與 hub 內容（nginx 日誌解析、AppSec virtual patching + CRS）
> 已烤進自建 image（`docker/crowdsec/Dockerfile`），啟動不連 hub，升版跟著 image 走；runtime secret 仍走 `.env`。
> 自己 bind-mount `/etc/crowdsec` 會蓋掉烤好的 hub 內容。
> 注意：**金鑰與 profile 要一起開**。nginxwebui 看不到 profile，只看金鑰（`/run/secrets/crowdsec_bouncer_key`
> 優先，其次 `CROWDSEC_BOUNCER_KEY`）：有金鑰才產生 `conf.d/crowdsec_http.conf` 與
> `<home>crowdsec/crowdsec-nginx-bouncer.conf`（600）。只填金鑰沒起 crowdsec → 寬限過後非白名單全站 503。
> 金鑰用 `openssl rand -hex 32` 產生；crowdsec 首次啟動以 `BOUNCER_KEY_nginx` 自動註冊 bouncer `nginx`，
> 已存在就不重註冊 —— 換金鑰或從舊 traefik bouncer 升級時，沿用舊金鑰或先
> `docker exec nginxwebui-crowdsec cscli bouncers delete nginx` 再 `docker compose up -d`；
> 舊的 `nginxwebui-bouncer` 容器用 `--remove-orphans` 清掉。金鑰不想進環境變數：疊 `docker-compose.secrets.yml`（見檔頭）。
> 注意：後台管理封鎖（「CrowdSec 防護」頁、新增／刪除封鎖、ASN 推送）用另一組 machine 帳號：密碼 `CROWDSEC_MACHINE_PASSWORD`
>（secrets 檔 `crowdsec_machine_password` 優先），帳號 `CROWDSEC_MACHINE_ID`（預設 `nginxwebui`）。crowdsec 容器每次啟動都以官方
> `AGENT_USERNAME`／`AGENT_PASSWORD` 機制（`cscli machines add --force`，包裝腳本 `/nwu-start.sh` 先讀 secrets 檔）註冊或更新它。
> Java 以 `POST /v1/watchers/login` 取 JWT（快取到 expire 前 60 秒，401 重登一次），新增封鎖走 `POST /v1/alerts`、刪除走
> `DELETE /v1/decisions`，讀名單仍用 bouncer 金鑰。所有請求帶 `User-Agent: nginxWebUI/CrowdSec`（真實 LAPI 會拒絕不是「名稱/版本」形式的 UA）。
> 後台加的封鎖 reason 一律 `nginxwebui:` 開頭（自訂 reason 會變成 `nginxwebui:manual:<reason>`），`profiles.yaml` 已設定排除它們、不送
> AbuseIPDB（以設定檔檢查驗證，未對 AbuseIPDB 實際送測）。
> 寬限秒數在「CrowdSec 防護」頁的連線設定分頁修改（setting `crowdsec.graceSeconds`），要再套用設定才寫進 nginx。
> 注意：舊版 `docker/.env.example` 附過未註解的 `CROWDSEC_BOUNCER_KEY=your-bouncer-key-here`，`CrowdSecCredentials` 把這個
> 範例值當成未設定（只 WARN 一次、不含金鑰）。只跑核心服務的部署請清空 `.env` 的 `CROWDSEC_BOUNCER_KEY`；`security` 部署若真的拿它當
> 金鑰，要 `openssl rand -hex 32` 換新金鑰，再 `cscli bouncers delete nginx` → `docker compose up -d` → 套用設定。
> 注意：在 http 參數／模板自訂 `resolver` 會取代內建 `127.0.0.11`，必須能解析服務名 `crowdsec`，否則把 `CROWDSEC_LAPI_URL`／`CROWDSEC_APPSEC_URL` 改 IP。
> 注意：nginx.conf 只在「套用設定」時重新產生，容器重啟會沿用舊檔。新增／更換金鑰後要再套用一次才會載入 bouncer；拿掉金鑰後重啟是安全的（啟動時 InitConfig 會刪掉過期的 bouncer 設定檔，Lua 包裝發現檔案不存在就不啟用、流量放行），不必先套用。
> 測試：`sh docker/test/lua-smoke.sh <image>`（Lua 載入、live 模式）、`sh docker/test/crowdsec-offline.sh <crowdsec image>`
>（無網路啟動）、`sh docker/test/crowdsec-e2e.sh <nginxwebui image> <crowdsec image>`（整個 stack，stream 模式，
> 約 10 分鐘；用獨立 project `nwu-e376-e2e` 與自己的 volume／網段，不碰既有部署）。
> 驗證頁：`sh docker/test/lua-unit.sh <image>`（Lua 純函式與交接票測試資料）、`sh docker/test/challenge-smoke.sh <image>`
>（image 內 nginx 出題／驗答／交接票）、`sh docker/test/crowdsec-challenge-e2e.sh <nginxwebui image> <crowdsec image>`
>（整個 stack 跑在 internal 網路上，約 3 分鐘，獨立 project `nwu-e387-e2e`）。
> machine 帳號：`sh docker/test/crowdsec-machine.sh <crowdsec image>`（secrets 檔／環境變數註冊、重啟、可登入）、
> `sh docker/test/crowdsec-admin-e2e.sh <nginxwebui image> <crowdsec image>`（後台新增／刪除封鎖、ASN 撤銷、錯誤密碼，約 3 分鐘，
> 獨立 project `nwu-e390-e2e`）、`sh docker/test/crowdsec-waf-events-e2e.sh <nginxwebui image> <crowdsec image>`
> （WAF 事件：排程同步、篩選、IP 查詢、回補與缺口、CrowdSec 停掉再啟動，約 5 分鐘、6 項，獨立 project `nwu-e394-e2e`）。
> WAF 規則調整：`sh docker/test/crowdsec-waf-watch.sh <crowdsec image>`（單一 crowdsec 容器：規則目錄匯出、預設設定、套用成功／失敗還原／重啟後套用上一份、拒絕 symlink，7 項，約 2 分鐘）、
> `sh docker/test/crowdsec-waf-tuning-e2e.sh <nginxwebui image> <crowdsec image>`（整個 stack：封 IP 的正向對照、只記錄不封 IP（已知漏洞與 CRS）、站台排除（CRS 含大寫 Host、已知漏洞）與正向對照、壞設定還原、重啟、停用、操作日誌，14 項，獨立 project `nwu-e395-e2e`，與其他 crowdsec-*-e2e.sh 共用網段，不能同時跑）。
> 注意：Loki / Promtail / Grafana monitoring profile 已於 2026-06-30 從本專案移除。
> 若 server 上還有 `nginxwebui_loki_data` / `nginxwebui_grafana_data` volume 是歷史遺留，可手動 `docker volume rm` 清理。

## app.yml 關鍵參數

```yaml
project: { home: /home/nginxWebUI/, findPass: false }   # home: 資料目錄 (db/log/cert)
spring:
  database: { type: sqlite }                              # sqlite / postgresql / mysql
  datasource: { url: , username: , password: }            # PG/MySQL JDBC
init: { admin: , pass: , api: }                           # 留空 → 走 UI wizard
mcp: { token: }                                           # 留空 → /mcp 不註冊、回 404
```
