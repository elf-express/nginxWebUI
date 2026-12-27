import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from './i18n'
import { nodeOutdatedMessage, showLoadFailure } from './loadFailure'

const KEY = 'shellStr.nodeOutdated'
const boot = (kind: 'local' | 'remote', messages: Record<string, string>): Response =>
  new Response(JSON.stringify({ success: true, obj: { brand: { hasLogo: false }, node: { kind, label: 'n' }, messages } }))

let target: HTMLElement

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><p id="old">old</p></div>'
  target = document.querySelector<HTMLElement>('#app')!
})

afterEach(() => {
  vi.unstubAllGlobals()
  setMessages({})
})

it('showLoadFailure renders built-in English', () => {
  showLoadFailure(target)

  expect(target.querySelectorAll('[data-load-failed][role="alert"]')).toHaveLength(1)
  expect(target.querySelector('[data-load-failed] p')?.textContent).toBe('Failed to load the page.')
  expect(target.querySelector('[data-load-failed] button[type="button"]')?.textContent).toBe('Reload')
})

it('showLoadFailure shows text literally and replaces old content', () => {
  const text = { message: '<b>x</b>', reload: '<b>y</b>' }

  showLoadFailure(target, text)
  showLoadFailure(target, text)

  expect(target.querySelectorAll('b')).toHaveLength(0)
  expect(target.querySelector('[data-load-failed] p')?.textContent).toBe('<b>x</b>')
  expect(target.querySelector('[data-load-failed] button')?.textContent).toBe('<b>y</b>')
  expect(target.querySelectorAll('[data-load-failed]')).toHaveLength(1)
  expect(target.children).toHaveLength(1)
})

it('reload button reloads the page', () => {
  // jsdom 的 location.reload 不能直接 spy，改換整個 window
  const reload = vi.fn()
  vi.stubGlobal('window', Object.create(window, { location: { value: { reload } } }))
  showLoadFailure(target)

  target.querySelector<HTMLButtonElement>('[data-load-failed] button')!.click()

  expect(reload).toHaveBeenCalledTimes(1)
})

it('nodeOutdatedMessage returns the master text on a remote node', async () => {
  // 頁面字典來自節點，同一個鍵的文字不同時要用主控的
  setMessages({ [KEY]: 'node text' })
  const fetcher = vi.fn().mockResolvedValue(boot('remote', { [KEY]: 'master text' }))
  vi.stubGlobal('fetch', fetcher)

  const message = await nodeOutdatedMessage()

  expect(message).toBe('master text')
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/adminPage/shell/bootstrap'])
})

it('nodeOutdatedMessage is null on local, failed bootstrap or missing key', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(boot('local', { [KEY]: 'master text' }))
    .mockResolvedValueOnce(new Response('{}', { status: 500 }))
    .mockResolvedValueOnce(boot('remote', {})))

  const local = await nodeOutdatedMessage()
  const failed = await nodeOutdatedMessage()
  const missing = await nodeOutdatedMessage()

  expect({ local, failed, missing }).toEqual({ local: null, failed: null, missing: null })
})
