import { fromParamJson, toParamJson } from '../../shared/params'
import { toLocationJsonItem } from './locations'
import type { DetailLocation, NamedOption } from './types'

export const HOST_HEADERS = ['$host', '$http_host', '$host:$proxy_port', '$host:$server_port']
export const TYPE_ORDER = [0, 1, 2, 4, 3] as const

export interface LocationRow {
  key: string
  id?: string
  enable: 0 | 1
  path: string
  type: typeof TYPE_ORDER[number]
  value: string
  upstreamType: 'http' | 'https'
  upstreamId: string
  upstreamPath: string
  rootPath: string
  rootPage: string
  rootType: 'root' | 'alias'
  header: 0 | 1
  headerHost: string
  websocket: number
  cros: number
  returnUrl: string
  returnPath: 0 | 1
  paramJson: string
}

let sequence = 0
export function newLocationRow(): LocationRow {
  return {
    key: 'location-' + ++sequence, enable: 1, path: '/', type: 0, value: '',
    upstreamType: 'http', upstreamId: '', upstreamPath: '',
    rootPath: '', rootPage: '', rootType: 'root', header: 1, headerHost: '$host',
    websocket: 0, cros: 0, returnUrl: '', returnPath: 0, paramJson: '[]',
  }
}

export function rowFromDetail(loc: DetailLocation): LocationRow {
  const row = newLocationRow()
  if (typeof loc.id === 'string' && loc.id) row.id = loc.id
  for (const field of ['path', 'value', 'upstreamId', 'upstreamPath', 'rootPath', 'rootPage', 'headerHost', 'returnUrl'] as const) {
    row[field] = loc[field] ?? row[field]
  }
  for (const field of ['enable', 'header', 'returnPath'] as const) {
    const flag = loc[field]
    if (flag === 0 || flag === 1) row[field] = flag
  }
  row.type = TYPE_ORDER.find(type => type === loc.type) ?? row.type
  if (loc.upstreamType === 'https') row.upstreamType = 'https'
  if (loc.rootType === 'alias') row.rootType = 'alias'
  row.websocket = loc.websocket ?? 0
  row.cros = loc.cros ?? 0
  row.paramJson = toParamJson(fromParamJson(loc.locationParamJson), true)
  return row
}

export function toLocationJson(rows: LocationRow[]): string {
  return JSON.stringify(rows.map(row => toLocationJsonItem({ ...row, locationParamJson: row.paramJson })))
}

export function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const next = [...list]
  const target = index + delta
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return next
  next[index] = list[target]
  next[target] = list[index]
  return next
}

export function validateLocations(rows: LocationRow[], upstreamList: NamedOption[], checkTypeFields: boolean): string | null {
  const missing = rows.some(row => {
    if (!row.path.trim()) return true
    if (!checkTypeFields) return false
    switch (row.type) {
      case 0: return !row.value.trim()
      case 1: return !row.rootPath.trim()
      case 2: return !row.upstreamId || !upstreamList.some(u => u.id === row.upstreamId)
      case 4: return !row.returnUrl.trim()
      case 3: return false
    }
  })
  return missing ? 'serverStr.noFill' : null
}
