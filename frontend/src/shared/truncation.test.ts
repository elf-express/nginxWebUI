import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, type Ref } from 'vue'
import { useTruncated } from './truncation'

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
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function size(el: Element, scroll: number, client: number) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scroll })
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: client })
}
const notify = () => observers.forEach(o => o.callback([], o as unknown as ResizeObserver))

function show() {
  let active!: Ref<boolean>
  const Host = defineComponent({
    props: { text: { type: String, default: 'a' } },
    setup(props) {
      const el = ref<HTMLElement | null>(null)
      active = useTruncated(el, () => props.text)
      return () => h('div', { ref: el, tabindex: active.value ? 0 : undefined }, props.text)
    },
  })
  const w = mount(Host, { attachTo: document.body })
  return { w, el: w.element as HTMLElement, active }
}

it('reports truncated only when scrollWidth exceeds clientWidth', async () => {
  // 掛載當下就量
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, value: 300 })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 200 })
  let mounted: ReturnType<typeof show>
  try {
    mounted = show()
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth')
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
  }
  const { el, active } = mounted
  expect(active.value).toBe(true)

  for (const [scroll, client, truncated] of [[200, 200, false], [300, 200, true], [0, 0, false]] as const) {
    size(el, scroll, client)
    notify()
    expect(active.value).toBe(truncated)
  }
})

it('re-measures when ResizeObserver fires', () => {
  const { el, active } = show()
  expect(observers[0].observe).toHaveBeenCalledWith(el)
  expect(active.value).toBe(false)
  size(el, 300, 200)
  notify()
  expect(active.value).toBe(true)
})

it('re-measures after the text changes', async () => {
  const { w, el, active } = show()
  size(el, 300, 200)
  await w.setProps({ text: 'a much longer text' })
  await flushPromises()
  expect(active.value).toBe(true)
})

it('keeps active while focused and drops it on blur', async () => {
  const { el, active } = show()
  size(el, 300, 200)
  notify()
  await flushPromises()
  el.focus()
  expect(document.activeElement).toBe(el)

  size(el, 200, 200)
  notify()
  expect(active.value).toBe(true)

  el.blur()
  expect(active.value).toBe(false)
})

it('falls back to window resize without ResizeObserver', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  const removed = vi.spyOn(window, 'removeEventListener')
  const { w, el, active } = show()

  size(el, 300, 200)
  window.dispatchEvent(new Event('resize'))
  expect(active.value).toBe(true)

  w.unmount()
  expect(removed).toHaveBeenCalledWith('resize', expect.any(Function))
  size(el, 200, 200)
  window.dispatchEvent(new Event('resize'))
  expect(active.value).toBe(true)
})

it('disconnects the observer on unmount', () => {
  const { w } = show()
  w.unmount()
  expect(observers[0].disconnect).toHaveBeenCalled()
})
