import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import { confirmAction, confirmBatchDelete, confirmDelete } from './confirm'
import { setMessages, t } from './i18n'

vi.mock('ant-design-vue', async importOriginal => ({
  Alert: (await importOriginal<typeof import('ant-design-vue')>()).Alert,
  Modal: { confirm: vi.fn() },
  message: { warning: vi.fn(), error: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({ 'commonStr.confirmDel': 'Delete?', 'commonStr.unselected': 'Select rows', 'exportStr.confirm': 'Import?' })
})

it('confirmBatchDelete warns unselected on empty ids', () => {
  confirmBatchDelete([], vi.fn())
  expect(message.warning).toHaveBeenCalledWith('Select rows')
  expect(Modal.confirm).not.toHaveBeenCalled()
})

it('confirmDelete uses confirmDel text', () => {
  confirmDelete(vi.fn())
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'Delete?' }))
})

it('confirms the original selection', async () => {
  const ids = ['a']
  const remove = vi.fn()
  confirmBatchDelete(ids, remove)
  ids.push('b')
  await vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  expect(remove).toHaveBeenCalledWith(['a'])
})

it('confirmAction translates the prompt and waits for confirmation', async () => {
  const run = vi.fn()
  confirmAction('exportStr.confirm', run)
  expect(run).not.toHaveBeenCalled()
  const dialog = vi.mocked(Modal.confirm).mock.calls[0][0]
  expect(dialog.content).toBe('Import?')
  await dialog.onOk!()
  expect(run).toHaveBeenCalledOnce()
})

it('confirmAction formats args', () => {
  setMessages({ 'templateStr.confirmDelWithRefs': 'Used by {0} params. Delete?' })
  confirmAction('templateStr.confirmDelWithRefs', vi.fn(), [3])
  const dialog = vi.mocked(Modal.confirm).mock.calls[0][0]
  expect(dialog.content).toBe(t('templateStr.confirmDelWithRefs', 3))
  expect(dialog.content).toBe('Used by 3 params. Delete?')
  expect(dialog.okButtonProps).toEqual({ danger: true })
})

it('confirmAction is not danger for non-delete keys', () => {
  confirmAction('exportStr.confirm', vi.fn())
  expect(vi.mocked(Modal.confirm).mock.calls[0][0].okButtonProps).toEqual({ danger: false })
})

it.each(['bakStr.restoreNotice', 'bakStr.clearNotice', 'confStr.replaceConfirm', 'confStr.confirmStop'])('confirmAction is danger for %s', key => {
  confirmAction(key, vi.fn())
  expect(vi.mocked(Modal.confirm).mock.calls[0][0].okButtonProps).toEqual({ danger: true })
})

it('confirmBatchDelete uses custom content', async () => {
  setMessages({ 'templateStr.confirmDelWithRefs': 'Used by {0} params. Delete?' })
  const remove = vi.fn()
  confirmBatchDelete(['a', 'b'], remove, { key: 'templateStr.confirmDelWithRefs', args: [2] })
  const dialog = vi.mocked(Modal.confirm).mock.calls[0][0]
  expect(dialog.content).toBe('Used by 2 params. Delete?')
  expect(dialog.okButtonProps).toEqual({ danger: true })
  await dialog.onOk!()
  expect(remove).toHaveBeenCalledWith(['a', 'b'])
})

it('confirmBatchDelete with custom content still warns when empty', () => {
  confirmBatchDelete([], vi.fn(), { key: 'templateStr.confirmDelWithRefs', args: [2] })
  expect(message.warning).toHaveBeenCalledWith('Select rows')
  expect(Modal.confirm).not.toHaveBeenCalled()
})

it('confirmAction uses the given translator', () => {
  setMessages({ 'baseStr.exit': 'shared', 'commonStr.submit': 'shared', 'commonStr.close': 'shared' })
  const translate = vi.fn((key: string, ...args: (string | number)[]) => ['shell', key, ...args].join(':'))
  confirmAction('baseStr.exit', vi.fn(), [1], translate)
  expect(vi.mocked(Modal.confirm).mock.calls[0][0]).toMatchObject({
    content: 'shell:baseStr.exit:1', okText: 'shell:commonStr.submit', cancelText: 'shell:commonStr.close', okButtonProps: { danger: false },
  })
})

const actualAntd = () => vi.importActual<typeof import('ant-design-vue')>('ant-design-vue')
// destroyAll 只先設成關閉，動畫後才移除；直接清掉 DOM，下一個案例才不會抓到前一個視窗
afterEach(async () => {
  (await actualAntd()).Modal.destroyAll()
  document.body.innerHTML = ''
})
/** 開真正的 ant 視窗 */
async function openDialog(...args: Parameters<typeof confirmAction>) {
  setMessages({
    'confStr.replaceConfirm': 'Overwrite?', 'confStr.replaceFile': 'Replace file', 'confStr.replaceNoSync': 'Not synced',
    'commonStr.submit': 'Submit', 'commonStr.close': 'Close', 'remoteStr.haCancel': 'Cancel',
  })
  vi.mocked(Modal.confirm).mockImplementationOnce((await actualAntd()).Modal.confirm)
  confirmAction(...args)
  await vi.waitFor(() => expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1))
  const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
  const text = (selector: string) => [...dialog.querySelectorAll(selector)].map(el => el.textContent)
  return { dialog, text, close: dialog.querySelector<HTMLElement>('.ant-modal-close') }
}

it('confirmAction with a warning has a title, a close button, Cancel and focus on the warning', async () => {
  const run = vi.fn()
  const { dialog, text, close } = await openDialog('confStr.replaceConfirm', run, undefined, undefined,
    { titleKey: 'confStr.replaceFile', key: 'confStr.replaceNoSync' })
  expect(text('.ant-modal-confirm-title')).toEqual(['Replace file'])
  expect(text('.ant-alert-warning')).toEqual(['Not synced'])
  expect(text('.ant-modal-confirm-content')).toEqual(['Not syncedOverwrite?'])
  expect(text('.ant-modal-confirm-btns button')).toEqual(['Cancel', 'Submit'])
  expect(text('.ant-btn-dangerous')).toEqual(['Submit'])
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Not synced'))
  expect(dialog.contains(document.activeElement)).toBe(true)

  expect(close).not.toBeNull()
  close!.click()
  await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull())
  expect(run).not.toHaveBeenCalled()
})

it('confirmAction without a warning keeps its options, buttons and focus', async () => {
  const { text, close } = await openDialog('confStr.replaceConfirm', vi.fn())
  expect(vi.mocked(Modal.confirm).mock.calls[0][0]).toStrictEqual({
    content: 'Overwrite?', okText: 'Submit', cancelText: 'Close', okButtonProps: { danger: true }, onOk: expect.any(Function),
  })
  expect(text('.ant-modal-confirm-title')).toEqual([])
  expect(text('.ant-alert')).toEqual([])
  expect(text('.ant-modal-confirm-btns button')).toEqual(['Close', 'Submit'])
  expect(text('.ant-btn-dangerous')).toEqual(['Submit'])
  expect(close).toBeNull()
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Submit'))
})
