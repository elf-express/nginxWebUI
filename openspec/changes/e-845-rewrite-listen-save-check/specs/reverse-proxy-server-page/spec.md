## ADDED Requirements

### Requirement: 表單送出前擋下產生不出設定的轉址埠

Vue 版反向代理表單在類型為 HTTP、開啟 SSL 與 HTTP 轉 HTTPS、轉址埠非空時，轉址埠通過現有格式檢查後 MUST 還要通過：合併後的值以 `unix:` 開頭（不分大小寫）時沒開 IPv6 才合格，其他情況埠字串必須是單一埠或前不大於後的範圍。不合格時 MUST 以浮動提示顯示 `serverStr.rewriteListenInvalid` 的文字，不送出存檔請求，表單不關。

「表單送出前的檢查」中轉址埠「範圍可遞增或遞減」指格式檢查，與本條不一致時以本條為準。

#### Scenario: 產生不出設定的轉址埠

- **WHEN** 「反向代理」頁開新增表單，類型 HTTP，監聽埠 `443`，SSL 選「是」，HTTP 轉 HTTPS 開啟，轉址埠填 `80,81` 按儲存，另一次填 `90-80`
- **THEN** 浮動提示顯示 `serverStr.rewriteListenInvalid` 的文字，沒有送出 `addOver` 請求，表單仍開著

#### Scenario: 由小到大的範圍

- **WHEN** 同樣的表單，轉址埠改成 `80-90` 按儲存
- **THEN** 送出 `addOver`，存檔成功，列表多一筆

#### Scenario: unix 開頭加 IPv6

- **WHEN** 同樣的表單，轉址 IP 填 `unix`、轉址埠填 `80`，勾選 IPv6 按儲存，再取消 IPv6 按儲存
- **THEN** 勾選時顯示 `serverStr.rewriteListenInvalid` 的文字、不送出，取消後送出

#### Scenario: 格式的錯誤在前

- **WHEN** 同樣的表單，轉址埠填 `abc` 按儲存
- **THEN** 顯示 `serverStr.listenInvalid` 的文字

#### Scenario: 關閉轉址後不檢查

- **WHEN** 同樣的表單，轉址埠先填 `80,81`，再把 HTTP 轉 HTTPS 關閉，按儲存
- **THEN** 不檢查轉址埠，照常送出，請求不帶 `rewriteListen`

#### Scenario: 主要監聽埠的規則不變

- **WHEN** 新增表單，類型 HTTP，SSL 選「是」，HTTP 轉 HTTPS 開啟，監聽埠填 `80,81`、轉址埠留預設 `80`，按儲存
- **THEN** 照常送出
