## ADDED Requirements

### Requirement: 啟用配置主檔標題被截斷時顯示全文

`/adminPage/conf` 左右兩個主檔標題（`confStr.build`：tmp 路徑、`confStr.target`：目標路徑）被 ellipsis 截斷時 MUST 可 focus，滑鼠移上與鍵盤 focus 都以 tooltip 顯示整句標題；沒被截斷時不是 Tab 停點、也不出 tooltip；標題寬度或文字改變後重新判斷，焦點還在標題上時保留到焦點離開。標題文字、36px 單行與 ellipsis、右標題跟著「目標配置文件」欄位即時更新都照舊；tooltip 內容照字面顯示，不當成 HTML。

#### Scenario: 兩個標題都完整顯示

- **WHEN** 1440 寬開 `/adminPage/conf`、兩個標題都完整顯示，看兩個 `h2.panel-title` 並把滑鼠移上去
- **THEN** 都沒有 `tabindex` 屬性，沒有 tooltip。

#### Scenario: 右標題變長到被截斷

- **WHEN** 1440 寬、兩個標題都完整顯示，在「目標配置文件」欄位輸入一個長到右標題被截斷的路徑
- **THEN** 右標題有 `tabindex="0"`；focus 它時 tooltip 顯示「<`confStr.target` 的文字>：<完整路徑>」，焦點移走後 tooltip 消失；滑鼠移上、移開也一樣。

#### Scenario: 右標題改短到完整顯示

- **WHEN** 右標題被截斷後，把路徑改短到標題完整顯示
- **THEN** 右標題沒有 `tabindex` 屬性，滑鼠移上沒有 tooltip。

#### Scenario: 左標題被截斷

- **WHEN** 左標題被截斷（窄視窗，或 tmp 路徑比欄寬長），focus 左標題
- **THEN** tooltip 顯示「<`confStr.build` 的文字>：<完整 tmp 路徑>」。

#### Scenario: 視窗縮窄後右標題被截斷

- **WHEN** 右標題在 1440 寬時完整顯示、在 1000 寬（仍是兩欄）時被截斷，視窗由 1440 改成 1000 寬
- **THEN** 右標題變成有 `tabindex="0"`；焦點不在標題上時改回 1440 寬，又沒有 `tabindex`。

#### Scenario: 焦點在標題上時改回寬視窗

- **WHEN** 1000 寬時 focus 被截斷的右標題，改回 1440 寬
- **THEN** 焦點仍在右標題上、`tabindex` 還在；焦點移走後 `tabindex` 才拿掉、tooltip 消失。

#### Scenario: 路徑照字面顯示

- **WHEN** 路徑含 `<b>x</b>` 且標題被截斷，focus 標題
- **THEN** tooltip 照字面顯示 `<b>x</b>`，tooltip 裡沒有 `b` 元素。

#### Scenario: 標題文字與關聯照舊

- **WHEN** 標題被截斷與沒被截斷各一次，讀兩個 `h2.panel-title`
- **THEN** 文字都等於「<標籤>：<路徑>」，右標題 `id` 是 `conf-target-title`，`section.target-main` 的 `aria-labelledby` 仍指向它。

## MODIFIED Requirements

### Requirement: 測試連線對話框版面

測試連線對話框 MUST 寬 1040px、上限 `calc(100vw − 24px)`；表格 `table-layout: fixed`、欄寬 29／20／35／16%、`min-width: 880px`、外層水平捲動，儲存格不折行，超長以 ellipsis 截斷，只有文字實際被截斷的儲存格可 focus，滑鼠移上與鍵盤 focus 都以 tooltip 顯示全文；沒被截斷的儲存格不是 Tab 停點、也不出 tooltip；儲存格寬度或內容改變後重新判斷，焦點還在該格時保留到焦點離開。OK／FAIL 樣式、FAIL 列底色、彙總列（`confStr.testConnSummary`）、空清單不開窗都照舊；不加副標。

#### Scenario: 一筆 OK 與一筆 FAIL

- **WHEN** 回傳一筆 `example.com :443` 為 OK、一筆 FAIL，按測試連線
- **THEN** 對話框 1040 寬，伺服器欄不在 `:443` 前後斷行，FAIL 列底色 `#fff3e0`，彙總列顯示「1 OK / 1 FAIL」。

#### Scenario: 窄視窗水平捲動

- **WHEN** 視窗 700 寬，開對話框
- **THEN** 表格外框出現水平捲軸，狀態欄可捲到完整顯示。

#### Scenario: 鍵盤看截斷的目標位址

- **WHEN** 目標位址長到被截斷，用 Tab 移到該儲存格
- **THEN** tooltip 顯示完整位址。

#### Scenario: Tab 只停在被截斷的格子

- **WHEN** 1440 寬，回傳 9 列、只有其中一列的伺服器與目標位址長到被截斷，按測試連線開對話框
- **THEN** 有 `tabindex="0"` 的 `.conn-text` 恰好是那 2 格，其餘 25 格沒有 `tabindex` 屬性；從第一個被截斷的格子按 Tab，焦點到另一個被截斷的格子，再按一次 Tab 焦點在底部「關閉」鈕上。

#### Scenario: 沒被截斷的格子沒有提示

- **WHEN** 同上，把滑鼠移到一個沒被截斷的格子上，再移到被截斷的格子或 focus 它
- **THEN** 沒被截斷的格子沒有 tooltip；被截斷的格子 tooltip 顯示該格全文，移開後消失。

#### Scenario: 視窗縮窄後格子被截斷

- **WHEN** 一格目標位址在 1440 寬時完整顯示、在 920 寬時被截斷，開著對話框把視窗由 1440 改成 920 寬
- **THEN** 那一格變成有 `tabindex="0"`，focus 時 tooltip 顯示全文；焦點移到「關閉」鈕後改回 1440 寬，那一格又沒有 `tabindex`。

#### Scenario: 焦點在格子上時改回寬視窗

- **WHEN** 920 寬時 focus 那一格，改回 1440 寬
- **THEN** 焦點仍在那一格、沒有掉出對話框；按 Tab 離開後它沒有 `tabindex`、tooltip 消失。

#### Scenario: 格子文字照字面顯示

- **WHEN** 被截斷的格子文字含 `<b>upstream</b>`，focus 該格
- **THEN** tooltip 照字面顯示，沒有 `b` 元素。

#### Scenario: 狀態欄不可 focus

- **WHEN** 看狀態欄的 OK 與 FAIL 兩列
- **THEN** 狀態欄的格子都沒有 `tabindex`。
