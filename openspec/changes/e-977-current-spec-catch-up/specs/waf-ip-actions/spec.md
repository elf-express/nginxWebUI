## ADDED Requirements

### Requirement: 超管切到節點後也能放行網段

主控端切到節點後轉發 `crowdsecGuard/targets/apply` 時，MUST 以標頭 `X-NWUI-Operator-Super` 帶上主控端 session 帳號是不是超管，判定超管身分時 MUST NOT 採信請求自帶的同名標頭或 `operatorSuperAdmin`。節點沒有 session、以 creditKey 認證時，只有這個標頭是 `true` 且 creditKey 的帳號是超管才算超管。沿用既有略過及寫入失敗規則。其餘條件符合時，超管經節點放行網段 MUST 成功並寫入節點白名單。非超管的網段項 MUST 失敗（`loginStr.notPermission`），不寫入該網段，同批單一 IP 仍按原規則處理。

#### Scenario: 超管經節點放行網段

- **WHEN** 超管切到節點，放行 `198.18.0.0/28` 與 `198.18.1.9`
- **THEN** 兩項都成功，節點白名單有 `CrowdSec FP 198.18.0.0/28`。

#### Scenario: 受限帳號自己帶標頭也不算

- **WHEN** 受限帳號切到節點，放行 `198.18.2.0/28` 與一個 IP，另帶 `operatorSuperAdmin=true` 與標頭 `X-NWUI-Operator-Super: true`
- **THEN** 網段失敗（`loginStr.notPermission`）、IP 成功，白名單沒有 `CrowdSec FP 198.18.2.0/28`；節點收到的標頭是 `false`。

#### Scenario: 直接以 creditKey 呼叫節點沒有標頭

- **WHEN** 不經主控端，以超管帳號的 creditKey 直接呼叫節點的 `targets/apply`，不帶 `X-NWUI-Operator-Super`，放行 `198.18.4.0/28` 與 `198.18.4.9`
- **THEN** 網段失敗、IP 成功。
