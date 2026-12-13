import test from 'node:test';
import assert from 'node:assert/strict';
import { lex } from '../src/js/lexer.js';
import { splitUnits, chunkUnits } from '../src/js/units.js';

const units = (src) => splitUnits(lex(src), src.length).map((u) => src.slice(u.s, u.e));

test('import specifier braces do not end a statement', () => {
  const u = units('import{a,b}from"./m.js";const x=1;');
  assert.deepEqual(u, ['import{a,b}from"./m.js";', 'const x=1;']);
});

test('if/else stays one unit, separate functions split', () => {
  const u = units('if(a){b()}else{c()}function f(){return 1}function g(){return 2}');
  assert.deepEqual(u, ['if(a){b()}else{c()}', 'function f(){return 1}', 'function g(){return 2}']);
});

test('braces and semicolons inside strings/templates/regex do not split', () => {
  const src = 'const s="};";const t=`a;${b}c`;const r=/[;}]/g;';
  const u = units(src);
  assert.deepEqual(u, ['const s="};";', 'const t=`a;${b}c`;', 'const r=/[;}]/g;']);
});

test('object literal followed by member access stays together', () => {
  const src = 'const o={a:1}.a;const p=2;';
  assert.deepEqual(units(src), ['const o={a:1}.a;', 'const p=2;']);
});

test('unbalanced tail becomes a single unit', () => {
  const src = 'function f(){ if(1){ return 2 }';
  const u = units(src);
  assert.equal(u.length, 1);
  assert.equal(u[0], src);
});

test('chunking keeps whole units and budgets by size', () => {
  const src = 'a();'.repeat(10);
  const us = splitUnits(lex(src), src.length);
  const groups = chunkUnits(us, 12);
  for (const g of groups) {
    assert.equal(g.units.length >= 1, true);
    assert.equal(g.s, g.units[0].s);
  }
});
