import { describe, expect, it } from 'vitest'
import { adminTheme } from './theme'

const CLAY = '#C6613F'
const RING = 'rgba(198, 97, 63, 0.28)'
const TINT = {
  colorSuccessBg: '#EFF1E9',
  colorSuccessBorder: '#CBD2B8',
  colorWarningBg: '#FAF3E3',
  colorWarningBorder: '#E8CF9A',
  colorErrorBg: '#FBEDEC',
  colorErrorBorder: '#EBC3C0',
  colorInfoBg: '#EDF2F8',
  colorInfoBorder: '#C3D4E7',
}

describe('adminTheme', () => {
  it('uses the palette for the global tokens', () => {
    expect(adminTheme.token).toEqual({
      colorPrimary: '#141413',
      colorPrimaryHover: '#35342F',
      colorPrimaryActive: '#000000',
      colorLink: '#AD5233',
      colorLinkHover: '#9C4A2C',
      colorTextPlaceholder: '#6E6C66',
      colorBgLayout: '#FAF9F5',
      colorFillQuaternary: '#F0EEE6',
      controlItemBgActive: '#F0EEE6',
      colorFillAlter: '#F5F3EC',
      controlItemBgHover: '#F5F3EC',
      controlItemBgActiveHover: '#F5F3EC',
      colorBgContainerDisabled: '#F5F3EC',
      colorText: '#141413',
      colorTextSecondary: '#52514E',
      colorTextQuaternary: '#898781',
      colorTextDisabled: '#898781',
      colorTextTertiary: '#6E6C66',
      colorIcon: '#898781',
      colorBorder: '#E3DFD5',
      colorBorderSecondary: '#EDEAE1',
      colorSuccess: '#788C5D',
      colorInfo: '#6A9BCC',
      colorWarning: '#D9A441',
      colorError: '#C73E3E',
      colorBgSpotlight: 'rgba(20, 20, 19, 0.92)',
    })
  })

  it.each([
    ['Menu', { colorItemBgSelected: '#F0EEE6', colorItemTextSelected: '#141413', colorItemBgHover: '#F5F3EC' }],
    ['Alert', { ...TINT, colorText: '#141413' }],
    ['Typography', { colorSuccess: '#5D7044', colorWarning: '#8A6516' }],
    ['Progress', { colorInfo: '#141413' }],
    ['Spin', { colorPrimary: CLAY }],
    ['Button', { colorErrorHover: '#A83A3A', colorErrorBorderHover: '#A83A3A' }],
    ['Switch', { colorPrimary: CLAY, colorPrimaryHover: CLAY }],
    ['Checkbox', { colorPrimary: CLAY, colorPrimaryHover: '#AD5233' }],
    ['Radio', { colorPrimary: CLAY, colorPrimaryHover: '#AD5233' }],
    ['TreeSelect', { colorPrimary: CLAY, colorPrimaryHover: '#AD5233' }],
    ['Input', { colorPrimaryHover: CLAY, controlOutline: RING }],
    ['InputNumber', { colorPrimaryHover: CLAY, controlOutline: RING }],
    ['Select', { colorPrimaryHover: CLAY, controlOutline: RING }],
    ['DatePicker', { colorPrimaryHover: CLAY, controlOutline: RING }],
  ] as const)('sets the %s overrides', (name, expected) => {
    expect(adminTheme.components?.[name]).toEqual(expected)
  })

  it('gives status tags the tints and keeps the plain tag neutral grey', () => {
    expect(adminTheme.components?.Tag).toEqual({
      ...TINT,
      colorSuccess: '#5D7044',
      colorWarning: '#8A6516',
      colorError: '#A83A3A',
      colorInfo: '#3E6690',
      colorFillAlter: '#fafafa',
      colorBorder: '#d9d9d9',
      colorText: 'rgba(0, 0, 0, 0.88)',
    })
  })
})

type Rgb = [number, number, number]

/** #rrggbb，或半透明色疊在 under 上的結果 */
function rgbOf(color: string, under = '#FFFFFF'): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1]
  if (hex) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
  const [r, g, b, a = 1] = (color.match(/[\d.]+/g) ?? []).map(Number)
  const base = rgbOf(under)
  return [r, g, b].map((v, i) => v * a + base[i] * (1 - a)) as Rgb
}

/** WCAG 2.1 相對亮度 */
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(fg: string, bg: string): number {
  const [hi, lo] = [luminance(rgbOf(fg, bg)), luminance(rgbOf(bg))].sort((a, b) => b - a)
  return (hi + 0.05) / (lo + 0.05)
}

