export const APP_QR = {
  android: 'https://www.wandoujia.com/apps/8092183',
  ios: 'https://apps.apple.com/cn/app/google-authenticator/id388497605',
}

export function otpauthUrl(name: string, key: string): string {
  return 'otpauth://totp/' + encodeURIComponent(name) + '?secret=' + encodeURIComponent(key) + '&issuer=nginxWebUI'
}

export function qrSrc(url: string): string {
  return '/adminPage/admin/qr?url=' + encodeURIComponent(url)
}
