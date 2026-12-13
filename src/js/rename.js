// Binding-exact rename: proposals -> AST-checked edits. Rejects anything that could change
// meaning (reserved words, collisions, shadowing, API-locked exports).

import { analyze, isReserved } from './scope.js';

const NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const chain = (s) => {
  const out = [];
  for (let x = s; x; x = x.parent) out.push(x);
  return out;
};

// true when one scope is visible from the other
const related = (a, b) => chain(a).includes(b) || chain(b).includes(a);

export function applyRenames(src, ast, proposals, opts = {}) {
  const info = analyze(ast);
  const { bindings, locked, parent, bindingOf, bindingIds, scopeOf } = info;
  const get = (name) => (proposals instanceof Map ? proposals.get(name) : proposals[name]);

  const applied = [];
  const rejected = [];
  const accepted = [];
  const claimByScope = new Map();

  for (const b of bindings) {
    const nn = get(b.name);
    if (!nn || nn === b.name) continue;
    const reject = (reason) => rejected.push({ from: b.name, to: nn, kind: b.kind, reason });

    if (!NAME_RE.test(nn) || isReserved(nn) || nn.length > 64) { reject('invalid-identifier'); continue; }
    if (b.name === 'arguments' || b.name === 'eval') { reject('protected-binding'); continue; }
    if (b.scope.kind === 'program' && (locked.has(b.name) || (opts.locked && opts.locked.has(b.name))) && !opts.renameExports) { reject('api-locked'); continue; }
    if (b.scope.kind === 'program' && opts.programRename === false) { reject('program-scope-split-mode'); continue; }

    const clash = b.scope.names.get(nn);
    if (clash && clash !== b) { reject('scope-collision'); continue; }
    const claim = claimByScope.get(b.scope);
    if (claim && claim.get(nn) && claim.get(nn) !== b) { reject('rename-collision'); continue; }

    // no accepted rename may collide with a name visible from this scope
    let conflict = false;
    for (const a of accepted) {
      if (a.nn !== nn) continue;
      if (related(a.b.scope, b.scope)) { conflict = true; break; }
    }
    if (conflict) { reject('rename-collision'); continue; }

    // the new name must not already denote something else that is visible here
    for (const n of info.nodes) {
      if (n.type !== 'Identifier' || n.name !== nn) continue;
      const owner = bindingOf.get(n);
      if (owner === b) continue;
      const s = scopeOf.get(n) || info.scopeOf.get(parent.get(n)) || info.root;
      if (!related(s, b.scope)) continue;
      if (owner || !bindingIds.has(n)) { conflict = true; break; }
    }
    if (conflict) { reject('shadowing'); continue; }

    accepted.push({ b, nn });
    if (!claimByScope.has(b.scope)) claimByScope.set(b.scope, new Map());
    claimByScope.get(b.scope).set(nn, b);
  }

  // build edits only for accepted renames
  const edits = new Map();
  const okList = [];
  for (const { b, nn } of accepted) {
    let ok = true;
    const local = new Map();
    for (const id of [...b.ids, ...b.refs]) {
      const p = parent.get(id);
      const text = rewrite(id, p, nn, src);
      if (text === null) { ok = false; break; }
      const prev = edits.get(id.start);
      const prio = p && ((p.type === 'Property' && p.shorthand) || p.type === 'ImportSpecifier' || p.type === 'ExportSpecifier') ? 2 : 1;
      if (!prev || prio > prev.prio) {
        if (prev && prev.e !== id.end) { ok = false; break; }
        const collapse = p && p.type === 'ImportSpecifier' && text === nn && p.imported.start < id.start && src.slice(p.imported.start, p.imported.end) === nn;
        const e = { s: collapse ? p.imported.start : id.start, e: id.end, text, prio };
        edits.set(id.start, e);
        local.set(id.start, e);
      }
    }
    if (!ok) {
      for (const k of local.keys()) edits.delete(k);
      rejected.push({ from: b.name, to: nn, kind: b.kind, reason: 'edit-conflict' });
      continue;
    }
    okList.push({ from: b.name, to: nn, kind: b.kind });
  }

  const list = [...edits.values()].sort((a, b2) => b2.s - a.s);
  let out = src;
  for (const e of list) out = out.slice(0, e.s) + e.text + out.slice(e.e);
  return { code: out, applied: okList, rejected, changed: list.length > 0 };
}

function rewrite(id, p, nn, src) {
  if (!p) return nn;
  if (p.type === 'Property' && p.shorthand && p.value === id) {
    return `${src.slice(p.key.start, p.key.end)}: ${nn}`; // keep the key, rename the value
  }
  if (p.type === 'ImportSpecifier' && p.local === id) {
    const hasAlias = /^\s*as\b/.test(src.slice(p.imported.end, p.local.start));
    const imp = src.slice(p.imported.start, p.imported.end);
    if (hasAlias && imp !== nn) return nn;       // keep external name, rename local
    if (imp === nn) return nn;                    // collapse `x as x`
    return `${imp} as ${nn}`;
  }
  if (p.type === 'ExportSpecifier' && p.local === id) {
    const hasAlias = p.exported && /^\s*as\b/.test(src.slice(id.end, p.exported.start));
    if (hasAlias) return nn;
    return `${nn} as ${src.slice(id.start, id.end)}`; // public name stays
  }
  if (p.type === 'LabeledStatement' || p.type === 'BreakStatement' || p.type === 'ContinueStatement') return null;
  if (p.type === 'MetaProperty') return null;
  return nn;
}

export function applyEdits(src, edits) {
  let out = src;
  for (const e of [...edits].sort((a, b) => b.s - a.s)) out = out.slice(0, e.s) + e.text + out.slice(e.e);
  return out;
}
