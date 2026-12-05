<script setup lang="ts">
import { t } from '../../shared/i18n'
import { SCOPE_KEYS, type AiCandidate } from './types'

defineProps<{ candidates: readonly AiCandidate[]; ctx: string }>()
</script>
<template>
  <ul class="ai-panel-candidates">
    <li v-for="c in candidates" :key="`${c.type}-${c.id}`">
      <a v-if="c.page" :href="`${ctx}${c.page}`">{{ t('aiStr.candidateItem', t(SCOPE_KEYS[c.scope]), c.line) }}</a>
      <span v-else>{{ t('aiStr.candidateItem', t(SCOPE_KEYS[c.scope]), c.line) }}</span>
    </li>
  </ul>
</template>
