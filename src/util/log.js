// Terminal output: measured facts only, no predetermined success lines.

const TTY = process.stdout.isTTY;

const C = (n) => (s) => (TTY ? `\x1b[${n}m${s}\x1b[0m` : s);
export const dim = C('2');
export const bold = C('1');
export const red = C('31');
export const yellow = C('33');
export const green = C('32');
export const cyan = C('36');

export function makeLog(opts = {}) {
  const quiet = !!opts.quiet;
  const json = !!opts.json;
  const lines = [];
  const emit = (level, msg) => {
    lines.push({ level, msg });
    if (json || quiet) return;
    const tag = level === 'error' ? red('[ERR]') : level === 'warn' ? yellow('[WARN]') : level === 'ok' ? green('[OK]') : dim('[INFO]');
    process.stderr.write(`${tag} ${msg}\n`);
  };
  return {
    info: (m) => emit('info', m),
    ok: (m) => emit('ok', m),
    warn: (m) => emit('warn', m),
    error: (m) => emit('error', m),
    raw: (m) => { if (!json) process.stdout.write(m + '\n'); lines.push({ level: 'raw', msg: m }); },
    lines,
    quiet,
    json,
  };
}

export function table(rows, cols) {
  const width = cols.map((c) => Math.max(c, ...rows.map((r) => String(r[c] ?? '').length)));
  const head = cols.map((c, i) => String(c).padEnd(width[i])).join('  ');
  const sep = cols.map((_, i) => '-'.repeat(width[i])).join('  ');
  const body = rows.map((r) => cols.map((c, i) => String(r[c] ?? '').padEnd(width[i])).join('  '));
  return [head, sep, ...body].join('\n');
}

export function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
