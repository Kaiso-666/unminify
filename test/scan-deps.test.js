import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scan } from '../src/scan.js';
import { resolveDeps, extractDeps } from '../src/deps.js';
import { parseJs } from '../src/js/parse.js';
import { heuristics, langOf } from '../src/detect.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'unminify-sc-'));

test('language detection by extension', () => {
  assert.equal(langOf('/a/b/app.min.js'), 'javascript');
  assert.equal(langOf('x.ts'), 'typescript');
  assert.equal(langOf('x.lua'), 'lua');
  assert.equal(langOf('x.weird'), 'unknown');
});

test('minification heuristic', () => {
  const min = 'function a(b,c){return b*c}'.repeat(40);
  assert.equal(heuristics(min).minified, true);
  const readable = 'function add(a, b) {\n  return a + b;\n}\n';
  assert.equal(heuristics(readable).readable, true);
  assert.equal(heuristics('var _0xabc=1,_0xdef=2,_0x123=3,_0x456=4,_0x789=5,_0xaaa=6,_0xbbb=7,_0xccc=8,_0xddd=9,_0xeee=10,_0xfff=11,_0x111=12,_0x222=13;').obfuscated, true);
});

test('scanner finds files, hashes and dedupes', async () => {
  const dir = await tmp();
  await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
  await fs.mkdir(path.join(dir, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(dir, 'a.js'), 'var a=1;');
  await fs.writeFile(path.join(dir, 'copy.js'), 'var a=1;');
  await fs.writeFile(path.join(dir, 'sub/b.js'), 'var b=2;');
  await fs.writeFile(path.join(dir, 'node_modules/pkg.js'), 'x');

  const sc = await scan(dir);
  const names = sc.files.map((f) => f.rel).sort();
  assert.deepEqual(names, ['a.js', 'copy.js', 'sub/b.js']);
  assert.equal(sc.stats.duplicates, 1);
  assert.ok(sc.skipped.some((s) => s.reason === 'skip-dir'));
});

test('symlinks outside the root are skipped', async () => {
  const dir = await tmp();
  const outside = await tmp();
  await fs.writeFile(path.join(outside, 'secret.js'), 'var s=1;');
  let linked = true;
  try { await fs.symlink(path.join(outside, 'secret.js'), path.join(dir, 'link.js')); }
  catch { linked = false; }
  if (!linked) return;
  const sc = await scan(dir);
  assert.equal(sc.files.length, 0);
  assert.ok(sc.skipped.some((s) => s.reason === 'symlink-outside-scope'));
});

test('dependency extraction from AST', () => {
  const { ast } = parseJs('import x from "./a.js";export * from "./b.js";const y=require("./c.json");import("./d.js");');
  const specs = extractDeps(ast).map((d) => `${d.kind}:${d.spec}`).sort();
  assert.deepEqual(specs, ['dynamic-import:./d.js', 'import:./a.js', 'reexport:./b.js', 'require:./c.json']);
});

test('deny policy refuses out-of-scope dependencies', async () => {
  const root = await tmp();
  const outside = await tmp();
  await fs.writeFile(path.join(root, 'lib.js'), 'export const x=1;');
  await fs.writeFile(path.join(outside, 'secret.js'), 'export const y=1;');
  const file = path.join(root, 'app.js');
  const src = 'import {x} from "./lib.js";import {y} from "../' + path.basename(outside) + '/secret.js";';
  await fs.writeFile(file, src);
  const deps = extractDeps(parseJs(src).ast);

  const denied = await resolveDeps({ fileAbs: file, root, policy: 'deny', deps });
  assert.equal(denied.resolved.length, 1);
  assert.equal(denied.denied.length, 1);
  assert.equal(denied.denied[0].reason, 'policy-deny');

  const allowed = await resolveDeps({ fileAbs: file, root, policy: 'allow', allowedDirs: [outside], deps });
  assert.equal(allowed.resolved.length, 2);

  const asked = await resolveDeps({ fileAbs: file, root, policy: 'ask', allowedDirs: [outside], deps, ask: async () => true });
  assert.equal(asked.resolved.length, 2);
});

test('missing and bare dependencies are classified', async () => {
  const root = await tmp();
  const file = path.join(root, 'app.js');
  const src = 'import "./nope.js";import "react";';
  await fs.writeFile(file, src);
  const r = await resolveDeps({ fileAbs: file, root, policy: 'deny', deps: extractDeps(parseJs(src).ast) });
  assert.equal(r.unresolved[0].reason, 'not-found');
  assert.equal(r.external[0].spec, 'react');
});
