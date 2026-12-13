// Dependency extraction + permission-aware resolution. Containment is enforced here, in the
// filesystem layer, not by prompt text.

import fs from 'node:fs/promises';
import path from 'node:path';
import { inside } from './scan.js';

const EXTS = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '/index.js', '/index.ts', '/index.json'];

export function extractDeps(ast) {
  const out = [];
  const seen = new Set();
  const push = (spec, kind, node) => {
    if (typeof spec !== 'string' || seen.has(spec + '|' + kind)) return;
    seen.add(spec + '|' + kind);
    out.push({ spec, kind, offset: node && node.start });
  };

  const walk = (n) => {
    if (!n || typeof n.type !== 'string') return;
    switch (n.type) {
      case 'ImportDeclaration':
        push(n.source && n.source.value, 'import', n);
        break;
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
        if (n.source) push(n.source.value, 'reexport', n);
        break;
      case 'ImportExpression':
        if (n.source && n.source.type === 'Literal') push(n.source.value, 'dynamic-import', n);
        break;
      case 'CallExpression':
        if (n.callee && n.callee.type === 'Identifier' && n.callee.name === 'require' && n.arguments[0] && n.arguments[0].type === 'Literal') {
          push(n.arguments[0].value, 'require', n);
        }
        break;
    }
    for (const k of Object.keys(n)) {
      if (k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      const v = n[k];
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) { for (const c of v) walk(c); }
      else if (typeof v.type === 'string') walk(v);
    }
  };
  walk(ast);
  return out;
}

export async function resolveDeps({ fileAbs, root, allowedDirs = [], policy = 'ask', ask = async () => false, deps }) {
  const resolved = [];
  const unresolved = [];
  const denied = [];
  const external = [];

  for (const d of deps) {
    const spec = d.spec;
    if (!spec) continue;
    if (!/^\.{0,2}\//.test(spec) && !path.isAbsolute(spec)) { external.push({ ...d }); continue; }

    const base = path.resolve(path.dirname(fileAbs), spec);
    let hit = null;
    for (const ext of EXTS) {
      const cand = base + ext;
      try {
        const real = await fs.realpath(cand);
        const st = await fs.stat(real);
        if (st.isFile()) { hit = real; break; }
      } catch { /* keep trying */ }
    }
    if (!hit) { unresolved.push({ ...d, reason: 'not-found' }); continue; }

    const inRoot = inside(hit, root);
    const inAllowed = allowedDirs.some((dir) => inside(hit, dir));
    let ok = inRoot;
    if (!ok && policy === 'allow') ok = inAllowed;
    if (!ok && policy === 'ask' && inAllowed) ok = await ask({ spec, path: hit });

    if (!ok) {
      denied.push({ ...d, reason: policy === 'deny' ? 'policy-deny' : inAllowed ? 'permission-denied' : 'outside-scope', path: hit });
      continue;
    }
    resolved.push({ ...d, path: hit, rel: path.relative(root, hit) });
  }
  return { resolved, unresolved, denied, external };
}
