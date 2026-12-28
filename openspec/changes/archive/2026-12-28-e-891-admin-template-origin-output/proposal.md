## Why

`admin-shell` 的「模板照字面輸出網址來源」只以 4 個模板為情境，其餘後台頁面模板輸出網址來源 `ctx` 的寫法不一致，也沒有測試守著。後台頁面模板應該都用同一個寫法，之後新增的模板也要自動納入。

## What Changes

- 規格 `admin-shell` 修改 1 條「模板照字面輸出網址來源」，需求本文不變：
  - 情境「ctx 含引號與角括號」改成涵蓋 `adminPage/` 底下的每一個模板。
  - 新增情境「一般的網址來源照常輸出」與「一般網址下各頁的資源照常載入」。
  - 情境「spaEntry 含雙引號」不變。
- 模板與測試由 `E-892` 修改；本 change 只記錄規格差異。

## Capabilities

### New Capabilities

無

### Modified Capabilities

- `admin-shell`: 「模板照字面輸出網址來源」的情境由固定 4 個模板改成每一個模板，並補上一般網址的情境。

## Impact

- 影響範圍：`src/main/resources/WEB-INF/view/adminPage/` 底下輸出 `ctx` 的模板、`AdminTemplateEscapeTest`、`tests/e2e/132-admin-page-assets.spec.js`。
- 一般網址下各頁的畫面與載入的檔案不變；`AppFilter`、`frontend/`、資料表與語系檔不變。
- Linear：Spec `E-891`，Plan `E-892`。
