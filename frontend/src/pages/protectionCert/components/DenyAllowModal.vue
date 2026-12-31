<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { Button, Input, Modal, message } from 'ant-design-vue'
import { confirmAction } from '../../../shared/confirm'
import { t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { saveDenyAllow } from '../api'
import { ipStats, joinIps, normalizeFetchTime, tagsFromStored, type IpTag } from '../ipTags'
import type { DenyAllowDetail, DenyAllowType } from '../types'
import IpTagEditor from './IpTagEditor.vue'

const props = defineProps<{
  open: boolean
  type: DenyAllowType
  /** null＝新增 */
  detail: DenyAllowDetail | null
  superAdmin: boolean
}>()
const emit = defineEmits<{ saved: []; close: [] }>()

const name = ref('')
const sourceUrl = ref('')
const fetchTime = ref('')
const fetchTimeInvalid = ref(false)
// 名單可能有上萬筆，且一律整個換新，不需要深層響應
const tags = shallowRef<IpTag[]>([])
const submitting = ref(false)
// 連按提交可能疊出多個確認框：送出或關窗時換一輪，之前開的確認框全部失效
let round = 0
const editor = ref<InstanceType<typeof IpTagEditor>>()

watch(() => props.open, (open) => {
  round += 1
  if (!open) return
  name.value = props.detail?.name ?? ''
  sourceUrl.value = props.detail?.sourceUrl ?? ''
  fetchTime.value = props.detail?.fetchTime ?? ''
  tags.value = tagsFromStored(props.detail?.ip ?? null)
}, { immediate: true })
watch([fetchTime, () => props.open], () => { fetchTimeInvalid.value = false })

function submit(): void {
  if (submitting.value) return
  editor.value!.commitInput()
  if (name.value === '') {
    message.warning(t('serverStr.noFill'))
    return
  }
  // 沒有 IP 但有來源 URL 時放行，由後端即時抓取
  if (!tags.value.length && sourceUrl.value.trim() === '') {
    message.warning(t('denyAllowStr.emptyList'))
    return
  }
  const time = normalizeFetchTime(fetchTime.value)
  if (time === null) {
    fetchTimeInvalid.value = true
    return
  }
  const { invalid } = ipStats(tags.value, '')
  if (invalid === 0) {
    void doSave(time)
    return
  }
  const opened = round
  confirmAction('denyAllowStr.invalidWarn', async () => {
    if (opened === round) await doSave(time)
  }, [invalid])
}

async function doSave(time: string): Promise<void> {
  round += 1
  submitting.value = true
  try {
    await saveDenyAllow({
      id: props.detail?.id ?? '',
      type: props.detail?.type ?? props.type,
      ip: joinIps(tags.value),
      name: name.value,
      sourceUrl: sourceUrl.value,
      fetchTime: time,
    })
    emit('saved')
  } catch (err) {
    notifyError(err)
  } finally {
    submitting.value = false
  }
}

// 送出中不能關窗，否則結果回來時會關掉之後開的另一個對話框
function close(): void {
  if (!submitting.value) emit('close')
}

defineExpose({ submitting })
</script>

<template>
  <Modal
    v-if="open"
    :open="open"
    :title="t(detail ? 'commonStr.edit' : 'commonStr.add')"
    :width="750"
    :style="{ maxWidth: '90vw' }"
    @cancel="close"
  >
    <div class="da-field">
      <label class="da-label" for="da-name">{{ t('denyAllowStr.name') }}</label>
      <Input id="da-name" v-model:value="name" :disabled="!superAdmin" />
    </div>
    <div class="da-field">
      <label class="da-label" for="da-source-url">{{ t('denyAllowStr.sourceUrl') }}</label>
      <Input id="da-source-url" v-model:value="sourceUrl" :placeholder="t('denyAllowStr.sourceUrlTip')" :disabled="!superAdmin" />
    </div>
    <div class="da-field">
      <label class="da-label" for="da-fetch-time">{{ t('denyAllowStr.fetchTime') }}</label>
      <Input
        id="da-fetch-time"
        v-model:value="fetchTime"
        :placeholder="t('denyAllowStr.fetchTimeTip')"
        :disabled="!superAdmin"
        :status="fetchTimeInvalid ? 'error' : ''"
        :aria-describedby="fetchTimeInvalid ? 'da-fetch-time-error' : undefined"
      />
      <div v-if="fetchTimeInvalid" id="da-fetch-time-error" class="da-fetch-time-error" role="alert">{{ t('denyAllowStr.fetchTimeTip') }}</div>
    </div>
    <div class="da-field" role="group" aria-labelledby="da-ip-label">
      <span id="da-ip-label" class="da-label">{{ t('denyAllowStr.ipTip') }}</span>
      <div class="da-hint">{{ t('denyAllowStr.formatHint') }}</div>
      <IpTagEditor ref="editor" v-model:tags="tags" :readonly="!superAdmin" />
    </div>
    <template #footer>
      <Button v-if="superAdmin" type="primary" data-action="da-submit" :disabled="submitting" @click="submit">{{ t('commonStr.submit') }}</Button>
      <Button data-action="da-close" :disabled="submitting" @click="close">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.da-field { margin-bottom: 12px; }
.da-label { display: block; margin-bottom: 4px; }
.da-hint { margin-bottom: 6px; color: #52514E; font-size: 12px; }
.da-fetch-time-error { margin-top: 2px; color: #C73E3E; font-size: 12px; }
</style>
