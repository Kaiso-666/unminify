// Model registry (TOML aliases), download, GGUF inspection, benchmark. The pipeline only
// ever sees the backend interface, never a model name.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseToml } from '../util/toml.js';

export const BUILTIN = {
  qwenx: {
    repo: 'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF',
    file: 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf',
    context: 4096,
    temperature: 0.1,
    runtime: 'llamacpp',
    note: 'Q4_K_M: KleidiAI-accelerated on this SoC (Q5_K is not), 1.12 GB weights',
  },
};

export const dataDir = () => path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'unminify');
export const modelDir = () => path.join(dataDir(), 'models');
export const configPath = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'unminify', 'config.toml');

export async function loadConfig(cwd = process.cwd()) {
  const models = { ...BUILTIN };
  const layers = [];
  for (const p of [configPath(), path.join(cwd, 'unminify.toml')]) {
    try {
      const raw = await fs.readFile(p, 'utf8');
      const cfg = parseToml(raw);
      if (cfg.models) Object.assign(models, cfg.models);
      layers.push(p);
    } catch { /* absent is fine */ }
  }
  let defaultModel = null;
  for (const p of layers) {
    try {
      const cfg = parseToml(await fs.readFile(p, 'utf8'));
      defaultModel = cfg.default_model || cfg.defaultModel || defaultModel;
    } catch { /* unreadable layer already ignored above */ }
  }
  return { models, defaultModel, layers };
}

export function modelPath(alias, cfg) {
  const m = cfg.models[alias];
  if (!m || !m.file) return null;
  return m.local ? path.resolve(m.local) : path.join(modelDir(), m.file);
}

export async function modelStatus(alias, cfg) {
  const p = modelPath(alias, cfg);
  if (!p) return { alias, installed: false, path: null };
  try {
    const st = await fs.stat(p);
    return { alias, installed: true, path: p, size: st.size };
  } catch {
    return { alias, installed: false, path: p };
  }
}

export function buildModelUrl(m, mirror) {
  if (m.url) return m.url;
  const base = (mirror || 'https://huggingface.co').replace(/\/$/, '');
  return `${base}/${m.repo}/resolve/main/${m.file}`;
}

export async function downloadModel(alias, cfg, log = console, _opts = {}) {
  const m = cfg.models[alias];
  if (!m) throw new Error(`unknown model alias: ${alias}`);
  if (m.local) {
    const st = await modelStatus(alias, cfg);
    if (!st.installed) throw new Error(`local model missing: ${m.local}`);
    return st;
  }
  const url = buildModelUrl(m, process.env.UNMINIFY_HF_MIRROR);
  await fs.mkdir(modelDir(), { recursive: true });
  const dest = modelPath(alias, cfg);
  const part = dest + '.part';
  let start = 0;
  try { start = (await fs.stat(part)).size; } catch { /* fresh */ }

  const headers = {};
  if (start > 0) headers.Range = `bytes=${start}-`;
  // A throttled CDN is worse than a failure: abort when throughput stays below
  // 600 KB/s for 15 s, then retry through the configured mirror once.
  const minRate = _opts.minRate ?? 600 * 1024;
  const windowMs = _opts.windowMs ?? 15_000;
  const ctrl = new AbortController();
  let res;
  try {
    res = await fetch(url, { headers, redirect: 'follow', signal: ctrl.signal });
  } catch (e) {
    ctrl.abort();
    throw e;
  }
  if (!res.ok && res.status !== 206) throw new Error(`download failed: HTTP ${res.status} ${url}`);

  const total = res.headers.get('content-length') ? Number(res.headers.get('content-length')) + start : null;
  const resuming = start > 0 && res.status === 206;
  const fh = await fs.open(part, resuming ? 'a' : 'w');
  let written = resuming ? start : 0;
  let lastSample = written;
  let lastAt = Date.now();
  let stalled = false;
  const timer = setInterval(() => {
    const now = Date.now();
    const rate = (written - lastSample) / ((now - lastAt) / 1000);
    if (rate < minRate) {
      stalled = true;
      ctrl.abort();
    }
    lastSample = written;
    lastAt = now;
  }, windowMs);
  try {
    for await (const chunk of res.body) {
      await fh.write(chunk);
      written += chunk.length;
      if (log.info && written % (8 * 1024 * 1024) < chunk.length) log.info(`downloaded ${(written / 1048576).toFixed(1)} MB${total ? '/' + (total / 1048576).toFixed(1) : ''}`);
    }
  } catch (e) {
    if (!stalled) throw e;
  } finally {
    clearInterval(timer);
    await fh.close();
  }
  if (stalled) {
    const explicit = process.env.UNMINIFY_HF_MIRROR;
    if (!explicit && !m.url && !_opts.noFallback) {
      log.warn?.(`download below ${(minRate / 1024).toFixed(0)} KB/s for ${windowMs / 1000}s; retrying via hf-mirror.com`);
      process.env.UNMINIFY_HF_MIRROR = 'https://hf-mirror.com';
      return downloadModel(alias, cfg, log, { ..._opts, noFallback: true, minRate: 0 });
    }
    throw new Error(`download stalled at ${(written / 1048576).toFixed(1)} MB; set UNMINIFY_HF_MIRROR or --mirror`);
  }
  // verify against the upstream LFS digest when available: size alone is not integrity
  const sha256 = await hashFile(part);
  const expect = await upstreamLfsSha(m.repo, m.file);
  if (expect && sha256 !== expect) {
    await fs.rm(dest, { force: true });
    throw new Error(`checksum mismatch for ${m.file}: local ${sha256.slice(0, 16)}… upstream ${expect.slice(0, 16)}… (partial kept at ${part})`);
  }

  const head = Buffer.alloc(4);
  const rf = await fs.open(part, 'r');
  await rf.read(head, 0, 4, 0);
  await rf.close();
  if (head.toString('ascii') !== 'GGUF') throw new Error(`not a GGUF file (magic ${JSON.stringify(head.toString('ascii'))})`);
  if (total && written !== total) throw new Error(`size mismatch: got ${written}, expected ${total}`);
  await fs.rename(part, dest);
  const st = await fs.stat(dest);
  return { alias, path: dest, size: st.size, sha256, verified: expect ? 'lfs-sha256' : 'size+magic', url };
}

