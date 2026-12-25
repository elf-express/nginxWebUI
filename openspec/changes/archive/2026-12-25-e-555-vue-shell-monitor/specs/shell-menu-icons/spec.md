## Purpose

記錄後台側邊選單每個項目的圖示如何依舊版選單資料對照取得、查不到對照時使用的預設圖示，以及選單收合、切換頁面與螢幕閱讀器等輔助科技下圖示的顯示與朗讀行為。

## MODIFIED Requirements

### Requirement: 選單項目圖示

系統 MUST 在 Vue 外框每個選單項目文字前顯示圖示，圖示依選單資料（`shell/bootstrap` 的 `icon`，值與舊 `menu.html` 的 layui class 相同）對照取得。`icon` 不在對照表的項目 MUST 顯示 `AppstoreOutlined`，不得有任何項目缺圖示。

#### Scenario: 項目依 layui class 顯示圖示

- **WHEN** 使用者登入後台開 `/adminPage/basic`，並查看左側選單的每個項目
- **THEN** 每個項目文字前都有圖示，圖示與 `menuIcons.ts` 對該項目 `icon` 的對照相同

#### Scenario: 未列入對照表的 class 使用預設圖示

- **WHEN** `shell/bootstrap` 回的某個項目的 `icon` 為 `layui-icon-unknown`
- **THEN** 該項目顯示 `AppstoreOutlined`，沒有任何項目缺圖示
