<script setup lang="ts">
import { computed } from 'vue'
import { Alert, Button, Modal } from 'ant-design-vue'
import { t } from './i18n'
import type { ShellData, UpdateInfo, UpgradeStatus } from './types'

// status 是 null 代表還不知道（還沒回來，或讀取失敗）：看得到版號與更新內容，但不能開始
const props = defineProps<{ open: boolean; update: UpdateInfo; status: UpgradeStatus | null; admin: ShellData['admin']; currentVersion: string }>()
const emit = defineEmits<{ 'update:open': [boolean]; start: [] }>()

type Screen = 'limited' | 'missing' | 'unknown' | 'single' | 'pair'
const screen = computed<Screen>(() => {
  if (props.admin.type !== 0) return 'limited'
  if (!props.status) return 'unknown'
  if (!props.status.installed) return 'missing'
  return props.status.nodes ? 'pair' : 'single'
})
const readOnly = computed(() => screen.value === 'limited' || screen.value === 'missing')
const introKeys: Record<Screen, string> = {
  limited: 'shellStr.upgradeSuperOnly',
  missing: 'shellStr.upgradeInstall',
  unknown: '',
  single: 'shellStr.upgradeIntroSingle',
  pair: 'shellStr.upgradeIntroHa',
}
const introKey = computed(() => introKeys[screen.value])
const linkText = computed(() => t(screen.value === 'missing' ? 'shellStr.upgradeInstructions' : 'shellStr.upgradeNotes'))
const release = computed(() => ({ href: props.update.url, target: '_blank', rel: 'noopener noreferrer', 'data-shell-update-link': '' }))

function close(): void { emit('update:open', false) }
</script>

<template>
  <Modal :open="open" :title="t('shellStr.upgradeTitle')" :footer="null" :width="500" @cancel="close">
    <div class="shell-upgrade-versions">
      <div><span>{{ t('shellStr.upgradeCurrent') }}</span><b>{{ currentVersion }}</b></div>
      <div><span>{{ t('shellStr.upgradeNew') }}</span><b>{{ update.version }}</b></div>
    </div>
    <p v-if="introKey" class="shell-upgrade-text">{{ t(introKey) }}</p>
    <p v-if="screen === 'single'" class="shell-upgrade-text"><a class="shell-upgrade-link" v-bind="release">{{ linkText }}</a></p>
    <Alert v-if="screen === 'pair'" type="warning" role="note" :message="t('shellStr.upgradeIntroVip')" />
    <div class="shell-upgrade-foot">
      <template v-if="readOnly">
        <Button @click="close">{{ t('shellStr.upgradeClose') }}</Button>
        <Button type="primary" v-bind="release">{{ linkText }}</Button>
      </template>
      <template v-else>
        <Button v-if="screen !== 'single'" v-bind="release">{{ linkText }}</Button>
        <Button @click="close">{{ t('shellStr.upgradeLater') }}</Button>
        <Button type="primary" :disabled="screen === 'unknown'" @click="emit('start')">{{ t('shellStr.upgradeStart') }}</Button>
      </template>
    </div>
  </Modal>
</template>

<style scoped>
.shell-upgrade-versions { display: flex; flex-wrap: wrap; gap: 4px 28px; margin: 4px 0 14px; }
.shell-upgrade-versions span { display: block; color: rgba(0, 0, 0, 0.6); font-size: 13px; }
.shell-upgrade-versions b { font-size: 20px; }
.shell-upgrade-text { margin: 0 0 12px; }
.shell-upgrade-link { color: #9C4A2C; text-decoration: underline; }
.shell-upgrade-foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 18px; }
</style>
