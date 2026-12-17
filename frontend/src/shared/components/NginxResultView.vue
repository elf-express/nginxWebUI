<script setup lang="ts">
import { computed } from 'vue'
import { toResultText } from '../nginxResult'

const props = defineProps<{ raw: string }>()
const result = computed(() => toResultText(props.raw))
</script>

<template>
  <div v-if="result.command !== null" class="nginx-result-cmd">{{ result.command }}</div>
  <pre class="nginx-result-body">{{ result.lines.join('\n') }}</pre>
</template>

<style scoped>
.nginx-result-cmd {
  color: #1677ff;
}

.nginx-result-cmd,
.nginx-result-body {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
