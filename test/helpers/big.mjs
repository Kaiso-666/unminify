import fs from 'node:fs/promises';
import path from 'node:path';
import { run } from '../../src/pipeline/run.js';

const dir = process.argv[2];
const target = path.join(dir, 'big.min.js');
const targetSize = Number(process.argv[3] || 9.2 * 1024 * 1024);
try {
  await fs.access(target);
} catch {
  const parts = [];
  let size = 0;
  let i = 0;
  while (size < targetSize) {
    const a = 'a' + i.toString(36);
    const b = 'b' + i.toString(36);
    const c = 'c' + i.toString(36);
    const line = `function _0x${i.toString(16)}(${a},${b}){var ${c}=${a}*${b}+${i};return ${c}}\n`;
    parts.push(line);
    size += line.length;
    i++;
  }
  await fs.writeFile(target, parts.join(''));
}
const t0 = Date.now();
const r = await run({ target, output: path.join(dir, 'out'), model: 'none', cfg: { models: {} }, log: { info() {}, warn() {}, ok() {}, error() {}, raw() {} }, policy: 'deny' });
const rec = r.ctx.files[0];
console.log(JSON.stringify({
  ok: rec.status === 'formatted' && !!rec.validation && rec.validation.ok,
  ms: Date.now() - t0,
  peakRss: r.totals.peakRss,
  inputBytes: r.scan.stats.bytes,
  outExists: true,
  status: rec.status,
  actions: rec.actions,
}));
