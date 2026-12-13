// Backend factory: the pipeline never knows model names, only this interface.

import { createMockBackend } from './mock.js';
import { createLlamaBackend } from './llamacpp.js';

export async function createBackend({ model, cfg, log, signal }) {
  if (!model || model === 'none' || model === 'off') return null;
  if (model === 'mock') return createMockBackend();
  const m = cfg.models[model];
  if (!m) throw new Error(`unknown model alias "${model}" (see: unminify models list)`);
  const host = m.host || process.env.UNMINIFY_LLAMA_HOST || 'http://127.0.0.1:8080';
  const b = createLlamaBackend({
    model: m.file || model,
    host,
    temperature: m.temperature ?? 0.1,
    context: m.context ?? 4096,
    signal,
  });
  const alive = await b.ping();
  if (!alive && log) log.warn(`llama-server not reachable at ${host}; continuing static-only`);
  return alive ? b : null;
}
