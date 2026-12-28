# nginx-log-page Specification

## Purpose

記錄 Nginx 日誌查看頁如何列出自動找到與手動加入的日誌、以分頁在頁面內檢視，以及每個分頁能做的操作。

## Requirements

### Requirement: 日誌清單端點

GET `/adminPage/log/list` MUST 回 `logs`，每筆恰有 `id`、`path`、`source`、`role`，順序是自動的 access_log、自動的 error_log、手動的。

#### Scenario: 自動與手動日誌的順序

- **WHEN** 設定檔有一個 access_log、一個 error_log，資料庫有一筆手動日誌 `/data/logs/custom.log`，GET `log/list`
- **THEN** 回 3 筆，依序是 `auto`／`access`、`auto`／`error`、`manual`／`access`。

#### Scenario: 手動日誌與自動找到的路徑相同

- **WHEN** 手動日誌的路徑與自動找到的相同，GET `log/list`
- **THEN** 該路徑只有一筆，`source` 是 `auto`。

#### Scenario: 手動日誌檔名含 error

- **WHEN** 手動日誌檔名是 `my-error.log`，GET `log/list`
- **THEN** 該筆 `role` 是 `error`。

### Requirement: 自動找出設定裡的日誌

自動清單 MUST 取 `nginxPath` 設定檔與其 include 檔裡 `access_log`、`error_log` 的檔案路徑，不取非檔案與含變數的寫法；相對路徑以 `nginxDir` 補成絕對路徑，`nginxDir` 沒設時不取。

#### Scenario: 不取非檔案、含變數與無法補全的路徑

- **WHEN** 設定檔有 `access_log /a/access.log main;`、`error_log /a/error.log warn;`、`access_log off;`、`access_log syslog:server=1.2.3.4;`、`access_log /a/$host.log;`、`error_log stderr;`、`access_log logs/rel.log;`，`nginxDir` 沒設，GET `log/list`
- **THEN** 自動的只有 `/a/access.log` 與 `/a/error.log`。

#### Scenario: 相對路徑以 nginxDir 補成絕對路徑

- **WHEN** 設定檔有 `access_log logs/rel.log;`，`nginxDir` 是 `/usr/local/nginx/`，GET `log/list`
- **THEN** 自動的有 `/usr/local/nginx/logs/rel.log`。

#### Scenario: 同一路徑重複出現

- **WHEN** 同一路徑在 http 與兩個 server 區塊各出現一次，GET `log/list`
- **THEN** 只有一筆。

#### Scenario: 沒有設定 nginxPath

- **WHEN** `nginxPath` 沒有設定，GET `log/list`
- **THEN** 成功，自動的 0 筆。

### Requirement: 查看與下載只接受清單裡的識別值

`tailData` 與 `down` MUST 只接受手動日誌的 id 或當下自動清單裡的 `id`，不接受路徑。

#### Scenario: 用自動日誌的識別值查看

- **WHEN** 用清單裡自動日誌的 `id` POST `log/tailData`
- **THEN** 回 `state`、`path`、`lines`、`limit`、`role`。

#### Scenario: 傳入路徑或不在清單裡的識別值

- **WHEN** `id` 傳 `/etc/passwd` 或 `auto-` 加不在清單裡的值，POST `log/tailData`、GET `log/down`
- **THEN** `tailData` 回 `logStr.invalidId`，`down` 回 404。

### Requirement: 日誌頁以分頁顯示

日誌頁 MUST 每個日誌一個分頁，點分頁在頁面內顯示檢視器，不開彈窗；只有目前分頁在輪詢。

#### Scenario: 打開日誌頁

- **WHEN** 清單有 access.log、error.log，打開日誌頁
- **THEN** 有兩個分頁，預設選第一個，頁面內有 9 欄表格，沒有彈窗與 iframe。

#### Scenario: 切換分頁後的輪詢

- **WHEN** 點 error.log 分頁停留 5 秒，記錄請求
- **THEN** `tailData` 只帶 error.log 的 `id`，`guid` 與前一個分頁不同。

#### Scenario: 日誌檔名相同

- **WHEN** 兩個日誌檔名都是 `error.log`，分別在 `/var/log/nginx/` 與 `/home/nginxWebUI/log/`，看分頁標籤
- **THEN** 是 `nginx/error.log` 與 `log/error.log`。

### Requirement: 分頁的操作

每個分頁 MUST 有「下載」；手動分頁另有「編輯」「刪除」；「添加日誌文件」在分頁列尾端；沒有批量刪除與「追蹤」。

#### Scenario: 自動分頁的頁首

- **WHEN** 選自動分頁，看頁首
- **THEN** 有 `logStr.sourceAuto` 與「下載」，沒有「編輯」「刪除」。

#### Scenario: 刪除手動分頁後的選取

- **WHEN** 分頁依序是 access.log、error.log、手動的 a.log、手動的 b.log，選 a.log 按「刪除」並確認
- **THEN** a.log 消失，選到 b.log；再刪除 b.log 後選到 error.log。

#### Scenario: 添加日誌文件

- **WHEN** 按「添加日誌文件」，看視窗標題
- **THEN** 是 `logStr.add` 的文字；送出成功後選到新分頁。

#### Scenario: 添加的路徑與自動分頁相同

- **WHEN** 添加的路徑和某個自動分頁相同，送出成功
- **THEN** 選到那個自動分頁，分頁數不變。

#### Scenario: 分頁的檔案不存在

- **WHEN** 選到檔案不存在的分頁，看分頁
- **THEN** 顯示 `logStr.missing`，「下載」停用。

### Requirement: 沒有日誌時的提示

清單是空的時 MUST 顯示 `logStr.noLogs`、`logStr.noLogsHint` 與「添加日誌文件」鈕；清單讀取失敗顯示頁面載入失敗與重新載入。

#### Scenario: 清單是空的

- **WHEN** `log/list` 回 0 筆，打開日誌頁
- **THEN** 看到 `logStr.noLogs`、`logStr.noLogsHint` 與「添加日誌文件」鈕，沒有表格。

#### Scenario: 清單讀取失敗

- **WHEN** `log/list` 回 500，打開日誌頁
- **THEN** 顯示 `spaStr.loadFailed` 與 `spaStr.reload`，沒有分頁。

### Requirement: 日誌頁不提供批量刪除與追蹤彈窗

日誌頁 MUST 沒有勾選框、「批量刪除」鈕、「追蹤」鈕與內嵌即時日誌的彈窗。原因：Eddie 決定拿掉批量刪除，點分頁就能看內容；遷移方式：要刪多筆手動日誌時逐個分頁刪除。

#### Scenario: 有多筆手動日誌時打開日誌頁

- **WHEN** 清單有 2 筆手動日誌，打開日誌頁
- **THEN** 沒有勾選框、`commonStr.delAll` 鈕與 `logStr.tail` 鈕，頁面沒有 iframe。
