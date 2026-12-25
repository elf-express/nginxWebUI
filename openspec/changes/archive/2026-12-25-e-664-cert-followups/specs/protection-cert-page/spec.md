## ADDED Requirements

### Requirement: API 取得 DNS 記錄失敗時回失敗

`/api/cert/getTxtValue` 取得失敗時 MUST 回外層 `success:false` 與失敗的訊息；成功時回應不變。三例都帶超管 token POST。「訊息值」＝執行時語系下用那個鍵取出的文字。

#### Scenario: 找不到憑證

- **WHEN** `certId=no-such-cert`，沒有這筆
- **THEN** 外層 `success` false，`msg` 是 `commonStr.errorInfo` 的訊息值。

#### Scenario: ACME-DNS 註冊失敗

- **WHEN** 網域 `b3-reg.example.com` 的憑證；設定沒有 `fulldomain`；向 ACME-DNS 註冊連線失敗
- **THEN** 外層 false，`msg` 是 `certStr.error7` 的訊息值；設定仍沒有 `fulldomain`。

#### Scenario: 取得成功

- **WHEN** 網域 `a.example.com`；已有 ACME-DNS 帳號
- **THEN** 外層 true，`obj.success` true，`obj.obj` 一筆：`type` `CNAME`、`domain` `_acme-challenge.a.example.com`、`value` 是帳號的 fulldomain。

### Requirement: 存檔時空白的憑證路徑保留舊值

編輯既有憑證、存檔後類型不是 1（不帶 `type` 用舊類型）時，送來空字串或只有空白的 `pem`、`key`，系統 MUST 保留舊值，兩欄各自判斷；null 照舊保留，非空白照舊寫入。每例一筆自己的憑證（`b7-1.example.com` 起），帶同一個 `id`、`domain`；未另寫的是 `type=0`、舊值 `/h/old.cer`、`/h/old.key`，經後台 `cert/addOver` 送出，存檔後用 `cert/detail` 重查。「手動」＝`type=1`，兩欄指向 `<home>/cert/<網域>/` 底下有效的檔。

#### Scenario: 空白的 key 保留舊值

- **WHEN** 送出 `type=0`、`pem=/h/new.cer`、`key=""`
- **THEN** 成功；`pem` 新值、`key` 舊值。

#### Scenario: 空白的 pem 保留舊值

- **WHEN** 送出 `type=0`、`pem=""`、`key=/h/new.key`
- **THEN** 成功；`pem` 舊值、`key` 新值。

#### Scenario: 兩欄空字串保留舊值

- **WHEN** 送出 `type=0`、兩欄 `""`
- **THEN** 成功；兩欄舊值。

#### Scenario: 兩欄只有空白保留舊值

- **WHEN** 送出 `type=0`、兩欄各兩個半形空白
- **THEN** 成功；兩欄舊值。

#### Scenario: 不帶兩欄保留舊值

- **WHEN** 送出 `type=0`，不帶兩欄
- **THEN** 成功；兩欄舊值。

#### Scenario: 不帶類型時保留舊值

- **WHEN** 送出不帶 `type`（舊類型 0）、兩欄 `""`
- **THEN** 成功；兩欄舊值，`type` 仍 0。

#### Scenario: 手動憑證不帶類型送空白

- **WHEN** 手動；送出不帶 `type`、兩欄 `""`
- **THEN** 失敗，`msg` 是 `commonStr.IncompleteEntry` 的訊息值；三欄不變。

#### Scenario: 手動憑證帶類型 1 送空白

- **WHEN** 手動；送出 `type=1`、兩欄 `""`
- **THEN** 失敗，`msg` 是 `commonStr.IncompleteEntry` 的訊息值；兩欄不變。

#### Scenario: 經 API 把手動憑證改成類型 0

- **WHEN** 手動；帶超管 token 送 `/api/cert/addOver`：`type=0`、`dnsType=ali`、兩欄 `""`
- **THEN** 成功；`type` 變 0，兩欄仍是原路徑。

