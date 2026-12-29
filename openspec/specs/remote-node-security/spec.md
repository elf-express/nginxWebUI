# remote-node-security Specification

## Purpose

遠端伺服器功能的帳號權限，以及主控端與節點之間傳遞憑證、驗證碼與密碼的方式。權限範圍涵蓋 Nginx 與負載均衡的監控設定、本機郵件通知開關，以及本機和遠端節點之間與遠端節點彼此之間的資料同步。

## Requirements

### Requirement: 受限帳號的遠端頁不顯示無權限的控制項

Vue remote 頁 MUST 對受限帳號不顯示「Nginx 監控」按鈕，本機列的郵件通知開關為停用；超管照常顯示且可操作。

#### Scenario: 受限帳號開啟遠端頁

- **WHEN** 受限帳號登入，開啟 `/adminPage/remote`
- **THEN** 頁面沒有「Nginx 監控」按鈕，本機列的通知開關為 disabled。

#### Scenario: 超管開啟遠端頁

- **WHEN** 超管登入，開啟 `/adminPage/remote`
- **THEN** 有「Nginx 監控」按鈕，本機列的通知開關可切換。

### Requirement: 受限帳號的負載均衡頁不顯示監控設定按鈕

Vue upstream 頁 MUST 只在節點旗標（`pageData.superAdmin`）與本機角色都是超管時，才顯示開啟監控設定的按鈕；超管照常顯示且可開啟。upstream 的 `pageData` 照舊回傳布林欄位 `superAdmin`。

#### Scenario: 受限帳號開啟負載均衡頁

- **WHEN** 受限帳號登入，開啟 `/adminPage/upstream`
- **THEN** 頁面沒有監控設定按鈕；`pageData` 的 `superAdmin` 為 false。

#### Scenario: 超管開啟監控設定

- **WHEN** 超管登入，開啟 `/adminPage/upstream`
- **THEN** 有監控設定按鈕，按下後對話框顯示目前的信箱；`pageData` 的 `superAdmin` 為 true。

#### Scenario: 節點旗標是超管、本機角色不是

- **WHEN** `pageData.superAdmin` 為 true、本機角色為 false
- **THEN** 沒有監控設定按鈕。

### Requirement: 遠端驗證碼依請求識別碼區分

節點的 `getRemoteCode` MUST 在收到合法 `codeId`（32 個小寫十六進位字元）時把答案存在記憶體、以 `codeId` 為鍵，不寫 setting `remoteCode`；`getAuth`（`remote=1`）與 `getCredit` 收到合法 `codeId` 時只比對該筆，查不到就回 `loginStr.backError1`，不退回 setting。

#### Scenario: 兩組識別碼分別讀圖

- **WHEN** A、B 代表兩個不同的合法識別碼（各為 32 個小寫十六進位字元），以 `codeId=A` 與 `codeId=B` 各讀一次驗證碼（答案分別為 a、b），以 `codeId=A`、`code=a` 呼叫 `getCredit`（帳密正確）
- **THEN** 成功取得 `creditKey`；setting `remoteCode` 沒有被寫入。

#### Scenario: 無識別碼的讀圖不干擾既有答案

- **WHEN** 以 `codeId=A` 讀驗證碼後，另有人不帶 `codeId` 讀驗證碼，以 `codeId=A` 與 A 的答案呼叫 `getAuth`
- **THEN** 成功（不受後者影響）。

#### Scenario: 未知識別碼不得比對全域答案

- **WHEN** 以從未用來讀驗證碼的合法 `codeId` 與 setting `remoteCode` 現有的值呼叫 `getCredit`
- **THEN** 回 `loginStr.backError1`。

### Requirement: 遠端驗證碼暫存有期限與上限

暫存的答案 MUST 存活 5 分鐘，最多 1000 筆，超過時先丟最舊的；用過（`getCredit` 結束，或 `getAuth` 失敗）即銷毀。

#### Scenario: 答案過期

- **WHEN** 存入一筆並把時鐘往後撥 5 分鐘又 1 秒，以該 `codeId` 比對
- **THEN** 查不到。

#### Scenario: 超過容量時淘汰最舊答案

- **WHEN** 連續存入 1001 筆，查第 1 筆
- **THEN** 查不到；查第 1001 筆時查得到。

#### Scenario: 同一答案不能重複取用憑證

- **WHEN** 以 `codeId=A` 成功完成 `getCredit`，再以同一組 `codeId` 與答案呼叫 `getCredit`
- **THEN** 回 `loginStr.backError1`。

### Requirement: 主控端為每次讀圖產生識別碼並轉送

`remote/src` MUST 每次代讀都產生新的 `codeId`、存在目前 session，向節點讀圖的網址查詢字串只有 `codeId=<識別碼>`；之後同一 session 的 `getAuth`、`addOver` 向節點送出的表單帶同一個 `codeId`。

#### Scenario: 讀圖時替換原查詢字串

- **WHEN** 登入後請求 `remote/src?url=<stub 節點的 getRemoteCode?t=123>`
- **THEN** stub 收到的請求查詢字串為 `codeId=<32 個十六進位字元>`，不含 `t`。

#### Scenario: 兩步驗證與登記沿用讀圖識別碼

