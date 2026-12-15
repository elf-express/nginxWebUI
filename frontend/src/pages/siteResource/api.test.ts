import { beforeEach, expect, it, vi } from 'vitest'
import { get, post, upload } from '../../shared/http'
import {
  cleanWww, fetchPageData, fetchPassword, fetchWww, fileNameOf, isZipPath, removePasswords, removeWww, savePassword, saveWww, uploadZip,
} from './api'

vi.mock('../../shared/http', () => ({ get: vi.fn(), post: vi.fn(), upload: vi.fn(), fileForm: (file: File) => ({ file }) }))

beforeEach(() => vi.clearAllMocks())

it('calls the site resource endpoints', async () => {
  await fetchPageData({ curr: 1 })
  expect(get).toHaveBeenLastCalledWith('/adminPage/siteResource/pageData', { curr: 1 })
  await fetchPageData({ curr: 2, limit: 20 })
  expect(get).toHaveBeenLastCalledWith('/adminPage/siteResource/pageData', { curr: 2, limit: 20 })
  const file = new File(['x'], 'a.zip')
  await uploadZip(file)
  expect(upload).toHaveBeenLastCalledWith('/adminPage/main/upload', { file })
  await fetchWww('w1')
  expect(post).toHaveBeenLastCalledWith('/adminPage/www/detail', { id: 'w1' })
  await saveWww({ id: '', dir: '/d', dirTemp: '/tmp/a.zip', extra: 1 } as never)
  expect(post).toHaveBeenLastCalledWith('/adminPage/www/addOver', { id: '', dir: '/d', dirTemp: '/tmp/a.zip' })
  await removeWww(['a', 'b'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/www/del', { id: 'a,b' })
  await cleanWww('a')
  expect(post).toHaveBeenLastCalledWith('/adminPage/www/clean', { id: 'a' })
  await fetchPassword('p1')
  expect(get).toHaveBeenLastCalledWith('/adminPage/password/detail', { id: 'p1' })
  await savePassword({ id: 'p1', name: 'n', pass: 'p', descr: 'd', path: 'x' } as never)
  expect(post).toHaveBeenLastCalledWith('/adminPage/password/addOver', { id: 'p1', name: 'n', pass: 'p', descr: 'd' })
  await removePasswords(['p1', 'p2'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/password/del', { id: 'p1,p2' })
})

it('isZipPath checks the last path segment like the old page', () => {
  expect(isZipPath('/tmp/site.zip')).toBe(true)
  expect(isZipPath('/tmp/site.zip.bak')).toBe(true)
  expect(isZipPath('/tmp/a.zip/site.txt')).toBe(false)
  expect(isZipPath('/tmp/site.txt')).toBe(false)
  expect(fileNameOf('/tmp/dir/site.zip')).toBe('site.zip')
})
