import type { HttpPageData, PanelRow } from './types'
import { reactive, watch } from 'vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { confirmDelete } from '../../shared/confirm'
import { removeHttp, setEnable } from './api'

export function panelRows(data: HttpPageData): PanelRow[] {
  return data.groups.flatMap(({ groupName, items }) =>
    items.map(({ id, name, value, enable }) => ({
      id,
      name,
      value: value ?? '',
      groupName,
      checked: enable,
      locked: data.lockedGroups.includes(groupName),
      mutex: data.mutexGroups.includes(groupName),
      moduleMissing: data.isLinux && data.missingRequiredModules.includes(groupName),
    })),
  )
}
export function checkedCount(rows: PanelRow[]): number {
  return rows.filter((row) => row.checked).length
}
export function mutexOverflow(rows: PanelRow[]): boolean {
  const seen = new Set<string>()
  for (const { groupName, mutex, checked } of rows) {
    if (!mutex || !checked) continue
    if (seen.has(groupName)) return true
    seen.add(groupName)
  }
  return false
}

export function useHttpRows(changed: () => void, snapshot: () => unknown) {
  const columns = [
    { key: 'name', title: t('commonStr.name'), width: '24%' },
    { key: 'value', title: t('commonStr.value') },
    { key: 'status', title: t('serverStr.status'), width: 96 },
    { key: 'actions', title: t('commonStr.operation'), width: 240 },
  ]
  const pending = reactive(new Map<string, boolean>())
  // POST 成功後仍保留畫面狀態，直到伺服器的新資料抵達。其他尚在送出的列不受影響。
  const saved = new Set<string>()
  watch(snapshot, () => {
    for (const id of saved) pending.delete(id)
    saved.clear()
  })
  async function toggle(id: string, enabled: boolean) {
    if (pending.has(id)) return
    pending.set(id, enabled)
    try {
      await setEnable(id, enabled)
      saved.add(id)
      changed()
    } catch (error) {
      pending.delete(id)
      notifyError(error)
    }
  }
  function remove(id: string) {
    confirmDelete(async () => {
      await removeHttp(id)
      changed()
    })
  }
  return { columns, pending, toggle, remove }
}
