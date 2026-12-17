import { expect, it } from 'vitest'
import { APP_QR, qrSrc } from './totp'

it('keeps the app download QR URL intact', () => {
  expect(decodeURIComponent(qrSrc(APP_QR.ios).split('?url=')[1]) === APP_QR.ios).toBe(true)
})
