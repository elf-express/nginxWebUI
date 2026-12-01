import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { computeLayout, readPreferences, useShellState, writePreferences } from './state'

const defaults = { leftCollapsed: false, rightCollapsed: false }
const width = (value: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value }); window.dispatchEvent(new Event('resize')) }
afterEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('shell preferences', () => {
  it('reads defaults and rejects damaged values without throwing', () => {
    expect(readPreferences(null)).toEqual(defaults)
    localStorage.setItem('nwu.shell.leftCollapsed', 'true')
    localStorage.setItem('nwu.shell.rightCollapsed', 'broken')
    expect(readPreferences(localStorage)).toEqual({ leftCollapsed: true, rightCollapsed: false })
    const blocked = { getItem: () => { throw new DOMException('blocked', 'SecurityError') }, setItem: () => { throw new DOMException('blocked', 'SecurityError') } } as unknown as Storage
    expect(readPreferences(blocked)).toEqual(defaults)
    expect(() => writePreferences(blocked, defaults)).not.toThrow()
  })
  it('stores only the two independent booleans', () => {
    writePreferences(localStorage, { leftCollapsed: true, rightCollapsed: false })
    expect(localStorage.getItem('nwu.shell.leftCollapsed')).toBe('true')
    expect(localStorage.getItem('nwu.shell.rightCollapsed')).toBe('false')
    expect(localStorage.length).toBe(2)
  })
  it('calculates all required boundaries', () => {
    expect(computeLayout(1280, defaults)).toEqual({ top: 60, left: 200, right: 300 })
    expect(computeLayout(1440, { leftCollapsed: true, rightCollapsed: true })).toEqual({ top: 60, left: 64, right: 0 })
    expect(computeLayout(900, defaults)).toEqual({ top: 60, left: 200, right: 0 })
    expect(computeLayout(360, defaults)).toEqual({ top: 60, left: 0, right: 0 })
    expect(computeLayout(767, defaults)).toEqual({ top: 60, left: 0, right: 0 })
    expect(computeLayout(768, defaults)).toEqual({ top: 60, left: 200, right: 0 })
    expect(computeLayout(1279, defaults)).toEqual({ top: 60, left: 200, right: 0 })
  })
  it('keeps desktop choices across drawer toggles and resize', async () => {
    width(1440)
    let state!: ReturnType<typeof useShellState>
    const wrapper = mount(defineComponent({ setup() { state = useShellState(); return () => null } }))
    state.toggleLeft(); state.toggleRight(); await nextTick()
    expect(state.leftCollapsed.value).toBe(true)
    expect(state.rightCollapsed.value).toBe(true)
    width(360); await nextTick()
    state.toggleLeft(); await nextTick()
    expect(state.leftDrawerOpen.value).toBe(true)
    expect(state.rightDrawerOpen.value).toBe(false)
    state.toggleRight(); await nextTick()
    expect(state.leftDrawerOpen.value).toBe(false)
    expect(state.rightDrawerOpen.value).toBe(true)
    expect(readPreferences(localStorage)).toEqual({ leftCollapsed: true, rightCollapsed: true })
    width(1440); await nextTick()
    expect(state.leftDrawerOpen.value).toBe(false)
    expect(state.rightDrawerOpen.value).toBe(false)
    expect(state.leftCollapsed.value).toBe(true)
    expect(state.rightCollapsed.value).toBe(true)
    wrapper.unmount()
  })
  it('closes each temporary drawer on its own toggle without storing choices', async () => {
    width(360)
    let state!: ReturnType<typeof useShellState>
    const wrapper = mount(defineComponent({ setup() { state = useShellState(); return () => null } }))
    state.toggleLeft(); state.toggleLeft(); state.toggleRight(); state.toggleRight(); await nextTick()
    expect(state.leftDrawerOpen.value).toBe(false)
    expect(state.rightDrawerOpen.value).toBe(false)
    expect(localStorage.length).toBe(0)
    wrapper.unmount()
  })
  it('updates desktop left preference while keeping tablet right drawer temporary', async () => {
    width(900)
    let state!: ReturnType<typeof useShellState>
    const wrapper = mount(defineComponent({ setup() { state = useShellState(); return () => null } }))
    state.toggleLeft(); state.toggleRight(); await nextTick()
    expect(state.leftCollapsed.value).toBe(true)
    expect(state.rightDrawerOpen.value).toBe(true)
    expect(readPreferences(localStorage)).toEqual({ leftCollapsed: true, rightCollapsed: false })
    state.toggleLeft(); await nextTick()
    expect(state.leftCollapsed.value).toBe(false)
    expect(state.rightDrawerOpen.value).toBe(true)
    wrapper.unmount()
  })
})
