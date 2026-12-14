export interface JsonResult<T> {
  success: boolean
  status: string
  msg?: string
  obj?: T
}

/** 後端回 success=false 時 message 是後端訊息；HTTP 錯誤或回應無法解析時 message 為空字串 */
export class ApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

export class SessionExpiredError extends Error {}

export type Params = Record<string, string | number>
export interface RequestOptions {
  signal?: AbortSignal
}

// 一律用同源相對路徑：遠端模式下 AppFilter 會把 /adminPage/** 轉發給遠端，前端不必區分本機或遠端
const LOGIN_PATH = '/adminPage/login'

let redirect = (url: string): void => {
  window.location.href = url
}

export function setRedirect(fn: (url: string) => void): void {
  redirect = fn
}

/** 後台 CSRF token（E-161）：登入後伺服器放在 NWUI_CSRF cookie，POST 時放進 X-CSRF-Token header */
function csrfToken(): string {
  const match = document.cookie.match(/(?:^|;\s*)NWUI_CSRF=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

export function fileForm(file: File, fields: Record<string, string> = {}): FormData {
  const form = new FormData()
  form.append('file', file)
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  return form
}

function isLocalSettingsPage(): boolean {
  return /^\/adminPage\/(?:sso|admin)\/?$/i.test(window.location.pathname)
}

async function send(method: 'GET' | 'POST', url: string, params: Params | FormData = {}, options?: RequestOptions): Promise<Response> {
  const form = params instanceof FormData ? params : new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  )
  const headers: Record<string, string> = { Accept: 'application/json' }
  const init: RequestInit = { method, credentials: 'same-origin', headers }
  if (options?.signal) init.signal = options.signal
  let target = url
  if (method === 'GET') {
    // 沿用 SSO 的字典標頭，後端仍只允許已登入的超管讀取本機字典。
    if (url === '/adminPage/i18n' && isLocalSettingsPage()) headers['X-SSO-Local'] = '1'
    const query = form.toString()
    if (query) {
      target += `?${query}`
    }
  } else {
    headers['X-CSRF-Token'] = csrfToken()
    init.body = form
  }

  const res = await fetch(target, init)
  // 未登入時 AppFilter 回 302 到登入頁，fetch 會跟著轉址
  // 遠端節點連不上時 AppFilter 轉到 /adminPage/login/noServer，原樣跳過去而不是回登入頁
  const finalPath = res.redirected ? new URL(res.url, window.location.href).pathname : ''
  if (finalPath.startsWith(LOGIN_PATH)) {
    // 本機設定頁不依賴遠端節點。外框查不到狀態時只回報該請求失敗。
    if (finalPath === LOGIN_PATH + '/noServer' && isLocalSettingsPage()
      && (url === '/adminPage/monitor/nginxInfo' || url === '/adminPage/ai/status')) {
      throw new ApiError('')
    }
    redirect(finalPath)
    throw new SessionExpiredError(res.url)
  }
  return res
}

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw new ApiError('', res.status)
  }

  try {
    return (await res.json()) as T
  } catch (err) {
    if (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError') throw err
    throw new ApiError('')
  }
}

async function handleResponse<T>(res: Response): Promise<T> {
  const data = await readJson<JsonResult<T>>(res)
  if (!data.success) {
    throw new ApiError(data.msg ?? '')
  }
  return data.obj as T
}

async function request<T>(method: 'GET' | 'POST', url: string, params?: Params | FormData, options?: RequestOptions): Promise<T> {
  return handleResponse<T>(await send(method, url, params, options))
}

export function upload<T = void>(url: string, form: FormData, options?: RequestOptions): Promise<T> {
  return request<T>('POST', url, form, options)
}

export async function postRaw<T>(url: string, params?: Params, options?: RequestOptions): Promise<T> {
  return readJson<T>(await send('POST', url, params, options))
}

export function get<T>(url: string, params?: Params, options?: RequestOptions): Promise<T> {
  return request<T>('GET', url, params, options)
}

export function post<T = void>(url: string, params?: Params, options?: RequestOptions): Promise<T> {
  return request<T>('POST', url, params, options)
}
