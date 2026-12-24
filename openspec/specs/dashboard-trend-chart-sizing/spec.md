# dashboard-trend-chart-sizing Specification

## Purpose

記錄首頁防護儀表板的請求趨勢圖、攔截趨勢圖與 QPS 曲線如何隨所在容器的寬度調整，以及離開頁面後停止監看。

## Requirements

### Requirement: 趨勢圖離開頁面後停止監看

儀表板與 QPS 區塊卸載時 MUST 先停止監看容器尺寸，再 `dispose` 圖表。卸載後收到尺寸通知也不再重算圖表，且不出錯。

#### Scenario: 卸載儀表板後收到尺寸通知

- **WHEN** 儀表板載入請求與攔截區段都有趨勢資料的 snapshot，已分別對 `trend-traffic`、`trend-waf` 容器呼叫 `observe`，隨後卸載
- **THEN** 每個監看都恰好 `disconnect` 1 次，且早於對應圖表的 `dispose`。卸載後再收到尺寸通知時不拋錯，兩張圖各自的 `resize` 次數均不變。

#### Scenario: 卸載 QPS 區塊後收到尺寸通知

- **WHEN** QPS 區塊載入有曲線的資料，已對 `qps-trend` 容器呼叫 `observe`，隨後卸載
- **THEN** 監看恰好 `disconnect` 1 次，且早於圖表的 `dispose`。卸載後再收到尺寸通知時不拋錯，圖表的 `resize` 次數不變。

### Requirement: 不支援容器監看的瀏覽器照舊可用

瀏覽器沒有 `ResizeObserver` 時，儀表板與 QPS 區塊 MUST 照常顯示數字與圖表，在 window `resize` 與下一筆有效資料要繪製時重算寬度，且不出錯。

#### Scenario: 沒有容器監看時顯示與更新兩張趨勢圖

- **WHEN** `ResizeObserver` 為 `undefined`，儀表板載入兩個區段都有趨勢資料的 snapshot
- **THEN** 沒有 `load-error` 提示，`stat-requests` 顯示該筆請求數而非 `—`。兩張圖各自 `init` 1 次並以該筆 `buckets` 呼叫 `setOption` 1 次。window `resize` 時兩張圖共呼叫 `resize` 2 次。30 秒後輪詢取得相同的有效 snapshot 時，`resize`、`setOption` 各增加 2 次，累計各 4 次。全程不拋錯，`console.error` 0 次。

#### Scenario: 沒有容器監看時顯示與更新 QPS 曲線

- **WHEN** `ResizeObserver` 為 `undefined`，QPS 區塊載入有曲線的資料
- **THEN** `qps-value` 顯示數值而非 `—`。圖表 `init` 1 次並以該筆 `series` 呼叫 `setOption` 1 次。window `resize` 時呼叫 `resize` 1 次。5 秒後輪詢取得相同的有效 QPS 資料時，`resize`、`setOption` 各增加 1 次，累計各 2 次。全程不拋錯，`console.error` 0 次。

### Requirement: 趨勢圖跟隨容器寬度

請求趨勢圖（`trend-traffic`）與攔截趨勢圖（`trend-waf`）的容器寬度改變時，圖表 MUST 依新寬度重畫，不必等視窗大小改變或下一筆有效資料。兩張圖都貼合容器，儀表板橫向溢出為 0。

貼合容器指容器 `clientWidth` 大於 0，容器內面積最大的 `canvas` 以 `getBoundingClientRect()` 取得的 CSS 寬、高與容器 `clientWidth`、`clientHeight` 各差不超過 1px，畫布右緣超出容器不超過 1px。儀表板橫向溢出為 `#dashboardApp` 的 `scrollWidth - clientWidth`。

外框啟用指 `body[data-admin-shell=active]`。左右寬度取自 `body` 的 `--admin-shell-left`、`--admin-shell-right`。初始就緒指目標圖表均貼合容器，容器寬度以 `clientWidth` 比較。

#### Scenario: 展開 AI 面板

- **WHEN** 視窗為 1440×900，載入前 localStorage 的 `nwu.shell.leftCollapsed` 為 `false`、`nwu.shell.rightCollapsed` 為 `true`（左側展開、右側收合），外框啟用且左寬 `200px`、右寬 `0px` 後收到首筆兩區段都有趨勢資料的 snapshot，兩圖初始就緒後按頁首「切換 AI 面板」
- **THEN** 右寬變為 `300px`，兩個容器都比初始窄，兩圖都貼合容器，儀表板橫向溢出為 0。期間 window `resize` 為 0 次，沒有下一筆有效 snapshot。

