import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { which, pickPort, portFree, resolveAlias, ensureModel, ensureServer } from '../src/ai/autosetup.js';

const log = { info() {}, warn() {}, ok() {}, error() {}, raw() {} };
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'unminify-a-'));

test('which finds real binaries and reports missing ones', () => {
  assert.match(which('node'), /node/);
  assert.equal(which('definitely-not-a-real-binary-xyz'), null);
});

test('pickPort returns a port that can actually be bound', async () => {
  const p = await pickPort(18099);
  assert.equal(await portFree(p), true);
  const srv = net.createServer();
  await new Promise((r) => srv.listen(p, '127.0.0.1', r));
  try {
    const next = await pickPort(18099);
    assert.notEqual(next, p, 'busy port must be skipped');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('default alias resolution', () => {
  assert.equal(resolveAlias('auto', { models: {} }), 'qwenx');
  assert.equal(resolveAlias(undefined, { models: {}, defaultModel: 'm1' }), 'm1');
  assert.equal(resolveAlias('explicit', { models: {}, defaultModel: 'm1' }), 'explicit');
});

test('ensureModel accepts an already installed local file without network', async () => {
  const dir = await tmp();
  const file = path.join(dir, 'weights.gguf');
  await fs.writeFile(file, 'GGUFfake');
  const cfg = { models: { localtest: { file: 'weights.gguf', local: file } } };
  const st = await ensureModel({ alias: 'localtest', cfg, log });
  assert.equal(st.installed, true);
  assert.equal(st.path, file);
});

test('ensureModel refuses to download when disabled', async () => {
  const cfg = { models: { remote: { repo: 'x/y', file: 'missing.gguf' } } };
  await assert.rejects(ensureModel({ alias: 'remote', cfg, log, allowDownload: false }), /not installed/);
});

test('ensureServer reports a missing runtime instead of throwing', async () => {
  const saved = process.env.PATH;
  process.env.PATH = await tmp();
  try {
    const r = await ensureServer({ modelFile: '/tmp/none.gguf', log });
    assert.equal(r.ok, false);
    assert.match(r.reason, /llama-server not found/);
  } finally {
    process.env.PATH = saved;
  }
});
