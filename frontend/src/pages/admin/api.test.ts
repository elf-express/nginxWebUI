import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchAi, fetchPage, resetLogo, saveAi, testAi, uploadLogo } from './api'

const request = vi.fn()

beforeEach(() => {
  request.mockReset()
  request.mockResolvedValue({ ok: true, json: async () => ({ success: true }) })
  vi.stubGlobal('fetch', request)
})

afterEach(() => vi.unstubAllGlobals())

it('passes curr and limit and omits an unset limit', async () => {
  await fetchPage({ curr: 3, limit: 20 })
  await fetchPage({ curr: 1 })
  expect(request).toHaveBeenNthCalledWith(1, '/adminPage/admin/pageData?curr=3&limit=20', expect.objectContaining({ method: 'GET' }))
  expect(request).toHaveBeenNthCalledWith(2, '/adminPage/admin/pageData?curr=1', expect.objectContaining({ method: 'GET' }))
})

it('sends the logo in the file field of a multipart request', async () => {
  const file = new File(['image'], 'logo.png', { type: 'image/png' })
  await uploadLogo(file)
  expect(request).toHaveBeenCalledWith('/adminPage/admin/uploadLogo', expect.objectContaining({ method: 'POST' }))
  const body = request.mock.calls[0][1].body
  expect(body).toBeInstanceOf(FormData)
  expect(body.get('file')).toBe(file)
})

it('uses POST for reset and the AI endpoints', async () => {
  await resetLogo()
  await fetchAi()
  await saveAi({ baseUrl: 'http://localhost/v1', model: 'model', apiKey: '', timeoutSeconds: '', clearApiKey: false })
  await testAi()
  const endpoints = ['resetLogo', 'getAiSetting', 'updateAiSetting', 'testAi']
  expect(request.mock.calls.map(([url]) => url)).toEqual(endpoints.map(endpoint => '/adminPage/admin/' + endpoint))
  expect(request.mock.calls.every(([, init]) => init.method === 'POST')).toBe(true)
  expect(Object.fromEntries(request.mock.calls[2][1].body)).toEqual({
    baseUrl: 'http://localhost/v1', model: 'model', apiKey: '', timeoutSeconds: '', clearApiKey: 'false',
  })
})
