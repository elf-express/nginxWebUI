## Why

CrowdSec 相關頁面遇到 LAPI 回 5xx 時，封鎖名單、加入或解除封鎖等端點把它當成一般錯誤，和登入、WAF 同步回 5xx 時的「連不上 CrowdSec」不一致。這是 `E-864` 後續清單第 4 項。

## What Changes

- 新增 capability `crowdsec-lapi-errors`，共 2 條：封鎖名單與決定端點在 LAPI 回 5xx 時回報連不上；各呼叫端停止並回報連不上。
- 程式與測試由 `E-919`、`E-899` 修改；本 change 只記錄規格差異，由 `E-924` 歸檔。
- E2E 假 LAPI 抽成共用 fixture（`E-864` 後續清單第 5 項）是測試整理，不改行為，不寫進差異。

## Impact

- 影響範圍：CrowdSec 的封鎖名單、單一 IP 的決定、加入封鎖、刪除決定、列出 alert 與有效決定的 alert 端點，以及呼叫它們的 ASN 封鎖推送、手動加入封鎖、白名單與 IP 查詢。
- `waf-events` 不改；錯誤訊息文字、語系檔、畫面與資料表不變。
- [Linear Spec E-914](https://linear.app/elf-express/issue/E-914)
- [Linear Plan E-924](https://linear.app/elf-express/issue/E-924)
