import { flushPromises, mount } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { notifyError } from '../../shared/notify'
import OperateLogPage from './OperateLogPage.vue'

vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))

const row = { id: '1', adminName: 'root', createTime: '2000-01-01 01:02:03' }
const result = { records: [row], curr: 1, count: 1, limit: 20 }
const response = (obj: unknown) => ({ ok: true, json: async () => ({ success: true, obj }) })
const request = vi.fn()

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('fetch', request.mockResolvedValueOnce(response(result)))
})

afterEach(() => {
  request.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('keeps the session limit and reloads page one after confirm', async () => {
  const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  const wrapper = mount(OperateLogPage)
  await flushPromises()
  expect(request).toHaveBeenCalledWith('/adminPage/operateLog/pageData?curr=1', expect.anything())
  await wrapper.get('.spa-toolbar button').trigger('click')
  expect(request).toHaveBeenCalledOnce()
  request.mockResolvedValueOnce(response(null)).mockResolvedValueOnce(response({ ...result, records: [], count: 0 }))
  await confirm.mock.calls[0][0].onOk!()
  expect(request).toHaveBeenCalledWith('/adminPage/operateLog/delAll', expect.objectContaining({ method: 'POST' }))
  expect(request).toHaveBeenLastCalledWith('/adminPage/operateLog/pageData?curr=1&limit=20', expect.anything())
  expect(wrapper.text()).toContain('commonStr.noData')
  wrapper.unmount()
})

it('reports a failed detail request and missing jsdifflib', async () => {
  const wrapper = mount(OperateLogPage)
  await flushPromises()
  const error = new Error('offline')
  request.mockRejectedValueOnce(error)
  await wrapper.get('tbody button').trigger('click')
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(error)
  request.mockResolvedValueOnce(response({ beforeConf: 'old', afterConf: 'new' }))
  await wrapper.get('tbody button').trigger('click')
  await flushPromises()
  expect(document.querySelector('.ant-modal .diff-output')?.textContent).toBe('commonStr.errorInfo')
  expect(document.querySelector('.ant-modal .ant-modal-title')?.textContent).toBe('bakStr.compare')
  wrapper.unmount()
})
