import { get, post } from '../../shared/http'

// 後端 JSON 會省略值為 null 的鍵，所以可為 null 的欄位實際上也可能缺鍵（undefined），使用端一律用 == null 或 ?? 判斷
export interface StreamRow {
  id: string
  name: string
  value: string | null
  configMode: string | null
  rawContent: string | null
}

const base = '/adminPage/stream'

/** 整份清單，順序同舊頁（seq 升冪） */
export function fetchStreams(): Promise<StreamRow[]> {
  return get(`${base}/pageData`)
}

export function fetchDetail(id: string): Promise<StreamRow> {
  return get(`${base}/detail`, { id })
}

/** 新增或編輯單行指令（舊模式）；區塊列會被後端以 legacyOverwriteBlocked 擋下 */
export function saveDirective(form: { id: string; name: string; value: string }): Promise<void> {
  return post(`${base}/addOver`, { id: form.id, name: form.name, value: form.value })
}

export function removeStreams(ids: string[]): Promise<void> {
  return post(`${base}/del`, { id: ids.join(',') })
}

/** 欄位名同 StreamController.addTemplate 與舊 select_template.js */
export function addFromTemplate(templateId: string): Promise<void> {
  return post(`${base}/addTemplate`, { templateId })
}

/** 後端 Boolean logStatus 綁字串；Params 只收 string | number */
export function saveGuide(logStatus: boolean): Promise<void> {
  return post(`${base}/addGiudeOver`, { logStatus: logStatus ? 'true' : 'false' })
}
