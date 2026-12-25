import { expect, it } from 'vitest'
import { helpImageSize, helpImageUrl } from './help'

it('helpImageSize follows the viewport width', () => {
  expect(helpImageSize(1440)).toEqual({ width: 1340, height: 536, modalWidth: 1388 })
  expect(helpImageSize(360)).toEqual({ width: 260, height: 104, modalWidth: 308 })
  expect(helpImageSize(80).width).toBe(1)
})

it('helpImageUrl points to the language file', () => {
  expect(helpImageUrl('zh_TW')).toBe('/img/help/zh_TW.svg')
})
