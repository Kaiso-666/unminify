// Pipeline: scan -> recover -> static analysis -> (optional) model naming -> validate -> emit.

import fs from 'node:fs/promises';
import path from 'node:path';
import { scan, inside } from '../scan.js';
import { SUPPORTED } from '../detect.js';
import { lex } from '../js/lexer.js';
import { splitUnits } from '../js/units.js';
import { parseJs } from '../js/parse.js';
import { analyze } from '../js/scope.js';
import { applyRenames } from '../js/rename.js';
import { reindent } from '../js/reindent.js';
import { validateRenamed, validateSource } from '../js/validate.js';
import { findSourceMap, recoverSources } from '../sourcemap.js';
import { extractDeps, resolveDeps } from '../deps.js';
import { createBackend } from '../ai/backend.js';
import { semanticRenames, semanticEligible } from '../naming/engine.js';
import { writeFileIn, writeJson, safeRel, buildManifest, buildSymbols, buildDependencies, buildConfidence, buildNames, buildReport, buildUnminifyMd } from '../output.js';

const VERSION = '0.2.0';
const MAX_UNIT_MERGE = 12;

export async function run(opts) {
  const t0 = Date.now();
  const log = opts.log;
  const cfg = opts.cfg;
  const policy = opts.policy || 'ask';
  const sc = await scan(opts.target, { output: opts.output });

  const outRoot = path.resolve(opts.output || path.join(process.cwd(), 'restored'));
  if (outRoot === sc.root && !opts.force) {
    log.error('output directory equals the input root; refusing to overwrite originals (use --force)');
    throw new Error('refusing to write over input');
  }
  if (inside(outRoot, sc.root) && !inside(sc.root, outRoot)) {
    // output inside input is fine (scanner skips it), output containing input is not
  }
  if (sc.root !== outRoot && !inside(outRoot, sc.root) && inside(sc.root, outRoot)) {
    log.warn(`output directory contains the input; refusing to write into ${outRoot}`);
    throw new Error('output directory would contain the input tree');
  }

  const metaDir = path.join(outRoot, '.unminify');
  const statePath = path.join(metaDir, 'state.json');
  const auditPath = path.join(metaDir, 'audit.log');
  const audit = async (entry) => {
    if (opts.dryRun) return;
    await fs.mkdir(metaDir, { recursive: true });
    await fs.appendFile(auditPath, JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n');
  };

  const backend = await createBackend({ model: opts.model, cfg, log, signal: opts.signal });
  const state = opts.resume && !opts.force ? await loadState(statePath) : {};

  log.info(`scan: ${sc.stats.files} files, ${sc.stats.bytes} bytes, root ${sc.root}`);
  if (opts.model) log.info(`model: ${opts.model} (${backend ? backend.kind : 'unavailable/static'})`);

  const ctxFiles = [];
  const depsByFile = {};
  const depAgg = { resolved: [], unresolved: [], denied: [], external: [] };
  const dictionary = {};
  const semanticDict = new Map();
  let renamesTotal = 0;
  let renamesRejected = 0;
  let validationFailures = 0;
  let written = 0;
  let recoveredTotal = 0;

  for (const f of sc.files) {
    if (f.dupOf) {
      ctxFiles.push({ ...f, status: 'duplicate', out: null, actions: ['skipped-duplicate'], renames: [], validation: null, note: `identical to ${f.dupOf}` });
      continue;
    }
    if (!SUPPORTED.has(f.lang)) {
      ctxFiles.push({ ...f, status: 'copied', out: f.rel, actions: ['copy'], renames: [], validation: null, note: `no parser for ${f.lang}` });
      if (!opts.dryRun) { await writeFileIn(outRoot, f.rel, await fs.readFile(f.abs)); written++; }
      await audit({ op: 'write', path: f.rel, reason: 'unsupported-language-copy' });
      continue;
    }

    const prev = state[f.rel];
    if (prev && prev.hash === f.hash && !opts.force) {
      try {
        await fs.access(path.join(outRoot, safeRel(prev.out)));
        ctxFiles.push({ ...f, status: prev.status || 'ok', out: prev.out, actions: ['resumed'], renames: prev.renames || [], validation: prev.validation || null, symbols: prev.symbols, note: 'resumed from state' });
        continue;
      } catch { /* output missing: reprocess */ }
    }

    const rec = await processFile(f, { sc, outRoot, backend, opts, log, policy, dictionary, semanticDict, audit });
    written += rec.written ? 1 : 0;
    renamesTotal += rec.renames.length;
    renamesRejected += rec.rejected || 0;
    if (rec.validation && !rec.validation.ok) validationFailures++;
    if (rec.recoveredFrom) recoveredTotal += rec.recoveredFrom.count;
    ctxFiles.push(rec);

    if (rec.deps && rec.deps.length) {
      const r = await resolveDeps({
        fileAbs: f.abs, root: sc.root,
        allowedDirs: opts.allowDirs || [],
        policy,
        ask: opts.confirm || (async () => false),
        deps: rec.deps,
      });
      depsByFile[f.rel] = { resolved: r.resolved.map((d) => ({ spec: d.spec, kind: d.kind, path: d.rel })), unresolved: r.unresolved.map((d) => ({ spec: d.spec, kind: d.kind, reason: d.reason })), denied: r.denied.map((d) => ({ spec: d.spec, kind: d.kind, reason: d.reason })), external: r.external.map((d) => ({ spec: d.spec, kind: d.kind })) };
      depAgg.resolved.push(...r.resolved.map((d) => ({ from: f.rel, spec: d.spec, path: d.rel })));
      depAgg.unresolved.push(...r.unresolved.map((d) => ({ from: f.rel, spec: d.spec, reason: d.reason })));
      depAgg.denied.push(...r.denied.map((d) => ({ from: f.rel, spec: d.spec, reason: d.reason })));
      depAgg.external.push(...r.external.map((d) => ({ from: f.rel, spec: d.spec })));
    }

    if (!opts.dryRun) {
      state[f.rel] = { hash: f.hash, out: rec.out, status: rec.status, renames: rec.renames, validation: rec.validation, symbols: rec.symbols };
      await writeJson(outRoot, '.unminify/state.json', state);
    }
  }

  const totals = {
    files: sc.stats.files,
    written,
    duplicates: ctxFiles.filter((f) => f.status === 'duplicate').length,
    recovered: recoveredTotal,
    renames: renamesTotal,
    renamesRejected,
    validationFailures,
    unresolved: depAgg.unresolved.length,
    denied: depAgg.denied.length,
    ms: Date.now() - t0,
    peakRss: process.resourceUsage().maxRSS * 1024,
    bytes: sc.stats.bytes,
  };

  const ctx = {
    version: VERSION, target: sc.target, outRoot,
    model: opts.model || null,
    backend: backend ? backend.kind : 'static',
    policy,
    options: { rename: opts.rename || 'auto', allNames: !!opts.allNames, minConfidence: opts.minConfidence ?? 0.3, jobs: opts.jobs ?? 1, resume: !!opts.resume, sourcemap: !opts.noSourcemap, chunkChars: opts.chunkChars ?? 4000, renameExports: !!opts.renameExports },
    totals,
    files: ctxFiles,
    depsByFile,
    depsUnresolved: depAgg.unresolved,
    depsDenied: depAgg.denied,
    depsExternal: depAgg.external,
    scanStats: sc.stats,
    skipped: sc.skipped,
  };

  if (!opts.dryRun) {
    await fs.mkdir(metaDir, { recursive: true });
    await writeJson(outRoot, '.unminify/manifest.json', buildManifest(ctx));
    await writeJson(outRoot, '.unminify/symbols.json', buildSymbols(ctx));
    await writeJson(outRoot, '.unminify/dependencies.json', buildDependencies(ctx));
    await writeJson(outRoot, '.unminify/confidence.json', buildConfidence(ctx));
    await writeJson(outRoot, '.unminify/names.json', buildNames(ctx));
    await writeFileIn(outRoot, '.unminify/restoration-report.md', buildReport(ctx));
    await writeFileIn(outRoot, 'UNMINIFY.md', buildUnminifyMd(ctx));
    await audit({ op: 'meta', files: ctxFiles.length, totals });
  }

  return { ctx, totals, scan: sc, backend };
}

async function loadState(p) {
  try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return {}; }
}

