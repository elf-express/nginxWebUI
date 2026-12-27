## Why

跑 CI 的人會因為 `challenge-worker.spec.js` 一則測試的時間差看到假的紅燈；E2E 的 SQLite 全套分成 8 片但各片不平均，最慢一片要 13.4～15.0 分鐘。兩件都只改測試與 CI，不改產品。

## What Changes

- 挑戰頁重試測試等錯誤頁載完才按「Try again」。
- CI 的 SQLite E2E 改成依各測試檔耗時分配的 12 片（加原本的 `pg` 片），每個測試檔在各片中只跑一次。
- 耗時表由一支腳本從 CI 的 E2E 工作紀錄重新產生。
- 推送 `dev`、`hotfix/**` 或開 PR 時的測試 job 數由 12 個變成 16 個。

## Impact

- 新規格 `e2e-ci-sharding`；`test-flake-guards` 新增一條需求，既有需求不改；`release-publishing` 修改「推送 release 不重跑測試」。
- 只動測試與 CI，不改產品行為。
- [Linear Spec E-859](https://linear.app/elf-express/issue/E-859)
- [Linear Plan E-860](https://linear.app/elf-express/issue/E-860)
- [Linear Plan E-861](https://linear.app/elf-express/issue/E-861)
- [Linear Plan E-862](https://linear.app/elf-express/issue/E-862)