- **WHEN** 接著以同一 session 呼叫 `getAuth`、`addOver`
- **THEN** stub 的 `/adminPage/login/getAuth` 與 `/adminPage/login/getCredit` 收到的表單 `codeId` 與讀圖時相同。

#### Scenario: 再次讀圖更新識別碼

- **WHEN** 連續請求兩次 `remote/src`
- **THEN** stub 兩次收到的 `codeId` 不同，之後 `getAuth` 帶的是第二次的值。

### Requirement: 既有遠端密碼於升級後清空

啟動時 setting `remotePassCleared20261216` 不是 `1`，系統 MUST 把 `remote` 表所有列的 `pass` 改成空字串並把 flag 設為 `1`；其他欄位不變；flag 已是 `1` 時不執行。

#### Scenario: 首次啟動清空密碼並保留憑證

- **WHEN** `remote` 表有一列 `pass=secret`、`creditKey=k1`，flag 不存在，啟動
- **THEN** 該列 `pass` 為空字串、`creditKey` 仍為 `k1`，flag 為 `1`。

#### Scenario: 已清理後再次啟動

- **WHEN** flag 為 `1`，手動把某列 `pass` 寫成 `x`，再啟動
- **THEN** 該列 `pass` 仍為 `x`（證明閘門只看 flag）。

### Requirement: 新增節點選 http 時顯示提醒

Vue remote 頁的新增／編輯節點表單，協定為 `http` 時 MUST 在協定欄位下方顯示 `remoteStr.httpWarn`，為 `https` 時不顯示；三種語系都有文字，英文語系沒有中文。

#### Scenario: 切換協定時更新提醒

- **WHEN** 超管開啟新增節點表單，協定選 `http`
- **THEN** 看得到提醒文字；改選 `https`，提醒文字消失。

#### Scenario: 英文介面顯示 HTTP 提醒

- **WHEN** 切到英文語系後重開表單、協定選 `http`
- **THEN** 顯示 `HTTP is not encrypted: the account, password and credential are sent in a recoverable form. Use HTTPS if possible.`

### Requirement: 同步資料端點限超管

`/adminPage/remote/getAsycPack` 與 `setAsycPack` MUST 限超管使用（以 session 帳號或 `creditKey` 對應的帳號判斷，`asyc` 直接呼叫時依目前 session 帳號判斷）。非超管呼叫 `getAsycPack` 得到 `success:false`、`msg` 為 `remoteStr.noPermission` 的 JSON，不含任何同步資料；呼叫 `setAsycPack` 得到同樣的錯誤，資料庫與檔案都不變。

#### Scenario: 受限帳號無法讀取同步資料

- **WHEN** 受限帳號登入，POST `getAsycPack`（`asycData=cert,password`）
- **THEN** 回應 `success` 為 false、`msg` 為 `remoteStr.noPermission`，回應內容不含 `pemStr`、`keyStr`、`pathStr`。

#### Scenario: 受限帳號無法覆寫同步資料

- **WHEN** 受限帳號登入，本機有 1 筆 upstream，POST `setAsycPack`（pack 內 upstream 清單為空）
- **THEN** 回 `remoteStr.noPermission`，本機 upstream 仍是 1 筆。

#### Scenario: 受限帳號僅帶憑證讀取

- **WHEN** 以受限帳號的 `creditKey`（不帶 session）POST `getAsycPack`
- **THEN** 同樣被拒。

#### Scenario: 超管以憑證讀取

- **WHEN** 以超管的 `creditKey` POST `getAsycPack`
- **THEN** 回傳有效的同步資料（與修改前相同）。

#### Scenario: 來源節點拒絕同步

- **WHEN** 節點 A 的 stub 對 `getAsycPack` 回 `{"success":false,"msg":"…"}`（模擬 A 是用受限帳號登記的），超管在主控端 `asyc`（`fromId=A`、`remoteId=local`）
- **THEN** 回 `remoteStr.asycFail`，本機資料不變。

### Requirement: 同步以本機為來源或目的時限超管

`asyc` 的來源是本機，或目的含 `local`／`本地` 時，系統 MUST 限超管執行；非超管得到 `remoteStr.noPermission`，不呼叫任何節點、不寫本機。受限帳號在自己群組的遠端節點之間同步照舊。

#### Scenario: 受限帳號從本機同步到遠端

- **WHEN** 受限帳號、群組內有節點 A，`asyc`（`fromId=local`、`remoteId=A`、`asycData=basic`）
- **THEN** 回 `remoteStr.noPermission`，A 沒有收到任何請求。

#### Scenario: 受限帳號從遠端同步到本機

- **WHEN** 同一帳號，`asyc`（`fromId=A`、`remoteId=local`）
- **THEN** 回 `remoteStr.noPermission`，本機資料不變，A 沒有收到 `getAsycPack`。

#### Scenario: 受限帳號在群組內同步

- **WHEN** 同一帳號、群組內有 A、B（都以超管帳號登記），`asyc`（`fromId=A`、`remoteId=B`）
- **THEN** 成功，B 收到 `setAsycPack`。

#### Scenario: 超管執行本機同步

- **WHEN** 超管，`asyc`（`fromId=local`、`remoteId=local`）
- **THEN** 成功（與修改前相同）。

### Requirement: Nginx 監控設定限超管

`nginxStatus` 與 `nginxOver` MUST 限超管使用，非超管得到 `remoteStr.noPermission`，讀不到信箱、setting 不變。