async function processFile(f, env) {
  const { sc, outRoot, backend, opts, log, policy, dictionary, semanticDict, audit } = env;
  const text = await fs.readFile(f.abs, 'utf8');
  await audit({ op: 'read', path: f.rel, size: f.size });

  const base = { ...f, actions: [], renames: [], rejected: 0, validation: null, symbols: null, out: f.rel, written: false };

  const isJs = f.lang === 'javascript';
  if (!isJs) {
    if (!opts.dryRun) { await writeFileIn(outRoot, f.rel, text); base.written = true; }
    base.actions.push('copy');
    base.status = 'copied';
    base.note = `parser for ${f.lang} not implemented`;
    return base;
  }

  // 1) source maps first: embedded originals beat any inference
  if (!opts.noSourcemap) {
    const sm = await findSourceMap(f.abs, text, sc.root);
    if (sm && sm.map) {
      const rec = recoverSources(sm.map);
      if (rec.recovered.length) {
        const dir = path.dirname(f.rel);
        let count = 0;
        const writtenNames = [];
        for (const s of rec.recovered) {
          const rel = safeRel(path.posix.join(dir === '.' ? '' : dir, s.name));
          const v = validateSource(s.content);
          if (!opts.dryRun) await writeFileIn(outRoot, rel, s.content);
          await audit({ op: 'write', path: rel, reason: 'sourcemap-recovery', map: sm.mapPath || 'inline' });
          count++;
          writtenNames.push(rel);
          if (!v.ok) base.actions.push(`recovered-invalid:${rel}`);
        }
        base.status = 'recovered';
        base.out = f.rel + '/*';
        base.written = !opts.dryRun;
        base.recoveredFrom = { kind: sm.kind, map: sm.mapPath || 'inline', count, missing: rec.missing, files: writtenNames.slice(0, 200) };
        base.actions.push(`sourcemap:${sm.kind}`, `recovered:${count}`);
        if (rec.missing) base.note = `${rec.missing}/${rec.total} map sources had no embedded content`;
        base.deps = [];
        return base;
      }
    }
  }

  // 2) static structure
  const tokens = lex(text);
  const units = splitUnits(tokens, text.length);
  base.actions.push(`split:${units.length}`);

  // static-only fast path: no model means no rename map, so no AST is needed on big files
  const WHOLE_LIMIT_STATIC = 1_000_000;
  if (!backend && text.length > WHOLE_LIMIT_STATIC) {
    base.deps = tokenDeps(tokens);
    base.actions.push('static-fast-path');
    base.symbols = { program: [], imports: [], exports: [] };
    const out = reindent(text, tokens, { indent: opts.indent ?? 2 });
    base.validation = { ok: true, method: 'reindent-token-preserving' };
    base.status = 'formatted';
    if (!opts.dryRun) { await writeFileIn(outRoot, f.rel, out); base.written = true; await audit({ op: 'write', path: f.rel, reason: 'static-reindent' }); }
    return base;
  }

  // small files: one whole-file AST gives true scope + export locks; large files stay unit-split
  const WHOLE_LIMIT = opts.wholeFileLimit ?? 1_000_000;
  let parsed = [];
  let whole = false;
  if (text.length <= WHOLE_LIMIT) {
    const pAll = parseJs(text);
    if (!pAll.error) {
      parsed = [{ s: 0, e: text.length, ast: pAll.ast, text, from: 0, to: units.length - 1 }];
      whole = true;
      base.actions.push('ast:whole-file');
    }
  }
  let i = 0;
  while (!whole && i < units.length) {
    let done = null;
    const limit = Math.min(units.length, i + MAX_UNIT_MERGE);
    for (let j = i; j < limit; j++) {
      const slice = text.slice(units[i].s, units[j].e);
      const p = parseJs(slice);
      if (!p.error) {
        done = { s: units[i].s, e: units[j].e, ast: p.ast, text: slice, from: i, to: j };
        break;
      }
    }
    if (done) { parsed.push(done); i = done.to + 1; }
    else { parsed.push({ s: units[i].s, e: units[i].e, error: true, text: text.slice(units[i].s, units[i].e) }); i++; }
  }
  const bad = parsed.filter((u) => u.error).length;
  const tokenLocks = exportLockedFromTokens(tokens);
  base.actions.push(`file-locks:${tokenLocks.size}`);
  if (bad) base.actions.push(`unparsed-units:${bad}`);

  // facts from parsed units
  const facts = collectFacts(parsed);
  base.symbols = facts.symbols;
  base.deps = facts.deps;

  // 3) naming: semantic engine (offline) and/or a model on top of it
  const renameMode = opts.rename || 'auto';
  const wantSemantic = renameMode === 'auto' || renameMode === 'semantic';
  const wantModel = !!backend && (renameMode === 'auto' || renameMode === 'llm');
  let sem = null;
  if (wantSemantic) {
    const elig = semanticEligible(text, opts);
    if (!elig.ok) base.actions.push('semantic-skipped:size');
    else {
      sem = semanticRenames({
        file: f.rel, parsed, dictionary: semanticDict,
        opts: { programRename: whole, minScore: opts.minConfidence ?? 0.3, allNames: !!opts.allNames },
      });
      base.actions.push(`semantic-names:${sem.records.length}`);
      base.semanticSkipped = sem.skipped;
    }
  }

  const semRecs = new Map();
  for (const r of (sem && sem.records) || []) semRecs.set(r.unit + '\u0000' + r.from, r);

  const applyUnit = (u, proposals, source, modelKeys) => {
    const count = proposals instanceof Map ? proposals.size : proposals ? Object.keys(proposals).length : 0;
    if (!count) return;
    const r = applyRenames(u.text, u.ast, proposals, { renameExports: opts.renameExports, locked: tokenLocks, programRename: whole });
    base.rejected += r.rejected.length;
    if (!r.changed) { u.final = u.text; return; }
    const v = validateRenamed(u.ast, r.code);
    if (!v.ok) {
      base.actions.push(`rejected-unit:${v.reason}`);
      u.final = u.text;
      return;
    }
    u.final = r.code;
    for (const a of r.applied) {
      const fromModel = modelKeys ? modelKeys.has(a.from) : source === 'llm';
      const sr = !fromModel ? semRecs.get(u + '\u0000' + a.from) : null;
      if (sr) {
        const score = Math.min(0.95, Math.round((sr.score + 0.05) * 100) / 100);
        base.renames.push({
          from: a.from, to: a.to, kind: a.kind, score,
          class: score >= 0.75 ? 'high' : score >= 0.5 ? 'medium' : 'low',
          evidence: [...sr.evidence, 'validator=pass'], alternatives: sr.alternatives, source: 'semantic',
        });
      } else {
        const b = u.bindings && u.bindings.get(a.from);
        const score = scoreRename(b, a);
        const ev = [`kind=${a.kind}`, `refs=${b ? b.refs : 0}`, 'validator=pass'];
        if (b && b.hint) ev.push(`literal=${b.hint}`);
        base.renames.push({ from: a.from, to: a.to, kind: a.kind, score, class: score >= 0.75 ? 'high' : score >= 0.5 ? 'medium' : 'low', evidence: ev, source });
      }
      dictionary[a.to] = a.kind;
    }
  };

  if (wantModel) {
    const groups = groupUnits(parsed, opts.chunkChars ?? 4000);
    for (const g of groups) {
      const syms = [];
      const seen = new Set();
      // In auto mode the semantic engine speaks first: the model is asked only
      // about bindings it left unnamed. `--rename llm` or --llm-override reverses that.
      const gapsOnly = !opts.llmOverride && renameMode === 'auto';
      for (const u of g) {
        if (u.error) continue;
        for (const s of u.symbols) {
          if (seen.has(s.name)) continue;
          if (!whole && s.program) continue; // split mode never renames program-scope bindings
          const hint = sem && sem.byUnit.get(u) && sem.byUnit.get(u).get(s.name);
          if (hint && gapsOnly) continue;
          seen.add(s.name);
          syms.push(hint ? { ...s, hint } : s);
        }
      }
      if (!syms.length) {
        // semantic already named everything in this group: apply it, do not call the model
        for (const u of g) if (!u.error) applyUnit(u, sem && sem.byUnit.get(u), 'semantic');
        continue;
      }
      let res;
      try {
        res = await backend.suggest({
          file: f.rel,
          symbols: syms.slice(0, 120),
          code: text.slice(g[0].s, g[g.length - 1].e).slice(0, (opts.chunkChars ?? 4000) * 2),
          context: neighbourContext(text, g),
          dictionary,
        });
        await audit({ op: 'model', file: f.rel, symbols: syms.length, proposed: Object.keys(res.renames || {}).length });
      } catch (e) {
        log.warn(`model call failed on ${f.rel}: ${e.message}`);
        for (const u of g) if (!u.error) applyUnit(u, sem && sem.byUnit.get(u), 'semantic');
        continue;
      }
      const proposals = res.renames || {};
      const modelKeys = new Set(Object.keys(proposals));
      for (const u of g) {
        if (u.error) continue;
        // model overrides semantic where it speaks; semantic fills the gaps
        const base = sem && sem.byUnit.get(u) ? Object.fromEntries(sem.byUnit.get(u)) : {};
        const merged = { ...base, ...proposals };
        if (Object.keys(merged).length) applyUnit(u, merged, modelKeys.size ? 'llm' : 'semantic', modelKeys);
      }
    }
  } else if (sem) {
    for (const u of parsed) {
      if (u.error) continue;
      applyUnit(u, sem.byUnit.get(u), 'semantic');
    }
  }

  // 4) assemble + reindent + validate
  let body = '';
  let cursor = 0;
  for (const u of parsed) {
    body += text.slice(cursor, u.s);
    body += u.final !== undefined ? u.final : text.slice(u.s, u.e);
    cursor = u.e;
  }
  body += text.slice(cursor);

  const tokensForFinal = body === text ? tokens : lex(body);
  const final = reindent(body, tokensForFinal, { indent: opts.indent ?? 2 });

  // validate: full parse for normal files; sampled units for large ones (whole-file AST would
  // cost more memory than the 6 GB target allows)
  let v;
  if (final.length <= 1_500_000) {
    v = validateSource(final);
  } else {
    const step = Math.max(1, Math.floor(parsed.length / 64));
    let bad2 = 0;
    let firstErr = null;
    for (let k = 0; k < parsed.length; k += step) {
      const u = parsed[k];
      const piece = u.final !== undefined ? u.final : text.slice(u.s, u.e);
      const pr = parseJs(piece);
      if (pr.error) { bad2++; firstErr = firstErr || pr.error.message; }
    }
    v = bad2 ? { ok: false, reason: 'syntax', detail: `${bad2} sampled units failed: ${firstErr}` } : { ok: true, method: 'sampled-units' };
  }
  if (!v.ok) {
    base.actions.push(`assembly-invalid:${v.reason}`);
    const fallback = reindent(text, tokens, { indent: opts.indent ?? 2 });
    const v2 = fallback.length <= 1_500_000 ? validateSource(fallback) : { ok: true, method: 'reindent-token-preserving' };
    base.validation = v2.ok ? { ok: true, fallback: true } : { ok: false, reason: v2.reason, detail: v2.detail };
    if (!v2.ok) {
      base.status = 'invalid';
      base.note = `input does not parse: ${v2.detail}`;
      base.written = false;
      if (!opts.dryRun) { await writeFileIn(outRoot, f.rel, text); base.written = true; base.actions.push('copied-unparsed'); }
      return base;
    }
    if (!opts.dryRun) { await writeFileIn(outRoot, f.rel, fallback); base.written = true; }
    base.status = 'formatted-only';
    await audit({ op: 'write', path: f.rel, reason: 'reindent-fallback' });
    return base;
  }

  base.validation = { ok: true };
  base.status = base.renames.length ? 'restored' : 'formatted';
  if (base.renames.length) base.actions.push(`renames:${base.renames.length}`);
  base.actions.push('reindent');
  if (!opts.dryRun) { await writeFileIn(outRoot, f.rel, final); base.written = true; await audit({ op: 'write', path: f.rel, renames: base.renames.length, validation: 'ok' }); }
  return base;
}

