import { get, post } from './http'
import { t } from './i18n'

export interface TemplateOption {
  id: string
  name: string
  groupName?: string | null
  def?: string | null
}

export interface TemplateParam {
  name: string
  value: string
}

const CUSTOM_KEY = 'templateGroup.custom'

/**
 * 內建分組鍵 → i18n 鍵，對應後端 TemplateController.GROUP_DEFS（E-585）。
 * 純常數、零查詢；不要再為了拿這份對照去打 template/pageData（1+2N 查詢）。
 */
const GROUP_I18N: Record<string, string> = {
  proxy: 'templateGroup.proxy',
  cache: 'templateGroup.cache',
  cors: 'templateGroup.cors',
  rateLimit: 'templateGroup.rateLimit',
  security: 'templateGroup.security',
  geoip: 'templateGroup.geoip',
  crowdsec: 'templateGroup.crowdsec',
  compress: 'templateGroup.compress',
  observe: 'templateGroup.observe',
  auth: 'templateGroup.auth',
  njs: 'templateGroup.njs',
  keyval: 'templateGroup.keyval',
  util: 'templateGroup.util',
  media: 'templateGroup.media',
  realtime: 'templateGroup.realtime',
  waf: 'templateGroup.waf',
  upstream_ext: 'templateGroup.upstreamExt',
  mail: 'templateGroup.mail',
}

export async function fetchTemplates(): Promise<TemplateOption[]> {
  return (await post<TemplateOption[] | null>('/adminPage/template/getTemplate')) ?? []
}

/** 內建分組鍵 → i18n 鍵（靜態對照，零查詢；保留 async 簽名兼容既有呼叫端） */
export async function fetchGroupI18n(): Promise<Record<string, string>> {
  return GROUP_I18N
}

export async function fetchTemplateParams(id: string): Promise<TemplateParam[]> {
  const data = await get<{ paramList?: { name?: string | null; value?: string | null }[] | null } | null>('/adminPage/template/detail', { id })
  return (data?.paramList ?? []).map(p => ({ name: p.name ?? '', value: p.value ?? '' }))
}

export function groupLabel(groupName: string | null | undefined, groupI18n: Record<string, string>): string {
  if (!groupName) return t(CUSTOM_KEY)
  const key = groupI18n[groupName]
  return key ? t(key) : groupName
}

/** 不分大小寫的子字串比對；不用 RegExp，搜尋字裡的 ( . * 都是字面值 */
export function filterTemplates(list: TemplateOption[], keyword: string, groupI18n: Record<string, string>): TemplateOption[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return list
  return list.filter(item => [item.name ?? '', item.groupName ?? '', groupLabel(item.groupName, groupI18n)]
    .some(text => text.toLowerCase().includes(q)))
}

export function groupTemplates(list: TemplateOption[], groupI18n: Record<string, string>): { key: string; label: string; items: TemplateOption[] }[] {
  const groups = new Map<string, { key: string; label: string; items: TemplateOption[] }>()
  for (const item of list) {
    const key = item.groupName || CUSTOM_KEY
    let group = groups.get(key)
    if (!group) {
      group = { key, label: groupLabel(item.groupName, groupI18n), items: [] }
      groups.set(key, group)
    }
    group.items.push(item)
  }
  return [...groups.values()]
}
