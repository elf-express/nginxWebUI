import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import * as api from './api'
import MapSection from './MapSection.vue'
import BlockEditorModal from '../../shared/components/BlockEditorModal.vue'
import OrderButtons from '../../shared/components/OrderButtons.vue'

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

const row = { id: '1', header: 'map $x $y', body: '<b>x</b>\n  y', legacy: true, enable: true }
function show(maps = [row]) {
  return mount(MapSection, { props: { maps }, global: { stubs: { BlockEditorModal: true } } })
}
it('title count desc and add button', () => {
  expect(show().text()).toMatch(/httpMapStr.title.*1.*httpMapStr.desc.*httpMapStr.add/s)
})
it('legacy tag and literal body', () => {
  const w = show()
  expect(w.get('[data-map-id="1"] .map-legacy').attributes('title')).toBe('httpMapStr.legacyTip')
  expect(w.get('pre').element.textContent).toBe(row.body)
  expect(w.find('b').exists()).toBe(false)
})
it('empty shows noData', () => {
  expect(show([]).text()).toContain('commonStr.noData')
})
it('no order buttons', () => {
  expect(show().findComponent(OrderButtons).exists()).toBe(false)
})
it('map switch failure reverts', async () => {
  vi.mocked(api.setEnable).mockRejectedValueOnce(new ApiError('bad'))
  const w = show()
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(api.setEnable).toHaveBeenCalledWith('1', false)
  expect(w.get('[role=switch]').attributes('aria-checked')).toBe('true')
  expect(message.error).toHaveBeenCalledWith('bad')
})
it('add opens http editor with map prefix', async () => {
  const w = show()
  await w.get('[data-action=map-add]').trigger('click')
  expect(w.getComponent(BlockEditorModal).props()).toMatchObject({
    open: true,
    options: { kind: 'http', context: 'http-map', header: 'map ' },
  })
})
it('edit legacy opens with convertLegacy', async () => {
  vi.mocked(api.fetchMapDetail).mockResolvedValueOnce(row)
  const w = show()
  await w.get('[data-action=map-edit]').trigger('click')
  await flushPromises()
  expect(w.getComponent(BlockEditorModal).props()).toMatchObject({
    open: true,
    options: { convertLegacy: true, id: '1', body: row.body },
  })
})
it('delete confirm and cancel sends nothing', async () => {
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  const w = show()
  await w.get('[data-action=map-del]').trigger('click')
  expect(Modal.confirm).toHaveBeenCalled()
  expect(api.removeHttp).not.toHaveBeenCalled()
  await vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  expect(api.removeHttp).toHaveBeenCalledWith('1')
  expect(w.emitted('changed')).toBeTruthy()
})
it('saved emits changed', () => {
  const w = show()
  w.getComponent(BlockEditorModal).vm.$emit('saved', {})
  expect(w.emitted('changed')).toBeTruthy()
})
