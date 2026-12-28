## Requirements

### Requirement: conf 讀取失敗的處理

conf 頁 MUST 依失敗的資源顯示訊息，不轉到別頁、網址不加 `legacy=1`：頁面程式、分塊或 `/adminPage/i18n` 載入失敗顯示載入失敗訊息與重新載入按鈕（字典可用時取自字典，字典失敗時是內建英文句）；已切到遠端節點而 `conf/pageData` 回 404 顯示「節點版本過舊，請先升級」（三語），不自動重新載入（畫面有手動的重新載入鈕）；其他讀取失敗（含本機 404）顯示 `spaStr.loadFailed` 並可按 `spaStr.reload`。

#### Scenario: conf/pageData 回 500

- **WHEN** conf/pageData 回 500
- **THEN** 顯示 spaStr.loadFailed，服務恢復後按 spaStr.reload 即可正常顯示。

#### Scenario: 已切到遠端節點，conf/pageData 回 404

- **WHEN** 已切到遠端節點，`conf/pageData` 回 404，開啟 `/adminPage/conf`
- **THEN** 顯示「節點版本過舊，請先升級」，`#cmdForm` 數量 0。

### Requirement: 畫面把已跳脫的輸出還原成原字元

頁面顯示指令結果時，使用者看到的 MUST 是原本的字元，不是字元實體，也不會被當成 HTML；診斷卡片照舊出現。

#### Scenario: `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 `/adminPage/conf` 按校驗

- **WHEN** `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 `/adminPage/conf` 按校驗
- **THEN** 結果對話框的輸出文字含 `unknown directive "foo" <img src=x onerror=window.__x=1>`，不含 `&lt;`、`&quot;`，出現片段為 `foo` 的診斷卡片，`window.__x` 是 undefined。

#### Scenario: `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 Vue http 頁的參數啟用面板存檔

- **WHEN** `nginxExe` 指到假 nginx，它輸出 `nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>` 並以 1 結束，超管在 Vue http 頁的參數啟用面板存檔
- **THEN** 對話框逐行顯示，含 `<img` 字樣的文字，不含 `&lt;`。

#### Scenario: 呼叫 `toResultText('a &amp;lt; b')`

- **WHEN** 呼叫 `toResultText('a &amp;lt; b')`
- **THEN** `lines` 等於 `['a &lt; b']`。

#### Scenario: 呼叫 `parseCommandOutput("<span class='blue'>本機> </span>a &lt;b&gt;<br><span class='blue'>節點> </span>fail")`

- **WHEN** 呼叫 `parseCommandOutput("<span class='blue'>本機> </span>a &lt;b&gt;<br><span class='blue'>節點> </span>fail")`
- **THEN** 得到兩行；第一行第二段的 `text` 是 `a <b>`，兩行第一段的 `emphasis` 都是 true。