#### Scenario: 受限帳號讀取 Nginx 設定

- **WHEN** setting `mail=a@b.c`，受限帳號，POST `nginxStatus`
- **THEN** 回 `remoteStr.noPermission`，回應不含 `a@b.c`。

#### Scenario: 受限帳號修改 Nginx 設定

- **WHEN** 受限帳號，POST `nginxOver`（`mail=x@y.z`、`nginxMonitor=true`）
- **THEN** 回 `remoteStr.noPermission`，setting `mail` 仍為 `a@b.c`。

#### Scenario: 超管讀取 Nginx 設定

- **WHEN** 超管，POST `nginxStatus`
- **THEN** `obj.mail` 為 `a@b.c`。

### Requirement: Nginx 監控設定檢查信箱與開關值

`nginxOver` 的 `nginxMonitor` MUST 只收 `true`、`false`；`mail` 可為空，但 `nginxMonitor=true` 時不可為空；`mail` 非空時以 `,` 或 `;` 分隔的每一段去空白後須符合 `^[^@\s]+@[^@\s]+$` 且不得有空段。不符時不寫任何 setting。

#### Scenario: 拒絕無效信箱

- **WHEN** 超管，`nginxOver`（`mail=abc`、`nginxMonitor=true`）
- **THEN** 回 `remoteStr.emailTips`，setting 不變。

#### Scenario: 接受逗號分隔的信箱

- **WHEN** 超管，`nginxOver`（`mail=a@b.c, d@e.f`、`nginxMonitor=true`）
- **THEN** 成功，setting `mail` 為送出的值。

#### Scenario: 拒絕空白分段

- **WHEN** 超管，`nginxOver`（`mail=a@b.c,,d@e.f`、`nginxMonitor=true`）
- **THEN** 回 `remoteStr.emailTips`。

#### Scenario: 空信箱只允許關閉 Nginx 監控

- **WHEN** 超管，`nginxOver`（`mail=`、`nginxMonitor=true`）
- **THEN** 回 `remoteStr.emailTips`。改送（`mail=`、`nginxMonitor=false`）時成功。

#### Scenario: 拒絕無效的 Nginx 監控開關值

- **WHEN** 超管，`nginxOver`（`mail=a@b.c`、`nginxMonitor=yes`）
- **THEN** 回 `remoteStr.notFill`，setting 不變。

### Requirement: 負載均衡監控設定限超管

`/adminPage/upstream/upstreamStatus` 與 `upstreamOver` MUST 限超管使用，非超管讀不到信箱、setting 不變；由過濾器在轉發前擋下，回 `status` `"401"`，`msg` 是 `loginStr.notPermission`。

#### Scenario: 受限帳號讀取負載均衡設定

- **WHEN** setting `mail=a@b.c`，受限帳號，POST `upstreamStatus`
- **THEN** 回 `loginStr.notPermission`，回應不含 `a@b.c`。

#### Scenario: 受限帳號修改負載均衡設定

- **WHEN** 受限帳號，POST `upstreamOver`（`mail=x@y.z`、`upstreamMonitor=true`）
- **THEN** 回 `loginStr.notPermission`，setting `mail` 仍為 `a@b.c`、`upstreamMonitor` 不變。

#### Scenario: 超管讀取負載均衡設定

- **WHEN** 超管，POST `upstreamStatus`
- **THEN** `obj.mail` 為 `a@b.c`。

#### Scenario: 本機模式被拒的狀態碼

- **WHEN** 本機模式，受限帳號 POST `upstreamStatus`、`upstreamOver`
- **THEN** `status` 都是 `"401"`。

#### Scenario: 遠端模式在轉發前被拒

- **WHEN** 遠端模式、session 是受限帳號、節點憑證屬超管，POST `upstreamStatus`、`upstreamOver`
- **THEN** 都是 HTTP 200、`{success:false, status:"401", msg:<loginStr.notPermission>}`，對節點 0 次。

### Requirement: 負載均衡監控設定檢查信箱與開關值

`upstreamOver` 的 `upstreamMonitor` MUST 只收 `true`、`false`；`mail` 的規則與 `nginxOver` 相同（可為空，但 `upstreamMonitor=true` 時不可為空；以 `,` 或 `;` 分隔的每一段去空白後須符合 `^[^@\s]+@[^@\s]+$` 且不得有空段）。不符時不寫任何 setting、不重設監控狀態；通過且 `upstreamMonitor=true` 時照舊重設監控狀態。

#### Scenario: 拒絕無效的負載均衡通知信箱

- **WHEN** 超管，`upstreamOver`（`mail=abc`、`upstreamMonitor=true`）
- **THEN** 回 `remoteStr.emailTips`，setting 不變。

#### Scenario: 接受分號分隔的信箱

- **WHEN** 超管，`upstreamOver`（`mail=a@b.c;d@e.f`、`upstreamMonitor=true`）
- **THEN** 成功，setting `mail` 為送出的值、`upstreamMonitor` 為 `true`。

#### Scenario: 空信箱只允許關閉負載均衡監控

- **WHEN** 超管，`upstreamOver`（`mail=`、`upstreamMonitor=true`）
- **THEN** 回 `remoteStr.emailTips`。改送（`mail=`、`upstreamMonitor=false`）時成功。

