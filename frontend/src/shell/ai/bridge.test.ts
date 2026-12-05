import { afterEach, describe, expect, it, vi } from 'vitest'
import { APPLY_EVENT, FIX_EVENT, emitApply, installAiBridge, setReady } from './bridge'

type FlagWindow = Window & { __nwuAiFixReady?: boolean }

afterEach(() => setReady(false))

describe('ai bridge', () => {
  it('passes well-formed fix requests and ignores malformed ones', () => {
    const onFix = vi.fn()
    const uninstall = installAiBridge(onFix)
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: { json: '{}', editMode: true } }))
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: { json: 1, editMode: true } }))
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: { json: '', editMode: false } }))
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: null }))
    expect(onFix).toHaveBeenCalledTimes(1)
    expect(onFix).toHaveBeenCalledWith({ json: '{}', editMode: true })
    uninstall()
    window.dispatchEvent(new CustomEvent(FIX_EVENT, { detail: { json: '{}', editMode: false } }))
    expect(onFix).toHaveBeenCalledTimes(1)
  })

  it('sets the ready flag and clears it on uninstall', () => {
    const uninstall = installAiBridge(vi.fn())
    setReady(true)
    expect((window as FlagWindow).__nwuAiFixReady).toBe(true)
    uninstall()
    expect('__nwuAiFixReady' in window).toBe(false)
  })

  it('emits apply details for the conf page', () => {
    const seen: unknown[] = []
    const listener = (e: Event) => seen.push((e as CustomEvent).detail)
    window.addEventListener(APPLY_EVENT, listener)
    const detail = { main: false, file: 'a.conf', line: 2, original: 'a;', replacement: 'b;', writtenBack: false }
    emitApply(detail)
    window.removeEventListener(APPLY_EVENT, listener)
    expect(seen).toEqual([detail])
  })

  it('reports whether the conf page could apply the fix', () => {
    const detail = { main: true, file: 'nginx.conf', line: 1, original: 'a;', replacement: 'b;', writtenBack: false }
    const ok = (_e: Event) => undefined
    window.addEventListener(APPLY_EVENT, ok)
    expect(emitApply(detail)).toBe(true)
    window.removeEventListener(APPLY_EVENT, ok)
    const notFound = (e: Event) => { (e as CustomEvent<{ handled?: boolean }>).detail.handled = false }
    window.addEventListener(APPLY_EVENT, notFound)
    expect(emitApply(detail)).toBe(false)
    window.removeEventListener(APPLY_EVENT, notFound)
    expect('handled' in detail).toBe(false)
  })
})
