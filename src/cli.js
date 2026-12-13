// CLI: a normal Linux-ish utility. No interactive menus, measured output only.

import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { run } from './pipeline/run.js';
import { loadConfig, modelStatus, modelPath, downloadModel, inspectGguf } from './ai/models.js';
import { createBackend } from './ai/backend.js';
import { setupNaming } from './ai/autosetup.js';
import { fmtBytes, table, bold } from './util/log.js';
import { makeLog } from './util/log.js';

const VERSION = '0.2.0';

const HELP = `unminify ${VERSION} — dependency-aware source reconstruction with local models

USAGE
  unminify rename [target]      name the current dir (or target); default model, zero setup
  unminify <file|dir> [options] static + semantic pipeline
  unminify models <list|download|inspect|benchmark> [alias]
  unminify --report [--output DIR]

'unminify rename' starts the default model server on demand and downloads the
model once if it is missing (use --no-download or UNMINIFY_NO_DOWNLOAD=1 to stay
offline). Without a reachable model it falls back to offline semantic naming.

OPTIONS
  -o, --output DIR             output root (default ./restored)
  -m, --model ALIAS            model alias; rename defaults to auto (installed qwenx)
      --no-download            never fetch missing model weights
      --dependency-policy P    ask | allow | deny (default ask)
      --allow-dir DIR          extra directory allowed for dependency reads (repeatable)
  -j, --jobs N                 worker count (only 1 is memory-safe on this device)
      --resume                 skip files whose hash already succeeded
      --report                 print the restoration report path/content
      --dry-run                analyse, write nothing
      --force                  reprocess even if state matches; allow overwrite
      --no-sourcemap           ignore source maps
      --no-ai                  alias for --model none
      --rename MODE            auto | semantic | llm | off (default auto)
      --all-names              also rename identifiers that are not mangled
      --min-confidence N       minimum evidence score for a semantic name (default 0.3)
      --explain                print every name decision with its evidence
      --rename-exports         allow renaming exported bindings (breaks API names)
      --indent N               indent width for reindent (default 2)
      --chunk-chars N          target chunk size for model calls (default 4000)
      --llm-override           let the model override high-confidence semantic names
      --keep-server            leave llama-server running after the job
      --port N                 llama-server port (default 8099, first free)
      --json                   machine-readable summary
  -q, --quiet                  suppress info logs
  -h, --help
  -v, --version
`;

