## ADDED Requirements

### Requirement: 頁面殼的版面與基礎樣式

後台頁的版面與基礎樣式 MUST 由 `css/adminPage/page-shell.css` 提供，頁面殼用 `page-shell`、`page-shell-frame`、`page-shell-body`；計算後的值與拿掉 layui 前相同。

#### Scenario: 17 個頁面殼的版面

- **WHEN** 超管登入、外框正常，開 17 個頁面殼
- **THEN** 每頁 `body.page-shell` 的 `overflow-x` 是 `hidden`；`.page-shell-frame > .page-shell-body` 恰 1 個，`position` 是 `absolute`、`z-index` 是 `900`、`box-sizing` 是 `border-box`；`.page-shell-body` 的 `getBoundingClientRect()` `top`、`left`、`right` 分別等於 `body` 上 `--admin-shell-top`、`--admin-shell-left` 的值與視窗寬減 `--admin-shell-right`；HTML 不含 `layui-layout` 與 `layui-body`

#### Scenario: 20 頁的基礎樣式

- **WHEN** 在 20 個載入 `common.html` 的頁（17 個頁面殼、`/adminPage/login`、`/adminPage/login/noServer`、`/adminPage/log/tail?id=<任意值>`）的 `body` 末端插入 `a`、`ul>li`、`h1`、`p`、`textarea[placeholder]` 探針，量計算後樣式
- **THEN** `body` 的 `font-size` 是 `14px`、`line-height` 是 `normal`、`color` 是 `rgba(0, 0, 0, 0.85)`、`margin` 是 `0px`；`a` 的 `color` 是 `rgb(51, 51, 51)`、`text-decoration-line` 是 `none`；`li` 的 `list-style-type` 是 `none`；`h1` 的 `font-weight` 是 `700`、`margin` 是 `0px`；`p` 的 `margin` 是 `0px`；`textarea` 的 `resize` 是 `none`，placeholder 顏色是 `rgb(187, 187, 187)`；`body` 的 `font-family` 與開工 SHA 量到的字串相同

#### Scenario: 不再請求舊樣式檔

- **WHEN** 開同上 20 頁並記錄所有請求
- **THEN** 網址含 `/lib/layui/` 或 `/css/adminPage/base.css` 的請求 0 次，`/css/adminPage/page-shell.css` 回 200；另以 API request 直接 GET `/css/adminPage/base.css` 得到 HTTP 404（不算進頁面請求）

#### Scenario: 量測按鈕的圖示

- **WHEN** 同上 20 頁，量測按鈕 `#specsnap-fab` 掛上後
- **THEN** 它的唯一子元素是 `svg`，`aria-hidden` 是 `true`，`getBoundingClientRect()` 寬高都是 16、中心與按鈕中心相差不到 1px，`fill` 的計算值是 `rgb(255, 255, 255)`；頁面上 `.layui-icon` 的元素 0 個
