import { beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import { confirmAction, confirmBatchDelete, confirmDelete } from './confirm'
import { setMessages, t } from './i18n'

vi.mock('ant-design-vue', () => ({ Modal: { confirm: vi.fn() }, message: { warning: vi.fn(), error: vi.fn() } }))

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
