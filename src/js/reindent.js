// Structural reindent: emits the same token stream with whitespace only, so it cannot change
// behaviour, and stays linear on 9 MB inputs (no layout engine).

import { isWordTok, KEYWORDS } from './lexer.js';

const KEYWORDS_SPACE_PAREN = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof', 'void', 'delete', 'new', 'in', 'of', 'instanceof', 'do', 'else', 'throw', 'await', 'yield', 'case']);
const NO_SPACE_BEFORE = new Set([')', ']', '}', ';', ',', '.', '?.', ':', '${']);
const NO_SPACE_AFTER = new Set(['(', '[', '.', '?.', '${', '#', '@']);
const CONT = new Set(['.', '?.', '(', '[', ',', ';', '?', ':', '+', '-', '*', '/', '%', '=', '==', '===', '!=', '!==',
  '<', '>', '<=', '>=', '&&', '||', '??', '=>', '&', '|', '^', 'instanceof', 'in', 'of', 'else', 'catch',
  'finally', 'while', '**', '<<', '>>', '>>>', '!', '~', '${']);
const OPENERS = new Set(['{', '(', '[', '${']);
const PREFIXABLE = new Set(['+', '-', '!', '~', '++', '--']);

export function reindent(src, tokens, opts = {}) {
  const ind = opts.indent ?? 2;
  const maxLen = opts.maxLen ?? 110;
  const sig = tokens;
  const prefix = new Array(sig.length).fill(false);
  for (let k = 0; k < sig.length; k++) {
    const t = sig[k];
    if (t.t !== 'punc' || !PREFIXABLE.has(t.v)) continue;
    const p = prevSig(sig, k - 1);
    prefix[k] = !p || !endsExpr(p);
  }

  const chunks = [];
  let level = 0;
  let atStart = true;
  let stack = [];
  let lineLen = 0;
  let ternary = 0;

  const indent = () => {
    if (atStart) {
      chunks.push(' '.repeat(Math.min(level, 40) * ind));
      atStart = false;
      lineLen = 0;
    }
  };
  const nl = () => {
    if (!atStart) { chunks.push('\n'); atStart = true; }
  };
  const parenDepth = () => stack.reduce((n, x) => n + (x === '(' || x === '[' || x === '${' ? 1 : 0), 0);

  let prev = null;
  let prevPrefix = false;

  for (let k = 0; k < sig.length; k++) {
    const tok = sig[k];
    const next = nextSig(sig, k + 1);
    const text = src.slice(tok.s, tok.e);

    if (tok.t === 'comment') {
      indent();
      chunks.push(text);
      lineLen += text.length;
      if (text.startsWith('//')) nl();
      prev = tok;
      prevPrefix = false;
      continue;
    }

    const closingTemplate = tok.t === 'punc' && tok.v === '}' && stack[stack.length - 1] === '${';

    if (tok.t === 'punc' && tok.v === '}' && !closingTemplate) {
      if (!atStart) nl();
      level = Math.max(0, level - 1);
    }

    if (prev && !atStart) {
      if (needsSpace(prev, tok, src, stack, prevPrefix, prefix[k], k, sig, ternary)) { chunks.push(' '); lineLen++; }
    }
    indent();

    chunks.push(text);
    lineLen += text.length;

    if (tok.t === 'punc') {
      const v = tok.v;
      if (v === '?') ternary++;
      else if (v === ':' && ternary > 0) ternary--;
      if (OPENERS.has(v)) {
        stack.push(v);
        if (v === '{' && !(next && next.v === '}') && stack[stack.length - 2] !== '${') { level++; nl(); }
      } else if (v === ')' || v === ']' || v === '}') {
        const open = v === ')' ? '(' : v === ']' ? '[' : closingTemplate ? '${' : '{';
        const at = stack.lastIndexOf(open);
        if (at >= 0) stack = stack.slice(0, at);
        if (v === '}' && !closingTemplate && (!next || !continues(next))) nl();
      } else if (v === ';') {
        if (parenDepth() === 0) nl();
      } else if (v === ',') {
        if (parenDepth() === 0 && lineLen > maxLen) nl();
      }
    }

    prev = tok;
    prevPrefix = prefix[k];
  }
  nl();
  return chunks.join('');
}

function prevSig(tokens, i) {
  for (let k = i; k >= 0; k--) if (tokens[k].t !== 'comment') return tokens[k];
  return null;
}

function nextSig(tokens, i) {
  for (let k = i; k < tokens.length; k++) if (tokens[k].t !== 'comment') return tokens[k];
  return null;
}

function endsExpr(t) {
  if (t.t === 'punc') return t.v === ')' || t.v === ']' || t.v === '}' || t.v === '++' || t.v === '--';
  if (t.t === 'name') return !KEYWORDS.has(t.v) || t.v === 'true' || t.v === 'false' || t.v === 'null' || t.v === 'this' || t.v === 'super' || t.v === 'undefined';
  return true;
}

function continues(tok) {
  if (!tok) return false;
  if (tok.t === 'punc' && CONT.has(tok.v)) return true;
  if (tok.t === 'name' && CONT.has(tok.v)) return true;
  if (tok.t === 'tpl') return true;
  return false;
}

function needsSpace(prev, tok, src, stack, prevPrefix, isPrefix, idx, sig, ternary) {
  const pv = prev.v;
  const nv = tok.v;
  const pw = isWordTok(prev.t);
  const nw = isWordTok(tok.t);

  if (prev.t === 'comment') return true;
  if (pw && nw) return true;

  if (tok.t === 'tpl') {
    if (pw) return KEYWORDS.has(pv);                 // return `x` vs tag`x`
    if (prev.t === 'punc') return !(pv === ')' || pv === ']' || pv === '}');
    return false;
  }

  if (tok.t === 'punc') {
    if (nv === '(') {
      if (pw) return KEYWORDS_SPACE_PAREN.has(pv);
      return !(pv === ')' || pv === ']' || pv === '}');
    }
    if (nv === '[') return !(pw || pv === ')' || pv === ']' || pv === '}');
    if (nv === '{') return !(pv === '(' || pv === '[' || pv === '{' || pv === '?' || pv === ':' || pv === '${' || pv === '...');
    if (nv === '${') return false;
    if (nv === '.') {
      if (prev.t === 'num' && !/[.eExX]/.test(src.slice(prev.s, prev.e))) return true; // 1 .toString()
      if (pv === '?') return true; // x ? .5 : y
      return false;
    }
    if (nv === '?') return true;
    if (nv === ':') return ternary > 0 ? true : (stack[stack.length - 1] === '{' ? false : true);
    if (nv === '++' || nv === '--') {
      if (!isPrefix) return false;                       // postfix: i++
      return !(pv === '(' || pv === '[' || pv === '{' || pv === ',' || pv === ';' || pv === '=');
    }
    if (nv === '!' || nv === '~') return pw || pv === ')' || pv === ']' || pv === '}';
    if (NO_SPACE_BEFORE.has(nv)) return false;
    return true;
  }

  // next token is a word/number/string
  if (prev.t === 'punc') {
    if (pv === '#' || pv === '@') return false;
    if (prevPrefix) return false;
    if (NO_SPACE_AFTER.has(pv)) return false;
    if (pv === '!' || pv === '~') return false;
    return true;
  }
  return true;
}
