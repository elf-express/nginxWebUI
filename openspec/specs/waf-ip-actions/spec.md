# waf-ip-actions Specification

## Purpose

記錄 nginxWebUI 在 CrowdSec 防護的 WAF 事件頁直接封鎖或放行 IP 與網段時，怎麼解析與預覽輸入、怎麼逐項執行與回報結果，以及畫面的選取、確認與停用規則。

## Requirements

### Requirement: 封鎖與放行先預覽影響範圍

`targets/preview` MUST 去空白、略過空行，第一個無效行（格式不符、`/0`）回行號；`/32`、`/128` 當單一 IP，同值只算一次；超過 200 個有效項目、讀不到本機名單時失敗；MUST 只列會變更的項目與 IP、網段數，封鎖略過本機名單已有同值封鎖的，放行略過已在白名單且沒有要刪的決定的（單一 IP 查不限來源與類型的同址 `scope=Ip` 決定，網段只查本機名單網段內的 `scope=Ip` 封鎖）；單一 IP 查詢失敗 MUST 失敗，不當作零筆。

#### Scenario: 重複與空行只算一次

- **WHEN** 輸入 `198.51.100.24`、空行、`203.0.113.0/28`、`198.51.100.24/32`，預覽封鎖
- **THEN** 項目 2 個（IP 1、網段 1）。

#### Scenario: 第二行格式不符

- **WHEN** 第 2 行是 `203.0.113.999`，預覽
- **THEN** 無效行號 2。

#### Scenario: 拒絕 /0

- **WHEN** 輸入 `10.0.0.0/0`，預覽
- **THEN** 無效行號 1。

#### Scenario: 已封鎖的 IP 略過

- **WHEN** 本機名單已有 `198.51.100.24` 的封鎖，預覽封鎖同一 IP
- **THEN** 項目 0 個。

#### Scenario: 超過 200 個項目

- **WHEN** 輸入 201 個不同 IP，預覽
- **THEN** 失敗。

#### Scenario: 放行刪除失敗後可重試

- **WHEN** `198.51.100.24` 只有一筆同址 CAPI `scope=Ip` 決定，第一次放行時刪除回 503、白名單已寫入，預覽放行它
- **THEN** 仍列 1 個。
- **WHEN** LAPI 恢復並執行成功後再預覽
- **THEN** 項目 0 個。

#### Scenario: 單一 IP 查詢失敗

- **WHEN** 單一 IP 查詢回 503，預覽放行 `198.51.100.24`
- **THEN** 失敗。

### Requirement: 封鎖與放行逐項執行並回報

`targets/apply` MUST 逐項執行，封鎖照手動封鎖（時長空白 `4h`，scenario 照 `scenarioOf`），放行照加白名單；每項成功寫一則既有格式的操作紀錄；放行要白名單寫入且 CrowdSec `ok`／`notConfigured` 才算成功；回成功與失敗清單，一項失敗 MUST NOT 擋下其他項；執行前 MUST 用預覽的同一判準重查，已不需變更的帶 `skipped: true` 且不寫紀錄。

#### Scenario: 封鎖 IP 與網段

- **WHEN** 封鎖 `198.51.100.24`、`203.0.113.0/28`，時長空白，執行
- **THEN** 假 LAPI 收到 `scope` `ip` 與 `range`、`duration` `4h`、scenario `nginxwebui:manual` 各一則，兩則紀錄。

#### Scenario: 一項失敗不擋其他項

- **WHEN** 第二項 LAPI 回 503，執行
- **THEN** 成功 1、失敗 1，第一項的紀錄在。

#### Scenario: 放行刪除失敗後再執行

- **WHEN** 放行 `198.51.100.24`，刪它的決定回 503，執行
- **THEN** 失敗 1，白名單已有它。
- **WHEN** 再執行一次且 LAPI 正常
- **THEN** 成功 1。

#### Scenario: 執行前重查已不需變更

- **WHEN** 本機名單已有 `198.51.100.24` 的封鎖，執行封鎖它
- **THEN** `done` 1 項、`skipped` 為 true，沒有新紀錄、LAPI 沒收到新增。

### Requirement: 網段放行寫入白名單

放行網段 MUST 寫進白名單（名稱 `CrowdSec FP <網段>`），刪掉本機名單中 `scope=Ip` 且落在網段內的封鎖，網段封鎖保留並計數，社群名單不刪；紀錄沿用單一 IP 的格式；受限帳號放行網段 MUST 失敗（`loginStr.notPermission`），白名單不變。

#### Scenario: 只刪網段內的 IP 封鎖

- **WHEN** 本機名單有 `203.0.113.5`、`203.0.113.200` 兩個 IP 封鎖與 `203.0.113.0/24` 網段封鎖，放行 `203.0.113.0/28`
- **THEN** 刪掉 `203.0.113.5`，`203.0.113.200` 與網段封鎖留著，白名單多一行 `203.0.113.0/28`。

#### Scenario: 受限帳號不能放行網段

- **WHEN** 受限帳號放行 `203.0.113.0/28` 與 `198.51.100.24`，執行
- **THEN** 網段失敗、IP 成功，白名單只多 `198.51.100.24`。

#### Scenario: 社群決定保留

- **WHEN** `198.51.100.24` 有一筆 CAPI `scope=Ip` 決定，放行 `198.51.100.0/24`
- **THEN** 該社群決定保留。