export async function hashFile(p) {
  const h = crypto.createHash('sha256');
  const fh = await fs.open(p, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let pos = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead));
      pos += bytesRead;
    }
  } finally { await fh.close(); }
  return h.digest('hex');
}

export async function upstreamLfsSha(repo, file) {
  if (!repo || !file) return null;
  try {
    const res = await fetch(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`);
    if (!res.ok) return null;
    const list = await res.json();
    const hit = (list || []).find((x) => x.path === file);
    return (hit && hit.lfs && hit.lfs.oid) || null;
  } catch { return null; }
}

export async function inspectGguf(p) {
  const fh = await fs.open(p, 'r');
  try {
    const st = await fh.stat();
    // GGUF metadata for code LLMs (big tokenizer + merges) can exceed 4 MB;
    // 32 MB covers it without streaming complexity, inspect is a rare command
    const buf = Buffer.alloc(Math.min(st.size, 32 * 1024 * 1024));
    await fh.read(buf, 0, buf.length, 0);
    let o = 0;
    const magic = buf.toString('ascii', 0, 4);
    if (magic !== 'GGUF') return { ok: false, error: 'bad-magic', magic };
    o = 4;
    const version = Number(buf.readUInt32LE(o)); o += 4;
    const tensors = Number(buf.readBigUInt64LE(o)); o += 8;
    const nkv = Number(buf.readBigUInt64LE(o)); o += 8;
    const kv = {};
    const readStr = () => {
      const len = Number(buf.readBigUInt64LE(o)); o += 8;
      const s = buf.toString('utf8', o, o + len); o += len;
      return s;
    };
    for (let i = 0; i < nkv && o < buf.length; i++) {
      const key = readStr();
      const type = buf.readUInt32LE(o); o += 4;
      const val = readVal(buf, type, () => o, (n) => { o = n; });
      o = val.next;
      kv[key] = val.value;
    }
    const arch = Object.keys(kv).find((k) => k.endsWith('.context_length'));
    return { ok: true, magic, version, tensors, kvCount: nkv, bytes: st.size, contextLength: arch ? kv[arch] : null, kv };
  } finally {
    await fh.close();
  }
}

function readVal(buf, type, getO, setO) {
  let o = getO();
  const need = (n) => { if (o + n > buf.length) throw new Error('gguf truncated'); };
  switch (type) {
    case 0: need(1); { const v = buf.readUInt8(o); o += 1; setO(o); return { value: v, next: o }; }
    case 1: need(1); { const v = buf.readInt8(o); o += 1; setO(o); return { value: v, next: o }; }
    case 2: need(2); { const v = buf.readUInt16LE(o); o += 2; setO(o); return { value: v, next: o }; }
    case 3: need(2); { const v = buf.readInt16LE(o); o += 2; setO(o); return { value: v, next: o }; }
    case 4: need(4); { const v = buf.readUInt32LE(o); o += 4; setO(o); return { value: v, next: o }; }
    case 5: need(4); { const v = buf.readInt32LE(o); o += 4; setO(o); return { value: v, next: o }; }
    case 6: need(4); { const v = buf.readFloatLE(o); o += 4; setO(o); return { value: v, next: o }; }
    case 7: need(1); { const v = buf.readUInt8(o) !== 0; o += 1; setO(o); return { value: v, next: o }; }
    case 8: {
      const len = Number(buf.readBigUInt64LE(o)); o += 8; need(len);
      const v = buf.toString('utf8', o, o + len); o += len; setO(o); return { value: v, next: o };
    }
    case 9: {
      const at = buf.readUInt32LE(o); o += 4; need(8);
      const len = Number(buf.readBigUInt64LE(o)); o += 8;
      const arr = [];
      // every element must advance the cursor even when we only keep a few:
      // tokenizer arrays have ~150k entries and drive all later offsets
      for (let i = 0; i < len; i++) {
        const r = readVal(buf, at, () => o, (n) => { o = n; });
        o = r.next;
        if (i < 64) arr.push(r.value);
      }
      setO(o); return { value: arr, next: o };
    }
    case 10: need(8); { const v = Number(buf.readBigUInt64LE(o)); o += 8; setO(o); return { value: v, next: o }; }
    case 11: need(8); { const v = Number(buf.readBigInt64LE(o)); o += 8; setO(o); return { value: v, next: o }; }
    case 12: need(8); { const v = Number(buf.readDoubleLE(o)); o += 8; setO(o); return { value: v, next: o }; }
    default: throw new Error('unknown gguf value type ' + type);
  }
}
