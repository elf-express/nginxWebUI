# Docker 容器構建與部署方案

> **PARTIALLY SUPERSEDED 2026-06-30:** Monitoring stack (Loki / Promtail / Grafana) has been removed from the project. 本文件涉及 Loki / Promtail / Grafana 的章節已失效。CrowdSec / PostgreSQL / nginxwebui 部分仍適用。當前部署實況以 [README.md](../../../README.md) 與 [CLAUDE.md](../../../CLAUDE.md) 為準。

> 本方案為**強制性**標準，所有容器構建必須遵守。

## 一、Stack 架構

```
┌──────────────────────────────────────────────────────────────┐
│                   Nginx Web UI Docker Stack                    │
├──────────────┬──────────┬─────────────┬─────────────────────┤
│  nginxwebui  │ postgres │  日誌監控    │  安全防護            │
│  :8080       │ PG 18    │             │                     │
│  :80 / :443  │ (內部)   │ promtail    │ crowdsec            │
│              │          │   ↓         │   ↓                 │
│              │          │ loki        │ crowdsec-bouncer    │
│              │          │   ↓         │   → AbuseIPDB 回報  │
│              │          │ grafana     │                     │
│              │          │ :3000       │                     │
└──────────────┴──────────┴─────────────┴─────────────────────┘
```

### 安全防護鏈路（請求處理順序）
![1774286376233](image/docker-guide/1774286376233.png)![1774286377876](image/docker-guide/1774286377876.png)![1774286384942](image/docker-guide/1774286384942.png)
```
外部請求 → Nginx
  → 第一層：GeoIP 國家封鎖（map + if，O(1) hash，最快）
  → 第二層：IP 黑白名單（deny/allow）
  → 第三層：CrowdSec Bouncer（auth_request，行為分析）
  → 通過 → 代理到後端服務
```

### 日誌鏈路

```
Nginx access_log → nginxwebui_log volume
  → Promtail 收集 → Loki 儲存 → Grafana 顯示
  → CrowdSec 讀取 → 分析攻擊模式 → 自動封鎖 + 回報 AbuseIPDB
```

| 服務             | 鏡像                               | 端口          | 用途          |
| ---------------- | ---------------------------------- | ------------- | ------------- |
| nginxwebui       | ghcr.io/elf-express/nginxwebui     | 8080, 80, 443 | Nginx 管理 UI |
| postgres         | postgres:18-alpine                 | 內部 5432     | 資料庫        |
| loki             | grafana/loki:3.5.0                 | 內部 3100     | 日誌存儲      |
| promtail         | grafana/promtail:3.5.0             | 內部          | 日誌收集      |
| grafana          | grafana/grafana:11.6.0             | 3000          | 日誌圖表      |
| crowdsec         | crowdsecurity/crowdsec             | 內部 8080     | 威脅偵測      |
| crowdsec-bouncer | fbonalair/traefik-crowdsec-bouncer | 內部 8181     | IP 攔截       |

## 二、部署指南

### 部署檔案清單

所有部署檔案已打包在 `deploy/` 目錄，部署到任何環境（LXC / VM / 實體機）只需要以下 **9 個檔案**：

```
deploy/
├── docker-compose.yml              # Stack 編排
├── .env.example                    # 敏感設定範本（複製為 .env）
├── promtail-config.yml             # Promtail 日誌收集配置
├── grafana-datasources.yml         # Grafana 數據源自動配置
├── grafana-dashboards.yml          # Grafana Dashboard 自動載入
├── grafana-nginx-dashboard.json    # Nginx 監控儀表板
└── crowdsec/
    ├── acquis.yml                  # CrowdSec 日誌來源設定
    ├── abuseipdb.yaml              # AbuseIPDB 回報設定
    └── profiles.yaml               # CrowdSec 告警處理設定
```

**不需要**原始碼、Dockerfile、JAR 檔 — Image 從 ghcr.io 拉取。

### 方式 A：從 GitHub 拉取（推薦）

