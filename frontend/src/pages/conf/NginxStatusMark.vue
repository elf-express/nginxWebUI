<script setup lang="ts">
import { computed } from 'vue'
import { toNginxStatus } from '../../shared/nginxResult'
const props = defineProps<{ raw: string }>()
const status = computed(() => toNginxStatus(props.raw))
</script>

<template>
  <span class="nginx-status"><template v-if="status">{{ status.label }}<span :class="'nginx-state-' + status.color">{{ status.state }}</span></template><template v-else>{{ raw }}</template></span>
</template>

<style scoped>
.nginx-status { margin-inline-start: auto; align-self: center; }
.nginx-state-red { color: #FF5722; }
.nginx-state-green { color: #5FB878; }
</style>
