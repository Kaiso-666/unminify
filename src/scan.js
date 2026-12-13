// Project scanner: discovery, language/state detection, hashing, dedupe, symlink containment.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { langOf, heuristics, classify } from './detect.js';

const SKIP_DIRS = new Set(['.git', '.hg', '.svn', '.unminify', 'node_modules', '__pycache__', '.cache']);
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.zip', '.gz', '.so', '.dex', '.apk', '.jar', '.pdf']);

export async function scan(target, opts = {}) {
  const realTarget = await fs.realpath(path.resolve(target));
  const st = await fs.stat(realTarget);
  const root = st.isDirectory() ? realTarget : path.dirname(realTarget);
  const outDir = opts.output ? path.resolve(opts.output) : null;

  const files = [];
  const skipped = [];
  const seen = new Map();

  const walk = async (dir) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch (e) { skipped.push({ path: dir, reason: 'unreadable:' + e.code }); return; }

    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) { skipped.push({ path: abs, reason: 'skip-dir' }); continue; }
        if (outDir && path.resolve(abs) === outDir) { skipped.push({ path: abs, reason: 'output-dir' }); continue; }
        await walk(abs);
        continue;
      }
      if (ent.isSymbolicLink()) {
        let real;
        try { real = await fs.realpath(abs); } catch { skipped.push({ path: abs, reason: 'broken-link' }); continue; }
        if (!inside(real, root)) { skipped.push({ path: abs, reason: 'symlink-outside-scope' }); continue; }
        const s = await fs.stat(real);
        if (s.isDirectory()) { skipped.push({ path: abs, reason: 'symlink-dir' }); continue; }
        await add(real, abs);
        continue;
      }
      await add(abs, abs);
    }
  };

  const add = async (abs, display) => {
    const rel = path.relative(root, display);
    const base = path.basename(abs).toLowerCase();
    const ext = base.slice(base.lastIndexOf('.'));
    if (BINARY_EXT.has(ext)) return;
    let buf;
    try { buf = await fs.readFile(abs); }
    catch (e) { skipped.push({ path: abs, reason: 'unreadable:' + e.code }); return; }
    if (buf.includes(0)) { skipped.push({ path: abs, reason: 'binary' }); return; }

    const text = buf.subarray(0, 8192).toString('utf8') + '\n' + buf.subarray(Math.max(0, buf.length - 2048)).toString('utf8');
    const h = heuristics(text);
    const lang = langOf(base);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');

    const rec = {
      rel, abs, size: buf.length, lang,
      minified: h.minified, bundled: h.bundled, obfuscated: h.obfuscated, readable: h.readable,
      hexNames: h.hexNames, avgLine: h.avgLine, sourceMapUrl: h.sourceMapUrl,
      state: classify({ ...h }), hash, dupOf: null,
    };
    const prev = seen.get(hash);
    if (prev && prev.size === rec.size) rec.dupOf = prev.rel;
    else seen.set(hash, rec);
    files.push(rec);
  };

  if (st.isDirectory()) await walk(root);
  else await add(realTarget, realTarget);

  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return {
    root, target: realTarget, files, skipped,
    stats: summarize(files),
  };
}

export function inside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function summarize(files) {
  const byLang = {};
  let bytes = 0;
  for (const f of files) {
    byLang[f.lang] = (byLang[f.lang] || 0) + 1;
    bytes += f.size;
  }
  return {
    files: files.length,
    bytes,
    byLang,
    minified: files.filter((f) => f.minified).length,
    bundled: files.filter((f) => f.bundled).length,
    obfuscated: files.filter((f) => f.obfuscated).length,
    duplicates: files.filter((f) => f.dupOf).length,
    maps: files.filter((f) => f.sourceMapUrl).length,
  };
}
