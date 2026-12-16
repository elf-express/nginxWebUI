import { fromParamJson, toParamJson } from '../../shared/params'
import type { DetailLocation } from './types'

export const LOCATION_JSON_FIELDS = [
  'enable', 'path', 'type', 'value', 'upstreamType', 'upstreamId', 'upstreamPath',
  'rootPath', 'rootPage', 'rootType', 'header', 'headerHost', 'websocket', 'cros',
  'returnUrl', 'returnPath', 'locationParamJson',
] as const

export type LocationJsonItem = Record<(typeof LOCATION_JSON_FIELDS)[number], string | number | null>

export function toLocationJsonItem(loc: DetailLocation): LocationJsonItem {
  // 後端會重建 location，僅送表單欄位，避免舊 id 影響重建後的順序。
  const item = {} as LocationJsonItem
  for (const field of LOCATION_JSON_FIELDS) item[field] = loc[field] ?? null
  item.websocket = loc.websocket ?? 0
  item.cros = loc.cros ?? 0
  item.locationParamJson = toParamJson(fromParamJson(loc.locationParamJson), true)
  return item
}

export function passthroughLocationJson(list: DetailLocation[] | null | undefined): string {
  return JSON.stringify((list ?? []).map(toLocationJsonItem))
}
