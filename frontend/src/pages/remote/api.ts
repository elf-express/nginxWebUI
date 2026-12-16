import { get, getJson, getText, post } from '../../shared/http'
import { fromPickerValue, type TreeNode } from '../../shared/tree'
import type { GroupForm, RemotePageData, RemoteRow, ServerForm } from './types'

const base = '/adminPage/remote/'

export function fetchPageData() {
  return get<RemotePageData>(base + 'pageData')
}

export async function fetchRows() {
  const result = await getJson<{ code: number; data: RemoteRow[] }>(base + 'allTable')
  return result.data
}

export function fetchGroupTree() {
  return get<TreeNode[]>(base + 'getGroupTree')
}

export async function fetchDetail(id: string): Promise<ServerForm> {
  const row = await get<Omit<ServerForm, 'port' | 'pass'> & { port: number | null }>(base + 'detail', { id })
  return {
    id: row.id, descr: row.descr ?? '', protocol: row.protocol, parentId: row.parentId,
    ip: row.ip ?? '', port: String(row.port ?? ''), name: row.name ?? '', pass: '',
  }
}

export function fetchGroupDetail(id: string) {
  return get<GroupForm>(base + 'groupDetail', { id })
}

function serverFields(form: ServerForm) {
  return { ...form, parentId: fromPickerValue(form.parentId) }
}

export async function getAuth(form: ServerForm, code: string) {
  const obj = await post<{ auth: boolean | string }>(base + 'getAuth', { ...serverFields(form), code })
  return String(obj?.auth) === 'true'
}

export function addOver(form: ServerForm, code: string, auth: string) {
  return post(base + 'addOver', { ...serverFields(form), code, auth })
}

export function saveGroup({ id, name, parentId }: GroupForm) {
  return post(base + 'addGroupOver', { id, name, parentId: fromPickerValue(parentId) })
}

export function delRemote(id: string) {
  return post(base + 'del', { id })
}

export function delGroup(id: string) {
  return post(base + 'delGroup', { id })
}

export function changeTo(id: string) {
  return post(base + 'change', { id })
}

export function setMonitor(id: string, on: boolean) {
  return post(base + 'setMonitor', { id, monitor: on ? 1 : 0 })
}

export function readLocalConf() {
  return getText(base + 'readContent')
}

export function readRemoteConf(id: string) {
  return get<string>(base + 'content', { id })
}
