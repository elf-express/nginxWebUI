const DASH = '—'

/** 國家標籤用介面語系解析名稱（`TW 台灣`）；查不到一律回「—」。 */
export function createCountryLabel(lang: string): (code: string | null | undefined) => string {
  let locale = 'zh-CN'
  if (lang === 'zh_TW') {
    locale = 'zh-TW'
  } else if (lang === 'en_US') {
    locale = 'en-US'
  }

  let displayNames: Intl.DisplayNames
  try {
    if (Intl.DisplayNames.supportedLocalesOf(locale).length === 0) return () => DASH
    displayNames = new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' })
  } catch {
    return () => DASH
  }

  return (code) => {
    if (!code || !/^[a-z]{2}$/i.test(code)) return DASH
    const region = code.toUpperCase()
    if (region === 'ZZ') return DASH

    try {
      const name = displayNames.of(region)
      return name ? `${region} ${name}` : DASH
    } catch {
      return DASH
    }
  }
}
