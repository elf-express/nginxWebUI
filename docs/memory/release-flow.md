# Release flow / 發版流程

> 分支規範見 [BRANCHING.md](../../BRANCHING.md)。本倉庫是第 3 種自有專案。
> 版號來源是 `pom.xml` 的 nginxWebUI project version；根 `package.json` 的版號不作為產品版號。

## 分支與觸發

- 開發分支從最新 `origin/dev` 開出，經 PR 用 merge commit 合進 `dev`。
- `release` 是唯一穩定版與部署來源，只從測過的 `origin/dev` 快轉；緊急修正從 `origin/hotfix/*` 快轉。
- `main` 只從 `origin/release` 快轉，不作為部署來源。
- push `dev`／`hotfix/**`，或 PR 目標為 `dev`／`release`：`build.yml`（Build & Test）跑 build、E2E 與映像測試；`ci` 只彙總這三組測試的結果。推送 `release` 不會觸發它。
- 人推送 `v*` tag，或手動觸發 `release.yml`（Release）指定既有 tag：`verify` 核對 tag、pom、`release` 與該提交最新的 `ci` 後，才發布兩個 image 與 GitHub Release，不重跑測試。
- 兩個 workflow 都不提交版號、不建立或推送 tag。

## 版號 PR

由維護者確認本次版號後，在從最新 `origin/dev` 開出的開發分支執行：

```bash
scripts/release.sh X.Y.Z
git push -u origin <目前開發分支>
gh pr create --base dev --head <目前開發分支> --title "chore(release): vX.Y.Z"
```

版號 PR 只改 `pom.xml`；功能另開 PR。腳本只修改 nginxWebUI version 並 commit，
不 pull、不 push、不打 tag。拒絕 `dev`／`release`／`main`、detached HEAD 與非開發分支。
保留工作區及 staging area 檢查，以及兩道版號守衛：

1. 改到的是 `<artifactId>nginxWebUI</artifactId>` 後面的 `<version>`，不是 parent。
2. parent `solon-parent` 版本仍為 `3.10.7`；驗證失敗會還原 pom 並停止。

## 發佈與驗證

每一步先列出內容並取得 Eddie 確認；AI 不合併 PR、不修改 repo／組織設定、不 force push。

1. Eddie 合併版號 PR 後，查 `origin/dev` 當前提交的最新 check runs，全部通過才繼續。
2. 列出 `git log --oneline origin/release..origin/dev`，確認後把 `release` 從 `origin/dev` 快轉並推送。快轉後不會有新的測試執行，再確認的是同一個提交在 `dev` 上既有的 checks 全部通過。
3. 確認後由人在 `origin/release` 建立 annotated tag：`git tag -a vX.Y.Z -m "nginxWebUI vX.Y.Z" origin/release`。
4. 再次確認後只推這個 tag：`git push origin vX.Y.Z`。
5. 查 tag 觸發的 `Release`：`verify` 從 `refs/tags/` 解析 tag 指向的提交（同名分支不算），確認 tag 名稱等於 `v` 加上該提交 pom 的直接 project version、該提交是 `origin/release` 的祖先，且該提交最新一筆 GitHub Actions 建立的 `ci` 是 completed/success。
6. 確認兩個映像與 GitHub Release 已產出：

```bash
docker manifest inspect ghcr.io/elf-express/nginxwebui:X.Y.Z
docker manifest inspect ghcr.io/elf-express/nginxwebui-crowdsec:X.Y.Z
gh release view vX.Y.Z
```

7. 列出 `git log --oneline origin/main..origin/release`，確認後才把 `main` 從 `origin/release` 快轉並推送。

只看分支的 workflow 清單不足以判斷發佈資格；須查目標提交的 check runs。
任何快轉失敗、合併衝突、推送被 git-guard 擋下時立刻停止回報。

## 首次遷移（E-330）

