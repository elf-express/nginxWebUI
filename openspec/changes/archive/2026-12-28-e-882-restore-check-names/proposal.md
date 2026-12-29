## Why

`E-843` 後續清單第 1～3 項指出備份還原的三個缺陷：還原前校驗的子項檔名與寫回 `conf.d` 的檔名不同；讀備份子項或寫操作日誌丟例外時，伺服器日誌查不到是哪一份備份、停在哪一步；資料庫沒有 nginx 執行檔設定時，校驗訊息出現字面 `null`。

## What Changes

- 規格 `conf-backup-restore` 修改 1 條〈還原前校驗備份內容〉中說明校驗方式的那一句，新增 3 條：還原前校驗用寫回的檔名、讀備份子項失敗時留下紀錄、操作日誌寫不進去時照實回報還原結果。
- 規格 `nginx-conf-page` 新增 1 條：沒有執行檔設定時校驗指令不顯示 null。
- 程式與測試由 `E-883` 修改；本 change 只記錄規格差異。

## Capabilities

### New Capabilities

無。

### Modified Capabilities

- `conf-backup-restore`: 還原前校驗的子項檔名，以及讀子項、寫操作日誌失敗時的紀錄與回應。
- `nginx-conf-page`: 沒有執行檔設定時校驗指令的內容。

## Impact

- 影響範圍：`bak/replace` 備份還原、`conf/checkBase`、`conf/check`、`conf/checkDetail`。
- 資料表不變；語系檔新增鍵 `bakStr.restoreLogMissing`（`E-883`）。
- [Linear Spec E-882](https://linear.app/elf-express/issue/E-882)
- [Linear Plan E-884](https://linear.app/elf-express/issue/E-884)
