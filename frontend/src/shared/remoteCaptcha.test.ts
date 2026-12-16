import { expect, it } from 'vitest'
import { remoteCaptchaUrl } from './remoteCaptcha'

it('builds encoded src url', () => {
  expect(remoteCaptchaUrl('http', '::1', '8080', 'n')).toBe(
    '/adminPage/remote/src?url=http%3A%2F%2F%3A%3A1%3A8080%2FadminPage%2Flogin%2FgetRemoteCode%3Ft%3Dn',
  )
})
