import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchAi, saveAi, testAi } from './api'
import AiSettingCard from './AiSettingCard.vue'

vi.mock('./api', () => ({ fetchAi: vi.fn(), saveAi: vi.fn(), testAi: vi.fn() }))

enableAutoUnmount(afterEach)

const setting = { baseUrl: 'http://localhost/v1', model: 'model', timeoutSeconds: 30, hasApiKey: true }

function mountCard() {
  const wrapper = mount(AiSettingCard)
  function button(label: string) {
    return wrapper.findAll('button').find(element => element.text() === label)!
  }
  const save = () => button('aiStr.save')
  const test = () => button('aiStr.test')
  const fields = () => ['aiBaseUrl', 'aiModel', 'aiApiKey', 'aiClearKey', 'aiTimeout']
    .map(id => wrapper.get<HTMLInputElement>(`#${id}`).element)
  return { wrapper, save, test, fields }
}

beforeEach(() => {
  vi.resetAllMocks()
  setMessages({ 'aiStr.testOk': 'Connected: {0}' })
  vi.mocked(fetchAi).mockResolvedValue(setting)
  vi.spyOn(Modal, 'error').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'info').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
})

afterEach(() => {
  setMessages({})
  vi.restoreAllMocks()
})

it('disables the form fields and both buttons until settings are loaded', async () => {
  const { wrapper, save, test, fields } = mountCard()
  expect(save().attributes('disabled')).toBeDefined()
  expect(test().attributes('disabled')).toBeDefined()
  expect(fields().every(field => field.disabled)).toBe(true)
  await flushPromises()
  expect(save().attributes('disabled')).toBeUndefined()
  expect(test().attributes('disabled')).toBeUndefined()
  expect(fields().every(field => !field.disabled)).toBe(true)
  expect(wrapper.get('#aiApiKeyState').text()).toBe('aiStr.apiKeySet')
  expect(wrapper.get<HTMLInputElement>('#aiApiKey').element.value).toBe('')
})

it('keeps all fields disabled while saving and loading the updated settings', async () => {
  let finishSave!: () => void
  let finishReload!: (value: typeof setting) => void
  vi.mocked(saveAi).mockReturnValueOnce(new Promise<void>(resolve => { finishSave = resolve }))
  vi.mocked(fetchAi).mockResolvedValueOnce(setting)
    .mockReturnValueOnce(new Promise(resolve => { finishReload = resolve }))
  const { save, fields } = mountCard()
  await flushPromises()
  await save().trigger('click')
  expect(fields().every(field => field.disabled)).toBe(true)
  finishSave()
  await flushPromises()
  expect(fetchAi).toHaveBeenCalledTimes(2)
  expect(fields().every(field => field.disabled)).toBe(true)
  finishReload(setting)
  await flushPromises()
  expect(fields().every(field => !field.disabled)).toBe(true)
})

it.each([
  [new ApiError('backend error'), 'backend error'],
  [new ApiError(''), 'commonStr.errorInfo'],
])('keeps both buttons disabled and shows the load error', async (error, expected) => {
  vi.mocked(fetchAi).mockRejectedValueOnce(error)
  const { save, test } = mountCard()
  await flushPromises()
  expect(save().attributes('disabled')).toBeDefined()
  expect(test().attributes('disabled')).toBeDefined()
  expect(Modal.error).toHaveBeenCalledWith(expect.objectContaining({ content: expected }))
})

it.each(['5', '601'])('sends an out-of-range timeout of %s and displays the backend error', async value => {
  vi.mocked(saveAi).mockRejectedValueOnce(new ApiError('aiStr.invalidTimeout'))
  const { wrapper, save } = mountCard()
  await flushPromises()
  await wrapper.get('#aiTimeout').setValue(value)
  await save().trigger('click')
  await flushPromises()
  expect(saveAi).toHaveBeenCalledWith(expect.objectContaining({ timeoutSeconds: value }))
  expect(Modal.error).toHaveBeenCalledWith(expect.objectContaining({ content: 'aiStr.invalidTimeout' }))
  expect(fetchAi).toHaveBeenCalledTimes(1)
})

it('sends a blank timeout as an empty string and reloads the default', async () => {
  vi.mocked(fetchAi).mockResolvedValueOnce(setting).mockResolvedValueOnce({ ...setting, timeoutSeconds: 120 })
  const { wrapper, save } = mountCard()
  await flushPromises()
  const timeout = wrapper.get<HTMLInputElement>('#aiTimeout')
  await timeout.setValue('')
  await save().trigger('click')
  await flushPromises()
  expect(saveAi).toHaveBeenCalledWith(expect.objectContaining({ timeoutSeconds: '' }))
  expect(fetchAi).toHaveBeenCalledTimes(2)
  expect(timeout.element.value).toBe('120')
})

it('shows success, reloads settings and clears the key field and checkbox after saving', async () => {
  vi.mocked(fetchAi).mockResolvedValueOnce(setting).mockResolvedValueOnce({ ...setting, model: 'new-model', hasApiKey: false })
  const { wrapper, save } = mountCard()
  await flushPromises()
  const key = wrapper.get<HTMLInputElement>('#aiApiKey')
  const clear = wrapper.get<HTMLInputElement>('#aiClearKey')
  await key.setValue('new-key')
  await clear.setValue(true)
  await save().trigger('click')
  await flushPromises()
  expect(saveAi).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'new-key', clearApiKey: true }))
  expect(message.success).toHaveBeenCalledWith('aiStr.saved')
  expect(fetchAi).toHaveBeenCalledTimes(2)
  expect(key.element.value).toBe('')
  expect(clear.element.checked).toBe(false)
  expect(wrapper.get<HTMLInputElement>('#aiModel').element.value).toBe('new-model')
  expect(wrapper.get('#aiApiKeyState').text()).toBe('aiStr.apiKeyUnset')
})

it('shows loading during a test and displays the reply as text', async () => {
  const reply = '<b>$& OK</b>'
  let finish!: (reply: string) => void
  vi.mocked(testAi).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const { test } = mountCard()
  await flushPromises()
  await test().trigger('click')
  expect(test().classes()).toContain('ant-btn-loading')
  finish(reply)
  await flushPromises()
  expect(test().classes()).not.toContain('ant-btn-loading')
  expect(Modal.info).toHaveBeenCalledWith(expect.objectContaining({ content: `Connected: ${reply}` }))
})

it('shows a test failure and leaves the test button available', async () => {
  vi.mocked(testAi).mockRejectedValueOnce(new ApiError('unreachable'))
  const { test } = mountCard()
  await flushPromises()
  await test().trigger('click')
  await flushPromises()
  expect(test().classes()).not.toContain('ant-btn-loading')
  expect(Modal.error).toHaveBeenCalledWith(expect.objectContaining({ content: 'unreachable' }))
})

it('leaves session expiry handling to the shared request code', async () => {
  vi.mocked(fetchAi).mockRejectedValueOnce(new SessionExpiredError())
  const { save } = mountCard()
  await flushPromises()
  expect(save().attributes('disabled')).toBeDefined()
  expect(Modal.error).not.toHaveBeenCalled()
})
