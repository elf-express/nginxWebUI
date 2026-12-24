export type TabKey = 'geoip' | 'deny' | 'allow' | 'geo' | 'asn' | 'cert'

/** GeoipService.getDbInfos() 的一列；snack4 不輸出值為 null 的鍵，所以選填欄位一律是 T | null */
export interface GeoipDbInfo {
  key: string
  displayName: string
  version?: string | null
  exists: boolean
  sizeStr?: string | null
  filePath: string
  lastModifiedStr?: string | null
  scheduleTime: string
  status?: 'ok' | 'warn' | null
  statusReasons?: string[] | null
  cloudflare?: boolean | null
}

export interface DenyAllowRow {
  id: string
  name: string
  ipCount: number
  lastFetchAtStr?: string | null
}

export interface PageData {
  geoipDbInfos: GeoipDbInfo[]
  blackList: DenyAllowRow[]
  whiteList: DenyAllowRow[]
  asnSourceUrls: { lens: string; meta: string; blocks: string; tools: string }
}

/** CertView：14 個照原值欄位，加上 17 個「機密欄位是否已設定」旗標（不含金鑰明文） */
export interface CertRow {
  id: string
  createTime?: number | null
  updateTime?: number | null
  domain?: string | null
  pem?: string | null
  key?: string | null
  type?: number | null
  encryption?: string | null
  makeTime?: number | null
  endTime?: number | null
  autoRenew?: number | null
  dnsType?: string | null
  cfAccountId?: string | null
  cfZoneId?: string | null
  aliKeySet: boolean
  aliSecretSet: boolean
  dpIdSet: boolean
  dpKeySet: boolean
  tencentSecretIdSet: boolean
  tencentSecretKeySet: boolean
  cfEmailSet: boolean
  cfKeySet: boolean
  cfTokenSet: boolean
  gdKeySet: boolean
  gdSecretSet: boolean
  hwUsernameSet: boolean
  hwPasswordSet: boolean
  hwDomainNameSet: boolean
  awsAccessKeyIdSet: boolean
  awsSecretAccessKeySet: boolean
  ipv64TokenSet: boolean
}

export interface Page<T> {
  records: T[]
  count: number
  curr: number
  limit: number
}

export interface Country {
  code: string
  nameZh: string
  nameEn: string
}

export interface Continent {
  key: string
  countries: Country[]
}

export interface GeoRule {
  id: string
  mode: number
  countries?: string | null
  serverId?: string | null
  enable?: boolean | null
}

export type DenyAllowType = 'deny' | 'allow'

export interface DenyAllowDetail {
  id: string
  name: string
  ip: string | null
  sourceUrl: string | null
  fetchTime: string | null
  type: DenyAllowType | null
}

export interface DenyAllowForm {
  id: string
  type: DenyAllowType
  /** 以 `\n` 連接 */
  ip: string
  name: string
  sourceUrl: string
  fetchTime: string
}

export type AsnProfile = 'light' | 'manual' | 'strict'

export interface AsnProfileInfo {
  profile: AsnProfile
  crowdsecConfigured: boolean
}

export interface AsMetaRow {
  asn: string
  handle: string | null
  description: string | null
  countryCode: string | null
  category: string | null
}

export interface AsnSyncStatus {
  syncing: boolean
  processed: number
  total: number
  lastSyncAt: number | null
  /** 固定代碼（例如 sync_failed），照字面顯示；沒有錯誤時是空字串 */
  lastSyncError: string
}

export interface AsBlockIntentRow {
  id: string
  asn: string
  status: string
  duration: string
  /** 推送「開始」時就寫入，所以 pending、failed 也可能有值 */
  lastPushAt: number | null
  lastError: string | null
}

/** 舊版 ASN 規則 */
export interface AsnRuleRow {
  id: string
  asn: string
  orgName: string | null
  enable: boolean | null
}

export interface SuggestResult {
  added: number
  scanned: number
  capped: boolean
  max: number
}

/** 憑證的 17 個機密欄位：伺服器只回是否已設定（CertRow 的 `<欄位>Set`），不回原值 */
export type SecretField =
  | 'aliKey' | 'aliSecret' | 'dpId' | 'dpKey' | 'tencentSecretId' | 'tencentSecretKey' | 'cfEmail' | 'cfKey' | 'cfToken'
  | 'gdKey' | 'gdSecret' | 'hwUsername' | 'hwPassword' | 'hwDomainName' | 'awsAccessKeyId' | 'awsSecretAccessKey' | 'ipv64Token'

export type DnsType = 'ali' | 'dp' | 'tencent' | 'cf' | 'cfToken' | 'gd' | 'hw' | 'aws' | 'ipv64'

export interface CertTxtRecord {
  domain: string
  type: string
  value: string
}
