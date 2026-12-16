import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { ApiError } from '../../shared/http'
import { importServer } from './api'
import ImportModal from './ImportModal.vue'

vi.mock('./api', () => ({ importServer: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
})
afterEach(() => vi.restoreAllMocks())

async function show() {
  const wrapper = mount(ImportModal, { props: { open: true }, global: { stubs: { ServerFilePicker: true } } })
  await flushPromises()
  return wrapper
}
const action = (key: string) => document.querySelector<HTMLButtonElement>('[data-action="' + key + '"]')!
const path = () => document.querySelector<HTMLInputElement>('#import-path')!

it('has hint path input and buttons', async () => {
  await show()
  expect(document.querySelector('[data-dialog="import"]')?.textContent).toContain('serverStr.importMsg')
  expect(path().placeholder).toBe('commonStr.filePath')
  expect(path().getAttribute('aria-label')).toBe('commonStr.filePath')
  expect(action('pick-path').tagName).toBe('BUTTON')
  expect(action('pick-path').getAttribute('aria-label')).toBe('commonStr.selectPath')
  expect(action('do-import').textContent).toBe('serverStr.importServer')
  expect(document.querySelector('.ant-modal-footer')?.textContent).toContain('commonStr.close')
})

it('picker writes path', async () => {
  const wrapper = await show()
  action('pick-path').click()
  await flushPromises()
  const picker = wrapper.getComponent(ServerFilePicker)
  expect(picker.props('open')).toBe(true)
  picker.vm.$emit('select', '/picked')
  await flushPromises()
  expect(path().value).toBe('/picked')
})

it('success shows backend message and emits imported', async () => {
  vi.mocked(importServer).mockResolvedValueOnce('done')
  const wrapper = await show()
  path().value = '/etc/nginx.conf'
  path().dispatchEvent(new Event('input'))
  action('do-import').click()
  await flushPromises()
  expect(importServer).toHaveBeenCalledWith('/etc/nginx.conf')
  expect(message.success).toHaveBeenCalledWith('done')
  expect(wrapper.emitted('imported')).toHaveLength(1)
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('failure shows backend message and stays open', async () => {
  vi.mocked(importServer).mockRejectedValueOnce(new ApiError('serverStr.fileNotExist'))
  const wrapper = await show()
  action('do-import').click()
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('serverStr.fileNotExist')
  expect(wrapper.emitted('close')).toBeUndefined()
  expect(wrapper.emitted('imported')).toBeUndefined()
})

it('double click imports once', async () => {
  vi.mocked(importServer).mockResolvedValueOnce('done')
  await show()
  action('do-import').click()
  action('do-import').click()
  await flushPromises()
  expect(importServer).toHaveBeenCalledTimes(1)
})

it('reopen clears path', async () => {
  const wrapper = await show()
  path().value = '/etc/nginx.conf'
  path().dispatchEvent(new Event('input'))
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(path().value).toBe('')
})
