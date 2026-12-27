# release-publishing Specification

## Purpose

記錄推送版本標籤或手動指定既有標籤時，什麼條件下才發布映像與 GitHub Release，以及測試流程與發版流程的分工。

## Requirements

### Requirement: 發布前確認測試已通過

發版流程 MUST 只有在標籤提交上最新一筆由 GitHub Actions 建立的 `ci` 是 `completed`／`success` 時才繼續。

#### Scenario: 唯一一筆 ci 成功

- **WHEN** 提交只有一筆 `ci` 且成功，來自推送 `dev`，推送對應標籤
- **THEN** `verify` 成功，兩個映像 job 開始。

#### Scenario: v5.10.8 三筆 ci 全部成功

- **WHEN** v5.10.8 的提交有三筆 `ci`，全部成功，執行確認步驟
- **THEN** 確認步驟成功。

#### Scenario: v5.2.9 沒有 ci

- **WHEN** v5.2.9 的提交推送 `dev` 的執行成功，但沒有 `ci`，執行確認步驟
- **THEN** 以非零結束，訊息含提交編號，映像與 GitHub Release 的 job 不執行。

#### Scenario: 最新一筆 ci 未完成

- **WHEN** 最新一筆 `ci` 未完成，執行確認步驟
- **THEN** 立刻以非零結束，不等待。

#### Scenario: 最新一筆 ci 失敗、取消或略過

- **WHEN** 最新一筆 `ci` 的結論是失敗、已取消或略過，執行確認步驟
- **THEN** 以非零結束，訊息含結論與連結。

#### Scenario: v5.10.4 最新一筆失敗、較早兩筆成功

- **WHEN** v5.10.4 的提交最新一筆 `ci` 失敗，同提交其他執行較早的兩筆成功，執行確認步驟
- **THEN** 以非零結束，不用較早的成功代替。

#### Scenario: 重跑後最新一筆成功

- **WHEN** 較早一筆 `ci` 失敗，重跑後最新一筆成功，執行確認步驟
- **THEN** 確認步驟成功。

#### Scenario: 多層 hotfix 分支的 ci

- **WHEN** 提交推送到 `hotfix/a/b`，測試流程執行且 `ci` 成功，執行確認步驟
- **THEN** 確認步驟成功。

#### Scenario: 只有對 release 開 PR 產生的 ci

- **WHEN** 在 `release` 上的提交只有對 `release` 開 PR 產生的 `ci`，且成功，執行確認步驟
- **THEN** 確認步驟成功。

#### Scenario: 只有其他 App 建立的 ci

- **WHEN** 只有其他 App 建立的同名 `ci` 成功，執行確認步驟
- **THEN** 以非零結束。

#### Scenario: 查詢失敗或回應格式不對

- **WHEN** 查詢回傳錯誤、第一頁成功但後一頁失敗，或回應不是預期格式，執行確認步驟
- **THEN** 以非零結束。

### Requirement: 只從標籤解析要發布的提交

發版流程 MUST 只從 `refs/tags/` 取得提交，核對、查 `ci`、建置與發布都 MUST 用同一個提交。

#### Scenario: 只有同名分支、沒有標籤

- **WHEN** origin 只有名為 `v9.9.9` 的分支、沒有這個標籤，手動觸發並輸入 `v9.9.9`
- **THEN** `verify` 失敗，什麼都不發布。

#### Scenario: 同名分支與標籤指向不同提交

- **WHEN** 同名的分支與標籤指向不同提交，執行 `verify`
- **THEN** 輸出標籤的提交。

#### Scenario: dev 與標籤是不同提交

- **WHEN** ref 選 `dev`，`dev` 與標籤是不同提交、版號也不同，手動觸發並輸入既有標籤
- **THEN** 版號、`ci` 與 JAR 都取自標籤的提交。

#### Scenario: dev 與標籤是同一個提交

