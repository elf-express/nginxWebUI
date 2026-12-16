<script setup lang="ts">
import { computed } from 'vue'
import { parseCommandOutput } from '../commandOutput'

const props = defineProps<{ text: string }>()
const lines = computed(() => parseCommandOutput(props.text))
</script>

<template>
  <div
    class="command-output"
    style="font-family: monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 360px; overflow-y: auto"
  >
    <div v-for="(line, i) in lines" :key="i">
      <template v-for="(seg, j) in line" :key="j">
        <span v-if="seg.emphasis" class="command-output-em">{{ seg.text }}</span>
        <template v-else>{{ seg.text }}</template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.command-output > div {
  min-height: 1lh;
}

.command-output-em {
  color: #1e9fff;
  font-weight: bold;
}
</style>
