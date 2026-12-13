// Tiny TOML subset: tables, dotted keys, strings, numbers, booleans, inline arrays.

export function parseToml(text) {
  const root = {};
  let cur = root;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;
    const tbl = line.match(/^\[([^\]]+)\]$/);
    if (tbl) {
      cur = root;
      for (const part of tbl[1].split('.').map((s) => s.trim().replace(/^["']|["']$/g, ''))) {
        if (!cur[part] || typeof cur[part] !== 'object') cur[part] = {};
        cur = cur[part];
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const val = parseValue(line.slice(eq + 1).trim());
    const parts = key.split('.').map((s) => s.trim().replace(/^["']|["']$/g, ''));
    let t = cur;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!t[parts[i]] || typeof t[parts[i]] !== 'object') t[parts[i]] = {};
      t = t[parts[i]];
    }
    t[parts[parts.length - 1]] = val;
  }
  return root;
}

function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q && line[i - 1] !== '\\') q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '#') return line.slice(0, i);
  }
  return line;
}

function parseValue(v) {
  if (/^"(.*)"$/s.test(v)) return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n');
  if (/^'(.*)'$/s.test(v)) return v.slice(1, -1);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^[[{]/.test(v)) {
    try { return JSON.parse(v.replace(/'/g, '"')); } catch { return v; }
  }
  const n = Number(v);
  return Number.isFinite(n) && v !== '' ? n : v;
}
