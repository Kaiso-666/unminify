import test from 'node:test';
import assert from 'node:assert/strict';
import { lex } from '../src/js/lexer.js';
import { reindent } from '../src/js/reindent.js';
import { parseJs } from '../src/js/parse.js';

const roundtrip = (src) => {
  const out = reindent(src, lex(src));
  const before = lex(src).filter((t) => t.t !== 'comment').map((t) => t.v);
  const after = lex(out).filter((t) => t.t !== 'comment').map((t) => t.v);
  assert.deepEqual(after, before, `token stream changed:\n${out}`);
  const p = parseJs(out);
  assert.equal(p.error, undefined, `reindent broke syntax:\n${out}\n${p.error && p.error.message}`);
  return out;
};

test('token stream is preserved exactly', () => {
  roundtrip('function f(a,b){return a?b:!b}const o={x:1,y:[2,3]};');
});

test('numeric member access does not fuse', () => {
  const out = roundtrip('var a=1 .toString();var b=1.5.toFixed(2);');
  assert.match(out, /1 \.toString\(\)/);
  assert.match(out, /1\.5\.toFixed/);
});

test('template literals survive with expressions', () => {
  const out = roundtrip('const s=`x${a+b}y${`n${c}`}z`;');
  assert.match(out, /`x\$\{a \+ b\}y/);
});

test('optional chaining and nullish coalescing', () => {
  roundtrip('const a=b?.c?.d??e;const f=g?.[0](1);');
});

test('regex and division stay distinguishable', () => {
  roundtrip('const r=a/b/c;const s=/ab+c/g.test(x);');
});

test('indent levels are structural', () => {
  const out = roundtrip('function f(){if(a){b()}}');
  assert.equal(out, 'function f() {\n  if (a) {\n    b()\n  }\n}\n');
});

test('already-readable input is not mangled', () => {
  const src = 'export function add(a, b) {\n  return a + b;\n}\n';
  const out = roundtrip(src);
  assert.match(out, /export function add\(a, b\) \{/);
});
