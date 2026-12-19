# password-file-storage Specification

## Purpose

密碼檔（`auth_basic_user_file`）在主機上的存放位置，以及新增、編輯、刪除時只動固定目錄內的檔案、不順著符號連結寫到目錄外。

## Requirements

### Requirement: 密碼頁只刪固定目錄內的檔

系統 MUST 讓 `PasswordController.del`、`PasswordApiController.del` 只在記錄路徑位於 `<home>/password/` 內時刪檔；不在時不刪檔、記錄照刪、回成功，並寫一行含記錄 id、不含路徑內容的英文警告日誌。

「位於 `<home>/password/` 內」須符合全部條件，不限制路徑裡的字元：

- 轉成絕對路徑並正規化後，在該目錄底下且不是目錄本身；解析失敗算不在。相對路徑用 hutool `FileUtil.getAbsolutePath` 解析。
- 目標與該目錄以下各層已存在的目錄都不是符號連結。

`path` 是 null 或空字串時不刪檔，也不寫警告。

#### Scenario: 刪除目錄內的密碼檔

- **WHEN** 記錄 `path` 為 `<home>/password/u1`（檔案存在），執行 `PasswordController.del`
- **THEN** 檔案不存在、記錄不存在、`success:true`。

#### Scenario: 記錄指到目錄外的檔案

- **WHEN** 記錄 `path` 為暫存 home 外的 `<tmp>/keep.txt`（檔案存在），執行 `PasswordController.del`
- **THEN** `<tmp>/keep.txt` 仍在、記錄不存在、`success:true`；日誌有一行含該記錄 id 的警告。

#### Scenario: API 刪除採同一個判斷

- **WHEN** 記錄 `path` 為 `<home>/password/u1`（檔案存在），呼叫 `/api/password/del`
- **THEN** 檔案不存在、記錄不存在、`success:true`。
- **AND** 記錄 `path` 為暫存 home 外的 `<tmp>/keep.txt`（檔案存在）時呼叫 `/api/password/del`，`<tmp>/keep.txt` 仍在、記錄不存在、`success:true`；日誌有一行含該記錄 id 的警告。

#### Scenario: 相對 home 的密碼檔刪得掉

- **WHEN** `home` 為相對字串 `<rel>/`，記錄 `path` 為 `<rel>/password/u1`，檔案在 `FileUtil.file("<rel>/password/u1")`，執行 `del`
- **THEN** 該檔不存在、記錄不存在、`success:true`；日誌沒有警告。

#### Scenario: 名稱含大括號與錢字號

- **WHEN** 記錄 `path` 為 `<home>/password/a{b}$c`（檔案存在），執行 `del`
- **THEN** 檔案不存在、記錄不存在；日誌沒有警告。

#### Scenario: 記錄路徑是符號連結

- **WHEN** 記錄 `path` 為 `<home>/password/u1`，而它是指向 `<tmp>/t`（檔案存在）的符號連結，執行 `del`
- **THEN** `<tmp>/t` 仍在、連結仍在、記錄不存在、`success:true`；日誌有一行含該記錄 id 的警告。

### Requirement: 密碼頁編輯只刪固定目錄內的舊檔

`PasswordController.addOver` 編輯既有記錄時，系統 MUST 只在舊路徑位於 `<home>/password/` 內（判斷與警告日誌同「密碼頁只刪固定目錄內的檔」）才刪舊檔；不在時 MUST NOT 刪舊路徑的檔，新檔照舊寫在 `<home>/password/<name>`，記錄的 `path` 更新為新路徑。

#### Scenario: 舊路徑在目錄外

- **WHEN** 記錄 `path` 為 `<home>` 外的 `<tmp>/keep.txt`、`name` 為 `u1`，編輯成 `name` `u2`
- **THEN** `<tmp>/keep.txt` 仍在；`<home>/password/u2` 存在；記錄 `path` 為 `<home>/password/u2`；`success:true`。

#### Scenario: 舊路徑在目錄內

- **WHEN** 記錄 `path` 為 `<home>/password/u1`，編輯成 `u2`
- **THEN** `<home>/password/u1` 不存在、`<home>/password/u2` 存在。

#### Scenario: 相對 home 下改名

- **WHEN** `home` 為相對字串 `<rel>/`，記錄 `path` 為 `<rel>/password/u1`（檔案在 `FileUtil.file("<rel>/password/u1")`），編輯成 `u2`
- **THEN** `FileUtil.file("<rel>/password/u1")` 不存在；`FileUtil.file("<rel>/password/u2")` 存在；記錄 `path` 為 `<rel>/password/u2`。

### Requirement: 密碼頁寫檔不順著符號連結

`PasswordController.addOver`（新增與編輯，`/api/password/insertOrUpdate` 也走這裡）寫 `<home>/password/<name>` 前，目標是符號連結時，系統 MUST 只移除連結本身，再寫新檔，並寫一行不含路徑內容的英文警告日誌；連結指向的檔案或目錄 MUST 不變，回應照舊成功。

#### Scenario: 不改名編輯，目標是連結

- **WHEN** `<home>/password/u1` 是指向 `<tmp>/t`（內容 `old`）的連結，記錄名稱 `u1`；不改名、換密碼編輯
- **THEN** `success:true`；`<tmp>/t` 內容仍是 `old`；`<home>/password/u1` 是一般檔案、不是連結，內容不是 `old`；記錄 `path` 為 `<home>/password/u1`。

#### Scenario: 新增時目標是連結

- **WHEN** 沒有名稱 `u3` 的記錄，`<home>/password/u3` 是指向 `<tmp>/t`（內容 `old`）的連結；新增 `u3`
- **THEN** `success:true`；`<tmp>/t` 內容仍是 `old`；`<home>/password/u3` 是一般檔案。

#### Scenario: 改名後的目標是連結

- **WHEN** 記錄 `u1`（一般檔案），`<home>/password/u2` 是指向 `<tmp>/t`（內容 `old`）的連結；編輯成 `u2`
- **THEN** `<tmp>/t` 內容仍是 `old`；`<home>/password/u2` 是一般檔案；`<home>/password/u1` 不存在。

#### Scenario: 目標是指向目錄的連結

- **WHEN** `<home>/password/u4` 是指向目錄 `<tmp>/d/`（內有 `keep.txt`）的連結；新增 `u4`
- **THEN** `<tmp>/d/keep.txt` 仍在；`<home>/password/u4` 是一般檔案。
