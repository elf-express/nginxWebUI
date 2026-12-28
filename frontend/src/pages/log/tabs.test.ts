import { expect, it } from 'vitest'
import { selectAfterRemove, tabLabels } from './tabs'

it('labels are file names', () => {
  expect(tabLabels(['/var/log/nginx/access.log', '/var/log/nginx/error.log'])).toEqual(['access.log', 'error.log'])
})

it('same names get the shortest distinguishing folder', () => {
  expect(tabLabels(['/var/log/nginx/error.log', '/var/log/nginx/access.log', '/home/nginxWebUI/log/error.log']))
    .toEqual(['nginx/error.log', 'access.log', 'log/error.log'])
})

it('goes up until the labels differ', () => {
  expect(tabLabels(['/srv/a/nginx/log/error.log', '/srv/b/nginx/log/error.log']))
    .toEqual(['a/nginx/log/error.log', 'b/nginx/log/error.log'])
})

it('each path stops at its own shortest folder', () => {
  expect(tabLabels(['/a/x/error.log', '/b/x/error.log', '/c/y/error.log']))
    .toEqual(['a/x/error.log', 'b/x/error.log', 'y/error.log'])
})

it.each([
  ['one path is the tail of another', ['/error.log', '/log/error.log'], ['/error.log', 'log/error.log']],
  ['identical paths', ['/log/error.log', '/log/error.log'], ['/log/error.log', '/log/error.log']],
  ['same folders, relative and absolute', ['log/error.log', '/log/error.log'], ['log/error.log', '/log/error.log']],
  ['Windows paths', ['C:\\nginx\\logs\\error.log', 'D:\\site\\error.log', 'D:\\site\\access.log'], ['logs/error.log', 'site/error.log', 'access.log']],
  ['paths without a file name', ['', '/', ''], ['', '/', '']],
  ['no paths', [], []],
])('handles %s', (_name, paths, labels) => {
  expect(tabLabels(paths)).toEqual(labels)
})

it('selectAfterRemove picks next, then previous, then nothing', () => {
  expect(selectAfterRemove(['a', 'b', 'c'], 'b')).toBe('c')
  expect(selectAfterRemove(['a', 'b', 'c'], 'c')).toBe('b')
  expect(selectAfterRemove(['a'], 'a')).toBeUndefined()
})
