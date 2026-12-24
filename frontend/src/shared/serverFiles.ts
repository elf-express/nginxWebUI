import { ApiError, post, postRaw } from './http'

export interface ServerFileNode {
  id: string
  name: string
  isParent: string
}

export async function listServerFiles(dir?: string): Promise<ServerFileNode[]> {
  const body = await postRaw<ServerFileNode[] | { msg?: unknown } | null>('/adminPage/root/getList', dir ? { id: dir } : {})
  if (Array.isArray(body)) return body
  // 被拒絕時後端回 HTTP 200 的 JsonResult，不是陣列
  throw new ApiError(typeof body?.msg === 'string' ? body.msg : '')
}

export function makeServerDir(dir: string, name: string): Promise<void> {
  return post('/adminPage/root/mkdir', { dir, name })
}

export function normalizePath(id: string): string {
  return id.replace(/\\/g, '/')
}
