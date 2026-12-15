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

export async function fetchTemplates(): Promise<TemplateOption[]> {
  return (await post<TemplateOption[] | null>('/adminPage/template/getTemplate')) ?? []
}

/** 內建分組鍵 → i18n 鍵（後端 TemplateController 的分組對照） */
export async function fetchGroupI18n(): Promise<Record<string, string>> {
  const data = await get<{ groupI18n?: Record<string, string> } | null>('/adminPage/template/pageData')
  return data?.groupI18n ?? {}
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
