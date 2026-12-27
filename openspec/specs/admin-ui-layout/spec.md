# admin-ui-layout Specification

## Purpose

記錄 nginxWebUI 後台共用對話框（區塊編輯、預覽、配置文件對比、測試連線）、啟用配置欄位列與表格操作欄的版面與呈現規則：尺寸上限、捲動、不折行、行號、圖示按鈕與提示，不改功能、資料與 API。

## Requirements

### Requirement: 啟用配置欄位列與編輯區

桌面寬度下 Nginx 執行命令、Nginx 目錄、目標配置文件 MUST 同一列三欄（1.05fr 1fr 1.25fr），既有必填星號與選路徑按鈕都在；寬度小於 1000px 兩欄、小於 640px 單欄。生成與目標的主檔編輯區高 420px（最小 360px）、頂端對齊，子檔編輯器維持 300px；寬度小於 768px 兩個編輯區上下單欄；長行水平捲動不折行；子檔展開、編輯模式邊框、唯讀帳號狀態照舊；不新增文案鍵。

#### Scenario: 1440 寬展開子檔

- **WHEN** 1440 寬開啟 `/adminPage/conf`、開啟拆分並展開一個子檔，看欄位與編輯區
- **THEN** 三欄同一列、兩主檔編輯區頂端同高、高 420px，子檔編輯器高 300px。

#### Scenario: 窄視窗的欄位與編輯區

- **WHEN** 視窗 700 寬，重新整理
- **THEN** 欄位兩欄、兩編輯區上下排列；600 寬時欄位單欄。

### Requirement: 測試連線對話框版面

測試連線對話框 MUST 寬 1040px、上限 `calc(100vw − 24px)`；表格 `table-layout: fixed`、欄寬 29／20／35／16%、`min-width: 880px`、外層水平捲動，儲存格不折行，超長以 ellipsis 截斷，被截斷的儲存格可 focus，滑鼠移上與鍵盤 focus 都以 tooltip 顯示全文。OK／FAIL 樣式、FAIL 列底色、彙總列（`confStr.testConnSummary`）、空清單不開窗都照舊；不加副標。

#### Scenario: 一筆 OK 與一筆 FAIL

- **WHEN** 回傳一筆 `example.com :443` 為 OK、一筆 FAIL，按測試連線
- **THEN** 對話框 1040 寬，伺服器欄不在 `:443` 前後斷行，FAIL 列底色 `#fff3e0`，彙總列顯示「1 OK / 1 FAIL」。

#### Scenario: 窄視窗水平捲動

- **WHEN** 視窗 700 寬，開對話框
- **THEN** 表格外框出現水平捲軸，狀態欄可捲到完整顯示。

#### Scenario: 鍵盤看截斷的目標位址

- **WHEN** 目標位址長到被截斷，用 Tab 移到該儲存格
- **THEN** tooltip 顯示完整位址。

### Requirement: 配置文件對比版面

對話框 MUST 最多 1560×820、上限 `calc(100vw − 24px)`／`calc(100vh − 24px)`；沿用現有差異表與顏色，儲存格 `white-space: pre` 不折行、行號欄固定；小於 1000px 整表水平捲動（`min-width: 1000px`）、不堆疊。啟用配置（左目標、右生成）與備份（左前一份、右本份）維持並排 1:1、同步捲動、逐行對齊；操作紀錄維持單欄。三處都加標題與底部關閉鈕（`commonStr.close`）：啟用配置 `confStr.compare`、備份與操作紀錄 `bakStr.compare`；差異區以 `aria-labelledby` 指向標題；difflib 不在時照舊顯示 `commonStr.errorInfo`。

#### Scenario: 啟用配置的長行對比

- **WHEN** 目標檔有一行 `load_module /usr/lib/nginx/modules/ngx_http_geoip2_module.so;`，左側改一行後按對比
- **THEN** 該行不折行，兩側行號與內容同一列對齊，修改列兩側為 `#FD8`，標題為 `confStr.compare`，按底部關閉鈕關窗。

#### Scenario: 備份與操作紀錄的對比

- **WHEN** 在備份與操作紀錄各開一次對比
- **THEN** 兩處都有標題 `bakStr.compare` 與關閉鈕、不折行；操作紀錄仍是單欄。

### Requirement: 區塊編輯對話框版面

