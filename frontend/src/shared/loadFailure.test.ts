import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { showLoadFailure } from './loadFailure'

let target: HTMLElement

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><p id="old">old</p></div>'
  target = document.querySelector<HTMLElement>('#app')!
})

afterEach(() => {
  vi.unstubAllGlobals()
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
