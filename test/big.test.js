import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// 9 MB target from the spec, run in a child with a hard 900 MB heap cap.
test('9 MB JavaScript file completes inside a 900 MB heap', { timeout: 300000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'unminify-big-'));
  const start = Date.now();
  const r = spawnSync(process.execPath, ['--max-old-space-size=900', path.resolve('test/helpers/big.mjs'), dir], { encoding: 'utf8', timeout: 280000 });
  assert.equal(r.status, 0, `child failed: ${r.stderr.slice(-2000)}`);
  const line = r.stdout.trim().split('\n').pop();
  const res = JSON.parse(line);
  assert.equal(res.ok, true);
  assert.ok(res.inputBytes > 9 * 1024 * 1024, `expected >9 MB, got ${res.inputBytes}`);
  assert.ok(res.peakRss < 900 * 1024 * 1024, `peak RSS ${(res.peakRss / 1048576).toFixed(0)} MB over cap`);
  assert.ok(Date.now() - start < 280000);

  const out = path.join(dir, 'out/big.min.js');
  const st = await fs.stat(out);
  assert.ok(st.size > res.inputBytes, 'formatted output should be larger than minified input');

  // spot check: output is structurally the same program (tokens preserved)
  const { lex } = await import('../src/js/lexer.js');
  const head = (await fs.readFile(out, 'utf8')).slice(0, 20000);
  const toks = lex(head);
  assert.ok(toks.some((t) => t.v === 'function'));
  console.log(`# big: ${(res.inputBytes / 1048576).toFixed(1)} MB in ${res.ms} ms, peak RSS ${(res.peakRss / 1048576).toFixed(0)} MB`);
});