export function parseArgs(argv) {
  const opts = { indent: 2, chunkChars: 4000, allowDirs: [] };
  const pos = [];
  let reportOnly = false;
  let action = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const need = (name) => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${name}`);
      return v;
    };
    switch (a) {
      case '-h': case '--help': action = 'help'; break;
      case '-v': case '--version': action = 'version'; break;
      case '-o': case '--output': opts.output = need(a); break;
      case '-m': case '--model': opts.model = need(a); break;
      case '--dependency-policy': opts.policy = need(a); break;
      case '--allow-dir': opts.allowDirs.push(path.resolve(need(a))); break;
      case '-j': case '--jobs': opts.jobs = Number(need(a)); break;
      case '--resume': opts.resume = true; break;
      case '--report': opts.report = true; reportOnly = pos.length === 0; break;
      case '--dry-run': opts.dryRun = true; break;
      case '--force': opts.force = true; break;
      case '--no-sourcemap': opts.noSourcemap = true; break;
      case '--no-ai': opts.model = 'none'; break;
      case '--rename': opts.rename = need(a); break;
      case '--all-names': opts.allNames = true; break;
      case '--min-confidence': opts.minConfidence = Number(need(a)); break;
      case '--mirror': process.env.UNMINIFY_HF_MIRROR = need(a); break;
      case '--explain': opts.explain = true; break;
      case '--rename-exports': opts.renameExports = true; break;
      case '--indent': opts.indent = Number(need(a)); break;
      case '--chunk-chars': opts.chunkChars = Number(need(a)); break;
      case '--no-download': opts.noDownload = true; break;
      case '--keep-server': opts.keepServer = true; break;
      case '--port': opts.port = Number(need(a)); break;
      case '--llm-override': opts.llmOverride = true; break;
      case '--json': opts.json = true; break;
      case '-q': case '--quiet': opts.quiet = true; break;
      default:
        if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
        pos.push(a);
    }
  }
  return { opts, pos, reportOnly, action };
}

export async function main(argv) {
  const { opts, pos, reportOnly, action } = parseArgs(argv.slice(2));
  if (action === 'help' || argv.length <= 2) { process.stdout.write(HELP); return 0; }
  if (action === 'version') { process.stdout.write(`unminify ${VERSION}\n`); return 0; }

  const log = makeLog(opts);
  const cfg = await loadConfig();

  if (pos[0] === 'models') return await modelsCmd(pos.slice(1), { cfg, log, opts });

  // `unminify rename [target]` = naming run on the current directory by default.
  // Model is implicit: the configured default (qwenx), downloaded and served on demand.
  let namingCmd = false;
  if (pos[0] === 'rename') {
    pos.shift();
    namingCmd = true;
    if (!opts.rename) opts.rename = 'auto';
    if (!opts.output) opts.output = 'renamed';
  }
  if (!pos[0] && namingCmd) pos[0] = '.';

  if (reportOnly) {
    const dir = path.resolve(opts.output || 'restored');
    const p = path.join(dir, '.unminify/restoration-report.md');
    try { process.stdout.write(await fs.readFile(p, 'utf8')); return 0; }
    catch { log.error(`no report at ${p}`); return 1; }
  }

  const target = pos[0];
  if (!target) { process.stderr.write(HELP); return 2; }
  if (opts.policy && !['ask', 'allow', 'deny'].includes(opts.policy)) throw new Error(`invalid --dependency-policy ${opts.policy}`);
  if (opts.rename && !['auto', 'semantic', 'llm', 'off'].includes(opts.rename)) throw new Error(`invalid --rename ${opts.rename}`);
  if (opts.jobs && opts.jobs > 1) log.warn('--jobs > 1 is not memory-safe on this target; running sequentially');

  opts.confirm = await makeConfirmer(opts);
  opts.log = log;

  // Model setup: `rename` implies the default model. Missing weights are fetched
  // once; a missing runtime or download failure degrades to semantic naming.
  let served = null;
  const realModel = (m) => m && !['none', 'off', 'mock'].includes(m);
  if (namingCmd && opts.model === undefined && opts.rename !== 'off' && opts.rename !== 'semantic') opts.model = 'auto';
  if ((opts.model === 'auto' || realModel(opts.model)) && opts.rename !== 'off') {
    if (!realModel(opts.model) && opts.model !== 'auto') opts.model = 'auto';
    if (opts.dryRun) {
      opts.model = 'none';
      log.info('dry run: not downloading or starting a model server');
    } else {
      const allowDownload = !opts.noDownload && process.env.UNMINIFY_NO_DOWNLOAD !== '1';
      const naming = await setupNaming({ model: 'auto', cfg, log, allowDownload, port: opts.port, keepServer: opts.keepServer });
      if (naming) {
        opts.model = naming.alias;
        served = naming.server;
      } else {
        opts.model = 'none';
      }
    }
  }

  const t0 = Date.now();
  let result;
  try {
    result = await run({ ...opts, target, cfg, log });
  } finally {
    if (served && !opts.keepServer) await served.stop();
  }
  const { ctx, totals, backend } = result;

  if (opts.json) {
    process.stdout.write(JSON.stringify({ totals, backend: backend && backend.describe ? backend.describe() : null, files: ctx.files.map((f) => ({ path: f.rel, status: f.status, renames: f.renames.length })), deps: { unresolved: ctx.depsUnresolved.length, denied: ctx.depsDenied.length } }, null, 2) + '\n');
    return 0;
  }

  const stats = ctx.scanStats;
  log.raw('');
  log.raw(bold(`UNMINIFY ${VERSION}`) + `  ${ctx.target}`);
  log.raw(`  model:     ${opts.model || 'none (static only)'}${backend ? ` [${backend.kind}]` : ''}`);
  log.raw(`  output:    ${ctx.outRoot}${opts.dryRun ? ' (dry run)' : ''}`);
  log.raw(`  bytes:     ${fmtBytes(stats.bytes)} in ${stats.files} files`);
  log.raw('');

  const byStatus = {};
  for (const f of ctx.files) byStatus[f.status] = (byStatus[f.status] || 0) + 1;
  const rows = Object.entries(byStatus).map(([status, n]) => ({ status, files: n }));
  log.raw(table(rows, ['status', 'files']));
  log.raw('');
  log.raw(`  source-map recoveries: ${totals.recovered}`);
  log.raw(`  identifiers renamed:   ${totals.renames}  (rejected by checks: ${totals.renamesRejected})`);
  log.raw(`  validator failures:    ${totals.validationFailures}`);
  log.raw(`  unresolved deps:       ${totals.unresolved}`);
  log.raw(`  denied deps:           ${totals.denied}`);
  log.raw(`  elapsed:               ${totals.ms} ms`);
  log.raw(`  peak RSS:              ${(totals.peakRss / 1048576).toFixed(0)} MB`);
  if (opts.explain) {
    log.raw('');
    log.raw('name decisions:');
    const rows = [];
    for (const f of ctx.files) for (const r of f.renames) {
      rows.push({ file: f.rel, from: r.from, to: r.to, score: String(r.score), class: r.class, evidence: (r.evidence || []).join(',') });
    }
    if (rows.length) log.raw(table(rows.slice(0, 400), ['file', 'from', 'to', 'score', 'class', 'evidence']));
  }
  if (!opts.dryRun) {
    log.raw('');
    log.raw(`  report: ${path.join(ctx.outRoot, '.unminify/restoration-report.md')}`);
    log.raw(`  names:  ${path.join(ctx.outRoot, '.unminify/names.json')}`);
  }
  return totals.validationFailures && !totals.written ? 1 : 0;
}

async function makeConfirmer(opts) {
  if (opts.policy !== 'ask') return async () => false;
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  if (!tty) {
    return async ({ spec, path: p }) => {
      opts.log.warn(`dependency outside scope (${spec} -> ${p}); no TTY, denied`);
      return false;
    };
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return async ({ spec, path: p }) => {
    const ans = await rl.question(`\n[DEPENDENCY REQUEST]\n  ${spec} -> ${p}\nAllow reading this file? [y/N] `);
    return /^y(es)?$/i.test(ans.trim());
  };
}

async function modelsCmd(args, { cfg, log, opts }) {
  const [sub, aliasArg] = args;
  const aliases = Object.keys(cfg.models);
  if (!sub || sub === 'list') {
    const rows = [];
    for (const a of aliases) {
      const st = await modelStatus(a, cfg);
      rows.push({ alias: a, file: cfg.models[a].file || '', installed: st.installed ? 'yes' : 'no', size: st.installed ? fmtBytes(st.size) : '-' });
    }
    log.raw(table(rows, ['alias', 'file', 'installed', 'size']));
    if (cfg.layers.length) log.raw(`config: ${cfg.layers.join(', ')}`);
    return 0;
  }
  const alias = aliasArg || 'qwenx';
  if (sub === 'download') {
    const st = await downloadModel(alias, cfg, { info: log.info });
    log.raw(`downloaded ${st.alias} -> ${st.path} (${fmtBytes(st.size)}) sha256=${st.sha256.slice(0, 16)}…`);
    return 0;
  }
  if (sub === 'inspect') {
    const p = modelPath(alias, cfg);
    if (!p) throw new Error(`unknown alias ${alias}`);
    const info = await inspectGguf(p).catch((e) => ({ ok: false, error: e.message }));
    log.raw(JSON.stringify({ alias, path: p, ...info }, null, 2));
    return info.ok ? 0 : 1;
  }
  if (sub === 'benchmark') {
    const b = await createBackend({ model: alias, cfg, log });
    if (!b) throw new Error(`no reachable backend for ${alias} (start llama-server first)`);
    const r = await b.benchmark(3);
    log.raw(JSON.stringify({ alias, ...b.describe(), ...r }, null, 2));
    return 0;
  }
  throw new Error(`unknown models subcommand ${sub}`);
}
