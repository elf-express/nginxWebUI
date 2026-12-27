<script setup lang="ts">
import { computed } from 'vue'
import { t } from '../../shared/i18n'
import { levelTone, parseAccessLine, parseErrorLine, statusTone, type LevelTone, type StatusTone } from './logParse'
import { formatSize } from './logView'

type Role = 'access' | 'error'
interface Column {
  label: string
  kind: 'time' | 'tone' | 'mono' | 'number'
}
interface Cell {
  text: string
  tone?: LevelTone | StatusTone
  /** The cell only says that there is no value. */
  muted?: boolean
}

const props = defineProps<{ lines: string[]; role: Role; wrap: boolean }>()

// Same order as the cells built below.
const COLUMNS: Record<Role, Column[]> = {
  error: [
    { label: 'logStr.colTime', kind: 'time' },
    { label: 'logStr.colLevel', kind: 'tone' },
    { label: 'logStr.colProcess', kind: 'mono' },
    { label: 'logStr.colMessage', kind: 'mono' },
  ],
  access: [
    { label: 'logStr.colTime', kind: 'time' },
    { label: 'logStr.colIp', kind: 'mono' },
    { label: 'logStr.colMethod', kind: 'mono' },
    { label: 'logStr.colPath', kind: 'mono' },
    { label: 'logStr.colStatus', kind: 'tone' },
    { label: 'logStr.colSize', kind: 'number' },
    { label: 'logStr.colReferer', kind: 'mono' },
    { label: 'logStr.colUserAgent', kind: 'mono' },
    { label: 'logStr.colHost', kind: 'mono' },
  ],
}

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
    { text: parsed.time },
    { text: parsed.level, tone: levelTone(parsed.level) },
    { text: parsed.process },
    { text: parsed.message },
  ]
}

function accessCells(line: string): Cell[] | null {
  const parsed = parseAccessLine(line)
  if (!parsed) return null
  return [
    { text: parsed.time },
    { text: parsed.ip },
    { text: parsed.method },
    { text: parsed.path },
    { text: parsed.status, tone: statusTone(parsed.status) },
    { text: formatSize(parsed.size, t('logStr.unitByte')) },
    { text: parsed.referer, muted: parsed.referer === '-' },
    { text: parsed.userAgent },
    { text: parsed.host, muted: parsed.host === '\u2014' },
  ]
}
</script>

<template>
  <div>
    <p v-if="unparsed > 0" class="unparsed-note">
      <span aria-hidden="true">⚠</span>
      <span data-testid="unparsed-notice">{{ t('logStr.unparsedNotice', unparsed) }}</span>
    </p>
    <table class="log-table" :class="{ 'wrap-lines': wrap }" data-testid="log-table">
      <thead>
        <tr>
          <th v-for="column in columns" :key="column.label" scope="col" :class="column.kind">{{ t(column.label) }}</th>
        </tr>
      </thead>
      <tbody>
        <!-- Lines have no identity of their own. Keying by index keeps the text nodes, and so a selection, across renders. -->
        <tr
          v-for="(row, index) in rows" :key="index" data-testid="log-row"
          :data-kind="row.cells ? 'parsed' : 'raw'" :class="{ 'raw-row': !row.cells }"
        >
          <template v-if="row.cells">
            <td v-for="(cell, position) in row.cells" :key="position" :class="[columns[position].kind, { muted: cell.muted }]">
              <span v-if="cell.tone" class="tone" :data-tone="cell.tone">{{ cell.text }}</span>
              <template v-else>{{ cell.text }}</template>
            </td>
          </template>
          <td v-else :colspan="columns.length">
            <span class="raw-tag" :title="t('logStr.rawLineHint')">{{ t('logStr.rawLine') }}</span>
            <span class="raw-text" data-testid="raw-text">{{ row.line }}</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.unparsed-note { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; font-size: 12px; color: #ad6800; }
/* Separate borders: collapsed ones do not move with a sticky header. */
.log-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 12.5px; }
th { position: sticky; top: 0; z-index: 2; padding: 8px; border-bottom: 1px solid #f0f0f0; background: #fafafa; text-align: left; font-size: 12px; font-weight: 600; white-space: nowrap; }
td { padding: 6px 8px; border-bottom: 1px solid #f6f7f9; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; }
tbody tr:hover td { background: #fafcff; }
td.time, td.mono { font-family: var(--font-mono, monospace); font-size: 11px; }
td.time { line-height: 1.45; }
td.time, td.number { font-variant-numeric: tabular-nums; }
th.number, td.number { text-align: right; }
td.number { white-space: nowrap; }
td.muted { color: rgba(0, 0, 0, .45); }
.tone { display: inline-flex; align-items: center; padding: 0 7px; border: 1px solid #d9d9d9; border-radius: 4px; background: #f5f5f5; color: #595959; font-family: var(--font-mono, monospace); font-size: 11.5px; font-weight: 600; line-height: 20px; }
.tone[data-tone='error'], .tone[data-tone='5xx'] { border-color: #ffa39e; background: #fff1f0; color: #cf1322; }
.tone[data-tone='warn'], .tone[data-tone='4xx'] { border-color: #ffd591; background: #fff7e6; color: #d46b08; }
.tone[data-tone='notice'], .tone[data-tone='3xx'] { border-color: #91caff; background: #e6f4ff; color: #1677cc; }
.tone[data-tone='2xx'] { border-color: #b7eb8f; background: #f6ffed; color: #237804; }
.tone[data-tone='debug'] { border-color: #f0f0f0; background: #fafafa; color: #8c8c8c; }
.raw-row td, .raw-row:hover td { background: #fffdf5; color: #614700; font-size: 11.5px; }
.raw-tag { display: inline-flex; align-items: center; margin-right: 6px; padding: 0 6px; border: 1px solid #ffe58f; border-radius: 4px; background: #fffbe6; color: #ad6800; font-size: 11px; font-weight: 600; line-height: 18px; vertical-align: 1px; }
.raw-text { font-family: var(--font-mono, monospace); }
</style>
