import { Modal, message } from 'ant-design-vue'
import { t } from './i18n'
import { notifyError } from './notify'

// 只有刪除類提示用紅色按鈕
function isDeleteKey(contentKey: string): boolean {
  return contentKey === 'commonStr.confirmDel' || contentKey.startsWith('templateStr.confirmDelWithRefs')
}

export function confirmAction(contentKey: string, onOk: () => Promise<void>, args?: (string | number)[]): void {
  Modal.confirm({
    content: t(contentKey, ...(args ?? [])),
    okText: t('commonStr.submit'),
    cancelText: t('commonStr.close'),
    okButtonProps: { danger: isDeleteKey(contentKey) },
    onOk: async () => {
      try {
        await onOk()
      } catch (error) {
        notifyError(error)
      }
    },
  })
}

export function confirmDelete(onOk: () => Promise<void>): void {
  confirmAction('commonStr.confirmDel', onOk)
}

export function confirmBatchDelete(
  ids: string[],
  onOk: (ids: string[]) => Promise<void>,
  content?: { key: string; args?: (string | number)[] },
): void {
  if (!ids.length) {
    message.warning(t('commonStr.unselected'))
    return
  }
  const selected = [...ids]
  if (content) {
    confirmAction(content.key, () => onOk(selected), content.args)
  } else {
    confirmDelete(() => onOk(selected))
  }
}
