import { expect, it } from 'vitest'
import { otpauthUrl, qrSrc } from './totp'

it('uses the existing otpauth format for an ordinary name', () => {
  expect(otpauthUrl('e559', 'ABC')).toBe('otpauth://totp/e559?secret=ABC&issuer=nginxWebUI')
})

it('encodes special characters in the account label and then in the QR query', () => {
  const name = 'e559 <b>&#?'
  const auth = otpauthUrl(name, 'ABC')
  const src = qrSrc(auth)
  const encoded = src.split('?url=')[1]
  expect(encoded).not.toMatch(/[#&\s]/)
  expect(decodeURIComponent(encoded)).toBe(auth)
  const parsed = new URL(auth)
  expect(decodeURIComponent(parsed.pathname.slice(1))).toBe(name)
  expect(parsed.searchParams.get('secret')).toBe('ABC')
  expect(parsed.searchParams.get('issuer')).toBe('nginxWebUI')
  expect(parsed.hash).toBe('')
})
