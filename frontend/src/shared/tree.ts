export interface FlatRow {
  id: string
  parentId?: string | null
}

export type TreeRow<T extends FlatRow> = T & { children?: TreeRow<T>[] }

export function buildTree<T extends FlatRow>(rows: T[]): TreeRow<T>[] {
  const nodes = new Map<string, TreeRow<T>>(rows.map(row => [row.id, { ...row }]))
  const roots: TreeRow<T>[] = []
  // Only detach cycle members. A branch leading into a cycle still belongs to its parent.
  const visited = new Set<string>()
  const cyclic = new Set<string>()
  for (const row of rows) {
    const path = new Set<string>()
    let id: string | null | undefined = row.id
    while (id && !visited.has(id)) {
      visited.add(id)
      path.add(id)
      id = nodes.get(id)?.parentId
    }
    while (id && path.has(id) && !cyclic.has(id)) {
      cyclic.add(id)
      id = nodes.get(id)?.parentId
    }
  }

  for (const node of nodes.values()) {
    const parent = node.parentId && nodes.get(node.parentId)
    if (!parent || cyclic.has(node.id)) roots.push(node)
    else (parent.children ??= []).push(node)
  }
  return roots
}

export function descendantIds(rows: FlatRow[], id: string): Set<string> {
  const children = new Map<string, string[]>()
  for (const row of rows) {
    if (!row.parentId) continue
    const siblings = children.get(row.parentId) ?? []
    siblings.push(row.id)
    children.set(row.parentId, siblings)
  }
  const visited = new Set([id])
  for (const parent of visited) {
    for (const child of children.get(parent) ?? []) visited.add(child)
  }
  visited.delete(id)
  return visited
}

export interface TreeNode {
  name: string
  value: string
  children?: TreeNode[] | null
}

export const NO_GROUP_VALUE = '__noGroup__'

export interface PickerNode {
  value: string
  label: string
  kind: 'group' | 'server'
  selectable: boolean
  children?: PickerNode[]
}

export function toPickerNodes(nodes: TreeNode[], options: { groupSelectable: boolean }): PickerNode[] {
  return nodes.map(({ name, value, children }) => {
    const item = { label: name, value: toPickerValue(value, true) }
    return Array.isArray(children)
      ? { ...item, kind: 'group', selectable: options.groupSelectable, children: toPickerNodes(children, options) }
      : { ...item, kind: 'server', selectable: true }
  })
}

export function fromPickerValue(value: string | null | undefined): string {
  return value === NO_GROUP_VALUE ? '' : value ?? ''
}

export function toPickerValue(parentId: string | null | undefined, allowNoGroup: boolean): string {
  return parentId || (allowNoGroup ? NO_GROUP_VALUE : '')
}

export function collectServers(checked: string[], nodes: PickerNode[], disabled?: ReadonlySet<string>): string[] {
  const selected = new Set(checked)
  const servers = new Set<string>()
  function visit(items: PickerNode[], inherited: boolean) {
    for (const node of items) {
      // Disabled groups stop inherited checks, but descendants can still be checked individually.
      const include = !disabled?.has(node.value) && (inherited || selected.has(node.value))
      if (node.kind === 'group') visit(node.children ?? [], include)
      else if (include) servers.add(node.value)
    }
  }
  visit(nodes, false)
  return [...servers]
}

export function keepTickOrder(previous: readonly string[], next: readonly string[]): string[] {
  const ticked = new Set(next)
  // A Set keeps first-insertion order, so servers already ticked stay ahead of new ones.
  return [...new Set([...previous.filter(id => ticked.has(id)), ...next])]
}
