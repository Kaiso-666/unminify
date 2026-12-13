// Language + state heuristics from a cheap prefix/suffix sample (never loads 9 MB twice).

const LANG = {
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescript',
  '.lua': 'lua', '.py': 'python', '.java': 'java', '.css': 'css', '.scss': 'css',
  '.html': 'html', '.htm': 'html', '.json': 'json', '.md': 'markdown',
  '.rs': 'rust', '.go': 'go', '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp',
};

export const SUPPORTED = new Set(['javascript', 'typescript', 'lua', 'python', 'css', 'html', 'json']);

export function langOf(p) {
  const dot = p.lastIndexOf('.');
  if (dot < 0) return 'unknown';
  return LANG[p.slice(dot).toLowerCase()] || 'unknown';
}

export function heuristics(sample) {
  const lines = sample.split('\n');
  const nonEmpty = lines.filter((l) => l.trim().length);
  const avg = nonEmpty.length ? sample.length / nonEmpty.length : 0;
  const max = nonEmpty.reduce((m, l) => Math.max(m, l.length), 0);

  const hex = (sample.match(/_0x[0-9a-f]{2,}/gi) || []).length;
  const bundled = /__webpack_require__|webpackJsonp|\besbuild\b|browserify|Rollup|System\.register|__vite__/.test(sample);
  const stringArray = /\bvar\s+_0x[0-9a-f]+\s*=\s*\[/i.test(sample) || /\batob\s*\(/.test(sample);
  const mapUrl = sample.match(/\/\/[#@]\s*sourceMappingURL=([^\s'"]+)/);

  const minified = avg > 250 || max > 1200 || (sample.length > 800 && !/^\s{2,}\S/m.test(sample));
  const obfuscated = hex > 12 || stringArray;
  const readable = avg < 130 && /^\s{2,}\S/m.test(sample);

  return {
    minified, bundled, obfuscated, readable,
    avgLine: Math.round(avg),
    longLines: nonEmpty.filter((l) => l.length > 500).length,
    hexNames: hex,
    sourceMapUrl: mapUrl ? mapUrl[1] : null,
  };
}

export function classify(file) {
  const parts = [];
  if (file.minified) parts.push('minified');
  if (file.bundled) parts.push('bundled');
  if (file.obfuscated) parts.push('obfuscated');
  if (file.readable) parts.push('readable');
  return parts.length ? parts.join('+') : 'plain';
}
