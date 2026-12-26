<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Alert, Button, Progress } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import { fetchLoad } from './api'
import { LOAD_DELAY_MS, createPoller } from './poller'
import { cpuDetail, diskLabel, memDetail, ratioValue } from './systemView'
import type { MonitorDisk, MonitorLoad } from './types'

/** disks 只在開頁時讀一次（同舊頁）；CPU 與記憶體由這張卡自己輪詢 load */
defineProps<{ disks: MonitorDisk[] }>()

const info = ref<MonitorLoad | null>(null)
/** 失敗停止後才為 true：重新載入鈕只在這時出現，輪詢中不會另外送請求 */
const failed = ref(false)

const cpuValue = computed(() => ratioValue(info.value?.cpuRatio))
const memValue = computed(() => ratioValue(info.value?.memRatio))
const cpuText = computed(() => (info.value ? cpuDetail(info.value, t) : ''))
const memText = computed(() => (info.value ? memDetail(info.value, t) : ''))

const poller = createPoller<MonitorLoad>({
  request: fetchLoad,
  delayMs: LOAD_DELAY_MS,
  onData: (data) => {
    info.value = data
  },
  onError: () => {
    failed.value = true
  },
})

function reload(): void {
  // 連按時第二下已不是失敗狀態，不會再送
  if (!failed.value) return
  failed.value = false
  poller.restart()
}

const onVisibilityChange = (): void => poller.onVisibilityChange()

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  poller.start()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  poller.stop()
})
</script>

<template>
  <section class="system-card" data-testid="system-card">
    <Alert
      v-if="failed"
      class="system-error"
      data-testid="load-error"
      role="alert"
      type="error"
      show-icon
      :message="t('spaStr.loadFailed')"
    >
      <template #action>
        <Button size="small" data-testid="load-reload" @click="reload">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>

    <div class="system-block" data-testid="cpu-section">
      <div class="system-head">
        <span>{{ t('monitorStr.cpuRatio') }}</span>
        <span v-if="info" class="system-detail" data-testid="cpu-detail">{{ cpuText }}</span>
      </div>
      <Progress
        data-testid="cpu-progress"
        role="progressbar"
        :percent="cpuValue"
        :aria-valuenow="cpuValue"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-label="t('monitorStr.cpuRatio')"
      />
    </div>

    <div class="system-block" data-testid="mem-section">
      <div class="system-head">
        <span>{{ t('monitorStr.memUse') }}</span>
        <span v-if="info" class="system-detail" data-testid="mem-detail">{{ memText }}</span>
      </div>
      <Progress
        data-testid="mem-progress"
        role="progressbar"
        :percent="memValue"
        :aria-valuenow="memValue"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-label="t('monitorStr.memUse')"
      />
    </div>

    <div class="system-block" data-testid="disk-section">
      <div class="system-head" data-testid="disk-header">{{ t('monitorStr.diskUse') }}</div>
      <p v-if="!disks.length" class="system-empty" data-testid="disk-empty">{{ t('commonStr.noData') }}</p>
      <div v-for="(disk, index) in disks" :key="index" class="system-disk" data-testid="disk-row">
        <span class="system-detail" data-testid="disk-label">{{ diskLabel(disk) }}</span>
        <Progress
          role="progressbar"
          :percent="ratioValue(disk.percent)"
          :aria-valuenow="ratioValue(disk.percent)"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-label="diskLabel(disk)"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.system-card {
  min-width: 0;
  padding: 16px;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  background: #fff;
}
.system-error {
  margin-bottom: 12px;
}
.system-block + .system-block {
  margin-top: 16px;
}
.system-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-weight: 500;
  margin-bottom: 4px;
}
.system-detail {
  color: teal;
  font-weight: 400;
  overflow-wrap: anywhere;
}
.system-disk {
  margin-top: 8px;
}
.system-empty {
  margin: 4px 0 0;
  color: rgba(0, 0, 0, 0.45);
}
</style>
