import { Modal, message } from 'ant-design-vue'
import { t } from './i18n'
import { notifyError } from './notify'

export function confirmAction(contentKey: string, onOk: () => Promise<void>): void {
  Modal.confirm({
    content: t(contentKey),
    okText: t('commonStr.submit'),
    cancelText: t('commonStr.close'),
    okButtonProps: { danger: contentKey === 'commonStr.confirmDel' },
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

export function confirmBatchDelete(ids: string[], onOk: (ids: string[]) => Promise<void>): void {
  if (!ids.length) {
    message.warning(t('commonStr.unselected'))
    return
  }
  const selected = [...ids]
  confirmDelete(() => onOk(selected))
}
