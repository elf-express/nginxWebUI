- [Linear Spec E-843](https://linear.app/elf-express/issue/E-843)
- [Linear Plan E-844](https://linear.app/elf-express/issue/E-844)
- [Linear Plan E-848](https://linear.app/elf-express/issue/E-848)

## Why

管理員在「啟用配置」頁替換、還原、校驗或重載設定出問題時，伺服器日誌查得到原因，畫面不出現字面 `null`；nginx 沒有回應時重載會在時限內結束，不會讓之後的替換與還原一直忙碌；子檔名含空格的設定替換後，還原那一份備份得到同樣的 `conf.d`。

## What Changes

1. 替換、還原等共用鎖逾時或被中斷時，在伺服器日誌留一行 WARN。（`E-844`）
2. 替換建立備份時，子項名稱存實際寫進 `conf.d` 的檔名（空格已換成底線）。（`E-844`）
3. 還原回一般錯誤訊息（`commonStr.errorInfo`）的每個出口，在伺服器日誌留一行 WARN。（`E-844`）
4. 重載指令加時限，逾時就停掉指令、放開共用鎖並回失敗。（`E-848`）
5. 校驗設定與還原前校驗遇到沒有訊息的例外時，不再輸出字面 `null`。（`E-848`）
6. 同步單元測試與規格差異。（`E-844`、`E-848`）
