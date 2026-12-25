## ADDED Requirements

### Requirement: 舊版 http 頁的 id 照字面輸出

開啟 `/adminPage/http?legacy=1` 時，參數列、map 區與參數啟用面板輸出的 id MUST 都只當成文字，不產生新的 HTML 元素，也不執行其中的 JS。

#### Scenario: 參數列與啟用面板

- **WHEN** `http` 表有一筆 id 為 `e773a"><img src=x onerror=window.__e773a=1>` 的一般參數，超管開啟舊頁並等頁面載入完成
- **THEN** `window.__e773a` 未定義；頁面沒有 `src="x"` 的 `img`；該列的勾選框、啟用開關與啟用面板項目的 `value` 都等於原 id。

#### Scenario: map 區

- **WHEN** `http` 表有一筆 id 為 `e773m"><img src=x onerror=window.__e773m=1>` 的 map，超管開啟舊頁並等頁面載入完成
- **THEN** `window.__e773m` 未定義；頁面沒有 `src="x"` 的 `img`；該列的 `data-map-id` 與啟用開關的 `value` 都等於原 id。

#### Scenario: 按鈕裡的 JS

- **WHEN** `http` 表有一筆 id 為 `e773q');window.__e773q=1;('` 的一般參數，與一筆 id 為 `e773n');window.__e773n=1;('` 的 map，超管在舊頁依序按參數列的編輯、上移、下移、刪除，以及 map 列的編輯、刪除（刪除的確認框都按取消），每按一次就檢查一次
- **THEN** 每次檢查 `window.__e773q` 與 `window.__e773n` 都未定義。

### Requirement: 舊版 http 頁的操作送出原本的 id

舊版 http 頁的每個操作送出的 id MUST 都與資料庫裡的 id 逐字相同，一般數字 id 與含 HTML 或引號的 id 都一樣。

#### Scenario: 參數列

- **WHEN** 有一筆一般數字 id 與一筆 id 為 `e773q');window.__e773q=1;('` 的參數，超管分別對兩筆按編輯、上移、下移、切換啟用開關，最後按刪除並確認
- **THEN** `http/detail`、`http/setOrder`（上移 `count=-1`、下移 `count=1`）、`http/setEnable`、`http/del` 送出的 `id` 都等於該筆原 id；編輯視窗顯示該筆的名稱與值；刪除後該筆從資料庫消失，其他筆還在。

#### Scenario: map 列

- **WHEN** 有一筆一般數字 id 與一筆 id 為 `e773n');window.__e773n=1;('` 的區塊模式 map，超管分別對兩筆按編輯並關閉編輯器、切換啟用開關，最後按刪除並確認
- **THEN** `http/mapDetail`、`http/setEnable`、`http/del` 送出的 `id` 都等於該筆原 id；編輯器顯示該筆的標題；刪除後該筆從資料庫消失，其他筆還在。

#### Scenario: 啟用面板

- **WHEN** 有一筆 id 為 `e773q');window.__e773q=1;('` 且已啟用的參數，超管開啟參數啟用面板直接存檔
- **THEN** `http/saveEnable` 送出的 `checkedIds` 以逗號切開後含有該筆原 id。
