import { beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import { confirmAction, confirmBatchDelete, confirmDelete } from './confirm'
import { setMessages } from './i18n'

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
