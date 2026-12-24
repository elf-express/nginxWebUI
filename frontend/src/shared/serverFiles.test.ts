import { expect, it, vi } from 'vitest'
import { ApiError, post, postRaw } from './http'
import { listServerFiles, makeServerDir, normalizePath } from './serverFiles'

vi.mock('./http', async original => ({
  ...await original<typeof import('./http')>(), postRaw: vi.fn(), post: vi.fn(),
}))

it('normalizePath converts backslashes', () => {
  expect(normalizePath('C:\\a\\b.log')).toBe('C:/a/b.log')
})

it('listServerFiles omits id for root', async () => {
  vi.mocked(postRaw).mockResolvedValueOnce([]).mockResolvedValueOnce([])
  await listServerFiles()
  expect(postRaw).toHaveBeenCalledWith('/adminPage/root/getList', {})
  await listServerFiles('/tmp/')
  expect(postRaw).toHaveBeenCalledWith('/adminPage/root/getList', { id: '/tmp/' })
  await makeServerDir('/tmp/', 'logs')
  expect(post).toHaveBeenCalledWith('/adminPage/root/mkdir', { dir: '/tmp/', name: 'logs' })
})

it('listServerFiles returns the array as is', async () => {
  const files = [{ id: '/tmp/', name: 'tmp', isParent: 'true' }, { id: '/a.log', name: 'a.log', isParent: 'false' }]
  vi.mocked(postRaw).mockResolvedValueOnce(files)
  expect(await listServerFiles()).toBe(files)
})

const failure = () => listServerFiles().then(files => ({ resolved: files }), (error: unknown) => error)

it('listServerFiles throws ApiError with the backend msg', async () => {
  vi.mocked(postRaw).mockResolvedValueOnce({ success: false, status: '401', msg: 'x' })
  const error = await failure()
  expect(error).toBeInstanceOf(ApiError)
  expect((error as ApiError).message).toBe('x')
})

it('listServerFiles throws ApiError when the body is not an array', async () => {
  for (const body of [{ success: false }, { success: false, msg: 123 }, {}, null]) {
    vi.mocked(postRaw).mockResolvedValueOnce(body)
    const error = await failure()
    expect(error, JSON.stringify(body)).toBeInstanceOf(ApiError)
    expect((error as ApiError).message).toBe('')
  }
})
