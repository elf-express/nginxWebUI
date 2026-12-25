import { describe, expect, it } from 'vitest'
import { isReleaseUrl, safeUpdate } from './seed'

describe('safeUpdate', () => {
  const root = 'https://github.com/elf-express/nginxWebUI/releases/'
  it('safeUpdate drops unsafe url', () => {
    expect(safeUpdate({ version: '9.9.9', url: 'javascript:alert(1)' })).toBeNull()
    expect(safeUpdate(null)).toBeNull()
    const update = { version: '9.9.9', url: root + 'tag/v9.9.9' }
    expect(safeUpdate(update)).toEqual(update)
  })

  it('rejects non-release links', () => {
    for (const url of ['https://example.test/a', 'javascript:alert(1)', root + '../../x', root + 'tag/v1?x=1']) {
      expect(safeUpdate({ version: '', url })).toBeNull()
    }
  })

  it('isReleaseUrl matches backend rule', () => {
    const url = root + 'tag/v9.9.9'
    expect(isReleaseUrl(url)).toBe(true)
    for (const bad of [url.replace('https', 'http'), url.replace('elf-express', 'cym1102'),
      url + '?x=1', url + '"', url + ' ', url + '#', url.replace('releases/', 'releasesX/'),
      url.replace('github.com', 'github.com.evil.test'), root + '../../other/x', root + './tag/v1', root, '']) {
      expect(isReleaseUrl(bad), bad).toBe(false)
    }
  })
})
