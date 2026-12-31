<script lang="ts">
import type { BlockContext, BlockKind } from '../block/blockDraft'

export interface BlockEditorOptions {
  kind: BlockKind
  id?: string
  header?: string
  body?: string
  context: BlockContext
  convertLegacy?: boolean
}
</script>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Button, Input, Modal, Select, Textarea } from 'ant-design-vue'
import { parseBlock, previewBlock, saveBlock } from '../block/api'
import {
  CONTEXTS_BY_KIND, CONTEXT_LABELS, bodyToSend, fullHeader, headerField, lineNumbers, offsetOf, renderBlock,
} from '../block/blockDraft'
import { confirmAction } from '../confirm'
import { SessionExpiredError, type JsonResult, type Params } from '../http'
import { t } from '../i18n'

const props = defineProps<{ open: boolean; options: BlockEditorOptions }>()
const emit = defineEmits<{ saved: [obj: unknown]; close: [] }>()

const context = ref<BlockContext>(props.options.context)
const header = ref('')
const body = ref('')
const error = ref('')
const output = ref('')
const outputVisible = ref(false)
const saving = ref(false)
const gutter = ref<HTMLElement>()
let originalBody = ''
let normalizedBody = ''
let generation = 0

const kind = computed(() => props.options.kind)
const contextOptions = computed(() => CONTEXTS_BY_KIND[kind.value].map(value => ({
  value,
  label: value === 'http-map' ? t('blockEditorStr.contextHttpMap') : CONTEXT_LABELS[value],
})))
const lines = computed(() => lineNumbers(body.value))

function setDraft(nextHeader: string, nextBody: string): void {
  header.value = nextHeader
  // textarea 會把 CRLF 正規化成 LF；原始文字另存，沒改過就送原始的
  originalBody = nextBody
  normalizedBody = nextBody.replace(/\r\n?/g, '\n')
  body.value = normalizedBody
  outputVisible.value = false
}

// open 變 true、或開著時換了 options，都重設草稿並讓舊回應失效
watch(() => [props.open, props.options] as const, ([open]) => {
  generation++
  saving.value = false
  error.value = ''
  output.value = ''
  outputVisible.value = false
  if (!open) return
  const o = props.options
  context.value = o.context
  setDraft(headerField(o.kind, o.header ?? ''), o.body ?? '')
}, { immediate: true })

let trigger: HTMLElement | null = null
const titleField = () => document.getElementById('blockHeader')
const isShown = (dialog: HTMLElement) => dialog.isConnected && dialog.style.display !== 'none'

// 開啟時游標在標題欄。只看 open：開著時換 options 不動焦點。
// antd 只在進場結束、焦點還不在視窗內時才記觸發元素；這裡先設了焦點，所以自己記、關閉後自己還。
watch(() => props.open, (open, _, onCleanup) => {
  if (!open) return
  const own = titleField()?.closest('.ant-modal-wrap')
  const active = document.activeElement
  // 離場動畫中重開時焦點還在本視窗，沿用原本的觸發元素
  if (active instanceof HTMLElement && active !== document.body && !own?.contains(active)) trigger = active
  void nextTick(() => { if (props.open) titleField()?.focus() })

  // 從別的視窗轉過來（轉為區塊）：那個視窗離場結束時，antd 會把焦點還給遮罩後面的元素。
  // 在它收掉之前把焦點拿回原本的欄位，並改記那個元素為觸發元素。
  const leaving = [...document.querySelectorAll<HTMLElement>('.ant-modal-wrap')].filter(el => el !== own && isShown(el))
  if (!leaving.length) return
  const takeBack = (event: FocusEvent): void => {
    const target = event.target as HTMLElement
    if (target.closest('.ant-modal-wrap') || !leaving.some(isShown)) return
    trigger = target
    const field = (event.relatedTarget as HTMLElement | null) ?? titleField()
    field?.focus()
  }
  document.addEventListener('focusin', takeBack)
  onCleanup(() => document.removeEventListener('focusin', takeBack))
}, { immediate: true })

function restoreFocus(): void {
  trigger?.focus({ preventScroll: true })
  trigger = null
}

// 使用者改了標題或內文，上一次的預覽就不再對應
watch([header, body], () => { outputVisible.value = false })

