<script setup lang="ts">
import { Alert, Input, Modal } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import { confirmRequest, type HaResult } from './haApi'
import { HA_IP_KEYS, HA_IP_LABELS, useHaIps } from './HaRequestModal.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; done: [result: HaResult] }>()

// 三欄都由操作的人輸入，不帶入也不提示第一台填的值
const { ips, errors, reason, cleared, busy, composing, reasonBox, progressBox, ready, edit, submit, onEnter, cancel } = useHaIps({
  open: () => props.open,
  prefix: 'ha-confirm',
  initial: () => ({ primaryIp: '', standbyIp: '', vip: '' }),
  send: confirmRequest,
  // 權限被拒、要求已取消或過期時視窗已經沒有用，原因由主備區顯示
  staysWhenRefused: false,
  done: result => emit('done', result),
  close: () => emit('close'),
})

const hints = { primaryIp: 'remoteStr.haPrimaryIpPeerHint', standbyIp: 'remoteStr.haStandbyIpSelfHint', vip: 'remoteStr.haVipSameHint' }
</script>

<template>
  <Modal
    :open="open" :title="t('remoteStr.haConfirmRequest')" :width="520" :focus-trigger-after-close="false"
    :wrap-props="{ 'aria-describedby': 'ha-confirm-warning' }"
    :ok-text="t('remoteStr.haConfirmOk')" :cancel-text="t('remoteStr.haCancel')" :confirm-loading="busy"
    :ok-button-props="{ disabled: !ready }" :cancel-button-props="{ disabled: busy }" @ok="submit" @cancel="cancel"
  >
    <div class="ha-ips" :aria-busy="busy" @compositionstart="composing = true" @compositionend="composing = false">
      <Alert id="ha-confirm-warning" type="warning" show-icon role="note" :message="t('remoteStr.haOverwriteWarn')" />
      <div v-if="reason" ref="reasonBox" tabindex="-1"><Alert type="error" show-icon role="alert" :message="reason" /></div>
      <div v-for="key in HA_IP_KEYS" :key="key">
        <label :for="`ha-confirm-${key}`">{{ t(HA_IP_LABELS[key]) }}</label>
        <Input
          :id="`ha-confirm-${key}`" :value="ips[key]" :readonly="busy" autocomplete="off"
          :placeholder="key === 'vip' ? t('remoteStr.haPlaceholder') : undefined"
          :status="errors[key] ? 'error' : undefined" :aria-invalid="errors[key] ? 'true' : undefined"
          :aria-describedby="`ha-confirm-${key}-note`"
          @update:value="edit(key, $event)" @keydown.enter="onEnter"
        />
        <p :id="`ha-confirm-${key}-note`" :class="{ 'ha-ips-error': errors[key] }">{{ errors[key] || t(hints[key]) }}</p>
      </div>
    </div>
    <!-- 常駐：報讀器只唸已存在的 live region 裡的變動；放在 aria-busy 外面，否則可能等到結束才唸 -->
    <div ref="progressBox" class="ha-ips-live" data-region="progress" role="status" tabindex="-1">
      <Alert v-if="busy || cleared" type="info" show-icon role="presentation" :message="t(busy ? 'remoteStr.haConfirming' : 'remoteStr.haCleared')" />
    </div>
  </Modal>
</template>
