<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Alert, Button, Radio, RadioGroup } from 'ant-design-vue'
import { SessionExpiredError } from '../../../shared/http'
import { t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { fetchAsnProfile, setAsnProfile } from '../api'
import { canCreateIntent } from '../asnView'
import AsnCatalog from '../components/AsnCatalog.vue'
import AsnIntents from '../components/AsnIntents.vue'
import AsnLegacyRules from '../components/AsnLegacyRules.vue'
import SwitchLightModal from '../components/SwitchLightModal.vue'
import type { AsnProfile, AsnProfileInfo, PageData } from '../types'

const props = defineProps<{ sourceUrls: PageData['asnSourceUrls']; superAdmin: boolean }>()

const info = ref<AsnProfileInfo | null>(null)
const loadError = ref(false)
/** 畫面上選的檔位：確認或送出期間可能與 info.profile 不同 */
const selected = ref<AsnProfile>('light')
const switching = ref(false)
const submitting = ref(false)
const duration = ref('24h')
const intentsVersion = ref(0)
let latest = 0

const profiles: { value: AsnProfile; label: string; tip: string }[] = [
  { value: 'light', label: 'asnStr.profileLight', tip: 'asnStr.profileLightTip' },
  { value: 'manual', label: 'asnStr.profileManual', tip: 'asnStr.profileManualTip' },
  { value: 'strict', label: 'asnStr.profileStrict', tip: 'asnStr.profileStrictTip' },
]
const sources = [
  { label: 'asnStr.sourceLens', href: () => props.sourceUrls.lens },
  { label: 'asnStr.sourceMeta', href: () => props.sourceUrls.meta },
  { label: 'asnStr.sourceBlocks', href: () => props.sourceUrls.blocks },
  { label: 'asnStr.sourceTools', href: () => props.sourceUrls.tools },
]

async function loadProfile(): Promise<void> {
  const request = ++latest
  loadError.value = false
  try {
    const next = await fetchAsnProfile()
    if (request !== latest) return
    info.value = next
  } catch (err) {
    if (request !== latest) return
    loadError.value = !(err instanceof SessionExpiredError)
  }
  if (info.value) selected.value = info.value.profile
}

// 先讓畫面移到新選項再決定：原生 radio 已經被選取，不跟著更新的話，取消後再點同一個不會觸發事件
function onSelect(current: AsnProfileInfo, next: AsnProfile): void {
  selected.value = next
  if (next === 'light' && current.profile !== 'light') switching.value = true
  else void apply(current, next)
}

function closeSwitch(current: AsnProfileInfo): void {
  switching.value = false
  selected.value = current.profile
}

function choose(current: AsnProfileInfo, mode: 'keep' | 'revoke'): void {
  if (!switching.value) return
  switching.value = false
  void apply(current, 'light', mode)
}

async function apply(current: AsnProfileInfo, profile: AsnProfile, revokeMode?: 'keep' | 'revoke'): Promise<void> {
  submitting.value = true
  try {
    await setAsnProfile(profile, revokeMode)
    info.value = { ...current, profile }
  } catch (err) {
    notifyError(err)
  }
  // 不論成敗都以伺服器為準；撤銷會改意圖狀態，所以意圖也重讀
  intentsVersion.value += 1
  await loadProfile()
  submitting.value = false
}

onMounted(loadProfile)
</script>

<template>
  <div class="asn-tab">
    <Alert type="info" show-icon :message="t('asnStr.phase1Banner')" />
    <Alert v-if="loadError" type="error" show-icon :message="t('commonStr.errorInfo')">
      <template #action>
        <Button size="small" data-action="asn-profile-reload" :disabled="submitting" @click="loadProfile">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <template v-if="info">
      <Alert v-if="!info.crowdsecConfigured" type="warning" show-icon :message="t('asnStr.crowdsecRequired')" />
      <Alert v-if="canCreateIntent(info.profile)" type="warning" show-icon :message="t('asnStr.bulkPushWarn')" />
      <div class="asn-profile">
        <span id="asn-profile-label" style="margin-right: 12px">{{ t('asnStr.profile') }}</span>
        <RadioGroup
          :value="selected"
          :disabled="!superAdmin || submitting"
          role="radiogroup"
          aria-labelledby="asn-profile-label"
          @update:value="onSelect(info, $event)"
        >
          <Radio v-for="p in profiles" :key="p.value" :value="p.value">{{ t(p.label) }}</Radio>
        </RadioGroup>
        <div class="asn-profile-tip">{{ t(profiles.find((p) => p.value === info!.profile)!.tip) }}</div>
      </div>
      <SwitchLightModal
        :open="switching"
        :crowdsec-configured="info.crowdsecConfigured"
        @choose="choose(info, $event)"
        @close="closeSwitch(info)"
      />
      <AsnCatalog :profile="info.profile" :duration="duration" :super-admin="superAdmin" @intents-changed="intentsVersion += 1" />
      <AsnIntents
        v-model:duration="duration"
        :profile="info.profile"
        :crowdsec-configured="info.crowdsecConfigured"
        :super-admin="superAdmin"
        :version="intentsVersion"
      />
      <div class="asn-sources">
        <!-- 換行的空白會被 Vue 壓掉：空白要明寫，且緊接 template，否則會變兩個 -->
        <strong>{{ t('asnStr.sources') }}:</strong>{{ ' ' }}<template v-for="(source, i) in sources" :key="source.label">
          <span v-if="i" aria-hidden="true"> · </span>
          <a :href="source.href()" target="_blank" rel="noopener noreferrer">{{ t(source.label) }}</a>
        </template>
      </div>
      <AsnLegacyRules :super-admin="superAdmin" />
    </template>
  </div>
</template>

<style scoped>
.asn-tab { display: flex; flex-direction: column; gap: 12px; padding-top: 10px; }
.asn-profile { padding: 12px 14px; border: 1px solid #EDEAE1; border-radius: 6px; background: #F5F3EC; }
.asn-profile-tip { margin-top: 4px; color: #52514E; }
.asn-sources { padding: 10px 12px; border: 1px solid #EDEAE1; border-radius: 4px; background: #F5F3EC; color: #52514E; font-size: 12px; }
</style>
