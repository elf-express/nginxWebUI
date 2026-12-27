import type { UpstreamServerRow } from './api'

export const TACTICS: [string, string][] = [
  ['', 'upstreamStr.default'],
  ['sticky', 'upstreamStr.sticky'],
  ['ip_hash', 'upstreamStr.ipHash'],
  ['least_conn', 'upstreamStr.leastConn'],
  ['least_time', 'upstreamStr.leastTime'],
  ['fair', 'upstreamStr.fair'],
  ['url_hash', 'upstreamStr.urlHash'],
]

export function tacticsLabelKey(tactics: string | null): string {
  return TACTICS.find(([value]) => value === (tactics ?? ''))?.[1] ?? 'upstreamStr.default'
}

// 技術名詞，照舊頁不翻
export function proxyTypeLabel(proxyType: 0 | 1): string {
  return proxyType === 1 ? 'TCP/UDP' : 'http/https'
}

/** 空值（舊資料的 null 或缺鍵）當 http；其他無效值回 undefined，表單留空要使用者重選 */
export function formProxyType(value: number | null | undefined): 0 | 1 | undefined {
  if (value == null) return 0
  return value === 0 || value === 1 ? value : undefined
}

export function formatServerAddress(s: UpstreamServerRow): string {
  const host = s.server.includes(':') ? `[${s.server}]` : s.server
  return s.port == null ? host : `${host}:${s.port}`
}

/** null 與缺鍵視為相同；status 為 none、param 為空不輸出 */
export function formatServerParams(s: UpstreamServerRow): string {
  const parts: string[] = []
  if (s.weight != null) parts.push(`weight=${s.weight}`)
  if (s.failTimeout != null) parts.push(`fail_timeout=${s.failTimeout}s`)
  if (s.maxFails != null) parts.push(`max_fails=${s.maxFails}`)
  if (s.maxConns != null) parts.push(`max_conns=${s.maxConns}`)
  if (s.status != null && s.status !== '' && s.status !== 'none') parts.push(s.status)
  if (s.param != null && s.param.trim() !== '') parts.push(s.param)
  return parts.join(' ')
}

export function monitorLabelKey(status: number): string {
  if (status === -1) return 'upstreamStr.gray'
  return status === 1 ? 'upstreamStr.green' : 'upstreamStr.red'
}

export type ServerStatus = 'none' | 'down' | 'backup'

export interface ServerForm {
  key: string
  enable: boolean
  server: string
  port: string
  weight: string
  maxFails: string
  maxConns: string
  failTimeout: string
  status: ServerStatus
  param: string
}

let seq = 0

export function newServerRow(): ServerForm {
  seq += 1
  return { key: `s${seq}`, enable: true, server: '', port: '', weight: '', maxFails: '', maxConns: '', failTimeout: '', status: 'none', param: '' }
}

function text(value: number | string | null | undefined): string {
  return value == null ? '' : String(value)
}

export function serverFormOf(s: UpstreamServerRow & { enable: number | null }): ServerForm {
  const status: ServerStatus = s.status === 'down' || s.status === 'backup' ? s.status : 'none'
  return {
    ...newServerRow(),
    enable: (s.enable ?? 1) !== 0,
    server: s.server ?? '',
    port: text(s.port),
    weight: text(s.weight),
    maxFails: text(s.maxFails),
    maxConns: text(s.maxConns),
    failTimeout: text(s.failTimeout),
    status,
    param: s.param ?? '',
  }
}

/** 以逗號切段、去空白、略過空段；每段以冒號切 ip 與 port（缺 port 的列照常產生，送出時由 validate 擋下） */
export function parseBatch(input: string): ServerForm[] {
  return input
    .split(',')
    .map(segment => segment.trim())
    .filter(segment => segment !== '')
    .map(segment => {
      const [server, port] = segment.split(':')
      return { ...newServerRow(), server: server.trim(), port: (port ?? '').trim() }
    })
}

export function validateUpstreamForm(name: string, rows: ServerForm[]): string | null {
  if (name.trim() === '') return 'upstreamStr.noName'
  if (rows.some(row => row.server.trim() === '' || row.port.trim() === '')) return 'upstreamStr.noFill'
  if (rows.some(row => !isValidPort(row.port.trim()))) return 'upstreamStr.invalidPort'
  return null
}

/** E-581：port 只接受十進位整數 1–65535（後端同樣檢查，這裡先擋下批次帶進來的 80abc） */
function isValidPort(port: string): boolean {
  if (!/^\d+$/.test(port)) return false
  const n = Number(port)
  return n >= 1 && n <= 65535
}

export function toServerJson(rows: ServerForm[]): string {
  return JSON.stringify(rows.map(row => ({
    enable: row.enable ? 1 : 0,
    server: row.server.trim(),
    port: row.port.trim(),
    weight: row.weight,
    maxFails: row.maxFails,
    maxConns: row.maxConns,
    failTimeout: row.failTimeout,
    status: row.status,
    param: row.param,
  })))
}
