<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CODE_EDITOR_OPTIONS, codeMirrorGlobal, type CodeMirrorLike } from '../codeEditor'
import { t } from '../i18n'

const model = defineModel<string>({ required: true })
const props = withDefaults(defineProps<{
  readonly?: boolean
  visible?: boolean
  borderColor?: string
  borderWidth?: string
  ariaLabel?: string
}>(), {
  readonly: false,
  visible: true,
  borderColor: '#444',
  borderWidth: '1px',
})

const textarea = ref<HTMLTextAreaElement>()
const missingCodeMirror = ref(false)
let editor: CodeMirrorLike | undefined

function updateBorder() {
  if (editor) {
    editor.getWrapperElement().style.border = `${props.borderWidth} solid ${props.borderColor}`
  }
}

onMounted(() => {
  const codeMirror = codeMirrorGlobal()
  if (!codeMirror) {
    missingCodeMirror.value = true
    return
  }

  const instance = codeMirror.fromTextArea(textarea.value!, {
    ...CODE_EDITOR_OPTIONS,
    readOnly: props.readonly,
    ...(props.ariaLabel === undefined ? {} : { screenReaderLabel: props.ariaLabel }),
  })
  editor = instance
  if (props.readonly) instance.getWrapperElement().style.backgroundColor = '#303030'
  updateBorder()
  instance.on('change', () => {
    const value = instance.getValue()
    if (model.value !== value) model.value = value
  })
})

watch(model, (value) => {
  if (editor && editor.getValue() !== value) editor.setValue(value)
})
watch([() => props.borderWidth, () => props.borderColor], updateBorder)
watch(() => props.visible, async (visible) => {
  if (!visible) return
  await nextTick()
  if (props.visible) editor?.refresh()
})

onBeforeUnmount(() => {
  editor?.toTextArea()
  editor = undefined
})
</script>

<template>
  <div class="code-editor">
    <p v-if="missingCodeMirror" class="code-editor-error">{{ t('commonStr.errorInfo') }}</p>
    <textarea v-else ref="textarea" :value="model" :readonly="readonly" :aria-label="ariaLabel" />
  </div>
</template>
