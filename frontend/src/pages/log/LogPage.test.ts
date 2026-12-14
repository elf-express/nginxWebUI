import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import { get, post } from '../../shared/http'
import { download } from '../../shared/download'
import { notifyError } from '../../shared/notify'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import LogPage from './LogPage.vue'

vi.mock('../../shared/http', () => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../../shared/download', () => ({ download: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))

const record = { id: 'a&b#', path: '/server/log' }
const result = { records: [record], count: 1, limit: 10, curr: 1 }
const mountPage = () => mount(LogPage, { global: { stubs: { ServerFilePicker: true } } })
let page: ReturnType<typeof mountPage>

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.mocked(get).mockImplementation(async () => ({ ...result, records: [record] }))
  page = mountPage()
  await flushPromises()
})

afterEach(() => {
  page.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function click(key: string) {
  await page.findAll('button').find(button => button.text() === key)!.trigger('click')
  await flushPromises()
}

async function submit() {
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
}

it('uses the selected server file when adding and reloads after save', async () => {
  await click('logStr.add')
  await submit()
  expect(message.warning).toHaveBeenCalledWith('commonStr.noDir')
  expect(post).not.toHaveBeenCalled()
  document.querySelector<HTMLButtonElement>('button[aria-label="commonStr.selectFile"]')!.click()
  await flushPromises()
  const picker = page.getComponent(ServerFilePicker)
  expect(picker.props('open')).toBe(true)
  picker.vm.$emit('select', '/chosen')
  picker.vm.$emit('close')
  await flushPromises()
  await submit()
  expect(post).toHaveBeenCalledWith('/adminPage/log/addOver', { id: '', path: '/chosen' })
  expect(get).toHaveBeenCalledTimes(2)
})

it('keeps the editor open on save error and reports detail errors', async () => {
  const error = new Error('failed')
  vi.mocked(get).mockRejectedValueOnce(error).mockResolvedValueOnce(record)
  await click('commonStr.edit')
  expect(notifyError).toHaveBeenCalledWith(error)
  await click('commonStr.edit')
  expect(get).toHaveBeenCalledWith('/adminPage/log/detail', { id: record.id })
  vi.mocked(post).mockRejectedValueOnce(error)
  await submit()
  expect(notifyError).toHaveBeenCalledTimes(2)
  expect(document.querySelector<HTMLInputElement>('#log-path')!.value).toBe(record.path)
  document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
  await flushPromises()
  expect(document.querySelector('#log-path')).toBeNull()
})

it('confirms removal before deleting and clears stale selections', async () => {
  await page.get('tbody input[type=checkbox]').setValue(true)
  await click('commonStr.delAll')
  expect(post).not.toHaveBeenCalled()
  await vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  expect(post).toHaveBeenCalledWith('/adminPage/log/del', { id: record.id })
  await click('commonStr.delAll')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  await click('commonStr.del')
  await vi.mocked(Modal.confirm).mock.calls[1][0].onOk!()
  expect(post).toHaveBeenCalledTimes(2)
})

it('downloads and opens the same encoded id', async () => {
  await click('logStr.download')
  expect(download).toHaveBeenCalledWith('/adminPage/log/down', { id: record.id })
  await click('logStr.tail')
  expect(document.querySelector('iframe')!.getAttribute('src')).toBe('/adminPage/log/tail?id=a%26b%23')
  document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
  await flushPromises()
  expect(document.querySelector('iframe')).toBeNull()
})