在目標機器上直接從 GitHub 拉取 `deploy/` 目錄，不會下載原始碼：

```bash
# 1. 用 sparse-checkout 只拉 deploy/ 目錄
cd /opt
git clone --depth 1 --filter=blob:none --sparse \
  https://github.com/elf-express/nginxWebUI.git nginxwebui
cd nginxwebui
git sparse-checkout set deploy

# 2. 把 deploy/ 內容搬到當前目錄，清除 git
cp -r deploy/* . && cp -r deploy/crowdsec . && rm -rf deploy .git

# 3. 設定敏感資訊
cp .env.example .env
nano .env   # 填入 CROWDSEC_BOUNCER_KEY 和 ABUSEIPDB_API_KEY

# 4. 啟動
docker compose up -d

# 5. 確認所有服務健康
docker compose ps
```

升版時重新拉取即可（volume 資料會保留）：

```bash
cd /tmp
git clone --depth 1 --filter=blob:none --sparse \
  https://github.com/elf-express/nginxWebUI.git nginxwebui-update
cd nginxwebui-update && git sparse-checkout set deploy
cp -r deploy/* /opt/nginxwebui/ && cp -r deploy/crowdsec /opt/nginxwebui/
rm -rf /tmp/nginxwebui-update
cd /opt/nginxwebui && docker compose up -d
```

### 方式 B：從開發機 SCP 傳送

```bash
# 1. 從開發機一條指令傳送整個 deploy 目錄
scp -r deploy/* root@目標IP:/opt/nginxwebui/
# 2. 在目標機器設定敏感資訊
cd /opt/nginxwebui
cp .env.example .env
nano .env   # 填入 CROWDSEC_BOUNCER_KEY 和 ABUSEIPDB_API_KEY

# 3. 啟動
docker compose up -d

# 4. 確認所有服務健康
docker compose ps
```

### .env 檔案內容

```bash
# CrowdSec Bouncer 金鑰（首次部署後從 CrowdSec 取得）
CROWDSEC_BOUNCER_KEY=your-bouncer-key-here

# AbuseIPDB API 金鑰（從 abuseipdb.com 取得）
ABUSEIPDB_API_KEY=your-api-key-here
```

**安全提醒：** `.env` 包含敏感金鑰，不要上傳到 Git。

### 首次部署後設定

1. **登入 Nginx Web UI** — `http://目標IP:8080`
2. **設定管理員帳號密碼**
3. **啟用配置** — 校驗 → 替換 → 重新裝載
4. **登入 Grafana** — `http://目標IP:3000`（admin/admin），修改密碼
5. **確認 CrowdSec**：
   ```bash
   docker exec nginx-webui-5.0.3-crowdsec cscli bouncers list
   docker exec nginx-webui-5.0.3-crowdsec cscli collections list
   ```

## 三、命名規範（強制）

### container_name

```
{專案名}-{版本號}             ← 主服務
{專案名}-{版本號}-{服務名}    ← 其他服務
```

例：

```
nginx-webui-5.0.3
nginx-webui-5.0.3-postgres
nginx-webui-5.0.3-loki
nginx-webui-5.0.3-promtail
nginx-webui-5.0.3-grafana
nginx-webui-5.0.3-crowdsec
nginx-webui-5.0.3-bouncer
```

### volume name

```
{專案名}_{用途}_data
```

例：

```
nginxwebui_data
nginxwebui_log
nginxwebui_postgres_data
nginxwebui_loki_data
nginxwebui_grafana_data
nginxwebui_crowdsec_data
nginxwebui_waf
```

### 升版時

只改 container_name 的版本號，volume 名稱**不變**（資料保留）。

## 四、啟動順序（強制）

```
1. postgres    ──健康檢查通過──→  2. nginxwebui
3. loki        ──健康檢查通過──→  4. grafana
                                  5. promtail
6. crowdsec    ──健康檢查通過──→  7. crowdsec-bouncer
```