#### Scenario: 非空白照舊寫入

- **WHEN** 送出 `type=0`、`/h/new.cer`、`/h/new.key`
- **THEN** 成功；兩欄新值。

#### Scenario: 新增時照送出的值存

- **WHEN** 送出不帶 `id`，`domain=b7-new.example.com`、`type=0`、兩欄 `""`
- **THEN** 成功；新那筆兩欄是空字串；其他憑證不變。

## MODIFIED Requirements

### Requirement: 沒有 pem 的憑證可以編輯

系統 MUST 讓 `pem` 或 `key` 為空（null、缺欄、空字串）的憑證能開編輯表單、開出來的是那一筆，一邊缺值時另一邊的檔名值照常帶入；Vue 版與兩個舊憑證頁都一樣。「編輯沒有 pem 的憑證」「讀不到憑證」是 Vue 版的情境；「讀不到憑證」（`obj:null`）不適用舊頁。下列五筆都是 `type=0`、`dnsType=ali`，兩頁是舊防護與憑證頁（`/adminPage/protectionCert?legacy=1` 的憑證分頁）與舊憑證頁（`/adminPage/cert`），分開操作、分開斷言。「打開了這一筆」＝對話框顯示（舊防護與憑證頁 `#certWindowDiv`、舊憑證頁 `#windowDiv`），隱藏 id（`#certHidId`、`#id`）與 `#domain` 是這一筆；「檔名值」＝`#pemPath`、`#keyPath` 的 `textContent`，只驗值、不驗看不看得見。

#### Scenario: 編輯沒有 pem 的憑證

- **WHEN** 有一筆經 `/api/cert/addOver` 建立、不帶 pem 的 `type=0` 憑證，按編輯
- **THEN** 對話框正常開啟，pem 與 key 的顯示為空。

#### Scenario: 讀不到憑證

- **WHEN** 按編輯，`cert/detail` 回 `obj:null`
- **THEN** 顯示 `commonStr.errorInfo`。

#### Scenario: 兩欄都沒有的憑證在舊防護與憑證頁

- **WHEN** 一筆網域 `b2-none.example.com`、經 `/api/cert/addOver` 建立、不帶 `pem` 與 `key` 的憑證，在舊防護與憑證頁按編輯
- **THEN** 打開了這一筆；兩個檔名值都空。

#### Scenario: 兩欄都沒有的憑證在舊憑證頁

- **WHEN** 一筆網域 `b2-none.example.com`、經 `/api/cert/addOver` 建立、不帶 `pem` 與 `key` 的憑證，在舊憑證頁按編輯
- **THEN** 打開了這一筆；兩個檔名值都空。

#### Scenario: 只缺 key

- **WHEN** 一筆網域 `b2-pem.example.com`、經 `/api/cert/addOver` 建立、`pem=/h/a.pem`、不帶 `key` 的憑證，在兩頁各按編輯
- **THEN** 兩頁都打開了這一筆；檔名值是 `a.pem`、空。

#### Scenario: 只缺 pem

- **WHEN** 一筆網域 `b2-key.example.com`、經 `/api/cert/addOver` 建立、`key=/h/a.key`、不帶 `pem` 的憑證，在兩頁各按編輯
- **THEN** 兩頁都打開了這一筆；檔名值是空、`a.key`。

#### Scenario: 兩欄空字串

- **WHEN** 一筆網域 `b2-blank.example.com`、經後台 `cert/addOver` 建立、兩欄 `""` 的憑證，在兩頁各按編輯
- **THEN** 兩頁都打開了這一筆；兩個檔名值都空。

#### Scenario: 兩欄都有

- **WHEN** 一筆網域 `b2-full.example.com`、經 `/api/cert/addOver` 建立、`pem=/h/a.pem`、`key=/h/a.key` 的憑證，在兩頁各按編輯
- **THEN** 兩頁都打開了這一筆；檔名值是 `a.pem`、`a.key`。

