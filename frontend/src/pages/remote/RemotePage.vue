<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { SessionExpiredError } from '../../shared/http'
import HaStatusPanel from './HaStatusPanel.vue'
import { fetchHaStatus } from './haApi'
import type { HaStatus } from './types'

const POLL_MS = 30_000
const status = shallowRef<HaStatus | null>(null)
/** 再上一次成功讀到的狀態 */
const prev = shallowRef<HaStatus | null>(null)
const loadError = ref(false)
const enabled = computed(() => !!status.value?.enabled)

/** 只採用最後發出的那一次；停用前發出的讀取晚回來時是舊狀態 */
let lastRequest = 0
let reading = false
async function readStatus() {
  const request = ++lastRequest
  reading = true
  try {
    const next = await fetchHaStatus()
    if (request !== lastRequest) return
    prev.value = status.value
    status.value = next ?? null
    loadError.value = false
  } catch (e) {
    // 登入過期時頁面正在轉到登入頁
    if (request === lastRequest && !(e instanceof SessionExpiredError)) loadError.value = true
  } finally {
    if (request === lastRequest) reading = false
  }
}
onMounted(readStatus)

let timer: ReturnType<typeof setInterval> | undefined
watch(enabled, on => {
  clearInterval(timer)
  if (!on) return
  timer = setInterval(() => {
    if (!reading) void readStatus()
  }, POLL_MS)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  lastRequest++
})
</script>

<template>
  <PageFrame title-key="menuStr.remote">
    <!-- 不用 PageFrame 的 loadError：它會卸載狀態區，停用結果就不見了 -->
    <HaStatusPanel :status="status" :prev="prev" :after-sync="false" :load-error="loadError" @changed="readStatus" />
  </PageFrame>
</template>
