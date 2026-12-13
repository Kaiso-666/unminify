import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { hashFile, inspectGguf } from '../src/ai/models.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'unminify-m-'));

test('hashFile streams and matches crypto', async () => {
  const dir = await tmp();
  const p = path.join(dir, 'blob.bin');
  const data = crypto.randomBytes(3 * 1024 * 1024 + 7);
  await fs.writeFile(p, data);
  const expect = crypto.createHash('sha256').update(data).digest('hex');
  assert.equal(await hashFile(p), expect);
});

test('inspectGguf rejects non-GGUF and reads header fields', async () => {
  const dir = await tmp();
  const bad = path.join(dir, 'bad.gguf');
  await fs.writeFile(bad, 'not a model');
  const r = await inspectGguf(bad);
  assert.equal(r.ok, false);

  // magic + version 3, 1 tensor, 1 kv pair (general.architecture = "llm")
  const key = Buffer.from('general.architecture');
  const parts = [
    Buffer.from('GGUF'),
    u32(3), u64(1), u64(1),
    u64(key.length), key, u32(8), u64(3), Buffer.from('llm'),
  ];
  const good = path.join(dir, 'good.gguf');
  await fs.writeFile(good, Buffer.concat(parts));
  const ok = await inspectGguf(good);
  assert.equal(ok.ok, true);
  assert.equal(ok.version, 3);
  assert.equal(ok.tensors, 1);
});

function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
