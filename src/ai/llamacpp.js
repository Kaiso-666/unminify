// llama.cpp server backend (OpenAI-compatible /v1/chat/completions). CPU-first, one request
// at a time, cancellation via AbortSignal.

import { buildNamePrompt, parseRenames } from './prompt.js';

export function createLlamaBackend({ model, host = 'http://127.0.0.1:8080', temperature = 0.1, context = 4096, signal } = {}) {
  const stats = { calls: 0, failures: 0, promptTokens: 0, completionTokens: 0, ms: 0 };

  const chat = async (messages, maxTokens = 512) => {
    const t0 = Date.now();
    const res = await fetch(host.replace(/\/$/, '') + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: model || 'local',
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
        response_format: { type: 'json_object' },
      }),
      signal,
    });
    stats.ms += Date.now() - t0;
    if (!res.ok) throw new Error(`llama-server HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = await res.json();
    const usage = body.usage || {};
    stats.promptTokens += usage.prompt_tokens || 0;
    stats.completionTokens += usage.completion_tokens || 0;
    return body.choices?.[0]?.message?.content || '';
  };

  return {
    name: model || 'llamacpp',
    kind: 'llamacpp',
    describe: () => ({ runtime: 'llama.cpp', host, model, context, temperature }),
    async suggest({ file, symbols, code, context }) {
      stats.calls++;
      const messages = buildNamePrompt({ file, symbols, code, context });
      let out = await chat(messages);
      let renames = parseRenames(out);
      if (!renames) {
        stats.failures++;
        out = await chat(messages);
        renames = parseRenames(out);
      }
      if (!renames) return { renames: {}, note: 'model reply was not valid JSON' };
      return { renames };
    },
    async ping() {
      try {
        const res = await fetch(host.replace(/\/$/, '') + '/health', { signal });
        return res.ok;
      } catch { return false; }
    },
    async benchmark(rounds = 3) {
      const messages = buildNamePrompt({ file: 'bench.js', symbols: [{ name: 'a', kind: 'param', refs: 2 }], code: 'function f(a){return a*2}' });
      const t0 = Date.now();
      let tokens = 0;
      for (let i = 0; i < rounds; i++) {
        const before = stats.completionTokens;
        await chat(messages, 64).catch(() => '');
        tokens += stats.completionTokens - before;
      }
      const ms = Date.now() - t0;
      return { rounds, tokens, ms, tokensPerSec: ms > 0 ? (tokens / (ms / 1000)) : 0 };
    },
    stats: () => ({ ...stats }),
  };
}
