import { Modal, message } from 'ant-design-vue'
import { t } from './i18n'
import { notifyError } from './notify'

const DANGER_KEYS = ['commonStr.confirmDel', 'bakStr.restoreNotice', 'bakStr.clearNotice', 'confStr.replaceConfirm', 'confStr.confirmStop']

// 刪除類與會覆蓋、清空或停止服務的提示用紅色按鈕
function isDangerKey(contentKey: string): boolean {
  return DANGER_KEYS.includes(contentKey) || contentKey.startsWith('templateStr.confirmDelWithRefs')
}

export function confirmAction(
  contentKey: string,
  onOk: () => Promise<void>,
  args?: (string | number)[],
  translate: (key: string, ...args: (string | number)[]) => string = t,
): void {
  Modal.confirm({
    content: translate(contentKey, ...(args ?? [])),
    okText: translate('commonStr.submit'),
    cancelText: translate('commonStr.close'),
    okButtonProps: { danger: isDangerKey(contentKey) },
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
