<script setup lang="ts">
import { reactive, ref } from 'vue'
import { Button, Input, message } from 'ant-design-vue'
import { FolderOpenOutlined } from '@ant-design/icons-vue'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import FormModal from '../../shared/components/FormModal.vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fileNameOf, isZipPath, saveWww, uploadZip } from './api'

// 每次開啟都是新元件（v-if），上一次的上傳不會帶過來
const props = defineProps<{ initial: { id: string; dir: string } }>()
const emit = defineEmits<{ saved: []; cancel: [] }>()
const form = reactive({ id: props.initial.id, dir: props.initial.dir, dirTemp: '' })
const fileName = ref('')
const picking = ref(false)
const uploading = ref(false)
const submitting = ref(false)

async function picked(file: File | null) {
  if (!file) return
  uploading.value = true
  try {
    const path = await uploadZip(file)
    if (!isZipPath(path)) {
      message.warning(t('wwwStr.onlyZip'))
      return
    }
    fileName.value = fileNameOf(path)
    form.dirTemp = path
  } catch (error) {
    notifyError(error)
  } finally {
    uploading.value = false
  }
}

async function submit() {
  if (submitting.value || uploading.value) return
  if (!form.dir) {
    message.warning(t('wwwStr.noFill'))
    return
  }
  if (!form.dirTemp) {
    message.warning(t('wwwStr.noUpload'))
    return
  }
  submitting.value = true
  try {
    await saveWww(form)
    emit('saved')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <FormModal
    open
    :title="t(form.id ? 'wwwStr.editOrUpdate' : 'wwwStr.add')"
    :width="560"
    :submitting="submitting"
    @submit="submit"
    @cancel="!submitting && emit('cancel')"
  >
    <div class="field">
      <label for="www-dir">{{ t('wwwStr.dir') }}</label>
      <div class="inline">
        <Input id="www-dir" v-model:value="form.dir" :disabled="submitting" />
        <Button :aria-label="t('commonStr.selectFile')" :disabled="submitting" @click="picking = true">
          <template #icon><FolderOpenOutlined /></template>
        </Button>
      </div>
    </div>
    <div class="field">
      <span class="field-label">{{ t('wwwStr.upload') }}</span>
      <div class="inline">
        <FilePickButton :label="t('wwwStr.select')" :loading="uploading" :disabled="submitting" @picked="picked" />
        <span class="www-file-name">{{ fileName }}</span>
      </div>
      <p class="tips">{{ t('wwwStr.tips') }}</p>
    </div>
  </FormModal>
  <ServerFilePicker :open="picking" @select="form.dir = $event" @close="picking = false" />
</template>

<style scoped>
.field { margin-bottom: 12px; }
.field > label, .field-label { display: block; margin-bottom: 4px; }
.inline { display: flex; align-items: center; gap: 8px; }
.www-file-name { color: #595959; overflow-wrap: anywhere; }
.tips { margin: 8px 0 0; color: #737373; }
</style>
