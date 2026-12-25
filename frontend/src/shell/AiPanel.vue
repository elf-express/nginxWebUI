<script setup lang="ts">
import { computed } from 'vue'
import { Alert, Button, Empty, Input, Spin } from 'ant-design-vue'
import { t } from './i18n'
import AiCandidateList from './ai/AiCandidateList.vue'
import { useAiFix } from './ai/store'
import { SCOPE_KEYS } from './ai/types'

const { state, loadStatus, apply, dismiss, retry } = useAiFix()
const configured = computed(() => state.phase !== 'unknown' && state.phase !== 'unconfigured')
</script>
<template>
  <section v-if="!configured" class="shell-ai" :aria-label="t('shellStr.aiPanel')">
    <Empty :description="t('shellStr.aiUnavailable')" />
    <Input.TextArea disabled :aria-label="t('shellStr.aiUnavailable')" />
    <span v-if="state.statusFailed" role="alert">{{ t('shellStr.loadError') }} <Button type="text" :aria-label="t('shellStr.retry')" @click="loadStatus">{{ t('shellStr.retry') }}</Button></span>
  </section>
  <section v-else class="shell-ai ai-panel" :aria-label="t('shellStr.aiPanel')" data-testid="ai-panel">
    <h2 class="ai-panel-title">{{ t('aiStr.panelTitle') }}</h2>
    <p v-if="state.phase === 'idle'">{{ t('aiStr.idle') }}</p>
    <div v-else-if="state.phase === 'loading'" role="status" aria-live="polite"><Spin size="small" /> {{ t('aiStr.analyzing') }}</div>
    <Alert v-else-if="state.phase === 'passed'" type="success" show-icon :message="t('aiStr.passed')" />
    <template v-else-if="state.phase === 'result' && state.result">
      <p>{{ state.result.explanation }}</p>
      <p>{{ t('aiStr.location', state.result.file, state.result.line) }}</p>
      <h3 class="ai-panel-label">{{ t('aiStr.before') }}</h3>
      <pre class="ai-panel-code" data-testid="ai-before">{{ state.result.original }}</pre>
      <h3 class="ai-panel-label">{{ t('aiStr.after') }}</h3>
      <pre class="ai-panel-code" data-testid="ai-after">{{ state.result.replacement || t('aiStr.deleted') }}</pre>
      <p v-if="state.request?.editMode">{{ t('aiStr.editModeNote') }}</p>
      <p v-else-if="state.result.source" data-testid="ai-source">{{ t('aiStr.writeBack', t(SCOPE_KEYS[state.result.source.scope]), state.result.source.line) }}</p>
      <template v-else>
        <p>{{ state.result.candidates.length ? t('aiStr.candidatesTitle') : t('aiStr.noCandidates') }}</p>
        <AiCandidateList :candidates="state.result.candidates" />
      </template>
      <div class="ai-panel-actions">
        <Button type="primary" :loading="state.applying" @click="apply">{{ t('aiStr.apply') }}</Button>
        <Button :disabled="state.applying" @click="dismiss">{{ t('aiStr.dismiss') }}</Button>
      </div>
    </template>
    <template v-else-if="state.phase === 'error'">
      <Alert type="error" show-icon :message="state.error" />
      <pre v-if="state.detail" class="ai-panel-code">{{ state.detail }}</pre>
      <div class="ai-panel-actions">
        <Button v-if="state.request" @click="retry">{{ t('aiStr.retry') }}</Button>
        <Button @click="dismiss">{{ t('aiStr.dismiss') }}</Button>
      </div>
    </template>
    <template v-else-if="state.phase === 'applied'">
      <Alert type="info" show-icon :message="t('aiStr.applied')" />
      <p v-if="state.notice === 'editMode'">{{ t('aiStr.editModeNote') }}</p>
      <template v-else-if="state.notice === 'overwrite' && state.result">
        <p>{{ t('aiStr.overwriteWarn') }}</p>
        <AiCandidateList :candidates="state.result.candidates" />
      </template>
    </template>
  </section>
</template>
