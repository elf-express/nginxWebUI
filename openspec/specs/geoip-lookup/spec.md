# geoip-lookup Specification

## Purpose

記錄 GeoIP 國家與 ASN 庫讀取失敗時，系統多久重讀一次、換檔後何時生效，以及讀取失敗時記多少 log。

## Requirements

### Requirement: 壞檔只讀一次

mmdb 存在但無法讀取，且修改時間與大小不變時，系統 MUST 在每個 60 秒重讀間隔內，為國家查詢與版本讀取各開啟同一檔案至多一次。

#### Scenario: 多次打開 CrowdSec 畫面

- **WHEN** Country 庫損毀，「最近被擋下的 IP」有 200 列，使用者在一個間隔內開啟「IP 查詢」與「封鎖名單」各兩次
- **THEN** 查國家與讀版本各開檔一次，分別只記一筆 `cannot be loaded` 與「讀取 MMDB 版本失敗」
- **AND** 使用截尾後仍有數 MB 的壞檔時，兩個畫面 API 與 `/adminPage/geoip/versions` 的回應時間中位數各不超過正常檔的 3 倍
- **AND** 最近被擋下的 IP 與 Ip、Range、AS 決策的國家欄顯示「—」，Country 決策照常顯示國名，其他欄位正常且主控台沒有錯誤

### Requirement: 壞檔定時重試

讀取失敗的紀錄滿 60 秒後 MUST 失效，下一次查詢重新開檔。

#### Scenario: 只修正檔案權限

- **WHEN** 有效的 Country 庫因權限不足開檔失敗，隨後恢復權限，檔案內容、修改時間與大小都沒變
- **THEN** 失敗後 59,999 毫秒內國家仍不可用，滿 60,000 毫秒後第一次查詢恢復顯示「代碼 國名」

### Requirement: 換檔立即生效

讀取失敗後，若修改時間或大小至少一項改變，系統 MUST 在下次查詢時立即重讀。兩者都沒變時等重讀間隔到期。

#### Scenario: 只改變檔案大小

- **WHEN** 在重讀間隔內將壞檔換成修改時間相同、大小不同的可讀 mmdb
- **THEN** 下一次查詢立即顯示「代碼 國名」

#### Scenario: 只改變修改時間

- **WHEN** 在重讀間隔內將壞檔換成大小相同、修改時間不同的檔案
- **THEN** 下一次查詢立即重新開檔

### Requirement: 每個請求的版本檢查不再重讀壞檔

後台請求檢查三個 GeoIP 庫版本時，對修改時間與大小不變的壞檔，系統 MUST 在一個重讀間隔內只開檔一次、只寫一筆「讀取 MMDB 版本失敗」。

#### Scenario: 登入及瀏覽多個畫面

- **WHEN** Country 庫損毀，在重讀間隔內登入、瀏覽多個後台畫面並呼叫多個 API
- **THEN** 版本檢查只開檔一次、記一筆「讀取 MMDB 版本失敗」，防護與憑證頁顯示「待確認」，原因為「無法讀取版本,檔案可能損壞」

#### Scenario: 新檔與更早的可讀檔修改時間相同

- **WHEN** 版本讀取失敗後換上可讀檔，修改時間或大小至少一項與壞檔不同
- **THEN** 下一個請求立即取得新版本，即使修改時間與更早讀取成功的舊檔相同也一樣
- **AND** 修改時間與大小若都與壞檔相同，滿重讀間隔才重讀

### Requirement: WAF 事件寫入不再逐筆重讀

Country 庫損毀時，系統 MUST 在重讀間隔內避免逐筆重新開檔，並正常寫入 WAF 事件。

#### Scenario: 同步多筆新事件

- **WHEN** Country 庫損毀，同步至少兩筆新 WAF 事件
- **THEN** 事件全部寫入，國家為 null，間隔內只開檔一次、記一筆 `cannot be loaded`，沒有 `geo lookup failed`

### Requirement: 讀取失敗只記一筆 log

查國家時若檔案讀取失敗，修改時間與大小不變，系統 MUST 每個檔案每個間隔只記一筆 `cannot be loaded`，不記 `geo lookup failed`。

#### Scenario: 跨兩個間隔查詢多個 IP

- **WHEN** 在一個重讀間隔內對壞檔查詢多個 IP，第二個間隔再查詢
- **THEN** 第一個間隔只有一筆 `cannot be loaded`，第二個間隔查詢後合計兩筆，沒有 `geo lookup failed`
