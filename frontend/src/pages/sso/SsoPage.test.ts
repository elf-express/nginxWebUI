import { flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { callbackUrlOf } from './api'
import SsoPage from './SsoPage.vue'

const fields = { codeUrl: 'code', tokenUrl: 'token', userinfoUrl: 'info', jsonpath: '$.user', clientID: 'id' }
const response = (obj: unknown) => ({ ok: true, json: async () => ({ success: true, obj }) })
const request = vi.fn()

beforeEach(() => {
  vi.stubGlobal('fetch', request)
})

afterEach(() => {
  request.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('callbackUrlOf builds code url', () => {
  expect(callbackUrlOf('https://example.org:8080')).toBe('https://example.org:8080/adminPage/sso/code')
})

it('secret field empty and shows set state', async () => {
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  expect((wrapper.get('input[type="password"]').element as HTMLInputElement).value).toBe('')
  expect(wrapper.find('.ant-input-password-icon').exists()).toBe(false)
  expect(wrapper.text()).toContain('ssoStr.clientSecretSet')
  wrapper.unmount()
})

it('submit omits clientSecretSet and shows success', async () => {
  const success = vi.spyOn(message, 'success').mockImplementation(vi.fn())
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: false }))
    .mockResolvedValueOnce(response(null))
    .mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  expect(wrapper.text()).toContain('ssoStr.clientSecretUnset')
  await wrapper.get('input[type="password"]').setValue('new-value')
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(request).toHaveBeenNthCalledWith(2, '/adminPage/sso/save', expect.objectContaining({ method: 'POST' }))
  expect(Object.fromEntries(request.mock.calls[1][1].body)).toEqual({
    ...fields, clientSecret: 'new-value', callbackUrl: callbackUrlOf(location.origin),
  })
  expect(success).toHaveBeenCalledWith('ssoStr.success')
  expect(request).toHaveBeenLastCalledWith('/adminPage/sso/pageData', expect.anything())
  expect(wrapper.text()).toContain('ssoStr.clientSecretSet')
  expect((wrapper.get('input[type="password"]').element as HTMLInputElement).value).toBe('')
  wrapper.unmount()
})

it('callback url is editable', async () => {
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
    .mockResolvedValueOnce(response(null))
    .mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
  const typed = 'https://sso.example.test/adminPage/sso/code'
  const wrapper = mount(SsoPage)
  await flushPromises()
  const callback = wrapper.get<HTMLInputElement>('#callbackUrl')
  expect(callback.element.value).toBe(callbackUrlOf(location.origin))
  await callback.setValue(typed)
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(Object.fromEntries(request.mock.calls[1][1].body)).toEqual({ ...fields, clientSecret: '', callbackUrl: typed })
  expect(callback.element.value).toBe(typed)
  expect(callback.attributes('readonly')).toBeUndefined()
  wrapper.unmount()
})

it('shows needsResave notice until settings are saved', async () => {
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  request.mockResolvedValueOnce(response({ ...fields, needsResave: true }))
    .mockResolvedValueOnce(response(null))
    .mockResolvedValueOnce(response({ ...fields, needsResave: false }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  expect(wrapper.text()).toContain('ssoStr.needsResave')
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(request.mock.calls[1][1].body.has('needsResave')).toBe(false)
  expect(wrapper.text()).not.toContain('ssoStr.needsResave')
  wrapper.unmount()
})

it.each([['false', { needsResave: false }], ['missing', {}]])('hides notice when needsResave is %s', async (_, flag) => {
  const error = vi.spyOn(console, 'error')
  request.mockResolvedValueOnce(response({ ...fields, ...flag }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  expect(wrapper.text()).not.toContain('ssoStr.needsResave')
  expect(error).not.toHaveBeenCalled()
  wrapper.unmount()
})

const savedCallback = 'https://saved.example.test/adminPage/sso/code'
const typedCallback = 'https://typed.example.test/adminPage/sso/code'
const missingCallbacks: [string, { callbackUrl?: string }][] = [
  ['empty', { callbackUrl: '' }],
  ['blank', { callbackUrl: '   ' }],
  ['missing', {}],
]

it('prefills the saved callback url', async () => {
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true, callbackUrl: savedCallback }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('#callbackUrl').element.value).toBe(savedCallback)
  wrapper.unmount()
})

it.each(missingCallbacks)('prefills the current origin when the saved callback is %s', async (_, saved) => {
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true, ...saved }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('#callbackUrl').element.value).toBe(callbackUrlOf(location.origin))
  wrapper.unmount()
})

