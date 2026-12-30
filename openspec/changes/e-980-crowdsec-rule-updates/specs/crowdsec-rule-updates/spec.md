## Purpose

記錄 CrowdSec 規則在客戶主機上每天自動更新的方式、失敗與重建時的行為、管理畫面顯示的更新狀態，以及倉庫對 bouncer 與 CRS 新版自動開更新 PR 的方式。

## ADDED Requirements

### Requirement: 每天自動更新規則

crowdsec 容器 MUST 每天在 UTC 19:00（台灣 03:00）加「錯開分鐘」再加 0～10 分鐘的亂數時更新一次，距上次檢查超過 24 小時的容器在 LAPI 起來後 15 分鐘（加錯開分鐘）先跑一次，不必重建映像；有變更才重新載入。

#### Scenario: hub 有新版 vpatch 規則時第一次更新

- **WHEN** 映像建置後 hub 有新版 vpatch 規則、容器第一次起來，等第一次更新
- **THEN** `cscli collections list` 裡 appsec-virtual-patching 是新版本，結果檔 `result` 為 `ok`、`changed` 為 `true`

#### Scenario: hub 沒有變動

- **WHEN** hub 沒有變動，執行更新
- **THEN** `changed` 為 `false`，crowdsec 沒有收到 SIGHUP

### Requirement: 更新不動 CRS

每天的更新 MUST 不改 CRS 的規則與資料檔。

#### Scenario: hub 的 CRS 有新版

- **WHEN** hub 的 `crowdsecurity/crs` 有新版，執行更新
- **THEN** `cscli appsec-rules inspect crowdsecurity/crs` 的版本與雜湊、`/var/lib/crowdsec/data/crs/` 都和更新前相同

#### Scenario: 清單上的項目間接引用 CRS

- **WHEN** 清單上某一項經間接相依引用 `crowdsecurity/crs`（樣本裡讓它依賴 `appsec-crs-inband`），執行更新
- **THEN** 這一項沒有升級，CRS 的版本與雜湊不變，其他項目照常升級

### Requirement: 更新失敗保留原規則

連不到官方、升級失敗、檢查不過或重新載入失敗時，防護 MUST 繼續用原本的規則，結果檔記失敗與原因。

#### Scenario: 容器斷網

- **WHEN** 容器斷網，執行更新
- **THEN** `result` 為 `failed`、`reason` 為 `unreachable`，規則版本不變，站台照常回應

#### Scenario: 升級後檢查不過

- **WHEN** 升級後檢查不過
- **THEN** `reason` 為 `config_invalid`，`/etc/crowdsec/hub` 與更新前相同，沒有 SIGHUP

#### Scenario: 第一次更新重新載入時 crowdsec 結束

- **WHEN** 還沒有成功過、第一次更新重新載入時 crowdsec 結束
- **THEN** 容器重啟後實際生效的項目版本、連結與非 CRS 資料檔雜湊都和更新前相同，`reason` 為 `restarted`

#### Scenario: 清單第二項升級失敗

- **WHEN** 清單第二項升級失敗
- **THEN** `reason` 為 `upgrade_failed`，第一項也回到更新前的版本、連結與資料雜湊，沒有 SIGHUP

### Requirement: 重建與升級後規則不倒退

重建容器或換成較舊建置的映像時 MUST 用另存的較新規則；映像比另存的新、或少了映像的項目時用映像的規則。

#### Scenario: 更新成功後重建容器

- **WHEN** 更新成功後 `docker compose up -d --force-recreate crowdsec`
- **THEN** 版本和重建前相同，非 CRS 項目資料檔的雜湊也相同

#### Scenario: 換成建置時間較晚的映像

- **WHEN** 換成建置時間比另存那份晚的映像
- **THEN** 用映像的規則，另存那份被刪掉

### Requirement: 規則目錄跟著更新

更新成功或換上另存規則後，WAF 規則分頁的規則清單 MUST 包含新規則；有已存的 WAF 調整時自動重套一次。

#### Scenario: 更新新增一條 vpatch 規則

- **WHEN** 更新新增一條 vpatch 規則，開 WAF 規則分頁
- **THEN** 清單有這條

#### Scenario: 已關閉的分類帶進新規則

- **WHEN** 某分類設為「關閉」後更新帶進該分類的新規則
- **THEN** 自動重套後這條也被關閉，頁面不顯示未同步

### Requirement: 主備錯開更新

主備啟用、兩端讀到 `0`、`60` 時，備機的每日更新 MUST 比主機晚 50～70 分鐘；沒有主備時不延後；沒有上次檢查紀錄時視同逾期，從 LAPI 就緒起算 15 分鐘加錯開分鐘補跑。

#### Scenario: 主機亂數 10 分、備機亂數 0 分

- **WHEN** 主機亂數 10 分、備機亂數 0 分
- **THEN** 備機排定時間比主機晚 50 分

#### Scenario: 主機亂數 0 分、備機亂數 10 分

