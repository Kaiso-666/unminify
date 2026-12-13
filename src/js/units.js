// Splits a token stream into top-level statements ("units") by bracket balance, so a 9 MB
// file never needs a whole-file AST. Brackets are tracked; unbalanced tails become one unit.

const CONTINUES = new Set([
  '.', '?.', '(', '[', ',', '?', ':', '+', '-', '*', '/', '%', '=', '==', '===', '!=', '!==',
  '<', '>', '<=', '>=', '&&', '||', '??', '=>', '&', '|', '^', 'instanceof', 'in', 'of', 'else',
  'catch', 'finally', 'while', 'from', 'assert', 'with', '**', '<<', '>>', '>>>', '!', '~',
]);

export function splitUnits(tokens, srcLen) {
  const units = [];
  const stack = [];
  let start = null;
  let startTok = 0;

  const close = (end, nextIdx) => {
    const next = nextSig(tokens, nextIdx);
    const cont = next && (next.t === 'punc' && CONTINUES.has(next.v) || next.t === 'name' && CONTINUES.has(next.v));
    if (cont) return;
    units.push({ s: start === null ? 0 : start, e: end, t0: startTok, t1: nextIdx });
    start = null;
    startTok = nextIdx;
  };

  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.t === 'comment') continue;
    if (start === null) { start = tok.s; startTok = k; }
    if (tok.t === 'punc') {
      if (tok.v === '{' || tok.v === '(' || tok.v === '[') stack.push(tok.v);
      else if (tok.v === '}' || tok.v === ')' || tok.v === ']') {
        const popped = stack.pop();
        // a '}' closing a ${...} template expression is not a statement end
        if (stack.length === 0 && tok.v === '}' && popped === '{') close(tok.e, k + 1);
      } else if (tok.v === ';' && stack.length === 0) close(tok.e, k + 1);
    }
  }
  if (start !== null) units.push({ s: start, e: srcLen, t0: startTok, t1: tokens.length });
  return units;
}

function nextSig(tokens, idx) {
  for (let k = idx; k < tokens.length; k++) if (tokens[k].t !== 'comment') return tokens[k];
  return null;
}

// Group units into AI chunks of <= budget chars, keeping whole units together, and attach
// a context window of neighbouring units (previous exports, next declarations).
export function chunkUnits(units, budget = 6000, ctxUnits = 2) {
  const groups = [];
  let cur = null;
  for (const u of units) {
    const size = u.e - u.s;
    if (!cur || cur.size + size > budget) {
      cur = { units: [u], size };
      groups.push(cur);
    } else {
      cur.units.push(u);
      cur.size += size;
    }
  }
  return groups.map((g, i) => ({
    units: g.units,
    s: g.units[0].s,
    e: g.units[g.units.length - 1].e,
    before: i > 0 ? units.slice(Math.max(0, units.indexOf(g.units[0]) - ctxUnits), units.indexOf(g.units[0])) : [],
    after: (() => {
      const last = units.indexOf(g.units[g.units.length - 1]);
      return units.slice(last + 1, last + 1 + ctxUnits);
    })(),
  }));
}
