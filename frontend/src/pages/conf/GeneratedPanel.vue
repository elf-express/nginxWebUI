<script setup lang="ts">
import CodeEditor from '../../shared/components/CodeEditor.vue'
import TruncatedTip from '../../shared/components/TruncatedTip.vue'
import { t } from '../../shared/i18n'
import SubFileList from './SubFileList.vue'
import type { ConfFile } from './types'

defineProps<{ tmp: string; editMode: boolean; decompose: boolean }>()
const main = defineModel<string>('main', { required: true })
const subs = defineModel<ConfFile[]>('subs', { required: true })
</script>

<template>
  <section class="generated-column">
    <TruncatedTip :text="`${t('confStr.build')}：${tmp}`" v-slot="{ setEl, tabindex }">
      <h2 :ref="setEl" class="panel-title" :tabindex="tabindex">{{ t('confStr.build') }}：{{ tmp }}</h2>
    </TruncatedTip>
    <CodeEditor v-model="main" class="generated-main main-editor" :aria-label="t('confStr.build')"
      :border-color="editMode ? '#FF5722' : '#444'" :border-width="editMode ? '2px' : '1px'" />
    <SubFileList v-if="decompose && subs.length" v-model:files="subs" class="generated-subs" :readonly="false" />
  </section>
</template>
