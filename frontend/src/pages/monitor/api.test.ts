import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../../shared/http', () => ({ get, post }))

import { fetchLoad, fetchMonitorPageData, fetchNetwork, reloadPage, saveNginxGuide } from './api'

beforeEach(() => {
  get.mockReset()
  post.mockReset()
})

describe('monitor api', () => {
  it('reads page data with GET', async () => {
    const data = { disks: [], isInit: true, nginxExe: 'nginx', nginxDir: '' }
    get.mockResolvedValue(data)

    await expect(fetchMonitorPageData()).resolves.toEqual(data)
    expect(get.mock.calls).toEqual([['/adminPage/monitor/pageData']])
    expect(post).not.toHaveBeenCalled()
  })

  it('reads load with a POST without parameters, like the legacy page', async () => {
    const info = { cpuRatio: '1.00%', memRatio: '2.00%', cpuCount: 4, threadCount: 9, usedMemory: '1 GB', totalMemorySize: '2 GB' }
    post.mockResolvedValue(info)

    await expect(fetchLoad()).resolves.toEqual(info)
    expect(post.mock.calls).toEqual([['/adminPage/monitor/load']])
  })

  it('reads network with a POST without parameters, like the legacy page', async () => {
    const sample = { send: 1.5, receive: 2, time: '10:00:00' }
    post.mockResolvedValue(sample)

    await expect(fetchNetwork()).resolves.toEqual(sample)
    expect(post.mock.calls).toEqual([['/adminPage/monitor/network']])
  })

  it('saves the nginx guide with exactly nginxExe and nginxDir', async () => {
    post.mockResolvedValue(undefined)

    await saveNginxGuide('nginx', '')
    await saveNginxGuide('/usr/sbin/nginx', '/etc/nginx')

    expect(post.mock.calls).toEqual([
      ['/adminPage/monitor/addNginxGiudeOver', { nginxExe: 'nginx', nginxDir: '' }],
      ['/adminPage/monitor/addNginxGiudeOver', { nginxExe: '/usr/sbin/nginx', nginxDir: '/etc/nginx' }],
    ])
  })

  it('passes a failed save on to the caller', async () => {
    const error = new Error('bad path')
    post.mockRejectedValue(error)

    await expect(saveNginxGuide('x', 'y')).rejects.toBe(error)
  })

  it('reloadPage reloads the whole page', () => {
    const target = { reload: vi.fn() }

    reloadPage(target)

    expect(target.reload).toHaveBeenCalledTimes(1)
  })
})
