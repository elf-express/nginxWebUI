## MODIFIED Requirements

### Requirement: 不提供自動更新對話框

系統 MUST NOT 提供 `showUpdate`／`autoUpdate` 前端函式或 Vue 外框的 `update` 動作。原因：它們唯一的作用是把前端拿到的網址 POST 給已停用的 `autoUpdate`。遷移方式：改用新版提示的下載連結，依發版說明手動升級。

#### Scenario: 移除舊頁函式與外框動作

- **WHEN** 開 Vue 外框的後台頁
- **THEN** `window.showUpdate`、`window.autoUpdate` 都是 `undefined`；`runHeaderAction` 不接受 `update`。
