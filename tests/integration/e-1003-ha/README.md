# E-1003 主備組：雙機黑箱整合測試

給 `E-1003`（主備組：E-1004、E-1010、E-1018、E-1005、E-1019、E-1020）在兩台實機上
（預設 `.153` 主機、`.154` 備機、VIP `.155`）從外面打進來的整合測試。只透過對外 HTTP API、
真實網卡／埠／容器狀態與服務回應判定，不讀程式碼也不依賴實作內部檔案格式；介面依
`E-1003` Spec「介面」段與 `E-1003` 的 API 契約 v1 留言。

`E-1004` 可跑的端點與欄位已對照草稿 PR #538（`129ca74e`）實作；`E-1010`、`E-1018`
等其他單的行為照 Spec／契約寫，尚未合併的項目以 `needs` 標記，執行時記為
`PENDING`（待上游 `<單號>`）並略過，不算失敗，也不影響後面的情境。整組試車的版本
（六張齊備）預設全部視為已具備，所有案例都會跑。

## 第一步永遠是環境檢查

`run.mjs` 先跑 `env-check.mjs`，任何一項不過就停止，不往下跑功能測試：

1. SSH、docker、兩台時鐘差 < 30 秒、hostname 不同。
2. 三個容器都在且 healthy：`nginxwebui`、`nginxwebui-postgres`、`nginxwebui-keepalived`
   （keepalived 不帶 `ha` profile 就要起來）。
3. 兩台 nginx 版本相同、動態模組齊全（≥20 個 `.so` 且含 stream/lua/headers_more/geoip2/
   brotli/zstd/ndk/mail/rtmp/dynamic_upstream/nchan/vts），全部模組可一起載入
   （`nginx -t` 只驗模組，不動服務設定）。
4. 埠：80、443、12300 由 `nginxwebui` 容器發布且主機有監聽；postgres 5432 沒有對外。
5. 網路：Mac 直連兩台 12300、兩台互連 12300；VIP 不在任一台網卡上、ARP 探測沒人回、
   VIP 的 80/12300 連不上；keepalived 容器 health 指令 exit 0。
6. 初始狀態：兩台 admin 可登入、`status.phase=off`、`enabled=false`、沒有殘留 request、
   `candidates` 含本機位址、兩台版本相同（可用 `HA_EXPECTED_VERSION` 再核對）。

## 設定（環境變數）

| 變數 | 預設 | 說明 |
| -- | -- | -- |
| `HA_PRIMARY` / `HA_STANDBY` / `HA_VIP` | `192.168.25.153` / `.154` / `.155` | 兩台主機與 VIP |
| `HA_SSH_USER` | `elf` | SSH 帳號（需 docker 權限，不用 sudo） |
| `HA_NIC` | `ens18` | 主機網卡 |
| `HA_PORT` / `HA_SITE_PORT` | `12300` / `80` | 管理埠與網站埠 |
| `HA_ADMIN_USER` | `admin` | 超管帳號 |
| `HA_PASSWORD_FILE` | `<證據根>/private/admin-pass`（700/600） | 超管初始密碼檔路徑；只收路徑，不收 `HA_ADMIN_PASS` 等 env 或命令列密值，不寫進日誌或證據 |
| `HA_CAPTCHA_FILE` | `<證據根>/private/captcha`（700/600） | 一次性測試固定驗證碼路徑；只存此 private 檔／測試覆寫檔，不經聊天、單、提交訊息、命令列或環境變數傳值 |
| `HA_PRIVATE_DIR` | `<證據根>/private`（700） | 本單測試密值目錄；必須在證據根下，檔案一律 600，禁止放工作樹、其他家目錄位置或 `/tmp`；既有封存證據不動 |
| `HA_EVIDENCE_DIR` | `~/Documents/orca-evidence/test-driver-2/evidence/e1003-ha-trial/run-<時間>` | 證據輸出目錄（repo 外；`run.log`、`events.jsonl`、`summary.json`、快照）；`private/` 在它底下 |
| `HA_EXPECTED_VERSION` | 無 | 設定時核對兩台 `status.version` 等於它 |
| `HA_REQUEST_TIMEOUT_MS` | `200000` | 單次主備 API 等待上限（契約：request 約 1 分鐘） |
| `HA_ENABLE_TIMEOUT_MS` | `420000` | 確認後等待啟用上限（E-1004 最久約 6 分鐘，加上 E-1010 啟用前同步） |
| `HA_UPSTREAM_TICKETS` | 六張全部 | 受測版本已含的上游單（逗號分隔）；未列出的單，相關情境／檢查記為 `PENDING` 待上游並略過。CLI `--upstream=E-1004,E-1010` 優先 |