- **WHEN** ref 選 `dev`，`dev` 與標籤是同一個提交，手動觸發並輸入既有標籤
- **THEN** `verify` 仍從標籤解析並輸出該提交，版號、`ci` 與 JAR 都取自它。

### Requirement: 發版流程自行建置 JAR

發版流程 MUST 從標籤的提交打一份 JAR，不依賴測試流程的檔案。

#### Scenario: 首次發布

- **WHEN** 版本的映像與 GitHub Release 都還沒有，發版流程完成
- **THEN** `nginxwebui` 映像使用的 JAR 與 GitHub Release 附件來自同一次建置，附件名為 `nginxWebUI-X.Y.Z.jar`。

#### Scenario: 映像已存在、GitHub Release 還沒有

- **WHEN** 兩個映像已存在、GitHub Release 還沒有，完整重跑或手動觸發發版
- **THEN** 映像不重新推送，JAR 照樣建置，GitHub Release 發布成功。

### Requirement: 推送版本標籤只跑發版流程

推送 `v*` 標籤 MUST 只觸發 `Release`。

#### Scenario: 推送含 release.yml 的標籤

- **WHEN** 標籤的提交已含 `release.yml`，推送標籤
- **THEN** 只有 `Release` 一次執行，其中沒有 `Build & Test`、`E2E`、`Image tests` job。

### Requirement: 推送 release 不重跑測試

推送 `release` 分支 MUST NOT 觸發測試流程；推送 `dev`、`hotfix/**` 與目標為 `dev`、`release` 的 PR MUST 跑全套測試。

#### Scenario: 快轉 release

- **WHEN** 提交已在 `dev` 通過 `ci`，把 `release` 快轉到它並推送
- **THEN** 推送被接受，沒有新的 `build.yml` 執行。

#### Scenario: 推送 dev、hotfix 或開 PR

- **WHEN** 推送 `dev` 或 `hotfix/**`，或對 `dev`、`release` 開 PR，測試流程執行
- **THEN** 有 `Build & Test`、13 片 `E2E`、`Image tests`、`ci` 共 16 個 job。

### Requirement: 測試流程不含發版工作

測試流程 MUST NOT 有核對標籤、發布映像、發布 GitHub Release 的 job，`ci` MUST 只彙總三組測試。

#### Scenario: PR 的檢查清單

- **WHEN** 對 `dev` 開 PR，查看檢查清單
- **THEN** 沒有 `Verify release tag`、`Release image`、`GitHub Release`，有名為 `ci` 的檢查。

#### Scenario: 三組測試都成功

- **WHEN** 三組測試都成功，`ci` 執行
- **THEN** `ci` 成功。

#### Scenario: 任一組測試沒有成功

- **WHEN** 三組測試任一組失敗、取消或略過，`ci` 執行
- **THEN** `ci` 失敗。

### Requirement: 手動重跑既有版本

完整重跑原本的 `Release` 執行，或以 `dev` 為 ref 手動觸發 `Release` 並輸入既有標籤，MUST 都能重跑；兩者都不跑測試，但 MUST 重新確認 `ci`。

#### Scenario: 重跑已完整的版本

- **WHEN** `v5.10.8` 的兩個映像與 GitHub Release 都完整，ref 選 `dev`，手動觸發並輸入 `v5.10.8`
- **THEN** 執行成功，映像與 GitHub Release 都顯示已存在而跳過，發布內容不變。

#### Scenario: 只有 GitHub Release 失敗後完整重跑

- **WHEN** 推送標籤的執行只有 GitHub Release 失敗，且沒有留下草稿，對該次執行選「Re-run all jobs」
- **THEN** `verify` 重新核對 `ci`，映像跳過，JAR 重新建置，GitHub Release 發布成功。

#### Scenario: 輸入不存在的標籤

- **WHEN** 輸入不存在的標籤，手動觸發
- **THEN** `verify` 失敗，什麼都不發布。
