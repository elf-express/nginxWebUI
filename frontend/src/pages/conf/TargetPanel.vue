<script setup lang="ts">
import CodeEditor from '../../shared/components/CodeEditor.vue'
import TruncatedTip from '../../shared/components/TruncatedTip.vue'
import { t } from '../../shared/i18n'
import SubFileList from './SubFileList.vue'
import type { ConfExt } from './types'

defineProps<{ ext: ConfExt | null; path: string; decompose: boolean }>()
</script>

<template>
  <TruncatedTip :text="`${t('confStr.target')}：${path}`" v-slot="{ setEl, tabindex }">
    <h2 :ref="setEl" id="conf-target-title" class="panel-title" :tabindex="tabindex">{{ t('confStr.target') }}：{{ path }}</h2>
  </TruncatedTip>
  <section class="target-main" aria-labelledby="conf-target-title">
    <CodeEditor class="main-editor" :model-value="ext?.conf ?? ''" readonly :aria-label="t('confStr.target')" />
    <SubFileList v-if="decompose && ext?.fileList.length" class="target-subs" :files="ext.fileList" readonly />
  </section>
</template>
