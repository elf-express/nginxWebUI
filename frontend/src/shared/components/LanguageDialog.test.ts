import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../http'
import LanguageDialog from './LanguageDialog.vue'
import { changeLanguage, type LangCode } from './languageDialog'

vi.mock('./languageDialog', async (importOriginal) => ({
  ...await importOriginal<typeof import('./languageDialog')>(), changeLanguage: vi.fn(),
}))

// languageDialog.ts 的測試也放在這裡：另開 languageDialog.test.ts 會和本檔只差大小寫
describe('languageDialog', () => {
  const actual = () => vi.importActual<typeof import('./languageDialog')>('./languageDialog')
  const reply = (body: unknown) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }))
  beforeEach(() => { document.cookie = 'NWUI_CSRF=csrf-value; path=/' })
  afterEach(() => { vi.unstubAllGlobals(); document.cookie = 'NWUI_CSRF=; max-age=0; path=/' })

  it('options in order with native labels', async () => {
    const { LANG_OPTIONS, flagOf } = await actual()
    expect(LANG_OPTIONS).toEqual([
      { code: 'zh', label: '简体中文', flag: 'cn' }, { code: 'zh_TW', label: '繁體中文', flag: 'tw' }, { code: 'en_US', label: 'English', flag: 'gb' },
    ])
    expect((['zh', 'zh_TW', 'en_US'] as const).map(flagOf)).toEqual(['cn', 'tw', 'gb'])
  })

  it('changeLanguage posts lang and reloads', async () => {
    const fetcher = reply({ success: true })
    vi.stubGlobal('fetch', fetcher)
    const reload = vi.fn()
    await (await actual()).changeLanguage('en_US', reload)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('/adminPage/login/changeLang')
    expect(init.method).toBe('POST')
    expect(String(init.body)).toBe('lang=en_US')
    expect(init.headers['X-CSRF-Token']).toBe('csrf-value')
  })

  it('changeLanguage rethrows without reload', async () => {
    vi.stubGlobal('fetch', reply({ success: false, msg: 'denied' }))
    const reload = vi.fn()
    const failure = (await actual()).changeLanguage('en_US', reload)
    await expect(failure).rejects.toBeInstanceOf(ApiError)
    await expect(failure).rejects.toThrow('denied')
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('LanguageDialog', () => {
  enableAutoUnmount(afterEach)
  beforeEach(() => { vi.mocked(changeLanguage).mockReset().mockResolvedValue(undefined) })

  const open = async (current: LangCode = 'zh_TW') => {
    const wrapper = mount(LanguageDialog, { props: { open: true, current, t: (key: string) => `T:${key}` } })
    await flushPromises()
    return wrapper
  }
  const dialog = () => document.querySelector('[role="dialog"]')!
  const radios = () => Array.from(dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]'))
  const checked = () => radios().map(radio => radio.checked)
  const button = (name: string) => Array.from(dialog().querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')).find(el => el.textContent!.trim() === name)!
  const submit = async () => { button('T:commonStr.submit').click(); await flushPromises() }

  it('title options and current selection', async () => {
    await open()
    expect(dialog().querySelector('.ant-modal-title')!.textContent).toBe('T:commonStr.changeLang')
    expect(radios().map(radio => radio.closest('label')!.textContent!.trim())).toEqual(['简体中文', '繁體中文', 'English'])
    expect(checked()).toEqual([false, true, false])
    const images = Array.from(dialog().querySelectorAll('img'))
    expect(images.map(img => img.getAttribute('src'))).toEqual(['/img/cn.svg', '/img/tw.svg', '/img/gb.svg'])
    expect(images.map(img => img.getAttribute('alt'))).toEqual(['', '', ''])
  })

  it('close sends nothing', async () => {
    const wrapper = await open()
    radios()[2]!.click()
    button('T:commonStr.close').click()
    dialog().querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
    expect(wrapper.emitted('update:open')).toEqual([[false], [false]])
    expect(changeLanguage).not.toHaveBeenCalled()
  })

  it('reopen resets to current', async () => {
    const wrapper = await open()
    radios()[2]!.click()
    await flushPromises()
    expect(checked()).toEqual([false, false, true])
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(checked()).toEqual([false, true, false])
  })

  it('submit sends selected lang', async () => {
    const wrapper = await open()
    radios()[2]!.click()
    await submit()
    expect(vi.mocked(changeLanguage).mock.calls.map(call => call[0])).toEqual(['en_US'])
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('failure shows literal msg and stays open', async () => {
    vi.mocked(changeLanguage).mockRejectedValue(new ApiError('x<b>1</b>'))
    const wrapper = await open()
    await submit()
    expect(dialog().querySelector('[role="alert"]')!.textContent).toBe('x<b>1</b>')
    expect(dialog().querySelector('b')).toBeNull()
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it.each([['connection error', new TypeError('Failed to fetch')], ['empty message', new ApiError('', 500)]])('network error shows errorInfo: %s', async (_name, error) => {
    vi.mocked(changeLanguage).mockRejectedValue(error)
    await open()
    await submit()
    expect(dialog().querySelector('[role="alert"]')!.textContent).toBe('T:commonStr.errorInfo')
  })

  it('submit disabled while pending sends once', async () => {
    let fail!: (error: Error) => void
    vi.mocked(changeLanguage).mockReturnValueOnce(new Promise<void>((_, reject) => { fail = reject }))
    await open()
    const ok = button('T:commonStr.submit')
    for (let i = 0; i < 3; i++) { ok.click(); await flushPromises() }
    expect(changeLanguage).toHaveBeenCalledTimes(1)
    expect(ok.disabled).toBe(true)
    expect(ok.classList.contains('ant-btn-loading')).toBe(true)
    fail(new ApiError('x'))
    await flushPromises()
    expect(ok.disabled).toBe(false)
    ok.click()
    await flushPromises()
    expect(changeLanguage).toHaveBeenCalledTimes(2)
  })
})
