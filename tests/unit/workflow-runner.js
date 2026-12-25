// Shared by the workflow tests (E-741). Not a test file: `test:unit` only runs *.test.js.
// Reads jobs and steps out of a workflow file without a YAML package (only the YAML the
// workflows here use), fills in `${{ … }}`, and runs a step's script the way GitHub does.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const workflows = path.resolve(__dirname, '../../.github/workflows');

function read(name) {
  return fs.readFileSync(path.join(workflows, name), 'utf8');
}

const indentOf = line => line.length - line.trimStart().length;
const isBlank = line => line.trim() === '' || line.trimStart().startsWith('#');

// Strips a trailing ` # comment` that is outside quotes.
function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text;
}

function unquote(text) {
  if (text.length >= 2 && text[0] === "'" && text.at(-1) === "'") return text.slice(1, -1).replace(/''/g, "'");
  if (text.length >= 2 && text[0] === '"' && text.at(-1) === '"') return JSON.parse(text);
  return null;
}

function scalar(raw) {
  const text = stripComment(raw.trim());
  const quoted = unquote(text);
  if (quoted !== null) return quoted;
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    return inner === '' ? [] : inner.split(',').map(item => scalar(item));
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~' || text === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

// Lines that belong to the value of the key on line `start` (deeper indent, or blank).
function childLines(lines, start, indent) {
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() !== '' && indentOf(lines[i]) <= indent) break;
    out.push(lines[i]);
  }
  while (out.length && out.at(-1).trim() === '') out.pop();
  return out;
}

function block(style, lines) {
  const body = lines.filter(line => line.trim() !== '');
  const cut = body.length ? Math.min(...body.map(indentOf)) : 0;
  const dedented = lines.map(line => line.slice(Math.min(cut, indentOf(line))));
  if (style.startsWith('|')) return dedented.join('\n') + (style === '|-' ? '' : '\n');
  return dedented.filter(line => line.trim() !== '').map(line => line.trim()).join(' ') + (style === '>-' ? '' : '\n');
}

function list(lines) {
  const items = [];
  const first = lines.find(line => !isBlank(line));
  const indent = indentOf(first);
  let current = null;
  for (const line of lines) {
    if (indentOf(line) === indent && line.trimStart().startsWith('- ')) {
      current = [' '.repeat(indent) + '  ' + line.trimStart().slice(2)];
      items.push(current);
    } else if (current) current.push(line);
  }
  return items.map(item => {
    const text = item.join('\n');
    return /^\s*[A-Za-z0-9_.-]+:(\s|$)/.test(item[0]) ? mapping(text, indent + 2) : scalar(item[0]);
  });
}

// The keys written at exactly `indent` spaces, with their values: scalars, flow lists,
// block scalars (`|`, `>-`), nested mappings and lists.
function mapping(text, indent) {
  const lines = text.split('\n');
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line) || indentOf(line) !== indent) continue;
    const match = line.slice(indent).match(/^([A-Za-z0-9_.-]+):(?: (.*))?$/);
    if (!match) continue;
    const [, key, rest = ''] = match;
    const value = stripComment(rest.trim());
    const children = childLines(lines, i, indent);
    if (/^[|>][-+]?$/.test(value)) out[key] = block(value, children);
    else if (value !== '') out[key] = scalar(rest);
    else if (!children.some(l => !isBlank(l))) out[key] = null;
    else {
      const first = children.find(l => !isBlank(l));
      out[key] = first.trimStart().startsWith('- ') ? list(children) : mapping(children.join('\n'), indentOf(first));
    }
  }
  return out;
}

function jobs(text) {
  return mapping(text, 0).jobs || {};
}

function needs(job) {
  if (job.needs === undefined || job.needs === null) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

function steps(job) {
  return job.steps || [];
}

// ---- expressions: the subset of GitHub's expression syntax the workflows use ----

function tokenize(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const rest = source.slice(i);
    let m;
    if ((m = rest.match(/^\s+/))) { i += m[0].length; continue; }
    if ((m = rest.match(/^'((?:[^']|'')*)'/))) tokens.push({ type: 'value', value: m[1].replace(/''/g, "'") });
    else if ((m = rest.match(/^-?\d+(\.\d+)?/))) tokens.push({ type: 'value', value: Number(m[0]) });
    else if ((m = rest.match(/^(\|\||&&|==|!=|<=|>=|[!<>(),.[\]*])/))) tokens.push({ type: m[0] });
    else if ((m = rest.match(/^[A-Za-z_][A-Za-z0-9_-]*/))) tokens.push({ type: 'name', value: m[0] });
    else throw new Error(`Cannot read expression at "${rest}" in: ${source}`);
    i += m[0].length;
  }
  return tokens;
}