- **WHEN** 主機亂數 0 分、備機亂數 10 分
- **THEN** 晚 70 分

#### Scenario: hub-slot 內容依角色決定

- **WHEN** `ha.role` 是 backup，或沒有主備
- **THEN** `ha.role` 是 backup 時 `hub-slot` 內容是 `60`；沒有主備時內容是 `0`

#### Scenario: 沒有結果檔的容器啟動

- **WHEN** 沒有結果檔的容器啟動
- **THEN** LAPI 就緒後 15 分鐘加錯開分鐘跑第一次

### Requirement: 更新狀態檔

每次更新後 MUST 寫入 `<home>/crowdsec-waf/hub-update.json`，欄位為 `checkedAt`、`result`、`reason`、`changed`、`lastSuccessAt`、`rulesChangedAt`；後端 `getConfig` 帶 `ruleUpdate`，檔案不在、不是一般檔案或格式錯誤時為 `null`。

#### Scenario: 結果檔是 symlink

- **WHEN** 放一個 symlink 當結果檔，呼叫 `getConfig`
- **THEN** `ruleUpdate` 為 `null`

### Requirement: 連線區顯示規則更新

CrowdSec「連線」區 MUST 顯示「規則版本」「規則上次更新」「規則更新結果」三列。

#### Scenario: 結果成功

- **WHEN** 結果 `ok`、`rulesChangedAt` 是 2026-12-31
- **THEN** 「規則版本」顯示 2026-12-31，另兩列顯示 `checkedAt` 的時間與「成功」

#### Scenario: 結果失敗

- **WHEN** 結果 `failed`、`rulesChangedAt` 是 2026-12-30
- **THEN** 顯示「更新失敗，規則停在 2026-12-30」，其他列與按鈕照常

#### Scenario: 沒有結果檔

- **WHEN** 沒有結果檔
- **THEN** 三列都是「尚無紀錄」

#### Scenario: 切到異版節點

- **WHEN** 切到異版節點、被既有版本檢查擋下
- **THEN** 顯示原本的提示

#### Scenario: 切到同版節點

- **WHEN** 切到同版節點，回應缺 `ruleUpdate` 或有值
- **THEN** 回應缺 `ruleUpdate` 時三列顯示「尚無紀錄」；同版有值時顯示該節點的值

### Requirement: bouncer 新版自動開 PR

排程工作發現 cs-nginx-bouncer 有新版時 MUST 開 PR 到 `dev`；修補套得上時改版本、校驗碼與修補版本，套不上時開草稿 PR 並註明。同一版不重開，不合併。

#### Scenario: 修補套得上

- **WHEN** 最新是 v1.2.6、修補套得上，手動觸發
- **THEN** 有一張 PR，`Dockerfile` 的版本與 SHA-256 等於下載檔的值

#### Scenario: 再觸發一次

- **WHEN** 再觸發一次
- **THEN** 沒有第二張

#### Scenario: 開 PR 後觸發 CI

- **WHEN** 開 PR 後
- **THEN** 這個分支有一次 `workflow_dispatch` 觸發的 `Build & Test`

#### Scenario: 修補套不上

- **WHEN** 修補套不上
- **THEN** 是草稿 PR，說明有「修補套不上，需要人工改」

#### Scenario: 已有舊版號相近的 bouncer PR

- **WHEN** 已有 v1.2.10 的 PR、最新是 v1.21.0
- **THEN** 照開新的 PR

### Requirement: CRS 新版自動開 PR

排程工作發現官方有比我們用的更新的一支 CRS 時 MUST 開一張草稿 PR 到 `dev`，只改 `docker/crowdsec/crs-upstream.txt`，說明有「要人工改過、測過才能換，這張 PR 不能直接合併」；不改 `Dockerfile` 與規則，同一支不重開，不合併。

#### Scenario: 索引裡有新的一支

- **WHEN** 索引裡有 `crowdsecurity/crs-4.31`，手動觸發
- **THEN** 有一張草稿 PR，分支 `chore/e-984-crs-4.31`，變更只有 `crs-upstream.txt`

#### Scenario: 關閉那張 PR 後再觸發

- **WHEN** 把那張 PR 關掉再觸發
- **THEN** 沒有新的 PR

#### Scenario: 沒有比 4.0 新的一支

- **WHEN** 索引裡沒有比 4.0 新的一支，執行觸發
- **THEN** 沒有 PR

#### Scenario: 已有版號相近的 CRS PR

- **WHEN** 已有 4.31 的 PR、最新是 43.1
- **THEN** 照開新的 PR

### Requirement: 新增字串三語同步

本單新增的使用者可見字串 MUST 在 `messages.properties`、`messages_zh_TW.properties`、`messages_en_US.properties` 有同一組鍵，英文是來源。

#### Scenario: 比對三份檔案的新增鍵

- **WHEN** 比對三份檔案中本單新增的鍵
- **THEN** 鍵集合相同、位置參數個數相同