// File-level export lock scan from tokens: works even when the file is too big for one AST.
function exportLockedFromTokens(tokens) {
  const out = new Set();
  const isP = (t, v) => t && t.t === 'punc' && t.v === v;
  const isN = (t, v) => t && t.t === 'name' && t.v === v;
  for (let i = 0; i < tokens.length; i++) {
    if (!isN(tokens[i], 'export')) continue;
    let j = i + 1;
    while (tokens[j] && tokens[j].t === 'comment') j++;
    const nx = tokens[j];
    if (!nx) continue;
    if (isP(nx, '{')) {
      let depth = 0;
      for (; j < tokens.length; j++) {
        const tk = tokens[j];
        if (isP(tk, '{')) { depth++; continue; }
        if (isP(tk, '}')) { depth--; if (depth === 0) break; continue; }
        if (depth === 1 && tk.t === 'name') {
          const prev = tokens[j - 1];
          if (!(prev && prev.t === 'name' && prev.v === 'as')) out.add(tk.v);
        }
      }
      i = j;
    } else if (nx.t === 'name' && ['default', 'const', 'let', 'var', 'function', 'class', 'async'].includes(nx.v)) {
      let k = j;
      while (k < tokens.length && tokens[k].t === 'name' && ['default', 'async', 'function', 'class', 'const', 'let', 'var'].includes(tokens[k].v)) k++;
      if (tokens[k] && tokens[k].t === 'name') out.add(tokens[k].v);
    }
  }
  return out;
}

