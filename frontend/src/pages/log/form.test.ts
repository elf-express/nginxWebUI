import { expect, it } from 'vitest'
import { validateLog } from './form'

it('validateLog rejects blank path', () => {
  for (const path of ['', '  ']) expect(validateLog({ id: '', path })).toBe('commonStr.noDir')
  expect(validateLog({ id: '', path: 'a b.log' })).toBeNull()
})
