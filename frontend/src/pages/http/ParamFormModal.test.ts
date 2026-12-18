import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import * as api from './api'
import FormModal from '../../shared/components/FormModal.vue'
import ParamFormModal from './ParamFormModal.vue'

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
const stubs = {
  FormModal: { props: ['open', 'title', 'submitting'], template: '<div v-if="open"><slot/></div>' },
}

function show(id?: string) {
  return mount(ParamFormModal, { props: { open: true, id }, global: { stubs } })
}
it('add title and empty fields', () => {
  const w = show()
  expect(w.getComponent(FormModal).props('title')).toBe('httpStr.add')
  for (const e of w.findAll('input,textarea')) expect((e.element as HTMLInputElement).value).toBe('')
})
it('edit loads detail and title edit', async () => {
  vi.mocked(api.fetchDetail).mockResolvedValueOnce({ id: '1', name: 'test' })
  const w = show('1')
  await flushPromises()
  expect(w.getComponent(FormModal).props('title')).toBe('httpStr.edit')
  expect(w.get<HTMLInputElement>('#http-name').element.value).toBe('test')
  w.getComponent(FormModal).vm.$emit('submit')
  await flushPromises()
  expect(api.saveParam).toHaveBeenCalledWith({ id: '1', name: 'test', value: '' })
  expect(w.emitted('saved')).toBeTruthy()
})
it.each(['missing obj', 'network error'])('detail %s shows errorInfo and closes', async (kind) => {
  if (kind === 'network error') vi.mocked(api.fetchDetail).mockRejectedValueOnce(new TypeError())
  const w = show('1')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(w.emitted('close')).toBeTruthy()
})
it('empty name warns noname and sends nothing', async () => {
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  const w = show()
  await w.get('#http-name').setValue(' ')
  w.getComponent(FormModal).vm.$emit('submit')
  expect(message.warning).toHaveBeenCalledWith('httpStr.noname')
  expect(api.saveParam).not.toHaveBeenCalled()
})
it('stale detail ignored after reopen', async () => {
  let resolve!: (v: { id: string; name: string }) => void
  vi.mocked(api.fetchDetail).mockReturnValueOnce(
    new Promise((r) => {
      resolve = r
    }),
  )
  const w = show('1')
  await w.setProps({ open: false })
  await w.setProps({ open: true, id: undefined })
  resolve({ id: '1', name: 'late' })
  await flushPromises()
  expect(w.get<HTMLInputElement>('#http-name').element.value).toBe('')
})
it('save failure shows backend message and stays open', async () => {
  vi.mocked(api.saveParam).mockRejectedValueOnce(new ApiError('m'))
  const w = show()
  await w.get('#http-name').setValue('ok')
  w.getComponent(FormModal).vm.$emit('submit')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('m')
  expect(w.emitted('close')).toBeUndefined()
})
it('double submit sends once', async () => {
  const w = show()
  await w.get('#http-name').setValue('ok')
  for (let i = 0; i < 2; i++) w.getComponent(FormModal).vm.$emit('submit')
  await flushPromises()
  expect(api.saveParam).toHaveBeenCalledTimes(1)
})
