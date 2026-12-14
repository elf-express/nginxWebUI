import { expect, it } from 'vitest'
import { checkLogoFile, LOGO_ACCEPT, LOGO_MAX_BYTES, logoUrl } from './logo'

it('requires a file', () => {
  expect(checkLogoFile(null)).toBe('adminStr.brandLogoSelectFirst')
})

it('allows exactly 200 KB', () => {
  expect(LOGO_MAX_BYTES).toBe(204800)
  expect(checkLogoFile(new File([new Uint8Array(204800)], 'LOGO.PNG'))).toBeNull()
})

it('rejects one byte over the limit', () => {
  expect(checkLogoFile(new File([new Uint8Array(204801)], 'logo.png'))).toBe('adminStr.brandLogoTooLarge')
})

it('sets the file picker types and versions the preview URL', () => {
  expect(LOGO_ACCEPT).toBe('image/png,image/jpeg,image/svg+xml')
  expect(logoUrl(1234)).toBe('/adminPage/admin/logo?v=1234')
})
