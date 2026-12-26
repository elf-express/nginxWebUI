import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import CodeEditor from '../../shared/components/CodeEditor.vue'
import TargetPanel from './TargetPanel.vue'
import SubFileList from './SubFileList.vue'

const ext = { conf: 'main', fileList: [{ name: 'a', conf: 'sub' }] }
function mountPanel(decompose = false) {
  return mount(TargetPanel, { props: { ext, decompose }, global: { stubs: { CodeEditor: true, SubFileList: true } } })
}
it('labelled by path field and readonly editor', () => {
  const w = mountPanel()
  expect(w.get('section.target-main').attributes('aria-labelledby')).toBe('conf-label-nginxPath')
  expect(w.find('h1,h2,h3,label').exists()).toBe(false)
  expect(w.getComponent(CodeEditor).props()).toMatchObject({ readonly: true, modelValue: 'main', ariaLabel: 'confStr.target' })
})
it('sub files only when decompose', async () => {
  const w = mountPanel()
  expect(w.find('.target-subs').exists()).toBe(false)
  await w.setProps({ decompose: true })
  expect(w.getComponent(SubFileList).props()).toMatchObject({ readonly: true, files: ext.fileList })
  await w.setProps({ ext: { conf: '', fileList: [] } })
  expect(w.find('.target-subs').exists()).toBe(false)
})
it('has no write action', () => {
  const w = mount(TargetPanel, { props: { ext, decompose: true }, global: { stubs: { CodeEditor: true } } })
  expect(w.findAllComponents(CodeEditor).map(editor => editor.props('readonly'))).toEqual([true, true])
  expect(w.find('[data-action]').exists()).toBe(false)
})
