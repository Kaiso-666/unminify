import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { splitWords, isMangled, pluralize, meaningfully } from '../src/naming/vocab.js';
import { parseJs } from '../src/js/parse.js';
import { unitFacts } from '../src/naming/facts.js';
import { candidatesFor } from '../src/naming/candidates.js';
import { run } from '../src/pipeline/run.js';

const log = { info() {}, warn() {}, ok() {}, error() {}, raw() {} };
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'unminify-n-'));

const factsOf = (src) => unitFacts(parseJs(src).ast).facts;
const cands = (src, name, ctx = {}) => {
  for (const [b, f] of factsOf(src)) if (b.name === name) return candidatesFor(f, ctx);
  return null;
};

test('word tokenizer and mangling detection', () => {
  assert.deepEqual(splitWords('fetchUserData'), ['fetch', 'user', 'data']);
  assert.deepEqual(splitWords('auth-token'), ['auth', 'token']);
  assert.deepEqual(splitWords('_0x1a2b'), []);
  assert.equal(isMangled('_0x1a'), true);
  assert.equal(isMangled('a'), true);
  assert.equal(isMangled('calculateTotal'), false);
  assert.equal(pluralize('items'), 'items');
  assert.equal(pluralize('item'), 'items');
  assert.equal(pluralize('category'), 'categories');
  assert.equal(meaningfully('value'), true);
});

test('facts: API chains, event handler, storage key, accumulator', () => {
  const facts = factsOf(`const a=await fetch(u);const b=localStorage.getItem("auth-token");
    const c=document.querySelector("#app");el.addEventListener("click",function(e){e.preventDefault()});
    let n=0;for(let i=0;i<3;i++){n+=i}`);
  const byName = new Map([...facts].map(([b, f]) => [b.name, f]));
  assert.equal(byName.get('a').api.matched, 'fetch');
  assert.equal(byName.get('b').storageKey, 'auth-token');
  assert.equal(byName.get('c').selector, '#app');
  assert.equal(byName.get('c').type, 'element');
  assert.equal(byName.get('e').callRole, 'event');
  assert.equal(byName.get('n').accumulator, true);
  assert.equal(byName.get('i').counter, true);
});

test('candidates: domain roles win over fallbacks', () => {
  assert.equal(cands('async function f(x){const r=await fetch(x);return r}', 'f', {})[0].name, 'fetchData');
  assert.equal(cands('function f(x){return x.length>0}', 'f', {})[0].name, 'hasItems');
  assert.equal(cands('class A{m(){return 1}}', 'A', {})[0].name, 'Service');
  assert.equal(cands('const c=document.querySelector("#app")', 'c', {})[0].name, 'appElement');
});

test('semantic renaming reconstructs a realistic minified module', { timeout: 60000 }, async () => {
  const out = await tmp();
  const { ctx } = await run({ target: 'fixtures/semantic', output: out, model: 'none', cfg: { models: {} }, log, policy: 'deny', rename: 'semantic' });
  const code = await fs.readFile(path.join(out, 'app.min.js'), 'utf8');
  const rec = ctx.files.find((f) => f.rel === 'app.min.js');

  assert.equal(rec.status, 'restored');
  assert.ok(rec.renames.length >= 20, `expected many renames, got ${rec.renames.length}`);
  assert.equal(parseJs(code).error, undefined);

  for (const name of ['fetchUsers', 'userId', 'response', 'payload', 'hasItems', 'appElement', 'event', 'total', 'index', 'multiply', 'getAuthToken', 'authToken', 'Store', 'items', 'item', 'API_URL', 'fetchData']) {
    assert.match(code, new RegExp('\\b' + name + '\\b'), `missing inferred name ${name}`);
  }
  // names are applied consistently to declarations and uses
  assert.match(code, /async function fetchUsers\(userId\)/);
  assert.match(code, /await fetch\(API_URL \+ "\/" \+ userId\)/);
  assert.match(code, /const payload = await response\.json\(\)/);
  assert.match(code, /className|class Store/);
  assert.match(code, /set\(key, newValue\)/);
  // API surface is untouched: property names and the class field stay as they were
  assert.match(code, /this\._0x14/);
  assert.match(code, /payload\.data/);
  assert.doesNotMatch(code, /_0x(?!14)/);

  const names = JSON.parse(await fs.readFile(path.join(out, '.unminify/names.json'), 'utf8'));
  const applied = names.files['app.min.js'].applied;
  assert.ok(applied.every((r) => r.evidence.length > 0 && r.source === 'semantic'));
  assert.ok(applied.every((r) => ['high', 'medium', 'low'].includes(r.class)));
});

test('deterministic and idempotent', { timeout: 60000 }, async () => {
  const a = await tmp();
  const b = await tmp();
  const opts = { target: 'fixtures/semantic', model: 'none', cfg: { models: {} }, log, policy: 'deny', rename: 'semantic' };
  await run({ ...opts, output: a });
  await run({ ...opts, output: b });
  assert.equal(await fs.readFile(path.join(a, 'app.min.js'), 'utf8'), await fs.readFile(path.join(b, 'app.min.js'), 'utf8'));

  // second pass over already-readable output must be a no-op
  const c = await tmp();
  const { ctx } = await run({ ...opts, target: a, output: c });
  assert.equal(await fs.readFile(path.join(c, 'app.min.js'), 'utf8'), await fs.readFile(path.join(a, 'app.min.js'), 'utf8'));
  const renamedAgain = ctx.files.filter((f) => f.renames.length > 0);
  assert.equal(renamedAgain.length, 0);
});

test('--rename off leaves identifiers alone', async () => {
  const out = await tmp();
  const { ctx } = await run({ target: 'fixtures/semantic', output: out, model: 'none', cfg: { models: {} }, log, policy: 'deny', rename: 'off' });
  const code = await fs.readFile(path.join(out, 'app.min.js'), 'utf8');
  assert.match(code, /_0x2b|_0x2\(/);
  assert.equal(ctx.files[0].renames.length, 0);
});

test('auto mode with a backend still applies semantic names (regression)', { timeout: 60000 }, async () => {
  const out = await tmp();
  const { ctx } = await run({
    target: 'fixtures/semantic', output: out, model: 'mock',
    cfg: { models: {} }, log, policy: 'deny', rename: 'auto',
  });
  const rec = ctx.files.find((f) => f.rel === 'app.min.js');
  assert.equal(rec.status, 'restored');
  assert.ok(rec.renames.length >= 20, `semantic names lost with a backend attached: ${rec.renames.length}`);
  assert.ok(rec.renames.some((r) => r.source === 'semantic'));
});
