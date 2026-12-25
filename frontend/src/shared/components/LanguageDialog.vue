<script setup lang="ts">
import { ref, watch } from 'vue'
import { Alert, Button, Modal, Radio, RadioGroup } from 'ant-design-vue'
import { ApiError } from '../http'
import { LANG_OPTIONS, changeLanguage, type LangCode } from './languageDialog'

// 文字由使用端的字典提供：外框與登入頁各有自己的字典
const props = defineProps<{ open: boolean; current: LangCode; t: (key: string) => string }>()
const emit = defineEmits<{ 'update:open': [boolean] }>()
const selected = ref<LangCode>(props.current)
const submitting = ref(false)
const error = ref('')

watch(() => props.open, (open) => {
  if (!open) return
  selected.value = props.current
  error.value = ''
}, { immediate: true })

async function submit(): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  error.value = ''
  try {
    await changeLanguage(selected.value)
  } catch (err) {
    error.value = (err instanceof ApiError && err.message) || props.t('commonStr.errorInfo')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Modal :open="open" :title="t('commonStr.changeLang')" @cancel="emit('update:open', false)">
    <RadioGroup v-model:value="selected" class="language-options">
      <Radio v-for="option in LANG_OPTIONS" :key="option.code" :value="option.code">
        <img :src="`/img/${option.flag}.svg`" alt="" class="language-flag" /> {{ option.label }}
      </Radio>
    </RadioGroup>
    <Alert v-if="error" type="error" class="language-error" :message="error" />
    <template #footer>
      <Button type="primary" :loading="submitting" :disabled="submitting" @click="submit">{{ t('commonStr.submit') }}</Button>
      <Button @click="emit('update:open', false)">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.language-options { display: flex; flex-direction: column; gap: 12px; padding: 8px 0; }
.language-flag { width: 20px; margin-right: 4px; vertical-align: -2px; }
.language-error { margin-top: 12px; }
</style>
