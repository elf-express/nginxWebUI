## ADDED Requirements

### Requirement: HTTP 反向代理存檔失敗時資料不變

儲存 HTTP 反向代理時，server、它的參數、location 與 location 的參數 MUST 全部寫入，或在任何一步出錯時全部維持存檔前的內容。錯誤 MUST 照原樣往外丟，不得當成存檔成功。

#### Scenario: 更新時資料庫拒絕其中一筆參數

- **WHEN** 已有一個 HTTP server，`descr` 為 `before`，有 1 筆 server 參數 `X-Old` 與 1 個帶參數 `L-Old` 的 location `/old`，資料庫會拒絕名稱為 `BAD` 的參數，以同一個 id 存檔，`descr` 改 `after`、server 參數改 `X-New`、location 改 `/new` 並帶參數 `BAD`
- **THEN** 丟出錯誤，server、location 與參數的每一列每一欄都和存檔前相同

#### Scenario: 更新時 location 參數不是陣列

- **WHEN** 已有一個 HTTP server，`descr` 為 `before`，有 1 筆 server 參數 `X-Old` 與 1 個帶參數 `L-Old` 的 location `/old`，超管 POST `/adminPage/server/addOver`，`descr` 改 `after`，location 改 `/new` 且 `locationParamJson` 為 `{"a":1}`
- **THEN** 回應不是 `success:true`，`/adminPage/server/detail` 的內容和存檔前完全相同

#### Scenario: 新增時資料庫拒絕其中一筆參數

- **WHEN** 沒有任何 server，資料庫會拒絕名稱為 `BAD` 的參數，新增一個 location 帶參數 `BAD` 的 HTTP server
- **THEN** 丟出錯誤，server、location 與參數都是 0 筆

#### Scenario: 失敗後再存一次

- **WHEN** 已有一個 HTTP server，上一次存檔因資料庫拒絕名稱為 `BAD` 的參數而失敗，再以合格的內容存檔
- **THEN** 存檔成功，server、location 與參數都是新內容

### Requirement: TCP／UDP 反向代理存檔失敗時資料不變

儲存 TCP／UDP 反向代理時，server 與它的參數，以及改存前的 location 與 location 的參數，MUST 在任何一步出錯時全部維持存檔前的內容。錯誤 MUST 照原樣往外丟，不得當成存檔成功。

#### Scenario: 更新 TCP server 時參數不是陣列

- **WHEN** 已有一個指向 TCP 負載均衡的 TCP server，`descr` 為 `before`，有 1 筆參數 `X-Old`，超管 POST `/adminPage/server/addOver`，`proxyType` 為 1、負載均衡不變、`descr` 改 `after`、`serverParamJson` 為 `{"a":1}`
- **THEN** 回應不是 `success:true`，`/adminPage/server/detail` 的內容和存檔前完全相同

#### Scenario: HTTP server 改存成 TCP 時參數不是陣列

- **WHEN** 已有一個 HTTP server，`descr` 為 `before`，有 1 筆 server 參數 `X-Old` 與 1 個帶參數 `L-Old` 的 location `/old`，改存成 TCP 並指向存在的 TCP 負載均衡，`serverParamJson` 為 `{"a":1}`
- **THEN** 存檔失敗，server、location 與參數都和存檔前相同，`/old` 與 `L-Old` 仍在

### Requirement: 設定檔匯入寫入失敗時一個都不留

匯入設定檔時，檔案中可匯入的 server MUST 全部寫入，或在任何一個寫入失敗時一個都不寫入，並回 `success:false`、`msg` 為 `serverStr.importFail`。欄位不合格或重複的 server MUST 只略過，不算失敗。

#### Scenario: 其中一個 server 寫入失敗

- **WHEN** 沒有任何 server，資料庫會拒絕 `server_name` 為 `a.test` 的資料，匯入依序有 `a.test`、`b.test` 的檔案
- **THEN** 匯入失敗，server、location 與參數都是 0 筆

#### Scenario: 排除原因後再匯入同一份檔案

- **WHEN** 沒有任何 server，匯入依序有 `a.test`、`b.test` 的檔案時因資料庫拒絕 `a.test` 而失敗，解除資料庫的限制後再匯入同一份檔案
- **THEN** 匯入 2 個，略過 0 個

#### Scenario: 檔案含欄位不合格的 server

- **WHEN** 沒有任何 server，資料庫正常，匯入有三個 server 的檔案，第二個的 `listen` 是不合格的 `[zz]:80`
- **THEN** 匯入 2 個，略過 1 個
