## Why

「系統執行狀態」頁的 CPU、記憶體與磁碟數字排在頁尾，要捲到最下面才看得到。Spec `E-833` 把三者併進上排統計卡列，並拿掉網速統計圖。現在的規格 `monitor-page` 仍描述頁尾的系統監控卡與網速圖。

## What Changes

- 規格 `monitor-page` 修改 8 條：監控讀取端點、系統監控卡、磁碟用量、遠端模式標示系統監控的節點、輪詢不重疊並在分頁隱藏時暫停、讀取失敗時顯示錯誤、受限帳號在未初始化時只看到提示、監控首頁有 Vue 版並預設顯示。
- **BREAKING**：移除「網速圖」與「網速圖的提示、顏色與縮放」2 條。
- 新增 1 條：統計卡依內容區寬度排列。
- 程式與測試由 `E-835`、`E-839`、`E-840`、`E-838` 修改；本 change 只記錄規格差異，由 `E-838` 歸檔。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

- `monitor-page`: 系統監控數字改為上排統計卡，移除網速圖與它的輪詢。

## Impact

- 影響範圍：「系統執行狀態」頁（`/adminPage/monitor`）的 Vue 版、`monitor/pageData`、監控頁的語系鍵。
- 後端 `monitor/network` 端點不動；資料表不變。
- Linear：Spec `E-833`，Plan `E-835`、`E-839`、`E-840`、`E-838`。
