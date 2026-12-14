import { expect, it, vi } from 'vitest'
import { download } from './download'

it('download encodes params and clicks anchor', () => {
  const anchors: HTMLAnchorElement[] = []
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    anchors.push(this)
  })
  download('/adminPage/log/down', { id: 'a b#&' })
  download('/export')
  const [link, plain] = anchors
  expect(link.getAttribute('href')).toBe('/adminPage/log/down?id=a+b%23%26')
  expect(link.hasAttribute('download')).toBe(true)
  expect(plain.getAttribute('href')).toBe('/export')
  expect(document.querySelector('a[download]')).toBeNull()
  click.mockRestore()
})
