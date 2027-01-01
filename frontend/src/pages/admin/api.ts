import { fileForm, get, post, postRaw, upload, type JsonResult, type Params } from '../../shared/http'
import type { PageResult } from '../../shared/list/pagination'
import type { GroupTreeNode } from './form'

const base = '/adminPage/admin'

export interface AdminDetail {
  id: string
  name: string
  auth: boolean
  api: boolean
  type: 0 | 1
}

export interface AdminRow extends AdminDetail {
  keySet: boolean
  /** 是不是目前登入的帳號 */
  self: boolean
}

export interface AdminPageData extends PageResult<AdminRow> {
  brandLogoSet: boolean
  projectName: string
}

export interface AdminForm {
  id: string
  name: string
  api: boolean
  type: 0 | 1
  parentId: string[]
}

/** expired：這次設定已失效，要重新取得金鑰 */
export type TotpResult = { ok: true } | { ok: false; expired: boolean; msg: string }

export interface AiSetting {
  baseUrl: string
  model: string
  timeoutSeconds: number | string
  hasApiKey: boolean
}

export interface AiSettingForm {
  baseUrl: string
  model: string
  apiKey: string
  timeoutSeconds: string
  clearApiKey: boolean
}

export function fetchPage({ curr, limit }: { curr: number; limit?: number }): Promise<AdminPageData> {
  return get(`${base}/pageData`, limit === undefined ? { curr } : { curr, limit })
}

export function fetchDetail(id: string): Promise<{ admin: AdminDetail; groupIds: string[] }> {
  return get(base + '/detail', { id })
}

/** pass 只在新增時送出；改密碼走 changePass */
export function saveAdmin({ id, name, api, type, parentId }: AdminForm, pass?: string): Promise<void> {
  const params: Params = { id, name, api: String(api), type, parentId: type === 0 ? '' : parentId.join(',') }
  if (!id && pass) params.pass = pass
  return post(base + '/addOver', params)
}

export function changePass(id: string, pass: string, auth: boolean): Promise<void> {
  return post(base + '/changePassOver', { id, pass, auth: String(auth) })
}

export function removeAdmins(ids: string[]): Promise<void> {
  return post(base + '/del', { id: ids.join(',') })
}

export function fetchGroupTree(): Promise<GroupTreeNode[]> {
  return get(base + '/getGroupTree')
}

export function fetchTotpSecret(id: string): Promise<{ key: string; qr: string }> {
  return post(base + '/totpSecret', { id })
}

export function setupTotp(id: string): Promise<{ setupId: string; key: string; qr: string }> {
  return post(base + '/totpSetup', { id })
}

// post 失敗時只留訊息，這裡要看 status 才分得出設定已失效
async function changeTotp(action: string, params: Params): Promise<TotpResult> {
  const { success, status, msg } = await postRaw<JsonResult<void>>(`${base}/${action}`, params)
  return success ? { ok: true } : { ok: false, expired: status === '410', msg: msg ?? '' }
}

export function enableTotp(id: string, setupId: string, code: string): Promise<TotpResult> {
  return changeTotp('totpEnable', { id, setupId, code })
}

/** 關閉自己的要帶 code，關閉別人的不用 */
export function disableTotp(id: string, code?: string): Promise<TotpResult> {
  return changeTotp('totpDisable', code === undefined ? { id } : { id, code })
}

export function testAuth(id: string, code: string): Promise<boolean> {
  return post(base + '/testAuth', { id, code })
}

export function uploadLogo(file: File): Promise<void> {
  return upload(`${base}/uploadLogo`, fileForm(file))
}

export function resetLogo(): Promise<void> {
  return post(`${base}/resetLogo`)
}

export function fetchAi(): Promise<AiSetting> {
  return post(`${base}/getAiSetting`)
}

export function saveAi({ baseUrl, model, apiKey, timeoutSeconds, clearApiKey }: AiSettingForm): Promise<void> {
  return post(`${base}/updateAiSetting`, { baseUrl, model, apiKey, timeoutSeconds, clearApiKey: String(clearApiKey) })
}

export function testAi(): Promise<string> {
  return post(`${base}/testAi`)
}
