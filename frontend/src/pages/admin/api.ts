import { fileForm, get, post, upload } from '../../shared/http'
import type { PageResult } from '../../shared/list/pagination'

const base = '/adminPage/admin'

export interface AdminRow {
  id: string
  name: string
  auth: boolean
  key: string | null
  api: boolean
  type: 0 | 1
}

export interface AdminPageData extends PageResult<AdminRow> {
  brandLogoSet: boolean
  projectName: string
}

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
