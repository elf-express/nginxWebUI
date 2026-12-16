export function remoteCaptchaUrl(protocol: string, ip: string, port: string, nonce: string): string {
  const url = `${protocol}://${ip}:${port}/adminPage/login/getRemoteCode?t=${nonce}`
  return '/adminPage/remote/src?url=' + encodeURIComponent(url)
}
