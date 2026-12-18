export const APP_QR = {
  android: 'https://www.wandoujia.com/apps/8092183',
  ios: 'https://apps.apple.com/cn/app/google-authenticator/id388497605',
}

export function qrSrc(url: string): string {
  return '/adminPage/admin/qr?url=' + encodeURIComponent(url)
}
