import { beforeEach, expect, it, vi } from 'vitest'
import { message } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from './http'
import { setMessages, t } from './i18n'
import { notifyError } from './notify'

vi.mock('ant-design-vue', () => ({ message: { error: vi.fn() } }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  setMessages({ 'commonStr.errorInfo': 'Error', 'commonStr.requestFailed': 'Request failed. Please refresh and try again' })
})

it('notifyError uses fallbackKey when backend gave no message', () => {
  notifyError(new ApiError(''), 'commonStr.requestFailed')
  expect(message.error).toHaveBeenCalledWith(t('commonStr.requestFailed'))
  expect(message.error).toHaveBeenCalledWith('Request failed. Please refresh and try again')
})

it('notifyError defaults to errorInfo', () => {
  notifyError(new Error('boom'))
  expect(message.error).toHaveBeenCalledWith('Error')
})

it('notifyError prefers backend message', () => {
  notifyError(new ApiError('Name exists'), 'commonStr.requestFailed')
  expect(message.error).toHaveBeenCalledWith('Name exists')
})

it('notifyError ignores SessionExpiredError', () => {
  notifyError(new SessionExpiredError('/adminPage/login'), 'commonStr.requestFailed')
  expect(message.error).not.toHaveBeenCalled()
})
