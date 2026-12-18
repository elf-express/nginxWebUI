import type { LangCode } from '../shared/components/languageDialog'

/** 沿用舊外框的尺寸規則：寬度是視窗寬減 100，高度是寬的 1/2.5；對話框另加左右內距各 24 */
export function helpImageSize(viewportWidth: number): { width: number; height: number; modalWidth: number } {
  const width = Math.max(1, viewportWidth - 100)
  return { width, height: width / 2.5, modalWidth: Math.min(width + 48, viewportWidth) }
}

export function helpImageUrl(lang: LangCode): string {
  return `/img/help/${lang}.svg`
}