區塊編輯對話框寬 MUST 維持 `min(1100px, 92vw)`；第一列所屬環境 170px＋區塊標題 1fr、label 在上；upstream 前綴保留；內文編輯框外框內上下各一個唯讀 `{`、`}`，不再是獨立表單列；說明文字（只用既有字串）、錯誤訊息、預覽輸出、行號、footer 順序照舊；不加必填星號，不新增說明文案。送出內容不含括號。upstream、stream、http map 三處相同。

#### Scenario: 1440 寬在 upstream 開區塊編輯

- **WHEN** 1440 寬在 upstream 開區塊編輯，看第一列與內文編輯框
- **THEN** 所屬環境與區塊標題在同一列、所屬環境欄寬 170px；`{`、`}` 各一個，都在內文編輯框的外框裡，沒有獨立的大括號列。

#### Scenario: 送出內容不含括號

- **WHEN** 在 upstream 開區塊編輯、輸入內文 `server 127.0.0.1:80;` 後提交
- **THEN** `saveBlock` 的 `rawContent` 等於 `server 127.0.0.1:80;`，不含 `{`、`}`。

#### Scenario: 1440 寬在 stream 與 http map 開區塊編輯

- **WHEN** 1440 寬在 stream、http map 各開一次，看第一列與內文編輯框
- **THEN** 版面與第一個情境相同，所屬環境照舊固定且不可改。

### Requirement: 預覽對話框版面

預覽對話框 MUST 為 960×760、上限 `calc(100vw − 24px)`／`calc(100vh − 24px)`；header、footer 固定，內容區撐滿可捲到底；等寬 12/20、不折行、有行號；只有關閉鈕；載入失敗照舊通知並關閉。upstream、server、http、stream、remote、備份六處相同。

#### Scenario: 視窗高 720 看預覽

- **WHEN** 視窗高 720，在 upstream 按預覽
- **THEN** 對話框不超出視窗、沒有兩層捲軸，內容捲到底看得到最後一行，每行有行號。

#### Scenario: 預覽請求失敗

- **WHEN** 預覽請求失敗，按預覽
- **THEN** 顯示錯誤通知、對話框關閉。

### Requirement: 表格操作改圖示按鈕

upstream、http 參數（參數表，不含 map 區）、參數模板三頁的列操作 MUST 改成 30×30 圖示按鈕（間距 4、圓角 6、icon 15px），操作欄固定寬 224、156、96px、不換行；每顆有 `aria-label`、沒有 `title`，滑鼠移上與鍵盤 focus 都顯示同字 tooltip；刪除為紅色。動作數 6、4、2 不變；複製與刪除的確認框照舊；唯讀帳號時 upstream 只剩預覽、http 參數沒有操作、參數模板是一顆 30×30 EyeOutlined，`aria-label` 與 tooltip 用 `templateStr.view`。

#### Scenario: 超管看 upstream 第一列

- **WHEN** 超管開 upstream，看第一列
- **THEN** 6 顆圖示（預覽、編輯、複製、刪除、上移、下移）在同一行，用 Tab 移到刪除鈕時出現 tooltip「Delete」（英文語系）。

#### Scenario: 按刪除圖示後取消

- **WHEN** 按刪除圖示
- **THEN** 跳出原本的確認框，取消不送請求。

#### Scenario: 唯讀帳號開參數模板

- **WHEN** 唯讀帳號開參數模板
- **THEN** 每列只有一顆 EyeOutlined 圖示，focus 時 tooltip 為 `templateStr.view` 的文字。

### Requirement: 上移下移的首末列停用

upstream 沒有已套用的搜尋關鍵字時（看按下搜尋後送出的值，不是輸入框裡還沒送出的字；只有空白也算有關鍵字，不先去除空白），第 1 頁第 1 列的上移、整體最後一列（`(curr−1)×limit＋index＝count−1`）的下移 MUST 停用，透明度 32%；有關鍵字時都不停用。http 參數的上移、下移一律不停用，送出值照舊（upstream 上移 `count=1`、http 參數上移 `count=-1`）。

#### Scenario: 沒有關鍵字的首末列

- **WHEN** upstream 共 12 筆、每頁 10 筆、沒有關鍵字，看第 1 頁第 1 列與第 2 頁第 2 列
- **THEN** 前者上移停用、後者下移停用，其他可按。

#### Scenario: 搜尋後的第 1 列

- **WHEN** 輸入關鍵字搜尋後，看結果第 1 列
- **THEN** 上移可按。

#### Scenario: http 參數第 1 列上移

- **WHEN** http 參數任一組第 1 列，按上移
- **THEN** 照舊送 `count=-1`。
