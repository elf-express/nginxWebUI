/** 固定順序（與後端 TemplateDefUtils.ALL 一致） */
export const DEF_TAGS = ['http', 'server', 'server1', 'server2', 'stream', 'location', 'upstream'] as const
export type DefTag = typeof DEF_TAGS[number]

export const DEF_TIPS: Record<DefTag, string> = {
  http: 'templateStr.defHttpTip',
  server: 'templateStr.defServerHttpTip',
  server1: 'templateStr.defServerTcpTip',
  server2: 'templateStr.defServerUdpTip',
  stream: 'templateStr.defStreamTip',
  location: 'templateStr.defLocationTip',
  upstream: 'templateStr.defUpstreamTip',
}

export const DEF_LABELS: Record<DefTag, string> = {
  http: 'templateStr.defHttpLabel',
  server: 'templateStr.defServerLabel',
  server1: 'templateStr.defServer1Label',
  server2: 'templateStr.defServer2Label',
  stream: 'templateStr.defStreamLabel',
  location: 'templateStr.defLocationLabel',
  upstream: 'templateStr.defUpstreamLabel',
}

export function isDefTag(value: string): value is DefTag {
  return (DEF_TAGS as readonly string[]).includes(value)
}

/** 相容舊資料的 ; 與空白分隔；未知值保留，列表原樣顯示 */
export function parseDefs(def: string | null | undefined): string[] {
  if (!def) return []
  return def.split(/[,;\s]+/).filter(Boolean)
}

export function joinDefs(selected: string[]): string {
  return DEF_TAGS.filter(tag => selected.includes(tag)).join(',')
}

/** allowedDefs 失敗時：無參數全開，有參數全關（同舊頁，不冒險） */
export function allowedAfterFailure(hasParams: boolean): string[] | 'all' {
  return hasParams ? [] : 'all'
}

/** defLegend 字串內含 <b>…</b>：拆成文字段，粗體段以元素呈現，不用 v-html */
export function legendParts(text: string): { text: string; bold: boolean }[] {
  return text.split(/<b>(.*?)<\/b>/).map((part, i) => ({ text: part, bold: i % 2 === 1 })).filter(part => part.text)
}
