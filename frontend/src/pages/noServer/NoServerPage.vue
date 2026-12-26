<script setup lang="ts">
import { ConfigProvider, Result } from 'ant-design-vue'
import { antLocaleOf } from '../../shared/antLocale'
import { t } from '../../shared/i18n'
import { loginState } from '../login/state'

const theme = { token: { colorPrimary: '#1e9fff' } }
const locale = antLocaleOf(loginState.data!.lang)
</script>

<template>
  <ConfigProvider :theme="theme" :locale="locale">
    <div class="no-server">
      <div class="no-server-card">
        <Result status="warning" :sub-title="t('loginStr.remoteError')">
          <template #title><h1 class="no-server-title">{{ t('commonStr.error') }}</h1></template>
        </Result>
      </div>
    </div>
  </ConfigProvider>
</template>

<style scoped>
.no-server { display: flex; justify-content: center; padding: 48px 16px; }
.no-server-card { width: 420px; max-width: 100%; box-sizing: border-box; background: #fff; border-radius: 8px; box-shadow: 0 2px 8px rgba(0, 0, 0, .12); }
.no-server-title { margin: 0; font-size: 20px; font-weight: 600; }
</style>
