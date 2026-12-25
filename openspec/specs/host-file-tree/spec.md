# host-file-tree Specification

## Purpose

主機檔案樹（`/adminPage/root/getList`、`/adminPage/root/mkdir`）誰能用，以及路徑不是目錄或不存在時回什麼。

## Requirements

### Requirement: 檔案樹限超管

受限帳號呼叫 `/adminPage/root/getList`、`/adminPage/root/mkdir` 時，系統 MUST 回 HTTP 200、內容 `{success:false,status:"401",msg:<loginStr.notPermission>}`，不列目錄、不建目錄。Vue 的檔案選擇器 MUST 顯示後端回傳的訊息。

#### Scenario: 列目錄

- **WHEN** 受限帳號 POST `/adminPage/root/getList`，`id` 為 `/`
- **THEN** 回 `status:"401"` 的上述內容，不是陣列

#### Scenario: 建目錄

- **WHEN** 受限帳號 POST `/adminPage/root/mkdir`，`dir` 為 `<tmp>/`、`name` 為 `e596`
- **THEN** 回同樣內容，`<tmp>/e596` 不存在

#### Scenario: 選擇器讀取結果

- **WHEN** Vue 選擇器讀取目錄時收到 `{success:false,msg:"x"}`
- **THEN** 以訊息 `x` 當作錯誤處理，收到陣列則原樣使用

#### Scenario: 選擇器顯示拒絕訊息

- **WHEN** 受限帳號在日誌頁新增日誌的視窗按選擇路徑
- **THEN** 畫面出現 `loginStr.notPermission` 的文字

#### Scenario: 超管

- **WHEN** 超管呼叫 `getList`
- **THEN** 照常回陣列

### Requirement: root/getList 對不是目錄的 id 回空陣列

`/adminPage/root/getList` 的 `id` 不是目錄或不存在時 MUST 回空陣列。

#### Scenario: 檔案或不存在的路徑

- **WHEN** 超管呼叫 `getList`，`id` 為一個檔案的路徑或不存在的路徑
- **THEN** 都回 `[]`

#### Scenario: 存在的目錄

- **WHEN** 超管呼叫 `getList`，`id` 為存在的目錄
- **THEN** 回該目錄的清單，資料夾在前，各自依名稱排序
