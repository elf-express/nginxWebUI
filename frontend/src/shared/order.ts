import { post } from './http'

export function setOrder(endpoint: string, id: string, count: number): Promise<void> {
  return post(`${endpoint}/setOrder`, { id, count })
}
