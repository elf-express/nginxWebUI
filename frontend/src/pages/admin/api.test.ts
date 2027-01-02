import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  changePass, disableTotp, enableTotp, fetchAi, fetchDetail, fetchGroupTree, fetchPage, fetchTotpSecret, removeAdmins,
  resetLogo, saveAdmin, saveAi, setupTotp, testAi, testAuth, uploadLogo,
} from './api'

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

it('uses GET for account details and remote permissions', async () => {
  await fetchDetail('a')
  await fetchGroupTree()
  expect(request).toHaveBeenNthCalledWith(1, '/adminPage/admin/detail?id=a', expect.objectContaining({ method: 'GET' }))
  expect(request).toHaveBeenNthCalledWith(2, '/adminPage/admin/getGroupTree', expect.objectContaining({ method: 'GET' }))
})

it('uses POST for account writes and only sends selected groups for limited admins', async () => {
  const form = { id: 'a', name: 'name', api: false, parentId: ['one', 'two'] }
  await saveAdmin({ ...form, type: 1 })
  await saveAdmin({ ...form, type: 0 })
  await removeAdmins(['a', 'b'])
  const actual = request.mock.calls.map(([url, init]) => [url, init.method, Object.fromEntries(init.body)])
  expect(actual).toEqual([
    ['/adminPage/admin/addOver', 'POST', { id: 'a', name: 'name', api: 'false', type: '1', parentId: 'one,two' }],
    ['/adminPage/admin/addOver', 'POST', { id: 'a', name: 'name', api: 'false', type: '0', parentId: '' }],
    ['/adminPage/admin/del', 'POST', { id: 'a,b' }],
  ])
})

it('changes a password without sending a two-step verification state', async () => {
  await changePass('a', 'Abcd1234')
  const [url, init] = request.mock.calls[0]
  expect([url, init.method]).toEqual(['/adminPage/admin/changePassOver', 'POST'])
  expect([...init.body.keys()]).toEqual(['id', 'pass'])
  expect(init.body.get('id')).toBe('a')
  expect(init.body.get('pass') === 'Abcd1234').toBe(true)
})

it('fetches one TOTP secret by POSTing the account id', async () => {
  await fetchTotpSecret('a')
  const [url, init] = request.mock.calls[0]
  expect(url === '/adminPage/admin/totpSecret').toBe(true)
  expect(init.method).toBe('POST')
  expect(Object.fromEntries(init.body)).toEqual({ id: 'a' })
})

it('sends the TOTP code as text and returns the backend boolean', async () => {
  request.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, obj: false }) })
  expect(await testAuth('a', '001234')).toBe(false)
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('/adminPage/admin/testAuth')
  expect(init.method).toBe('POST')
  expect(Object.fromEntries(init.body)).toEqual({ id: 'a', code: '001234' })
})

it('sends the password only when adding', async () => {
  const form = { name: 'name', api: false, type: 0 as const, parentId: [] }
  await saveAdmin({ ...form, id: '' }, 'Abcd1234')
  await saveAdmin({ ...form, id: '' })
  await saveAdmin({ ...form, id: 'a' }, 'Abcd1234')
  const bodies = request.mock.calls.map(([, init]) => init.body)
  expect(bodies[0].get('pass') === 'Abcd1234').toBe(true)
  expect(bodies[1].has('pass')).toBe(false)
  expect(bodies[2].has('pass')).toBe(false)
})

it('opens a TOTP setup by POSTing the account id', async () => {
  const obj = { setupId: 's', key: 'k', qr: 'q' }
  request.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, status: '200', obj }) })
  const setup = await setupTotp('a')
  expect(setup.setupId === obj.setupId && setup.key === obj.key && setup.qr === obj.qr).toBe(true)
  const [url, init] = request.mock.calls[0]
  expect([url, init.method, Object.fromEntries(init.body)]).toEqual(['/adminPage/admin/totpSetup', 'POST', { id: 'a' }])
})

it('sends the setup and the code as text, and omits an unset code when turning off', async () => {
  expect(await enableTotp('a', 's', '001234')).toEqual({ ok: true })
  expect(await disableTotp('a', '001234')).toEqual({ ok: true })
  expect(await disableTotp('b')).toEqual({ ok: true })
  const actual = request.mock.calls.map(([url, init]) => [url, init.method, Object.fromEntries(init.body)])
  expect(actual).toEqual([
    ['/adminPage/admin/totpEnable', 'POST', { id: 'a', setupId: 's', code: '001234' }],
    ['/adminPage/admin/totpDisable', 'POST', { id: 'a', code: '001234' }],
    ['/adminPage/admin/totpDisable', 'POST', { id: 'b' }],
  ])
})

it.each([
  ['410', true],
  ['500', false],
])('reports a failed TOTP change with status %s as expired: %s', async (status, expired) => {
  request.mockResolvedValue({ ok: true, json: async () => ({ success: false, status, msg: 'reason' }) })
  expect(await enableTotp('a', 's', '001234')).toEqual({ ok: false, expired, msg: 'reason' })
  expect(await disableTotp('a', '001234')).toEqual({ ok: false, expired, msg: 'reason' })
})

it('returns an empty message when a failed TOTP change has none', async () => {
  request.mockResolvedValue({ ok: true, json: async () => ({ success: false, status: '500' }) })
  expect(await disableTotp('a')).toEqual({ ok: false, expired: false, msg: '' })
})

it('throws when the TOTP request itself fails', async () => {
  request.mockResolvedValue({ ok: false, status: 502 })
  await expect(enableTotp('a', 's', '001234')).rejects.toMatchObject({ status: 502 })
  await expect(disableTotp('a')).rejects.toMatchObject({ status: 502 })
})
