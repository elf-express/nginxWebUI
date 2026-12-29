## Why

`E-557` 後續清單第 16、17、18、21、24 項指出五個測試端的問題：兩則 E2E 偶發失敗、一支 E2E 被前一支改掉的全域語言弄壞、一支單元測試把 macOS 的 `.DS_Store` 算進去，以及 `116` 失敗時的遮罩截圖沒有附遮罩框座標、也不是 CSS 像素。產品沒有問題，只需要改測試；現在 `openspec/specs/` 沒有這五項規定。

## What Changes

- 規格 `test-flake-guards` 新增 4 條：地區面板展開完才點國家、登入初始化測試等重載後的 `pageData`、改過全域語言的 E2E 收尾改回預設語言、舊頁檔案清單測試略過點檔。
- 規格 `e2e-run-leftovers` 新增 1 條：`116` 失敗時的遮罩截圖附遮罩框座標並以 CSS 像素截圖。
- 程式與測試由 `E-886`、`E-887` 修改；本 change 只記錄規格差異。

## Capabilities

### New Capabilities

無。

### Modified Capabilities

- `test-flake-guards`: 新增 4 條偶發失敗、執行順序相依與檔案清單的固定做法。
- `e2e-run-leftovers`: 新增 `116` 失敗時的稽核附件規定。

## Impact

- 影響範圍：`tests/e2e` 的 `43`、`65`、`92`、`114`、`116` 與 `tests/unit/legacy-files-removed.test.js`。
- 產品程式（`frontend/`、`src/`）、設定與 CI 不變。
- Linear：[Spec E-885](https://linear.app/elf-express/issue/E-885)，[Plan E-886](https://linear.app/elf-express/issue/E-886)、[Plan E-887](https://linear.app/elf-express/issue/E-887)、[Plan E-888](https://linear.app/elf-express/issue/E-888)。
