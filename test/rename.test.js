import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJs } from '../src/js/parse.js';
import { applyRenames } from '../src/js/rename.js';
import { fingerprint } from '../src/js/fingerprint.js';
import { analyze } from '../src/js/scope.js';

const rename = (src, map, opts) => {
  const { ast, error } = parseJs(src);
  assert.equal(error, undefined, `parse failed: ${src}`);
  const r = applyRenames(src, ast, map, opts);
  return { ...r, ast };
};

const stillValid = (r) => {
  const p = parseJs(r.code);
  assert.equal(p.error, undefined, `renamed code does not parse: ${r.code}`);
  assert.equal(fingerprint(r.ast), fingerprint(p.ast), `AST drift: ${r.code}`);
};

test('renames declarations and references together', () => {
  const r = rename('function f(a){return a*2}', { f: 'double', a: 'value' });
  assert.equal(r.code, 'function double(value){return value*2}');
  stillValid(r);
});

test('same name in sibling scopes is independently renamed', () => {
  const r = rename('function a(x){return x}function b(x){return x+1}', { a: 'first', b: 'second', x: 'input' });
  assert.equal(r.code, 'function first(input){return input}function second(input){return input+1}');
  stillValid(r);
});

test('shadowing does not capture outer references', () => {
  const src = 'function f(){let a=1;{let a=2;use(a)}use(a)}';
  const r = rename(src, { a: 'outer' }, {});
  stillValid(r);
  // inner binding must not become `outer`, otherwise the first use() changes meaning
  assert.equal((r.code.match(/outer/g) || []).length >= 2, true);
  const r2 = rename(src, { a: 'v' }, {});
  stillValid(r2);
});

test('object literal shorthand is expanded', () => {
  const r = rename('const a=1;const o={a}', { a: 'count', o: 'bag' });
  assert.equal(r.code, 'const count=1;const bag={a: count}');
  stillValid(r);
});

test('destructuring shorthand keeps keys', () => {
  const r = rename('const {a,b:c}=o;use(a,c)', { a: 'first', c: 'third' });
  assert.equal(r.code, 'const {a: first,b:third}=o;use(first,third)');
  stillValid(r);
});

test('member properties and labels are never renamed', () => {
  const r = rename('const a=1;o.a=a;outer:for(;;){break outer}', { a: 'value', outer: 'loop' });
  assert.match(r.code, /o\.a=value/);
  assert.match(r.code, /outer:for/);
  assert.match(r.code, /break outer/);
  stillValid(r);
});

test('import aliases keep the external name', () => {
  const r = rename('import {x} from "m";import {y as z} from "m";use(x,z)', { x: 'ex', z: 'zed' });
  assert.equal(r.code, 'import {x as ex} from "m";import {y as zed} from "m";use(ex,zed)');
  stillValid(r);
});

test('exported bindings are API-locked by default', () => {
  const src = 'const a=1;export {a};export const b=2;';
  const r = rename(src, { a: 'alpha', b: 'beta' });
  assert.equal(r.changed, false);
  assert.equal(r.rejected.length, 2);
  const r2 = rename(src, { a: 'alpha', b: 'beta' }, { renameExports: true });
  assert.match(r2.code, /export \{alpha as a\}/);
  assert.match(r2.code, /export const beta=2/);
  stillValid(r2);
});

test('module.exports value identifiers are locked, property names are not', () => {
  const r = rename('function f(){}const a=1;module.exports={f,n:a}', { f: 'handler', a: 'num' });
  assert.match(r.code, /module\.exports=\{f,n:num\}/);
  stillValid(r);
});

test('collisions are rejected, not silently applied', () => {
  const r = rename('const a=1;const b=2;use(a,b)', { a: 'b' });
  assert.equal(r.changed, false);
  assert.equal(r.rejected[0].reason, 'scope-collision');
});

test('shadowing a free/global name is rejected', () => {
  const r = rename('const a=1;console.log(a)', { a: 'console' });
  assert.equal(r.changed, false);
  assert.ok(r.rejected.some((x) => x.reason === 'shadowing'));
});

test('reserved words and invalid identifiers are rejected', () => {
  const r = rename('const a=1', { a: 'class' });
  assert.equal(r.changed, false);
  const r2 = rename('const a=1', { a: '1bad' });
  assert.equal(r2.changed, false);
});

test('catch parameters and class methods', () => {
  // method names are public surface: never renamed; params are internal
  const r = rename('class A{m(x){try{return x}catch(e){return e}}}', { A: 'Store', m: 'get', x: 'key', e: 'err' });
  assert.equal(r.code, 'class Store{m(key){try{return key}catch(err){return err}}}');
  stillValid(r);
});

test('getters/setters keep their names, parameters rename', () => {
  const r = rename('const o={get a(){return this._a},set a(v){this._a=v}}', { v: 'value' });
  assert.match(r.code, /set a\(value\)/);
  stillValid(r);
});

test('scope analysis finds bindings kinds', () => {
  const { ast } = parseJs('function f(a){var b=1;let c=2;const d=3;try{}catch(e){}for(const g of h){}}');
  const kinds = analyze(ast).bindings.map((b) => `${b.name}:${b.kind}`).sort();
  assert.deepEqual(kinds, ['a:param', 'b:var', 'c:let', 'd:const', 'e:catch', 'f:function', 'g:const']);
});

test('proposals that are not identifiers are rejected outright', () => {
  const r = rename('const a=1', { a: 'process.exit()' });
  assert.equal(r.changed, false);
  assert.equal(r.rejected[0].reason, 'invalid-identifier');
});

test('proposals for identifiers absent from the unit are ignored', () => {
  const r = rename('const a=1', { notHere: 'x' });
  assert.equal(r.changed, false);
});

test('hoisted var referenced before its declaration resolves to the same binding', () => {
  const r = rename('function f(){g();var g=1;return g}', { g: 'counter', f: 'run' });
  assert.equal(r.code, 'function run(){counter();var counter=1;return counter}');
  stillValid(r);
});

test('named class expressions keep their inner binding consistent', () => {
  const r = rename('const C=class Named{m(){return Named}}', { C: 'Widget', Named: 'WidgetClass', m: 'make' });
  assert.match(r.code, /class WidgetClass\{m\(\)\{return WidgetClass\}\}/);
  stillValid(r);
});

test('optional chaining does not rename property names', () => {
  const r = rename('function f(e){const a=b?.c?.d(e)}', { a: 'out', e: 'arg', f: 'run' });
  assert.equal(r.code, 'function run(arg){const out=b?.c?.d(arg)}');
  stillValid(r);
});
