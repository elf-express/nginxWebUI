<script setup lang="ts">
import { Button, Modal } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import NginxResultView from '../../shared/components/NginxResultView.vue'
import DiagCards from './DiagCards.vue'
import { diagnoseRaw } from './diagnostics'
defineProps<{ open: boolean; raw: string; title?: string; showAiFix?: boolean }>()
const emit = defineEmits<{ close: []; aiFix: [] }>()
function fix() {
  emit('aiFix')
  emit('close')
}
</script>
<template>
  <Modal :open="open" :title="title" wrap-class-name="conf-result-dialog" :width="810" :mask-closable="false"
    :keyboard="false" @cancel="emit('close')">
    <div class="results">
      <NginxResultView :raw="raw" />
      <DiagCards :matches="diagnoseRaw(raw)" />
    </div>
    <template #footer>
      <Button v-if="showAiFix" data-action="ai-fix" @click="fix">{{ t('aiStr.fixButton') }}</Button>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>
<style scoped>
.results { max-height: 60vh; overflow: auto; }
</style>
