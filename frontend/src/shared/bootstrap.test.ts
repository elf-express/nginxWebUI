import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { bootstrap, legacyUrl } from './bootstrap'
import { loadMessages } from './i18n'

// 和真的字典一樣：載入成功後 t()／te() 才查得到
const { messages } = vi.hoisted(() => ({ messages: new Map<string, string>() }))
vi.mock('./i18n', () => ({
  loadMessages: vi.fn(async () => {
    messages.set('spaStr.loadFailed', '頁面資料載入失敗')
    messages.set('spaStr.reload', '重新載入')
    return 'zh'
  }),
  t: (key: string) => messages.get(key) ?? key,
  te: (key: string) => messages.has(key),
}))

beforeEach(() => {
  messages.clear()
  document.body.innerHTML = '<div id="app"></div>'
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.history.replaceState(null, '', '/adminPage/basic')
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('保留原有參數並加上 legacy=1', () => {
  expect(legacyUrl({ pathname: '/adminPage/basic', search: '' } as Location)).toBe('/adminPage/basic?legacy=1')
  expect(legacyUrl({ pathname: '/adminPage/basic', search: '?a=1' } as Location)).toBe('/adminPage/basic?a=1&legacy=1')
})

it('setup error before first mount shows the failure block', async () => {
  const Broken = defineComponent({
    setup() {
      throw new Error('boom')
    },
  })

  await bootstrap(Broken)

  expect(document.querySelector('#app [data-load-failed] p')?.textContent).toBe('頁面資料載入失敗')
  expect(document.querySelector('#app [data-load-failed] button')?.textContent).toBe('重新載入')
  expect(window.location.pathname + window.location.search).toBe('/adminPage/basic')
})

it('child setup error leaves only the failure block', async () => {
  const Broken = defineComponent({
    setup() {
      throw new Error('boom')
    },
  })

  await bootstrap(defineComponent(() => () => h('main', { id: 'page' }, [h('h1', 'title'), h(Broken)])))

  const children = document.querySelector('#app')!.children
  expect(children).toHaveLength(1)
  expect(children[0].matches('[data-load-failed]')).toBe(true)
})

it('custom onFail is called instead of the default block', async () => {
  const onFail = vi.fn()
  const Broken = defineComponent({
    setup() {
      throw new Error('boom')
    },
  })

  await bootstrap(defineComponent(() => () => h('main', { id: 'page' }, [h(Broken)])), '#app', onFail)

  expect(onFail).toHaveBeenCalledExactlyOnceWith()
  expect(document.querySelectorAll('[data-load-failed]')).toHaveLength(0)
  expect(document.querySelector('#page')).toBeNull()
})

it('errors after mount are only logged', async () => {
  const Page = defineComponent({
    setup() {
      return () =>
        h('button', {
          id: 'trigger',
          onClick: () => {
            throw new Error('late')
          },
        })
    },
  })
  await bootstrap(Page)

  document.querySelector<HTMLButtonElement>('#trigger')!.click()

  expect(document.querySelectorAll('[data-load-failed]')).toHaveLength(0)
  expect(document.querySelector('#trigger')).not.toBeNull()
  expect(console.error).toHaveBeenCalled()
})

it('custom loader replaces dictionary request', async () => {
  const replace = vi.fn()
  const load = vi.fn().mockResolvedValue(undefined)
  vi.mocked(loadMessages).mockClear()

  await bootstrap(defineComponent(() => () => h('p', { id: 'page' }, 'ready')), '#app', replace, load)

  expect(load).toHaveBeenCalledTimes(1)
  expect(loadMessages).not.toHaveBeenCalled()
  expect(document.querySelector('#page')?.textContent).toBe('ready')
  expect(replace).not.toHaveBeenCalled()
})

it('custom loader failure shows built-in English', async () => {
  window.history.replaceState(null, '', '/adminPage/login?x=1')
  // 字典只有其中一個鍵時也不混用兩種語言
  const load = () => {
    messages.set('spaStr.loadFailed', '頁面資料載入失敗')
    return Promise.reject(new Error('down'))
  }

  await bootstrap(defineComponent(() => () => h('p', { id: 'page' })), '#app', undefined, load)

  expect(document.querySelector('#app [data-load-failed] p')?.textContent).toBe('Failed to load the page.')
  expect(document.querySelector('#app [data-load-failed] button')?.textContent).toBe('Reload')
  expect(window.location.pathname + window.location.search).toBe('/adminPage/login?x=1')
  expect(document.querySelector('#page')).toBeNull()
})
