import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { setMessages } from '../../../shared/i18n'
import LegacyTabLink from './LegacyTabLink.vue'

it('link to legacy without hash', () => {
  setMessages({ 'spaStr.legacyLink': 'Classic <b>UI</b>' })
  const w = mount(LegacyTabLink)
  const link = w.get('a.pc-legacy-link')
  expect(link.attributes('href')).toBe('/adminPage/protectionCert?legacy=1')
  expect(link.text()).toBe('Classic <b>UI</b>')
  expect(w.find('b').exists()).toBe(false)
  expect(w.find('button').exists()).toBe(false)
  setMessages({})
})
