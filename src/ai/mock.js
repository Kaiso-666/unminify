// Deterministic offline backend. Exists so the full pipeline is testable without a model,
// and so `--model mock` never pretends to be semantic reconstruction.

const KIND_NAMES = {
  function: ['handle', 'process', 'transform', 'resolve', 'apply'],
  param: ['input', 'value', 'config', 'options', 'context'],
  var: ['state', 'result', 'current', 'entry', 'item'],
  let: ['state', 'result', 'current', 'entry', 'item'],
  const: ['CONFIG', 'LIMIT', 'DEFAULT', 'VALUE', 'KEY'],
  catch: ['error'],
  import: ['imported'],
  class: ['Service', 'Handler', 'Module', 'Store'],
};

export function createMockBackend(opts = {}) {
  return {
    name: 'mock',
    kind: 'mock',
    describe: () => ({ runtime: 'deterministic', model: 'mock', context: 0 }),
    async suggest({ symbols }) {
      const renames = {};
      const used = new Set(symbols.map((s) => s.name));
      const counters = {};
      for (const s of symbols) {
        const pool = KIND_NAMES[s.kind] || KIND_NAMES.var;
        const n = (counters[s.kind] = (counters[s.kind] || 0) + 1);
        let cand = pool[(n - 1) % pool.length] + (n > pool.length ? n : '');
        if (s.kind === 'class') cand = pool[(n - 1) % pool.length];
        if (used.has(cand)) continue;
        used.add(cand);
        renames[s.name] = cand;
      }
      return { renames, tokens: 0, note: 'mock backend: names are placeholders, not reconstruction' };
    },
    stats: () => ({ calls: 0 }),
  };
}
