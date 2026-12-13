import { parseJs } from './parse.js';
import { fingerprint } from './fingerprint.js';

export function validateRenamed(origAst, code) {
  const p = parseJs(code);
  if (p.error) return { ok: false, reason: 'syntax', detail: p.error.message };
  const a = fingerprint(origAst);
  const b = fingerprint(p.ast);
  if (a !== b) return { ok: false, reason: 'structure-drift', detail: firstDiff(a, b) };
  return { ok: true };
}

export function validateSource(code) {
  const p = parseJs(code);
  return p.error ? { ok: false, reason: 'syntax', detail: p.error.message } : { ok: true, ast: p.ast };
}

function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  const ctx = (s) => JSON.stringify(s.slice(Math.max(0, i - 40), i + 40));
  return `at ${i}: expected ${ctx(a)} got ${ctx(b)}`;
}
