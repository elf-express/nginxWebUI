import fs from 'node:fs';
import path from 'node:path';

export function stamp(date = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
  );
}

/** 測試失敗時丟出，記錄預期的描述與實際值 */
export class CheckError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'CheckError';
    this.detail = detail;
  }
}

function scrub(value) {
  if (value === undefined) return undefined;
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
  } catch {
    return String(value);
  }
}

export class Harness {
  constructor({ evidenceDir, title, upstreams = null }) {
    this.evidenceDir = evidenceDir;
    this.title = title;
    this.upstreams = upstreams ? new Set(upstreams) : null;
    fs.mkdirSync(evidenceDir, { recursive: true });
    this.logFile = path.join(evidenceDir, 'run.log');
    this.eventsFile = path.join(evidenceDir, 'events.jsonl');
    this.passed = 0;
    this.failed = 0;
    this.skipped = 0;
    this.results = [];
    this.current = null;
  }

  log(...args) {
    const text = args
      .map((a) => (typeof a === 'string' ? a : scrub(a)))
      .join(' ');
    const line = `[${stamp()}] ${text}`;
    console.log(line);
    fs.appendFileSync(this.logFile, `${line}\n`);
  }

  event(type, data) {
    const row = { time: new Date().toISOString(), type, ...data };
    fs.appendFileSync(this.eventsFile, `${JSON.stringify(row)}\n`);
  }

  saveJson(name, value) {
    const file = path.join(this.evidenceDir, `${name}.json`);
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    return file;
  }

  /** 這個版本缺少哪些上游單；needs 可以是字串或陣列。未設定 upstreams 時全部視為已具備 */
  missingNeeds(needs) {
    if (!needs) return [];
    const list = Array.isArray(needs) ? needs : [needs];
    if (!this.upstreams) return [];
    return list.filter((ticket) => !this.upstreams.has(ticket));
  }

  /** 記一筆待上游而略過的項目（不算通過也不失敗） */
  pending(name, needs, note) {
    const list = (Array.isArray(needs) ? needs : [needs]).filter(Boolean);
    const reason = note || `待上游 ${list.join('、')}`;
    this.skipped += 1;
    const result = { name, ok: true, pending: true, needs: list, note: reason, ms: 0 };
    this.results.push(result);
    this.event('check', result);
    this.log(`PENDING ${name} — ${reason}`);
    return result;
  }

  async check(name, fn, { required = true, needs } = {}) {
    const missing = this.missingNeeds(needs);
    if (missing.length) {
      return this.pending(name, missing, `待上游 ${missing.join('、')}（需要該單已合併）`);
    }
    const started = Date.now();
    this.current = name;
    try {
      const detail = await fn();
      this.passed += 1;
      const result = { name, ok: true, ms: Date.now() - started, detail: detail ?? null };
      this.results.push(result);
      this.event('check', result);
      this.log(`PASS ${name}${detail ? ` — ${scrub(detail)}` : ''}`);
      return { ok: true, detail };
    } catch (err) {
      this.failed += 1;
      if (err && typeof err === 'object') err.__counted = true;
      const result = {
        name,
        ok: false,
        ms: Date.now() - started,
        error: err?.message || String(err),
        detail: err?.detail,
      };
      this.results.push(result);
      this.event('check', result);
      this.log(`FAIL ${name} — ${result.error}${err?.detail ? ` | ${scrub(err.detail)}` : ''}`);
      if (required) throw err;
      return { ok: false, error: result.error };
    }
  }

  assert(cond, message, detail) {
    if (!cond) throw new CheckError(message, detail);
  }

  eq(actual, expected, message) {
    if (actual !== expected) {
      throw new CheckError(`${message}（預期 ${expected}，實際 ${actual}）`, { actual, expected });
    }
    return actual;
  }

  async waitFor(description, fn, { timeoutMs = 60000, intervalMs = 1000, required = true } = {}) {
    const started = Date.now();
    let last;
    let lastError = null;
    while (Date.now() - started <= timeoutMs) {
      try {
        last = await fn();
        lastError = null;
        if (last) {
          return { value: last, elapsedMs: Date.now() - started };
        }
      } catch (err) {
        lastError = err;
      }
      await sleep(intervalMs);
    }
    const message =
      `等待逾時（${timeoutMs}ms）：${description}` +
      (lastError ? `；最後錯誤 ${lastError.message}` : `；最後值 ${scrub(last)}`);
    if (required) {
      throw new CheckError(message, { last: scrub(last), error: lastError?.message });
    }
    return { value: null, elapsedMs: Date.now() - started, timedOut: true };
  }

  summary() {
    const failed = this.results.filter((r) => !r.ok);
    const pending = this.results.filter((r) => r.pending);
    this.log(
      `SUMMARY pass=${this.passed} fail=${this.failed} pending=${pending.length} skip=${this.skipped} total=${this.results.length}`,
    );
    return {
      passed: this.passed,
      failed: this.failed,
      skipped: this.skipped,
      pending: pending.length,
      pendingChecks: pending,
      total: this.results.length,
      ok: this.failed === 0,
      results: this.results,
      failed,
    };
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等待條件成立；逾時回 null（不丟錯，給需要自己描述失敗的呼叫者） */
export async function pollUntil(fn, { timeoutMs = 60000, intervalMs = 1000 } = {}) {
  const started = Date.now();
  let last = null;
  let lastError = null;
  while (Date.now() - started <= timeoutMs) {
    try {
      last = await fn();
      lastError = null;
      if (last) return { ok: true, value: last, elapsedMs: Date.now() - started };
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  return { ok: false, value: last, error: lastError, elapsedMs: Date.now() - started };
}
