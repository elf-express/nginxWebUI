## Purpose

憑證 DNS 供應商金鑰在讀取、儲存、複製與畫面上的處理方式。本單驗收條件中標 `cert-dns-credentials` 的各條歸在這裡。

## MODIFIED Requirements

### Requirement: 舊憑證頁的金鑰輸入框不顯示明文

系統 MUST 讓兩套舊憑證頁的 9 個秘密值輸入框是 `type="password"`、`autocomplete="new-password"`；開啟編輯視窗時 17 個機密輸入框都是空的，已設定的欄位 placeholder 顯示 `certStr.secretSet` 的翻譯；之後按「新增」時 placeholder 還原（舊行為：全部是文字框，編輯時回填金鑰明文）。

#### Scenario: 獨立憑證頁編輯顯示密碼框

- **WHEN** 資料庫有 `dnsType=ali` 的憑證，兩個金鑰都有值，超管開 `/adminPage/cert`，按該列「編輯」
- **THEN** `#aliSecret` 的 `type` 是 `password`、值為空、`placeholder` 為「已設定，留空表示不變」（依目前語系）；`#aliKey` 的值為空、placeholder 相同。

#### Scenario: 防護與憑證頁編輯顯示密碼框

- **WHEN** 同一筆，開 `/adminPage/protectionCert?legacy=1` 的憑證分頁，按「編輯」
- **THEN** 結果同上。

#### Scenario: 新增時 placeholder 還原

- **WHEN** 在 `/adminPage/cert` 先按該列「編輯」、關閉視窗，再按「新增」
- **THEN** `#aliSecret`、`#aliKey` 的 placeholder 為空，`#hwUsername`、`#hwDomainName` 的 placeholder 為 `hw_xxxxxxxxxxxxxxx_xx`。

### Requirement: 舊憑證頁複製不經過瀏覽器帶金鑰

系統 MUST 讓兩套舊憑證頁按「複製」時，表單的 `cloneFrom` 是來源 id、機密輸入框為空，送出後新紀錄帶有來源的金鑰（舊行為：前端從 `cert/detail` 拿到金鑰明文回填，再隨表單送出）。

#### Scenario: 獨立憑證頁複製

- **WHEN** 來源憑證 `dnsType=ali`、兩個金鑰有值，在 `/adminPage/cert` 按「複製」、確認、改網域為 `clone.example.com`、送出
- **THEN** 頁面重新載入；`cert/detail`（新紀錄）的 `aliKeySet`、`aliSecretSet` 為 true；E2E 記錄的 `cert/detail` 與 `cert/addOver` 回應文字都不含來源金鑰原值。

#### Scenario: 防護與憑證頁複製

- **WHEN** 同上，改在 `/adminPage/protectionCert?legacy=1` 的憑證分頁操作
- **THEN** 結果同上，送出的表單 `cloneFrom` 取自 `#certCloneFrom`。

### Requirement: 憑證相關頁面不輸出金鑰

系統 MUST 讓獨立憑證頁、防護與憑證頁、站台頁的 HTML 不含任何機密欄位的值（現況已符合，本單加測試防止退化）。

#### Scenario: 頁面 HTML 不含金鑰

- **WHEN** 資料庫有一筆憑證，17 個機密欄位都填 `e576-secret-<欄位名>`，超管 GET `/adminPage/cert`、`/adminPage/protectionCert`、`/adminPage/protectionCert?legacy=1`、`/adminPage/protectionCert/pageData`、`/adminPage/protectionCert/certPage`、`/adminPage/server`
- **THEN** 六個回應的 HTML 都不含 `e576-secret`。
