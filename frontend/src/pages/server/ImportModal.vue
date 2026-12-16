<script setup lang="ts">
import { ref, watch } from 'vue'
import { FolderOpenOutlined } from '@ant-design/icons-vue'
import { Button, Input, Modal, message } from 'ant-design-vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { importServer } from './api'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ imported: []; close: [] }>()
const path = ref('')
const picking = ref(false)
const submitting = ref(false)

watch(() => props.open, open => {
  if (open) path.value = ''
  else picking.value = false
})

async function submit() {
  if (submitting.value) return
  submitting.value = true
  try {
    message.success(await importServer(path.value))
    emit('imported')
    emit('close')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Modal
    :open="open" :title="t('serverStr.importServer')" :width="500" :closable="!submitting"
    :mask-closable="!submitting" :keyboard="!submitting" @cancel="emit('close')"
  >
    <div data-dialog="import">
      <p>{{ t('serverStr.importMsg') }}</p>
      <div class="path-picker">
        <Input
          id="import-path" v-model:value="path" :disabled="submitting"
          :placeholder="t('commonStr.filePath')" :aria-label="t('commonStr.filePath')"
        />
        <Button data-action="pick-path" :disabled="submitting" :aria-label="t('commonStr.selectPath')" @click="picking = true">
          <template #icon><FolderOpenOutlined /></template>
        </Button>
      </div>
    </div>
    <template #footer>
      <Button type="primary" data-action="do-import" :loading="submitting" @click="submit">{{ t('serverStr.importServer') }}</Button>
      <Button :disabled="submitting" @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
  <ServerFilePicker :open="picking" @select="path = $event" @close="picking = false" />
</template>

<style scoped>
.path-picker { display: flex; gap: 8px; }
</style>
