<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Alert, Button, ConfigProvider, Result } from 'ant-design-vue'
import { antLocaleOf } from '../../shared/antLocale'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { loginState } from '../login/state'
import { backToLocal, logout } from './api'

const theme = { token: { colorPrimary: '#1e9fff' } }
const locale = antLocaleOf(loginState.data!.lang)
// 兩個按鈕共用：一個送出後另一個也不能送。離開頁面時不清掉，免得換頁前又按一次；從 bfcache 回來時重設
const busy = ref<'local' | 'logout' | null>(null)
const error = ref('')

async function onBackToLocal() {
  if (busy.value) return
  busy.value = 'local'
  error.value = ''
  try {
    await backToLocal()
    window.location.href = '/adminPage/monitor'
  } catch (err) {
    // 登入失效時 post 已經跳到登入頁
    if (err instanceof SessionExpiredError) return
    error.value = (err instanceof ApiError && err.message) || t('commonStr.errorInfo')
    busy.value = null
  }
}

async function onLogout() {
  if (busy.value) return
  busy.value = 'logout'
  error.value = ''
  try {
    await logout()
  } catch (err) {
    error.value = (err instanceof ApiError && err.message) || t('commonStr.errorInfo')
    busy.value = null
  }
}

// 從 bfcache 回來時頁面狀態還在，兩個按鈕會停在離開時的忙碌狀態，要重設才能再按
function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return
  busy.value = null
  error.value = ''
}

onMounted(() => addEventListener('pageshow', onPageShow))
onBeforeUnmount(() => removeEventListener('pageshow', onPageShow))
</script>

<template>
  <ConfigProvider :theme="theme" :locale="locale" :auto-insert-space-in-button="false">
    <div class="no-server">
      <div class="no-server-card">
        <Alert v-if="error" class="no-server-alert" type="error" show-icon :message="error" />
        <Result status="warning" :sub-title="t('loginStr.remoteError')">
          <template #title><h1 class="no-server-title">{{ t('commonStr.error') }}</h1></template>
          <template #extra>
            <Button type="primary" data-no-server-local :loading="busy === 'local'" :disabled="busy === 'logout'" @click="onBackToLocal">{{ t('shellStr.backToLocal') }}</Button>
            <Button data-no-server-logout :loading="busy === 'logout'" :disabled="busy === 'local'" @click="onLogout">{{ t('commonStr.exit') }}</Button>
          </template>
        </Result>
      </div>
    </div>
  </ConfigProvider>
</template>

<style scoped>
.no-server { display: flex; justify-content: center; padding: 48px 16px; }
.no-server-card { width: 420px; max-width: 100%; box-sizing: border-box; background: #fff; border-radius: 8px; box-shadow: 0 2px 8px rgba(0, 0, 0, .12); }
.no-server-alert { margin: 24px 24px 0; }
.no-server-title { margin: 0; font-size: 20px; font-weight: 600; }
</style>