> 註：3–7（loki / grafana / promtail / crowdsec / bouncer）自 5.2.x 起改為 profile-gated（monitoring / security）；預設 `docker compose up -d` 只起 1–2（nginxwebui + postgres），開了對應 profile 才套用上述順序。

### 健康檢查配置

| 服務       | 檢查方式                                  | 間隔 | 啟動等待 |
| ---------- | ----------------------------------------- | ---- | -------- |
| postgres   | `pg_isready -U nginxwebui`              | 10s  | 10s      |
| nginxwebui | `curl -sf http://localhost:8080`        | 30s  | 30s      |
| loki       | `wget -qO- http://localhost:3100/ready` | 15s  | 20s      |
| crowdsec   | `cscli version`                         | 15s  | 30s      |

### depends_on 規則

- **必須**使用 `condition: service_healthy`
- **禁止**只寫 `depends_on: - xxx`（不等健康檢查）

## 五、Volume 架構

```
nginxwebui_data     → /home/nginxWebUI         # 應用資料（配置、資料庫備份）
nginxwebui_log      → /home/nginxWebUI/log      # Nginx 日誌（共享給 Promtail/CrowdSec）
                    → /var/log/nginx（Promtail/CrowdSec 讀取端）
nginxwebui_postgres_data → /var/lib/postgresql/data
nginxwebui_loki_data     → /loki
nginxwebui_grafana_data  → /var/lib/grafana
nginxwebui_crowdsec_data → /var/lib/crowdsec/data
nginxwebui_waf      → nginxwebui 容器 /home/nginxWebUI/crowdsec-waf（讀寫）、crowdsec 容器 /nwu-waf
                      （WAF 規則調整：規則目錄、自訂 appsec-config、套用結果；nginxwebui 一律掛載，crowdsec 的監看程式只在 security profile 使用）
# /etc/crowdsec 改單檔 bind mount（docker/crowdsec/*.yaml → 容器 /etc/crowdsec/...），不再用 named volume
```

**重點：** `nginxwebui_log` 是日誌共享 volume，Nginx Web UI 寫入，Promtail 和 CrowdSec 以 `:ro` 唯讀掛載。

### ⚠️ Volume 資料保護（必讀）

管理員帳號、Nginx 配置、資料庫內容全部存在 Volume 裡。**以下操作會永久刪除所有資料：**

| 指令 | 資料安全？ | 說明 |
|------|-----------|------|
| `docker compose down` | ✅ 安全 | 只移除容器，Volume 保留 |
| `docker compose restart` | ✅ 安全 | 重啟容器 |
| `docker compose up -d` | ✅ 安全 | 啟動/重建容器，自動掛回既有 Volume |
| `docker compose down -v` | ❌ **刪除所有資料** | `-v` 會連同 Volume 一起刪除 |
| `docker volume prune` | ❌ **刪除閒置 Volume** | 容器停止時 Volume 算閒置 |
| `docker system prune --volumes` | ❌ **刪除閒置 Volume** | 同上 |

**升版/重啟的正確做法：**

```bash
docker compose down          # 停止並移除容器（Volume 保留）
docker compose pull          # 拉取新 image
docker compose up -d         # 重新啟動（自動掛回 Volume，資料完整）
```

**確認資料是否還在：**

```bash
# 檢查 PostgreSQL 有沒有管理員帳號
docker exec nginx-webui-5.0.3-postgres psql -U nginxwebui -c "SELECT count(*) FROM admin;"
# 回傳 1 以上 = 資料還在，回傳 0 = 資料庫是空的
```

## 六、環境變數

### nginxwebui

| 變數             | 默認值         | 說明                     |
| ---------------- | -------------- | ------------------------ |
| `JVM_XMX`      | `256m`       | JVM 最大堆記憶體         |
| `BOOT_OPTIONS` | （見 compose） | 啟動參數（資料庫連線等） |

### postgres