### 測試密值統一（Docs upkeep msg_9f3eb357027b）

* 測試帳密、固定驗證碼只放本單證據根下 `private/`（目錄 700、檔案 600）；禁止放
  工作樹、其他家目錄位置或 `/tmp`。`private/` 不得進版控、映像或正式 compose。
* 測試帳密由執行端（盒內）隨機產生直接寫檔；固定驗證碼也只存此處。程式測試只收
  路徑，不收 env 密值、不用命令列輸入，也不把值放聊天、工作單或提交訊息。
* 禁 `env`、`printenv`、`set`、`cat` 私檔或整段含密輸出；含密輸出不擷取不存，紀錄只寫
  「已從 private 讀取」。試車由 Test driver 清場時一併移除本次 private 密值（`deploy.mjs --down`
  只刪本次證據根 `private/` 下兩個密檔，不動既有封存證據）；真實外部憑證禁自行存取複製，需要即停報。

## 部署受測版本（不在 Eddie 的 Mac 上建置）

> 2027-01-02 統籌決定：兩台主備的 compose、可重跑部署腳本與環境檢查腳本由 Ops
> 在 `chore/e-1003-dual-node-trial` 提供，部署以 Ops 的為準；這裡的 `deploy.mjs`
> 之後改成呼叫它，只保留測試專用覆寫（固定登入驗證碼）。試車期間兩台試車機可以帶
> `project.testCaptcha`，條件：只由測試覆寫檔在啟動時帶入，映像本身的 Config/Env/Cmd
> 與 Ops 正式 compose 不得含它（部署前核對會核這點）；兩台只在內網、只用一次性試車
> 帳號、不用正式帳密；固定碼值不寫進工作單與聊天，只在測試覆寫檔與受限證據；結束
> 清場時連覆寫檔與帳號資料一起移除並留清場證據；QPS 不因此關閉。清空兩台 volume 只能在
> Dispatcher 放行的部署或整組試車時段做；`14:10–14:30` 僅做環境檢查的時段不部署、
> 不清 volume。切換測試的故障注入依 Eddie 在卡上的決定：限兩機間暫時用 iptables
> 阻擋 VRRP 與測試流量、保留管理連線、自動復原，不關網卡。

映像由 CI／實作者在別處建好，再把映像 tar 與 compose 檔放在兩台主機上。內附
`trial-compose.yml` 是模板（含 `__HA_CAPTCHA_FROM_OVERRIDE__` 佔位，不寫死固定碼），
`deploy.mjs` 會把一次性驗證碼寫進兩台主機上的測試覆寫檔（遠端檔案以 `umask 077`
寫入），不進 .env、Ops 正式 compose 或映像，也不印出；密碼與驗證碼只寫本次證據根
`private/`（700/600），只加固定驗證碼與容器 hostname，不改服務定義：

```bash
node tests/integration/e-1003-ha/deploy.mjs \
  --image-tar /path/to/nginxwebui-e1003.tar.gz \
  --image-ref ghcr.io/elf-express/nginxwebui:e1003-<short-sha> \
  --compose /path/to/tested-head/docker/docker-compose.yml \
  --evidence-dir /path/to/evidence
```