interface Draft { header: string; body: string; context: BlockContext }
function getDraft(): Draft {
  return {
    header: fullHeader(kind.value, header.value),
    body: bodyToSend(body.value, originalBody, normalizedBody),
    context: context.value,
  }
}
function same(a: Draft, b: Draft): boolean {
  return a.header === b.header && a.body === b.body && a.context === b.context
}

function showError(result: Pick<JsonResult<{ line?: number; column?: number }>, 'msg' | 'obj'>, snapshot: Draft): void {
  error.value = result.msg || t('commonStr.errorInfo')
  const line = result.obj?.line
  if (line == null || !same(snapshot, getDraft())) return
  const offset = offsetOf(body.value, line, result.obj?.column)
  void nextTick(() => {
    const area = document.getElementById('blockBody') as HTMLTextAreaElement | null
    if (!area) return
    area.focus()
    area.setSelectionRange(offset, offset)
  })
}

/** 送出請求並套用結果；關窗、重開後才到的回應一律丟棄。onDone 回傳前 draft 檢查由呼叫端決定。 */
async function run<T>(
  call: () => Promise<JsonResult<T>>,
  onSuccess: (obj: T, snapshot: Draft) => void,
  guardDraft = true,
): Promise<void> {
  const gen = generation
  const snapshot = getDraft()
  error.value = ''
  let result: JsonResult<T>
  try {
    result = await call()
  } catch (err) {
    if (gen === generation && !(err instanceof SessionExpiredError)) error.value = t('commonStr.errorInfo')
    return
  }
  if (gen !== generation) return
  if (!result.success) {
    showError(result as JsonResult<{ line?: number; column?: number }>, snapshot)
    return
  }
  if (guardDraft && !same(snapshot, getDraft())) return
  onSuccess(result.obj as T, snapshot)
}

function parse(): void {
  const draft = getDraft()
  void run(() => parseBlock(kind.value, draft.body, draft.context), (parsed, snapshot) => {
    const apply = (): void => {
      if (!same(snapshot, getDraft())) return
      setDraft(headerField(kind.value, parsed.header), parsed.body)
    }
    if (header.value && parsed.header !== snapshot.header) {
      const gen = generation
      confirmAction('blockEditorStr.titleConflict', async () => { if (gen === generation) apply() })
    } else {
      apply()
    }
  })
}

function preview(): void {
  if (kind.value !== 'stream') {
    const draft = getDraft()
    output.value = renderBlock(draft.header, draft.body)
    outputVisible.value = !outputVisible.value
    return
  }
  const draft = getDraft()
  outputVisible.value = false
  void run(() => previewBlock(props.options.id ?? '', draft.header, draft.body), (text) => {
    output.value = text
    outputVisible.value = true
  })
}

async function doSave(): Promise<void> {
  if (saving.value) return
  saving.value = true
  const gen = generation
  const draft = getDraft()
  const data: Params = kind.value === 'upstream'
    ? {
        id: props.options.id ?? '',
        name: headerField('upstream', draft.header),
        proxyType: draft.context === 'http-upstream' ? 0 : 1,
        rawContent: draft.body,
        convertLegacy: props.options.convertLegacy ? 'true' : 'false',
      }
    : { id: props.options.id ?? '', header: draft.header, rawContent: draft.body }
  try {
    // 存檔成功就是成功，不看草稿有沒有在等待期間被改
    await run(() => saveBlock(kind.value, data), (obj) => {
      emit('saved', obj)
      emit('close')
    }, false)
  } finally {
    if (gen === generation) saving.value = false
  }
}

function save(): void {
  if (saving.value) return
  if (props.options.convertLegacy) {
    const gen = generation
    confirmAction('blockEditorStr.confirmConvert', async () => { if (gen === generation) await doSave() })
  } else {
    void doSave()
  }
}

function syncScroll(event: Event): void {
  if (gutter.value) gutter.value.scrollTop = (event.target as HTMLTextAreaElement).scrollTop
}
</script>

