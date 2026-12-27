import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { post } from '../http'
import { notifyError } from '../notify'
import { setOrder } from '../order'
import IconAction from './IconAction.vue'
import OrderButtons from './OrderButtons.vue'

vi.mock('../http', async importOriginal => ({ ...await importOriginal<typeof import('../http')>(), post: vi.fn() }))
vi.mock('../notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => vi.clearAllMocks())

const buttons = (w: ReturnType<typeof mount>) => w.findAll('button')
const labels = (w: ReturnType<typeof mount>) => buttons(w).map(b => b.attributes('aria-label'))

it('setOrder posts id and count', async () => {
  await setOrder('/adminPage/upstream', '3', 1)
  expect(post).toHaveBeenCalledWith('/adminPage/upstream/setOrder', { id: '3', count: 1 })
})

it('up sends upCount and down sends negative', async () => {
  const wrapper = mount(OrderButtons, { props: { endpoint: '/adminPage/stream', id: '7', upCount: -1 } })
  expect(buttons(wrapper).map(b => b.text())).toEqual(['commonStr.up', 'commonStr.down'])
  expect(wrapper.findAllComponents(IconAction)).toHaveLength(0)
  expect(wrapper.find('.anticon').exists()).toBe(false)
  await buttons(wrapper)[0].trigger('click')
  await flushPromises()
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/setOrder', { id: '7', count: -1 })
  await buttons(wrapper)[1].trigger('click')
  await flushPromises()
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/setOrder', { id: '7', count: 1 })
  await wrapper.setProps({ upCount: 1 })
  await buttons(wrapper)[1].trigger('click')
  await flushPromises()
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/setOrder', { id: '7', count: -1 })
})

it('emits moved after success', async () => {
  let resolve!: () => void
  vi.mocked(post).mockReturnValueOnce(new Promise<void>(r => { resolve = r }))
  const wrapper = mount(OrderButtons, { props: { endpoint: '/adminPage/upstream', id: '7', upCount: 1 } })
  await buttons(wrapper)[0].trigger('click')
  await flushPromises()
  expect(wrapper.emitted('moved')).toBeUndefined()
  expect(buttons(wrapper).every(b => b.classes().includes('ant-btn-loading'))).toBe(true)
  resolve()
  await flushPromises()
  expect(wrapper.emitted('moved')).toHaveLength(1)
  expect(buttons(wrapper).some(b => b.classes().includes('ant-btn-loading'))).toBe(false)
})

it('failure notifies and does not emit moved', async () => {
  const err = new Error('x')
  vi.mocked(post).mockRejectedValueOnce(err)
  const wrapper = mount(OrderButtons, { props: { endpoint: '/adminPage/upstream', id: '7', upCount: 1 } })
  await buttons(wrapper)[1].trigger('click')
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(err)
  expect(wrapper.emitted('moved')).toBeUndefined()
})

it('icon mode shows arrows and sends the same counts', async () => {
  const wrapper = mount(OrderButtons, { props: { endpoint: '/adminPage/upstream', id: '7', upCount: 1, icon: true } })
  expect(labels(wrapper)).toEqual(['commonStr.up', 'commonStr.down'])
  expect(buttons(wrapper).map(b => b.text())).toEqual(['', ''])
  expect(buttons(wrapper)[0].find('.anticon-arrow-up').exists()).toBe(true)
  expect(buttons(wrapper)[1].find('.anticon-arrow-down').exists()).toBe(true)
  await buttons(wrapper)[0].trigger('click')
  await flushPromises()
  await buttons(wrapper)[1].trigger('click')
  await flushPromises()
  expect(vi.mocked(post).mock.calls).toEqual([
    ['/adminPage/upstream/setOrder', { id: '7', count: 1 }], ['/adminPage/upstream/setOrder', { id: '7', count: -1 }],
  ])
  expect(wrapper.emitted('moved')).toHaveLength(2)
})

it('icon mode loads both buttons while sending', async () => {
  let resolve!: () => void
  vi.mocked(post).mockReturnValueOnce(new Promise<void>(r => { resolve = r }))
  const wrapper = mount(OrderButtons, { props: { endpoint: '/adminPage/upstream', id: '7', upCount: 1, icon: true } })
  await buttons(wrapper)[0].trigger('click')
  await flushPromises()
  expect(buttons(wrapper).map(b => b.classes().includes('ant-btn-loading'))).toEqual([true, true])
  resolve()
  await flushPromises()
  expect(buttons(wrapper).map(b => b.classes().includes('ant-btn-loading'))).toEqual([false, false])
})

it.each([false, true])('disableUp and disableDown each stop one button (icon %s)', async (icon) => {
  const host = document.createElement('div')
  const wrapper = mount(OrderButtons, { props: { endpoint: '/adminPage/upstream', id: '7', upCount: 1, icon }, attachTo: host })
  // 停用時 Tooltip 會多包一層，findAll 不照畫面順序，改從 DOM 讀
  const disabled = () => [...host.querySelectorAll('button')].map(b => b.disabled)
  expect(disabled()).toEqual([false, false])
  await wrapper.setProps({ disableUp: true })
  expect(disabled()).toEqual([true, false])
  await wrapper.setProps({ disableUp: false, disableDown: true })
  expect(disabled()).toEqual([false, true])
})
