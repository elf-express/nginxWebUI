import { describe, expect, it, vi } from 'vitest'
import { createCountryLabel } from './country'

describe('createCountryLabel', () => {
  it('formatsCountryLabelInThreeUiLanguages', () => {
    expect(createCountryLabel('zh_TW')('TW')).toBe('TW 台灣')
    expect(createCountryLabel('zh')('TW')).toBe('TW 台湾')
    expect(createCountryLabel('en_US')('TW')).toBe('TW Taiwan')
    expect(createCountryLabel('zh_TW')('sg')).toBe('SG 新加坡')
  })

  it('returnsDashForMissingOrInvalidCountry', () => {
    const label = createCountryLabel('zh_TW')
    for (const code of [null, undefined, '', 'unknown', 'ZZ', 'T1', 'TWN']) {
      expect(label(code)).toBe('—')
    }
  })

  it('returnsDashWhenIntlDisplayNamesUnavailable', () => {
    vi.stubGlobal('Intl', Object.create(Intl, { DisplayNames: { value: undefined } }))
    try {
      expect(createCountryLabel('en_US')('TW')).toBe('—')
    } finally {
      vi.unstubAllGlobals()
    }

    const name = vi.spyOn(Intl.DisplayNames.prototype, 'of').mockImplementation(() => {
      throw new RangeError('Region data is unavailable')
    })
    try {
      expect(createCountryLabel('en_US')('TW')).toBe('—')
    } finally {
      name.mockRestore()
    }
  })

  it('showsDashWhenTheUiLocaleIsUnsupported', () => {
    const supported = vi.spyOn(Intl.DisplayNames, 'supportedLocalesOf').mockReturnValue([])
    try {
      expect(createCountryLabel('zh_TW')('TW')).toBe('—')
      expect(supported).toHaveBeenCalledWith('zh-TW')
    } finally {
      supported.mockRestore()
    }
  })
})
