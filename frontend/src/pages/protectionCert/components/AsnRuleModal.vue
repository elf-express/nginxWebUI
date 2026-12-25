<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Input, Modal, message } from 'ant-design-vue'
import { t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { saveAsnRule } from '../api'
import type { AsnRuleRow } from '../types'

const props = defineProps<{
  open: boolean
  /** null＝新增 */
  rule: AsnRuleRow | null
  readonly: boolean
}>()
const emit = defineEmits<{ saved: []; close: [] }>()

const asn = ref('')
const orgName = ref('')
const submitting = ref(false)

watch(() => props.open, (open) => {
  if (!open) return
  asn.value = props.rule?.asn ?? ''
  orgName.value = props.rule?.orgName ?? ''
}, { immediate: true })

async function submit(): Promise<void> {
  if (submitting.value) return
  const value = asn.value.trim()
  if (!/^\d+$/.test(value)) {
    message.warning(t('asnStr.invalidAsn'))
    return
  }
  submitting.value = true
  try {
    await saveAsnRule({ id: props.rule?.id ?? '', asn: value, orgName: orgName.value.trim() })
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
  <Modal v-if="open" :open="open" :title="t(rule ? 'asnStr.editTitle' : 'asnStr.addTitle')" :width="450" @cancel="close">
    <div style="margin-bottom: 12px">
      <label for="asn-rule-asn">{{ t('asnStr.asn') }}</label>
      <Input id="asn-rule-asn" v-model:value="asn" :placeholder="t('asnStr.asnTip')" :disabled="readonly" />
    </div>
    <div style="margin-bottom: 12px">
      <label for="asn-rule-org">{{ t('asnStr.orgName') }}</label>
      <Input id="asn-rule-org" v-model:value="orgName" :placeholder="t('asnStr.orgTip')" :disabled="readonly" />
    </div>
    <template #footer>
      <Button v-if="!readonly" type="primary" data-action="asn-rule-submit" :disabled="submitting" @click="submit">{{ t('commonStr.submit') }}</Button>
      <Button data-action="asn-rule-close" :disabled="submitting" @click="close">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>
