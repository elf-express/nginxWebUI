import type { PageResult } from '../../shared/list/pagination'

export interface LocationSummary {
  id: string
  path: string
  type: 0 | 1 | 2 | 3 | 4
  descr?: string | null
  value?: string | null
  rootPath?: string | null
  returnUrl?: string | null
  upstreamType?: string | null
  upstreamName?: string | null
  upstreamPath?: string | null
}

export interface ServerRow {
  id: string
  proxyType: 0 | 1 | 2
  listen?: string | null
  def?: number | null
  serverName?: string | null
  ssl?: number | null
  rewrite?: number | null
  http2?: number | null
  enable: boolean
  descr?: string | null
  listenValid: boolean
  upstreamName?: string | null
  locationCount: number
  locations: LocationSummary[]
}

export interface NamedOption { id: string; name: string }
export interface CertOption { id: string; domain: string }

export interface ServerOptions {
  upstreamList: NamedOption[]
  upstreamTcpList: NamedOption[]
  certList: CertOption[]
  passwordList: NamedOption[]
}

export type ServerPageData = PageResult<ServerRow> & ServerOptions & { superAdmin?: boolean }

export const EMPTY_OPTIONS: ServerOptions = {
  upstreamList: [], upstreamTcpList: [], certList: [], passwordList: [],
}

export interface DetailServer {
  id: string
  proxyType?: number | null
  proxyUpstreamId?: string | null
  listen?: string | null
  def?: number | null
  proxyProtocol?: number | null
  ipv6?: number | null
  serverName?: string | null
  ssl?: number | null
  pem?: string | null
  key?: string | null
  rewrite?: number | null
  rewriteListen?: string | null
  http2?: number | null
  passwordId?: string | null
  protocols?: string | null
}

export interface DetailLocation {
  id?: string
  enable?: number | null
  path?: string | null
  type?: number | null
  value?: string | null
  upstreamType?: string | null
  upstreamId?: string | null
  upstreamPath?: string | null
  rootPath?: string | null
  rootPage?: string | null
  rootType?: string | null
  header?: number | null
  headerHost?: string | null
  websocket?: number | null
  cros?: number | null
  returnUrl?: string | null
  returnPath?: number | null
  descr?: string | null
  locationParamJson?: string | null
}

export interface ServerDetail {
  server: DetailServer
  locationList?: DetailLocation[] | null
  paramJson?: string | null
}
