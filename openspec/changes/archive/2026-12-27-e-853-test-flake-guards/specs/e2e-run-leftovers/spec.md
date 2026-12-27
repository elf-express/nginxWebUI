## ADDED Requirements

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
