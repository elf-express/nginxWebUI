import { ApiError } from './http'

export function isMissingEndpoint(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}
