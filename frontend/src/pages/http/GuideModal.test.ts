import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import * as api from './api'
import FormModal from '../../shared/components/FormModal.vue'
import GuideModal from './GuideModal.vue'
import { defaultGuideForm, guidePayload } from './guide'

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

const show = () => mount(GuideModal, { props: { open: true }, global: { stubs } })
it('rows labels tips and units in order', () => {
  const w = show()
  expect(w.findAll('.guide-row')).toHaveLength(14)
  expect(w.text()).toMatch(
    /include mime.types.*httpStr.includeMime.*keepalive_timeout.*httpStr.second.*httpStr.timeout.*gzip_min_length.*KB.*client_max_body_size.*MB.*httpStr.webSocketTips/s,
  )
  expect(w.findAll('input[type=checkbox]')).toHaveLength(8)
})
it('reopen resets defaults', async () => {
  const w = show()
  await w.get('#guide-keepalive_timeout').setValue('zzz')
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  expect(w.get<HTMLInputElement>('#guide-keepalive_timeout').element.value).toBe('75')
})
it('submit sends guidePayload and emits saved', async () => {
  const w = show()
  w.getComponent(FormModal).vm.$emit('submit')
  await flushPromises()
  expect(api.saveGuide).toHaveBeenCalledWith(guidePayload(defaultGuideForm()))
  expect(w.emitted('saved')).toBeTruthy()
})
it('submit failure shows message', async () => {
  vi.mocked(api.saveGuide).mockRejectedValueOnce(new ApiError('bad'))
  const w = show()
  w.getComponent(FormModal).vm.$emit('submit')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('bad')
  expect(w.emitted('close')).toBeUndefined()
})