it('shows the saved callback after saving', async () => {
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  const next = 'https://next.example.test/adminPage/sso/code'
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true, callbackUrl: savedCallback }))
    .mockResolvedValueOnce(response(null))
    .mockResolvedValueOnce(response({ ...fields, clientSecretSet: true, callbackUrl: next }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  await wrapper.get<HTMLInputElement>('#callbackUrl').setValue(typedCallback)
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('#callbackUrl').element.value).toBe(next)
  wrapper.unmount()
})

it.each(missingCallbacks)('keeps the typed callback when the reload has none: %s', async (_, reloaded) => {
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true, callbackUrl: savedCallback }))
    .mockResolvedValueOnce(response(null))
    .mockResolvedValueOnce(response({ ...fields, clientSecretSet: true, ...reloaded }))
  const wrapper = mount(SsoPage)
  await flushPromises()
  await wrapper.get<HTMLInputElement>('#callbackUrl').setValue(typedCallback)
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(request).toHaveBeenCalledTimes(3)
  expect(wrapper.get<HTMLInputElement>('#callbackUrl').element.value).toBe(typedCallback)
  wrapper.unmount()
})

it.each([['empty', ''], ['blank', '   ']])('refuses a blank callback url: %s', async (_, blank) => {
  const error = vi.spyOn(message, 'error').mockImplementation(vi.fn())
  const success = vi.spyOn(message, 'success').mockImplementation(vi.fn())
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
    .mockResolvedValueOnce(response(null))
    .mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
  const wrapper = mount(SsoPage)
  await flushPromises()

  await wrapper.get<HTMLInputElement>('#callbackUrl').setValue(blank)
  await wrapper.get('button').trigger('click')
  await flushPromises()

  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenLastCalledWith('/adminPage/sso/pageData', expect.anything())
  expect(request.mock.calls.map(([url]) => url)).not.toContain('/adminPage/sso/save')
  expect(error.mock.calls).toEqual([['ssoStr.callbackRequired']])
  expect(success).toHaveBeenCalledTimes(0)
  expect(wrapper.get('button').classes()).not.toContain('ant-btn-loading')
  expect(wrapper.get<HTMLInputElement>('#callbackUrl').element.value).toBe(blank)
  expect(Object.fromEntries(
    Object.keys(fields).map((key) => [key, wrapper.get<HTMLInputElement>(`#${key}`).element.value]),
  )).toEqual(fields)
  wrapper.unmount()
})

it('saves with other fields cleared', async () => {
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  request.mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
    .mockResolvedValueOnce(response(null))
    .mockResolvedValueOnce(response({ ...fields, clientSecretSet: true }))
  const cleared = { codeUrl: '', tokenUrl: '', userinfoUrl: '', jsonpath: '', clientID: '' }
  const wrapper = mount(SsoPage)
  await flushPromises()

  for (const key of Object.keys(cleared)) await wrapper.get<HTMLInputElement>(`#${key}`).setValue('')
  await wrapper.get('button').trigger('click')
  await flushPromises()

  expect(request).toHaveBeenNthCalledWith(2, '/adminPage/sso/save', expect.objectContaining({ method: 'POST' }))
  expect(Object.fromEntries(request.mock.calls[1][1].body)).toEqual({
    ...cleared, clientSecret: '', callbackUrl: callbackUrlOf(location.origin),
  })
  wrapper.unmount()
})
