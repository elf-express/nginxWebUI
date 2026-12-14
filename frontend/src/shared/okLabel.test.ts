import { expect, it } from 'vitest'
import { setMessages } from './i18n'
import { okLabel } from './okLabel'

it('strips nbsp', () => {
  setMessages({ 'commonStr.ok': '&nbsp;&nbsp;OK&nbsp;&nbsp;' })
  expect(okLabel()).toBe('OK')
  setMessages({ 'commonStr.ok': '確定' })
  expect(okLabel()).toBe('確定')
})
