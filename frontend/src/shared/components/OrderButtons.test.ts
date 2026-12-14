import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { post } from '../http'
import { notifyError } from '../notify'
import { setOrder } from '../order'
import OrderButtons from './OrderButtons.vue'

vi.mock('../http', async importOriginal => ({ ...await importOriginal<typeof import('../http')>(), post: vi.fn() }))
vi.mock('../notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => vi.clearAllMocks())

const buttons = (w: ReturnType<typeof mount>) => w.findAll('button')

it('setOrder posts id and count', async () => {
  await setOrder('/adminPage/upstream', '3', 1)
  expect(post).toHaveBeenCalledWith('/adminPage/upstream/setOrder', { id: '3', count: 1 })
})

it('up sends upCount and down sends negative', async () => {
  const wrapper = mount(OrderButtons, { props: { endpoint: '/adminPage/stream', id: '7', upCount: -1 } })
  expect(buttons(wrapper).map(b => b.text())).toEqual(['commonStr.up', 'commonStr.down'])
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
