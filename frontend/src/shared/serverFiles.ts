import { post, postRaw } from './http'

export interface ServerFileNode {
  id: string
  name: string
  isParent: string
}

export function listServerFiles(dir?: string): Promise<ServerFileNode[]> {
  return postRaw('/adminPage/root/getList', dir ? { id: dir } : {})
}

export function makeServerDir(dir: string, name: string): Promise<void> {
  return post('/adminPage/root/mkdir', { dir, name })
}

export function normalizePath(id: string): string {
  return id.replace(/\\/g, '/')
}
