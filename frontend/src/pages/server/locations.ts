import { fromParamJson, toParamJson } from '../../shared/params'
import type { DetailLocation } from './types'

export const LOCATION_JSON_FIELDS = [
  'enable', 'path', 'type', 'value', 'upstreamType', 'upstreamId', 'upstreamPath',
  'rootPath', 'rootPage', 'rootType', 'header', 'headerHost', 'websocket', 'cros',
  'returnUrl', 'returnPath', 'locationParamJson',
] as const

export type LocationJsonItem = Record<(typeof LOCATION_JSON_FIELDS)[number], string | number | null> & { id?: string }

export function toLocationJsonItem(loc: DetailLocation): LocationJsonItem {
  // 後端先用 id 對回描述、寫入前清掉；沒有 id 的列（新增、複製）不送這個鍵。
  const item = {} as LocationJsonItem
  for (const field of LOCATION_JSON_FIELDS) item[field] = loc[field] ?? null
  item.websocket = loc.websocket ?? 0
  item.cros = loc.cros ?? 0
  item.locationParamJson = toParamJson(fromParamJson(loc.locationParamJson), true)
  if (typeof loc.id === 'string' && loc.id) item.id = loc.id
  return item
}

export function passthroughLocationJson(list: DetailLocation[] | null | undefined): string {
  return JSON.stringify((list ?? []).map(toLocationJsonItem))
}
