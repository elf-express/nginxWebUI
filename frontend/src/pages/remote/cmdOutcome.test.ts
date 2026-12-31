import { describe, expect, it } from 'vitest'
import { classifyCmd } from './cmdOutcome'

const HTML = '<img src=x> &lt;b&gt;'

describe('classifyCmd', () => {
  it.each([
    ['success false with msg', { success: false, msg: '無權操作此節點' }, { kind: 'rejected', msg: '無權操作此節點' }],
    ['success false without msg', { success: false }, { kind: 'rejected', msg: '' }],
    ['success false with non-string msg', { success: false, msg: 1 }, { kind: 'rejected', msg: '' }],
    ['text output', { success: true, obj: 'out' }, { kind: 'received', text: 'out' }],
    ['empty output', { success: true, obj: '' }, { kind: 'received', text: '' }],
    ['HTML in output', { success: true, obj: HTML }, { kind: 'received', text: HTML }],
    ['rejection wording in output', { success: true, obj: '無權操作此節點' }, { kind: 'received', text: '無權操作此節點' }],
    ['numeric obj', { success: true, obj: 1 }, { kind: 'unknown', msg: '' }],
    ['null obj', { success: true, obj: null }, { kind: 'unknown', msg: '' }],
    ['missing obj', { success: true }, { kind: 'unknown', msg: '' }],
    ['missing obj with msg', { success: true, msg: 'why' }, { kind: 'unknown', msg: 'why' }],
    ['missing success', { obj: 'out' }, { kind: 'unknown', msg: '' }],
    ['string success', { success: 'false', msg: 'why' }, { kind: 'unknown', msg: 'why' }],
    ['null body', null, { kind: 'unknown', msg: '' }],
    ['undefined body', undefined, { kind: 'unknown', msg: '' }],
    ['string body', 'out', { kind: 'unknown', msg: '' }],
  ])('%s', (_name, json, expected) => {
    expect(classifyCmd(json)).toStrictEqual(expected)
  })
})
