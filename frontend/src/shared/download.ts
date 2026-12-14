import type { Params } from './http'

export function download(url: string, params: Params = {}): void {
  const link = document.createElement('a')
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) query.append(key, String(value))
  link.href = query.size ? `${url}?${query}` : url
  link.download = ''
  document.body.append(link)
  link.click()
  link.remove()
}
