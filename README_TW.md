# nginxWebUI · elf-express fork

> 圖形化管理 nginx 設定的網頁工具 — 整合 GeoIP / CrowdSec 的安全強化版

**English** · [README.md](./README.md)　**繁體中文** · 本檔

---

## 這是什麼

[nginxWebUI](https://github.com/cym1102/nginxWebUI) 是 [cym1102](https://gitee.com/cym1102) 開源的 nginx 圖形化設定工具。原版功能完整、但設定**全在單一容器內、無觀測性、無安全強化、UI 偏舊**。

**這個 fork ([elf-express/nginxWebUI](https://github.com/elf-express/nginxWebUI)) 把它演進成 production-grade 部署：**

| 維度 | 上游 cym1102 | elf-express fork |
|---|---|---|
| **資料庫** | SQLite（單檔） | **PostgreSQL 18-alpine**（多容器、可備援） |
| **安全防護** | 純 IP 黑白名單 | + **CrowdSec** 入侵偵測、+ **GeoIP2** 國家封鎖、+ **ASN** 封鎖、+ **多 list 自動 fetch** |
| **語系** | 簡中為主 | **繁中為主**（簡 / 繁 / 英三份）|
| **前端** | 純 Layui + jQuery | + 後台頁面全部改用 **Vue 3 + ant-design-vue** 全新介面 |
| **CI/Release** | 手動打 jar | **GitHub Actions** 人工 `v*` tag → `release.yml` 先確認該提交的測試（`ci`）已通過 → 版本閘控 build image (linux/amd64) push 到 ghcr.io |
| **開發流程** | 原作者的開發流程 | **dev → release → main**、版號 PR、人在 release 建 annotated tag；`scripts/release.sh` 改版號＋commit |

> 不取代上游，**互補**：你要極輕量單機部署用上游；要企業級觀測性與安全強化用這個 fork。

---

## 快速開始

### 用 Docker Compose 一鍵啟動完整 stack

```bash
git clone --branch release https://github.com/elf-express/nginxWebUI.git
cd nginxWebUI/docker          # release 是穩定版與部署來源
docker compose up -d          # image 預設拉 :latest，永遠跟最新 release
```

打開瀏覽器 → **http://localhost:12300** → 首次啟動依畫面精靈設定管理員帳密（不再內建預設密碼）

預設起核心服務與待命的 `keepalived`（設定主備之前不做任何事）；CrowdSec 透過 compose `security` profile 視需要開啟：

| Service | Port | 用途 | 預設 |
|---|---|---|---|
| **nginxwebui** | 12300:8080 / 80 / 443 | 主應用 | ✅ |
| postgres | 5432 | 資料庫 | ✅ |
| crowdsec | —（僅內部網路）| 入侵偵測 + AppSec WAF（v1.8.2）；封鎖由 nginx 內的 Lua bouncer 執行 | profile `security` |
| keepalived | —（主機網路）| 兩台主備共用 VIP（見[兩台主備與 VIP](#兩台主備與-vip)）；設定主備前只待命 | ✅ |

### Stack 架構

```
┌─ nginxwebui (Solon 3.10.7 + Java 17) ────────────────┐
│                                                       │
│  ┌─ Web UI (Vue 3 管理頁) ──────────────────────────┐ │
│  │  防護與憑證 / 反向代理 / Stream / Upstream / ... │ │
│  └──────────────────────────────────────────────────┘ │
│                       ↓ SqlHelper (自製 ORM)          │
│            PostgreSQL ← cert / server / denyAllow     │
│                       ↓ ConfService 生成             │
│            nginx.conf + 反向代理 + GeoIP/ASN block    │
└───────────────────────────────────────────────────────┘
            ↓ access / error log    ↑ nginx Lua bouncer 每個請求查詢
┌─ CrowdSec (LAPI :8080 + AppSec WAF :7422，僅內部網路) ┐
└───────────────────────────────────────────────────────┘
```

> 日誌排查直接看 nginx 內建 access/error log（`nginxwebui_log` volume，CrowdSec 也是從這裡讀）。不再使用 Loki / Promtail / Grafana。

---

## 主要功能

### 🛡 安全防護

- **IP 黑白名單清單** — 防護頁集中管理、**自動全站生效**（白名單優先於黑名單，零綁定操作）；出廠自帶 6 條惡意 IP feed 規則，**每日定時從 URL 自動抓**（Spamhaus DROP / Blocklist.de / Emerging Threats / CINS Army / Feodo Tracker / GreenSnow）
- **GeoIP2 國家封鎖** — 預設白名單 17 國（CN/JP/HK/KR/SG/TH/MY/TW/VN/GB/FR/DE/GR/CA/US/MO/LA），用戶可自訂
- **ASN 封鎖** — 按 Autonomous System Number 封整段網路
- **CrowdSec 整合** — 官方 nginx Lua bouncer 直接在 nginx 裡執行：被封鎖的 IP 直接斷線（444）、被 AppSec WAF 擋下的請求回 403、白名單 IP 跳過所有防護層（見 [CrowdSec 防護](#crowdsec-防護)）
- **自架驗證頁** — 被判可疑的 IP（爬蟲、惡意 UA、掃描）不直接封鎖，先過 ALTCHA 工作量證明驗證；內建離線模式或外部驗證站（Cloudflare Worker）兩種，cookie 綁 IP、通過後有效 60 分鐘（見 [docs/crowdsec-challenge.md](docs/crowdsec-challenge.md)）
- **CrowdSec 防護頁** — 一頁查出某個 IP 被哪一層擋下（白名單、國家封鎖、黑名單、CrowdSec 封鎖）、列出最近被擋下的 IP、管理 CrowdSec 封鎖名單（手動封鎖、解除、加入白名單）、列出 WAF 事件（存在 nginxWebUI 資料庫保留 30 天，可依站台、類別、結果篩選）、調整 WAF 規則（依分類或逐條設定擋下、只記錄或停用，可排除站台，按「套用」就生效；設定被 CrowdSec 拒絕時自動回復上一份），並放 CrowdSec 連線設定
- **防爬蟲憑證** — 「防護與憑證」頁面集中管理

### 🌐 反向代理 / 負載均衡

- HTTP / HTTPS / TCP / UDP 全支援、自動產生 `nginx.conf`
- TLS 1.2 / 1.3 支援、Let's Encrypt 自動續簽（acme.sh DNS 模式）
- 上游負載均衡（upstream）含 weight / backup / down 設定
- **nginx 區塊編輯器**支援 HTTP/TCP/UDP upstream 與 Stream 子區塊：貼上並驗證原始指令、預覽產生的設定，保留註解、排版與 nginx 變數；既有表單資料仍可照常使用，需明確轉換後才會改用區塊模式。
- **額外參數批量輸入** — 每行貼一條指令；`if (...) { ... }`、`map ... { ... }` 這類區塊會合併成一筆參數，產生的設定可通過 `nginx -t`
- **20 個內建參數模板**（含中文註解）：WebSocket Proxy / Proxy Headers / Large File Upload / CORS / Rate Limit / Security Headers / GeoIP / ASN

### 📊 觀測性

- nginx 內建 access log / error log（在 `nginxwebui_log` volume，jar 模式則在 `--project.home` 下 `log/`）
- 系統指標頁面（CPU / Mem / Disk / Net，OSHI 採集）
- CrowdSec cscli / decisions API 可查封鎖列表
- **Vue Dashboard** — 站點總覽與趨勢、全站 QPS（stub_status 採集）、2D 世界地圖流量分佈，另有即時 log tail 頁面

> 此 fork 曾整合 Loki + Promtail + Grafana 完整 log pipeline，2026-06-30 移除；nginx 本身的 access/error log 已足夠日常排查。

### 🎨 UI

- 繁中為主、簡 / 英三語 i18n（國旗 icon 切換）
- 反向代理 modal 單欄向左對齊、不蓋 top header
- **shadcn-vue 風格** template picker（Vue 3 + 自製 Combobox）

### AI 助理整合

- **AI 協助修正 nginx 設定** — 「生成 conf」頁 `nginx -t` 檢查失敗時，可交給 OpenAI 相容服務（例如本機 Ollama）提出修正建議；確認後才套用，含寫回規則（見 [docs/ai-conf-fix.md](docs/ai-conf-fix.md)）
- **nginx 文件 MCP 服務** — 969 條官方指令定義以 MCP 提供：精準查詢、全文搜尋、context 反查、拿設定草稿裡的指令與區塊位置對照文件檢查 context。預設關閉，以 `--mcp.token` opt-in 啟用（見 [nginx 文件 MCP 服務](#nginx-文件-mcp-服務)）

### 🚀 開發流程

- **dev → release → main**：開發分支經 PR 進 dev，測試通過後快轉 release；main 只從 release 快轉（見 [BRANCHING.md](BRANCHING.md)）
- **`scripts/release.sh`** 在開發分支自動化 pom bump + commit；版號 PR 進 dev，tag 由人在 release 建立
- **GitHub Actions** `build.yml` 測試 `dev`／`hotfix/**` 的推送與 PR；人工 `v*` tag 或手動指定既有 tag 跑 `release.yml`，先確認該提交的測試已通過，再發布兩個 image 與 GitHub Release
- **Dependabot** 每週掃 Maven + Docker + Actions 依賴升級

---

## 部署選項

### A. Docker Compose（推薦、生產環境）

**兩個 image 都是自建**：`nginxwebui` 與 `nginxwebui-crowdsec`（官方 CrowdSec base、config 烤進 image — 不需 bind-mount）。預設起核心服務與待命的 `keepalived`，IDS 用 compose `security` **profile** 視需要開啟。

**預設服務（nginxwebui + postgres + 待命的 keepalived）—— 線上只需兩個檔：**

```bash
mkdir nginxwebui && cd nginxwebui
curl -O https://raw.githubusercontent.com/elf-express/nginxWebUI/release/docker/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/elf-express/nginxWebUI/release/docker/.env.example
# 編輯 .env：image 預設 :latest，要釘版本就設 NGINX_WEBUI_VERSION=x.y.z
openssl rand -hex 24                       # 必填：把輸出貼到 .env 的 POSTGRES_PASSWORD=
docker compose up -d                      # 起 nginxwebui + postgres + keepalived（待命）
```

**要加 CrowdSec IDS —— 加上 compose `security` profile 即可（config 已烤進 `nginxwebui-crowdsec` image，不需 bind-mount）：**

```bash
git clone --branch release https://github.com/elf-express/nginxWebUI.git && cd nginxWebUI/docker
cp .env.example .env
openssl rand -hex 24                       # 必填：把輸出貼到 .env 的 POSTGRES_PASSWORD=
openssl rand -hex 32                       # 把輸出貼到 .env 的 CROWDSEC_BOUNCER_KEY=
openssl rand -hex 32                       # 第二組輸出貼到 .env 的 CROWDSEC_MACHINE_PASSWORD=
docker compose --profile security up -d
# 或在 .env 設 COMPOSE_PROFILES=security 後直接 docker compose up -d
```

接著在網頁介面套用一次設定，nginx 才會載入 bouncer。金鑰、503 行為與升級注意事項見 [CrowdSec 防護](#crowdsec-防護)。驗證頁預設為內建模式、離線可用；只有改用外部驗證站時才需要填 `NWU_CHALLENGE_TICKET_SECRET`（見 [docs/crowdsec-challenge.md](docs/crowdsec-challenge.md)）。

> 從原始碼自建 nginxwebui image：clone 後在 `docker/` 跑（先 `mvn clean package -DskipTests`）：
> `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build`

#### 兩台主備與 VIP

兩台 nginxWebUI 可以共用一個 VIP。平常由主機持有；主機斷線或主機上的 nginx 停止時，VIP 在 30 秒內搬到備機，主機恢復後自動搬回，切換時會寄通知信（需先設定通知信箱）。VIP 由 compose 的 `keepalived` 服務持有，它隨其他服務一起啟動並待命，啟用主備之前不會在主機的網卡加上任何位址。

**啟用前的條件：**

- 兩台與 VIP 必須在同一個網段。不准自行搬 IP 的雲主機不能用。
- 兩台主機的防火牆要互相放行 VRRP（IP protocol 112），否則兩台會同時持有 VIP。
- 兩台的 nginxWebUI 必須是同一版，而且是含主備功能的版本。請在兩台的 `.env` 把 `NGINX_WEBUI_VERSION` 設成同一個版號，不要用 `latest`。
- 兩台的管理頁都要直接用該台自己的 IP 開啟，協定與埠要相同（例如 `http://192.0.2.11:12300` 與 `http://192.0.2.12:12300`）。不支援從反向代理的網址設定主備。
- 兩台之間會傳送設定、憑證私鑰與主備授權。建議使用 HTTPS，或讓兩台之間的流量走隔離網段；用 HTTP 時這些內容都是明文。
- VIP 必須是還沒有人使用的 IPv4 位址。
- 同時只能有一組主備：一台主機、一台備機。

**部署與啟用：**

1. 兩台都用目前的 `docker-compose.yml` 部署，`keepalived` 會隨其他服務一起啟動。用舊版部署的主機先更新一次 `docker-compose.yml`（見[升級](#升級)），再執行：

   ```bash
   docker compose pull
   docker compose up -d
   ```

   有使用 `security` profile 的話照舊帶上：`docker compose --profile security up -d`，或在 `.env` 保留 `COMPOSE_PROFILES=security`。
2. 用超級管理員登入第一台（要當主機的那一台），輸入主機 IP、備機 IP 與 VIP 後送出。這時還沒有啟用，要求會等第二台確認；30 分鐘內沒有確認就作廢，等待期間可以在第一台取消。
3. 用超級管理員登入第二台（備機），輸入相同的三個 IP 確認，三個都相同才會啟用。不必先登記對方，也不用輸入對方的帳號。檢查沒過或位址不同就不會啟用，畫面會顯示原因。

**停用：** 只能在主機「遠端伺服器」頁的狀態區停用。主機會先請備機解除，再解除自己，兩台都會放掉 VIP。主機連不到備機，或沒有收到備機的確認時，只會解除主機並顯示原因；備機可能還留著主備設定並接手 VIP，要照下一段在備機上解除。

**主節點損壞時在備節點解除：** 啟用主備後備機的管理頁不開放，主機永久損壞，或停用時備機沒有確認，都要在備機那台伺服器上執行：

```bash
docker exec nginxwebui sh -c 'cd /home && java -jar nginxWebUI.jar $BOOT_OPTIONS --project.haRelease=true'
echo $?
```

- `0`：這一台已放掉 VIP，主備設定與授權都已清除，帳號與其他設定不變；片刻後就能用備機自己的 IP 開啟管理頁。本來就不在主備裡也是 `0`。
- `1`：沒有等到 `keepalived` 確認放掉 VIP，主備設定還留著。用 `docker ps` 確認 `nginxwebui-keepalived` 正在執行，再執行一次。

這個指令不會停掉執行中的 nginxWebUI，也不會影響網站。主機還能使用時，仍要在主機的頁面停用，否則主機會繼續持有 VIP。

**授權過期的恢復：** 主備在舊版啟用、升級時兩台之間的連線授權已經過期，同步會暫停，而且不能自動恢復。請依序處理；重新啟用前 VIP 會中斷，請先安排時間：

1. 在備機那台伺服器上執行上面的指令，結束碼是 `0` 才繼續。
2. 在主機的「遠端伺服器」頁停用主備。這時畫面會說無法確認備機，因為備機已經先解除了，不用再處理。
3. 照「部署與啟用」的第 2、3 步重新啟用。

**限制與不支援的項目：**

- 兩台互相連不到時，可能同時持有 VIP。只有兩台的架構無法避免，畫面只會顯示警告。
- 設定不會自動同步，改完要在「遠端伺服器」頁手動同步；備機收到後會自動檢查、套用並重新載入 nginx。唯一的例外是憑證：主備啟用期間只有主機續期，續期成功後自動推給備機；首次申請的憑證仍要手動同步。
- CrowdSec 封鎖名單、WAF 調整、日誌與統計不會跟著切到備機。
- 沒有手動切換按鈕，備機後台也不會另外提示「這台是備機」。
- 不支援三台以上、跨網段、IPv6 的 VIP。
- 不支援把 keepalived 裝在主機上，或把 `nginxwebui` 容器改成主機網路。
- 不用 Docker Compose 的部署（直接跑 jar）不提供主備。

**停止 `keepalived` 容器：** 請用正常停止，它會先放掉 VIP 再結束：

```bash
docker stop nginxwebui-keepalived
```

強制結束（`docker kill`、`docker rm -f`）可能讓 VIP 殘留在網卡上，變成兩台同時持有。處理方式：

```bash
docker restart nginxwebui-keepalived              # 容器還在：重啟它
docker compose up -d keepalived                   # 容器已刪掉：在部署目錄重建
```

之後在兩台主機上各執行一次以下指令（換成你的 VIP），只有一台會列出 VIP 才正常：

```bash
ip -4 -o addr | grep -F ' 192.0.2.100/'
```

如果強制結束後主備設定已經變更或停用，殘留的 VIP 要人工移除，`keepalived` 服務會等它放掉才啟動。位址、遮罩與網卡名稱照上面指令列出的填：

```bash
sudo ip addr del 192.0.2.100/24 dev eth0
```

### B. 純 jar 部署（最小化、開發環境）

```bash
# 1. 編譯
mvn clean package -DskipTests

# 2. 啟動
java -jar -Dfile.encoding=UTF-8 \
     target/nginxWebUI-*.jar \
     --server.port=8080 \
     --project.home=./dev-home/
```

啟動參數：

| 參數 | 預設 | 說明 |
|---|---|---|
| `--server.port` | 8080 | 監聽埠 |
| `--project.home` | `/home/nginxWebUI/` | 資料目錄（DB / cert / log）|
| `--spring.database.type` | sqlite | sqlite / postgresql / mysql |
| `--init.admin` | （空，網頁設定）| 初始 admin 名稱 |
| `--init.pass` | （空，網頁設定）| 初始 admin 密碼 |
| `--project.findPass` | false | true 印密碼後退出（救援用） |
| `--project.haRelease` | false | true 解除這一台的主備後退出（見[兩台主備與 VIP](#兩台主備與-vip)） |

完整參數見 [CLAUDE.md](./CLAUDE.md#app-yml-重要參數)。

### C. 直接拉 Docker image

```bash
docker pull ghcr.io/elf-express/nginxwebui:latest
# 或釘特定版本：ghcr.io/elf-express/nginxwebui:x.y.z（:latest 永遠等於最新 tag build）
```

Platform: linux/amd64（單一平台，非多架構）

### 管理端 HTTPS 與 TLS 終止代理

**部署前**，請準備管理專用主機名稱（例如 `admin.example.com`）、有效憑證及包含 E-540 的版本。保留備援管理管道，備份可用設定。**首次 HTTPS 請求前就要設好 300 秒試行值，預設為一年。**[HSTS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security) 會影響該主機名稱的所有連接埠。HTTP 開發環境請用不同主機名稱，其他虛擬主機維持原設定。

#### 1. 選擇 TLS 終止位置

**直連 TLS。** 若 Undertow 已使用有效憑證提供 HTTPS，請留空 `project.trustedTlsProxies`，在原有 jar 參數後加上 `--project.hstsMaxAge=300` 試行。這個參數不會啟用 TLS。專案 Compose 的健康檢查使用 HTTP 8080，下方範例保留這個 HTTP 後端。

**由 nginx 終止 TLS。** 對外 HTTP 要轉址到 HTTPS。後端使用隔離網路，只允許代理連入管理埠。發出請求時，從後端檢查已建立連線的來源 IP（例如在後端的網路命名空間執行 `ss -tn 'sport = :8080'`），核對位址轉換後看到的 IP 是否為代理專用的固定位址。勿依 `X-Forwarded-For` 判斷，也勿信任直連用戶共用的 NAT 或 Docker 閘道。

預設不信任任何代理。HTTP 回源時，只有清單內的直連來源送出單一 `X-Forwarded-Proto: https` 才會視為 HTTPS。填入 IPv4 或 IPv6 位址，多筆以逗號分隔、不加空格。無效項目（含 DNS 名稱、CIDR 和介面範圍識別碼）會阻止啟動。多層代理須由 TLS 終止層覆寫用戶端標頭，後續每一層只接受經驗證或隔離的上游，並保留已核實的值。最後一層 HTTP 代理的 `$scheme` 會是 `http`。

**Cloudflare → nginx → nginxWebUI。** 在邊緣將訪客 HTTP 轉到 HTTPS，並限制來源站只接受已驗證的邊緣流量。邊緣到 nginx 的 TLS 只代表回源連線。若仍容許訪客 HTTP 回源，請先修正轉址，再使用下方 `$scheme` 範例。若回源是 HTTP，請改用經驗證的上游協定值，拒絕缺漏、重複或不符預期的值。後端只信任最後一跳 nginx 的專用 IP，勿填 Cloudflare 網段。確認邊緣沒有額外加入 HSTS。

#### 2. 設定 HTTP 後端

將範例代理 IP `192.0.2.10` 換成核實過的直連來源。若單獨執行 jar，請在原啟動命令尾端加上兩個參數，保留原資料目錄、資料庫與其他選項。下例假設檔名為 `nginxWebUI.jar`，使用預設資料目錄。

```bash
java -Dfile.encoding=UTF-8 -jar nginxWebUI.jar --server.port=8080 \
  --project.trustedTlsProxies=192.0.2.10 --project.hstsMaxAge=300
```

**Docker Compose。** 請使用包含 E-540 的配套範本與映像（例如 v5.8.9）。舊版可能略過設定。下例假設單一 nginx 終止 TLS，透過私有網路連到 `nginxwebui:8080`。先移除 `docker-compose.yml` 中的 `12300:8080`，保留其他網站需要的連接埠，並限制管理埠只允許代理連入。核對既有 `services.nginxwebui.environment` 內的兩行，缺少才補上。

```yaml
services:
  nginxwebui:
    environment:
      project.trustedTlsProxies: "${TRUSTED_TLS_PROXIES:-}"
      project.hstsMaxAge: "${HSTS_MAX_AGE:-31536000}"
```

編輯同目錄 `.env` 的既有欄位。先將文件示意位址換成步驟 1 核實的專用 IP。只有多台代理各自直連後端時才列多個 IP。

```dotenv
TRUSTED_TLS_PROXIES=192.0.2.10
HSTS_MAX_AGE=300
```

`TRUSTED_TLS_PROXIES` 未設或留空時不信任任何代理，直連 TLS 或 HTTP 開發請留空。`HSTS_MAX_AGE` 未設或留空時預設為 **31536000** 秒，請在首次 HTTPS 請求前設好試行值。填入整數秒數，`0` 清除政策，`-1` 省略標頭。

Compose 直接將兩個值傳入容器環境變數 `project.trustedTlsProxies` 和 `project.hstsMaxAge`。請保留 `BOOT_OPTIONS` 原有的 PostgreSQL、MCP 和其他自訂參數。升級時，若先前設定過 `--project.trustedTlsProxies` 或 `--project.hstsMaxAge`，請先將原值移至上述兩個 `.env` 欄位，再從啟動命令和覆寫檔移除這兩個參數。環境變數可能優先於舊參數生效。即使 Compose 驗證通過，無效 IP、結尾多餘的逗號或非整數秒數仍可能阻止啟動。

在部署目錄沿用原有 profiles 和 Compose 檔。確認 PostgreSQL 健康且已限制後端存取後，逐行執行，失敗即停。只重啟不會更新環境變數。最後一行只顯示這兩個值，應與預期 IP 和 `300` 相符。若不符，先檢查 shell 和覆寫檔。勿分享完整設定或環境變數。

```bash
docker compose config --quiet
docker compose up -d --no-deps --force-recreate nginxwebui
docker compose exec -T nginxwebui printenv project.trustedTlsProxies project.hstsMaxAge
```

#### 3. 設定管理端虛擬主機

下例放在**獨立 nginx 代理**的 `http` 區塊內。代理和 `nginxwebui` 服務共用私有 Docker 網路。請替換主機名稱與憑證路徑，使用服務埠 `8080`，不需要對外映射時移除 `12300:8080`。請為代理保留固定位址（在專用網路設定對應的 IPAM 子網與 Compose 的 `ipv4_address`）。動態位址若被重新分配，其他容器可能取得代理的信任。重建後端後要重新確認直連來源，若服務位址改變，請重新載入 nginx。

管理網域的 DNS 應指向對外使用 80/443 的代理。原版 Compose 已在所有主機位址占用這兩個埠，請使用另一台代理主機，或在啟動前明確將兩個 nginx 分別綁定到不同的主機 IP。若代理位於另一台主機，改用受限的後端主機位址和發布埠（例如 `http://192.0.2.20:12300`），獨立 jar 則用 8080。

```nginx
server {
    listen 80;
    server_name admin.example.com;
    return 301 https://admin.example.com$request_uri;
}

server {
    listen 443 ssl;
    server_name admin.example.com;
    ssl_certificate     /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;

    location / {
        proxy_pass http://nginxwebui:8080;
        proxy_set_header Host admin.example.com;
        proxy_set_header X-Forwarded-Host admin.example.com;
        proxy_set_header X-Forwarded-Port 443;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Forwarded "";
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 420s;
    }
}
```

上例的 `proxy_read_timeout 420s;` 不要省略，避免耗時較長的操作在 nginx 預設的 60 秒被中斷。不要從這個代理的網址設定主備，請直接開啟各台主機（見[兩台主備與 VIP](#兩台主備與-vip)）。

#### 4. 只由一層送出 HSTS

預設讓應用程式的單一標頭原樣通過。若由 nginx 管理，Compose 設定 `HSTS_MAX_AGE=-1`，獨立 jar 則設定 `--project.hstsMaxAge=-1`，並且**只在上方 HTTPS 的 location 內**加入以下兩行。保留可信代理設定，才能正確加上 Secure Cookie。檢查 `add_header` 繼承規則，確保其他安全標頭仍然生效。重新載入前，在代理端用 `nginx -t -c /etc/nginx/nginx.conf` 驗證完整設定。

```nginx
proxy_hide_header Strict-Transport-Security;
add_header Strict-Transport-Security "max-age=300" always;
```

| 應用程式 `project.hstsMaxAge` | HTTPS 回應效果 |
|---|---|
| `300` | 試行五分鐘。 |
| `31536000`（預設） | 一年。確認 TLS 與憑證續期正常後再切換。 |
| `0` | 送出 `max-age=0`，瀏覽器透過有效 HTTPS 收到後才會清除此主機的政策。 |
| `-1` | 應用程式省略標頭，已快取的政策會保留至到期。 |

若由 nginx 送出標頭，請在 nginx 調整 `max-age`。勿加 `includeSubDomains` 或 `preload`。

#### 5. 驗證與安全回復

對外部入口執行以下檢查，保持憑證驗證開啟。輸出只顯示狀態、轉址、HSTS 和 Cookie 屬性。

```bash
host=admin.example.com
curl -sS -D - -o /dev/null "http://$host/adminPage/login" |
  awk '/^HTTP\// || tolower($1) == "location:"'
curl -sS -D - -o /dev/null "https://$host/adminPage/login" |
  awk '/^HTTP\// || tolower($1) == "strict-transport-security:"
       tolower($1) == "set-cookie:" {
         sub(/=[^;]*/, "=<redacted>")
         print
       }'
```

在 v5.8.9 隔離環境以未登入 GET 驗證，預設空清單經 HTTP 回源時，`SOLONID` 沒有 `Secure`，應用程式也沒送 HSTS。設定可信代理與 300 秒後，應看到 `SOLONID=<redacted>` 帶有 `Secure`、`HttpOnly`、`SameSite=Strict`，且只有一行 `Strict-Transport-Security: max-age=300`。轉址由代理負責。

預期 HTTP 回傳 301，轉往相同路徑的 HTTPS，接著應為 200，且只有一個符合設定秒數的 HSTS 標頭。只有新簽發的 Cookie 會取得新屬性，請清除舊 Cookie 再登入。用瀏覽器儲存空間面板檢查登入前後的 `SOLONID` 與登入後的 `NWUI_CSRF`。兩者都要有 `Secure` 和 `SameSite=Strict`，只有 Session 要有 `HttpOnly`，讓前端可讀取 CSRF Cookie。確認已授權的表單能成功提交。勿分享 Cookie 值。

若驗證失敗，請保持 HTTPS 可用、限制存取，並還原已知可用的代理與應用程式設定。依步驟 2 重建容器，檢查並重新載入代理設定，再重跑上述 GET。若要撤銷 HSTS，先由目前負責的那一層透過有效 HTTPS 送出 `max-age=0`。未再次連線的用戶仍可能保有舊政策，請維持 TLS 直到原政策到期。勿改回公開 HTTP。

---

## CrowdSec 防護

開啟 `security` profile 後，由 nginx 自己執行 CrowdSec 的判斷：`nginxwebui` image 內建 CrowdSec 官方的 nginx Lua
bouncer（`lua-cs-bouncer`，取自 cs-nginx-bouncer v1.2.3），在每個 HTTP 站台的 access 階段執行，不再有獨立的
bouncer 容器。`nginxwebui-crowdsec` image 已烤入日誌解析器與 AppSec WAF 規則（virtual patching 與 OWASP CRS），
啟動時不需要連 CrowdSec hub。LAPI（8080）與 AppSec（7422）只在 compose 網路內，不對外 publish。

每個請求依序檢查：

1. **白名單優先。** 「防護與憑證」頁白名單裡的 IP／CIDR 直接放行，不再做任何檢查：不受國家封鎖、CrowdSec
   封鎖、WAF 與 503 影響。
2. **CrowdSec 連得到嗎？** CrowdSec 沒回應超過寬限秒數（預設 120 秒，從 nginx 啟動起算）時，請求會收到 503
   「防護暫停」頁，附 `Retry-After: 30`。防護失效時網站維持關閉，不會變成不設防（fail-closed）。nginx 每 5 秒探測
   一次 CrowdSec，結果寫在 `<home>/crowdsec/state/crowdsec_state.json`。
3. **IP 封鎖。** 有 ban decision 的 IP 直接斷線、不回應（nginx 444）。有驗證（captcha）decision 的 IP 則不直接封鎖：
   先導向自架驗證頁，通過後發綁 IP 的 cookie（見 [docs/crowdsec-challenge.md](docs/crowdsec-challenge.md)）。
4. **AppSec WAF。** 符合 virtual patching 規則的請求回 403（例如 `GET /.env`）。OWASP CRS 規則以 out-of-band 執行：
   只產生告警，同一個 IP 一再觸發才會被加上 ban decision。

只保護 HTTP 站台；stream（TCP／UDP）不受 CrowdSec 保護。

**bouncer 金鑰**

- 用 `openssl rand -hex 32` 產生，填進 `docker/.env` 的 `CROWDSEC_BOUNCER_KEY`。crowdsec 容器第一次啟動時會用這組
  金鑰自動註冊名為 `nginx` 的 bouncer，不必再執行 `cscli bouncers add`。
- nginxWebUI 看不到 compose profile，只看有沒有金鑰：有金鑰就產生 bouncer 設定，沒有就完全不產生。
  **只有啟用 `security` profile 時才填金鑰。** 填了金鑰但 CrowdSec 沒起來，寬限秒數一過，所有非白名單的請求都會收到
  503 頁。
- 金鑰不存進資料庫，也不寫進 nginx.conf，只寫在 `<home>/crowdsec/crowdsec-nginx-bouncer.conf`（權限 600）。
- nginx.conf 是在套用設定時產生，不是在容器啟動時。新增或更換金鑰後，要再套用一次設定（介面上的套用／重新載入），nginx 才會載入 bouncer。移除金鑰後直接重啟容器也安全：啟動時會刪掉過期的 bouncer 設定檔，bouncer 不啟用、流量照常通過（不必先套用）。
- 不想讓金鑰出現在容器環境變數與 `docker inspect`：改用 secrets 覆寫檔（`.env` 的 `CROWDSEC_BOUNCER_KEY` 與 `CROWDSEC_MACHINE_PASSWORD` 留空）：

  ```bash
  mkdir -p secrets
  openssl rand -hex 32 | tr -d '\n' > secrets/crowdsec_bouncer_key
  openssl rand -hex 32 | tr -d '\n' > secrets/crowdsec_machine_password
  docker compose -f docker-compose.yml -f docker-compose.secrets.yml --profile security up -d
  ```

- 要更換金鑰：crowdsec 容器不會重新註冊已存在的名稱，所以先刪掉已註冊的 bouncer：
  `docker exec nginxwebui-crowdsec cscli bouncers delete nginx`，再 `docker compose up -d`。

**管理憑證（machine 帳號）**

- 後台新增／刪除封鎖與推送 ASN 封鎖，走 CrowdSec 的 machine API（JWT），與 bouncer 金鑰分開。用
  `openssl rand -hex 32` 產生密碼，填進 `docker/.env` 的 `CROWDSEC_MACHINE_PASSWORD`，與 `security` profile 一起開。
  帳號名稱是 `CROWDSEC_MACHINE_ID`（預設 `nginxwebui`）。
- crowdsec 容器每次啟動都會註冊（或更新）這個帳號，換密碼只要 `docker compose up -d`。用 secrets 覆寫檔時改放在
  `secrets/crowdsec_machine_password`。
- 沒填時 CrowdSec 照常封鎖，只是後台不能管理封鎖、ASN 推送維持停用。
- 「**CrowdSec 防護**」頁的**連線設定**分頁會顯示兩組憑證的遮罩值與來源、CrowdSec 位址、寬限秒數（可改，改完要套用設定）、
  測試連線與狀態燈，以及 nginx 最後一次成功檢查的時間。
- 「**CrowdSec 防護**」頁的 **WAF 事件**分頁列出被 AppSec WAF 命中的請求。nginxWebUI 每分鐘用 machine 帳號從 CrowdSec
  抄一次 WAF alert（沒填 machine 密碼就不同步，已存的事件照樣顯示），保留 30 天（分頁上可改，每天 03:40 清理）。
  同一個請求同時命中已知漏洞規則與 CRS 時算一個事件。`nginxwebui-crowdsec` image 最多保留 50000 筆 alert、7 天；
  同步中斷過、而 CrowdSec 已經沒有中斷前的 alert 時，分頁會標示這段期間可能不完整。IP 查詢也會列出該 IP 最近 10 筆 WAF 事件。
- 後台加的封鎖 reason 一律 `nginxwebui:` 開頭。crowdsec image 烤進去的 `profiles.yaml` 已設定排除它們、不通報給
  AbuseIPDB；這點以設定檔檢查驗證，未對 AbuseIPDB 實際送測。

**注意事項**

- 站台或 location 自己寫了 `access_by_lua_*` 指令時，該範圍內會取代全站的 bouncer（nginx 不會合併不同層級的
  `access_by_lua_*`）。要保留防護，在自己的區塊開頭呼叫 `require("nwu_crowdsec").access()`。
- 用 `return` 回應的 location（例如轉址）在 access 階段之前就結束，bouncer 看不到這些請求。
- 把自己的 `/etc/crowdsec` bind-mount 進 crowdsec 容器，會蓋掉 image 內烤好的 hub 內容（日誌解析器、情境、AppSec
  規則）。請沿用 image 內的 `/etc/crowdsec`，或自行安裝同樣的 collection。
- 在 http 參數或模板自訂 `resolver` 會取代內建的 `127.0.0.11`，所以它必須能解析 compose 服務名 `crowdsec`；
  否則請把 `CROWDSEC_LAPI_URL`／`CROWDSEC_APPSEC_URL` 改成 IP 位址。
- 可在 `docker/.env` 選填 `ABUSEIPDB_API_KEY`，讓 CrowdSec 把封鎖回報給 AbuseIPDB（到 abuseipdb.com 註冊，
  Account → API Keys → Create Key）。

**從 traefik bouncer 架構升級**（舊版：有 `crowdsec-bouncer` service 與 `auth_request` 模板）

- crowdsec 資料卷裡已經有名為 `nginx` 的 bouncer，新版啟動時不會再用金鑰註冊。沿用原本的 `CROWDSEC_BOUNCER_KEY`；
  要換新金鑰，先 `docker exec nginxwebui-crowdsec cscli bouncers delete nginx`，再 `docker compose up -d`。
- 舊的 `nginxwebui-bouncer` 容器已不在 compose 檔裡，用 `docker compose --profile security up -d --remove-orphans`
  移除（或 `docker rm -f nginxwebui-bouncer`）。
- 種子模板「CrowdSec Auth Request」指向一個從未存在的 location，升級時會自動移除（使用者改過的保留）。升級後請套用一次設定。
- 舊版 `docker/.env.example` 附了一行未註解的 `CROWDSEC_BOUNCER_KEY=your-bouncer-key-here`。只跑核心服務（沒啟用
  `security` profile）而且複製過它的部署，請把 `.env` 裡的 `CROWDSEC_BOUNCER_KEY` 清空；這個範例值本來就會被忽略，
  bouncer 維持停用。若 `security` 部署真的把這個範例值當成金鑰在用，請用 `openssl rand -hex 32` 產生新金鑰填進 `.env`，
  再照上面更換金鑰的步驟做（`docker exec nginxwebui-crowdsec cscli bouncers delete nginx`、`docker compose up -d`，
  然後套用設定）。

---

## nginx 文件 MCP 服務

一個唯讀的 [MCP](https://modelcontextprotocol.io/) 端點，把 nginx 官方指令文件提供給 AI 助理查，
讓它照文件回答而不是憑記憶。索引在啟動時從打包進 jar 的 150 頁文件建立 —— **969 條指令定義 /
803 個相異名稱 / 99 個模組 / 15 個 context** —— 全程不連外網。

五個唯讀工具：`nginx_directive`（精準查詢單一指令）、`nginx_search`（全文搜尋）、
`nginx_module`（列出某模組的所有指令）、`nginx_context`（反查 `location`、`server`、`upstream` 等
context 裡能合法使用哪些指令）、`nginx_check_config`（拿設定草稿裡的**指令與區塊位置**對照文件檢查 context）。

**`nginx_check_config` 檢查什麼、不檢查什麼。** 它逐行讀設定，靠追蹤大括號知道每一行落在哪個區塊，
然後檢查**指令行**：這是不是真的指令、目前這一層是不是文件允許的 context。開區塊那一行在推進堆疊之前
也用同一套規則檢查，所以區塊開錯位置——`if { }` 直接寫在 `http` 底下、`server { }` 寫在 `location` 裡、
`upstream { }` 寫在 `server` 裡——同樣會被報出來。不檢查的是語法細節與參數值：context 正確但參數亂寫
會通過。文件裡沒有的區塊名（第三方模組的 `geoip2 { }`）一律當作看不懂，整層內容保持沉默。
大括號追蹤同時也是「回報看起來斬釘截鐵、卻仍可能是錯的」
的原因：括號不平衡時，從不平衡那一點之後每一行都會被算在錯的區塊裡；而**括號即使完全平衡也可能出錯**
——只要 `}` 沒有自己獨佔一行。`} }`、`}}`、`} location /b {` 這幾種寫法已經追蹤得對，行尾的 `}`
（`listen 80; }`）則還沒有。因此但書講的是「`}` 與其他內容寫在同一行」這**整類**情形，而不是列舉特定
寫法——列舉一旦漏掉某種寫法，反而等於替它背書；但書並附上一個涵蓋整類的驗證方式：把每個 `}` 拆成
獨立一行再檢查一次，兩次結果一致才代表判斷可信。**左**大括號與其他內容同行（`server { listen 80;`）
則走另一條路：那一層直接轉為看不懂，深度跟著對齊、裡面的內容不報而不是報錯的。而且沒有回報永遠
不等於設定正確——這個工具只講能確定的事，其餘一律刻意保持沉默。

### 如何啟用

**這個端點預設是關閉的。** 只有啟動時加上 `--mcp.token=<token>` 才會存在，而這個 token 同時就是
client 必須出示的憑證。沒加這個參數時 `/mcp` 一律回 `404`，文件索引也完全不會被解析 ——
既有部署升級後行為零變化。

token 自己挑一個難猜的字串即可（`openssl rand -hex 16` 產生的就很適合）。

**跑 jar：**

```bash
java -jar -Dfile.encoding=UTF-8 \
     target/nginxWebUI-*.jar \
     --server.port=8080 \
     --project.home=./dev-home/ \
     --mcp.token=REPLACE_WITH_YOUR_TOKEN
```

**Docker Compose：** `docker/docker-compose.yml` 的 `BOOT_OPTIONS` 已帶 `--mcp.token=${MCP_TOKEN:-}`。
在 `docker/.env`（或 stack 管理工具的環境變數）設定 `MCP_TOKEN`，再 `docker compose up -d`。
留空則端點維持關閉。

```bash
MCP_TOKEN=REPLACE_WITH_YOUR_TOKEN
```

> **為什麼用啟動參數而不是環境變數。** 設定鍵是 `mcp.token`，中間那個點讓它**不是合法的 POSIX shell
> 識別字**：`export mcp.token=...` 在 sh/bash 會直接語法錯誤。在沒有 shell 介入的地方它仍然可以用環境變數
> 給 —— compose 的 `environment:` 條目、或 `docker run -e mcp.token=...` —— 但啟動參數哪裡都能用，優先用它。

啟用之後，打 `/mcp` 必須帶 header `Authorization: Bearer <token>`；沒帶或帶錯一律 `401`。
傳輸走 streamable-stateless HTTP，所以裸 `POST` 直接回純 JSON —— 不需要 session 握手，也沒有 SSE 包裝。

要確認有沒有起來，跟它要一次工具清單：

```bash
curl -s -X POST http://localhost:8080/mcp \
     -H 'Accept: application/json, text/event-stream' \
     -H 'Content-Type: application/json' \
     -H 'Authorization: Bearer REPLACE_WITH_YOUR_TOKEN' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

端點正常的話會回一個列出五個工具的 JSON 物件。

> **`Accept` 這個 header 是必要的，而且兩種型態都要列。** MCP streamable 規格要求 client 必須同時接受
> `application/json` **與** `text/event-stream`；不帶這個 header、或只寫 `application/json`，
> 請求會被擋成 **`400` 且 body 完全是空的** —— 不會告訴你原因。MCP client 自己會帶對，
> 所以這個坑只有在用 curl 手動測試時才會踩到。

### client 端怎麼設定

專案根目錄的 [`.mcp.json`](./.mcp.json) 已經幫 Claude Code 註冊好這個 server。它讀兩個環境變數，
所以 token 不會進版控：

| 變數 | 預設 | 說明 |
|---|---|---|
| `NGINX_WEBUI_MCP_TOKEN` | 無 —— **必填** | 必須與啟動時 `--mcp.token` 的值一致 |
| `NGINX_WEBUI_MCP_URL` | `http://localhost:12300/mcp` | `12300` 只是 Docker Compose 對外映射的 port。直接跑 jar 的話要改成 `--server.port` 給的那個，通常是 `http://localhost:8080/mcp` |

這兩個名字都是正常的 shell 識別字，啟動 client 前照一般方式 export 即可：

```bash
export NGINX_WEBUI_MCP_TOKEN=REPLACE_WITH_YOUR_TOKEN
export NGINX_WEBUI_MCP_URL=http://localhost:8080/mcp   # 不是走 Compose 那個 port 才需要設
```

---

## 升級

```bash
git switch release
git pull --ff-only origin release
cd docker
docker compose pull
docker compose up -d
```

> **`keepalived` 改為預設啟動**：部署目錄放的是自己複製的 `docker-compose.yml` 時，要換成目前的檔案一次，再執行
> `docker compose up -d`；只拉新 image 不會多出這個服務。它在設定[兩台主備與 VIP](#兩台主備與-vip) 之前只待命，
> 也不再需要 compose profile。

> **2026-06-30 行為變更（monitoring 移除）**：Loki / Promtail / Grafana 三個 sidecar 已從專案完全移除（nginx 內建 access/error log 已足夠排查；CrowdSec 直接讀 nginx log volume，不再經 Loki 中介）。若你原本有跑 monitoring profile：升級後 `docker compose up -d` 不再啟動這三個 service，現存的 `nginxwebui_loki_data` / `nginxwebui_grafana_data` volume 可手動 `docker volume rm` 清理。CrowdSec 從 `--profile security` 啟動的行為不變。

> **CrowdSec Lua bouncer（取代 traefik bouncer）**：原本有跑 `security` profile 的部署，請先看
> [從 traefik bouncer 架構升級](#crowdsec-防護)（沿用 bouncer 金鑰、移除舊的 `nginxwebui-bouncer` 容器）。

> **PostgreSQL 密碼改由 `.env` 設定（破壞性變更）**：`docker-compose.yml` 不再寫死資料庫密碼，`.env` 的
> `POSTGRES_PASSWORD` 改為必填，沒填 `docker compose` 會直接報錯。既有的資料卷是用舊的預設密碼初始化的，
> 從 5.6.0（含）以前升級時要在 `.env` 加上 `POSTGRES_PASSWORD=nginxwebui123`。要換新密碼：先執行
> `docker exec nginxwebui-postgres psql -U nginxwebui -c "ALTER USER nginxwebui PASSWORD '新密碼';"`，再把新密碼填進
> `.env` 後 `docker compose up -d`。只改 `.env` 不會改到資料庫裡的密碼。

PostgreSQL schema 由 SqlHelper（自製 ORM）**CodeFirst 自動 ALTER TABLE** 加新欄位，**不需手動 migration**。

---

## 開發指南

- [`CLAUDE.md`](./CLAUDE.md) — 完整開發環境設置、技術棧、目錄結構、SqlHelper 速查、Solon DI 註解規範、release 流程
- [`docs/superpowers/plans/`](./docs/superpowers/plans/) — 所有 design 文件 + 實作報告
- [`tests/e2e/`](./tests/e2e/) — Playwright E2E 測試（118 個 spec）

```bash
# 開發環境
npm install && npx playwright install --with-deps chromium
mvn clean package -DskipTests # 第一次建置會一併下載 Node 24 並建置 Vue 前端（frontend/）
npm run test:fast -- 82-spa-http  # 日常只跑相關 spec（headless），push 後由 CI 跑全套
npm test                          # 僅供展示錄影（headed + slowMo 1200 ms），速度較慢
```

---

## Release 歷史（近期）

| Tag | 主軸 |
|---|---|
| **[v5.9.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.9.0)** | 其餘主要管理頁面改用 Vue 3 全新介面（參數模板、站台資源、負載平衡、Stream、遠端節點、日誌、匯入匯出、SSO、管理員）；網址加 `?legacy=1` 可暫時回到舊頁，新頁面載入失敗時也會自動回退。安全強化：設定寫入與 nginx 路徑防護（移除通用設定鍵端點，已登入的管理員不再能改寫 nginx／AI／SSO 設定或讀出存放的密鑰；已儲存的 nginx 執行檔／設定檔／工作目錄路徑會在使用前驗證）、SSO 驗證收緊（回呼要求 `state`、網址會驗證，升級後須重新確認並儲存一次 SSO 設定）、upstream 的名稱／負載策略／位址／埠等欄位在儲存前驗證 |
| [v5.8.9](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.9) | 重新發布 E-535／E-537／E-538／E-540／E-542 修正並附上 Release assets：發布流程會把建置好的 JAR 掛到 GitHub Release，CrowdSec 國家 E2E 不再與頁面啟動競態（i18n 字典每個文件只載入一次），批量輸入把 `if { ... }`、`map { ... }` 區塊合併成一筆參數，校驗時建立 `temp/logs/`，所有校驗入口共用同一把有逾時的 `nginx -t` 鎖，管理端 Cookie 加上 `Secure`，只在確認的 HTTPS 送出 HSTS（先以 300 秒試行再套用一年預設值）。v5.8.8 已含相同修正，但其不可變更的 Release 發布時沒有 assets |
| [v5.8.8](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.8) | 批量輸入把 `if { ... }`、`map { ... }` 區塊合併成一筆參數，產生的設定不再多出 `{;`、`} ;`（舊的逐行資料也一併修正），且 `;`、`{`、`}` 後緊接的 `#` 現在算註解、字中間的 `#` 仍為字面值；校驗時建立 `temp/logs/`，`nginx -t -p temp/` 可通過，所有校驗入口共用同一把有逾時的 `nginx -t` 鎖，卡住的校驗會釋放鎖而不拖住儲存；管理端 Cookie 加上 `Secure`，只在確認的 HTTPS（直連 TLS 或明確列出的可信代理）送出 HSTS，文件說明先以 300 秒試行再套用一年預設值；v5.8.7 因其不可變更的 Release 未附上 assets 而跳過，v5.8.8 重新發布相同修正 |
| [v5.8.3](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.3) | WAF 規則調整與 WAF 事件後續修正＋E2E 穩定化 |
| [v5.8.2](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.2) | 依賴升級（alpine 3.25、CI actions）|
| [v5.8.1](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.1) | Dashboard 2D 世界地圖＋側邊欄／狀態頁顯示修正 |
| [v5.8.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.0) | AI 協助修正 nginx 設定語法＋http map 區塊設定區 |
| [v5.7.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.7.0) | Dashboard 站點 QPS（stub_status）＋PostgreSQL 密碼改由 `.env`（破壞性）|
| [v5.2.8](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.8) | nginx 官方文件在地化＋程式碼安全工具：822 個程式碼範例從引用塊轉為 code fence，以字元級內容指紋把關；另修 138 處機器翻譯損壞 |
| [v5.2.7](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.7) | 全域 http 參數面板移至 http 參數配置頁；header GeoIP 狀態改為 2x2 grid |
| [v5.2.6](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.6) | 修復全站儲存死鎖（`nginx -t` 前置檢查逾時）＋ DenyAllow 改為全站自動生效，取消逐站綁定 |
| [v5.2.5](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.5) | 安全修復（CodeQL：zip-slip path traversal / DOM XSS / 敏感資訊入 log）+ 依賴升級收齊 |
| [v5.2.4](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.4) | CI 發版自動建 GitHub Release（不再手動補、頁面不再落後）|
| [v5.2.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.0) | GeoIP DB 模組：header 顯示 Country/City/ASN MMDB build date + 手動下載 |
| [v5.1.1](https://github.com/elf-express/nginxWebUI/releases/tag/v5.1.1) | 自建 sidecar baked images（config 燒進 image）+ CI matrix build；目前為 **2 個自建 image**（nginxwebui + nginxwebui-crowdsec）|
| [v5.1.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.1.0) | Sidecar baked image 自包含部署（config 燒進 image）+ `deploy/` 改名 `docker/` + compose 移除 init.* 預設 + 品牌 Logo 上傳 |
| [v5.0.13](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.13) | UI 大改造：modal layout + template picker + 黑名單 CSV 多選 |
| [v5.0.12](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.12) | DenyAllow URL fetch redirect-follow + 最後更新時間 column |
| [v5.0.11](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.11) | URL 抓取 IP 自動去重 |
| [v5.0.10](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.10) | DenyAllow JS 放寬：URL 非空允許 IP empty 提交 |
| [v5.0.7](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.7) | DenyAllow URL 每日自動抓 + 預設國家白名單 + Grafana menu link |
| [v5.0.6](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.6) | ASN tab 進防護憑證 + SpecSnap inspector + port 12300 |
| [v5.0.4](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.4) | dev/release pipeline 建立 |

完整 changelog: https://github.com/elf-express/nginxWebUI/releases

---

## 授權與致謝

**License:** MIT

**原作者:** [cym1102](https://gitee.com/cym1102)（[gitee.com/cym1102/nginxWebUI](https://gitee.com/cym1102/nginxWebUI)）— 此 fork 的所有核心功能（nginx 設定產生、反向代理、acme.sh 證書、SqlHelper ORM 等）皆來自上游。

**Fork 維護:** [elf-express](https://github.com/elf-express)（ELF International Express）

**問題 / PR:** https://github.com/elf-express/nginxWebUI/issues

**上游問題:** QQ 群 560797506（cym1102 維護）
