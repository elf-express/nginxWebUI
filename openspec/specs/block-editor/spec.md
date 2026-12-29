# block-editor Specification

## Purpose

記錄負載均衡（upstream）、stream、http 三頁共用的區塊編輯器的行為，包含每次開啟後焦點所在的欄位，三頁的表現一致。

## Requirements

### Requirement: 區塊編輯器開啟時游標在標題欄

upstream、stream、http 三頁共用的區塊編輯器每次開啟後，焦點 MUST 在標題欄 `#blockHeader`。

#### Scenario: 在負載均衡頁開啟

- **WHEN** 超管在 `/adminPage/upstream` 開啟區塊編輯器，不按任何鍵
- **THEN** `document.activeElement` 的 id 是 `blockHeader`。

#### Scenario: 關閉後在 http 頁再開

- **WHEN** 關閉後在 `/adminPage/http` 的 map 區再開一次，不按任何鍵
- **THEN** `document.activeElement` 的 id 是 `blockHeader`。
