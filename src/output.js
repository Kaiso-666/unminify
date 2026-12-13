// Output writer: restored tree + .unminify metadata. All paths are contained in outRoot.

import fs from 'node:fs/promises';
import path from 'node:path';

export function safeRel(rel) {
  const parts = String(rel).split(/[\\/]+/).filter((p) => p && p !== '.');
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else out.push(p); }
  return out.join('/') || 'unnamed';
}

export async function writeFileIn(root, rel, content) {
  const target = path.join(root, safeRel(rel));
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = target + '.unminify-tmp';
  await fs.writeFile(tmp, content);
  await fs.rename(tmp, target); // atomic: a crash cannot leave a half-written file
  return target;
}

export async function writeJson(root, rel, value) {
  return writeFileIn(root, rel, JSON.stringify(value, null, 2) + '\n');
}

export function buildManifest(ctx) {
  return {
    tool: 'unminify',
    version: ctx.version,
    generatedAt: new Date().toISOString(),
    target: ctx.target,
    output: ctx.outRoot,
    model: ctx.model,
    backend: ctx.backend,
    dependencyPolicy: ctx.policy,
    options: ctx.options,
    totals: ctx.totals,
    files: ctx.files.map((f) => ({
      original: { path: f.rel, size: f.size, sha256: f.hash, language: f.lang, state: f.state },
      restored: f.out ? { path: f.out } : null,
      status: f.status,
      recoveredFrom: f.recoveredFrom || null,
      transforms: f.actions,
      validation: f.validation,
      confidence: f.renames && f.renames.length ? summarizeConfidence(f.renames) : null,
    })),
    notes: [
      'Renamed identifiers are inferred, not recovered. See confidence.json for evidence.',
      'Source files were never executed and originals were not modified.',
      'Inputs are untrusted data; model output only produces validated rename maps.',
    ],
  };
}

function summarizeConfidence(renames) {
  const c = { high: 0, medium: 0, low: 0 };
  for (const r of renames) c[r.class] = (c[r.class] || 0) + 1;
  return c;
}

export function buildSymbols(ctx) {
  const files = {};
  for (const f of ctx.files) {
    if (!f.symbols) continue;
    files[f.rel] = {
      inferredRenames: f.renames.map((r) => ({ from: r.from, to: r.to, kind: r.kind, confidence: r.score, class: r.class, evidence: r.evidence })),
      programBindings: f.symbols.program || [],
      imports: f.symbols.imports || [],
      exports: f.symbols.exports || [],
    };
  }
  return { version: ctx.version, files };
}

export function buildDependencies(ctx) {
  return {
    policy: ctx.policy,
    files: ctx.depsByFile,
    unresolved: ctx.depsUnresolved,
    denied: ctx.depsDenied,
    external: ctx.depsExternal,
  };
}

export function buildNames(ctx) {
  const files = {};
  for (const f of ctx.files) {
    const applied = f.renames || [];
    const skipped = f.semanticSkipped || [];
    if (!applied.length && !skipped.length) continue;
    files[f.rel] = {
      applied: applied.map((r) => ({
        from: r.from, to: r.to, kind: r.kind, score: r.score, class: r.class,
        source: r.source || 'semantic', evidence: r.evidence,
        alternatives: (r.alternatives || []).map((a) => ({ name: a.name, score: a.score, evidence: a.evidence })),
      })),
      skipped: skipped.slice(0, 200),
    };
  }
  return {
    method: 'static evidence: AST usage + API roles + type shape; every applied name passed the structural validator',
    files,
  };
}

export function buildConfidence(ctx) {
  const out = {};
  for (const f of ctx.files) {
    if (!f.renames || !f.renames.length) continue;
    out[f.rel] = f.renames.map((r) => ({ from: r.from, to: r.to, kind: r.kind, score: r.score, class: r.class, evidence: r.evidence }));
  }
  return { method: 'static-evidence + validator; model self-report is ignored', files: out };
}

