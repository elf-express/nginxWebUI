<script setup lang="ts">
import { t } from '../../shared/i18n'
import type { DiagMatch } from './types'
defineProps<{ matches: DiagMatch[] }>()
</script>
<template>
  <section v-if="matches.length">
    <h3>⚠ {{ t('confStr.diagTitle') }}</h3>
    <div v-for="(match, i) in matches" :key="i" class="diag-card">
      <strong>{{ t(match.descKey) }}</strong>
      <code v-if="match.detail">{{ match.detail }}</code>
      <p>{{ t(match.tipKey) }}</p>
    </div>
  </section>
</template>
<style scoped>
.diag-card { padding: 0.75rem; margin-block: 0.5rem; border-inline-start: 3px solid #faad14; }
code { margin-inline-start: 0.5rem; overflow-wrap: anywhere; }
</style>
