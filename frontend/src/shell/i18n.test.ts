import { describe, expect, it } from 'vitest'
import { setMessages } from '../shared/i18n'
import { createTranslator, setShellMessages, t } from './i18n'

describe('shell i18n', () => {
  it('translator formats args and falls back to key', () => {
    const tr = createTranslator({ 'a.two': '{1}-{0}', 'a.block': 'server { listen 80; }' })
    expect(tr('a.two', 'x', 2)).toBe('2-x')
    expect(tr('a.two', 'x')).toBe('{1}-x')
    expect(tr('a.block')).toBe('server { listen 80; }')
    expect(tr('a.missing')).toBe('a.missing')
  })

  it('shell messages independent of shared i18n', () => {
    setShellMessages({ 'menuStr.basic': 'Basic' })
    setMessages({ 'menuStr.basic': 'X' })
    expect(t('menuStr.basic')).toBe('Basic')
  })

  it('shell keys use allowed prefixes', () => {
    const files = import.meta.glob(['./**/*.{ts,vue}', '!./**/*.test.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    const keys = Object.values(files).flatMap(source => [...source.matchAll(/['"`]([A-Za-z]+Str)\.\w+/g)].map(match => match[1]!))
    expect(keys.length).toBeGreaterThan(0)
    const allowed = ['shellStr', 'commonStr', 'menuStr', 'geoipStr', 'nginxStr', 'aiStr', 'baseStr']
    expect([...new Set(keys)].filter(prefix => !allowed.includes(prefix))).toEqual([])
  })
})
