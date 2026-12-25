import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError, get, SessionExpiredError } from './http'
import { notifyError } from './notify'
import { fetchCanWrite } from './role'

vi.mock('./http', async importOriginal => ({ ...await importOriginal<typeof import('./http')>(), get: vi.fn() }))
vi.mock('./notify', () => ({ notifyError: vi.fn() }))
beforeEach(() => vi.resetAllMocks())

it('asks the local role endpoint', async () => {
  vi.mocked(get).mockResolvedValueOnce({ superAdmin: true })
  await fetchCanWrite()
  expect(vi.mocked(get).mock.calls).toEqual([['/adminPage/protectionCert/role']])
})

it('true only for boolean true', async () => {
  vi.mocked(get).mockResolvedValueOnce({ superAdmin: true })
  expect(await fetchCanWrite()).toBe(true)
})

it.each([
  ['no obj', undefined],
  ['empty obj', {}],
  ['null', { superAdmin: null }],
  ['string true', { superAdmin: 'true' }],
  ['number 1', { superAdmin: 1 }],
  ['false', { superAdmin: false }],
])('other answers are read only', async (label, obj) => {
  vi.mocked(get).mockResolvedValueOnce(obj)
  expect(await fetchCanWrite(), label).toBe(false)
})

it.each([
  ['ApiError', new ApiError('denied', 500)],
  ['SessionExpiredError', new SessionExpiredError('/adminPage/login')],
  ['Error', new Error('network')],
])('any failure is read only', async (label, error) => {
  vi.mocked(get).mockRejectedValueOnce(error)
  expect(await fetchCanWrite(), label).toBe(false)
  expect(get).toHaveBeenCalledTimes(1)
  expect(notifyError, label).not.toHaveBeenCalled()
})