| 變數                  | 值                | 說明                       |
| --------------------- | ----------------- | -------------------------- |
| `POSTGRES_DB`       | `nginxwebui`    | 資料庫名                   |
| `POSTGRES_USER`     | `nginxwebui`    | 用戶名                     |
| `POSTGRES_PASSWORD` | 取自 `.env`（必填） | 密碼，沒填 compose 不會啟動 |

### grafana

| 變數                           | 值        | 說明                         |
| ------------------------------ | --------- | ---------------------------- |
| `GF_SECURITY_ADMIN_USER`     | `admin` | 管理員帳號                   |
| `GF_SECURITY_ADMIN_PASSWORD` | `admin` | 管理員密碼（正式環境請修改） |

### crowdsec

| 變數                  | 說明                                                     |
| --------------------- | -------------------------------------------------------- |
| `COLLECTIONS`       | 安裝的偵測規則集（nginx, http-cve, base-http-scenarios） |
| `BOUNCER_KEY_nginx` | Bouncer 認證金鑰（從 .env 讀取）                         |
| `ABUSEIPDB_API_KEY` | AbuseIPDB 回報金鑰（從 .env 讀取）                       |

## 七、開發者構建流程

### 完整流程圖

```text
開發分支修改、測試 → PR 合進 dev（只 build/test）
  → 維護者確認 CI 與提交清單 → release 從 origin/dev 快轉
  → 人在 origin/release 建 annotated vX.Y.Z tag 並推送
  → release.yml 核對 tag/pom/release 與該提交的 ci（不重跑測試）
  → 直接版本閘控發布 nginxwebui + nginxwebui-crowdsec（linux/amd64）與 GitHub Release
  → 維護者確認後 main 從 origin/release 快轉
  → 部署機 docker compose pull && docker compose up -d
```

分支與逐步確認規範見 [BRANCHING.md](../../../BRANCHING.md)，完整發版流程見
[release-flow.md](../../memory/release-flow.md)。

### 本機開發（Windows）

```bash
# 1. 編譯
mvn clean package -DskipTests

# 2. 本機 Docker 啟動（使用 dev 覆蓋檔從原始碼 build image）
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build

# 3. 確認所有服務健康
docker compose ps

# 4. 跑自動化測試
npm test

# 5. 看測試報告
npm run report
```

### 手動構建 Docker Image

```bash
# 1. 編譯 JAR（必須先做，Dockerfile 會 COPY target/*.jar）
mvn clean package -DskipTests
# 記憶體不夠實
MAVEN_OPTS="-Xmx512m" mvn clean package -DskipTests
# 2. 構建 image
docker build -t ghcr.io/elf-express/nginxwebui:5.0.3 .

# 3. 登入 GitHub Container Registry
echo $GITHUB_TOKEN | docker login ghcr.io -u 你的帳號 --password-stdin

# 4. 推送
docker push ghcr.io/elf-express/nginxwebui:5.0.3
docker tag ghcr.io/elf-express/nginxwebui:5.0.3 ghcr.io/elf-express/nginxwebui:latest
docker push ghcr.io/elf-express/nginxwebui:latest
```

### CI/CD 自動構建（GitHub Actions）

`.github/workflows/build.yml` 在 push `dev`／`hotfix/**` 或 PR 時跑測試；快轉 `release` 不重跑測試。
`.github/workflows/release.yml` 在人推送 `v*` tag 或手動指定既有 tag 時，核對 pom project version、release 祖先關係
與該提交最新的 `ci` 已通過，再發布兩個 linux/amd64 image 與 GitHub Release，不重跑測試。已存在的映像版本不重發。
兩個 workflow 都不自行建立或推送 tag。

### 關鍵檔案說明

