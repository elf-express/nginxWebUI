# upstream-page Specification

## Purpose

記錄後台負載均衡頁（`/adminPage/upstream`）新增、編輯與複製表單的行為，包含類型欄帶入的值，以及類型無效時要重新選擇才能儲存的規則。

## Requirements

### Requirement: 類型無效的 upstream 編輯時要重新選類型

負載均衡頁編輯或複製一筆 `proxyType` 不是 0、1 也不是空值的 upstream 時，表單的類型欄 MUST 不帶選取值；沒選類型就儲存 MUST NOT 寫入任何資料，並顯示 `upstreamStr.invalidProxyType` 的訊息；選了類型後照常儲存；類型還沒選時「轉為區塊」MUST 不可用。`proxyType` 是空值時照舊當成 http。

#### Scenario: 開啟編輯表單

- **WHEN** 資料庫有一筆 upstream U，`proxy_type` 是 2，超管在 `/adminPage/upstream` 開 U 的編輯表單
- **THEN** `#upstream-proxy-type` 沒有選取值。

#### Scenario: 沒選類型就儲存

- **WHEN** 在 U 的編輯表單直接按儲存
- **THEN** 畫面出現 `upstreamStr.invalidProxyType` 的文字，資料庫 U 的 `proxy_type` 仍是 2。

#### Scenario: 選了類型再儲存

- **WHEN** 在 U 的編輯表單選 http/https 後再儲存
- **THEN** 儲存成功，U 的 `proxy_type` 是 0。
