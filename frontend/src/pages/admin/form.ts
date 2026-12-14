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