### Requirement: 舊頁照字面顯示資料

`/adminPage/protectionCert?legacy=1`、`/adminPage/denyAllow`、`/adminPage/cert` MUST 照字面顯示名單名稱、國家代碼、憑證路徑、憑證 id、搜尋關鍵字與 DNS 記錄，不執行其中的 HTML 或 JavaScript。「沒有執行」＝操作後 `window.__x` 仍是 undefined。

#### Scenario: 資料含可執行的標記

- **WHEN** 名單名稱、資料庫裡國家規則的 countries、手動憑證的 pem 路徑都是 `<img src=x onerror=window.__x=1>`，在 `/adminPage/protectionCert?legacy=1`、`/adminPage/denyAllow`、`/adminPage/cert` 切過相關分頁，並打開已選國家與 DNS 記錄
- **THEN** 字串照字面顯示，`window.__x` 仍為 undefined。

#### Scenario: 搜尋關鍵字含可執行的標記

- **WHEN** 開啟 `/adminPage/protectionCert?legacy=1&certKeywords=<img src=x onerror=window.__x=1>`
- **THEN** 關鍵字照字面顯示，`window.__x` 仍為 undefined。

#### Scenario: 憑證 id 跳出屬性

- **WHEN** 網域 `i4-attr.example.com`、id 是 `f">` 接 `<img src=x onerror=window.__x=1>`，開舊防護與憑證頁的憑證分頁、再開 `/adminPage/cert`
- **THEN** 兩頁都沒有執行；這一列勾選框的 `value` 等於那個 id。

#### Scenario: 憑證 id 跳出 JavaScript 字串

- **WHEN** 網域 `i4-js.example.com`、id 是 `f');window.__x=1;('`，兩頁各按這一列的編輯
- **THEN** 沒有執行；對話框顯示，隱藏 id 等於那個 id 原樣，`#domain` 是 `i4-js.example.com`；沒開或開錯都不通過。

### Requirement: 憑證下載互不干擾

每次憑證下載 MUST 在記憶體裡打包，不在磁碟建立暫存檔或目錄，結果不受其他下載與設定檢查影響；憑證或檔案不存在回 404。「手動憑證」＝`type=1`、兩個有效的檔；「zip 正確」＝剛好兩項，名稱是 `pem`、`key` 的檔名，內容與來源相同。

#### Scenario: 同時下載兩筆

- **WHEN** 兩筆不同的手動憑證同時各下載 20 次
- **THEN** 每個 zip 只含自己的兩個檔；前後 `<home>/temp` 底下沒有多出項目。

#### Scenario: temp 是一般檔案

- **WHEN** `<home>/temp` 是一般檔案，下載
- **THEN** 成功、zip 正確；它仍是那個檔、內容不變。

#### Scenario: temp 不存在

- **WHEN** `<home>/temp` 不存在，下載
- **THEN** 成功、zip 正確；之後仍不存在。

#### Scenario: 下載時反覆刪除重建 temp

- **WHEN** 一個執行緒下載同一筆 200 次，另一個同時反覆刪除並重建 `<home>/temp`，兩邊等同一個起跑訊號，刪除執行緒在第 200 次結束後才停
- **THEN** 200 次都成功、每次 zip 正確；下載期間完成的刪除重建輪數必須大於 0（下載前後各讀一次，差值大於 0）。

#### Scenario: 下載成功的回應

- **WHEN** 下載成功
- **THEN** 檔名 `cert.zip`、`Content-Type` `application/octet-stream`、兩項名稱是兩個檔名。

#### Scenario: 憑證的檔案有問題

- **WHEN** 五種各自準備：`key` 檔已刪；`key` 空字串；`key` null；`pem` 內容不是憑證；`pem`、`key` 不同目錄但同名，各下載一次
- **THEN** 都 404。

#### Scenario: 憑證不存在

- **WHEN** 下載不存在的 id
- **THEN** 回 404，不是 500。
