import { describe, expect, it } from 'vitest'
import { buildConfJson, encodeBase64 } from './confJson'

describe('confJson', () => {
  const subs = [{ name: 'one', conf: '1' }, { name: 'two', conf: '2' }]
  it('shape and order', () => {
    expect(buildConfJson('/conf', 'main', subs)).toEqual({
      nginxPath: '/conf', nginxContent: 'bWFpbg==', subName: ['one', 'two'], subContent: ['MQ==', 'Mg=='],
    })
  })
  it('collapsed sub edits included', () => {
    const changed = [subs[0], { ...subs[1], conf: 'updated' }]
    expect(atob(buildConfJson('', '', changed).subContent[1])).toBe('updated')
  })
  it('base64 matches utf8 buffer', () => {
    for (const s of ['中文 server {}', '😀', 'a\r\nb', '', '中'.repeat(200000)]) {
      expect(encodeBase64(s)).toBe(Buffer.from(s, 'utf8').toString('base64'))
    }
  })
  it('empty subs are empty arrays', () => {
    expect(buildConfJson('', '', [])).toMatchObject({ subName: [], subContent: [] })
  })
})
