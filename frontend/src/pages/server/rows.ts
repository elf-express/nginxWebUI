import { portPart } from './listen'
import type { LocationSummary, ServerRow } from './types'

export const LOCATION_FOLD = 5

export function proxyTypeLabel(type: number): string {
  return ['http/https', 'TCP', 'UDP'][type] ?? ''
}

export function listenText(row: ServerRow): string {
  return (row.listen ?? '') + (row.def === 1 ? ' default_server' : '')
}

export function serverHref(row: ServerRow): string | null {
  const name = row.serverName?.trim().split(/\s+/, 1)[0]
  const port = portPart(row.listen ?? '')
  if (!name || !/^[A-Za-z0-9.-]+$/.test(name)) return null
  if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return null
  return `${row.ssl === 1 ? 'https' : 'http'}://${name}:${port}`
}

export function sslLines(row: ServerRow): { key: string; yes: boolean }[] {
  const lines = [{ key: 'serverStr.ssl', yes: row.ssl === 1 }]
  if (row.ssl === 1) {
    lines.push({ key: 'serverStr.httpToHttps', yes: row.rewrite === 1 })
    lines.push({ key: 'serverStr.http2', yes: row.http2 === 1 || row.http2 === 2 })
  }
  return lines
}

export function locationTarget(loc: LocationSummary): string {
  switch (loc.type) {
    case 0: return loc.value ?? ''
    case 1: return loc.rootPath ?? ''
    case 2: return `${loc.upstreamType ?? 'http'}://${loc.upstreamName ?? ''}${loc.upstreamPath ?? ''}`
    case 4: return loc.returnUrl ?? ''
    default: return ''
  }
}
