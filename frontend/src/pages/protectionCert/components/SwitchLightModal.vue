<script setup lang="ts">
import { Button, Modal } from 'ant-design-vue'
import { t } from '../../../shared/i18n'

defineProps<{ open: boolean; crowdsecConfigured: boolean }>()
defineEmits<{ choose: [mode: 'keep' | 'revoke']; close: [] }>()
</script>

<template>
  <Modal v-if="open" :open="open" :title="t('asnStr.switchLightTitle')" @cancel="$emit('close')">
    <p>{{ t('asnStr.switchLightMsg') }}</p>
    <template #footer>
      <Button type="primary" data-action="asn-light-keep" @click="$emit('choose', 'keep')">{{ t('asnStr.switchLightKeep') }}</Button>
      <!-- 沒有 CrowdSec 就無從撤銷 -->
      <Button v-if="crowdsecConfigured" danger data-action="asn-light-revoke" @click="$emit('choose', 'revoke')">{{ t('asnStr.switchLightRevoke') }}</Button>
      <Button data-action="asn-light-close" @click="$emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>
