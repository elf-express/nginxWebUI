import { fileForm, get, post, upload } from '../../shared/http'
import type { PageResult } from '../../shared/list/pagination'

export interface WwwRow {
  id: string
  dir: string
  descr: string | null
}

export interface PasswordRow {
  id: string
  name: string
  descr: string | null
  path: string
}

export interface SiteResourcePageData {
  www: WwwRow[]
  authFiles: PageResult<PasswordRow>
}

const base = '/adminPage/siteResource'

export function fetchPageData(q: { curr: number; limit?: number }): Promise<SiteResourcePageData> {
  return get(`${base}/pageData`, q.limit === undefined ? { curr: q.curr } : { curr: q.curr, limit: q.limit })
}

/** 上傳到伺服器暫存目錄，回傳暫存路徑（www/addOver 的 dirTemp） */
export function uploadZip(file: File): Promise<string> {
  return upload<string>('/adminPage/main/upload', fileForm(file))
}

/** 同舊頁：暫存路徑最後一段含 .zip 才算 zip */
export function isZipPath(path: string): boolean {
  return fileNameOf(path).includes('.zip')
}

export function fileNameOf(path: string): string {
  const parts = path.split('/')
  return parts[parts.length - 1]
}

export function fetchWww(id: string): Promise<WwwRow> {
  return post('/adminPage/www/detail', { id })
}

export function saveWww(form: { id: string; dir: string; dirTemp: string }): Promise<void> {
  const { id, dir, dirTemp } = form
  return post('/adminPage/www/addOver', { id, dir, dirTemp })
}

export function removeWww(ids: string[]): Promise<void> {
  return post('/adminPage/www/del', { id: ids.join(',') })
}

export function cleanWww(id: string): Promise<void> {
  return post('/adminPage/www/clean', { id })
}

export function fetchPassword(id: string): Promise<PasswordRow & { pass: string }> {
  return get('/adminPage/password/detail', { id })
}

export function savePassword(form: { id: string; name: string; pass: string; descr: string }): Promise<void> {
  const { id, name, pass, descr } = form
  return post('/adminPage/password/addOver', { id, name, pass, descr })
}

export function removePasswords(ids: string[]): Promise<void> {
  return post('/adminPage/password/del', { id: ids.join(',') })
}
