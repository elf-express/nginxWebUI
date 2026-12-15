<script setup lang="ts">
import { ref, watch } from 'vue'
import { Textarea } from 'ant-design-vue'
import OkModal from '../../shared/components/OkModal.vue'
import { t } from '../../shared/i18n'
import { parseBatch, type ServerForm } from './servers'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ confirm: [rows: ServerForm[]]; close: [] }>()
const text = ref('')

watch(() => props.open, open => { if (open) text.value = '' }, { immediate: true })
</script>

<template>
  <OkModal :open="open" :title="t('upstreamStr.addServerBatch')" :width="800" :submitting="false" @submit="emit('confirm', parseBatch(text))" @cancel="emit('close')">
    <label for="batch-ip" class="batch-label">{{ t('upstreamStr.ipPort') }}</label>
    <Textarea id="batch-ip" v-model:value="text" :rows="12" :placeholder="t('upstreamStr.example')" />
  </OkModal>
</template>

<style scoped>
.batch-label { display: block; margin-bottom: 6px; }
</style>
