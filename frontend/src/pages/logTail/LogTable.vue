<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { createCountryLabel } from '../../shared/country'
import { getLang, t } from '../../shared/i18n'
import { levelTone, parseAccessLine, parseErrorLine, statusTone, type LevelTone, type StatusTone } from './logParse'
import { formatLogTime, formatSize, ipWithCountry, layoutFor } from './logView'

type Role = 'access' | 'error'
interface Column {
  label: string
  kind: 'time' | 'level' | 'status' | 'mono' | 'code' | 'method' | 'number'
  /** Fixed width in px; columns without one share the rest. */
  width?: number
}
interface Cell {
  text: string
  tone?: LevelTone | StatusTone
  /** The cell only says that there is no value. */
  muted?: boolean
}

const props = defineProps<{ lines: string[]; role: Role; wrap: boolean }>()
// Per instance: the dictionary, and with it the language, has arrived only once a page is mounted.
const countryLabel = createCountryLabel(getLang())

// Same order as the cells built below.
const COLUMNS: Record<Role, Column[]> = {
  error: [
    { label: 'logStr.colTime', kind: 'time', width: 130 },
    { label: 'logStr.colLevel', kind: 'level', width: 94 },
    { label: 'logStr.colProcess', kind: 'code', width: 112 },
    { label: 'logStr.colMessage', kind: 'mono' },
  ],
  access: [
    { label: 'logStr.colTime', kind: 'time', width: 130 },
    { label: 'logStr.colIp', kind: 'mono', width: 190 },
    { label: 'logStr.colMethod', kind: 'method', width: 60 },
    { label: 'logStr.colPath', kind: 'mono' },
    { label: 'logStr.colStatus', kind: 'status', width: 64 },
    { label: 'logStr.colSize', kind: 'number', width: 72 },
    { label: 'logStr.colReferer', kind: 'mono' },
    { label: 'logStr.colUserAgent', kind: 'mono' },
    { label: 'logStr.colHost', kind: 'mono' },
  ],
}

const rootRef = ref<HTMLElement | null>(null)
/** Unknown until the first measurement, and for good without ResizeObserver. */
const width = ref<number | null>(null)
let observer: ResizeObserver | undefined

const layout = computed(() => (width.value === null ? 'table' : layoutFor(props.role, width.value)))
const columns = computed(() => COLUMNS[props.role])
const rows = computed(() => {
  const toCells = props.role === 'error' ? errorCells : accessCells
  return props.lines.map((line) => ({ line, cells: toCells(withoutLineEnding(line)) }))
})
const unparsed = computed(() => rows.value.filter((row) => !row.cells).length)

/** Drops trailing CR and LF only: other whitespace belongs to the line. */
function withoutLineEnding(line: string): string {
  let end = line.length
  while (end > 0 && (line[end - 1] === '\r' || line[end - 1] === '\n')) end--
  return line.slice(0, end)
}

function errorCells(line: string): Cell[] | null {
  const parsed = parseErrorLine(line)
  if (!parsed) return null
  return [
    { text: formatLogTime(parsed.time) },
    { text: parsed.level, tone: levelTone(parsed.level) },
    { text: parsed.process },
    { text: parsed.message },
  ]
}

function accessCells(line: string): Cell[] | null {
  const parsed = parseAccessLine(line)
  if (!parsed) return null
  return [
    { text: formatLogTime(parsed.time) },
    { text: ipWithCountry(parsed.ip, parsed.country, countryLabel) },
    { text: parsed.method },
    { text: parsed.path },
    { text: parsed.status, tone: statusTone(parsed.status) },
    { text: formatSize(parsed.size, t('logStr.unitByte')) },
    { text: parsed.referer, muted: parsed.referer === '-' },
    { text: parsed.userAgent },
    { text: parsed.host, muted: parsed.host === '\u2014' },
  ]
}