#### Scenario: 收合 AI 面板

- **WHEN** 視窗為 1440×900，左右皆展開，外框啟用且左寬 `200px`、右寬 `300px` 後收到首筆兩區段都有趨勢資料的 snapshot，兩圖初始就緒後按「切換 AI 面板」
- **THEN** 右寬變為 `0px`，兩個容器都比初始寬，兩圖都貼合容器，儀表板橫向溢出為 0。期間 window `resize` 為 0 次，沒有下一筆有效 snapshot。

#### Scenario: 收合再展開左側選單

- **WHEN** 視窗為 1440×900，左側展開、右側收合，外框啟用且左寬 `200px`、右寬 `0px` 後收到首筆兩區段都有趨勢資料的 snapshot，兩圖初始就緒後按頁首「切換選單」收合，再按一次展開
- **THEN** 收合時左寬變為 `0px`，兩個容器都比初始寬。展開時左寬恢復為 `200px`，兩個容器都比收合時窄。兩次切換後兩圖均貼合容器，儀表板橫向溢出均為 0。兩次操作之間與之後 window `resize` 均為 0 次，沒有下一筆有效 snapshot。

#### Scenario: 圖表建立後外框才啟用

- **WHEN** 視窗為 1440×900，左右皆設為展開，`body` 尚無 `data-admin-shell` 屬性時已收到首筆兩區段都有趨勢資料的 snapshot，兩圖初始就緒後外框才啟用
- **THEN** 左寬為 `200px`、右寬為 `300px`，兩個容器都比外框啟用前窄，兩圖都貼合容器，儀表板橫向溢出為 0。期間沒有下一筆有效 snapshot。

#### Scenario: 分別收到請求與攔截趨勢圖的容器尺寸通知

- **WHEN** 載入兩區段都有趨勢資料的 snapshot 後，已分別對 `trend-traffic`、`trend-waf` 容器呼叫 `observe`，先只有前者收到尺寸通知，接著只有後者收到尺寸通知
- **THEN** 每次收到通知時，對應容器上的圖表實例各自至少多呼叫 1 次 `resize`，另一張圖是否跟著重算不受限制。

#### Scenario: 三種視窗寬度載入首頁

- **WHEN** 分別在視窗寬 1440、900、360 載入首頁
- **THEN** 載入當下頁面、`body`、內容區與儀表板區塊的橫向溢出均為 0。

#### Scenario: 攔截區段隱藏後恢復

- **WHEN** 視窗為 1440×900，左右皆展開，外框啟用且左寬 `200px`、右寬 `300px` 後收到首筆兩區段都有趨勢資料的 snapshot，兩個容器可見、兩圖貼合容器且儀表板橫向溢出為 0，按「重新整理」取得攔截區段不可用的 snapshot
- **THEN** `trend-waf` 容器不可見且 `clientWidth` 為 0，請求趨勢圖仍貼合容器。再次按「重新整理」取得兩區段都有趨勢資料的 snapshot 後，`trend-waf` 容器可見且 `clientWidth` 大於 0，攔截趨勢圖貼合容器，儀表板橫向溢出為 0。全程沒有未捕捉的頁面錯誤。

### Requirement: QPS 曲線跟隨容器寬度

QPS 曲線（`qps-trend`）的容器寬度改變時，圖表 MUST 依新寬度重畫並貼合容器，不必等視窗大小改變或下一筆有效資料。

#### Scenario: 展開 AI 面板後 QPS 曲線隨容器變窄

- **WHEN** 視窗為 1440×900，左側展開、右側收合，外框啟用且左寬 `200px`、右寬 `0px` 後收到首筆有曲線的可用 QPS 資料，曲線初始就緒後按「切換 AI 面板」
- **THEN** 右寬變為 `300px`，`qps-trend` 容器比初始窄，曲線貼合容器，儀表板橫向溢出為 0。期間 window `resize` 為 0 次，沒有下一筆有效 QPS 資料。

#### Scenario: 收到 QPS 容器尺寸通知

- **WHEN** 載入有曲線的 QPS 資料並對 `qps-trend` 容器呼叫 `observe` 後，該容器收到尺寸通知
- **THEN** 曲線圖表的 `resize` 至少多呼叫 1 次。
