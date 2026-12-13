#!/usr/bin/env node
// Compare offline semantic names with model names on the same fixture.
//   node scripts/eval-names.mjs [fixtures/semantic] [qwenx]
// Prints coverage (renamed / mangled bindings), validator failures, and where
// the two engines diverge. Requires llama-server for the model column; the
// semantic column always runs.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/pipeline/run.js';
import { loadConfig } from '../src/ai/models.js';

const target = process.argv[2] || 'fixtures/semantic';
const modelAlias = process.argv[3] || 'qwenx';
const log = { info() {}, warn() {}, ok() {}, error() {}, raw() {} };
const cfg = await loadConfig();

const pass = async (mode, model) => {
  const t0 = Date.now();
  const output = await fs.mkdtemp(path.join(os.tmpdir(), `eval-${mode}-`));
  const { ctx } = await run({
    target, output, model, cfg, policy: 'deny', rename: mode, log,
  });
  const names = new Map();
  let failed = 0;
  for (const f of ctx.files) {
    for (const r of f.renames) names.set(f.rel + '\u0000' + r.from, { to: r.to, score: r.score, file: f.rel, from: r.from });
    failed += Number(f.rejected || 0);
  }
  return { names, failed, ctx, output, ms: Date.now() - t0 };
};

const sem = await pass('semantic', 'none');
console.log(`semantic: ${sem.names.size} names, ${sem.failed} rejected units, ${sem.ms} ms`);

let llm = null;
try {
  llm = await pass('llm', modelAlias);
  console.log(`model ${modelAlias}: ${llm.names.size} names, ${llm.failed} rejected units, ${llm.ms} ms`);
} catch (e) {
  console.log(`model ${modelAlias}: unavailable (${e.message})`);
}

const keys = [...new Set([...sem.names.keys(), ...(llm ? llm.names.keys() : [])])].sort();
console.log('\nfile\tfrom\tsemantic\tmodel');
for (const k of keys) {
  const [file, from] = k.split('\u0000');
  const s = sem.names.get(k);
  const m = llm && llm.names.get(k);
  console.log(`${file}\t${from}\t${s ? s.to : '-'}\t${m ? m.to : '-'}`);
}
if (llm) {
  let same = 0;
  for (const [k, v] of sem.names) if (llm.names.get(k)?.to === v.to) same++;
  console.log(`\nagreement: ${same}/${sem.names.size} (${(same / Math.max(1, sem.names.size) * 100).toFixed(0)}%)`);
}
