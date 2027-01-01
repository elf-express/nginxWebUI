import { isStrongPassword } from '../login/form'
import type { AdminForm } from './api'

export interface GroupTreeNode {
  name: string
  value: string
  children?: GroupTreeNode[]
}

export interface AdminTreeNode {
  title: string
  value: string
  key: string
  children?: AdminTreeNode[]
}

export function validateAdmin(form: AdminForm): string | null {
  return form.name.trim() ? null : 'loginStr.error1'
}

/** 順序與第一次建立管理員的表單相同，只回第一個不合的欄位 */
export function checkPasswords(pass: string, repeat: string): { field: 'pass' | 'repeat'; key: string } | null {
  if (pass === '') return { field: 'pass', key: 'loginStr.error2' }
  if (repeat === '') return { field: 'repeat', key: 'loginStr.error2' }
  if (pass !== repeat) return { field: 'repeat', key: 'loginStr.error3' }
  if (!isStrongPassword(pass)) return { field: 'pass', key: 'loginStr.tips' }
  return null
}

export function toTreeData(nodes: GroupTreeNode[]): AdminTreeNode[] {
  return nodes.map(({ name, value, children }) => ({
    title: name,
    value,
    key: value,
    ...(children ? { children: toTreeData(children) } : {}),
  }))
}

function descendantsOf(nodes: AdminTreeNode[], ids: string[], inside = false): string[] {
  return nodes.flatMap(({ value, children = [] }) => [
    ...(inside ? [value] : []),
    ...descendantsOf(children, ids, inside || ids.includes(value)),
  ])
}

/** 勾選或取消群組時連同全部子孫一起變更，只往下不往上；不在樹上的 id 原樣保留。 */
export function cascadeGroups(tree: AdminTreeNode[], prev: string[], next: string[]): string[] {
  const removed = descendantsOf(tree, prev.filter(id => !next.includes(id)))
  const added = descendantsOf(tree, next.filter(id => !prev.includes(id)))
  return [...new Set([...next.filter(id => !removed.includes(id)), ...added])]
}
