<script setup lang="ts">
import { ref, watch } from 'vue'
import { Checkbox } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import { confirmAction } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { saveGuide } from './api'

// 設定精靈：勾選會刪除並重建同名舊模式資料，所以先確認；不勾送出沒有作用
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()

const logStatus = ref(false)
const submitting = ref(false)

watch(() => props.open, open => {
  if (!open) return
  logStatus.value = false
  submitting.value = false
}, { immediate: true })

function done() {
  emit('saved')
  emit('close')
}

function submit() {
  if (submitting.value) return
  if (logStatus.value) {
    // 確認框取消時什麼都沒送，也還沒進入 submitting，所以不需要另外重設；
    // confirmAction 自己會 notifyError，這裡只負責 finally 重設 submitting
    confirmAction('stream.guideConfirm', async () => {
      if (submitting.value) return
      submitting.value = true
      try {
        await saveGuide(true)
      } finally {
        submitting.value = false
      }
      done()
    })
    return
  }
  void sendUnchecked()
}

async function sendUnchecked() {
  submitting.value = true
  try {
    await saveGuide(false)
    done()
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <FormModal :open="open" :title="t('httpStr.guide')" :width="800" :submitting="submitting" @submit="submit" @cancel="!submitting && emit('close')">
    <Checkbox id="logStatus" v-model:checked="logStatus" :disabled="submitting">{{ t('httpStr.logStatus') }}</Checkbox>
    <div class="guide-tips">{{ t('httpStr.logStatusTips') }}</div>
  </FormModal>
</template>

<style scoped>
.guide-tips { margin-top: 8px; color: rgba(0, 0, 0, 0.45); }
</style>
