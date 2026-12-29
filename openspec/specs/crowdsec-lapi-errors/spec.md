# crowdsec-lapi-errors Specification

## Purpose

記錄 nginxWebUI 呼叫 CrowdSec LAPI 的封鎖名單、決定與 alert 端點時，怎麼依 LAPI 回的狀態碼區分連不上與其他錯誤，以及各頁面據此顯示的訊息與錯誤碼。

## Requirements

### Requirement: LAPI 回 5xx 時封鎖名單與決定端點回報連不上

nginxWebUI 呼叫 LAPI 的封鎖名單、單一 IP 的決定、加入封鎖、刪除決定、列出 alert 與有效決定的 alert 時，LAPI 回 500～599 MUST 當成連不上（錯誤碼 `crowdsec_lapi_unavailable`）；封鎖名單頁 MUST 顯示 `crowdsecStr.statusUnreachable` 的文字；其他非 2xx MUST 照舊當一般錯誤（`crowdsec_error`）；帶 JWT 的端點重新登入後仍回 401 MUST 維持 `crowdsec_machine_unauthorized`（既有行為不變）。

#### Scenario: 封鎖名單遇到 503

- **WHEN** 假 LAPI 的 `/v1/decisions` 回 503，開「CrowdSec 防護」的封鎖名單
- **THEN** 顯示 `crowdsecStr.statusUnreachable` 的文字（舊：一般錯誤文字）。

#### Scenario: 封鎖名單遇到 400

- **WHEN** `/v1/decisions` 回 400，開封鎖名單
- **THEN** 顯示一般錯誤文字（與舊相同）。

#### Scenario: 加入封鎖遇到 502

- **WHEN** POST `/v1/alerts` 回 502，用戶端加入封鎖
- **THEN** 錯誤碼 `crowdsec_lapi_unavailable`（舊：`crowdsec_error`）。

#### Scenario: 5xx 的邊界

- **WHEN** decisions 回 500、599
- **THEN** 連不上。
- **WHEN** decisions 回 499
- **THEN** 一般錯誤。

#### Scenario: 所有 JWT 都回 401 時手動加入封鎖

- **WHEN** 假 LAPI 設成所有 JWT 都回 401（`rejectAllJwt`），手動加入封鎖
- **THEN** 錯誤訊息是 `crowdsec_machine_unauthorized`（`crowdsecStr.machineInvalid` 的文字），與舊相同。

### Requirement: LAPI 回 5xx 時各呼叫端停止並回報連不上

LAPI 回 500～599 時，ASN 封鎖推送與依原因前綴刪除 MUST 立即停止；手動加入封鎖、列出 alert、ASN 撤銷 MUST 回報連不上（`crowdsecStr.statusUnreachable`，沒有語系時是錯誤碼 `crowdsec_lapi_unavailable`）；IP 查詢的 CrowdSec 那層 reason MUST 是 `crowdsec_lapi_unavailable`；白名單刪決定的錯誤碼 MUST 是 `crowdsec_lapi_unavailable`；有效決定的 alert 回 5xx 時，封鎖名單 MUST 照舊列出、封鎖時間顯示「—」。

#### Scenario: 手動加入封鎖遇到 502

- **WHEN** POST `/v1/alerts` 回 502，手動加入封鎖
- **THEN** 回應訊息是連不上（舊：一般錯誤）。

#### Scenario: ASN 封鎖推送第一段遇到 503

- **WHEN** ASN 封鎖推送三段網段，第一段回 503，推送
- **THEN** 只送出 1 次，意圖 `failed`、`lastError` `lapi_unavailable`（舊：三段都送、記失敗）。

#### Scenario: IP 查詢遇到 500

- **WHEN** IP 查詢時 decisions 回 500
- **THEN** CrowdSec 那層 reason 是 `crowdsec_lapi_unavailable`（舊：`crowdsec_error`）。

#### Scenario: 依原因前綴刪除遇到 503

- **WHEN** 依原因前綴刪除 2 筆，刪除端點每筆都回 503（第一筆就遇到）
- **THEN** 只送出 1 次刪除、回報連不上（舊：兩筆都送、回刪除 0 筆）。

#### Scenario: 白名單刪決定遇到 503

- **WHEN** 白名單一個 IP，刪它的 decision 回 503
- **THEN** 結果的 CrowdSec 錯誤碼 `crowdsec_lapi_unavailable`（舊：`crowdsec_error`）。

#### Scenario: 列出 alert 遇到 503

- **WHEN** 列出 alert 回 503
- **THEN** 回應訊息是連不上（舊：`crowdsec_error`）。

#### Scenario: ASN 撤銷遇到 503

- **WHEN** ASN 撤銷時依原因刪除回 503
- **THEN** 回報連不上（舊：一般錯誤）。

#### Scenario: 有效決定的 alert 遇到 5xx

- **WHEN** 有效決定的 alert 回 5xx，開封鎖名單
- **THEN** 照舊列出，封鎖時間「—」（與舊相同）。
