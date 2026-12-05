export type AiScope = 'basic' | 'http' | 'server' | 'location' | 'upstream' | 'template' | 'other'

export interface AiCandidate {
  type: 'basic' | 'http' | 'param'
  id: string
  line: string
  scope: AiScope
  page: string
  writable: boolean
}

export type FixResponse =
  | { status: 'passed' }
  | { status: 'fix'; explanation: string; main: boolean; file: string; line: number; original: string; replacement: string; source: AiCandidate | null; candidates: AiCandidate[] }
  | { status: 'error'; code: string; message: string; detail: string }

export type FixResult = Extract<FixResponse, { status: 'fix' }>

export interface FixRequest {
  json: string
  editMode: boolean
}

export interface ApplyDetail {
  main: boolean
  file: string
  line: number
  original: string
  replacement: string
  writtenBack: boolean
  /** conf 頁找不到要改的內容時設為 false */
  handled?: boolean
}

export const SCOPE_KEYS: Record<AiScope, string> = {
  basic: 'aiStr.scopeBasic',
  http: 'aiStr.scopeHttp',
  server: 'aiStr.scopeServer',
  location: 'aiStr.scopeLocation',
  upstream: 'aiStr.scopeUpstream',
  template: 'aiStr.scopeTemplate',
  other: 'aiStr.scopeOther',
}
