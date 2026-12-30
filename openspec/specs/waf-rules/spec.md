# waf-rules Specification

## Purpose

記錄 CrowdSec 防護的 WAF 規則分頁如何以白話名稱、一句說明與可展開的英文原文顯示規則目錄的類別與規則，以及載入、空與錯誤時的畫面。

## Requirements

### Requirement: 類別白話名稱與解釋

規則分頁 CRS 類別列 MUST 以白話名稱取代術語並顯示解釋；vpatch 類別列保留產品名（`_other` 顯示「其他」）並加已知漏洞解釋。

#### Scenario: CRS 類別列

- **WHEN** 目錄有 942100 與 `PHPUnit - RCE`，兩條規則都有近 7 天命中，使用繁中介面，開規則分頁
- **THEN** CRS 區有「竄改資料庫查詢」與「辨識可能改變網站讀寫資料庫內容的輸入」、沒有「SQL 注入」。

#### Scenario: vpatch 類別列

- **WHEN** 目錄有 942100 與 `PHPUnit - RCE`，兩條規則都有近 7 天命中，使用繁中介面，開規則分頁
- **THEN** vpatch 區有「PHPUnit」與「辨識可能利用特定軟體已知缺陷的請求」。

### Requirement: 規則白話名稱與一句說明

CRS 規則名稱 MUST 是「{類別白話名稱}・CRS {編號}」、說明是該類固定句；vpatch 依產品與 CVE 有無用四種句型（兩者都無用已知漏洞解釋），名稱有產品時「{產品} 的已知漏洞」、否則「已知漏洞」；類別不在 13 類時名稱「其他 WAF 規則 {編號}」、說明「辨識這條規則標記的異常網頁請求」。規則編號與 CVE 標籤照舊顯示。

#### Scenario: CRS 規則

- **WHEN** 開規則分頁、顯示全部
- **THEN** 942100 是「竄改資料庫查詢・CRS 942100」與「這條規則會比對類似資料庫指令的輸入」。

#### Scenario: 有產品與 CVE 的 vpatch 規則

- **WHEN** 開規則分頁、顯示全部
- **THEN** `vpatch-CVE-2017-9841` 是「PHPUnit 的已知漏洞」與「辨識可能利用 PHPUnit 漏洞 CVE-2017-9841 的請求」。

#### Scenario: 沒有產品也沒有 CVE 的 vpatch 規則

- **WHEN** 開規則分頁、顯示全部
- **THEN** label `Generic .env access` 無 CVE 的是「已知漏洞」與已知漏洞解釋。

### Requirement: 規則分頁保留英文原文

每條規則 MUST 有「查看英文原文」展開區（讀屏名稱「查看 {編號} 的英文原文」），列出英文原文的 label 與 description，空的那欄不顯示，兩者都空顯示「沒有可顯示的英文原文」。

#### Scenario: 只有 label 的規則

- **WHEN** 942100 有近 7 天命中，使用繁中介面，展開 942100
- **THEN** 「原文名稱」是 `SQL Injection Attack Detected via libinjection`，沒有「原文說明」。

#### Scenario: label 與 description 都空的規則

- **WHEN** label 與 description 都空的規則有近 7 天命中，使用繁中介面，展開該規則
- **THEN** 顯示「沒有可顯示的英文原文」。

### Requirement: 規則分頁載入、空與錯誤

載入中 MUST 顯示「正在載入 WAF 規則…」；請求失敗顯示「無法載入 WAF 規則」與「重試」，重試成功後讀屏宣布「WAF 規則已載入」；「只列命中」模式的空表格照舊；其他時候各區的空表格顯示「目前沒有符合顯示條件的規則」。

#### Scenario: 規則 API 回錯誤

- **WHEN** 使用繁中介面，規則 API 回錯誤，開分頁
- **THEN** 出現錯誤與重試。

#### Scenario: 重試成功

- **WHEN** 使用繁中介面，CRS 與 vpatch 兩區預期顯示的規則都有近 7 天命中，規則 API 回錯誤後改回正常，按重試
- **THEN** CRS 與 vpatch 兩區的規則都出現，`aria-live` 區有「WAF 規則已載入」。

#### Scenario: 近 7 天零命中

- **WHEN** 使用繁中介面，目錄有規則但近 7 天零命中，開分頁
- **THEN** 「只列命中」維持原本的空表格。

#### Scenario: 零命中時切到顯示全部

- **WHEN** 使用繁中介面，目錄有規則但近 7 天零命中，切到顯示全部
- **THEN** 規則出現。