it('contrast follows the WCAG formula', () => {
  expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5)
  expect(contrast('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2)
})

it('theme contrast pairs', () => {
  const token = adminTheme.token as Record<string, string>
  const part = (name: 'Tag' | 'Button' | 'Switch' | 'Spin' | 'Input') =>
    adminTheme.components?.[name] as Record<string, string>
  const white = '#FFFFFF'
  const canvas = token.colorBgLayout
  const hover = token.colorFillAlter
  const selected = token.controlItemBgActive
  const tag = part('Tag')
  const clay = part('Switch').colorPrimary
  const focus = part('Input').colorPrimaryHover
  // 稿 §7 由上到下；判準：可讀文字 4.5、承載資訊的非文字與焦點實線 3、地球無資料 1.27、null 只記錄
  const pairs: [name: string, fg: string, bg: string, min: number | null][] = [
    ['主按鈕白字', white, token.colorPrimary, 4.5],
    ['本文 on canvas', token.colorText, canvas, 4.5],
    ['次要文字 on canvas', token.colorTextSecondary, canvas, 4.5],
    ['連結 on canvas', token.colorLink, canvas, 4.5],
    ['連結 on 白底', token.colorLink, white, 4.5],
    ['info Tag 字 on tint', tag.colorInfo, tag.colorInfoBg, 4.5],
    ['info Tag 字 on 白底', tag.colorInfo, white, 4.5],
    ['開關內字 on 開', token.colorText, clay, 4.5],
    ['開關內字 on 關', token.colorText, token.colorTextQuaternary, 4.5],
    ['選中列文字', token.colorText, selected, 4.5],
    ['hover 列文字', token.colorText, hover, 4.5],
    ['placeholder on canvas', token.colorTextPlaceholder, canvas, 4.5],
    ['placeholder on 白底', token.colorTextPlaceholder, white, 4.5],
    ['地球無資料 vs 地圖底', '#D8D2C4', '#F5F3EC', 1.27],
    ['國家 stroke vs 地圖底', '#BFB9AA', '#F5F3EC', null],
    ['icon on 白底', token.colorIcon, white, 3],
    ['icon on canvas', token.colorIcon, canvas, 3],
    ['icon on hover 底', token.colorIcon, hover, 3],
    ['icon on 選中底', token.colorIcon, selected, 3],
    ['次表面連結', token.colorLinkHover, selected, 4.5],
    ['開關 checked hover 內字', token.colorText, part('Switch').colorPrimaryHover, 4.5],
    ['focus 實線外側 白底', focus, white, 3],
    ['focus 實線外側 canvas', focus, canvas, 3],
    ['錯誤態 focus 實線 白底', token.colorError, white, 3],
    ['錯誤態 focus 實線 canvas', token.colorError, canvas, 3],
    ['連結 hover on 白底', token.colorLinkHover, white, 4.5],
    ['連結 hover on canvas', token.colorLinkHover, canvas, 4.5],
    ['danger hover 字 on tint', part('Button').colorErrorHover, tag.colorErrorBg, 4.5],
    ['danger solid hover 白字', white, '#B23434', 4.5],
    ['success Tag 字 on tint', tag.colorSuccess, tag.colorSuccessBg, 4.5],
    ['warning Tag 字 on tint', tag.colorWarning, tag.colorWarningBg, 4.5],
    ['error Tag 字 on tint', tag.colorError, tag.colorErrorBg, 4.5],
    ['clay-dark 非文字 on canvas', clay, canvas, 3],
    ['clay-dark 非文字 on 白底', clay, white, 3],
    ['olive 非文字 on canvas', token.colorSuccess, canvas, 3],
    ['olive 非文字 on 白底', token.colorSuccess, white, 3],
    ['未勾控制項邊框', token.colorBorder, white, null],
    ['focus 外圈單獨', part('Input').controlOutline, white, null],
    ['disabled 字', token.colorTextDisabled, token.colorBgContainerDisabled, null],
    ['裝飾 #D97757', '#D97757', canvas, null],
    ['八處自訂 outline', CLAY, white, null],
  ]
  const rows = pairs.map(([name, fg, bg, min]) => {
    const ratio = contrast(fg, bg)
    const verdict = min === null ? '只記錄' : ratio >= min ? '通過' : '不達'
    return { verdict, text: `${verdict} ${name}：${fg} on ${bg} = ${ratio.toFixed(2)}（判準 ${min ?? '無'}）` }
  })
  console.log(rows.map((row) => row.text).join('\n'))
  expect(rows.filter((row) => row.verdict === '不達').map((row) => row.text)).toEqual([])

  // 預設灰 Tag：底、框、字三值 R=G=B
  for (const key of ['colorFillAlter', 'colorBorder', 'colorText']) {
    expect(new Set(rgbOf(tag[key])).size, `${key} ${tag[key]}`).toBe(1)
  }
})
