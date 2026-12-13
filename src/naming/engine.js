// Project engine: two naming passes + dictionary consistency + per-scope collision policy.
// Output is a proposal map per unit; applying/validating stays in the existing rename layer.

import { unitFacts } from './facts.js';
import { candidatesFor, pickNoun } from './candidates.js';
import { isMangled, splitWords } from './vocab.js';
import { KEYWORDS } from '../js/lexer.js';

export function semanticRenames({ file, parsed, opts = {}, dictionary = new Map() }) {
  const units = parsed.filter((u) => !u.error && u.ast);
  for (const u of units) if (!u.nfacts) u.nfacts = unitFacts(u.ast);

  const { facts: factMap, ownerFn } = { facts: new Map(), ownerFn: new Map() };
  for (const u of units) {
    u.byName = new Map();
    for (const [b] of u.nfacts.facts) {
      if (!u.byName.has(b.name)) u.byName.set(b.name, b);
      factMap.set(b, u.nfacts.facts.get(b));
    }
    for (const [fnNode, b] of u.nfacts.ownerFn) ownerFn.set(fnNode, b);
  }

  const chosen = new Map();       // binding -> {name,score,evidence,alternatives}
  const fnNames = new Map();      // function node -> chosen name (informs params)
  const skipped = [];
  const minScore = opts.minScore ?? 0.3;

  const scopeChain = (scope) => {
    const out = [];
    for (let s = scope; s; s = s.parent) out.push(s);
    return out;
  };
  const relatedScopes = (a, b2) => scopeChain(a).includes(b2) || scopeChain(b2).includes(a);

  // a candidate is unusable if it is a source binding name in this unit, or already chosen
  // for a binding whose scope can see this one
  const collides = (u, b, name) => {
    for (const [other] of u.nfacts.facts) {
      if (other !== b && other.name === name) return true;
    }
    for (const [other, c] of chosen) {
      if (c.name !== name) continue;
      if (relatedScopes(other.scope, b.scope)) return true;
    }
    return false;
  };

  const consider = (u, b, f, allowProgram) => {
    if (chosen.has(b)) return;
    if (!allowProgram && f.program) return;
    if (!opts.allNames && !isMangled(b.name)) return;
    if (b.name === 'arguments' || b.name === 'eval') return;
    if (!f.mangled && !opts.allNames) return;

    const ctx = {
      fnNames,
      binaryOf: (fnNode) => {
        const ownerBinding = ownerFn.get(fnNode);
        const ownerFact = ownerBinding && factMap.get(ownerBinding);
        return ownerFact && ownerFact.fn ? ownerFact.fn.binary : null;
      },
      calleeName: (name) => {
        const b2 = u.byName.get(name);
        const c2 = b2 && chosen.get(b2);
        return c2 ? c2.name : null;
      },
      typeOf: (name) => {
        const b2 = u.byName.get(name);
        const f2 = b2 && u.nfacts.facts.get(b2);
        return f2 ? f2.type : null;
      },
      nounOf: (name) => {
        const b2 = u.byName.get(name);
        const f2 = b2 && u.nfacts.facts.get(b2);
        if (!f2) return null;
        const n = pickNoun(f2, {});
        return n.word || null;
      },
    };
    let cands = candidatesFor(f, ctx);
    if (!cands.length) return;
    cands = cands.filter((c) => !collides(u, b, c.name));
    if (!cands.length) {
      if (skipped.length < 500) skipped.push({ file, name: b.name, kind: b.kind, reason: 'collision-only-candidates' });
      return;
    }

    const key = dictionaryKey(f, cands[0].name);
    const reused = key && dictionary.get(key);
    let best = cands[0];
    if (reused && reused !== b.name) {
      const hit = cands.find((c) => c.name === reused);
      best = hit || { name: reused, score: Math.max(0.55, cands[0].score - 0.05), evidence: [...cands[0].evidence, 'project-consistency'] };
    }
    if (!best || best.score < minScore) {
      if (skipped.length < 500) skipped.push({ file, name: b.name, kind: b.kind, best: cands[0] && cands[0].name, score: cands[0] && cands[0].score, reason: 'below-threshold' });
      return;
    }
    if (best.name === b.name || KEYWORDS.has(best.name)) {
      if (skipped.length < 500) skipped.push({ file, name: b.name, kind: b.kind, best: best.name, score: best.score, reason: 'no-op-or-reserved' });
      return;
    }

    chosen.set(b, { ...best, alternatives: cands.filter((c) => c.name !== best.name).slice(0, 3) });
    if (key && !best.evidence.includes('fallback')) dictionary.set(key, best.name);
    if (f.fnNode && f.fnNode.type !== 'ClassDeclaration' && f.kind === 'function') fnNames.set(f.fnNode, best.name);
  };

  // pass 0: imports (identity wins; keeps dependency names stable)
  for (const u of units) for (const [b, f] of u.nfacts.facts) if (f.kind === 'import') consider(u, b, f, opts.programRename !== false);

  // pass 1: functions/classes/constants at module scope, then any other module binding
  const moduleOrder = (f) => (f.kind === 'function' ? 0 : f.kind === 'class' ? 1 : f.kind === 'const' ? 2 : 3);
  const moduleFacts = [];
  for (const u of units) for (const [b, f] of u.nfacts.facts) if (f.program) moduleFacts.push([u, b, f]);
  moduleFacts.sort((a, b2) => moduleOrder(a[2]) - moduleOrder(b2[2]));
  for (const [u, b, f] of moduleFacts) consider(u, b, f, opts.programRename !== false);

  // pass 2: params after their functions are named, then locals
  const paramFacts = [];
  const localFacts = [];
  for (const u of units) for (const [b, f] of u.nfacts.facts) {
    if (f.program) continue;
    if (f.kind === 'param') paramFacts.push([u, b, f]);
    else localFacts.push([u, b, f]);
  }
  paramFacts.sort((a, b2) => a[2].paramIndex - b2[2].paramIndex);
  for (const [u, b, f] of paramFacts) consider(u, b, f, opts.programRename !== false);
  for (const [u, b, f] of localFacts) consider(u, b, f, opts.programRename !== false);

  // per-unit proposal maps; one old name -> one new name, prefer the higher score
  const byUnit = new Map();
  const records = [];
  for (const u of units) {
    const map = new Map();
    const scoreOf = new Map();
    for (const [b, f] of u.nfacts.facts) {
      const c = chosen.get(b);
      if (!c) continue;
      const prev = scoreOf.get(b.name);
      if (prev !== undefined && prev >= c.score) continue;
      map.set(b.name, c.name);
      scoreOf.set(b.name, c.score);
    }
    byUnit.set(u, map);
    for (const [b, f] of u.nfacts.facts) {
      const c = chosen.get(b);
      if (!c) continue;
      if (map.get(b.name) !== c.name) continue;
      records.push({
        file, unit: u, from: b.name, to: c.name, kind: b.kind, score: c.score,
        evidence: c.evidence, alternatives: c.alternatives, source: 'semantic',
      });
    }
  }

  return { byUnit, records, skipped, chosen, fnNames };
}

function dictionaryKey(f, name) {
  if (f.kind === 'param') {
    if (f.callRole) return 'param:' + f.callRole;
    if (f.indexLike) return 'param:index';
    return null;
  }
  if (f.eventHandler) return 'handler:' + (f.eventName || 'event');
  if (f.storageKey) return f.kind + ':storage:' + f.storageKey;
  if (f.selector) return f.kind + ':selector:' + f.selector;
  if (f.kind === 'function' && f.fn && f.fn.returnTypes.has('boolean')) return 'predicate:' + name;
  return null;
}

// Cheap pre-check used by the pipeline to avoid parsing huge files for names.
export function semanticEligible(text, opts = {}) {
  const max = opts.semanticMaxSize ?? 1_500_000;
  if (text.length > max) return { ok: false, reason: `file exceeds semantic rename limit (${max} bytes)` };
  return { ok: true };
}
