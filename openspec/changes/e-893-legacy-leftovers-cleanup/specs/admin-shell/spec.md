## MODIFIED Requirements

### Requirement: 教學圖依語言顯示

Vue 外框的教學對話框 MUST 依目前語言顯示 `/img/help/zh.svg`、`/img/help/zh_TW.svg` 或 `/img/help/en_US.svg`。三份是本機 SVG，內容是四個分支與各項說明，翻成該語言（zh_TW 台灣用語、en_US 沒有 CJK 字），用系統字型、不引用外部資源。

#### Scenario: 繁體中文

- **WHEN** zh_TW 按教學
- **THEN** `img` 的 `src` 為 `/img/help/zh_TW.svg`，`naturalWidth>0`。

#### Scenario: 英文

- **WHEN** 切 en_US 按教學
- **THEN** `src` 為 `/img/help/en_US.svg`；取回的 SVG 沒有 CJK 字，也沒有 `<image`、`@import`、`url(`。
