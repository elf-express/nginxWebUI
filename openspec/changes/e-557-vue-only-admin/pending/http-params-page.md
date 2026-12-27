## Purpose

記錄後台 http 參數頁（/adminPage/http）的分組表格、啟用開關、排序、新增與編輯、精靈、參數啟用面板與預檢、map 區塊與預覽，以及頁面載入失敗或節點版本過舊時畫面顯示的訊息。

## Requirements

### Requirement: map 編輯錯誤帶行列

http/saveBlock 與 http/parseBlock MUST 為語法錯誤回傳格式化的 blockEditorStr.invalidBlock 與錯誤位置。`http/saveBlock` 以超管為前提，受限帳號送出時回無權限、不解析內容（見 `conf-write-permission`）；`http/parseBlock` 照舊任何登入帳號可用。

#### Scenario: POST 的 rawContent 在第 2 行有未配對的大括號

- **WHEN** POST 的 rawContent 在第 2 行有未配對的大括號
- **THEN** 兩個端點都回 success:false、msg、obj.line 為 2、obj.column 為數字。

#### Scenario: 使用保留變數 $nwu_allowlist

- **WHEN** 使用保留變數 $nwu_allowlist
- **THEN** msg 為 httpMapStr.reservedVariable 的文字，沒有 obj.line。