#### Scenario: 拒絕無效的負載均衡監控開關值

- **WHEN** 超管，`upstreamOver`（`mail=a@b.c`、`upstreamMonitor=on`）
- **THEN** 回 `remoteStr.notFill`，setting 不變。

### Requirement: 本機郵件通知開關限超管

`setMonitor` 的 `id=local` MUST 限超管使用，非超管得到 `remoteStr.noPermission`、setting `monitorLocal` 不變；遠端節點的開關照舊依 `canAccess`。

#### Scenario: 受限帳號開啟本機通知

- **WHEN** `monitorLocal=0`，受限帳號，`setMonitor`（`id=local`、`monitor=1`）
- **THEN** 回 `remoteStr.noPermission`，`monitorLocal` 仍為 `0`。

#### Scenario: 受限帳號開啟群組內節點通知

- **WHEN** 受限帳號，`setMonitor`（`id=<自己群組的節點>`、`monitor=1`）
- **THEN** 成功。

#### Scenario: 超管開啟本機通知

- **WHEN** 超管，`setMonitor`（`id=local`、`monitor=1`）
- **THEN** 成功，`monitorLocal` 為 `1`。

### Requirement: 兩步驗證查詢需節點權限

`getAuth` MUST 套用 `addOver` 既有的那套權限檢查（帶 `id` 時原節點要可存取；表單的 `parentId` 要可存取），檢查未通過就回 `remoteStr.noPermission` 且不對外連線；`addOver` 的檢查不變。

#### Scenario: 受限帳號未指定群組

- **WHEN** 受限帳號，`getAuth`（`ip`、`port` 指向 stub，`parentId` 空）
- **THEN** 回 `remoteStr.noPermission`，stub 沒有收到請求。

#### Scenario: 指定未指派的群組

- **WHEN** 受限帳號，`getAuth`（`parentId=<未指派的群組>`）
- **THEN** 回 `remoteStr.noPermission`，stub 沒有收到請求。

#### Scenario: 指定已指派的群組

- **WHEN** 受限帳號，`getAuth`（`parentId=<被指派的群組>`）
- **THEN** stub 收到 `/adminPage/login/getAuth`。

#### Scenario: 原節點不在可存取的群組內

- **WHEN** 受限帳號，`getAuth`（`id=<別的群組的節點>`、`parentId=<被指派的群組>`）
- **THEN** 回 `remoteStr.noPermission`。

#### Scenario: 超管未指定群組

- **WHEN** 超管，`getAuth`（`parentId` 空）
- **THEN** stub 收到請求（與修改前相同）。

### Requirement: 切換節點前檢查在線與版本

`change` 切到遠端節點前，後端 MUST 以 1 秒逾時探測該節點的版本；探測失敗回 `remoteStr.changeOffline`，版本字串與本機不完全相同時回 `remoteStr.changeVersionDiff`（帶兩邊版本），兩者都不改 session。切回本機（`id` 找不到節點）不探測、照舊成功。

#### Scenario: 節點離線

- **WHEN** 節點 A 的 stub 已關閉，目前在本機，`change`（`id=A`）
- **THEN** 回 `remoteStr.changeOffline`，`shell/bootstrap` 的 `node.kind` 仍為 `local`。

#### Scenario: 節點版本不同

- **WHEN** A 的 stub 回 `version=0.0.1`，本機版號為 `pom.xml` 的 project version，`change`（`id=A`）
- **THEN** `success:false`，`msg` 含 `0.0.1` 與本機版號，session 仍在本機。

#### Scenario: 節點版本相同

- **WHEN** A 的 stub 回的版本與本機相同，`change`（`id=A`）
- **THEN** 成功，session 切到 A。

#### Scenario: 從離線節點切回本機

- **WHEN** 目前在 A，A 的 stub 已關閉，`change`（`id=local`）
- **THEN** 成功切回本機。

### Requirement: 群組樹只含帳號被指派的子群組

`getGroupTree` 與 `getCmdRemote` MUST 對受限帳號只列被指派的群組；未被指派的子群組與其下的節點都不出現。超管看到的樹不變。

#### Scenario: 群組樹排除未指派子群組

- **WHEN** 群組 P 有子群組 C1、C2，C2 下有節點 N；受限帳號只被指派 P、C1，`getGroupTree`
- **THEN** P 的 children 只有 C1，整份回應不含 C2 的名稱。

#### Scenario: 指令清單排除未指派子群組與節點

- **WHEN** 同一帳號，`getCmdRemote`
- **THEN** 回應不含 C2 的名稱與 N 的 id。

#### Scenario: 超管看到完整子群組

- **WHEN** 超管，`getGroupTree`
- **THEN** P 的 children 為 C1、C2。

### Requirement: 遠端密碼不寫入資料庫

`addOver` 成功後，資料庫該節點的 `pass` MUST 為空字串（新增與編輯都一樣）；向節點取 `creditKey` 仍使用表單送來的密碼。

#### Scenario: 新增節點取得憑證後清空密碼

- **WHEN** `addOver`（`pass=secret`，stub 回可用的 `creditKey`）成功
- **THEN** 資料庫該列 `pass` 為空字串、`creditKey` 為 stub 回的值；stub 的 `getCredit` 收到的 `pass` 解碼後為 `secret`。

#### Scenario: 編輯節點後密碼仍為空

