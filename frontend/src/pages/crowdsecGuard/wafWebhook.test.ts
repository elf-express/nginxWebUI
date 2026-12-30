import { describe, expect, it } from 'vitest'
import { MAX_THRESHOLD, MAX_URL, MAX_WINDOW, formatMinute, numberState, reasonKey, testParams, urlState } from './wafWebhook'

/** 去掉前後空白後剛好 length 個字的有效網址 */
const urlOf = (length: number) => 'http://h.test/'.padEnd(length, 'a')

describe('wafWebhook', () => {
  it('urlStateFollowsTheRulesTable', () => {
    const cases: [raw: string, on: string, off: string][] = [
      ['', 'required', 'ok'],
      ['   ', 'required', 'ok'],
      ['https://', 'invalid', 'invalid'],
      ['not a url', 'invalid', 'invalid'],
      ['ftp://x', 'invalid', 'invalid'],
      ['http://u:p@h/', 'invalid', 'invalid'],
      ['http://u@h/', 'invalid', 'invalid'],
      ['http://h/#a', 'invalid', 'invalid'],
      ['http://h/#', 'invalid', 'invalid'],
      [`  ${urlOf(2048)}  `, 'ok', 'ok'],
      [`  ${urlOf(2049)}  `, 'invalid', 'invalid'],
      ['http://127.0.0.1:5678/hook', 'ok', 'ok'],
      [' https://hooks.example.test/waf?token=a ', 'ok', 'ok'],
    ]

    const actual = cases.map(([raw]) => [raw, urlState(raw, true), urlState(raw, false)])

    expect(MAX_URL).toBe(2048)
    expect(actual).toEqual(cases)
  })

  it('numberStateChecksIntegerBeforeRange', () => {
    const windowCases: [raw: string, on: string, off: string][] = [
      ['', 'positive', 'ok'],
      ['  ', 'positive', 'ok'],
      ['0', 'positive', 'positive'],
      ['-1', 'positive', 'positive'],
      ['1.5', 'positive', 'positive'],
      ['1440.5', 'positive', 'positive'],
      ['abc', 'positive', 'positive'],
      ['1', 'ok', 'ok'],
      [' 10 ', 'ok', 'ok'],
      ['1440', 'ok', 'ok'],
      ['1441', 'range', 'range'],
    ]
    const thresholdCases: [raw: string, on: string, off: string][] = [
      ['1000000', 'ok', 'ok'],
      ['1000001', 'range', 'range'],
    ]

    const states = (cases: [string, string, string][], max: number) =>
      cases.map(([raw]) => [raw, numberState(raw, true, max), numberState(raw, false, max)])

    expect([MAX_WINDOW, MAX_THRESHOLD]).toEqual([1440, 1000000])
    expect(states(windowCases, MAX_WINDOW)).toEqual(windowCases)
    expect(states(thresholdCases, MAX_THRESHOLD)).toEqual(thresholdCases)
  })

  it('testParamsOmitInvalidNumbers', () => {
    const url = ' https://hooks.example.test/waf '

    const zeroThreshold = testParams({ url, windowMinutes: '10', threshold: '0' })
    const blankThreshold = testParams({ url, windowMinutes: '1441', threshold: '' })
    const bothValid = testParams({ url, windowMinutes: ' 1440 ', threshold: '1000000' })

    expect(zeroThreshold).toStrictEqual({ url: 'https://hooks.example.test/waf', windowMinutes: 10 })
    expect(blankThreshold).toStrictEqual({ url: 'https://hooks.example.test/waf' })
    expect(bothValid).toStrictEqual({ url: 'https://hooks.example.test/waf', windowMinutes: 1440, threshold: 1000000 })
  })

  it('formatMinuteDropsSeconds', () => {
    expect(formatMinute(new Date(2026, 11, 29, 16, 10, 42).getTime())).toBe('2026-12-29 16:10')
    expect(formatMinute(new Date(2026, 0, 2, 3, 4, 59).getTime())).toBe('2026-01-02 03:04')
  })

  it('reasonKeyCoversFiveReasons', () => {
    expect(['timeout', 'unreachable', 'blocked', 'http', 'invalid'].map(reasonKey)).toEqual([
      'crowdsecGuardStr.wafWebhookTimeout',
      'crowdsecGuardStr.wafWebhookUnreachable',
      'crowdsecGuardStr.wafWebhookBlockedAddress',
      'crowdsecGuardStr.wafWebhookHttpStatus',
      'crowdsecGuardStr.wafWebhookUrlInvalid',
    ])
  })
})