export function buildReport(ctx) {
  const t = ctx.totals;
  const L = [];
  L.push(`# Restoration report`, '');
  L.push(`- Target: \`${ctx.target}\``);
  L.push(`- Output: \`${ctx.outRoot}\``);
  L.push(`- Generated: ${new Date().toISOString()}`);
  L.push(`- Model: ${ctx.model || 'none'} (${ctx.backend || 'static only'})`);
  L.push(`- Dependency policy: ${ctx.policy}`);
  L.push(`- Elapsed: ${t.ms} ms`, '');

  L.push(`## Measured results`, '');
  L.push('| metric | value |', '| --- | --- |');
  L.push(`| files discovered | ${t.files} |`);
  L.push(`| files written | ${t.written} |`);
  L.push(`| duplicates skipped | ${t.duplicates} |`);
  L.push(`| source-map recoveries | ${t.recovered} |`);
  L.push(`| AI-renamed identifiers | ${t.renames} |`);
  L.push(`| renames rejected by static checks | ${t.renamesRejected} |`);
  L.push(`| validator failures | ${t.validationFailures} |`);
  L.push(`| unresolved dependencies | ${t.unresolved} |`);
  L.push(`| denied dependencies | ${t.denied} |`);
  L.push(`| peak RSS | ${(t.peakRss / 1048576).toFixed(0)} MB |`, '');

  L.push(`## Files`, '');
  L.push('| file | status | renames | validator |', '| --- | --- | --- | --- |');
  for (const f of ctx.files) {
    const val = f.validation ? (f.validation.ok ? 'ok' + (f.validation.method ? ` (${f.validation.method})` : '') : 'FAILED: ' + f.validation.reason) : '-';
    L.push(`| \`${f.rel}\` | ${f.status} | ${f.renames.length} | ${val} |`);
  }
  L.push('');

  const review = ctx.files.filter((f) => !['restored', 'recovered', 'formatted', 'ok'].includes(f.status));
  L.push(`## Files requiring review`, '');
  if (!review.length) L.push('None.');
  for (const f of review) L.push(`- \`${f.rel}\` — status: **${f.status}**${f.note ? ' — ' + f.note : ''}`);
  L.push('');

  L.push(`## Validation`, '');
  L.push(`Every renamed unit was re-parsed and compared against a binding-normalised AST fingerprint;`);
  L.push(`any structural drift would have discarded the rename. No source file was executed.`);
  L.push('');
  L.push(`## Uncertainties`, '');
  const low = ctx.files.flatMap((f) => f.renames.filter((r) => r.class === 'low').map((r) => ({ file: f.rel, ...r })));
  if (!low.length) L.push('No low-confidence inferences were applied.');
  for (const r of low.slice(0, 50)) L.push(`- \`${r.file}\`: \`${r.from}\` → \`${r.to}\` (low, evidence: ${r.evidence.join(', ') || 'none'})`);
  if (ctx.depsUnresolved.length) {
    L.push('', `### Unresolved dependencies`, '');
    for (const d of ctx.depsUnresolved.slice(0, 50)) L.push(`- \`${d.from}\` → \`${d.spec}\` (${d.reason})`);
  }
  if (ctx.depsDenied.length) {
    L.push('', `### Access denied`, '');
    for (const d of ctx.depsDenied.slice(0, 50)) L.push(`- \`${d.from}\` → \`${d.spec}\` (${d.reason})`);
  }
  return L.join('\n') + '\n';
}

export function buildUnminifyMd(ctx) {
  const L = [];
  L.push(`# UNMINIFY — agent briefing`, '');
  L.push(`This directory was produced by \`unminify ${ctx.version}\` from \`${ctx.target}\`.`);
  L.push(`Read this before editing.`, '');
  L.push(`## What is verified`, '');
  L.push(`- File contents are syntactically valid where \`validation.ok\` is true in \`.unminify/manifest.json\`.`);
  L.push(`- No input file was executed; originals were not modified.`);
  L.push(`- Every applied rename passed a binding-normalised AST comparison against the pre-rename AST.`);
  L.push(`- Source-map recoveries (\`status: recovered\`) come from embedded \`sourcesContent\`, not from a model.`, '');
  L.push(`## What is inferred`, '');
  L.push(`- Identifier names marked \`inferredRenames\` in \`.unminify/symbols.json\` are guesses with an evidence score.`);
  L.push(`- Confidence: high = multiple references + structural support; medium = partial evidence; low = speculative.`);
  L.push(`- Comments were not generated. Control flow was not rewritten.`, '');
  L.push(`## Where to look`, '');
  L.push(`- \`.unminify/manifest.json\` — per-file provenance, hashes, transforms, validation.`);
  L.push(`- \`.unminify/dependencies.json\` — resolved, unresolved, denied and external imports.`);
  L.push(`- \`.unminify/confidence.json\` — rename scores with evidence.`);
  L.push(`- \`.unminify/restoration-report.md\` — measured run results.`);
  L.push(`- \`.unminify/audit.log\` — every file read/written and every model call.`, '');
  if (ctx.depsUnresolved.length) {
    L.push(`## Known gaps`, '');
    for (const d of ctx.depsUnresolved.slice(0, 20)) L.push(`- \`${d.from}\` imports \`${d.spec}\`, which was not found in scope.`);
    L.push('');
  }
  return L.join('\n') + '\n';
}