- **WHEN** 對既有節點再 `addOver`（`pass=secret2`）
- **THEN** 該列 `pass` 仍為空字串。

### Requirement: 節點間呼叫的 creditKey 以 POST 內容傳送

主控端對節點的 `remote/version`（列表探測、同步前探測、排程監控、切換前探測）、`remote/readContent`、`remote/setAsycPack`、`conf/*`（批次指令） MUST 一律用 POST，`creditKey`（與 `setAsycPack` 的 `adminName`）放表單內容，網址沒有查詢字串；回應的處理不變。

#### Scenario: 列表探測節點版本

- **WHEN** 登記一個 stub 節點（`creditKey=k1`），呼叫 `allTable`
- **THEN** stub 收到 `POST /adminPage/remote/version`，網址不含 `?`，表單 `creditKey=k1`；回應中該節點 `status=1`。

#### Scenario: 讀取遠端內容

- **WHEN** `content`（該節點）
- **THEN** stub 收到 `POST /adminPage/remote/readContent`，網址不含 `creditKey`，表單含 `creditKey`；回應 `obj` 為 stub 回的文字。

#### Scenario: 批次執行設定檢查

- **WHEN** `cmdOver`（該節點、`cmd=check`）
- **THEN** stub 收到 `POST /adminPage/conf/checkBase`，網址不含 `creditKey`，表單含 `creditKey`。

#### Scenario: 同步前探測與傳送同步資料

- **WHEN** `asyc`（`fromId=local`、`remoteId=<該節點>`，超管）
- **THEN** stub 收到的 `version` 與 `setAsycPack` 都是 POST、網址不含 `creditKey` 與 `adminName`，`setAsycPack` 的表單有 `creditKey`、`adminName`、`json`。

#### Scenario: 排程探測節點版本

- **WHEN** 該節點 `monitor=1`、Nginx 監控開啟，排程 `nginxTasks` 執行一次
- **THEN** stub 收到 `POST /adminPage/remote/version`，網址不含 `creditKey`。

### Requirement: 不帶識別碼的遠端驗證碼流程照舊

`getRemoteCode`、`getAuth`（`remote=1`）、`getCredit` 沒帶 `codeId`（或格式不符）時，系統 MUST 維持原行為，答案寫 setting `remoteCode`、比對 setting、同樣的銷毀時機。

#### Scenario: 未帶識別碼時讀圖並取得憑證

- **WHEN** 不帶 `codeId` 讀驗證碼
- **THEN** setting `remoteCode` 為該答案，不帶 `codeId` 以該答案與正確帳密呼叫 `getCredit` 後成功，setting `remoteCode` 被移除。

#### Scenario: 識別碼格式不符時讀圖

- **WHEN** `codeId=xyz`（格式不符）讀驗證碼
- **THEN** 視同沒帶，答案寫入 setting `remoteCode`。

### Requirement: 超管的遠端流程不受影響

既有的 `RemoteControllerTest`、`RemoteControllerAsycTest`、`RemoteControllerSrcTest` 與 E-547 群組新增的 remote 測試，除了為 `change` 提供可用的版本探測外不改斷言，測試 MUST 全部通過；既有 E2E 除了 stub 的 `version` 回當前版號並接受 POST 外不改斷言，全部通過；唯一的例外是「受限帳號看得到 Nginx 監控按鈕並可開啟監控對話框」這類斷言，改驗新狀態（受限帳號沒有該按鈕；原本經對話框驗的受限帳號情境改成直接呼叫同一個 API 驗證相同的後端訊息），超管的斷言不動。

#### Scenario: 執行 Maven 測試

- **WHEN** 在 E-595 分支執行 `mvn test`
- **THEN** 失敗數 0。

#### Scenario: 執行兩套 E2E 測試

- **WHEN** 在 E-595 分支執行 `npm run test:fast` 與 `npm run test:pg`
- **THEN** 失敗數 0。

### Requirement: 節點可換新 creditKey

`POST /adminPage/login/renewCredit`（表單 `creditKey`）MUST 以有效的 key 換一把有效 7 天的新 key，舊 key 在 2 小時後失效；2 小時內再用同一把舊 key 換新，MUST 回同一把新 key。無效的 key、非 POST、查詢字串帶 `creditKey` 都 MUST 回 `success=false`、`msg` 為 `loginStr.creditInvalid`，不新增也不修改任何 key。

#### Scenario: 以有效的 key 換新

- **WHEN** 帳號 A 有有效 key `k1`，POST `renewCredit`（`creditKey=k1`）
- **THEN** 回 `success=true`、`obj.creditKey=k2`（`k2≠k1`）；用 `k2` POST `/adminPage/remote/version` 回版本 JSON。

#### Scenario: 寬限內重複換新

- **WHEN** `k1` 已換成 `k2`，1 小時後再 POST `renewCredit`（`creditKey=k1`）
- **THEN** 回 `k2`，`Credit` 筆數不變。

#### Scenario: 寬限過後舊 key 失效

- **WHEN** `k1` 已換成 `k2`，2 小時後用 `k1` POST `/adminPage/remote/version`
- **THEN** 不回版本 JSON（被導向登入頁）；用 `k2` 仍回版本 JSON。

#### Scenario: 無效的 key 不能換新

