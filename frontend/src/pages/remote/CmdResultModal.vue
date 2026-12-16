<script setup lang="ts">
import { Button, Modal } from 'ant-design-vue'
import CommandOutput from '../../shared/components/CommandOutput.vue'
import { t } from '../../shared/i18n'
import { okLabel } from '../../shared/okLabel'

defineProps<{ open: boolean; text: string }>()
defineEmits<{ close: [] }>()
</script>

<template>
  <Modal :open="open" :title="t('remoteStr.cmdOver')" :width="810" :keyboard="true" @cancel="$emit('close')">
    <CommandOutput :text="text" />
    <template #footer>
      <Button type="primary" @click="$emit('close')">{{ okLabel() }}</Button>
    </template>
  </Modal>
</template>
