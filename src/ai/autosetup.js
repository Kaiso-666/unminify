// Zero-setup path: make `unminify rename` work on a fresh machine.
// Downloads the default model once, starts llama-server on a free local port, and
// never lets infrastructure problems fail the job — naming falls back to the
// offline semantic engine and says so.

import fs from 'node:fs/promises';
import { accessSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { downloadModel, modelPath, modelStatus, dataDir } from './models.js';

export const DEFAULT_ALIAS = 'qwenx';
export const DEFAULT_PORT = 8099;

export function which(bin) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, bin + ext);
      try { accessSync(p); return p; } catch { /* keep looking */ }
    }
  }
  return null;
}

export function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

export async function pickPort(start = DEFAULT_PORT, tries = 20) {
  for (let p = start; p < start + tries; p++) if (await portFree(p)) return p;
  throw new Error(`no free port in ${start}..${start + tries - 1}`);
}

export async function serverAlive(host, timeoutMs = 800) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(host.replace(/\/$/, '') + '/health', { signal: ctrl.signal });
    clearTimeout(t);
    return res.ok;
  } catch { return false; }
}

export function resolveAlias(model, cfg) {
  if (model && model !== 'auto') return model;
  return cfg.defaultModel || DEFAULT_ALIAS;
}

// Download once, verify, retry through the mirror if the primary HF CDN stalls or fails.
export async function ensureModel({ alias, cfg, log, allowDownload = true }) {
  const st = await modelStatus(alias, cfg);
  if (st.installed) return st;
  if (!allowDownload) throw new Error(`model ${alias} is not installed (${st.path || 'no path'})`);
  log.info(`model ${alias} is not installed; downloading ${cfg.models[alias]?.file || alias}`);
  try {
    return await downloadModel(alias, cfg, log);
  } catch (e) {
    if (process.env.UNMINIFY_HF_MIRROR) throw e;
    log.warn(`primary download failed (${e.message}); retrying via hf-mirror.com`);
    process.env.UNMINIFY_HF_MIRROR = 'https://hf-mirror.com';
    return await downloadModel(alias, cfg, log);
  }
}

export async function ensureServer({ modelFile, context = 4096, port, threads, log, keep = false }) {
  const bin = which('llama-server');
  if (!bin) return { ok: false, reason: 'llama-server not found in PATH (pkg install llama-cpp)' };

  // A host set by the user is authoritative: reuse it when alive, never silently
  // start a different server and let the pipeline talk to the wrong process.
  const forced = process.env.UNMINIFY_LLAMA_HOST;
  if (forced) {
    if (await serverAlive(forced)) return { ok: true, host: forced, started: false, reused: true };
    const u = new URL(forced);
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) {
      return { ok: false, reason: `llama-server not reachable at ${forced}` };
    }
  }

  const wantPort = port || (forced ? Number(new URL(forced).port || 80) : DEFAULT_PORT);
  const chosen = await pickPort(wantPort).catch(() => null);
  const actualPort = forced ? wantPort : chosen;
  const host = `http://127.0.0.1:${actualPort}`;
  if (await serverAlive(host)) return { ok: true, host, started: false, reused: true };

  const nThreads = Number(threads || process.env.UNMINIFY_THREADS || 2);
  const dir = path.join(dataDir(), 'logs');
  await fs.mkdir(dir, { recursive: true });
  const logPath = path.join(dir, 'llama-server.log');
  const out = await fs.open(logPath, 'w');
  const args = [
    '-m', modelFile,
    '-c', String(context),
    '-t', String(nThreads), '-tb', String(nThreads),
    '-b', '128', '-np', '1',
    '-nr',
    '--host', '127.0.0.1',
    '--port', String(actualPort),
  ];
  const child = spawn(bin, args, { stdio: ['ignore', out.fd, out.fd], detached: false });
  await out.close();
  log.info(`llama-server: ${host} (${nThreads} threads, ${context} ctx), log ${logPath}`);

  let exited = null;
  child.once('exit', (code) => { exited = code; });

  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    for (let i = 0; i < 20 && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
    if (child.exitCode === null) child.kill('SIGKILL');
  };

  if (!keep) {
    process.once('exit', () => { try { child.kill('SIGTERM'); } catch { /* already gone */ } });
    process.once('SIGINT', () => { child.kill('SIGTERM'); process.exit(130); });
    process.once('SIGTERM', () => { child.kill('SIGTERM'); process.exit(143); });
  }

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (exited !== null) return { ok: false, reason: `llama-server exited with code ${exited} (see ${logPath})` };
    if (await serverAlive(host)) return { ok: true, host, started: true, port: actualPort, stop };
    await new Promise((r) => setTimeout(r, 500));
  }
  await stop();
  return { ok: false, reason: `llama-server did not become ready in 120 s (see ${logPath})` };
}

// Orchestrates model + server for a naming run.
// Returns { alias, host, server } or null when the caller must stay offline.
export async function setupNaming({ model, cfg, log, allowDownload = true, port, keepServer = false }) {
  const alias = resolveAlias(model, cfg);
  if (!alias || alias === 'none' || alias === 'off') return null;
  const m = cfg.models[alias];
  if (!m) {
    log.warn(`unknown model alias "${alias}"; using semantic naming only`);
    return null;
  }
  let st;
  try {
    st = await ensureModel({ alias, cfg, log, allowDownload });
  } catch (e) {
    log.warn(`${e.message}; using semantic naming only`);
    if (!allowDownload) log.info('run `unminify models download ' + alias + '` to enable model naming');
    return null;
  }
  const s = await ensureServer({
    modelFile: st.path,
    context: m.context ?? 4096,
    port,
    log,
    keep: keepServer,
  });
  if (!s.ok) {
    log.warn(`${s.reason}; using semantic naming only`);
    return null;
  }
  process.env.UNMINIFY_LLAMA_HOST = s.host;
  return { alias, host: s.host, modelPath: st.path, server: s.started ? s : null };
}

export function modelFileOf(alias, cfg) {
  return modelPath(alias, cfg);
}