| 檔案                            | 用途                                           |
| ------------------------------- | ---------------------------------------------- |
| `Dockerfile`                  | 基於 Alpine 3.22，安裝 Nginx + JRE8 + 所有模組 |
| `entrypoint.sh`               | 容器啟動入口，用 tini + exec java              |
| `scripts/update-geoip-cf.sh`  | 定期更新 GeoIP 資料庫 + Cloudflare IP          |
| `.github/workflows/build.yml` | CI 測試（build、E2E、映像測試，彙總為 `ci`）   |
| `.github/workflows/release.yml` | 核對 tag 與 `ci` 後發布 image 與 GitHub Release |
| `pom.xml`                     | Maven 配置，版本號在這裡改                     |

### 升版 Checklist

1. 確認版號，在從最新 origin/dev 開出的開發分支執行 `scripts/release.sh X.Y.Z`，只改 pom 並 commit。
2. 開 `chore(release): vX.Y.Z` PR 進 dev，由 Eddie 用 merge commit 合併。
3. 查目標提交的最新 check runs，全綠且取得確認後才把 release 從 origin/dev 快轉。
4. 分別確認在 origin/release 建 annotated tag 與推送該 tag。
5. 驗證 tag workflow、兩個 image manifest 與 GitHub Release；確認後 main 從 origin/release 快轉。
6. 部署機從 release 取得 compose，執行 `docker compose pull && docker compose up -d`。

## 八、日常操作（部署環境）

### CrowdSec 管理

```bash
# 查看警報
docker exec nginx-webui-5.0.3-crowdsec cscli alerts list

# 查看被封鎖的 IP
docker exec nginx-webui-5.0.3-crowdsec cscli decisions list

# 手動封鎖 IP
docker exec nginx-webui-5.0.3-crowdsec cscli decisions add --ip 1.2.3.4

# 解除封鎖
docker exec nginx-webui-5.0.3-crowdsec cscli decisions delete --ip 1.2.3.4

# 查看偵測統計
docker exec nginx-webui-5.0.3-crowdsec cscli metrics
```

### Grafana 查看日誌

1. 開啟 `http://目標IP:3000`
2. Explore → Data source: Loki
3. 查詢：`{job="nginx"}`

### 一般操作

```bash
# 查看日誌
docker logs nginx-webui-5.0.3
docker logs nginx-webui-5.0.3-crowdsec

# 重啟單一服務
docker compose restart nginxwebui

# 停止全部
docker compose down

# ⚠️ 停止並刪除所有資料（管理員帳號、Nginx 配置全部消失！）
# docker compose down -v    ← 除非你真的要重來，否則永遠不要用
```

### 升版流程

```bash
# 1. 修改 docker-compose.yml 的 image 版本號和 container_name
# 2. 停止舊容器（不加 -v！！Volume 會保留）
docker compose down
# 3. 拉新 image + 啟動（資料自動保留）
docker compose pull
docker compose up -d
# 4. 確認健康
docker compose ps
```

> ⚠️ 絕對不要用 `docker compose down -v`，`-v` 會刪除所有 Volume 資料！

## 九、entrypoint.sh 規範

```bash
#!/bin/sh
cd /home
exec java -Xmx${JVM_XMX:-256m} -jar -Dfile.encoding=UTF-8 nginxWebUI.jar ${BOOT_OPTIONS}
```

**強制要求：**

- 換行符必須為 **LF**（不可用 CRLF）
- Windows 環境修改後執行：`sed -i 's/\r$//' entrypoint.sh`
- 使用 `exec` 確保 Java 進程接收信號
- 使用 `${JVM_XMX:-256m}` 支持環境變數覆蓋

## 十、Dockerfile 規範

### 必要元素

- `HEALTHCHECK` — 必須配置
- `VOLUME` — 數據目錄必須掛載
- `ENTRYPOINT` — 使用 `tini` 作為 init 進程
- `ENV` — 時區、語言、JVM 參數

### 不可包含

- 測試檔案（tests/）
- 開發工具（node_modules/）
- IDE 配置（.idea/, .vscode/）

## 十一、.dockerignore

```
.git
.idea
.vscode
node_modules
tests/
docs/
*.md
.claude/
.playwright-mcp/
captcha_code.txt
```