// Dependency scan straight from tokens (used when no AST is built on a big file).
function tokenDeps(tokens) {
  const out = [];
  const seen = new Set();
  const add = (spec, kind) => {
    if (!spec || seen.has(spec + '|' + kind)) return;
    seen.add(spec + '|' + kind);
    out.push({ spec, kind });
  };
  const next = (i) => {
    for (let k = i; k < tokens.length; k++) if (tokens[k].t !== 'comment') return tokens[k];
    return null;
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.t !== 'name') continue;
    if (t.v === 'from' || t.v === 'import') {
      const n = next(i + 1);
      if (n && n.t === 'str') add(unq(n.v), t.v === 'from' ? 'reexport' : 'import');
    } else if (t.v === 'require') {
      const a = next(i + 1);
      const b = a && next(tokens.indexOf(a) + 1);
      if (a && a.t === 'punc' && a.v === '(' && b && b.t === 'str') add(unq(b.v), 'require');
    }
  }
  return out;
}

const unq = (s) => s.replace(/^['"]|['"]$/g, '');

function neighbourContext(text, group) {
  const first = group[0].s;
  const head = text.slice(Math.max(0, first - 400), first);
  return head.trim().split('\n').slice(-6).join('\n');
}

function groupUnits(parsed, budget) {
  const groups = [];
  let cur = [];
  let size = 0;
  for (const u of parsed) {
    const len = u.e - u.s;
    if (cur.length && size + len > budget) { groups.push(cur); cur = []; size = 0; }
    cur.push(u); size += len;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

function collectFacts(parsed) {
  const program = [];
  const imports = [];
  const exports = [];
  const deps = [];
  const seenDep = new Set();
  for (const u of parsed) {
    if (u.error) continue;
    const info = analyze(u.ast);
    const bmap = new Map();
    for (const b of info.bindings) {
      const hint = literalHint(info, b);
      bmap.set(b.name, { name: b.name, kind: b.kind, refs: b.refs.length, hint, program: b.scope.kind === 'program' });
      if (b.scope.kind === 'program') {
        program.push({ name: b.name, kind: b.kind, refs: b.refs.length, apiLocked: info.locked.has(b.name) });
      }
    }
    u.bindings = bmap;
    u.symbols = [...bmap.values()];
    for (const d of extractDeps(u.ast)) {
      const key = d.spec + '|' + d.kind;
      if (!seenDep.has(key)) { seenDep.add(key); deps.push(d); }
    }
    for (const n of u.ast.body || []) {
      if (n.type === 'ImportDeclaration') imports.push({ source: n.source.value, specifiers: n.specifiers.map((s) => s.local && s.local.name).filter(Boolean) });
      if (n.type === 'ExportNamedDeclaration') exports.push({ kind: 'named', names: (n.specifiers || []).map((s) => (s.exported.type === 'Identifier' ? s.exported.name : s.exported.value)), source: n.source ? n.source.value : null });
      if (n.type === 'ExportDefaultDeclaration') exports.push({ kind: 'default' });
      if (n.type === 'ExportAllDeclaration') exports.push({ kind: 'all', source: n.source.value });
    }
  }
  return { symbols: { program: dedupe(program), imports: dedupeImports(imports), exports }, deps };
}

const dedupe = (arr) => {
  const seen = new Map();
  for (const a of arr) seen.set(a.name, a);
  return [...seen.values()];
};
const dedupeImports = (arr) => {
  const seen = new Map();
  for (const a of arr) seen.set(a.source + '|' + a.specifiers.join(','), a);
  return [...seen.values()];
};

function literalHint(info, b) {
  const id = b.ids[0];
  const p = info.parent.get(id);
  if (!p) return null;
  if (p.type === 'VariableDeclarator' && p.init && p.init.type === 'Literal' && typeof p.init.value === 'string') {
    return JSON.stringify(p.init.value.slice(0, 24));
  }
  if (p.type === 'VariableDeclarator' && p.init && p.init.type === 'ObjectExpression') return 'object';
  if (p.type === 'VariableDeclarator' && p.init && p.init.type === 'ArrayExpression') return 'array';
  if ((p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' || p.type === 'ArrowFunctionExpression') && p.params.includes(id)) {
    return `arity=${p.params.length}`;
  }
  return null;
}

function scoreRename(b, a) {
  let s = 0.4;
  const refs = b ? b.refs : 0;
  if (refs >= 1) s += 0.1;
  if (refs >= 3) s += 0.1;
  if (['param', 'function', 'class', 'import'].includes(a.kind)) s += 0.1;
  if (b && b.hint) s += 0.15;
  s += 0.05; // validator pass is evidence, not proof
  return Math.min(0.95, Math.round(s * 100) / 100);
}
