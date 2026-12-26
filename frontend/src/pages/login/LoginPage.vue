<script setup lang="ts">
import { ref } from 'vue'
import { ConfigProvider, Spin } from 'ant-design-vue'
import { antLocaleOf } from '../../shared/antLocale'
import { autoLogin } from './api'
import { clearRemember, readAutoKey, saveRemember } from './form'
import InitAdminForm from './InitAdminForm.vue'
import LoginForm from './LoginForm.vue'
import { loginState } from './state'

const { initialized, lang, ssoConfigured } = loginState.data!
const theme = { token: { colorPrimary: '#1e9fff' } }
const locale = antLocaleOf(lang)
const autoKey = initialized ? readAutoKey(localStorage, Date.now()) : null
const signingIn = ref(autoKey !== null)

async function signInWithKey(key: string) {
  try {
    await autoLogin(key)
    saveRemember(localStorage, key, Date.now())
    window.location.href = '/adminPage/monitor'
  } catch {
    clearRemember(localStorage)
    signingIn.value = false
  }
}

if (autoKey) void signInWithKey(autoKey)
</script>

<template>
  <ConfigProvider :theme="theme" :locale="locale" :auto-insert-space-in-button="false">
    <main class="login-page">
      <div class="login-card">
        <InitAdminForm v-if="!initialized" :lang="lang" />
        <div v-else-if="signingIn" class="login-loading"><Spin size="large" /></div>
        <LoginForm v-else :sso-configured="ssoConfigured" />
      </div>
    </main>
  </ConfigProvider>
</template>

<style scoped>
.login-page {
  display: flex; align-items: center; justify-content: center; min-height: 100vh; box-sizing: border-box; padding: 40px 16px;
  background: url('/img/background.svg') center / cover;
}
.login-card {
  position: relative; width: 420px; max-width: 100%; box-sizing: border-box; padding: 34px 36px 30px;
  background: #fff; border-radius: 8px; box-shadow: 0 18px 50px rgba(0, 0, 0, .28), 0 2px 8px rgba(0, 0, 0, .12);
}
.login-loading { padding: 48px 0; text-align: center; }
</style>
