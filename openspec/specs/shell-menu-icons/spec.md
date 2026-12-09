# shell-menu-icons Specification

## Purpose

記錄後台側邊選單每個項目的圖示如何依舊版選單資料對照取得、查不到對照時使用的預設圖示，以及選單收合、切換頁面與螢幕閱讀器等輔助科技下圖示的顯示與朗讀行為。

## Requirements

### Requirement: 選單項目圖示

系統 MUST 在後台側邊選單每個群組的每個項目文字前顯示圖示，圖示依該項目在 `menu.html` 的 layui class 對照取得。`menu.html` 中 class 不在對照表的項目 MUST 顯示 `AppstoreOutlined`，不得有任何項目缺圖示。

#### Scenario: 項目依 layui class 顯示圖示

- **WHEN** 使用者登入後台並查看左側選單每個群組的項目
- **THEN** 每個項目文字前都有圖示，圖示依該項目在 `menu.html` 的 layui class 對照

#### Scenario: 未列入對照表的 class 使用預設圖示

- **WHEN** `menu.html` 中有項目的 layui class 不在對照表
- **THEN** 該項目顯示 `AppstoreOutlined`，沒有任何項目缺圖示

### Requirement: 選單收合與切頁保留圖示

系統 MUST 在選單收合再展開，以及切換到其他頁面之後，讓每個選單項目的圖示維持顯示，目前頁面的選中樣式維持正常。

#### Scenario: 收合展開並切頁

- **WHEN** 使用者已登入且選單有圖示，收合選單再展開，並切換到其他頁面
- **THEN** 每個項目圖示仍在，目前頁面的選中樣式正常

### Requirement: 選單圖示不被讀出

系統 MUST 讓選單項目的圖示對輔助科技隱藏（`aria-hidden`），使螢幕閱讀器只讀出項目名稱。

#### Scenario: 聚焦選單項目

- **WHEN** 使用者使用螢幕閱讀器或檢查無障礙樹，聚焦或讀取選單項目
- **THEN** 只讀出項目名稱，圖示為 `aria-hidden`
