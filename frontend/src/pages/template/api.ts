import { get, post } from '../../shared/http'

export interface TemplateRow {
  id: string
  name: string
  groupName: string | null
  def: string | null
  paramCount: number
  refCount: number
}

export interface TemplateGroup {
  groupName: string
  displayName: string
  description: string
  templates: TemplateRow[]
}

export interface GroupOption {
  key: string
  label: string
  desc: string
}

export interface TemplatePageData {
  groups: TemplateGroup[]
  groupOptions: GroupOption[]
  groupI18n: Record<string, string>
}

export interface TemplateDetail {
  template: TemplateRow
  paramList: { name: string; value: string; templateValue?: string; templateName?: string }[]
}

export interface TemplateForm {
  id: string
  name: string
  groupName: string
  def: string
  paramJson: string
}

const base = '/adminPage/template'

export function fetchPageData(): Promise<TemplatePageData> {
  return get(`${base}/pageData`)
}

export function fetchDetail(id: string): Promise<TemplateDetail> {
  return get(`${base}/detail`, { id })
}

/** null 代表全部層級可用 */
export function fetchAllowedDefs(names: string[]): Promise<string[] | null> {
  return post(`${base}/allowedDefs`, { paramJson: JSON.stringify(names.map(name => ({ name }))) })
}

export function saveTemplate(form: TemplateForm): Promise<void> {
  const { id, name, groupName, def, paramJson } = form
  return post(`${base}/addOver`, { id, name, groupName, def, paramJson })
}

export function removeTemplates(ids: string[]): Promise<void> {
  return post(`${base}/del`, { id: ids.join(',') })
}
