// Source-map recovery. Runs before any AI work: original sources beat any inference.

import fs from 'node:fs/promises';
import path from 'node:path';
import { inside } from './scan.js';

const URL_RE = /\/\/[#@]\s*sourceMappingURL=([^\s'"]+)/;

export async function findSourceMap(absPath, text, root) {
  const tail = text.slice(-4096);
  const m = tail.match(URL_RE) || text.match(URL_RE);
  if (!m) {
    const sibling = absPath + '.map';
    try { await fs.access(sibling); } catch { return null; }
    return readMap(sibling, root);
  }
  const url = m[1].trim();
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    if (comma < 0) return null;
    const meta = url.slice(5, comma);
    const payload = url.slice(comma + 1);
    try {
      const json = meta.includes('base64') ? Buffer.from(payload, 'base64').toString('utf8') : decodeURIComponent(payload);
      return { mapPath: null, map: JSON.parse(json), kind: 'inline' };
    } catch { return null; }
  }
  if (/^[a-z]+:\/\//i.test(url)) return null; // remote map: never fetched
  const candidate = path.resolve(path.dirname(absPath), url);
  if (!inside(candidate, root)) return { mapPath: candidate, map: null, kind: 'outside-scope' };
  return readMap(candidate, root);
}

async function readMap(p, root) {
  try {
    const raw = await fs.readFile(p, 'utf8');
    return { mapPath: p, map: JSON.parse(raw), kind: 'external' };
  } catch {
    return { mapPath: p, map: null, kind: 'unreadable' };
  }
}

export function cleanSourceName(src) {
  let n = String(src || '').replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  n = n.replace(/[?#].*$/, '').replace(/^\.\//, '');
  const parts = n.split(/[\\/]+/).filter((p) => p && p !== '.');
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else out.push(p); }
  return out.join('/') || 'unnamed';
}

// Pull embedded originals out of the map. Returns recovered[{name, content}].
export function recoverSources(map, limit = 2000) {
  if (!map || !Array.isArray(map.sources)) return { recovered: [], missing: 0, total: 0 };
  const contents = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
  const recovered = [];
  let missing = 0;
  for (let i = 0; i < map.sources.length && recovered.length < limit; i++) {
    const content = contents[i];
    if (typeof content === 'string' && content.length) {
      recovered.push({ name: cleanSourceName(map.sourceRoot ? map.sourceRoot + '/' + map.sources[i] : map.sources[i]), content, index: i });
    } else missing++;
  }
  return { recovered, missing, total: map.sources.length };
}
