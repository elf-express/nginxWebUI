import { expect, it, vi } from 'vitest'
import { post, postRaw } from './http'
import { listServerFiles, makeServerDir, normalizePath } from './serverFiles'

vi.mock('./http', () => ({ postRaw: vi.fn(), post: vi.fn() }))

it('normalizePath converts backslashes', () => {
  expect(normalizePath('C:\\a\\b.log')).toBe('C:/a/b.log')
})

it('listServerFiles omits id for root', async () => {
  await listServerFiles()
  expect(postRaw).toHaveBeenCalledWith('/adminPage/root/getList', {})
  await listServerFiles('/tmp/')
  expect(postRaw).toHaveBeenCalledWith('/adminPage/root/getList', { id: '/tmp/' })
  await makeServerDir('/tmp/', 'logs')
  expect(post).toHaveBeenCalledWith('/adminPage/root/mkdir', { dir: '/tmp/', name: 'logs' })
})
