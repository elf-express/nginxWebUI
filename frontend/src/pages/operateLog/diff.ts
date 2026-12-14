// 對齊 vendored jsdifflib 的 stringAsLines，混合換行只以 LF 分割。
export function diffLines(text: string): string[] {
  const separator = text.includes('\n') || !text.includes('\r') ? '\n' : '\r'
  return text.split(separator).map(line => line.replace(/^[\n\r]*|[\n\r]*$/g, ''))
}
