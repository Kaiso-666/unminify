import test from 'node:test';
import assert from 'node:assert/strict';
import { lex } from '../src/js/lexer.js';

const v = (src) => lex(src).filter((t) => t.t !== 'comment').map((t) => t.v);

test('regex vs division', () => {
  assert.deepEqual(v('a/b/c'), ['a', '/', 'b', '/', 'c']);
  assert.deepEqual(v('x=/ab+c/g.test(s)'), ['x', '=', '/ab+c/g', '.', 'test', '(', 's', ')']);
  assert.deepEqual(v('if(x){}/re/.test(s)'), ['if', '(', 'x', ')', '{', '}', '/re/', '.', 'test', '(', 's', ')']);
});

test('template literals keep inner code lexed', () => {
  const t = lex('const s=`a${x+1}b${`n${y}`}`;');
  assert.ok(t.some((k) => k.t === 'name' && k.v === 'x'));
  assert.ok(t.some((k) => k.t === 'name' && k.v === 'y'));
  assert.equal(t.filter((k) => k.t === 'tpl').length >= 3, true);
});

test('strings, escapes, comments, unicode', () => {
  assert.deepEqual(v('"a\\"b" + 1'), ['"a\\"b"', '+', '1']);
  assert.deepEqual(v('/*x*/ a // y\n b'), ['a', 'b']);
  assert.deepEqual(v('let café=1'), ['let', 'café', '=', '1']);
  assert.deepEqual(v('0x1f + 1_000 + .5e3 + 10n'), ['0x1f', '+', '1_000', '+', '.5e3', '+', '10n']);
});

test('private names and spread', () => {
  assert.deepEqual(v('class A{#x=1;m(){return this.#x}}'), ['class', 'A', '{', '#x', '=', '1', ';', 'm', '(', ')', '{', 'return', 'this', '.', '#x', '}', '}']);
});

test('unterminated input never throws', () => {
  assert.doesNotThrow(() => lex('function f(){ "abc'));
  assert.doesNotThrow(() => lex('`a${b'));
});
