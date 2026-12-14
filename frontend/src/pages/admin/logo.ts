export const LOGO_MAX_BYTES = 200 * 1024
export const LOGO_ACCEPT = 'image/png,image/jpeg,image/svg+xml'

export function checkLogoFile(file: File | null): string | null {
  if (!file) return 'adminStr.brandLogoSelectFirst'
  if (file.size > LOGO_MAX_BYTES) return 'adminStr.brandLogoTooLarge'
  return null
}

export function logoUrl(now: number): string {
  return `/adminPage/admin/logo?v=${now}`
}