onMounted(() => {
  const root = rootRef.value
  if (!root || typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver((entries) => {
    const measured = entries[entries.length - 1].contentRect.width
    // A hidden viewer reports 0, which says nothing about the layout it needs.
    if (measured > 0) width.value = measured
  })
  observer.observe(root.closest('.log-tail-page') ?? root)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="rootRef">
    <p v-if="unparsed > 0" class="unparsed-note">
      <span aria-hidden="true">⚠</span>
      <span data-testid="unparsed-notice">{{ t('logStr.unparsedNotice', unparsed) }}</span>
    </p>
    <!-- Lines have no identity of their own. Keying by index keeps the text nodes, and so a selection, across renders. -->
    <table v-if="layout === 'table'" class="log-table" :class="{ 'wrap-lines': wrap }" data-testid="log-table">
      <colgroup>
        <col v-for="column in columns" :key="column.label" :style="{ width: column.width ? `${column.width}px` : undefined }">
      </colgroup>
      <thead>
        <tr>
          <th v-for="column in columns" :key="column.label" scope="col" :class="column.kind">{{ t(column.label) }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, index) in rows" :key="index" data-testid="log-row"
          :data-kind="row.cells ? 'parsed' : 'raw'" :class="{ 'raw-row': !row.cells }"
        >
          <template v-if="row.cells">
            <td
              v-for="(cell, position) in row.cells" :key="position" class="cell"
              :class="[columns[position].kind, { muted: cell.muted }]" :title="wrap ? undefined : cell.text"
            >
              <span :class="{ tone: cell.tone }" :data-tone="cell.tone">{{ cell.text }}</span>
            </td>
          </template>
          <td v-else :colspan="columns.length">
            <div class="raw-line">
              <span class="raw-tag" :title="t('logStr.rawLineHint')">{{ t('logStr.rawLine') }}</span>
              <span class="raw-text" data-testid="raw-text">{{ row.line }}</span>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else class="log-cards" :class="{ 'wrap-lines': wrap }" data-testid="log-cards">
      <div
        v-for="(row, index) in rows" :key="index" class="log-card" data-testid="log-card"
        :data-kind="row.cells ? 'parsed' : 'raw'" :class="{ 'raw-line': !row.cells }"
      >
        <dl v-if="row.cells">
          <template v-for="(cell, position) in row.cells" :key="position">
            <dt>{{ t(columns[position].label) }}</dt>
            <dd class="cell" :class="[columns[position].kind, { muted: cell.muted }]" :title="wrap ? undefined : cell.text">
              <span :class="{ tone: cell.tone }" :data-tone="cell.tone">{{ cell.text }}</span>
            </dd>
          </template>
        </dl>
        <template v-else>
          <span class="raw-tag" :title="t('logStr.rawLineHint')">{{ t('logStr.rawLine') }}</span>
          <span class="raw-text" data-testid="raw-text">{{ row.line }}</span>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.unparsed-note { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; font-size: 12px; color: #ad6800; }
/* Separate borders: collapsed ones do not move with a sticky header. */
.log-table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: 12.5px; }
th { position: sticky; top: 0; z-index: 2; padding: 8px; border-bottom: 1px solid #f0f0f0; background: #fafafa; text-align: left; font-size: 12px; font-weight: 600; white-space: nowrap; }
td { padding: 6px 8px; border-bottom: 1px solid #f6f7f9; vertical-align: top; }
/* The neighbour's padding is gap enough here, and OPTIONS or a seven digit size needs the room. */
th.code, td.code, th.method, td.method { padding-right: 0; }
th.number, td.number { padding-left: 0; text-align: right; }
tbody tr:hover td { background: #fafcff; }
.cell { overflow: hidden; text-overflow: ellipsis; white-space: pre; tab-size: 4; }
.wrap-lines .cell { overflow: visible; white-space: pre-wrap; overflow-wrap: anywhere; }
/* Never cut, whatever the wrap switch says: a longer value folds, and PROPPATCH may use the padding of the next cell. */
td.method, td.number { overflow: visible; white-space: pre-wrap; overflow-wrap: anywhere; }
td.method span { display: block; width: max-content; max-width: calc(100% + 8px); }
.cell.time, .cell.mono, .cell.code, .cell.method { font-family: var(--font-mono, monospace); font-size: 11px; }
.cell.time { line-height: 1.45; }
.cell.time, .cell.number { font-variant-numeric: tabular-nums; }
.cell.muted { color: rgba(0, 0, 0, .45); }
.tone { display: inline-flex; align-items: center; padding: 0 7px; border: 1px solid #d9d9d9; border-radius: 4px; background: #f5f5f5; color: #595959; font-family: var(--font-mono, monospace); font-size: 11.5px; font-weight: 600; line-height: 20px; }
.tone[data-tone='error'], .tone[data-tone='5xx'] { border-color: #ffa39e; background: #fff1f0; color: #cf1322; }
.tone[data-tone='warn'], .tone[data-tone='4xx'] { border-color: #ffd591; background: #fff7e6; color: #d46b08; }
.tone[data-tone='notice'], .tone[data-tone='3xx'] { border-color: #91caff; background: #e6f4ff; color: #1677cc; }
.tone[data-tone='2xx'] { border-color: #b7eb8f; background: #f6ffed; color: #237804; }
.tone[data-tone='debug'] { border-color: #f0f0f0; background: #fafafa; color: #8c8c8c; }
.status .tone { justify-content: center; min-width: 42px; padding: 0; font-family: inherit; font-weight: 700; font-variant-numeric: tabular-nums; }
.log-card { box-sizing: border-box; margin-bottom: 8px; padding: 8px 10px; border: 1px solid #edf0f4; border-radius: 8px; background: #fff; }
dl { display: grid; grid-template-columns: 78px minmax(0, 1fr); align-items: baseline; gap: 2px 8px; margin: 0; font-size: 11.5px; }
dt { margin: 0; color: rgba(0, 0, 0, .45); font-weight: 400; }
dd { margin: 0; }
/* An unwrapped raw line is never cut: it grows, background included, and the viewport around it scrolls. */
.raw-line { box-sizing: border-box; width: max-content; min-width: 100%; background: #fffdf5; color: #614700; font-size: 11.5px; }
.wrap-lines .raw-line { width: auto; }
.raw-row td { padding: 0; }
.raw-row .raw-line { padding: 6px 8px; }
.log-card.raw-line { border-color: #ffe58f; }
.raw-tag { display: inline-flex; align-items: center; margin-right: 6px; padding: 0 6px; border: 1px solid #ffe58f; border-radius: 4px; background: #fffbe6; color: #ad6800; font-size: 11px; font-weight: 600; line-height: 18px; vertical-align: 1px; }
.raw-text { font-family: var(--font-mono, monospace); white-space: pre; tab-size: 4; }
.wrap-lines .raw-text { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
