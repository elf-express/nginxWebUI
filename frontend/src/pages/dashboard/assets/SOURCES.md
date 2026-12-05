# 儀表板地球素材來源（E-381）

本目錄的素材全部隨前端一起打包，執行時不向外部網站載入任何圖磚、貼圖或字型。

## 素材清單

| 檔案 | 用途 | SHA-256 |
|---|---|---|
| `countries-110m.geo.json` | 各國邊界，執行時把有請求的國家塗色後疊在地球上 | `c3fbafffa7b819702746706cf3cce024fc2e2736bb16eff00422532e56111627` |
| `world-equirect.png` | 地球底圖貼圖（2048x1024，等距柱狀投影） | `28e4a212c61fbbc8a1328f9504e2329315fa0d67c34c93d1915e0f62ed8a5e2e` |

本檔（`SOURCES.md`）不列自身雜湊。上表是原始碼中的檔名與雜湊；打包後的檔名會加上內容 hash
（例如 `world-equirect-<hash>.png`），檔案內容不變。

## 來源

- 資料：Natural Earth 1:110m Cultural Vectors，Admin 0 - Countries，版本 5.1.2。
- 下載位址（Natural Earth 官方 GitHub 倉庫 `nvkelso/natural-earth-vector` 的 `v5.1.2` tag）：
  `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_110m_admin_0_countries.geojson`
- 原始檔 SHA-256：`6866c877d39cba9c357620878839b336d569f8c662d3cfab4cb1dbe2d39c977f`（838,726 bytes，177 個 feature）。
- 原始檔座標系為 `urn:ogc:def:crs:OGC:1.3:CRS84`（WGS84 經緯度，經度在前），未做投影轉換。

## 轉換步驟摘要

用一次性 Node.js 腳本處理（腳本不進 repo）：

1. 讀入原始 GeoJSON，每個 feature 只保留 `ISO_A2` 一個屬性與幾何，其餘屬性全部移除。
2. `ISO_A2` 取值規則：
   - 原始 `ISO_A2` 是兩個大寫英文字母時直接使用（171 個）。
   - 否則改用 `ISO_A2_EH`（同樣須為兩個大寫英文字母）。本版用到的有：
     法國 `-99` 改為 `FR`、挪威 `-99` 改為 `NO`、台灣 `CN-TW` 改為 `TW`、科索沃 `-99` 改為 `XK`。
   - 兩者都不是兩碼時記為 `unknown`：北賽普勒斯、索馬利蘭。`unknown` 的邊界不會被塗色。
3. 座標四捨五入到小數 2 位（約 1 公里），刪除四捨五入後連續重複的點，每個環維持閉合；少於 4 點的環丟棄。
4. 輸出為不含空白的 JSON，存成 `countries-110m.geo.json`（169,633 bytes）。
5. 用同一份 `countries-110m.geo.json` 以等距柱狀投影（x = (經度 + 180) / 360 x 寬，y = (90 - 緯度) / 180 x 高）
   繪成 2048x1024 PNG：海洋純色 `#dce8f3`、陸地填色 `#c3ccd6`、國界線 `#f5f8fb` 寬 1px。
   繪圖用 `@napi-rs/canvas` 0.1.65，只裝在 repo 外的暫存目錄，未加入 `frontend/package.json`。
   沒有使用衛星影像或其他來源的圖。

## 授權

| 項目 | 版本 | 授權 | 依據 |
|---|---|---|---|
| Natural Earth 向量資料 | 5.1.2 | Public domain | Natural Earth 使用條款（naturalearthdata.com/about/terms-of-use） |
| Apache ECharts（`echarts`） | 6.1.0 | Apache-2.0 | 套件 `LICENSE`；套件附 `NOTICE`，內容見下 |
| ECharts GL（`echarts-gl`） | 2.1.0 | BSD-3-Clause | 套件內 `LICENSE`（Copyright (c) 2017, Baidu Inc.）；`package.json` 的 license 欄位寫 `MIT`，與 `LICENSE` 不一致，以 `LICENSE` 為準 |
| ZRender（`zrender`） | 6.1.0 | BSD-3-Clause | 套件 `package.json` 與 `LICENSE`（Copyright (c) 2017, Baidu Inc.） |
| ClayGL（`claygl`，echarts-gl 的相依套件） | 1.3.0 | BSD 2-Clause | 套件內 `LICENSE`（Copyright (c) 2014, Yi Shen），只有兩條再散布條件；`package.json` 未填 license 欄位 |

`echarts` 6.1.0 的 `NOTICE` 原文：

```text
Apache ECharts
Copyright 2017-2026 The Apache Software Foundation

This product includes software developed at
The Apache Software Foundation (https://www.apache.org/).
```
