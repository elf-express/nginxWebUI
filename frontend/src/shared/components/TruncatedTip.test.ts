import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import TruncatedTip from './TruncatedTip.vue'

enableAutoUnmount(afterEach)

const observers: Observer[] = []
class Observer {
  observe = vi.fn()
  disconnect = vi.fn()
  constructor(readonly callback: ResizeObserverCallback) {
    observers.push(this)
  }
}

beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const Host = defineComponent({
  components: { TruncatedTip },
  props: { text: { type: String, required: true } },
  template: `<TruncatedTip :text="text" v-slot="{ setEl, tabindex }">
    <div :ref="setEl" :tabindex="tabindex" class="cell">{{ text }}</div>
  </TruncatedTip>`,
})

const text = 'a very long value <b>x</b>'
function show() {
  mount(Host, { props: { text }, attachTo: document.body })
  return document.querySelector<HTMLElement>('.cell')!
}
async function resize(el: Element, scroll: number, client: number) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scroll })
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: client })
  observers.forEach(o => o.callback([], o as unknown as ResizeObserver))
  await flushPromises()
}
const shown = () => [...document.querySelectorAll<HTMLElement>('.ant-tooltip')]
  .filter(el => el.style.display !== 'none').map(el => el.textContent)
const wait = () => new Promise(done => setTimeout(done, 300))

it('no tabindex and no tooltip when the text fits', async () => {
  const cell = show()
  await resize(cell, 200, 200)
  expect(cell.hasAttribute('tabindex')).toBe(false)

  cell.dispatchEvent(new FocusEvent('focus'))
  cell.dispatchEvent(new MouseEvent('mouseenter'))
  await wait()
  expect(shown()).toEqual([])
})

it('tabindex and literal tooltip when truncated', async () => {
  const cell = show()
  await resize(cell, 300, 200)
  expect(cell.getAttribute('tabindex')).toBe('0')

  cell.focus()
  await vi.waitFor(() => expect(shown()).toEqual([text]))
  cell.blur()
  await vi.waitFor(() => expect(shown()).toEqual([]))

  cell.dispatchEvent(new MouseEvent('mouseenter'))
  await vi.waitFor(() => expect(shown()).toEqual([text]))
  cell.dispatchEvent(new MouseEvent('mouseleave'))
  await vi.waitFor(() => expect(shown()).toEqual([]))
  expect(document.querySelector('.ant-tooltip b')).toBeNull()
})

it('keeps the same element when toggling', async () => {
  const cell = show()
  for (const [scroll, client] of [[300, 200], [200, 200], [300, 200]]) {
    await resize(cell, scroll, client)
    expect(document.querySelector('.cell')).toBe(cell)
    // 掛載點的直接子元素：沒有多包一層
    expect(cell.parentElement!.hasAttribute('data-v-app')).toBe(true)
  }
})
