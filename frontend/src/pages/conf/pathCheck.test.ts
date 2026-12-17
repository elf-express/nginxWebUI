import { expect, it } from 'vitest'
import { checkPaths } from './pathCheck'
const paths = { nginxPath: '', nginxExe: '', nginxDir: '' }
it('path required first', () => {
  expect(checkPaths(paths, 'all')).toBe('confStr.jserror2')
  expect(checkPaths(paths, 'path')).toBe('confStr.jserror2')
})
it('exe required', () => {
  expect(checkPaths({ ...paths, nginxPath: '/conf' }, 'all')).toBe('confStr.jserror3')
})
it('dir required when exe has slash or backslash', () => {
  for (const nginxExe of ['/usr/bin/nginx', 'bin\\nginx']) {
    expect(checkPaths({ ...paths, nginxPath: '/conf', nginxExe }, 'all')).toBe('confStr.jserror4')
  }
})
it('all ok', () => {
  expect(checkPaths({ ...paths, nginxPath: '/conf' }, 'path')).toBeNull()
  expect(checkPaths({ ...paths, nginxPath: '/conf', nginxExe: 'nginx' }, 'all')).toBeNull()
})
