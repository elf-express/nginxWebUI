import { h, type VNode } from 'vue'
import { Alert, Modal, message } from 'ant-design-vue'
import { t } from './i18n'
import { notifyError } from './notify'

const DANGER_KEYS = ['commonStr.confirmDel', 'bakStr.restoreNotice', 'bakStr.clearNotice', 'confStr.replaceConfirm', 'confStr.confirmStop']

// 刪除類與會覆蓋、清空或停止服務的提示用紅色按鈕
function isDangerKey(contentKey: string): boolean {
  return DANGER_KEYS.includes(contentKey) || contentKey.startsWith('templateStr.confirmDelWithRefs')
}

/** 確認視窗裡的警告；有警告時視窗多了標題與右上角 X */
export interface ConfirmWarning { titleKey: string; key: string }

function warningContent(warning: string, content: string): VNode[] {
  // 和 ant 聚焦按鈕的時機相同：掛上後再等一輪，視窗才接受焦點
  const focus = ({ el }: VNode) => { setTimeout(() => (el as HTMLElement).focus()) }
  return [
    h('div', { tabindex: -1, style: { marginBottom: '8px' }, onVnodeMounted: focus }, h(Alert, { type: 'warning', showIcon: true, message: warning })),
    h('div', content),
  ]
}

export function confirmAction(
  contentKey: string,
  onOk: () => Promise<void>,
  args?: (string | number)[],
  translate: (key: string, ...args: (string | number)[]) => string = t,
  warning?: ConfirmWarning,
): void {
  const content = translate(contentKey, ...(args ?? []))
  Modal.confirm({
    content: warning ? () => warningContent(translate(warning.key), content) : content,
    okText: translate('commonStr.submit'),
    cancelText: translate(warning ? 'remoteStr.haCancel' : 'commonStr.close'),
    okButtonProps: { danger: isDangerKey(contentKey) },
    ...(warning && { title: translate(warning.titleKey), closable: true, autoFocusButton: null }),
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