### Requirement: WAF 事件列與勾選的封鎖放行

每列 MUST 有「封鎖 IP」「放行 IP」，只帶該列 IP；勾選只算本頁，搜尋、換頁 MUST 清除；表頭顯示全選、部分選取或未選，已選數用 `wafSelected`（1 筆用 `wafSelectedOne`）；沒選時批次按鈕停用；勾選的同一 IP 只送一次；三個入口都開同一個輸入視窗並帶入 IP 與處理方式。

#### Scenario: 同一 IP 只帶一次

- **WHEN** 本頁兩列同 IP、一列別的 IP，勾三列後按「封鎖所選項目」
- **THEN** 輸入視窗有 2 行、處理方式是封鎖。

#### Scenario: 換頁清除勾選

- **WHEN** 勾兩列後換頁，再回第一頁
- **THEN** 沒有勾選、批次按鈕停用。

#### Scenario: 單列放行

- **WHEN** 按某列「放行 IP」
- **THEN** 輸入視窗只有該列 IP、處理方式是放行。

### Requirement: 貼上對話框與送出前確認

輸入視窗 MUST 對空白顯示 `wafTargetEmpty`、無效行顯示 `wafTargetInvalid`（行號）且不進確認；確認畫面 MUST 列每個項目與 IP、網段數，網段附 `wafRangeImpact`，放行附 `wafAllowImpact`；依狀態顯示 `wafReviewLoading`、`wafNoAffected`、`wafReviewError`（可重試）、`wafApplyingTargets`、`wafAppliedTargets`、`wafApplyPartial`、`wafApplyError`；部分失敗只留失敗的項目；有放行成功時附既有的黑名單衝突提示與 `wlNeedApply`；關閉後焦點回觸發按鈕。

#### Scenario: 確認畫面列出影響數

- **WHEN** 預覽回 IP 1、網段 1，按「檢查影響範圍」
- **THEN** 確認畫面顯示「受影響的 IP：1 · 受影響的網段：1」與「會影響 203.0.113.0/28 內的所有位址」。

#### Scenario: 部分失敗只留失敗項

- **WHEN** 執行回成功 1、失敗 1
- **THEN** 確認畫面顯示「已處理 1 個項目，有 1 個項目無法處理」，只剩失敗那項。
- **WHEN** 再按「確認封鎖」
- **THEN** 只送那一項。

#### Scenario: 預覽請求失敗

- **WHEN** 預覽請求失敗
- **THEN** 顯示「無法確認受影響的 IP 與網段」與「重試」。

#### Scenario: 放行成功附套用提示

- **WHEN** 放行 2 項都成功
- **THEN** 顯示「已處理 2 個項目」與 `wlNeedApply` 的文字。

### Requirement: CrowdSec 不可用時停用 IP 操作

WAF 同步狀態 `configured` 為 false 或狀態讀取失敗時（含先前讀到 true、之後重讀失敗），列內封鎖與放行、批次封鎖與放行、「貼上 IP 或網段」共五種入口 MUST 停用，已勾選時也一樣，按鈕旁 MUST 顯示 `wafActionsUnavailable`。

#### Scenario: 未設定 CrowdSec

- **WHEN** `waf/status` 回 `configured: false`，開 WAF 事件
- **THEN** 五種入口停用，看到「目前無法封鎖或放行 IP，請檢查 CrowdSec 連線」。

#### Scenario: 重讀狀態失敗

- **WHEN** `waf/status` 先回 `configured: true`、勾選兩列，再按保留天數「儲存」且重讀 `waf/status` 回 500
- **THEN** 五種入口都停用（含批次按鈕），看到同一句。

### Requirement: 超管切到節點後也能放行網段

主控端切到節點後轉發 `crowdsecGuard/targets/apply` 時，MUST 以標頭 `X-NWUI-Operator-Super` 帶上主控端 session 帳號是不是超管，判定超管身分時 MUST NOT 採信請求自帶的同名標頭或 `operatorSuperAdmin`。節點沒有 session、以 creditKey 認證時，只有這個標頭是 `true` 且 creditKey 的帳號是超管才算超管。沿用既有略過及寫入失敗規則。其餘條件符合時，超管經節點放行網段 MUST 成功並寫入節點白名單。非超管的網段項 MUST 失敗（`loginStr.notPermission`），不寫入該網段，同批單一 IP 仍按原規則處理。

#### Scenario: 超管經節點放行網段

- **WHEN** 超管切到節點，放行 `198.18.0.0/28` 與 `198.18.1.9`
- **THEN** 兩項都成功，節點白名單有 `CrowdSec FP 198.18.0.0/28`。

#### Scenario: 受限帳號自己帶標頭也不算

- **WHEN** 受限帳號切到節點，放行 `198.18.2.0/28` 與一個 IP，另帶 `operatorSuperAdmin=true` 與標頭 `X-NWUI-Operator-Super: true`
- **THEN** 網段失敗（`loginStr.notPermission`）、IP 成功，白名單沒有 `CrowdSec FP 198.18.2.0/28`；節點收到的標頭是 `false`。

#### Scenario: 直接以 creditKey 呼叫節點沒有標頭

- **WHEN** 不經主控端，以超管帳號的 creditKey 直接呼叫節點的 `targets/apply`，不帶 `X-NWUI-Operator-Super`，放行 `198.18.4.0/28` 與 `198.18.4.9`
- **THEN** 網段失敗、IP 成功。
