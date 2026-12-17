<script setup lang="ts">
import CodeEditor from '../../shared/components/CodeEditor.vue'
import { t } from '../../shared/i18n'
import SubFileList from './SubFileList.vue'
import type { ConfExt } from './types'

defineProps<{ ext: ConfExt | null; decompose: boolean }>()
</script>

<template>
  <section class="target-main" aria-labelledby="conf-label-nginxPath">
    <CodeEditor :model-value="ext?.conf ?? ''" readonly :aria-label="t('confStr.target')" />
    <SubFileList v-if="decompose && ext?.fileList.length" class="target-subs" :files="ext.fileList" readonly />
  </section>
</template>
