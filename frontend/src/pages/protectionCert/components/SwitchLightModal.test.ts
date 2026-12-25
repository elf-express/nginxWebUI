import { mount } from '@vue/test-utils'
import { beforeEach, expect, it } from 'vitest'
import { setMessages } from '../../../shared/i18n'
import SwitchLightModal from './SwitchLightModal.vue'

beforeEach(() => setMessages({}))

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><button class="x" @click="$emit(\'cancel\')" /><slot /><footer><slot name="footer" /></footer></div>',
}
const open = (crowdsecConfigured: boolean, isOpen = true) =>
  mount(SwitchLightModal, { props: { open: isOpen, crowdsecConfigured }, global: { stubs: { AModal } } })
const labels = (w: ReturnType<typeof open>) => w.findAll('footer button').map((b) => b.text())

it('three buttons when crowdsec configured', () => {
  const w = open(true)
  expect(w.get('h3').text()).toBe('asnStr.switchLightTitle')
  expect(w.get('.dlg').text()).toContain('asnStr.switchLightMsg')
  expect(labels(w)).toEqual(['asnStr.switchLightKeep', 'asnStr.switchLightRevoke', 'commonStr.close'])
})

it('two buttons otherwise', () => {
  expect(labels(open(false))).toEqual(['asnStr.switchLightKeep', 'commonStr.close'])
  expect(open(false, false).find('.dlg').exists()).toBe(false)
})

it('buttons emit choices', async () => {
  const w = open(true)
  for (const button of w.findAll('footer button')) await button.trigger('click')
  expect(w.emitted('choose')).toEqual([['keep'], ['revoke']])
  expect(w.emitted('close')).toHaveLength(1)
  await w.get('.x').trigger('click')
  expect(w.emitted('close')).toHaveLength(2)
})
