import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/pipeline/run.js';
import { parseJs } from '../src/js/parse.js';

const log = { info() {}, warn() {}, ok() {}, error() {}, raw() {} };
const fixture = path.resolve('fixtures/sample');
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'unminify-p-'));

const runFixture = (out, extra = {}) => run({
  target: fixture, output: out, model: 'none', cfg: { models: {} }, log, policy: 'deny', ...extra,
});

test('end to end with mock model: renamed, validated, documented', async () => {
  const out = await tmp();
  const { ctx, totals } = await run({
    target: fixture, output: out, model: 'mock', cfg: { models: {} }, log, policy: 'deny', rename: 'llm',
  });
  const app = ctx.files.find((f) => f.rel.endsWith('app.min.js'));
  assert.equal(app.status, 'restored');
  assert.ok(app.renames.length >= 4);
  assert.ok(totals.renamesRejected >= 2, 'exported bindings must be rejected');

  const code = await fs.readFile(path.join(out, 'app.min.js'), 'utf8');
  const p = parseJs(code);
  assert.equal(p.error, undefined);
  assert.match(code, /calculate as /);
  assert.match(code, /function _0x2b/); // exported API name preserved
  assert.match(code, /var state = input \* value/);

  for (const f of ['manifest.json', 'symbols.json', 'dependencies.json', 'confidence.json', 'restoration-report.md', 'state.json']) {
    const body = await fs.readFile(path.join(out, '.unminify', f), 'utf8');
    assert.ok(body.length > 0, `${f} empty`);
  }
  const manifest = JSON.parse(await fs.readFile(path.join(out, '.unminify/manifest.json'), 'utf8'));
  assert.equal(manifest.files.length, 2);
  assert.ok(manifest.files.every((f) => f.original.sha256.length === 64));

  const conf = JSON.parse(await fs.readFile(path.join(out, '.unminify/confidence.json'), 'utf8'));
  const appConf = conf.files['app.min.js'];
  assert.ok(appConf.every((r) => ['high', 'medium', 'low'].includes(r.class)));
  assert.ok(appConf.every((r) => Array.isArray(r.evidence) && r.evidence.length > 0));

  const audit = await fs.readFile(path.join(out, '.unminify/audit.log'), 'utf8');
  assert.match(audit, /"op":"read"/);
  assert.match(audit, /"op":"write"/);

  const md = await fs.readFile(path.join(out, 'UNMINIFY.md'), 'utf8');
  assert.match(md, /inferred/);
});

test('static mode never invents names when renaming is off', async () => {
  const out = await tmp();
  const { ctx } = await runFixture(out, { rename: 'off' });
  const app = ctx.files.find((f) => f.rel.endsWith('app.min.js'));
  assert.equal(app.status, 'formatted');
  assert.equal(app.renames.length, 0);
  const code = await fs.readFile(path.join(out, 'app.min.js'), 'utf8');
  assert.match(code, /_0xc\(10, 2\)/);
  assert.equal(parseJs(code).error, undefined);
});

test('dry run writes nothing', async () => {
  const out = path.join(await tmp(), 'nested');
  const { ctx, totals } = await run({ target: fixture, output: out, model: 'mock', cfg: { models: {} }, log, policy: 'deny', rename: 'llm', dryRun: true });
  assert.ok(totals.files > 0);
  assert.ok(ctx.files.length > 0);
  await assert.rejects(fs.access(out));
});

test('resume skips unchanged files and keeps output', async () => {
  const out = await tmp();
  await runFixture(out);
  const first = await fs.stat(path.join(out, 'app.min.js'));
  await new Promise((r) => setTimeout(r, 20));
  const { ctx } = await runFixture(out, { resume: true });
  const app = ctx.files.find((f) => f.rel.endsWith('app.min.js'));
  assert.deepEqual(app.actions, ['resumed']);
  const second = await fs.stat(path.join(out, 'app.min.js'));
  assert.equal(first.mtimeMs, second.mtimeMs);
});

test('duplicate inputs are processed once', async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, 'a.js'), 'var a=1;');
  await fs.writeFile(path.join(dir, 'b.js'), 'var a=1;');
  const out = await tmp();
  const { ctx } = await run({ target: dir, output: out, model: 'none', cfg: { models: {} }, log, policy: 'deny', rename: 'off' });
  const statuses = ctx.files.map((f) => f.status).sort();
  assert.deepEqual(statuses, ['duplicate', 'formatted']);
});

test('dependency policy is enforced and recorded', async () => {
  const dir = await tmp();
  const outside = await tmp();
  await fs.writeFile(path.join(outside, 'ext.js'), 'export const y=1;');
  await fs.writeFile(path.join(dir, 'app.js'), 'import {y} from "../' + path.basename(outside) + '/ext.js";export const z=y;');
  const out = await tmp();
  const { ctx } = await run({ target: dir, output: out, model: 'none', cfg: { models: {} }, log, policy: 'deny' });
  assert.equal(ctx.depsDenied.length, 1);
  assert.equal(ctx.depsDenied[0].reason, 'policy-deny');
  const deps = JSON.parse(await fs.readFile(path.join(out, '.unminify/dependencies.json'), 'utf8'));
  assert.equal(deps.denied.length, 1);
});

test('writing over the input root needs --force', async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, 'a.js'), 'var a=1;');
  await assert.rejects(
    run({ target: dir, output: dir, model: 'none', cfg: { models: {} }, log, policy: 'deny' }),
    /refusing to write over input/,
  );
});