const truthy = value => !(value === false || value === 0 || value === '' || value === null || value === undefined || Number.isNaN(value));

function toNumber(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value.trim() === '' ? 0 : Number(value);
  return NaN;
}

function equal(a, b) {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (typeof a === typeof b) {
    if (typeof a === 'string') return a.toLowerCase() === b.toLowerCase();
    if (typeof a === 'object') return a === b;
    return a === b;
  }
  return toNumber(a) === toNumber(b);
}

function text(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

const functions = {
  success: (ctx) => (ctx.status || 'success') === 'success',
  failure: (ctx) => ctx.status === 'failure',
  cancelled: (ctx) => ctx.status === 'cancelled',
  always: () => true,
  startsWith: (ctx, a, b) => text(a).toLowerCase().startsWith(text(b).toLowerCase()),
  endsWith: (ctx, a, b) => text(a).toLowerCase().endsWith(text(b).toLowerCase()),
  contains: (ctx, a, b) => Array.isArray(a) ? a.some(x => equal(x, b)) : text(a).toLowerCase().includes(text(b).toLowerCase()),
  format: (ctx, f, ...args) => text(f).replace(/\{(\d+)\}/g, (_, n) => text(args[Number(n)])),
  toJSON: (ctx, v) => JSON.stringify(v),
  fromJSON: (ctx, v) => JSON.parse(v),
  hashFiles: (ctx, ...patterns) => 'hash-' + patterns.join('-')
};

function evaluate(expression, context) {
  const tokens = tokenize(expression);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = type => {
    const t = tokens[pos];
    if (!t || (type && t.type !== type)) throw new Error(`Expected ${type} in: ${expression}`);
    pos++;
    return t;
  };
  function primary() {
    const t = take();
    if (t.type === 'value') return t.value;
    if (t.type === '(') { const v = or(); take(')'); return v; }
    if (t.type === '!') return !truthy(primary());
    if (t.type !== 'name') throw new Error(`Unexpected ${t.type} in: ${expression}`);
    if (t.value === 'true') return true;
    if (t.value === 'false') return false;
    if (t.value === 'null') return null;
    if (peek() && peek().type === '(') {
      take('(');
      const args = [];
      while (peek() && peek().type !== ')') { args.push(or()); if (peek() && peek().type === ',') take(','); }
      take(')');
      const fn = functions[t.value];
      if (!fn) throw new Error(`Unknown function ${t.value} in: ${expression}`);
      return fn(context, ...args);
    }
    let value = context[t.value];
    while (peek() && (peek().type === '.' || peek().type === '[')) {
      if (take().type === '.') value = value === null || value === undefined ? null : value[take('name').value];
      else { const key = or(); take(']'); value = value === null || value === undefined ? null : value[key]; }
    }
    return value === undefined ? null : value;
  }
  function compare() {
    let left = primary();
    while (peek() && ['==', '!=', '<', '>', '<=', '>='].includes(peek().type)) {
      const op = take().type;
      const right = primary();
      if (op === '==') left = equal(left, right);
      else if (op === '!=') left = !equal(left, right);
      else {
        const [a, b] = [toNumber(left), toNumber(right)];
        left = op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
      }
    }
    return left;
  }
  function and() {
    let left = compare();
    while (peek() && peek().type === '&&') { take(); const right = compare(); left = truthy(left) ? right : left; }
    return left;
  }
  function or() {
    let left = and();
    while (peek() && peek().type === '||') { take(); const right = and(); left = truthy(left) ? left : right; }
    return left;
  }
  const value = or();
  if (pos !== tokens.length) throw new Error(`Unexpected ${tokens[pos].type} in: ${expression}`);
  return value;
}

// Fills in every `${{ … }}` of a string; other values are returned as they are.
function render(value, context) {
  if (typeof value !== 'string') return value;
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression) => text(evaluate(expression, context)));
}

function renderAll(map, context) {
  return Object.fromEntries(Object.entries(map || {}).map(([key, value]) => [key, text(render(value, context))]));
}

// GitHub runs `shell: bash` as `bash --noprofile --norc -eo pipefail {0}` and a step
// without `shell` as `bash -e {0}`.
function runScript(step, { cwd, env }) {
  const bash = process.env.BASH || 'bash';
  const args = step.shell === 'bash' ? ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run] : ['-e', '-c', step.run];
  const result = spawnSync(bash, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

module.exports = { read, jobs, needs, steps, mapping, evaluate, render, renderAll, runScript };
