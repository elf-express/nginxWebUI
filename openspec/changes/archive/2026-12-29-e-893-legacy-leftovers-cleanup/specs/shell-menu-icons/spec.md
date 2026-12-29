## MODIFIED Requirements

### Requirement: 選單項目圖示

系統 MUST 在 Vue 外框每個選單項目文字前顯示圖示，圖示依選單資料（`shell/bootstrap` 的 `icon`）對照取得。`icon` 不在對照表的項目 MUST 顯示 `AppstoreOutlined`，不得有任何項目缺圖示。`icon` MUST 是不帶 `layui-icon-` 前綴的名稱；收到帶前綴的值 MUST 對到同一個圖示。

#### Scenario: 項目依 layui class 顯示圖示

- **WHEN** 使用者登入後台開 `/adminPage/basic`，並查看左側選單的每個項目
- **THEN** 每個項目文字前都有圖示，圖示與 `menuIcons.ts` 對該項目 `icon` 的對照相同；`shell/bootstrap` 的每個項目與群組的 `icon` 都不以 `layui-icon-` 開頭

#### Scenario: 未列入對照表的 class 使用預設圖示

- **WHEN** `shell/bootstrap` 回的某個項目的 `icon` 為 `unknown`
- **THEN** 該項目顯示 `AppstoreOutlined`，沒有任何項目缺圖示
