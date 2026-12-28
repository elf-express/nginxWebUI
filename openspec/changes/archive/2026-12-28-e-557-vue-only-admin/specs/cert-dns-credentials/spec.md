## MODIFIED Requirements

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

### Requirement: 憑證相關頁面不輸出金鑰

系統 MUST 讓防護與憑證頁、站台頁的回應不含任何機密欄位的值（現況已符合，本單加測試防止退化）。

#### Scenario: 頁面 HTML 不含金鑰

- **WHEN** 資料庫有一筆憑證，17 個機密欄位都填 `e576-secret-<欄位名>`，超管 GET `/adminPage/protectionCert`、`/adminPage/protectionCert/pageData`、`/adminPage/protectionCert/certPage`、`/adminPage/server`
- **THEN** 四個回應都不含 `e576-secret`。

## REMOVED Requirements

### Requirement: 舊憑證頁的金鑰輸入框不顯示明文

**Reason**: 兩套舊憑證頁都拿掉。

**Migration**: Vue 憑證表單由 protection-cert-page「憑證機密欄位不顯示明文」負責。

### Requirement: 舊憑證頁複製不經過瀏覽器帶金鑰

**Reason**: 兩套舊憑證頁都拿掉。

**Migration**: Vue 頁的複製由 protection-cert-page「憑證複製」負責，後端規則仍在本檔「複製憑證由後端帶入金鑰」。

### Requirement: 舊憑證頁編輯時必填改看旗標

**Reason**: 兩套舊憑證頁都拿掉。

**Migration**: Vue 憑證表單的同一規則由 protection-cert-page「憑證必填看旗標」負責。
