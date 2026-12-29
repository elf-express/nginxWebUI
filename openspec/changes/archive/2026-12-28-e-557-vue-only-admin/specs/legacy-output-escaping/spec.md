## REMOVED Requirements

### Requirement: 舊版 http 頁與備份頁照字面顯示資料

**Reason**: 兩個舊頁整頁刪除。

**Migration**: 組名與備份時間的情境補在 `http-params-page`、`nginx-conf-page`。

### Requirement: 舊版生成設定頁照字面顯示子檔與路徑

**Reason**: 舊版生成設定頁整頁刪除。

**Migration**: Vue 生成設定頁以文字顯示同樣的資料，子檔檔名與路徑值的情境補在 `nginx-conf-page`。

### Requirement: 模板選擇視窗照字面顯示模板名稱

**Reason**: 這個視窗只有 server、upstream、stream 舊頁引入，隨舊頁刪除。

**Migration**: Vue 的模板挑選視窗以文字顯示模板名稱，server 頁的情境已在 `reverse-proxy-server-page`「server 額外參數」。

### Requirement: http 舊頁不再載入模板選擇元件

**Reason**: 舊版 http 頁與模板選擇元件都刪除，沒有東西可以引入。

**Migration**: 無。
