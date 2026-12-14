import { afterEach, expect, it, vi } from 'vitest'
import { copyText } from './clipboard'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.defineProperty(document, 'execCommand', { value: undefined, configurable: true, writable: true })
})

function secure(value: boolean) {
  vi.stubGlobal('isSecureContext', value)
}

it('uses navigator.clipboard in secure context', async () => {
  secure(true)
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  const exec = vi.fn()
  Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true })
  await copyText("it's")
  expect(writeText).toHaveBeenCalledWith("it's")
  expect(exec).not.toHaveBeenCalled()
})

it('falls back to execCommand when insecure', async () => {
  secure(false)
  const text = "user's p@ss\"word"
  let seen: HTMLTextAreaElement | null = null
  const exec = vi.fn(() => {
    seen = document.querySelector('textarea')
    expect(seen!.value).toBe(text)
    expect(seen!.readOnly).toBe(true)
    expect(seen!.selectionEnd - seen!.selectionStart).toBe(text.length)
    return true
  })
  Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true })
  await copyText(text)
  expect(exec).toHaveBeenCalledWith('copy')
  expect(seen).not.toBeNull()
  expect(document.querySelector('textarea')).toBeNull()
})

it('falls back when clipboard api is missing', async () => {
  secure(true)
  vi.stubGlobal('navigator', { ...navigator, clipboard: undefined })
  const exec = vi.fn(() => true)
  Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true })
  await copyText('x')
  expect(exec).toHaveBeenCalledWith('copy')
})

it('throws when execCommand returns false', async () => {
  secure(false)
  Object.defineProperty(document, 'execCommand', { value: vi.fn(() => false), configurable: true, writable: true })
  await expect(copyText('x')).rejects.toThrow(Error)
  expect(document.querySelector('textarea')).toBeNull()
})
