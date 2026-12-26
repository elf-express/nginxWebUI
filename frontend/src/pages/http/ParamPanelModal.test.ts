import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as api from './api'
import type { HttpPageData } from './types'
import ParamPanelModal from './ParamPanelModal.vue'
import { type VNode } from 'vue'

vi.mock('./api')
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
function data(): HttpPageData {
  return {
    groups: ['base', 'geoip'].map((groupName) => ({
      groupName,
      displayName: groupName,
      description: 'description',
      moduleNote: groupName === 'geoip' ? 'module' : null,
      items: [1, 2].map((i) => ({
        id: groupName + i,
        name: '<b>x</b>',
        value: '<script>window.__x=1</script>',
        enable: i === 1,
      })),
    })),
    maps: [],
    lockedGroups: ['base'],
    mutexGroups: ['geoip'],
    missingRequiredModules: ['geoip'],
    isLinux: true,
  }
}

function show(page = data(), canWrite = true) {
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.mocked(api.saveEnable).mockResolvedValue({ success: true, status: '', obj: 'ok' })
  return mount(ParamPanelModal, {
    props: { open: true, data: page, canWrite },
    global: { stubs: { AModal: { template: '<div><slot/><slot name="footer"/></div>' } } },
  })
}
const save = '[data-action=panel-save]'
it('texts and buttons present', () => {
  const w = show()
  for (const k of ['Desc', 'GlobalHint', 'Note1', 'Note2', 'Note3', 'Phase2'])
    expect(w.text()).toContain('serverStr.httpParam' + k)
  expect(w.text()).toMatch(/commonStr.submit.*commonStr.close/s)
})
it('rows follow group order with name and value', () => {
  const w = show()
  expect(w.findAll('.panel-row').map((e) => e.attributes('data-http-id'))).toEqual([
    'base1',
    'base2',
    'geoip1',
    'geoip2',
  ])
  expect(w.get('.panel-row').text()).toMatch(/<b>x<\/b>.*<script>/s)
})
const first = '[data-http-id=geoip1] input'
it('count updates on toggle', async () => {
  const w = show()
  for (const value of [false, true]) {
    await w.get(first).setValue(value)
    expect(w.get('#httpParamCount').text()).toContain(value ? '2' : '1')
  }
})
it('locked rows disabled with named lock icon', () => {
  const w = show()
  expect(w.get<HTMLInputElement>('.panel-row input').element.disabled).toBe(true)
  expect(w.get('.panel-row [aria-label="serverStr.httpParamLockedTip"]').attributes('title')).toBe(
    'serverStr.httpParamLockedTip',
  )
})
it('module missing tag only when linux', () => {
  expect(show().findAll('.module-missing')).toHaveLength(2)
  expect(
    show({ ...data(), isLinux: false })
      .find('.module-missing')
      .exists(),
  ).toBe(false)
})
it('mutex overflow confirms and cancel sends nothing', async () => {
  const w = show()
  await w.get('[data-http-id=geoip2] input').setValue(true)
  await w.get(save).trigger('click')
  expect(Modal.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ content: 'serverStr.httpParamMutexWarn' }),
  )
  expect(api.saveEnable).not.toHaveBeenCalled()
})
it('success shows obj message and emits saved', async () => {
  const w = show()
  await w.get(save).trigger('click')
  await flushPromises()
  expect(api.saveEnable).toHaveBeenCalledWith(['base1', 'geoip1'])
  expect(message.success).toHaveBeenCalledWith('ok')
  expect(w.emitted('saved')).toBeTruthy()
})
it('failure shows literal three lines', async () => {
  const w = show()
  vi.mocked(api.saveEnable).mockResolvedValueOnce({
    success: false,
    status: '',
    msg: 'X<br>line1<br><img src=x onerror=window.__x=1>',
  })
  await w.get(save).trigger('click')
  await flushPromises()
  const content = vi.mocked(Modal.error).mock.calls[0][0].content as VNode
  const result = mount({ render: () => content })
  expect(result.get('pre').element.textContent).toBe('X\nline1\n<img src=x onerror=window.__x=1>')
  expect(result.find('img').exists()).toBe(false)
})
it('failure decodes escaped precheck output', async () => {
  const w = show()
  vi.mocked(api.saveEnable).mockResolvedValueOnce({
    success: false,
    status: '',
    msg: 'X<br>nginx: [emerg] unknown directive &quot;foo&quot; &lt;img src=x onerror=window.__x=1&gt;',
  })
  await w.get(save).trigger('click')
  await flushPromises()
  const content = vi.mocked(Modal.error).mock.calls[0][0].content as VNode
  const result = mount({ render: () => content })
  expect(result.get('pre').element.textContent).toBe('X\nnginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>')
  expect(result.find('img').exists()).toBe(false)
})
it('empty checked ids still saves', async () => {
  const w = show({ ...data(), groups: [] })
  await w.get(save).trigger('click')
  expect(api.saveEnable).toHaveBeenCalledWith([])
})
it('reopen resets from data', async () => {
  const w = show()
  await w.get(first).setValue(false)
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  expect(w.get<HTMLInputElement>(first).element.checked).toBe(true)
})
it('read only has no save and checkboxes are disabled', () => {
  const w = show(data(), false)
  expect(w.find(save).exists()).toBe(false)
  expect(w.findAll<HTMLInputElement>('.panel-row input').map((i) => i.element.disabled)).toEqual([
    true,
    true,
    true,
    true,
  ])
  expect(w.findAll<HTMLInputElement>('.panel-row input').map((i) => i.element.checked)).toEqual([
    true,
    false,
    true,
    false,
  ])
  expect(w.get('.panel-row').text()).toMatch(/<b>x<\/b>.*<script>/s)
})
