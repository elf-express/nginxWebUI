import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { importData } from './api'
import ExportPage from './ExportPage.vue'

vi.mock('./api', () => ({ importData: vi.fn(), exportDataUrl: '/data', exportLogUrl: '/log' }))

const file = new File(['{}'], 'test.json')
const mountPage = () => mount(ExportPage)
let page: ReturnType<typeof mountPage>

beforeEach(() => {
  setMessages({ 'exportStr.confirm': 'Import?', 'exportStr.importSuccess': 'Done', 'exportStr.selectFile': 'Pick a file' })
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  for (const key of ['success', 'warning', 'error'] as const) vi.spyOn(message, key).mockImplementation(vi.fn())
  page = mountPage()
})

afterEach(() => {
  page.unmount()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function pick(value: File | null = file) {
  page.getComponent(FilePickButton).vm.$emit('picked', value)
}

function submit() {
  return vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
}

it('import warns selectFile when no file', () => {
  pick(null)
  expect(message.warning).toHaveBeenCalledWith('Pick a file')
  expect(Modal.confirm).not.toHaveBeenCalled()
})

it('import asks confirm then uploads and shows importSuccess', async () => {
  pick()
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'Import?' }))
  expect(importData).not.toHaveBeenCalled()
  await submit()
  expect(importData).toHaveBeenCalledWith(file)
  expect(message.success).toHaveBeenCalledWith('Done')
})

it('import shows backend error', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(importData).mockRejectedValueOnce(new ApiError('Invalid file'))
  pick()
  await submit()
  expect(message.error).toHaveBeenCalledWith('Invalid file')
  expect(message.success).not.toHaveBeenCalled()
})

it('import button disabled while uploading', async () => {
  let resolve!: () => void
  vi.mocked(importData).mockReturnValueOnce(new Promise<void>((done) => { resolve = done }))
  pick()
  const pending = submit()
  await nextTick()
  const button = page.getComponent(FilePickButton).get<HTMLButtonElement>('button')
  expect(button.element.disabled).toBe(true)
  await button.trigger('click')
  pick()
  expect(Modal.confirm).toHaveBeenCalledOnce()
  expect(importData).toHaveBeenCalledOnce()
  resolve()
  await pending
  expect(button.element.disabled).toBe(false)
})
