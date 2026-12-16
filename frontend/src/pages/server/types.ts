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

export type ServerPageData = PageResult<ServerRow> & ServerOptions

export const EMPTY_OPTIONS: ServerOptions = {
  upstreamList: [], upstreamTcpList: [], certList: [], passwordList: [],
}
