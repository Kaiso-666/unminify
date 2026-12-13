// Token-exact JS lexer. Positions drive renames + reindent; token stream enables splitting
// even when a fragment will not parse. Never throws on malformed input.

export const KEYWORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'export', 'extends', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof',
  'let', 'new', 'return', 'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void',
  'while', 'with', 'yield', 'async', 'await', 'static', 'of', 'get', 'set', 'true', 'false', 'null',
  'undefined',
]);

const PUNCS = [
  '>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=',
  '%=', '&=', '|=', '^=', '<<', '>>', '**',
  '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^',
  '!', '~', '?', ':', '=', '.', '#',
];

const WORD = 'word'; // name | num | str | tpl | regex | priv

function isWs(c) {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 || c === 0xa0 || c === 0xfeff;
}

function isIdStart(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c >= 128;
}

function isIdPart(c) {
  return isIdStart(c) || (c >= 48 && c <= 57);
}

function isDigit(c) {
  return c >= 48 && c <= 57;
}

export function lex(src) {
  const toks = [];
  let i = 0;
  const n = src.length;

  const push = (t, s, e, v) => {
    toks.push({ t, s, e, v: v === undefined ? src.slice(s, e) : v });
  };

  const lastSig = () => {
    for (let k = toks.length - 1; k >= 0; k--) if (toks[k].t !== 'comment') return toks[k];
    return null;
  };

  const regexAllowed = () => {
    const p = lastSig();
    if (!p) return true;
    if (p.t === 'name') return KEYWORDS.has(p.v);
    if (p.t === 'num' || p.t === 'str' || p.t === 'tpl' || p.t === 'regex' || p.t === 'priv') return false;
    return !(p.v === ')' || p.v === ']' || p.v === '++' || p.v === '--');
  };

  const scanString = (q) => {
    const start = i;
    i++;
    while (i < n) {
      const c = src.charCodeAt(i);
      if (c === 92) { i += 2; continue; }
      if (c === q) { i++; break; }
      if (c === 10 || c === 13) break; // unterminated
      i++;
    }
    push('str', start, i);
  };

  const scanRegex = () => {
    const start = i;
    i++;
    let inClass = false;
    while (i < n) {
      const c = src.charCodeAt(i);
      if (c === 92) { i += 2; continue; }
      if (c === 10 || c === 13) break;
      if (c === 91) inClass = true;
      else if (c === 93) inClass = false;
      else if (c === 47 && !inClass) { i++; break; }
      i++;
    }
    while (i < n && isIdPart(src.charCodeAt(i))) i++;
    push('regex', start, i);
  };

  const scanTemplate = () => {
    const start = i;
    i++;
    let seg = start;
    while (i < n) {
      const c = src.charCodeAt(i);
      if (c === 92) { i += 2; continue; }
      if (c === 96) { push('tpl', seg, i + 1); i++; return; }
      if (c === 36 && src.charCodeAt(i + 1) === 123) {
        push('tpl', seg, i);
        push('punc', i, i + 2, '${');
        i += 2;
        run(true);
        push('punc', i, i + 1, '}');
        i += 1;
        seg = i;
        continue;
      }
      i++;
    }
    push('tpl', seg, n);
  };

  const scanNumber = () => {
    const start = i;
    const c = src.charCodeAt(i);
    if (c === 48) {
      const x = src.charCodeAt(i + 1) | 32;
      if (x === 120 || x === 98 || x === 111) { // 0x 0b 0o
        i += 2;
        while (i < n && (isIdPart(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++;
        push('num', start, i);
        return;
      }
    }
    let seenDot = false;
    while (i < n) {
      const d = src.charCodeAt(i);
      if (isDigit(d) || d === 95) { i++; continue; }
      if (d === 46 && !seenDot) { seenDot = true; i++; continue; }
      if ((d | 32) === 101) { // e
        i++;
        if (src.charCodeAt(i) === 43 || src.charCodeAt(i) === 45) i++;
        continue;
      }
      if ((d | 32) === 110) { i++; break; } // n
      break;
    }
    push('num', start, i);
  };

  const run = (stopAtBrace) => {
    let depth = 0;
    while (i < n) {
      const c = src.charCodeAt(i);
      if (stopAtBrace && c === 125 && depth === 0) return; // 125 '}'
      if (isWs(c)) { i++; continue; }

      if (c === 47) { // '/'
        const d = src.charCodeAt(i + 1);
        if (d === 47) {
          const start = i;
          i += 2;
          while (i < n && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) i++;
          push('comment', start, i);
          continue;
        }
        if (d === 42) {
          const start = i;
          i += 2;
          while (i < n && !(src.charCodeAt(i) === 42 && src.charCodeAt(i + 1) === 47)) i++;
          i = Math.min(n, i + 2);
          push('comment', start, i);
          continue;
        }
        if (regexAllowed()) { scanRegex(); continue; }
      }

      if (c === 39 || c === 34) { scanString(c); continue; }
      if (c === 96) { scanTemplate(); continue; }
      if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)))) { scanNumber(); continue; }

      if (c === 35 && isIdStart(src.charCodeAt(i + 1))) { // #private
        const start = i;
        i++;
        while (i < n && isIdPart(src.charCodeAt(i))) i++;
        push('priv', start, i);
        continue;
      }

      if (isIdStart(c) || (c === 92 && src.charCodeAt(i + 1) === 117)) { // ident or \u escape
        const start = i;
        while (i < n) {
          const d = src.charCodeAt(i);
          if (isIdPart(d)) { i++; continue; }
          if (d === 92 && src.charCodeAt(i + 1) === 117) { i += 2; while (i < n && /[0-9a-fA-F{}]/.test(src[i])) i++; continue; }
          break;
        }
        push('name', start, i);
        continue;
      }

      let matched = null;
      for (let k = 0; k < PUNCS.length; k++) {
        const p = PUNCS[k];
        if (src.startsWith(p, i)) { matched = p; break; }
      }
      if (matched) {
        push('punc', i, i + matched.length, matched);
        i += matched.length;
        if (matched === '{') depth++;
        else if (matched === '}') depth--;
        continue;
      }

      // unknown byte: emit as single-char punc so slicing stays lossless
      push('punc', i, i + 1);
      i++;
    }
  };

  if (src.startsWith('#!')) {
    const start = 0;
    while (i < n && src.charCodeAt(i) !== 10) i++;
    push('comment', start, i);
  }

  run(false);
  return toks;
}

export const isWordTok = (t) => t === 'name' || t === 'num' || t === 'str' || t === 'tpl' || t === 'regex' || t === 'priv';