- **WHEN** `k9` 不存在或已過期，POST `renewCredit`（`creditKey=k9`）
- **THEN** `success=false`、`msg` 為 `loginStr.creditInvalid`；`Credit` 筆數不變。

#### Scenario: 非 POST 或 key 放在查詢字串

- **WHEN** `k1` 有效，GET `renewCredit?creditKey=k1`，或 POST `renewCredit?creditKey=k1`
- **THEN** `success=false`；`k1` 照舊有效、沒有新 key。

### Requirement: 主控端每天換新節點的 creditKey

主控端 MUST 每小時檢查一次，對 `creditRenewTime` 為空或已滿 24 小時的伺服器節點 POST 節點的 `renewCredit`（表單 `creditKey`、網址沒有查詢字串、逾時 3 秒、不跟隨轉址）。成功才換掉資料庫裡的 key；404 或 `success=false` 時保留原 key、24 小時後再試；其他失敗保留原 key、下一個小時再試。

#### Scenario: 換新成功

- **WHEN** 節點 `creditKey=k1`、`creditRenewTime` 為空，stub 回新 key `k2`，執行換新
- **THEN** 資料庫 `creditKey=k2`、`creditRenewTime` 為執行時間；stub 收到 `POST /adminPage/login/renewCredit`，網址不含 `?`，表單 `creditKey=k1`。

#### Scenario: 節點沒有換新端點

- **WHEN** stub 回 404，執行換新，1 小時後再執行一次
- **THEN** `creditKey` 仍為 `k1`，`creditRenewTime` 為第一次的執行時間；第二次執行時 stub 收到 0 個請求。

#### Scenario: 節點拒絕換新

- **WHEN** stub 回 200 且 `success=false`，執行換新
- **THEN** `creditKey` 仍為 `k1`，`creditRenewTime` 為執行時間。

#### Scenario: 其他失敗不改資料

- **WHEN** stub 回 500、302 或延遲 5 秒，執行換新
- **THEN** `creditKey` 仍為 `k1`、`creditRenewTime` 不變，不丟例外；302 的轉址目標收到 0 個請求。

#### Scenario: 滿 24 小時才換新

- **WHEN** `creditRenewTime` 分別為 23 小時 59 分前與 24 小時前，執行換新
- **THEN** 前者 stub 收到 0 個請求，後者收到 1 個。

#### Scenario: 一個節點失敗不影響其他節點

- **WHEN** 兩個節點，一個 stub 關閉、一個回 `k2`，執行換新
- **THEN** 回 `k2` 的那個更新，另一個不變。

#### Scenario: 沒有 key 的節點不送請求

- **WHEN** 節點的 `creditKey` 為空，執行換新
- **THEN** 沒有對它送任何請求。

#### Scenario: 以啟動參數關閉換新

- **WHEN** 以 `--project.skipCreditRenew=true` 啟動、節點 `creditRenewTime` 為空，執行每小時任務
- **THEN** stub 收到 0 個請求，`creditKey`、`creditRenewTime` 不變。

### Requirement: 轉發使用資料庫裡最新的 creditKey

主控端切到節點後轉發請求（含上傳），送出的 `creditKey` MUST 是資料庫裡該節點目前的值；資料庫已沒有該節點時 MUST 不轉發，session 改回本機。

#### Scenario: 切換後 key 換新

- **WHEN** 超管切到 stub 節點（當時 `creditKey=k1`），資料庫裡該節點換成 `k2`（換新或編輯節點），同一 session 送一個會轉發的請求
- **THEN** stub 收到的表單 `creditKey=k2`。

#### Scenario: 切換後節點被刪除

- **WHEN** 切到 stub 節點後，該節點從資料庫刪除（另一個 session 刪的），同一 session 送一個會轉發的請求
- **THEN** stub 收到 0 個請求，回應導向 `/adminPage/login/noServer`，之後 session 是本機。

### Requirement: 帳號異動時作廢它的 creditKey

刪除帳號、改密碼、改帳號類型時，該帳號的全部 key MUST 立即失效；`findPass` 重設密碼時全部 key MUST 失效；其他帳號的 key 不受影響。只改兩步驗證、名稱、群組，或登入時的雜湊升級，都 MUST 不作廢。

#### Scenario: 刪除帳號

- **WHEN** 帳號 A、B 各有有效 key，超管刪除 A
- **THEN** A 的 key POST `/adminPage/remote/version` 不回版本 JSON；B 的 key 仍回。

#### Scenario: 改密碼與只關閉兩步驗證

- **WHEN** A 有有效 key，超管改 A 的密碼；另一情況是超管只關閉 A 的兩步驗證（`pass` 為空）
- **THEN** 改密碼後 A 的 key 失效；只關閉兩步驗證時 A 的 key 仍有效。

#### Scenario: 改帳號類型與只改名稱或群組

- **WHEN** A 是受限帳號（`type=1`）且有有效 key，超管把 A 改成超管；另一情況是只改 A 的名稱或群組
- **THEN** 改成超管後 A 的 key 失效；只改名稱或群組時仍有效。

#### Scenario: 刪除自己被擋下

- **WHEN** 超管刪除自己被擋下（`adminStr.cannotDelSelf`）
- **THEN** 自己的 key 仍有效。

#### Scenario: 以 findPass 重設密碼

- **WHEN** 以 `findPass` 啟動
- **THEN** 程序結束後 `Credit` 沒有任何資料。

