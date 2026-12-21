import type { Params } from '../../shared/http'
import { t } from '../../shared/i18n'
import type { CertRow, DnsType, SecretField } from './types'

export const SECRET_FIELDS: readonly SecretField[] = [
  'aliKey', 'aliSecret', 'dpId', 'dpKey', 'tencentSecretId', 'tencentSecretKey', 'cfEmail', 'cfKey', 'cfToken', 'gdKey', 'gdSecret',
  'hwUsername', 'hwPassword', 'hwDomainName', 'awsAccessKeyId', 'awsSecretAccessKey', 'ipv64Token',
]
/** 以密碼框顯示的機密欄位 */
export const PASSWORD_FIELDS: readonly SecretField[] = [
  'aliSecret', 'dpKey', 'tencentSecretKey', 'cfKey', 'cfToken', 'gdSecret', 'hwPassword', 'awsSecretAccessKey', 'ipv64Token',
]
export const HW_PLACEHOLDER = 'hw_xxxxxxxxxxxxxxx_xx'

export type DnsFieldName = SecretField | 'cfAccountId' | 'cfZoneId'

export interface DnsProvider {
  value: DnsType
  /** labelKey 要翻譯；label 同舊頁寫死 */
  labelKey?: string
  label?: string
  fields: readonly { name: DnsFieldName; label: string; required: boolean }[]
}

const required = (name: SecretField, label: string) => ({ name, label, required: true })
const optional = (name: DnsFieldName, label: string) => ({ name, label, required: false })

/** 順序同舊頁下拉選單 */
export const DNS_PROVIDERS: readonly DnsProvider[] = [
  { value: 'ali', labelKey: 'certStr.aliDns', fields: [required('aliKey', 'Ali_Key'), required('aliSecret', 'Ali_Secret')] },
  { value: 'dp', labelKey: 'certStr.dnsPod', fields: [required('dpId', 'DP_Id'), required('dpKey', 'DP_Key')] },
  {
    value: 'tencent', labelKey: 'certStr.tencent',
    fields: [required('tencentSecretId', 'Tencent_SecretId'), required('tencentSecretKey', 'Tencent_SecretKey')],
  },
  { value: 'cf', label: 'Cloudflare Global', fields: [required('cfEmail', 'CF_Email'), required('cfKey', 'CF_Key')] },
  {
    value: 'cfToken', label: 'Cloudflare Token',
    fields: [required('cfToken', 'CF_Token'), optional('cfAccountId', 'CF_Account_ID'), optional('cfZoneId', 'CF_Zone_ID')],
  },
  { value: 'gd', label: 'Godaddy', fields: [required('gdKey', 'GD_Key'), required('gdSecret', 'GD_Secret')] },
  {
    value: 'hw', labelKey: 'certStr.huawei',
    fields: [required('hwUsername', 'HW_Username'), required('hwPassword', 'HW_Password'), required('hwDomainName', 'HW_DomainName')],
  },
  {
    value: 'aws', labelKey: 'certStr.aws',
    fields: [required('awsAccessKeyId', 'aws_access_key_id'), required('awsSecretAccessKey', 'aws_secret_access_key')],
  },
  { value: 'ipv64', label: 'IPv64', fields: [required('ipv64Token', 'IPv64_Token')] },
]

export function providerText(provider: DnsProvider): string {
  return provider.labelKey ? t(provider.labelKey) : provider.label!
}

export interface CertFormState {
  id: string
  cloneFrom: string
  domain: string
  /** 0 申請、1 手動上傳、2 DNS 驗證 */
  type: '0' | '1' | '2'
  encryption: string
  dnsType: DnsType
  secrets: Record<SecretField, string>
  cfAccountId: string
  cfZoneId: string
  /** 票證路徑或選到的完整路徑 */
  pem: string
  key: string
  /** 畫面顯示的檔名或路徑 */
  pemLabel: string
  keyLabel: string
  /** 瀏覽器時區的 `YYYY-MM-DD HH:mm:ss`，送出時才換算成毫秒 */
  makeTime: string
  endTime: string
}

export interface CertFormMeta {
  mode: 'add' | 'edit' | 'clone'
  secretSet: Record<SecretField, boolean>
  lockDomain: boolean
  lockTypeAndEncryption: boolean
}

export interface CertForm {
  state: CertFormState
  meta: CertFormMeta
}

function perSecret<T>(value: (field: SecretField) => T): Record<SecretField, T> {
  return Object.fromEntries(SECRET_FIELDS.map((field) => [field, value(field)])) as Record<SecretField, T>
}

