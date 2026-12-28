# cert-dns-credentials Specification

## Purpose

憑證 DNS 供應商金鑰在讀取、儲存、複製與畫面上的處理方式。本單驗收條件中標 `cert-dns-credentials` 的各條歸在這裡。

## Requirements

### Requirement: 憑證金鑰已設定旗標

系統 MUST 讓 `cert/detail`、`/api/cert/getPage` 的每一筆、`cert/addOver`、`/api/cert/addOver` 的 `obj`，都帶「背景與限制」機密欄位表的 17 個 `<欄位>Set` 布林欄位；欄位有非空白的值時為 true，否則為 false。

#### Scenario: 部分機密欄位有值

- **WHEN** 資料庫有一筆憑證，`aliKey="k"`、`aliSecret="s"`，其他 15 個機密欄位為 null 或空字串，超管 POST `cert/detail`（`id` 為該筆）
- **THEN** `obj.aliKeySet`、`obj.aliSecretSet` 為 true，其餘 15 個旗標為 false，沒有任何旗標是 null。

### Requirement: 編輯憑證時空白金鑰保留舊值

系統 MUST 在編輯既有憑證（`id` 不為空）時，對送來的機密欄位若是 null、空字串或只有空白就保留資料庫裡的舊值；有非空白的值就用新值。

#### Scenario: 空白金鑰保留舊值

- **WHEN** 資料庫有 `dnsType=ali`、`aliKey="k1"`、`aliSecret="s1"`，POST `cert/addOver` 帶同一個 `id`、`aliKey=""`、`aliSecret=""`，其他欄位照該筆原值送出
- **THEN** `success:true`，資料庫裡 `aliKey` 仍是 `k1`、`aliSecret` 仍是 `s1`。

#### Scenario: 只改一個金鑰

- **WHEN** 同一筆憑證 POST `cert/addOver`，`aliSecret="s2"`、`aliKey=""`
- **THEN** 資料庫 `aliSecret="s2"`、`aliKey="k1"`。

### Requirement: 複製憑證由後端帶入金鑰

系統 MUST 在新增憑證時帶 `cloneFrom=<來源 id>` 時，讓空白的機密欄位改用來源憑證的值、有填的用新值；來源不存在就回 `certStr.cloneSourceInvalid`、不寫入；編輯時忽略 `cloneFrom`。

#### Scenario: 從來源帶入空白金鑰

- **WHEN** 來源 A 有 `dnsType=cf`、`cfEmail="e"`、`cfKey="k"`，POST `cert/addOver` 不帶 `id`、`domain=b.example.com`、`dnsType=cf`、`cfEmail=""`、`cfKey=""`、`cloneFrom=A.id`
- **THEN** 新紀錄的 `cfEmail="e"`、`cfKey="k"`；回應 `obj.cfKeySet` 為 true，回應文字不含 `e` 與 `k` 這兩個原值（測試用不會誤中的值，例如 `e576-secret-cfKey`）。

#### Scenario: 來源不存在

- **WHEN** `cloneFrom` 是不存在的 id
- **THEN** 回 `success:false`、`msg` 為 `certStr.cloneSourceInvalid` 的翻譯，`Cert` 筆數不變。

#### Scenario: 編輯時忽略 cloneFrom

- **WHEN** 帶 `id=A.id`、`cloneFrom=B.id`、`cfKey=""`
- **THEN** A 的 `cfKey` 仍是 A 的舊值，不會換成 B 的值。

#### Scenario: cloneFrom 空白視同沒帶

- **WHEN** 不帶 `id`、`cloneFrom=""`、`domain=c.example.com`、`dnsType=ali`、`aliKey="e576-secret-aliKey"`、`aliSecret="e576-secret-aliSecret"`
- **THEN** `success:true`，新紀錄照呼叫端的值存，沒有回 `certStr.cloneSourceInvalid`。

#### Scenario: 來源不存在時不搬上傳檔

- **WHEN** JUnit，`type=1`、帶有效上傳 ticket、`cloneFrom` 為不存在的 id
- **THEN** 回 `certStr.cloneSourceInvalid`，ticket 對應的暫存檔仍在原處、目的目錄沒有新檔。

### Requirement: 申請與續簽仍使用已存的金鑰

系統 MUST 讓用空白金鑰編輯過的憑證，在申請與續簽時組出的環境變數仍是資料庫裡的金鑰。

#### Scenario: 申請使用已存金鑰

- **WHEN** JUnit 準備 `dnsType=cfToken`、`cfToken="t1"` 的憑證，以 `cfToken=""` 編輯，呼叫 `apply(id, "issue")`（執行器替換成記錄參數的假物件）
- **THEN** 環境變數含 `CF_Token=t1`。

#### Scenario: 續簽使用已存金鑰

- **WHEN** 同一筆、同樣以 `cfToken=""` 編輯過，呼叫 `apply(id, "renew")`
- **THEN** 記錄到的參數含 `--renew`，環境變數含 `CF_Token=t1`。既有的 `CertControllerAcmeTest` 在 `renew` 時只檢查參數，所以這個情境在新測試裡另外驗，不沿用既有測試。

