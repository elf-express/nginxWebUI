<script setup lang="ts">
import { Alert, Breadcrumb, BreadcrumbItem, Button, ConfigProvider } from 'ant-design-vue'
import { antLocaleOf } from '../antLocale'
import { getLang, t } from '../i18n'
import { adminTheme } from '../theme'

defineProps<{ titleKey: string; loadError?: boolean; loadMessage?: string | null }>()
defineEmits<{ reload: [] }>()

const locale = antLocaleOf(getLang())
</script>

<template>
  <ConfigProvider :theme="adminTheme" :locale="locale">
    <div class="spa-page" :style="{ padding: '15px', background: adminTheme.token?.colorBgLayout }">
      <h1 class="spa-title" style="font-size: 18px; font-weight: 500; margin: 0 0 8px">{{ t(titleKey) }}</h1>
      <Breadcrumb class="spa-breadcrumb" style="margin-bottom: 15px">
        <BreadcrumbItem><a href="/adminPage/monitor">{{ t('commonStr.home') }}</a></BreadcrumbItem>
        <BreadcrumbItem>{{ t(titleKey) }}</BreadcrumbItem>
      </Breadcrumb>
      <Alert v-if="loadError" type="error" show-icon :message="loadMessage || t('spaStr.loadFailed')">
        <template #action>
          <Button size="small" @click="$emit('reload')">{{ t('spaStr.reload') }}</Button>
        </template>
      </Alert>
      <template v-else>
        <div v-if="$slots.toolbar" class="spa-toolbar" style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px">
          <slot name="toolbar" />
        </div>
        <slot />
      </template>
    </div>
  </ConfigProvider>
</template>