它會上傳 compose、清空兩台 `~/e1003-ha` 的 volume、載入映像、`docker compose up -d`
（不帶 `ha` profile）、等 12300 起來並建立首次啟動的 admin 超管；初始密碼寫在
`<證據根>/private/admin-pass`（600，不印出；不收 `HA_ADMIN_PASS` 等 env 密值）。

手動部署時，把 `tests/integration/e-1003-ha/trial-compose.yml` 複製成受限權限的測試覆寫檔，
只把佔位換成一次性測試碼（記在受限證據／受限檔，不寫進工作單或聊天），再用
`docker compose -f <Ops 正式 compose> -f <測試覆寫檔> up -d`；映像與 Ops 正式 compose
都不得含 `project.testCaptcha`。試車機只在內網、帳號是一次性試車帳號；結束清場時
移除覆寫檔與帳號資料並留清場證據，QPS 維持正常。

## 執行

```bash
node tests/integration/e-1003-ha/run.mjs --env-only    # 只驗環境
node tests/integration/e-1003-ha/run.mjs               # 環境→全部情境
node tests/integration/e-1003-ha/run.mjs --list        # 列出情境
node tests/integration/e-1003-ha/run.mjs --upstream=E-1004            # 只跑 E-1004 已具備的案例，其餘 PENDING
node tests/integration/e-1003-ha/run.mjs --upstream=E-1004,E-1010,E-1018
node tests/integration/e-1003-ha/run.mjs --only=enable-and-initial-sync
node tests/integration/e-1003-ha/run.mjs --from=apply-sync-failover-heartbeat
node tests/integration/e-1003-ha/run.mjs --continue-on-failure
```

`run.mjs` 會寫 `run.log`、`events.jsonl`、`summary.json` 與環境快照，結束碼 0 表示全部
通過（含環境檢查；`PENDING` 不算失敗，`summary.json` 的 `pending` 會列出）。預設遇到
第一個失敗情境就停；`--continue-on-failure` 可繼續。情境原則上依序執行（後面的情境
沿用前面建立的站台、密碼與同步結果）；只跑單一情境時，部分情境會自行把主備重新啟用，
但用到前面才建立的密碼／站台（例如 P2、v2/v3 站台）的檢查仍需先跑過前面的情境。

## 待上游（`PENDING`）一覽

| 上游單 | 待上游的內容 |
| -- | -- |
| `E-1004` | 所有功能情境的基本需求（request／confirm／停用、初始同步與 VIP 切換） |
| `E-1010` | 啟用時先同步 9 類／帳號／郵件（`enabled.initial-sync-observable`、`enabled.status-sync`）、`configSame=same`、套用後自動同步（`sync.apply-auto-sync`）、待套用狀態與未套用不同步（整段 `pending-apply-blocks-sync`）、同步狀態欄位（`heartbeat.sync-after-recover`）、帳號／SMTP 線上同步（`online-password-and-recipient-sync`、`offline-retry-sync`）、停用後登入密碼與設定驗證（`disable.standby-account-sync-verified`、`disable.smtp-and-config-sync-verified`）、啟用時未套用修改擋 request（`enabled.unapplied-blocks-request`）、VIP 切換情境的整段 `apply-sync-failover-heartbeat`（切換後備機提供的主機設定依賴初始同步）、`reenable.mgmt-and-site` 的備機站台、`partial.startup-release-keeps-site` |
| `E-1018` | 備機管理埠限制（`enabled.management-port-closed`、`enabled.management-port-master-only`、`enabled.standby-restart-keeps-closed`、`failover.vip-on-standby-management-closed`、`reenable.mgmt-and-site`）、心跳與 `nodes`／`vipAt`（`enabled.status-heartbeat-and-nodes`、整段 `heartbeat-and-status`、`offline.heartbeat-after-recover`）、停用結果（`disable.last-result-disabled`、`reenable.last-result-cleared`）、備機離線停用與啟動參數解除（`disable-standby-unreachable-and-startup-release`） |
| `E-1005`／`E-1019`／`E-1020` | 畫面與舊端點移除（UI 試車、`HTTP 404`）不在這個黑箱腳本；舊端點清單與新開關的 API 相容性待 `E-1020` 實作後再核 |

