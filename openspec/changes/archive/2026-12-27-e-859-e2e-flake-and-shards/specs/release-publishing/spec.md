## MODIFIED Requirements

### Requirement: 推送 release 不重跑測試

推送 `release` 分支 MUST NOT 觸發測試流程；推送 `dev`、`hotfix/**` 與目標為 `dev`、`release` 的 PR MUST 跑全套測試。

#### Scenario: 快轉 release

- **WHEN** 提交已在 `dev` 通過 `ci`，把 `release` 快轉到它並推送
- **THEN** 推送被接受，沒有新的 `build.yml` 執行。

#### Scenario: 推送 dev、hotfix 或開 PR

- **WHEN** 推送 `dev` 或 `hotfix/**`，或對 `dev`、`release` 開 PR，測試流程執行
- **THEN** 有 `Build & Test`、13 片 `E2E`、`Image tests`、`ci` 共 16 個 job。
