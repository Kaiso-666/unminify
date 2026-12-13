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

test('model URL honours mirror override and explicit URLs', async () => {
  const { buildModelUrl } = await import('../src/ai/models.js');
  const m = { repo: 'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF', file: 'x.gguf' };
  assert.equal(buildModelUrl(m), 'https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/main/x.gguf');
  assert.equal(buildModelUrl(m, 'https://hf-mirror.com'), 'https://hf-mirror.com/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/main/x.gguf');
  assert.equal(buildModelUrl({ ...m, url: 'http://lan/model.gguf' }, 'https://mirror'), 'http://lan/model.gguf');
});

test('inspectGguf advances through large arrays before later keys', async () => {
  // regression: tokenizer arrays have ~150k entries; storing only a few must not
  // leave the cursor mid-array or every following key is parsed at a wrong offset
  const dir = await tmp();
  const k1 = str('tokenizer.ggml.tokens');
  const items = Array.from({ length: 150 }, (_, i) => str('tok' + i));
  const k2 = str('qwen2.context_length');
  const parts = [
    Buffer.from('GGUF'), u32(3), u64(0), u64(2),
    k1, u32(9), u32(8), u64(items.length), ...items,   // array of strings
    k2, u32(4), u32(32768),                            // uint32 scalar
  ];
  const p = path.join(dir, 'arr.gguf');
  await fs.writeFile(p, Buffer.concat(parts));
  const r = await inspectGguf(p);
  assert.equal(r.ok, true);
  assert.equal(r.kv['qwen2.context_length'], 32768);
  assert.equal(r.kv['tokenizer.ggml.tokens'].length, 64);
  assert.equal(r.contextLength, 32768);
});

function str(s) {
  const b = Buffer.alloc(8 + s.length);
  b.writeBigUInt64LE(BigInt(s.length));
  b.write(s, 8);
  return b;
}
