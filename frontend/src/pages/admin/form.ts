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
