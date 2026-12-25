import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FilePickButton from '../../../shared/components/FilePickButton.vue'
import { setMessages } from '../../../shared/i18n'
import BatchImportModal from './BatchImportModal.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setMessages({})
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

const AModal = { props: ['open', 'title'], template: '<div v-if="open"><h3>{{ title }}</h3><slot /><footer><slot name="footer" /></footer></div>' }
const dialog = () => mount(BatchImportModal, { props: { open: true }, global: { stubs: { AModal } } })
type W = ReturnType<typeof dialog>
const submit = async (w: W) => {
  await w.get('[data-action=ip-batch-submit]').trigger('click')
  await flushPromises()
}
const pick = (w: W, text: string) => w.getComponent(FilePickButton).vm.$emit('picked', new File([text], 'ips.txt'))

it('title placeholder and file accept', async () => {
  const w = dialog()
  expect(w.get('h3').text()).toBe('denyAllowStr.batchImport')
  expect(w.get('textarea').attributes('placeholder')).toBe('denyAllowStr.batchPlaceholder')
  expect(w.get('input[type=file]').attributes('accept')).toBe('.txt,.csv')
  expect(w.text()).toContain('denyAllowStr.importFile (.txt / .csv)')
  expect(w.findAll('footer button').map((b) => b.text())).toEqual(['commonStr.submit', 'commonStr.close'])
  await w.findAll('footer button')[1].trigger('click')
  expect(w.emitted('close')).toHaveLength(1)
  expect(w.emitted('import')).toBeUndefined()
})

it('text import emits split values', async () => {
  const w = dialog()
  await w.get('textarea').setValue('7.7.7.7\n8.8.8.8, 1.1.1.1')
  await submit(w)
  expect(w.emitted('import')).toEqual([[['7.7.7.7', '8.8.8.8', '1.1.1.1']]])
  expect(w.emitted('close')).toHaveLength(1)
})

it('file wins over text', async () => {
  const w = dialog()
  pick(w, '9.9.9.9')
  await w.get('textarea').setValue('8.8.8.8')
  expect(w.text()).toContain('ips.txt')
  await submit(w)
  expect(w.emitted('import')).toEqual([[['9.9.9.9']]])
  expect(w.emitted('close')).toHaveLength(1)
})

it('blank text only closes and reopening clears text and file', async () => {
  const w = dialog()
  await w.get('textarea').setValue(' \n ')
  await submit(w)
  expect(w.emitted('import')).toBeUndefined()
  expect(w.emitted('close')).toHaveLength(1)
  await w.get('textarea').setValue('8.8.8.8')
  pick(w, '9.9.9.9')
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  expect(w.get('textarea').element.value).toBe('')
  expect(w.text()).not.toContain('ips.txt')
  await submit(w)
  expect(w.emitted('import')).toBeUndefined()
})

it('unreadable file notifies and stays open', async () => {
  const w = dialog()
  const file = new File(['x'], 'gone.txt')
  file.text = () => Promise.reject(new DOMException('gone', 'NotReadableError'))
  w.getComponent(FilePickButton).vm.$emit('picked', file)
  await submit(w)
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(w.emitted('close')).toBeUndefined()
})

it('closing while the file is read does not import', async () => {
  const w = dialog()
  let done!: (text: string) => void
  const file = new File(['x'], 'slow.txt')
  file.text = () => new Promise((resolve) => { done = resolve })
  w.getComponent(FilePickButton).vm.$emit('picked', file)
  await submit(w)
  await w.setProps({ open: false })
  done('9.9.9.9')
  await flushPromises()
  expect(w.emitted('import')).toBeUndefined()
})

/** 選一個讀取時機由測試控制的檔案；每次讀取各有一組 resolve／reject */
function pickSlow(w: W) {
  const reads: { done: (text: string) => void; fail: (err: Error) => void }[] = []
  const file = new File(['x'], 'slow.txt')
  file.text = () => new Promise((resolve, reject) => { reads.push({ done: resolve, fail: reject }) })
  w.getComponent(FilePickButton).vm.$emit('picked', file)
  return reads
}
async function reopen(w: W) {
  await w.setProps({ open: false })
  await w.setProps({ open: true })
}

it('read finished after reopening is ignored', async () => {
  const w = dialog()
  const reads = pickSlow(w)
  await submit(w)
  await reopen(w)
  await w.get('textarea').setValue('8.8.8.8')
  reads[0].done('9.9.9.9')
  await flushPromises()
  expect(w.emitted('import')).toBeUndefined()
  expect(w.emitted('close')).toBeUndefined()
  await submit(w)
  expect(w.emitted('import')).toEqual([[['8.8.8.8']]])
  expect(w.emitted('close')).toHaveLength(1)
})

it('read failed after reopening is silent', async () => {
  const w = dialog()
  const reads = pickSlow(w)
  await submit(w)
  await reopen(w)
  reads[0].fail(new DOMException('gone', 'NotReadableError'))
  await flushPromises()
  expect(message.error).not.toHaveBeenCalled()
  expect(w.emitted('close')).toBeUndefined()
})

it('submitting twice while reading imports once', async () => {
  const w = dialog()
  const reads = pickSlow(w)
  await submit(w)
  await submit(w)
  for (const read of reads) read.done('9.9.9.9')
  await flushPromises()
  expect(w.emitted('import')).toEqual([[['9.9.9.9']]])
  expect(w.emitted('close')).toHaveLength(1)
})
