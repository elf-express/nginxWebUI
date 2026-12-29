# e2e-run-leftovers Specification

## Purpose

記錄 E2E 測試執行後留下的東西如何處理，包含國家規則與黑白名單兩支測試只清掉自己建立的資料、分不出歸屬時報錯且不刪，以及截圖不進版本控制。

## Requirements

### Requirement: 截圖資料夾不進版本控制

`tests/e2e/screenshots/` 底下的檔案 MUST 被 git 忽略，不出現在 `git status`。

#### Scenario: 檢查截圖是否被忽略

- **WHEN** 在已提交忽略規則的分支上執行 `git check-ignore -v tests/e2e/screenshots/x.png`
- **THEN** 印出 `.gitignore` 的對應規則，指令本身 exit 0

### Requirement: 國家規則測試只清自己建的規則

`tests/e2e/11-geo-blocking.spec.js` 的「可以儲存國家規則」MUST 只清掉這一則自己新增的那筆國家規則，跑完後只剩啟動時建立的種子規則；種子規則不刪，也不清整張表。

新增前 MUST 讀 `geo/list` 當快照。新增後確認恰好多一筆而且內容是這一則建的，才記下它的 id，此後是「已確認」；在那之前都是「未確認」。id 只在同一輪內比對。收尾時重讀清單，「候選」是 id 不在快照裡的列。

「內容是這一則建的」是 `countries` 恰為 `TW`、`mode` 為 0、`serverId` 不存在或為 null（空字串不算）。「與快照相同」是快照裡的列都還在，也沒有多出別的列，比 `geo/list` 每一筆的 id 與欄位。

已確認、候選恰好 1 筆而且 id 等於記下的 id 時，收尾 MUST 刪它；刪除是否成功以重讀為準，再重讀與快照不同就報錯。

#### Scenario: 單跑國家規則測試後查資料庫

- **WHEN** 在乾淨的獨占 SQLite 上只跑 `11-geo-blocking.spec.js`，接著查 `geo_rule` 表
- **THEN** 測試全部通過、exit 0；表中只有 1 列，是 17 國的全域規則，沒有 `countries` 恰為 `TW` 的列

### Requirement: 名單測試只清自己建的名單

`tests/e2e/17-deny-allow-tags.spec.js` 的「透過 API 新增後列表顯示名稱和 IP 數量」MUST 只清掉這一則自己新增的 `TestList`，跑完後沒有 `TestList`。

新增前 MUST 讀 `protectionCert/pageData` 的 `blackList`、`whiteList` 當快照，並確認兩份名單都沒有 `TestList`，有就讓測試在這裡失敗、不刪它。新增後確認恰好多一筆而且內容是這一則建的，才記下它的 id，此後是「已確認」；在那之前都是「未確認」。id 只在同一輪內比對。收尾時重讀，「候選」是 id 不在快照裡的列。

「內容是這一則建的」是名稱 `TestList` 而且在 `blackList`。「與快照相同」是快照裡的列都還在，也沒有多出別的列；`blackList`、`whiteList` 分開，各自比 id。

已確認、候選恰好 1 筆而且 id 等於記下的 id 時，收尾 MUST 刪它；刪除是否成功以重讀為準，再重讀與快照不同就報錯。

#### Scenario: 單跑名單測試後查資料庫

- **WHEN** 在乾淨的獨占 SQLite 上只跑 `17-deny-allow-tags.spec.js`，接著查 `deny_allow` 表中名稱為 `TestList` 的列數
- **THEN** 測試全部通過、exit 0；查詢成功且結果為 0

### Requirement: 斷言失敗時仍會收尾

兩支測試的新增請求與它之後的所有斷言 MUST 都在收尾的保護之內，斷言失敗也會執行收尾；既有斷言全部保留。測試中途失敗時，自己建的那一筆照樣清掉；還沒建成就不刪、保留原本的失敗。

- 未確認、候選 0 筆：不刪、不報錯，保留原本的失敗。
- 未確認、候選恰好 1 筆，內容是這一則建的：刪它；再重讀，與快照不同就報錯。

#### Scenario: 既有斷言失敗

- **WHEN** 暫時把國家規則測試的「含 TW」與名單測試的 IP 數量預期值改成不會成立的值，分別單跑兩支測試，各自跑完後查 `geo_rule` 或名稱為 `TestList` 的 `deny_allow` 列數
- **THEN** 該則失敗在被改的那一個斷言；`geo_rule` 只有 1 列，`TestList` 是 0

#### Scenario: 新增請求被拒

- **WHEN** 新增請求被拒，沒有多出任何一列，執行收尾
- **THEN** 不刪、不另外報錯，該則仍以原本的錯誤失敗

#### Scenario: 新增成功但還沒記下 id 就失敗

- **WHEN** 新增成功，但還沒記下 id 就失敗，候選恰好 1 筆且內容是這一則建的，執行收尾
- **THEN** 刪掉那一筆，重讀後與快照相同

### Requirement: 歸屬不明時報錯且不刪

分不出是不是這一則建的資料時，收尾 MUST 報錯且不刪；報錯的訊息要看得出是下列哪一種。

- 任何狀態下，重讀失敗、回應不成功、清單不是陣列，或 id 無效：報錯，不刪。清單裡任何一列的 id 不是非空字串，或同一份清單有重複的 id，就是 id 無效；新增前遇到，測試在那裡失敗、不新增。
- 已確認、候選 0 筆：報錯，不當作已清理。
- 已確認、候選的 id 與記下的不同，或多於 1 筆：報錯，不刪。
- 未確認，而且不是「候選 0 筆」或「候選恰好 1 筆，內容是這一則建的」：報錯，不刪。