export function emptyCertForm(): CertForm {
  return {
    state: {
      id: '', cloneFrom: '', domain: '', type: '2', encryption: 'RSA', dnsType: 'ali', secrets: perSecret(() => ''),
      cfAccountId: '', cfZoneId: '', pem: '', key: '', pemLabel: '', keyLabel: '', makeTime: '', endTime: '',
    },
    meta: { mode: 'add', secretSet: perSecret(() => false), lockDomain: false, lockTypeAndEncryption: false },
  }
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** 機密欄位一律留空，只帶「是否已設定」旗標；複製由後端依 cloneFrom 帶入原值 */
export function certFormFromDetail(d: CertRow, mode: 'edit' | 'clone'): CertForm {
  const { state, meta } = emptyCertForm()
  state.domain = d.domain ?? ''
  if (d.type != null) state.type = String(d.type) as CertFormState['type']
  state.encryption = d.encryption ?? 'RSA'
  state.dnsType = (d.dnsType ?? 'ali') as DnsType
  state.cfAccountId = d.cfAccountId ?? ''
  state.cfZoneId = d.cfZoneId ?? ''
  meta.mode = mode
  meta.secretSet = perSecret((field) => d[`${field}Set`] === true)
  if (mode === 'clone') {
    state.cloneFrom = d.id
    return { state, meta }
  }
  state.id = d.id
  state.pem = d.pem ?? ''
  state.key = d.key ?? ''
  state.pemLabel = baseName(state.pem)
  state.keyLabel = baseName(state.key)
  state.makeTime = formatCertTime(d.makeTime)
  state.endTime = formatCertTime(d.endTime)
  meta.lockDomain = true
  meta.lockTypeAndEncryption = state.pem !== '' && state.key !== ''
  return { state, meta }
}

export function formatCertTime(ms: number | null | undefined): string {
  if (ms == null) return ''
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

/** 同舊頁 `new Date(<欄位字串>).getTime()`，依瀏覽器時區 */
export function toMillisParam(text: string): string {
  return text === '' ? '' : String(new Date(text).getTime())
}

/** 編輯手動憑證時換了 pem，就清空時間讓後端從新檔讀 */
export function withPem(state: CertFormState, path: string, label: string, meta: CertFormMeta): CertFormState {
  const next = { ...state, pem: path, pemLabel: label }
  return meta.mode === 'edit' && state.type === '1' ? { ...next, makeTime: '', endTime: '' } : next
}

export function withKey(state: CertFormState, path: string, label: string): CertFormState {
  return { ...state, key: path, keyLabel: label }
}

/** 回傳提示的翻譯鍵；可以送出時回 null */
export function validateCertForm(state: CertFormState, meta: CertFormMeta): string | null {
  if (state.domain === '') return 'certStr.error1'
  if (state.type === '0') {
    const fields = DNS_PROVIDERS.find((p) => p.value === state.dnsType)?.fields ?? []
    const missing = fields.some((f) => f.required && state.secrets[f.name as SecretField] === '' && !meta.secretSet[f.name as SecretField])
    if (missing) return 'commonStr.IncompleteEntry'
  }
  if (state.type === '1') {
    if (state.pem === '' || state.key === '') return 'commonStr.IncompleteEntry'
    if (state.pem === state.key) return 'certStr.error5'
  }
  return null
}

/** 同舊頁的 serialize()：隱藏區塊的欄位照送，只有停用的欄位不送。不改 state，失敗後再送的值相同 */
export function certFormParams(state: CertFormState, meta: CertFormMeta): Params {
  return {
    id: state.id,
    cloneFrom: state.cloneFrom,
    ...(!meta.lockDomain && { domain: state.domain }),
    ...(!meta.lockTypeAndEncryption && { type: state.type, encryption: state.encryption }),
    dnsType: state.dnsType,
    ...state.secrets,
    cfAccountId: state.cfAccountId,
    cfZoneId: state.cfZoneId,
    pem: state.pem,
    key: state.key,
    makeTime: toMillisParam(state.makeTime),
    endTime: toMillisParam(state.endTime),
  }
}

/** 申請或 DNS 驗證取得的憑證才有加密方式、申請與續簽 */
export function isAcmeCert(r: CertRow): boolean {
  return r.type === 0 || r.type === 2
}

/** 加密方式沒有值時視同 RSA（後端與表單也是） */
export function certDomainLabel(r: CertRow): string {
  const domain = r.domain ?? ''
  return isAcmeCert(r) ? `${domain}(${r.encryption ?? 'RSA'})` : domain
}

export function dnsProviderLabel(r: CertRow): string {
  const provider = r.type === 0 ? DNS_PROVIDERS.find((p) => p.value === r.dnsType) : undefined
  return provider ? providerText(provider) : ''
}

export function certTypeKey(type: number | null | undefined): string {
  switch (type) {
    case 0: return 'certStr.byApply'
    case 1: return 'certStr.manualUp'
    case 2: return 'certStr.byDns'
    default: return ''
  }
}

export interface CertRowActions {
  hostRecords: boolean
  apply: boolean
  renew: boolean
  edit: boolean
  download: boolean
  clone: boolean
  del: boolean
}

/** 受限帳號只有編輯（唯讀表單） */
export function certRowActions(r: CertRow, superAdmin: boolean): CertRowActions {
  return {
    hostRecords: superAdmin && r.type === 2,
    apply: superAdmin && isAcmeCert(r) && !r.pem,
    renew: superAdmin && isAcmeCert(r) && !!r.pem,
    edit: true,
    download: superAdmin && !!r.pem && !!r.key,
    clone: superAdmin,
    del: superAdmin,
  }
}

export function secretPlaceholder(field: SecretField, set: boolean): string {
  if (set) return t('certStr.secretSet')
  return field === 'hwUsername' || field === 'hwDomainName' ? HW_PLACEHOLDER : ''
}
