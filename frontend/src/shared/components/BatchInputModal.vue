<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Modal, Textarea, message } from 'ant-design-vue'
import { parseBatchParams, type BatchItem } from '../batchParams'
import { t } from '../i18n'

const props = defineProps<{ open: boolean; unbalancedMode: 'append' | 'keep' }>()
const emit = defineEmits<{ apply: [items: BatchItem[]]; close: [] }>()
const example = 'proxy_set_header X-Real-IP $remote_addr\nclient_max_body_size 100m\nproxy_read_timeout 600s'
const text = ref('')

watch(() => props.open, open => {
  if (open) text.value = ''
})

function confirm() {
  if (!text.value.trim()) {
    emit('close')
    return
  }
  const { items, unbalanced } = parseBatchParams(text.value)
  if (unbalanced) {
    message.warning(t('serverStr.batchInputUnbalanced'))
    if (props.unbalancedMode === 'keep') return
  }
  emit('apply', items)
  emit('close')
}
</script>

<template>
  <Modal :open="open" :title="t('serverStr.batchInputTitle')" :width="700" @cancel="emit('close')">
    <div data-dialog="batch-input">
      <p>{{ t('serverStr.batchInputHint') }}</p>
      <pre>{{ example }}</pre>
      <Textarea
        id="batch-input-text"
        v-model:value="text"
        :rows="10"
        :placeholder="example"
        :aria-label="t('serverStr.batchInputTitle')"
      />
    </div>
    <template #footer>
      <Button type="primary" data-action="batch-confirm" @click="confirm">{{ t('serverStr.batchInputConfirm') }}</Button>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>
