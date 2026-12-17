import type { ConfFile, ConfJson } from './types'

export function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)))
  }
  return btoa(chunks.join(''))
}

export function buildConfJson(nginxPath: string, main: string, subs: ConfFile[]): ConfJson {
  return { nginxPath, nginxContent: encodeBase64(main), subContent: subs.map(file => encodeBase64(file.conf)), subName: subs.map(file => file.name) }
}