### Requirement: 憑證相關頁面不輸出金鑰

系統 MUST 讓防護與憑證頁、站台頁的回應不含任何機密欄位的值（現況已符合，本單加測試防止退化）。

#### Scenario: 頁面 HTML 不含金鑰

- **WHEN** 資料庫有一筆憑證，17 個機密欄位都填 `e576-secret-<欄位名>`，超管 GET `/adminPage/protectionCert`、`/adminPage/protectionCert/pageData`、`/adminPage/protectionCert/certPage`、`/adminPage/server`
- **THEN** 四個回應都不含 `e576-secret`。

### Requirement: 新增字串三語同步

系統 MUST 讓三份 `messages*.properties` 都有 `certStr.secretSet`、`certStr.cloneSourceInvalid`，值與「已決定的做法／i18n」的表相同。此需求為「新增字串三語同步」在 `cert-dns-credentials` 的部分，`exportStr.noPermission` 由 `config-data-export` 負責。

#### Scenario: 三語鍵存在且值正確

- **WHEN** 讀三份 `messages*.properties`
- **THEN** `certStr.secretSet`、`certStr.cloneSourceInvalid` 兩個鍵都存在；`messages_en_US.properties` 的這兩個值不含 CJK 字元；簡中與繁中的值用 `\uXXXX` 寫，解碼後與表相同。

### Requirement: 憑證讀取不回傳金鑰

系統 MUST 讓 `cert/detail` 回 `CertView`，只含「已決定的做法／`CertView`」列出的照原值欄位與 17 個旗標，不含任何機密欄位（舊行為：回傳整列 `Cert`，包含 17 個機密欄位的明文）。仍允許 GET。

#### Scenario: 讀取回應不含金鑰

- **WHEN** 資料庫有一筆憑證，17 個機密欄位都填 `e576-secret-<欄位名>`、`cfAccountId="acc"`、`cfZoneId="zone"`，受限帳號 GET `cert/detail?id=<id>`
- **THEN** 回應文字不含 `e576-secret`；`obj.cfAccountId="acc"`、`obj.cfZoneId="zone"`；`obj` 沒有 `aliSecret`、`cfToken`、`hwPassword` 等 17 個鍵。

### Requirement: 憑證 API 列表不回傳金鑰

系統 MUST 讓 `/api/cert/getPage` 的 `records` 每一筆都是 `CertView`，`endTime` 的計算照舊（舊行為：回傳 `Cert`，包含 17 個機密欄位的明文）。

#### Scenario: API 列表不含金鑰

- **WHEN** 同上一筆資料、開了 API 的帳號帶 `token` → GET `/api/cert/getPage`
- **THEN** 回應文字不含 `e576-secret`；該筆有 `aliSecretSet: true`；`type=0` 且 `makeTime` 有值的那筆，`endTime` 等於 `makeTime + 7776000000`。

### Requirement: 儲存憑證的回應不回傳金鑰

系統 MUST 讓 `cert/addOver`、`/api/cert/addOver` 成功時，`obj` 是儲存後重讀的 `CertView`（舊行為：回傳呼叫端送來的物件，含送出的金鑰明文）。`obj.id`、`obj.pem`、`obj.key` 照舊有值。

#### Scenario: 新增回應不含金鑰

- **WHEN** POST `cert/addOver`，新增 `type=0`、`dnsType=gd`、`gdKey="e576-secret-gdKey"`、`gdSecret="e576-secret-gdSecret"`
- **THEN** 回應文字不含 `e576-secret`；`obj.gdKeySet`、`obj.gdSecretSet` 為 true；`obj.id` 不為空。

#### Scenario: 手動上傳回應保留 pem

- **WHEN** `tests/e2e/75-conf-setting-guard.spec.js` 的手動上傳案例
- **THEN** `obj.pem` 仍符合 `/cert\/e577-a\.example\.com\/e577\.pem$/`。

### Requirement: 不再能以清空輸入框刪除已存的金鑰

系統 MUST NOT 在編輯既有憑證時，因把機密欄位清空就清除已存的值。原因：讀取不回明文後，空白代表「沒有要改」，無法分辨「要清除」；需要清除的情境只有換掉外流或不再使用的金鑰。遷移方式：要清除就刪除該憑證後重建；換新金鑰直接填新值即可。

#### Scenario: 表單清空不再刪除金鑰

- **WHEN** 資料庫有 `dnsType=ali`、`aliSecret="s1"`，POST `cert/addOver`（同一 `id`），`aliSecret=""`
- **THEN** 資料庫 `aliSecret` 仍是 `s1`；舊行為是變成空字串。

#### Scenario: API 清空不再刪除金鑰

- **WHEN** 同一筆，開了 API 的帳號帶 `token` POST `/api/cert/addOver`（同一 `id`），`aliSecret=""`
- **THEN** 資料庫 `aliSecret` 仍是 `s1`；舊行為是變成空字串。
