import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findSourceMap, recoverSources, cleanSourceName } from '../src/sourcemap.js';
import { run } from '../src/pipeline/run.js';

const log = { info() {}, warn() {}, ok() {}, error() {}, raw() {} };

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'unminify-sm-'));

test('source names cannot escape the output tree', () => {
  assert.equal(cleanSourceName('../../etc/passwd'), 'etc/passwd');
  assert.equal(cleanSourceName('webpack:///./src/app.js'), 'src/app.js');
  assert.equal(cleanSourceName('/abs/path/x.ts'), 'abs/path/x.ts');
});

test('inline base64 map with sourcesContent recovers originals', async () => {
  const dir = await tmp();
  const original = 'export function add(a, b) {\n  return a + b;\n}\n';
  const map = { version: 3, file: 'app.min.js', sources: ['../src/add.js'], sourcesContent: [original], names: [], mappings: '' };
  const b64 = Buffer.from(JSON.stringify(map)).toString('base64');
  const min = 'function a(b,c){return b+c}\n//# sourceMappingURL=data:application/json;base64,' + b64 + '\n';
  await fs.writeFile(path.join(dir, 'app.min.js'), min);

  const out = await tmp();
  const { ctx } = await run({ target: path.join(dir, 'app.min.js'), output: out, model: 'none', cfg: { models: {} }, log, policy: 'deny' });
  const rec = ctx.files[0];
  assert.equal(rec.status, 'recovered');
  assert.equal(rec.recoveredFrom.count, 1);

  const restored = await fs.readFile(path.join(out, 'src/add.js'), 'utf8');
  assert.equal(restored, original);

  const manifest = JSON.parse(await fs.readFile(path.join(out, '.unminify/manifest.json'), 'utf8'));
  assert.equal(manifest.files[0].status, 'recovered');
  assert.equal(manifest.files[0].recoveredFrom.count, 1);
});

test('external map without sourcesContent is not treated as recovery', async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, 'x.min.js'), 'var a=1;\n//# sourceMappingURL=x.min.js.map\n');
  await fs.writeFile(path.join(dir, 'x.min.js.map'), JSON.stringify({ version: 3, sources: ['x.ts'], names: [], mappings: '' }));
  const sm = await findSourceMap(path.join(dir, 'x.min.js'), await fs.readFile(path.join(dir, 'x.min.js'), 'utf8'), dir);
  assert.equal(sm.kind, 'external');
  const r = recoverSources(sm.map);
  assert.equal(r.recovered.length, 0);
  assert.equal(r.missing, 1);
});

test('map referencing outside the project is not read', async () => {
  const dir = await tmp();
  const outside = await tmp();
  await fs.writeFile(path.join(outside, 'secret.map'), '{}');
  const file = path.join(dir, 'y.min.js');
  const text = 'var a=1;\n//# sourceMappingURL=../' + path.basename(outside) + '/secret.map\n';
  const sm = await findSourceMap(file, text, dir);
  assert.equal(sm.kind, 'outside-scope');
  assert.equal(sm.map, null);
});