### Requirement: 升級時既有 creditKey 給 7 天

啟動時，沒有到期時間的既有 key MUST 補成「啟動時間＋7 天」；已有到期時間的不變；再次啟動 MUST 不延長。

#### Scenario: 升級後第一次啟動

- **WHEN** 升級前資料庫有 `k0`（沒有到期時間），新版啟動
- **THEN** `k0` 的到期時間為啟動時間＋7 天，`k0` 可以通過驗證。

#### Scenario: 再次啟動

- **WHEN** 已補過期限，再啟動一次
- **THEN** `k0` 的到期時間不變。

### Requirement: 過期的 creditKey 定期清除

系統 MUST 每天清除一次已過期的 key；未過期的保留。

#### Scenario: 執行每日清除

- **WHEN** 資料庫有一把已過期、一把未過期的 key，執行清除
- **THEN** 只剩未過期的那把。

### Requirement: creditKey 只在期限內、帳號存在時通過驗證

key MUST 存在、未過期，而且核發它的帳號仍存在，才算有效；`AppFilter` 的登入判斷、CSRF 豁免與 `getAdmin()` 都用這個判斷。舊行為：只要 key 存在就當作已登入，帳號刪除後仍通過，`getAdmin()` 回 null。

#### Scenario: key 已過期

- **WHEN** 帳號 A 的 key 已過期，不帶 session POST `/adminPage/remote/version`（表單 `creditKey`）
- **THEN** 不回版本 JSON（被導向登入頁）。

#### Scenario: 核發的帳號已不存在

- **WHEN** 資料庫裡留著帳號已不存在的 key，不帶 session POST `/adminPage/remote/version`（表單 `creditKey`）
- **THEN** 不回版本 JSON。

#### Scenario: key 未過期

- **WHEN** 帳號 A 的 key 未過期，不帶 session POST `/adminPage/remote/version`（表單 `creditKey`）
- **THEN** 回版本 JSON。

### Requirement: getCredit 發出的 creditKey 有效 7 天

`getCredit` 檢查與回應格式不變，任何帳號（含受限帳號）照舊可以取得，但發出的 key MUST 有效 7 天；節點上的權限照舊跟著核發的帳號走。舊行為：發出的 key 永久有效。

#### Scenario: 受限帳號取得 key

- **WHEN** 受限帳號以正確的驗證碼、帳號密碼呼叫 `getCredit`
- **THEN** 回 `success=true` 與 `creditKey`；資料庫該筆到期時間為核發時間＋7 天。

#### Scenario: 受限帳號的 key 權限照舊

- **WHEN** 用受限帳號的 key POST `/adminPage/remote/setAsycPack`
- **THEN** 回 `remoteStr.noPermission`。

#### Scenario: 核發 7 天後失效

- **WHEN** 核發 7 天後，用這把 key POST `/adminPage/remote/version`
- **THEN** 不回版本 JSON。

### Requirement: 批次指令以本機為目標時限超管

`remote/cmdOver` 的 `remoteId` 含 `local` 時，非超管 MUST 得到 `remoteStr.noPermission`，整個請求不執行；受限帳號對自己群組的節點照舊。舊值：任何登入帳號都能對本機下批次指令。原因：只擋本機，受限帳號仍能管理自己群組的節點。遷移方式：對本機的批次指令改由超管執行；主控端以節點的受限帳號登記時，請改用節點的超管帳號重新登記。

#### Scenario: 受限帳號的群組裡有 stub 節點 A，POST `remote/cmdOver`（`remoteId` 為 A 與 `local`、`cmd=check`）

- **WHEN** 受限帳號的群組裡有 stub 節點 A，POST `remote/cmdOver`（`remoteId` 為 A 與 `local`、`cmd=check`）
- **THEN** 回 `remoteStr.noPermission`，A 收到 0 個請求，本機沒有執行校驗。

#### Scenario: 受限帳號的群組裡有 stub 節點 A，受限帳號只選 A，POST `remote/cmdOver`（`cmd=check`）

- **WHEN** 受限帳號的群組裡有 stub 節點 A，受限帳號只選 A，POST `remote/cmdOver`（`cmd=check`）
- **THEN** 照舊成功，A 收到 `POST /adminPage/conf/checkBase`。

#### Scenario: 受限帳號送 `remoteId=local`、`cmd=update`

- **WHEN** 受限帳號送 `remoteId=local`、`cmd=update`
- **THEN** 照舊回 `remoteStr.cmdInvalid`。

#### Scenario: 受限帳號的群組裡有 stub 節點 A，超管選 A 與 `local`，POST `remote/cmdOver`（`cmd=check`）

- **WHEN** 受限帳號的群組裡有 stub 節點 A，超管選 A 與 `local`，POST `remote/cmdOver`（`cmd=check`）
- **THEN** 與修改前相同。

#### Scenario: 受限帳號在 Vue 遠端伺服器頁的批次指令視窗勾本機後送出

- **WHEN** 受限帳號在 Vue 遠端伺服器頁的批次指令視窗勾本機後送出
- **THEN** 畫面顯示 `remoteStr.noPermission`，不開結果視窗。

### Requirement: 開啟既有帳號不自動補勾

