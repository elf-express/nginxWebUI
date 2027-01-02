# nginxWebUI · elf-express fork

> Web UI for managing nginx — security-hardened fork with GeoIP / CrowdSec

**繁體中文** · [README_TW.md](./README_TW.md)　**English** · this file

---

## What is this?

[nginxWebUI](https://github.com/cym1102/nginxWebUI) is an open-source nginx configuration UI by [cym1102](https://gitee.com/cym1102). The upstream version is feature-complete but **runs as a single container, has no observability, no security hardening, and ships dated UI**.

**This fork ([elf-express/nginxWebUI](https://github.com/elf-express/nginxWebUI)) evolves it into a production-grade deployment:**

| Aspect | Upstream cym1102 | elf-express fork |
|---|---|---|
| **Database** | SQLite (single file) | **PostgreSQL 18-alpine** (multi-container, backup-ready) |
| **Security** | IP allow/deny lists only | + **CrowdSec** IDS, + **GeoIP2** country blocking, + **ASN** blocking, + **auto-fetch from URL** for multiple lists |
| **Locale** | Simplified Chinese primary | **Traditional Chinese primary** (zh-CN / zh-TW / en-US) |
| **Frontend** | Pure Layui + jQuery | + **Vue 3 + ant-design-vue** for all admin pages |
| **CI/Release** | Manual jar build | **GitHub Actions** human-pushed `v*` tag → `release.yml` first confirms the tagged commit's tests (`ci`) already passed → version-gated image build (linux/amd64) → ghcr.io |
| **Dev workflow** | Original author’s workflow | **dev → release → main**, version PRs, human-created annotated tags on release; `scripts/release.sh` bump + commit |

> Not a replacement — **complementary**: use upstream for minimal single-host deployment; use this fork for enterprise observability and security hardening.

---

## Quick start

### Docker Compose full stack (recommended)

```bash
git clone --branch release https://github.com/elf-express/nginxWebUI.git
cd nginxWebUI/docker          # release is the stable deployment source
docker compose up -d          # image defaults to :latest, always tracks latest release
```

Open browser → **http://localhost:12300** → first launch walks you through the admin-setup wizard (no built-in default password)

The core services start by default, together with `keepalived`, which stays idle until you set up a primary/backup pair. CrowdSec is opt-in via the compose profile `security`:

| Service | Port | Purpose | Default |
|---|---|---|---|
| **nginxwebui** | 12300:8080 / 80 / 443 | Main app | ✅ |
| postgres | 5432 | Database | ✅ |
| crowdsec | — (internal only) | Intrusion detection + AppSec WAF (v1.8.2); blocking is done by the Lua bouncer inside nginx | profile `security` |
| keepalived | — (host network) | VIP shared by a primary and a backup host (see [Two hosts with a VIP](#two-hosts-with-a-vip)); idle until a pair is set up | ✅ |

### Stack architecture

```
┌─ nginxwebui (Solon 3.10.7 + Java 17) ────────────────┐
│                                                       │
│  ┌─ Web UI (Vue 3 admin pages) ─────────────────────┐ │
│  │  Protection / Reverse Proxy / Stream / Upstream  │ │
│  └──────────────────────────────────────────────────┘ │
│                       ↓ SqlHelper (custom ORM)        │
│            PostgreSQL ← cert / server / denyAllow     │
│                       ↓ ConfService generates         │
│            nginx.conf + reverse proxy + GeoIP/ASN     │
└───────────────────────────────────────────────────────┘
            ↓ access / error log    ↑ nginx Lua bouncer asks per request
┌─ CrowdSec (LAPI :8080 + AppSec WAF :7422, internal) ─┐
└───────────────────────────────────────────────────────┘
```

> For log inspection, read nginx's built-in access/error log directly (in the `nginxwebui_log` volume, also where CrowdSec reads from). Loki / Promtail / Grafana have been removed.

---

## Key features

### 🛡 Security

- **IP allow/deny lists** — managed centrally on the Protection page and **applied site-wide automatically** (whitelist overrides blacklist, zero binding steps); ships with 6 default malicious-IP feed rules, **auto-fetched daily from URL** (Spamhaus DROP / Blocklist.de / Emerging Threats / CINS Army / Feodo Tracker / GreenSnow)
- **GeoIP2 country blocking** — default whitelist of 17 countries (CN/JP/HK/KR/SG/TH/MY/TW/VN/GB/FR/DE/GR/CA/US/MO/LA), user-customizable
- **ASN blocking** — block whole network segments by Autonomous System Number
- **CrowdSec integration** — the official nginx Lua bouncer runs inside nginx: banned IPs are dropped (444), requests stopped by the AppSec WAF get 403, allowlisted IPs bypass every layer (see [CrowdSec protection](#crowdsec-protection))
- **Self-hosted challenge page** — suspicious IPs (crawlers, bad user-agents, probes) get an ALTCHA proof-of-work challenge instead of an immediate ban; built-in offline mode or an external verifier (Cloudflare Worker), cookie-bound, pass lasts 60 minutes (see [docs/crowdsec-challenge.md](docs/crowdsec-challenge.md))
- **CrowdSec Guard page** — one page that shows which layer (allowlist, country block, denylist, CrowdSec ban) stops a given IP, lists recently blocked IPs, manages the CrowdSec ban list (manual ban, unban, allowlist), lists WAF events (kept 30 days in nginxWebUI's database, filterable by site, category and result), tunes the WAF rules (per category or per rule: block, log only or disable; exclude sites; applied to CrowdSec from the page, with the last good config restored if it is rejected), and holds the CrowdSec connection settings
- **Anti-bot certificate** — centrally managed in the "Protection" page

### 🌐 Reverse Proxy / Load Balancing

- HTTP / HTTPS / TCP / UDP fully supported, auto-generated `nginx.conf`
- TLS 1.2 / 1.3 support, Let's Encrypt auto-renewal (acme.sh DNS mode)
- Upstream load balancing with weight / backup / down settings
- **Nginx block editor** for HTTP/TCP/UDP upstreams and Stream child blocks: paste validated raw directives, preview the generated configuration, and keep comments, formatting, and nginx variables intact. Existing form-based records remain compatible until explicitly converted.
- **Batch input for extra parameters** — paste one directive per line; blocks such as `if (...) { ... }` or `map ... { ... }` are kept as one parameter, so the generated config passes `nginx -t`
- **20 built-in parameter templates** (with Chinese annotations): WebSocket Proxy / Proxy Headers / Large File Upload / CORS / Rate Limit / Security Headers / GeoIP / ASN

### 📊 Observability

- nginx built-in access log / error log (in the `nginxwebui_log` volume, or under `--project.home`/`log/` in jar mode)
- System metrics page (CPU / Mem / Disk / Net, via OSHI)
- CrowdSec cscli / decisions API for the blocked list
- **Vue Dashboard** — site overview and trends, site-wide QPS (stub_status sampling), a 2D world map of traffic, and a live log-tail page

> This fork previously shipped a full Loki + Promtail + Grafana pipeline; it was removed 2026-06-30 — nginx's built-in logs are sufficient for day-to-day inspection.

### 🎨 UI

- Traditional Chinese primary, Simplified / English tri-lingual i18n (flag icon switcher)
- Reverse proxy modal single-column left-aligned, doesn't cover top header
- **shadcn-vue style** template picker (Vue 3 + custom Combobox)

### AI assistant integration

- **AI-assisted config syntax fix** — when `nginx -t` fails on the Generate-conf page, an OpenAI-compatible service (e.g. local Ollama) proposes a corrected line; applied only after confirmation, with write-back rules (see [docs/ai-conf-fix.md](docs/ai-conf-fix.md))
- **nginx docs MCP server** — 969 official directive definitions served over MCP: exact lookup, full-text search, context reverse-lookup, and checking the directives inside a config draft against their documented contexts. Off by default; opt in with `--mcp.token` (see [nginx docs MCP server](#nginx-docs-mcp-server))

### 🚀 Development

- **dev → release → main**: development branches enter dev through PRs; tested dev fast-forwards to release, then release to main (see [BRANCHING.md](BRANCHING.md))
- **`scripts/release.sh`** automates pom bump + commit on a development branch; the version PR targets dev, and a person creates the release tag
- **GitHub Actions** `build.yml` tests pushes to `dev`/`hotfix/**` and PRs; human-pushed `v*` tags or manual runs of an existing tag run `release.yml`, which first confirms the tagged commit's tests passed, then publishes both images and a GitHub Release
- **Dependabot** weekly scans Maven + Docker + Actions dependencies

---

## Deployment options

### A. Docker Compose (recommended, production)

**Both images are self-built**: `nginxwebui` and `nginxwebui-crowdsec` (official CrowdSec base with config baked in — no bind-mounts). The core services and the idle `keepalived` service start by default; the IDS is opt-in via the compose `security` **profile**.

**Default services (nginxwebui + postgres + idle keepalived) — only two files on the server:**

```bash
mkdir nginxwebui && cd nginxwebui
curl -O https://raw.githubusercontent.com/elf-express/nginxWebUI/release/docker/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/elf-express/nginxWebUI/release/docker/.env.example
# Edit .env: image defaults to :latest, pin via NGINX_WEBUI_VERSION=x.y.z
openssl rand -hex 24                       # required: paste the output into POSTGRES_PASSWORD= in .env
docker compose up -d                      # starts nginxwebui + postgres + keepalived (idle)
```

**With CrowdSec IDS — add the compose `security` profile (config is baked into the `nginxwebui-crowdsec` image, no bind-mount needed):**

```bash
git clone --branch release https://github.com/elf-express/nginxWebUI.git && cd nginxWebUI/docker
cp .env.example .env
openssl rand -hex 24                       # required: paste the output into POSTGRES_PASSWORD= in .env
openssl rand -hex 32                       # paste the output into CROWDSEC_BOUNCER_KEY= in .env
openssl rand -hex 32                       # paste this second output into CROWDSEC_MACHINE_PASSWORD= in .env
docker compose --profile security up -d
# or set COMPOSE_PROFILES=security in .env, then docker compose up -d
```

Then apply the configuration once in the web UI so nginx picks up the bouncer. Key handling, the 503 behaviour and upgrade notes: [CrowdSec protection](#crowdsec-protection). The challenge page works offline out of the box — `NWU_CHALLENGE_TICKET_SECRET` is only needed for the external-verifier mode (see [docs/crowdsec-challenge.md](docs/crowdsec-challenge.md)).

> To build the nginxwebui image from source: after clone, inside `docker/` (run `mvn clean package -DskipTests` first):
> `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build`

#### Two hosts with a VIP

Two nginxWebUI hosts can share one VIP. The primary normally holds it. When the primary goes offline or its nginx stops, the VIP moves to the backup within 30 seconds, and it moves back once the primary has recovered. A notification mail is sent on each switch (set up the notification mailbox first). The VIP is held by the compose service `keepalived`. It starts with the other services and stays idle: until a pair is enabled it adds no address to the network interfaces of the host.

**Requirements:**

- Both hosts and the VIP must be in the same subnet. Cloud hosts that do not let you move an IP yourself cannot be used.
- The firewalls of both hosts must allow VRRP (IP protocol 112) from each other, otherwise both hosts will hold the VIP.
- Both hosts must run the same nginxWebUI version, and it must be one that includes this feature. Set `NGINX_WEBUI_VERSION` to the same version number in `.env` on both, not to `latest`.
- Open the web UI of each host directly at that host's own IP, with the same protocol and port on both (for example `http://192.0.2.11:12300` and `http://192.0.2.12:12300`). Setting up the pair through a reverse proxy URL is not supported.
- The two hosts send configuration, certificate private keys and the credential of the pair to each other. Use HTTPS, or keep the traffic between them on an isolated network segment; with plain HTTP all of this is sent unencrypted.
- The VIP must be an IPv4 address that nobody uses yet.
- There can be only one pair at a time: one primary and one backup.

**Deploy and enable:**

1. Deploy both hosts with the current `docker-compose.yml`; `keepalived` starts with the other services. On a host deployed with an older version, update `docker-compose.yml` once (see [Upgrade](#upgrade)), then run:

   ```bash
   docker compose pull
   docker compose up -d
   ```

   If you use the `security` profile, keep passing it: `docker compose --profile security up -d`, or keep `COMPOSE_PROFILES=security` in `.env`.
2. Sign in as a super administrator on the first host, the one that will be the primary. Enter the IP of the primary, the IP of the backup and the VIP, and submit. Nothing is enabled yet: the request waits for the second host. It expires after 30 minutes, and you can cancel it on the first host until then.
3. Sign in as a super administrator on the second host, the backup, and enter the same three IPs to confirm. The pair is enabled only when all three match. You do not have to register the other host or enter its account first. If a check fails or an address differs, the pair is not enabled and the page shows the reason.

**Disable:** it can only be disabled in the status area of the "Remote Server" page on the primary. The primary first asks the backup to leave the pair and then leaves it as well, so both hosts release the VIP. If the primary cannot reach the backup, or gets no confirmation from it, only the primary is released and the page shows the reason. The backup may then still have the pair settings and take over the VIP; release it as described next.

**Releasing the backup when the primary is lost:** while the pair is enabled, the web UI of the backup is closed. If the primary is lost for good, or the backup did not confirm when you disabled the pair, run this on the server of the backup:

```bash
docker exec nginxwebui sh -c 'cd /home && java -jar nginxWebUI.jar $BOOT_OPTIONS --project.haRelease=true'
echo $?
```

- `0`: this host has released the VIP, and the pair settings and credential are removed. Accounts and all other settings are unchanged. Shortly afterwards you can open the web UI at the backup's own IP. A host that is not in a pair also returns `0`.
- `1`: `keepalived` did not confirm that it released the VIP, so the pair settings were kept. Check with `docker ps` that `nginxwebui-keepalived` is running, then run the command again.

The command does not stop the running nginxWebUI and does not affect your sites. If the primary still works, disable the pair on its page as well, otherwise it keeps the VIP.

**Recovering from an expired credential:** if the pair was enabled with an older version and the credential between the two hosts had already expired when you upgraded, synchronization is paused and cannot resume by itself. Follow these steps in order. The VIP is down until the pair is enabled again, so plan for it:

1. Run the command above on the server of the backup. Continue only when it returns `0`.
2. Disable the pair on the "Remote Server" page of the primary. The page says that it cannot confirm the backup, because the backup has already left the pair; nothing more is needed.
3. Enable the pair again with steps 2 and 3 of "Deploy and enable".

**Limits and what is not supported:**

- When the two hosts cannot reach each other, both may hold the VIP. A setup with only two hosts cannot prevent this; the page only shows a warning.
- The configuration is not synchronized automatically. After a change, synchronize it by hand on the "Remote Server" page; the backup then checks and applies it and reloads nginx by itself. Certificates are the only exception: while the pair is enabled only the primary renews them, and a renewed certificate is pushed to the backup automatically. A certificate issued for the first time still has to be synchronized by hand.
- The CrowdSec ban list, WAF tuning, logs and statistics do not move to the backup.
- There is no button to switch by hand, and the backup's web UI has no extra "this is the backup" notice.
- More than two hosts, a VIP across subnets and an IPv6 VIP are not supported.
- Installing keepalived on the host itself, or moving the `nginxwebui` container to the host network, is not supported.
- Deployments without Docker Compose (running the jar directly) do not have this feature.

**Stopping the `keepalived` container:** stop it normally, so that it releases the VIP before it ends:

```bash
docker stop nginxwebui-keepalived
```

A forced end (`docker kill`, `docker rm -f`) can leave the VIP on the network interface, so that both hosts hold it. To fix that:

```bash
docker restart nginxwebui-keepalived              # the container still exists: restart it
docker compose up -d keepalived                   # the container was removed: recreate it in the deployment directory
```

Then run this on both hosts (with your VIP). Only one of them may list the VIP:

```bash
ip -4 -o addr | grep -F ' 192.0.2.100/'
```

If the pair was changed or disabled after a forced end, the VIP that was left has to be removed by hand; the `keepalived` service waits until it is gone before it starts. Use the address, prefix and interface name from the output above:

```bash
sudo ip addr del 192.0.2.100/24 dev eth0
```

### B. Pure jar (minimal, development)

```bash
mvn clean package -DskipTests
java -jar -Dfile.encoding=UTF-8 \
     target/nginxWebUI-*.jar \
     --server.port=8080 \
     --project.home=./dev-home/
```

Launch parameters:

| Parameter | Default | Description |
|---|---|---|
| `--server.port` | 8080 | Listen port |
| `--project.home` | `/home/nginxWebUI/` | Data directory (DB / cert / log) |
| `--spring.database.type` | sqlite | sqlite / postgresql / mysql |
| `--init.admin` | (empty, set via UI) | Initial admin name |
| `--init.pass` | (empty, set via UI) | Initial admin password |
| `--project.findPass` | false | true prints password and exits (rescue) |
| `--project.haRelease` | false | true takes this host out of its pair and exits (see [Two hosts with a VIP](#two-hosts-with-a-vip)) |

Full parameters: [CLAUDE.md](./CLAUDE.md).

### C. Pull Docker image directly

```bash
docker pull ghcr.io/elf-express/nginxwebui:latest
# or pin a version: ghcr.io/elf-express/nginxwebui:x.y.z (:latest always equals latest tag build)
```

Platform: linux/amd64 (single-arch, not multi-platform)

### Management HTTPS and TLS proxies

**Before rollout**, use a dedicated hostname such as `admin.example.com`, a valid certificate and a build containing E-540. Keep a recovery channel and back up the working configuration. **Set the 300-second trial before the first HTTPS request. The default is one year.** [HSTS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security) affects every port on that hostname. Use another hostname for HTTP development. Keep unrelated virtual hosts unchanged.

#### 1. Choose the TLS endpoint

**Direct TLS.** If Undertow already serves HTTPS with a valid certificate, leave `project.trustedTlsProxies` unset. Add `--project.hstsMaxAge=300` to the existing jar arguments for the trial. This flag does not enable TLS. The bundled Compose health check expects HTTP on port 8080, so the example below keeps that backend on HTTP.

**TLS at nginx.** Redirect public HTTP to HTTPS. On a separate, isolated backend network, allow only the proxy to reach the management port. Check the source IP of an established connection at the backend (for example, `ss -tn 'sport = :8080'` in its network namespace during a request). Compare it with the proxy's dedicated, stable IP after any address translation. Never infer it from `X-Forwarded-For`, or trust a shared NAT or Docker gateway also used by direct clients.

The default trusts no proxy. Only an allowed immediate peer sending a single `X-Forwarded-Proto: https` qualifies over HTTP. Use comma-separated IPv4 or IPv6 literals without spaces. Invalid entries (including DNS names, CIDR and zone IDs) prevent startup. In a multi-hop chain, the TLS terminator must overwrite the client header. Each subsequent hop must accept it only from an authenticated or isolated upstream and preserve the verified value. The last HTTP hop's `$scheme` would report `http`.

**Cloudflare → nginx → nginxWebUI.** Redirect visitor HTTP to HTTPS at the edge and restrict the origin to authenticated edge traffic. TLS from the edge to nginx describes only the origin connection. Before using the `$scheme` example below, ensure visitor HTTP never reaches the origin. For an HTTP origin link, forward the verified upstream scheme instead and reject missing, duplicate or unexpected values. Trust only the dedicated IP of the final nginx hop at the backend. Do not list Cloudflare ranges. Check that the edge adds no extra HSTS header.

#### 2. Configure the HTTP backend

Replace the example proxy IP `192.0.2.10` with the verified peer. For a standalone jar, append both flags to your current command, keeping the same data directory, database and other options. For example, with a jar named `nginxWebUI.jar` and the default data directory:

```bash
java -Dfile.encoding=UTF-8 -jar nginxWebUI.jar --server.port=8080 \
  --project.trustedTlsProxies=192.0.2.10 --project.hstsMaxAge=300
```

**Docker Compose.** Use a matching template and image containing E-540 (for example v5.8.9). Older versions may ignore these settings. This example uses one nginx TLS terminator reaching `nginxwebui:8080` on a private network. Remove `12300:8080` from `docker-compose.yml`, keep ports needed by other sites and restrict management access to the proxy. Check these two entries under `services.nginxwebui.environment` and add only missing entries.

```yaml
services:
  nginxwebui:
    environment:
      project.trustedTlsProxies: "${TRUSTED_TLS_PROXIES:-}"
      project.hstsMaxAge: "${HSTS_MAX_AGE:-31536000}"
```

Edit the existing keys in the adjacent `.env`. Replace the documentation address with the dedicated IP verified in step 1. List multiple addresses only for proxies that each connect directly to the backend.

```dotenv
TRUSTED_TLS_PROXIES=192.0.2.10
HSTS_MAX_AGE=300
```

An unset or empty `TRUSTED_TLS_PROXIES` trusts no proxy. Leave it empty for direct TLS or HTTP development. An unset or empty `HSTS_MAX_AGE` selects **31536000** seconds, so set the trial value before the first HTTPS request. Use integer seconds, `0` to clear or `-1` to omit.

Compose passes these values directly as `project.trustedTlsProxies` and `project.hstsMaxAge` in the container environment. Preserve the existing PostgreSQL, MCP and custom `BOOT_OPTIONS` arguments. When upgrading, move any existing `--project.trustedTlsProxies` and `--project.hstsMaxAge` values to the two `.env` entries above and remove those flags from the command and overrides. The environment settings can take precedence over old flags. Invalid IPs, a trailing comma or a non-integer age can prevent startup even if Compose validation passes.

In the deployment directory, keep your usual profiles and Compose files. Once PostgreSQL is healthy and backend access is restricted, run one line at a time and stop on error. A restart alone does not reload the environment. The last command shows only these two values. Expect your verified IP and `300`. Check shell variables and overrides if they differ. Never share the full configuration or environment.

```bash
docker compose config --quiet
docker compose up -d --no-deps --force-recreate nginxwebui
docker compose exec -T nginxwebui printenv project.trustedTlsProxies project.hstsMaxAge
```

#### 3. Configure the management virtual host

The following goes inside `http` on a **separate nginx proxy** sharing a private Docker network with the `nginxwebui` service. Replace the hostname and certificate paths. Use the service port `8080` and remove the public `12300:8080` mapping if unnecessary. Reserve a fixed address for the proxy (Compose `ipv4_address` on a dedicated network with a matching IPAM subnet). A dynamically reassigned address may give another container the proxy’s trust. After recreating the backend, recheck the peer IP. Reload nginx if the service address changes.

Point management DNS to the proxy on public ports 80/443. The stock Compose bindings already occupy those ports on all host addresses. Use a separate proxy host or explicitly bind the two nginx instances to different host IPs before starting them. For a proxy on another host, use the restricted backend host address and published port (for example `http://192.0.2.20:12300`), or port 8080 for a standalone jar.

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

Keep `proxy_read_timeout 420s;` from the example, so that a long-running operation is not cut off at the nginx default of 60 seconds. Do not set up a primary/backup pair through this proxy URL; open each host directly instead (see [Two hosts with a VIP](#two-hosts-with-a-vip)).

#### 4. Choose one HSTS owner

By default, pass the application's single header through unchanged. If nginx owns HSTS, set `HSTS_MAX_AGE=-1` in Compose or `--project.hstsMaxAge=-1` for the jar and add these lines **only in the HTTPS location above**. Keep trusted proxy settings for Secure cookies. Check inherited `add_header` rules so other security headers remain in effect. Validate the complete configuration with `nginx -t -c /etc/nginx/nginx.conf` on the proxy before reloading it.

```nginx
proxy_hide_header Strict-Transport-Security;
add_header Strict-Transport-Security "max-age=300" always;
```

| Application `project.hstsMaxAge` | Effect over HTTPS |
|---|---|
| `300` | Trial for five minutes. |
| `31536000` (default) | One year. Switch after verifying TLS and certificate renewal. |
| `0` | Send `max-age=0` to clear the host policy when a browser receives it over valid HTTPS. |
| `-1` | Omit the application header. Cached policies remain until expiry. |

If nginx owns the header, change its `max-age` there. Omit `includeSubDomains` and `preload`.

#### 5. Verify and recover

Run these checks against the public endpoint with certificate validation enabled. The filter prints only status, redirect, HSTS and cookie attributes.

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

In an isolated v5.8.9 test, an unauthenticated GET over an HTTP backend with the default empty trust list returned `SOLONID` without `Secure` and no application HSTS. With the verified proxy and the 300-second trial, expect `SOLONID=<redacted>` with `Secure`, `HttpOnly`, `SameSite=Strict` and exactly one `Strict-Transport-Security: max-age=300` line. The proxy handles redirects.

Expect HTTP 301 to the same path on HTTPS, then 200 and exactly one HSTS header with the chosen age. Clear old cookies and sign in again because only reissued cookies gain the flags. In browser storage, check `SOLONID` before and after login and `NWUI_CSRF` after login. Both need `Secure` and `SameSite=Strict`. Only the session needs `HttpOnly` so JavaScript can read the CSRF cookie. Confirm an authorized form submission succeeds. Never share cookie values.

If verification fails, keep HTTPS available, restrict access and restore the known-good proxy and application settings. Recreate the container as in step 2, validate and reload the proxy, then repeat the GET checks. To retire HSTS, first serve `max-age=0` from the active owner over valid HTTPS. Keep TLS working for clients that have not revisited until the previous policy expires. Do not fall back to public HTTP.

---

## CrowdSec protection

With the `security` profile, nginx itself enforces CrowdSec: the `nginxwebui` image ships CrowdSec's official nginx
Lua bouncer (`lua-cs-bouncer`, from cs-nginx-bouncer v1.2.3) and runs it in the access phase of every HTTP site.
There is no separate bouncer container. The `nginxwebui-crowdsec` image carries the log parsers and the AppSec
WAF rules (virtual patching and the OWASP CRS), so it starts without reaching the CrowdSec hub. LAPI (8080) and
AppSec (7422) are only reachable on the compose network and are not published.

Each request is checked in this order:

1. **Allowlist first.** IPs and CIDRs on the Protection page allow list pass without any further check: no country
   block, no CrowdSec decision, no WAF, no 503.
2. **CrowdSec reachable?** If CrowdSec has not answered for longer than the grace period (default 120 seconds,
   counted from nginx start), the request gets a 503 "protection paused" page with `Retry-After: 30`. The site
   stays closed rather than open while protection is down (fail-closed). nginx probes CrowdSec every 5 seconds and
   writes the result to `<home>/crowdsec/state/crowdsec_state.json`.
3. **IP decision.** An IP with a ban decision is dropped without a response (nginx 444). An IP with a *challenge* decision (crawler / bad user-agent / probe) is not banned outright: it is redirected to the self-hosted challenge page, and passing issues a cookie-bound pass (see [docs/crowdsec-challenge.md](docs/crowdsec-challenge.md)).
4. **AppSec WAF.** Requests matching a virtual patching rule get 403 (for example `GET /.env`). OWASP CRS rules
   run out-of-band: they only raise alerts, and an IP that keeps triggering them gets a ban decision.

Only HTTP sites are protected; stream (TCP / UDP) servers are not.

**The bouncer key**

- Generate it with `openssl rand -hex 32` and put it in `CROWDSEC_BOUNCER_KEY` in `docker/.env`. On first start the
  crowdsec container registers a bouncer named `nginx` with this key, so there is no `cscli bouncers add` step.
- nginxWebUI cannot see compose profiles, so it decides from the key alone: with a key it writes the bouncer, without
  one it writes nothing. **Fill in the key only together with the `security` profile.** A key without a running
  CrowdSec means every non-allowlisted request gets the 503 page once the grace period is over.
- The key is not stored in the database or in nginx.conf. It is written only to
  `<home>/crowdsec/crowdsec-nginx-bouncer.conf` (mode 600).
- nginx.conf is generated when you apply the configuration, not when the container starts. After adding or changing
  the key, apply the configuration again (Apply / Reload in the UI) so nginx loads the bouncer. Removing the key is
  safe on restart: the stale bouncer file is deleted at startup, so the bouncer stays inactive and traffic passes
  (no need to apply first).
- To keep the key out of the container environment and `docker inspect`, use the secrets override instead of `.env`
  (leave `CROWDSEC_BOUNCER_KEY` and `CROWDSEC_MACHINE_PASSWORD` empty):

  ```bash
  mkdir -p secrets
  openssl rand -hex 32 | tr -d '\n' > secrets/crowdsec_bouncer_key
  openssl rand -hex 32 | tr -d '\n' > secrets/crowdsec_machine_password
  docker compose -f docker-compose.yml -f docker-compose.secrets.yml --profile security up -d
  ```

- To change the key, delete the registered bouncer first, because the crowdsec container does not re-register an
  existing name: `docker exec nginxwebui-crowdsec cscli bouncers delete nginx`, then `docker compose up -d`.

**The management credentials (machine account)**

- The admin backend adds and removes bans and pushes ASN bans through CrowdSec's machine API (JWT), separate from
  the bouncer key. Generate a password with `openssl rand -hex 32` and put it in `CROWDSEC_MACHINE_PASSWORD` in
  `docker/.env`, together with the `security` profile. The account name is `CROWDSEC_MACHINE_ID` (default `nginxwebui`).
- The crowdsec container registers (or updates) this machine on every start, so changing the password only needs
  `docker compose up -d`. With the secrets override, put it in `secrets/crowdsec_machine_password` instead.
- Without it CrowdSec still blocks; only the backend cannot manage bans and the ASN push stays disabled.
- The **Connection** tab of the **CrowdSec Guard** page shows both credentials masked with their source, the CrowdSec
  address, the grace period (editable; apply the configuration afterwards), a connection test with a status light and
  the time of the last successful check by nginx.
- The **WAF events** tab of the **CrowdSec Guard** page lists the requests the AppSec WAF matched. nginxWebUI copies the
  WAF alerts from CrowdSec every minute with the machine account (no machine password, no sync; stored events stay
  visible) and keeps them 30 days (editable on the tab, cleaned daily at 03:40). A request matched by both a virtual
  patching rule and CRS is one event. The `nginxwebui-crowdsec` image keeps up to 50000 alerts for 7 days; if the sync
  was paused and CrowdSec no longer has the alerts from before that pause, the tab marks the period as possibly
  incomplete. IP lookup also lists the latest 10 WAF events of the IP.
- Bans added from the backend use reasons starting with `nginxwebui:`. The `profiles.yaml` baked into the crowdsec
  image is configured to exclude them from AbuseIPDB reporting; this is verified by checking the configuration file,
  not by sending anything to AbuseIPDB.

**Things to know**

- A site or location with its own `access_by_lua_*` directive replaces the site-wide bouncer for that scope (nginx
  does not combine `access_by_lua_*` from different levels). Call `require("nwu_crowdsec").access()` at the start of
  your own block to keep the protection.
- A location that answers with `return` (for example a redirect) finishes before the access phase, so the bouncer
  does not see those requests.
- Bind-mounting your own `/etc/crowdsec` into the crowdsec container hides the hub content baked into the image
  (log parsers, scenarios, AppSec rules). Keep the image's `/etc/crowdsec`, or install the same collections yourself.
- A custom `resolver` set in the http params or templates replaces the built-in `127.0.0.11`, so it must be able to
  resolve the compose service name `crowdsec`; otherwise set `CROWDSEC_LAPI_URL` / `CROWDSEC_APPSEC_URL` to IP addresses.
- Optionally set `ABUSEIPDB_API_KEY` in `docker/.env` so CrowdSec reports bans to AbuseIPDB (sign up at abuseipdb.com,
  Account → API Keys → Create Key).

**Upgrading from the traefik bouncer setup** (earlier releases: a `crowdsec-bouncer` service and an
`auth_request` template)

- The crowdsec data volume already has a bouncer named `nginx`, so the new start does not register the key again.
  Keep the same `CROWDSEC_BOUNCER_KEY`, or run `docker exec nginxwebui-crowdsec cscli bouncers delete nginx` before
  `docker compose up -d` when you switch to a new key.
- The old `nginxwebui-bouncer` container is no longer in the compose file. Remove it with
  `docker compose --profile security up -d --remove-orphans` (or `docker rm -f nginxwebui-bouncer`).
- The seeded "CrowdSec Auth Request" template pointed at a location that never existed. It is removed on upgrade
  unless you edited it. Apply the configuration once after upgrading.
- The old `docker/.env.example` shipped an uncommented `CROWDSEC_BOUNCER_KEY=your-bouncer-key-here`. Core-only
  deployments (no `security` profile) that copied it into `.env` should clear `CROWDSEC_BOUNCER_KEY` there; the
  placeholder value is ignored anyway and the bouncer stays disabled. If a `security` deployment actually used that
  placeholder as its real key, generate a new key with `openssl rand -hex 32`, put it in `.env`, then follow the
  key-change steps above (`docker exec nginxwebui-crowdsec cscli bouncers delete nginx`, `docker compose up -d`,
  then apply the configuration).

---

## nginx docs MCP server

A read-only [MCP](https://modelcontextprotocol.io/) endpoint that serves the official nginx directive
reference to an AI assistant, so it answers from the documentation instead of from memory. The index is
built at startup from the 150 documentation pages bundled inside the jar — **969 directive definitions /
803 distinct names / 99 modules / 15 contexts** — with no network access at any point.

Five read-only tools: `nginx_directive` (exact lookup), `nginx_search` (full-text search),
`nginx_module` (list one module's directives), `nginx_context` (reverse lookup — what may legally appear
inside `location`, `server`, `upstream`, …), and `nginx_check_config` (check a config draft's directives —
and its block placements — against their documented contexts).

**What `nginx_check_config` does and does not check.** It reads the config line by line, tracking braces to
know which block each line sits in, and then checks the **directive lines** — is this a real directive, and
is this context one the documentation allows it in. The line that *opens* a block is checked the same way
before it is pushed, so a block opened in the wrong place — `if { }` written directly under `http`,
`server { }` inside a `location`, `upstream { }` inside a `server` — is reported too. What is not checked is
syntax and argument values: a directive in a legal context with nonsense arguments passes. A block whose name
is not in the documentation (`geoip2 { }`, from a third-party module) is treated as opaque, and everything
inside it stays silent. The brace tracking is also the reason a finding can be confident and still be wrong.
Unbalanced braces misattribute every line after the mismatch — and so does any closing brace that does not
have a line to itself, even when the braces balance. `} }`, `}}` and `} location /b {` are tracked correctly;
a trailing `}` (`listen 80; }`) is not. The caveat on findings therefore names the whole category — a closing
brace sharing a line with anything else — instead of listing particular spellings, because a list that misses
one ends up endorsing it. It also carries a check that covers the category: put every `}` on its own line, run
it again, and trust the finding only if both runs agree. An *opening* brace sharing a line (`server { listen 80;`)
is handled the other way round — that block becomes opaque, so its depth stays aligned and its contents go
unreported rather than misjudged. And nothing reported never means the config is correct — the tool reports
only what it is certain of, and deliberately stays silent everywhere else.

### Turning it on

**The endpoint is off by default.** It exists only when the app is started with `--mcp.token=<token>`, and
that same token is the credential clients must present. Without the flag, `/mcp` returns `404` and the
documentation index is never even parsed — an existing deployment that upgrades sees no change whatsoever.

Choose any hard-to-guess string as the token (`openssl rand -hex 16` produces a suitable one).

**Running the jar:**

```bash
java -jar -Dfile.encoding=UTF-8 \
     target/nginxWebUI-*.jar \
     --server.port=8080 \
     --project.home=./dev-home/ \
     --mcp.token=REPLACE_WITH_YOUR_TOKEN
```

**Docker Compose:** `docker/docker-compose.yml` already passes `--mcp.token=${MCP_TOKEN:-}` in
`BOOT_OPTIONS`. Set `MCP_TOKEN` in `docker/.env` (or in your stack manager's environment variables), then
`docker compose up -d`. Leaving it empty keeps the endpoint off.

```bash
MCP_TOKEN=REPLACE_WITH_YOUR_TOKEN
```

> **Why the launch flag rather than an environment variable.** The setting key is `mcp.token`, and the dot
> makes it an invalid POSIX shell identifier: `export mcp.token=...` is a *syntax error* in sh/bash. The key
> can still be supplied as an environment variable wherever no shell parses it — a Compose `environment:`
> entry, or `docker run -e mcp.token=...` — but the launch flag works everywhere, so prefer it.

Once enabled, `/mcp` requires the header `Authorization: Bearer <token>`; a missing or wrong token gets
`401`. The transport is streamable-stateless HTTP, so a plain `POST` returns plain JSON — there is no
session handshake and no SSE framing.

To confirm it came up, ask it for its tool list:

```bash
curl -s -X POST http://localhost:8080/mcp \
     -H 'Accept: application/json, text/event-stream' \
     -H 'Content-Type: application/json' \
     -H 'Authorization: Bearer REPLACE_WITH_YOUR_TOKEN' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

A working endpoint answers with a JSON object listing the five tools.

> **The `Accept` header is mandatory and must name both types.** The MCP streamable spec requires a client
> to accept `application/json` *and* `text/event-stream`; omit the header, or send only `application/json`,
> and the request is rejected with **`400` and a completely empty body** — no message explaining why. An MCP
> client sends the right header on its own, so this only bites when you are testing by hand with curl.

### Pointing a client at it

[`.mcp.json`](./.mcp.json) in the repository root registers the server for Claude Code. It reads two
environment variables, so no token is ever committed:

| Variable | Default | Notes |
|---|---|---|
| `NGINX_WEBUI_MCP_TOKEN` | none — **required** | Must match the value passed to `--mcp.token` |
| `NGINX_WEBUI_MCP_URL` | `http://localhost:12300/mcp` | `12300` is only the port Docker Compose publishes. Running the jar directly, use whatever you passed to `--server.port` — typically `http://localhost:8080/mcp` |

Both names are ordinary shell identifiers, so export them the usual way before starting the client:

```bash
export NGINX_WEBUI_MCP_TOKEN=REPLACE_WITH_YOUR_TOKEN
export NGINX_WEBUI_MCP_URL=http://localhost:8080/mcp   # only if you are not on the Compose port
```

---

## Upgrade

```bash
git switch release
git pull --ff-only origin release
cd docker
docker compose pull
docker compose up -d
```

> **`keepalived` now starts by default:** if your deployment directory holds its own copy of `docker-compose.yml`, replace it once
> with the current file, then run `docker compose up -d`. Pulling new images alone does not add the service. It stays idle until you
> set up [two hosts with a VIP](#two-hosts-with-a-vip), and no longer needs a compose profile.

> **2026-06-30 behavior change (monitoring removed):** Loki / Promtail / Grafana have been completely removed from the project (nginx's built-in access/error log is sufficient; CrowdSec reads the nginx log volume directly, no Loki intermediary). If you were running the monitoring profile: after upgrade `docker compose up -d` no longer starts these three services, and the now-orphaned `nginxwebui_loki_data` / `nginxwebui_grafana_data` volumes can be removed with `docker volume rm`. CrowdSec activation via `--profile security` is unchanged.

> **CrowdSec Lua bouncer (replaces the traefik bouncer):** if you ran the `security` profile before, read
> [Upgrading from the traefik bouncer setup](#crowdsec-protection) first (bouncer key reuse, removing the old
> `nginxwebui-bouncer` container).

> **PostgreSQL password moved to `.env` (breaking):** `docker-compose.yml` no longer hardcodes the database password.
> `POSTGRES_PASSWORD` in `.env` is now required and `docker compose` refuses to start without it. The existing
> database volume was initialized with the old default, so when upgrading from 5.6.0 or earlier add
> `POSTGRES_PASSWORD=nginxwebui123` to `.env`. To switch to a new password, first run
> `docker exec nginxwebui-postgres psql -U nginxwebui -c "ALTER USER nginxwebui PASSWORD 'new-password';"`, then put
> the new value in `.env` and `docker compose up -d`. Changing `.env` alone does not change the password stored in the database.

PostgreSQL schema is **CodeFirst auto-ALTER TABLE** by SqlHelper (custom ORM) — **no manual migration required**.

---

## Development guide

- [`CLAUDE.md`](./CLAUDE.md) — Complete dev environment setup, tech stack, directory structure, SqlHelper cheatsheet, Solon DI annotations, release flow
- [`docs/superpowers/plans/`](./docs/superpowers/plans/) — All design docs + implementation reports
- [`tests/e2e/`](./tests/e2e/) — Playwright E2E tests (118 specs)

```bash
npm install && npx playwright install --with-deps chromium
mvn clean package -DskipTests # first build also downloads Node 24 and builds the Vue frontend (frontend/)
npm run test:fast -- 82-spa-http  # Run only relevant specs locally (headless). CI runs the full suite after push.
npm test                          # Demo recording only (headed + slowMo 1200 ms). Too slow for daily use.
```

---

## Recent releases

| Tag | Highlight |
|---|---|
| **[v5.9.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.9.0)** | The remaining main admin pages move to a brand-new Vue 3 interface (parameter templates, site resources, upstream, stream, remote nodes, logs, export/import, SSO, admins); add `?legacy=1` to fall back to the old page for now, and a new page that fails to load falls back on its own. Security hardening: settings writes and nginx paths are guarded (the generic settings-key endpoints are removed, so a logged-in admin can no longer rewrite nginx / AI / SSO settings or read stored secrets, and saved nginx executable / config / working-dir paths are validated before use), SSO verification is tightened (callbacks require `state`, URLs are validated, and SSO settings must be re-confirmed once after upgrading), and upstream name / schedule / address / port fields are validated before saving |
| [v5.8.9](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.9) | Republished E-535 / E-537 / E-538 / E-540 / E-542 fixes with release assets: the pipeline now attaches the built JAR to the GitHub Release, the CrowdSec country E2E no longer races page boot (the i18n dictionary loads once per document), batch input keeps `if { ... }` / `map { ... }` blocks intact, config checks create `temp/logs/`, every check entry point shares one timed `nginx -t` lock, and admin cookies gain `Secure` with HSTS sent only on verified HTTPS (300-second trial before the one-year default). v5.8.8 shipped the same fixes but its immutable Release was published without assets |
| [v5.8.8](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.8) | Batch input keeps `if { ... }` / `map { ... }` blocks as one parameter, generated configs no longer contain stray `{;` / `} ;` (old line-by-line data fixed too), and a `#` right after `;` `{` `}` now starts a comment while a `#` inside a word stays literal; config check creates `temp/logs/` so `nginx -t -p temp/` passes, and every check entry point shares one timed `nginx -t` lock, so a hung check releases the lock instead of stalling saves; admin cookies gain `Secure` and HSTS is sent only on verified HTTPS (direct TLS or an explicit trusted proxy), with a documented 300-second trial before the one-year default; v5.8.7 was skipped because its immutable release shipped without assets, so v5.8.8 republishes the same fixes |
| [v5.8.3](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.3) | WAF rule-tuning and WAF-event follow-up fixes + E2E stabilization |
| [v5.8.2](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.2) | Dependency upgrades (alpine 3.25, CI actions) |
| [v5.8.1](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.1) | 2D dashboard world map + sidebar/status display fixes |
| [v5.8.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.8.0) | AI-assisted nginx config syntax fix + http map block config area |
| [v5.7.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.7.0) | Dashboard QPS (stub_status) + PostgreSQL password moved to `.env` (breaking) |
| [v5.2.8](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.8) | nginx documentation localised with code-safe tooling: 822 code samples converted from quote blocks to fenced blocks, guarded by a character-level content fingerprint; 138 machine-translation defects fixed |
| [v5.2.7](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.7) | Global http-param panel moved to the http config page; header GeoIP status laid out as a 2x2 grid |
| [v5.2.6](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.6) | Site-wide save deadlock resolved (`nginx -t` precheck timeout) + DenyAllow redesigned to apply globally, no per-server binding |
| [v5.2.5](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.5) | Security fixes (CodeQL: zip-slip path traversal / DOM XSS / sensitive-log) + dependency upgrades |
| [v5.2.4](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.4) | CI auto-creates GitHub Release (no more manual/stale releases) |
| [v5.2.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.2.0) | GeoIP DB module: header shows Country/City/ASN MMDB build dates + manual download |
| [v5.1.1](https://github.com/elf-express/nginxWebUI/releases/tag/v5.1.1) | Self-built sidecar baked images (config baked in) + CI matrix build; now **2 self-built images** (nginxwebui + nginxwebui-crowdsec) |
| [v5.1.0](https://github.com/elf-express/nginxWebUI/releases/tag/v5.1.0) | Self-contained sidecar baked images (config baked in) + `deploy/` renamed `docker/` + compose drops init.* defaults + brand logo upload |
| [v5.0.13](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.13) | UI major overhaul: modal layout + template picker + DenyAllow CSV multi-select |
| [v5.0.12](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.12) | DenyAllow URL fetch redirect-follow + last-update column |
| [v5.0.11](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.11) | URL fetch IP auto-deduplication |
| [v5.0.10](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.10) | DenyAllow JS validation relaxed: empty IP allowed when URL set |
| [v5.0.7](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.7) | DenyAllow URL daily auto-fetch + default country whitelist + Grafana menu link |
| [v5.0.6](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.6) | ASN tab into Protection page + SpecSnap inspector + port 12300 |
| [v5.0.4](https://github.com/elf-express/nginxWebUI/releases/tag/v5.0.4) | dev/release pipeline established |

Full changelog: https://github.com/elf-express/nginxWebUI/releases

---

## License & credits

**License:** MIT

**Original author:** [cym1102](https://gitee.com/cym1102) ([gitee.com/cym1102/nginxWebUI](https://gitee.com/cym1102/nginxWebUI)) — all core features in this fork (nginx config generation, reverse proxy, acme.sh certificate, SqlHelper ORM, etc.) come from upstream.

**Fork maintainer:** [elf-express](https://github.com/elf-express) (ELF International Express)

**Issues / PRs:** https://github.com/elf-express/nginxWebUI/issues

**Upstream issues:** QQ group 560797506 (maintained by cym1102)