`enabled.unapplied-blocks-request` 屬 `E-1010` 驗收（目前 `E-1004` 草稿的 `request` 尚未做
未套用檢查）；`E-1004` 草稿的 `enablePair` 也尚未做首次 9 類／帳號／郵件同步（`E-1010`
Task 4），所以這些檢查都標 `needs: ['E-1010']`。`E-1004` 單獨可跑的案例包含：權限與欄位
驗證、要求／取消／欄位不符、首次啟用與 VIP、主機站台、停用兩台與再啟用。

## 情境

| 情境 id | 驗什麼（全部從外部觀察） |
| -- | -- |
| `perm-and-validation`（E-1004） | 受限帳號看不到 request／candidates 且不能 request、cancelRequest、disable；缺 CSRF 回 403；GET 回 405；request／cancelRequest 帶 `creditKey` 被拒；空欄位、主 IP 非本機、備 IP 是本機、VIP 與主機相同、VIP 非 IPv4、三值相同都被拒且不留要求 |
| `request-cancel-and-confirm-mismatch`（E-1004） | request 後 pending/incoming 欄位與 remainingSeconds 上限、備機 incoming 不揭露備 IP 與 VIP、要求中沒有 VIP；受限帳號與帶 creditKey 的 confirm 被拒；VIP／主 IP／備 IP 不符各指出欄位且要求保留、兩台仍未啟用；取消後 lastResult=cancelled 且再 confirm 被拒 |
| `invite-retry-race`（E-1004；非阻擋） | 模擬第一台邀請重送時的競態：主機來源送出第一個 invite，250ms 後同一來源再送同 id invite（應在備機探測期間回 `remoteStr.haChecking`），探測期間送出 withdraw，等第一個 invite 完成後讀兩台 status；斷言兩台最後狀態一致、備機不留下第一台已撤回的待確認紀錄。若重現，記步驟與證據回報 Docs upkeep，`required:false` 不擋其他情境；結束時再送一次 withdraw 清掉可能的孤兒並等兩台回到 off。 |
| `enable-and-initial-sync`（E-1004；未套用擋 request、首次同步、sync／configSame 待 E-1010；heartbeat／nodes／管理埠限制待 E-1018） | 主機有未套用修改時 request 被拒（待 E-1010）、套用後才送出；主機 admin 密碼、預設站台、pending.test、SMTP/收件人與備機舊資料不同；備機確認後 enabled、VIP 在主機、peer 狀態；VIP:80／主機 :80 回應主機設定、VIP:12300 開到主機；configSame=same、sync=same（待 E-1010）；備機 :80 已是主機設定（v1＋pending.test）與 VIP:80 相同設定（待 E-1010）；heartbeat／nodes（待 E-1018）；備機 12300 從 Mac、偽造 X-Forwarded-For、主機來源一般頁面都開不到（待 E-1018）；備機容器重啟後仍關閉且 :80 服務 v1（待 E-1010、E-1018） |
| `apply-sync-failover-heartbeat`（E-1004, E-1010；備機遠端管理埠待 E-1018） | 主機新增反向代理 rp.test 並套用 → 不按同步，備機也回應；停主機 Nginx → 30 秒內 VIP 到備機且 VIP:80 仍服務；恢復後搬回；停主機應用容器 → VIP 移植備機與 VIP:80 服務；備機 IP 與 VIP 的 12300 都連不上（待 E-1018）、網站正常；恢復容器後搬回 |
| `heartbeat-and-status`（E-1004, E-1018；同步恢復待 E-1010） | 停備機應用容器 → 心跳中斷、ms=null、downSeconds 持續增加、失聯節點不沿用舊服務狀態、VIP 不搬；恢復後心跳與同步回正常（同步待 E-1010） |
| `online-password-and-recipient-sync`（E-1004, E-1010） | 啟用後改 admin 密碼、SMTP mail_from、收件人並新增 v2.test 站台 → 自動同步到備機、狀態回到 same 且 mailPending=false |
| `pending-apply-blocks-sync`（E-1004, E-1010） | 主機新增 v2b.test 但不套用 → sync.state=pendingApply 且有原因、兩台都未套用/未同步；套用後 sync.state=same，備機 v2b.test 生效 |
| `offline-retry-sync`（E-1004, E-1010；心跳待 E-1018） | 備機容器離線時主機新增 v3.test 並套用成功、改收件人 → mailPending=true、sync.state=retrying 且有原因；備機恢復後自動補上 v3.test、mailPending=false、sync=same、心跳恢復（待 E-1018） |
| `disable-both-and-verify`（E-1004；lastResult 待 E-1018；帳號／SMTP／站台同步驗證待 E-1010） | 兩台都在時 disable：partial=false、兩台 VIP 移除、12300 恢復開放、VIP 連不上、備機可重新登入且 phase=off；lastResult=disabled（待 E-1018）；備機可用主機最後密碼 P2 登入、舊密碼 P0/P1 被拒、受限帳號已同步；備機收件人／mail_from／站台 v1、pending.test、v2.test、v3.test、rp.test 都在（待 E-1010） |
| `reenable-after-disable`（E-1004；lastResult 清空與備機管理埠待 E-1018；備機站台待 E-1010） | 停用後再 request／confirm／啟用：VIP 回到主機、VIP:80 回應 v1、lastResult 清空（待 E-1018）、備機 12300 再關閉且 VIP:12300 開到主機（待 E-1018）、兩台 :80 站台設定保留（備機待 E-1010） |
| `disable-standby-unreachable-and-startup-release`（E-1004, E-1018；備機站台內容待 E-1010） | 停掉備機 keepalived／應用容器，主機 disable 回 partial=true／reason=unreachable、lastResult=disabledLocal／cause=unreachable／standbyWritten=true（disabledLocal 時備機可能仍留著主備設定，對齊 E-1018 Task 3）、主機放掉 VIP 且仍可服務；恢復備機容器後用 `java -jar nginxWebUI.jar $BOOT_OPTIONS --project.haRelease=true` 解除備機：exit 0、VIP 移除、12300 開放、可登入且 phase=off、:80 可服務、最後兩台 12300 開放且 VIP 不可連；備機站台仍回應 v1（待 E-1010） |