先合併分支文件與 CI／版號遷移兩個 PR。CI PR 合併後，先核對該次 push 到 `dev` 的 run：
build/test 必須執行並成功，`verify` 與發版 job 必須跳過，貼出 run 連結後才確認建立 `release`。
建立來源為 `origin/main`（預期 `da9f8cff`），推送前重新核對；組織保護規則只查詢，不自行變更。
第一個產品版號為 `5.3.0`，另開版號 PR；建立 `release`、改版號、打 tag、快轉各自等待確認。
`release` 建立前，README 的 release 下載連結尚無對應分支；建立後再驗證實際可下載。

## 重跑既有 tag

重跑一律在 `Release`（`release.yml`）上做，兩種方式都會重新核對 `ci`、重新打 JAR：

- 完整重跑（首選）：對推送 tag 的那次執行選「Re-run all jobs」，限首次執行後 30 天內；沿用原本的提交與 workflow 檔。
- 手動觸發：原執行超過 30 天、tag 提交上沒有 `release.yml`，或發版流程本身要先修才能成功時使用。ref 一律選 `dev`，輸入完整既有 tag，例如 `v5.10.8`。
  tag 提交上原本的失敗不會因手動觸發消失；若因此擋住 `main` 快轉，停下回報 Eddie。

局部重跑（「Re-run failed jobs」或單一 job）不列為操作方式，因為重查 `ci` 與重打 JAR 與否取決於實際執行了哪些 job：

- 選到 `verify`：重新核對 `ci`；通過後下游全部重跑，JAR 也重打。
- 選到 `nginxwebui` 映像 job、沒選到 `verify`：沿用前次成功的核對，不重查 `ci`；JAR 重打，GitHub Release 跟著重跑並取用新的 JAR。
- 只重跑 `github_release`：沿用前次的核對與既有 JAR；JAR 過了保存期限就取不到，job 失敗，改用完整重跑。

`verify` 沒成功時，後面的 job 因為依賴它而不會執行，所以局部重跑不能繞過核對。
測試被取消或失敗時，先重跑那次 `Build & Test`，通過後再完整重跑發版；還查不到 `ci` 或未完成時發版直接停止，不等待。
v5.2.10 以前的 tag 提交沒有 `ci`，不能用新流程重跑；v5.5.1、v5.6.0、v5.10.4 最新的 `ci` 是失敗，也會被擋下。

`verify` 只從 `refs/tags/` 解析 tag 指向的提交，兩個發布 job 都 checkout 這個提交，不用執行所在的 ref。
所有 tag／手動發布（含不同版號）共用一個 workflow 併發群組，避免同時寫入版本映像、`:latest` 與 GitHub Release；branch／PR 的測試群組彼此獨立。
每個 image 先登入 GHCR，再檢查該版本 manifest；已存在就跳過 build/push。
GitHub Release 只接受與已驗證 tag 相符的單一非空 `dist/nginxWebUI-X.Y.Z.jar`。查詢所有分頁（含草稿）後依下列狀態處理。

- 尚無 Release 時，用 [gh release create](https://cli.github.com/manual/gh_release_create) 帶入 JAR 與 `--verify-tag`，由 CLI 建草稿、上傳成功後再發布。這些操作分成多次請求，上傳失敗可能留下草稿。
- 已發布且同名附件上傳完成、大小大於零時跳過，不覆寫。缺檔或附件不完整時停止，須另走新版發版流程。
- 查詢失敗、同一 tag 有多筆結果或已有草稿時停止。請維護者核對 tag、附件與草稿來源，流程不會自動接手或刪除草稿。

本機可用 `node --test tests/unit/release-assets.test.js`（需 Bash、jq）模擬 gh，並用 `actionlint .github/workflows/build.yml .github/workflows/release.yml` 檢查語法。
GitHub Release job 排在 image job 之後。重跑缺附件的已發布版本時只有 `Release` 失敗，不影響 `ci`；先前已推送的 image 仍會保留。
重建缺少的舊版 image 時仍沿用現有 `:latest` 發布行為，執行前由維護者確認要重建的版本。

## Hotfix

從 `origin/release` 開 `hotfix/e-<編號>-<短名>`，測試後依分支規範逐步確認發布。
發布後立刻把 `release` 合回 `dev`；衝突先停止回報。`main` 仍只從 `release` 快轉。