#### Scenario: 已確認的那一筆不見

- **WHEN** 暫時在既有斷言通過後、收尾之前，先刪掉已確認的那一筆，分別單跑兩支測試
- **THEN** 該則失敗，錯誤來自收尾的「已確認、候選 0 筆」

#### Scenario: 已確認的那一筆換成另一個 id

- **WHEN** 暫時在既有斷言通過後、收尾之前，刪掉已確認的那一筆，再新增一筆同內容的並印出替代列的 id，分別單跑兩支測試，各自跑完後查資料庫
- **THEN** 該則失敗，錯誤來自收尾的「id 與記下的不同」；以印出的 id 查資料庫，替代列還在；`geo_rule` 有 2 列，`TestList` 是 1

#### Scenario: 清單無效、候選多於 1 筆或內容不符

- **WHEN** 收尾重讀得到無效的清單、多於 1 筆候選，或未確認時的候選內容不符，執行收尾
- **THEN** 報錯且不刪任何一列

### Requirement: 測試檔自己開的頁面要關掉

`tests/e2e/` 的測試檔用 `browser.newPage()` 或 `browser.newContext()` 自己開的頁面與 context MUST 在該檔的測試結束時關閉；開頁之後的準備或清理失敗也要關。

#### Scenario: 依序跑 45、46、47

- **WHEN** 1 個 worker、`trace: 'on'`，依序跑 45、46、47
- **THEN** 全部通過、exit 0；46 每一則的 trace 沒有 45 開的頁面的紀錄，47 每一則的 trace 沒有 45、46 開的頁面的紀錄。

#### Scenario: 開頁後的準備或清理失敗

- **WHEN** 45 或 46 的 `beforeAll` 在開頁後失敗，或 45 清資料時失敗，接著執行收尾
- **THEN** 頁面仍被關閉。由 PR 審查讀程式核對，因為測試失敗時 Playwright 會換新的 worker，從 trace 看不出差別。

### Requirement: 獨立測試站台停止後不留程序與資料目錄

`tests/e2e/fixtures/e647-instance.js` 的 `stop()` MUST 等站台程序結束（`SIGTERM` 後 10 秒沒結束就送 `SIGKILL` 再等 5 秒）才返回，並刪掉這個站台自己的資料目錄；只刪上一層是 `tests/e2e/test-data/e647` 的目錄，不是就報錯、不刪；程序停不掉就報錯、不刪。重複呼叫不出錯。`startInstance()` 在建立資料目錄之後、回傳之前失敗時 MUST 做同樣的收尾，再丟出原本的錯誤；程序根本沒起來時當成已結束。

#### Scenario: 停止站台

- **WHEN** `startInstance(18097)` 起一個站台後 `await stop()`
- **THEN** 返回時程序已結束（`exitCode` 或 `signalCode` 不是 null），該埠連不上，資料目錄不存在

#### Scenario: 重複停止

- **WHEN** `startInstance(18097)` 起的站台已經 `await stop()` 過，再呼叫一次 `stop()`
- **THEN** 不丟錯

#### Scenario: 資料目錄不在預期位置

- **WHEN** 把實例的 `dataDir` 改成不在 `test-data/e647` 底下的暫存目錄後 `await stop()`
- **THEN** 丟錯，那個暫存目錄還在；程序已結束

#### Scenario: 站台起不來

- **WHEN** `E647_JAR` 指到不存在的 jar 後 `startInstance(18097)`
- **THEN** 丟出等不到啟動的那個錯誤；之後 `test-data/e647` 下沒有多出目錄

#### Scenario: 登入失敗

- **WHEN** 用會聽埠、登入回 `success:false` 的替身 java 呼叫 `startInstance(18097)`
- **THEN** 丟出登入失敗的那個錯誤；之後 `test-data/e647` 下沒有多出目錄，替身寫下的 pid 已不存在，18097 連不上

#### Scenario: 找不到 java

- **WHEN** `JAVA_HOME` 指到沒有 java 的目錄後 `startInstance(18097)`
- **THEN** 以一般的錯誤失敗（不是未處理的例外），不等滿 15 秒的停止等待；`test-data/e647` 下沒有多出目錄

#### Scenario: 跑完整支唯讀角色測試

- **WHEN** `test-data/e647` 先清空，跑 `100-config-pages-readonly-role.spec.js` 全部
- **THEN** 全部通過；跑完 `test-data/e647` 下沒有任何目錄，18090 到 18096 沒有程序在聽

### Requirement: 116 失敗時的遮罩截圖附遮罩框座標並以 CSS 像素截圖

`116-legacy-flag-vue-only.spec.js` 的 `afterEach` 在測試失敗時 MUST 用 `scale: 'css'` 截遮罩圖、記下每個遮罩元素的 `boundingBox`，附上 `e613-masked-failure`（PNG）與 `e613-mask-boxes`（JSON）；截圖失敗時附 `e613-masked-failure-error`。遮罩選取器、32 字元文字的標記與 `maskColor` 不變。

#### Scenario: 失敗時的附件

- **WHEN** 暫時讓「admin legacy flag hides totp secret」在金鑰顯示時失敗、`deviceScaleFactor` 設 2（不提交），看該則的附件
- **THEN** 有 `e613-masked-failure` 與 `e613-mask-boxes`；JSON 至少一筆，每筆有 `sel`、`x`、`y`、`width`、`height`；PNG 寬度等於頁面的 CSS 寬度

#### Scenario: 沒有暫時改動時整支通過

- **WHEN** 修改後、不加任何暫時改動，跑整支 `116`
- **THEN** 0 failed
