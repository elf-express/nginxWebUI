- [Linear Spec E-602](https://linear.app/elf-express/issue/E-602)
- [Linear Plan E-622](https://linear.app/elf-express/issue/E-622)
- [Linear Plan E-623](https://linear.app/elf-express/issue/E-623)

## Why

資料匯入（`/adminPage/export/dataImport`）與節點同步（接收端 `/adminPage/remote/setAsycPack`、主控端 `remote/asyc` 的本機目標）還原資料時，會把檔案寫到匯入檔自己指定的路徑：`serverList` 的 `pem`／`key`，以及 `passwordList` 的 `path`。路徑沒有限制在任何目錄內，能匯入的人可以用伺服器程序的身分（常見部署是 root）在主機上寫入或覆蓋任意檔案。匯入後資料庫裡的密碼檔路徑就是匯入檔給的值，之後在密碼頁編輯或刪除那一筆，也就可以刪掉主機上的任意檔案（Spec E-602「目標」）。

權限已由 `E-606`（匯入）與 `E-566`／`E-594`（同步接收端）限超管；本 change 只處理檔案寫到哪裡、刪哪裡。

## What Changes

- 新增 `ImportFileGuard`：判斷路徑是否在固定目錄內、算出站台憑證的改存路徑與密碼檔路徑、在寫入前檢查整包（Plan E-622）。
- 匯入與同步在寫入前檢查 `passwordList` 每筆的 `name`（及寫入目標是否為符號連結）與需要改存的 `serverList` 每筆的 `id`；不合格整包拒絕，指出哪一筆哪一欄（Plan E-622）。
- 站台憑證路徑不在固定目錄內時，改存到 `<home>/importCert/<server id>.pem`／`.key`，並把站台記錄改成新路徑（Plan E-622）。
- 密碼檔不採用匯入檔的 `path`，一律以 `<home>/password/<name>` 寫入並存進資料庫（Plan E-622）。
- `acmeZip`、`certZip` 內含 `../` 或絕對路徑的項目不得寫到目標目錄外（Plan E-622）。
- 新增 i18n 鍵 `exportStr.packFileInvalid`，三語（Plan E-622）。
- `home` 是相對路徑時，判斷、符號連結檢查與寫檔用同一個解析結果，固定目錄內的站台憑證不改存（Plan E-622）。
- 密碼頁編輯與刪除只刪 `<home>/password/` 內的檔案；目錄外的路徑只處理資料庫記錄、不刪檔，寫一行警告日誌（Plan E-623）。
- 密碼頁寫密碼檔前，目標是符號連結就只移除連結本身再寫新檔（Plan E-623）。
- 寫規格差異並歸檔（Plan E-623）。

不做（Spec E-602「不做」）：

- 權限：匯入、同步接收端已限超管，不再改。
- 匯出時依站台記錄的 `pem`／`key` 讀主機上的檔案：不改。
- 資料庫裡既有的目錄外站台路徑：不改寫、不掃描。既有的目錄外密碼路徑：不改寫資料，只在編輯與刪除時不刪那個檔。
- 站台 `pem`／`key` 路徑的設定注入、`ServerController.upload` 的上傳問題：屬 `E-596`。
- 寫入中途失敗的回報與交易：沿用 `E-590`。站台憑證單筆寫檔失敗照舊被吞掉、只印 stack trace。
- 不把 `HomeConfig` 改成一律將 `home` 轉成絕對路徑。
- class 目錄在 classpath 時，`java.io.File` 與 hutool 對相對路徑的解析位置不同：既有現象，不改。
- `home` 本身含 `{`、`}`、`$` 的安裝：站台憑證一律算目錄外而改存，不處理。

反目標：不因為路徑在目錄外就拒絕正常的備份（站台憑證一律改存）；不改匯入檔格式，舊備份照樣能匯入；不新增設定讓使用者自訂固定目錄。

## Capabilities

### New Capabilities

- `password-file-storage`：密碼檔（`auth_basic_user_file`）在主機上的存放位置，以及新增、編輯、刪除時只動固定目錄內的檔案、不順著符號連結寫到目錄外。

### Modified Capabilities

- `config-import-integrity`：在其下新增「寫檔路徑」相關需求，不改既有需求。

其他現有 capability（`config-data-export`、`remote-node-security`、`cert-dns-credentials`、`conf-backup-restore` 等）不受影響：不改權限、不改匯出內容、不改憑證頁。

## Impact

- 後端：`ImportFileGuard`（新）、`ConfService.setAsycPack`、`CertService`（解壓前檢查項目）、`ExportController.importContent`、`RemoteController.setAsycPack`、`PasswordController`（`addOver`、`del`）、`PasswordApiController.del`。
- 前端：不改。錯誤訊息沿用 `E-590` 已有的顯示路徑。
- 其他：三份 `messages*.properties`、JUnit、`tests/e2e/`。
- 備份裡指到其他位置的站台憑證，匯入後會改存到 `<home>/importCert/` 並更新站台設定（Spec E-602「發版說明」）。

## 追溯表

分類欄為 Linear Spec 驗收條件的原分類（新增 11、修改 5、移除 1）。現況規格裡沒有關於寫檔路徑或刪除密碼檔的需求，「修改」「移除」指的是程式行為，所以 17 條全部以 `## ADDED Requirements` 記錄生效後的行為。舊行為的行號以 `origin/dev` `0b4ae9a7` 為準。E2E 指 `tests/e2e/90-import-file-paths.spec.js`。

| 需求名稱 | Linear 原分類 | Capability | 舊行為 | 移除原因與遷移方式 | 對應的行為測試 | 負責的 Plan |
| --- | --- | --- | --- | --- | --- | --- |
| 目錄內的站台憑證照原路徑寫 | 新增 | `config-import-integrity` | | | `ImportFileGuardTest`（`insideFixedDirs`、`outsideFixedDirs`、`forbiddenCharactersAreOutside`、`backslashFormIsInside`、`symlinkedDirectoryIsOutside`、`symlinkedFileIsOutside`、`symlinkedFixedDirItselfIsAllowed`）、`ConfServiceAsycPackFileTest`（`insidePemIsWrittenToOriginalPath`、`insideWildcardPemIsWrittenToOriginalPath`、`mixedPemAndKeyAreDecidedSeparately`、`pemWithSpaceIsRelocated`、`emptyPemStrWritesNothingAndKeepsPath`、`emptyPemWithPemStrWritesNothingAndKeepsEmptyPath`） | E-622 |
| 改存的檔不被同一包的 certZip 刪掉 | 新增 | `config-import-integrity` | | | `ConfServiceAsycPackFileTest.relocatedFileSurvivesCertZipInSamePack` | E-622 |
| 改存目標是符號連結時不寫入 | 新增 | `config-import-integrity` | | | `ConfServiceAsycPackFileTest`（`relocationTargetBeingSymlinkIsSwallowed`、`relativeHomeRelocationTargetSymlinkIsSwallowed`） | E-622 |
| 需要改存的站台 id 不合格時整包拒絕 | 新增 | `config-import-integrity` | | | `ImportFileGuardTest`（`invalidServerIdOnlyMattersWhenRelocated`、`pemThroughSymlinkNeedsRelocation`）、`ExportControllerTest.rejectsRelocatedServerWithInvalidIdBeforeWriting` | E-622 |
| 密碼名稱不合格時整包拒絕 | 新增 | `config-import-integrity` | | | `ImportFileGuardTest`（`invalidPasswordNamesAreRejected`、`validPasswordNamePasses`、`serverListIsReportedBeforePasswordList`）、`ExportControllerTest.rejectsInvalidPasswordNameBeforeWriting`、E2E `rejects password names that leave the password folder` | E-622 |
| 密碼檔目標是符號連結時整包拒絕 | 新增 | `config-import-integrity` | | | `ImportFileGuardTest.passwordTargetSymlink`、`ExportControllerTest.rejectsPasswordTargetSymlinkBeforeWriting` | E-622 |
| 同步接收端與本機目標同樣檢查 | 新增 | `config-import-integrity` | | | `RemoteControllerSetAsycPackGuardTest.rejectsInvalidPasswordNameBeforeWriting`、`RemoteControllerAsycReportTest.localTargetRejectsInvalidPasswordName`、E2E `sync receiver rejects the same password package`、`sync receiver stores outside certificates under importCert` | E-622 |
| setAsycPack 本身不寫目錄外的檔 | 新增 | `config-import-integrity` | | | `ConfServiceAsycPackFileTest`（`passwordNameTraversalIsRejected`、`passwordTargetSymlinkIsRejected`、`rejectionLeavesSegmentTableUntouched`） | E-622 |
| 壓縮檔項目不寫到目錄外 | 新增 | `config-import-integrity` | | | `ConfServiceAsycPackFileTest`（`parentZipEntryStaysInside`、`absoluteZipEntryStaysInside`） | E-622 |
| 新增字串三語同步（packFileInvalid） | 新增 | `config-import-integrity` | | | `I18nControllerTest`（`packFileInvalidMatchesSpec`、`allLanguagesHaveSameKeys`） | E-622 |
| 相對路徑的 home 也照固定目錄判斷 | 新增 | `config-import-integrity` | | | `ImportFileGuardTest`（`relativeHomeInside`、`relativeHomeOutside`、`relativeHomeSymlinkIsOutside`、`relativeHomeCheck`、`dotSlashRelativeHome`）、`ConfServiceAsycPackFileTest`（`relativeHomeInsidePemKeepsPath`、`relativeHomeOutsidePemIsRelocated`、`relativeHomeTraversalPemIsRelocated`、`relativeHomePasswordIsWrittenAndRecorded`、`relativeHomePasswordSymlinkIsRejected`） | E-622 |
| 匯入不寫目錄外的站台憑證 | 修改 | `config-import-integrity` | 照匯入檔的 `pem`／`key` 原樣寫檔（`ConfService.java:2077-2083`）；資料庫存匯入檔的路徑 | | `ConfServiceAsycPackFileTest`（`outsidePemAndKeyAreStoredUnderImportCert`、`symlinkedPemIsRelocatedAndTargetUntouched`）、`ImportFileGuardTest.outsideFixedDirs`、E2E `stores outside certificates under importCert` | E-622 |
| 密碼檔一律存在 | 修改 | `config-import-integrity` | 照 `path` 原樣寫檔並存進資料庫（`ConfService.java:2126-2130`）。`path` 為 `/tmp/e602-old` 時（依程式推論，未實跑）該檔被建立 | | `ConfServiceAsycPackFileTest`（`passwordPathIsIgnoredAndRecomputed`、`passwordWithoutPathStrWritesNothingButPathIsRecomputed`） | E-622 |
| 密碼頁只刪固定目錄內的檔 | 修改 | `password-file-storage` | 一律 `FileUtil.del` 記錄的路徑（`PasswordController.java:85`、`PasswordApiController.java:59`） | | `PasswordControllerTest`（`deletesFileInsidePasswordFolder`、`keepsFileOutsidePasswordFolder`、`apiDeleteInside`、`apiDeleteOutside`、`relativeHomeDeletesInsideFile`、`deletesFileWithBracesAndDollar`、`symlinkRecordIsKept`、`pathThatNormalizesOutsideIsKept`、`emptyPathDeletesRecordOnly`、`batchDeleteDecidesEachRecord`、`keptFilesAreLoggedAsWarnings`）、`ImportFileGuardTest.anyCharsVariantSkipsOnlyTheCharacterRule` | E-623 |
| 密碼頁編輯只刪固定目錄內的舊檔 | 修改 | `password-file-storage` | 一律刪舊路徑的檔（`PasswordController.java:58`） | | `PasswordControllerTest`（`editKeepsOutsideOldFile`、`editDeletesInsideOldFile`、`relativeHomeEditDeletesOldFile`、`keptFilesAreLoggedAsWarnings`） | E-623 |
| 密碼頁寫檔不順著符號連結 | 修改 | `password-file-storage` | 新增、或改名到已是連結的名稱時，`FileUtil.writeString` 順著連結寫進連結指向的檔（`PasswordController.java:71`，依程式推論、未實跑）；不改名編輯時先 `FileUtil.del` 舊路徑（`:58`） | | `PasswordControllerTest`（`editWithoutRenameReplacesSymlink`、`addReplacesSymlink`、`renameOntoSymlinkReplacesIt`、`addReplacesDirectorySymlink`、`addReplacesDanglingSymlink`、`relativeHomeEditReplacesSymlink`、`passwordFolderSymlinkIsNeverRemoved`） | E-623 |
| 不再接受密碼名稱不合格的匯入檔與同步包 | 移除 | `config-import-integrity` | 匯入成功，檔案寫到匯入檔的 `path`（依程式推論，未實跑） | 原因：密碼檔路徑改由名稱決定，名稱帶 `..`、`/`、`\` 就能跳出 `<home>/password/`；帶空白或特殊字元的名稱密碼頁本來就不會產生。遷移方式：依錯誤訊息指出的筆數，把匯入檔裡該筆的 `name` 改成合格的值再匯入；節點同步則到來源端的密碼頁修改該筆後再同步 | `ExportControllerTest.rejectsInvalidPasswordNameBeforeWriting`、`RemoteControllerSetAsycPackGuardTest.rejectsInvalidPasswordNameBeforeWriting`、E2E `rejects password names that leave the password folder`、`sync receiver rejects the same password package`、`renaming the password lets the import through` | E-622 |