## 這個自動化沒涵蓋的（試車時另外驗）

* 30 分鐘要求逾時、確認後 15 分鐘未完成失效（等太久；由 JUnit 覆蓋）。
* `creditKey` 過期／換發 `rekey`、升級前已啟用的主備（需要舊版 v5.10.22 映像與升版順序）。
* 備機已解除但回執遺失的 `unconfirmed` 情境（需要精準斷網時機）。
* 備機角色直接呼叫 `disable` 的拒絕（備機 12300 已關閉，要從主機來源位址登入該機）。
* 「9 類設定」逐類資料庫層比對：本自動化用站台設定（預設站台、名稱虛擬主機、反向代理）
  的實際服務回應驗同步；逐類資料庫／檔案比對在 `E-1010`、`E-1020` 的試車另記。
* 實際寄信（切換通知信）到假 SMTP、三語與 360px 畫面、設計稿對照與錄影截圖：屬 UI 試車。

## 清理

```bash
node tests/integration/e-1003-ha/deploy.mjs --down
```

會停掉兩台的測試 compose、刪 volume 與 `~/e1003-ha`（不刪映像），並移除本次證據根
`private/` 下的測試密檔（僅限本次目錄、既有封存證據不動）。使用者密碼只用於本次執行，
`private/` 700、密檔 600；請勿把密碼或其他機密放進 `private/` 以外的證據檔或記錄。
