import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchPageData, importData } from './api'
import ExportPage from './ExportPage.vue'

vi.mock('./api', () => ({
  importData: vi.fn(),
  fetchPageData: vi.fn(),
  exportDataUrl: '/data',
  exportLogUrl: '/log',
}))

const { notifyError } = vi.hoisted(() => ({ notifyError: vi.fn() }))
vi.mock('../../shared/notify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/notify')>()
  return {
    ...actual,
    notifyError: (err: unknown, fallbackKey?: string) => {
      notifyError(err)
      return actual.notifyError(err, fallbackKey)
    },
  }
})

const file = new File(['{}'], 'test.json')
const mountPage = () => mount(ExportPage)
let page: ReturnType<typeof mountPage>

function findButton(text: string) {
  return page.findAll('button').find((button) => button.text().includes(text))
}

beforeEach(async () => {
  setMessages({
    'exportStr.confirm': 'Import?',
    'exportStr.importSuccess': 'Done',
    'exportStr.selectFile': 'Pick a file',
    'exportStr.dExport': 'Export data',
    'exportStr.dImport': 'Import data',
    'exportStr.lExport': 'Export log',
    'exportStr.noPermission': 'No permission',
  })
  vi.mocked(fetchPageData).mockResolvedValue({ superAdmin: true })
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  for (const key of ['success', 'warning', 'error'] as const) vi.spyOn(message, key).mockImplementation(vi.fn())
  page = mountPage()
  await flushPromises()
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

it('restricted admin sees notice instead of data buttons', async () => {
  page.unmount()
  vi.mocked(fetchPageData).mockResolvedValueOnce({ superAdmin: false })
  page = mountPage()
  await flushPromises()
  expect(findButton('Export data')).toBeUndefined()
  expect(findButton('Import data')).toBeUndefined()
  const notice = page.find('[data-role="export-no-permission"]')
  expect(notice.exists()).toBe(true)
  expect(notice.text()).toBe('No permission')
  expect(findButton('Export log')).toBeDefined()
})

it('page data failure notifies and hides data buttons', async () => {
  page.unmount()
  vi.mocked(fetchPageData).mockRejectedValueOnce(new ApiError('x'))
  page = mountPage()
  await flushPromises()
  expect(notifyError).toHaveBeenCalledOnce()
  expect(findButton('Export data')).toBeUndefined()
  expect(findButton('Import data')).toBeUndefined()
  expect(page.find('[data-role="export-no-permission"]').exists()).toBe(false)
  expect(findButton('Export log')).toBeDefined()
})

it('nothing shown before page data resolves', async () => {
  page.unmount()
  vi.mocked(fetchPageData).mockReturnValueOnce(new Promise(() => {}))
  page = mountPage()
  await flushPromises()
  expect(findButton('Export data')).toBeUndefined()
  expect(findButton('Import data')).toBeUndefined()
  expect(page.find('[data-role="export-no-permission"]').exists()).toBe(false)
  expect(findButton('Export log')).toBeDefined()
})
