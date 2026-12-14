import type { TemplateOption, TemplateParam } from './templates'

export interface ParamRow {
  /** 只給 v-for 用，不序列化 */
  key: string
  name: string
  value: string
  position: 0 | 1
  /** 有值即模板引用列 */
  templateValue?: string
  templateName?: string
}

let seq = 0
function nextKey(): string {
  seq += 1
  return `p${seq}`
}

export function newParamRow(): ParamRow {
  return { key: nextKey(), name: '', value: '', position: 0 }
}

export function templateRefRow(template: TemplateOption): ParamRow {
  return { ...newParamRow(), templateValue: template.id, templateName: template.name }
}

export function rowsFromTemplateParams(params: TemplateParam[]): ParamRow[] {
  return params.map(p => ({ ...newParamRow(), name: p.name, value: p.value }))
}

/** 回新陣列；越界時回原陣列的淺拷貝 */
export function moveRow(rows: ParamRow[], index: number, delta: -1 | 1): ParamRow[] {
  const next = [...rows]
  const target = index + delta
  if (index < 0 || index >= rows.length || target < 0 || target >= rows.length) return next
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

/** 格式同舊頁：一般列 {name, value[, position]}，引用列 {templateValue, templateName[, position]} */
export function toParamJson(rows: ParamRow[], withPosition: boolean): string {
  return JSON.stringify(rows.map(row => {
    const base: Record<string, string | number> = row.templateValue
      ? { templateValue: row.templateValue, templateName: row.templateName ?? '' }
      : { name: row.name, value: row.value }
    if (withPosition) base.position = row.position
    return base
  }))
}

interface LegacyParam {
  name?: string | null
  value?: string | null
  position?: number | string | null
  templateValue?: string | null
  templateName?: string | null
}

export function fromParamJson(json: string | null | undefined): ParamRow[] {
  if (!json) return []
  const list = JSON.parse(json) as LegacyParam[] | null
  return (list ?? []).map(p => {
    const row: ParamRow = { ...newParamRow(), name: p.name ?? '', value: p.value ?? '', position: Number(p.position) === 1 ? 1 : 0 }
    if (p.templateValue) {
      row.templateValue = p.templateValue
      row.templateName = p.templateName ?? ''
    }
    return row
  })
}
