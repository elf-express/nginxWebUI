import { expect, it } from 'vitest'
import { ApiError } from './http'
import { isMissingEndpoint } from './missingEndpoint'

it('only 404 ApiError', () => {
  expect(isMissingEndpoint(new ApiError('', 404))).toBe(true)
  for (const error of [new ApiError(''), new ApiError('', 500), new Error('x'), null, { status: 404 }]) {
    expect(isMissingEndpoint(error)).toBe(false)
  }
})