<template>
  <Modal
    :open="open"
    :title="t('blockEditorStr.title')"
    width="min(1100px, 92vw)"
    centered
    :mask-closable="false"
    :after-close="restoreFocus"
    @cancel="emit('close')"
  >
    <div class="block-editor">
      <div class="block-row">
        <div class="block-field">
          <label for="blockContext" class="block-label">{{ t('blockEditorStr.context') }}</label>
          <Select
            id="blockContext"
            v-model:value="context"
            :options="contextOptions"
            :disabled="kind !== 'upstream'"
            class="block-context"
          />
        </div>
        <div class="block-field">
          <label for="blockHeader" class="block-label">{{ t('blockEditorStr.header') }}</label>
          <div class="block-header-row">
            <span v-if="kind === 'upstream'" id="blockPrefix">upstream</span>
            <Input id="blockHeader" v-model:value="header" />
          </div>
        </div>
      </div>
      <label for="blockBody" class="block-label">{{ t('blockEditorStr.body') }}</label>
      <!-- 大括號只顯示、不送出，由後端組回完整區塊 -->
      <div class="block-frame">
        <div class="block-brace">{</div>
        <div class="block-body-wrap">
          <pre id="blockLines" ref="gutter" aria-hidden="true">{{ lines }}</pre>
          <Textarea id="blockBody" v-model:value="body" spellcheck="false" wrap="off" class="block-body" @scroll="syncScroll" />
        </div>
        <div class="block-brace">}</div>
      </div>
      <p id="blockHelp">{{ t('blockEditorStr.pasteHelp') }}</p>
      <p v-if="kind === 'http'" id="blockHttpMapHelp">{{ t('httpMapStr.help') }}</p>
      <p v-if="kind === 'stream'" id="blockStreamHelp">{{ t('blockEditorStr.streamHelp') }}</p>
      <p v-if="options.convertLegacy" id="blockSnapshot">{{ t('blockEditorStr.snapshot') }}</p>
      <p v-if="kind === 'upstream'" id="blockMonitorNote">{{ t('blockEditorStr.monitor') }}</p>
      <p id="blockError" role="alert" class="block-error">{{ error }}</p>
      <pre v-show="outputVisible" id="blockOutput" class="block-output">{{ output }}</pre>
    </div>
    <template #footer>
      <Button id="blockParse" @click="parse">{{ t('blockEditorStr.parse') }}</Button>
      <Button id="blockPreview" @click="preview">{{ t('commonStr.preview') }}</Button>
      <Button id="blockSave" type="primary" :loading="saving" @click="save">{{ t('commonStr.submit') }}</Button>
      <Button id="blockClose" @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
/* 左右留 2px，focus 外圈才不會被捲動區裁掉 */
.block-editor { max-height: calc(100vh - 240px); overflow: auto; padding: 0 2px; }
.block-row { display: grid; grid-template-columns: 170px 1fr; gap: 12px; }
.block-field { min-width: 0; }
.block-label { display: block; margin: 10px 0 5px; }
.block-context { width: 100%; }
.block-header-row { display: flex; align-items: center; gap: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.block-frame { margin-bottom: 8px; border: 1px solid #E3DFD5; border-radius: 6px; background: #F5F3EC; overflow: hidden; }
.block-frame:focus-within { border-color: #C6613F; box-shadow: 0 0 0 2px rgba(198, 97, 63, 0.28); }
.block-brace { padding: 4px 12px; color: #52514E; user-select: none; font: 14px/21px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.block-body-wrap { display: flex; }
#blockLines {
  margin: 0; padding: 8px; background: #F5F3EC; color: #52514E; overflow: hidden; text-align: right;
  font: 14px/21px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; height: 32vh; box-sizing: border-box; min-width: 40px;
}
.block-body {
  flex: 1; min-width: 0; height: 32vh; resize: vertical; border: 0; padding: 8px; box-sizing: border-box;
  font: 14px/21px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; tab-size: 4; white-space: pre; overflow: auto;
  border-radius: 0;
}
/* focus 樣式畫在外框上，內層不再畫一圈 */
.block-body:focus { box-shadow: none; }
.block-error { color: #C73E3E; white-space: pre-wrap; }
.block-output { white-space: pre-wrap; overflow-wrap: anywhere; padding: 10px; background: #F5F3EC; }
@media (max-width: 560px) {
  .block-row { grid-template-columns: 1fr; gap: 0; }
}
</style>
