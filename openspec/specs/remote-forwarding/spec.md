# remote-forwarding Specification

## Purpose

記錄主控端在遠端模式下把後台請求轉發給節點之後，節點回應的位元組內容與錯誤狀態碼怎麼原樣帶回瀏覽器，上傳與一般請求都適用。

## Requirements

### Requirement: 轉發原樣帶回節點的回應內容與錯誤狀態碼

主控端在遠端模式轉發時 MUST 把節點回應的位元組原樣帶回；節點狀態碼 400 以上 MUST 用同一個狀態碼回應，小於 400 照舊回 200；上傳與一般請求都一樣。「替身」＝測試裡照設定回應的 HTTP 伺服器；「真節點」＝另外啟動的本服務，前提是超管已登入主控端並切換成功。

#### Scenario: 真節點下載 zip

- **WHEN** 真節點有手動憑證 `r.pem`、`r.key`，經主控端 GET `/adminPage/cert/download` 帶 `id`
- **THEN** 主控端收到 200、打得開的 zip、只有這兩項，名稱與內容和節點的檔、和直連解開的相同（不比整包位元組）。

#### Scenario: 固定位元組

- **WHEN** 替身回 200、`application/octet-stream`、含 `0xFF 0xFE 0x00 0x80`
- **THEN** 主控端收到 200，位元組與長度相同。

#### Scenario: 真節點回 404

- **WHEN** 經主控端對真節點送 `id=no-such-cert`，直連回 404
- **THEN** 主控端收到 404，位元組與直連相同。

#### Scenario: 節點回 500

- **WHEN** 替身回 500 與內容
- **THEN** 主控端收到 500，內容相同。

#### Scenario: 節點回 400

- **WHEN** 替身回 400 與內容
- **THEN** 主控端收到 400，內容相同。

#### Scenario: 節點回 201

- **WHEN** 替身回 201 與 UTF-8 JSON
- **THEN** 主控端收到 200，不是 201；位元組相同。

#### Scenario: 上傳錯誤

- **WHEN** 替身對 `/adminPage/main/upload` 回 500
- **THEN** 上傳後收到 500，內容相同。

#### Scenario: 中文內容

- **WHEN** 替身回 200 與含中文的 UTF-8 JSON
- **THEN** 主控端收到 200，位元組相同，瀏覽器解出的中文不變。

#### Scenario: 回應標頭

- **WHEN** 替身回 200，帶 `Content-Type` 與 `content-disposition`
- **THEN** 兩個標頭相同。

#### Scenario: 節點連不上

- **WHEN** 節點在線時切換成功，之後停掉監聽；同一登入不重新切換，送一個會被轉發的請求、不跟隨導向
- **THEN** 導向 `/adminPage/login/noServer`（離線的節點切不進去，所以照這個先後）。

#### Scenario: 上傳成功

- **WHEN** 真節點；上傳一個檔
- **THEN** 主控端收到 200，JSON 與直連上傳的格式相同，`success` true。