在 Vue 版 `/adminPage/admin` 編輯既有受限帳號時，對話框裡的遠端權限樹 MUST 只勾選 `admin/detail` 回的 `groupIds`，不替它補勾子群組；不改勾選就送出時，存的群組不變。以下情境的群組樹：P 底下有 C1、C2，C1 底下有 G。

#### Scenario: 開啟只存父群組的帳號

- **WHEN** 受限帳號的 `groupIds` 只有 P，超管開啟編輯
- **THEN** 樹上只有 P 勾選，C1、G、C2 未勾。

#### Scenario: 不改勾選直接送出

- **WHEN** 受限帳號的 `groupIds` 只有 P，超管開啟編輯，不改勾選直接送出
- **THEN** `admin/addOver` 的 `parentId` 只有 P，`admin/detail` 的 `groupIds` 仍只有 P。

#### Scenario: 取消父群組再勾回後送出

- **WHEN** 受限帳號的 `groupIds` 只有 P，超管開啟編輯，取消 P 再勾 P 後送出
- **THEN** `groupIds` 是 P、C1、G、C2。

### Requirement: 勾選群組連帶勾選子孫群組

在 Vue 版 `/adminPage/admin` 新增或編輯受限帳號，於遠端權限樹勾選一個群組時，MUST 同時勾選它底下所有層的子群組，上層與同層的群組不變；送出的 `parentId` 是全部被勾選的群組 id。舊行為：只勾選被點的那一個群組，勾 P 只送出 P。以下情境的群組樹：P 底下有 C1、C2，C1 底下有 G。

#### Scenario: 勾選最上層群組

- **WHEN** 四個群組都未勾，勾 P 後送出
- **THEN** 樹上 P、C1、G、C2 都勾選，`admin/addOver` 的 `parentId` 是這 4 個 id（順序不限），`admin/detail` 的 `groupIds` 是這 4 個。

#### Scenario: 勾選中間層群組

- **WHEN** 四個群組都未勾，勾 C1 後送出
- **THEN** 只有 C1、G 勾選，`parentId` 是 C1、G 兩個 id。

#### Scenario: 勾選沒有子群組的群組

- **WHEN** 四個群組都未勾，勾 C2 後送出
- **THEN** 只有 C2 勾選，`parentId` 只有 C2。

#### Scenario: 只勾父群組的受限帳號看得到子群組的節點

- **WHEN** 節點 N 掛在 C2，超管新增受限帳號只勾 P 後送出，以該帳號 GET `/adminPage/remote/allTable`
- **THEN** `data` 含 N（舊行為：不含 N）。

### Requirement: 取消群組連帶取消子孫群組

在 Vue 版 `/adminPage/admin` 新增或編輯受限帳號，於遠端權限樹取消一個群組時，MUST 同時取消它底下所有層的子群組，上層與同層的群組不變；點勾選框與移除選取框上的標籤都一樣。舊行為：只取消被點的那一個群組。以下情境的群組樹：P 底下有 C1、C2，C1 底下有 G。

#### Scenario: 以勾選框取消中間層群組

- **WHEN** P、C1、G、C2 都勾選，取消 C1 後送出
- **THEN** P、C2 仍勾選，C1、G 未勾，`parentId` 是 P、C2 兩個 id。

#### Scenario: 以標籤移除中間層群組

- **WHEN** 四個群組都勾選，移除選取框上 C1 的標籤後送出
- **THEN** `parentId` 是 P、C2 兩個 id。

#### Scenario: 取消最上層群組

- **WHEN** 四個群組都勾選，取消 P 後送出
- **THEN** 四個都未勾，`parentId` 是空字串。

#### Scenario: 取消後看不到該群組的節點

- **WHEN** 節點 N 掛在 C2，受限帳號的 `groupIds` 是 P、C1、G（取消了 C2），以該帳號 GET `/adminPage/remote/allTable`
- **THEN** `data` 不含 N。

### Requirement: 轉發頁面前比對節點版本

已切到遠端節點時，主控端在轉發後台頁面請求（回 HTML 的頁面網址）之前 MUST 比對節點版本，比對規則與「切換節點前檢查在線與版本」相同；版本不同時 MUST NOT 轉發，改由主控端顯示「節點版本過舊，請先升級」（三語，文字來自主控端）與「切回本機」按鈕，按下後回到本機模式並重新載入同一頁。版本相同時照舊轉發；節點連不上或取不到版本時照「節點連不上」的處理（轉到 noServer），不轉發。這個提示頁不掛 Vue 外框。

#### Scenario: 節點版本變成與主控不同

- **WHEN** 已切到節點 N，之後 N 回報的版本變成與主控不同，開 `/adminPage/server`
- **THEN** N 沒有收到這個頁面請求，畫面顯示「節點版本過舊，請先升級」與切回本機按鈕。

#### Scenario: 按切回本機

- **WHEN** 在這個提示頁按切回本機按鈕
- **THEN** 回到本機模式，`/adminPage/server` 顯示本機的列表。

#### Scenario: CrowdSec 防護頁也先比對

- **WHEN** 已切到節點 N，之後 N 回報的版本變成與主控不同，開 `/adminPage/crowdsecGuard`
- **THEN** N 只收到版本查詢、沒有收到這個頁面請求，畫面顯示「節點版本過舊，請先升級」與切回本機按鈕；按切回本機後回到本機的 `/adminPage/crowdsecGuard`。
