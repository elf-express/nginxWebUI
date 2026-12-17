import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import DiffModal from './DiffModal.vue'

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

const props = { open: true, before: 'old', after: 'new', baseTextName: 'Original', newTextName: 'Updated' }

function stubDiff() {
  vi.stubGlobal('difflib', {
    stringAsLines: (text: string) => text.split('\n'),
    SequenceMatcher: class {
      get_opcodes() { return [] }
    },
  })
  const buildView = vi.fn(({ baseTextLines }: { baseTextLines: string[] }) => {
    const table = document.createElement('table')
    table.insertRow().insertCell().appendChild(document.createTextNode(baseTextLines.join('\n')))
    return table
  })
  vi.stubGlobal('diffview', { buildView })
  return buildView
}

it('passes column titles', async () => {
  const buildView = stubDiff()
  mount(DiffModal, { props })
  await flushPromises()

  expect(buildView).toHaveBeenCalledWith(expect.objectContaining({
    baseTextName: 'Original',
    newTextName: 'Updated',
    viewType: 1,
  }))
})

it('missing difflib shows errorInfo', async () => {
  mount(DiffModal, { props })
  await flushPromises()
  expect(document.querySelector('.diff-output')?.textContent).toBe('commonStr.errorInfo')
})

it('content uses text nodes', async () => {
  stubDiff()
  const before = '<img src=x>'
  mount(DiffModal, { props: { ...props, before } })
  await flushPromises()

  expect(document.querySelector('.diff-output td')?.textContent).toBe(before)
  expect(document.querySelector('.diff-output img')).toBeNull()
})

it('renders separate columns when requested', async () => {
  const buildView = stubDiff()
  mount(DiffModal, { props: { ...props, sideBySide: true } })
  await flushPromises()
  expect(buildView).toHaveBeenCalledWith(expect.objectContaining({ viewType: 0 }))
})
