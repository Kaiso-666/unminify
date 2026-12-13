#!/usr/bin/env node
// Re-exec with a bounded heap: the 6 GB phone must not rely on Node's default heap limit.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';

const self = fileURLToPath(import.meta.url);
const heap = process.env.UNMINIFY_HEAP || '900';
const alreadyBounded = process.env.UNMINIFY_REEXEC === '1' || process.execArgv.some((a) => a.startsWith('--max-old-space-size'));

if (!alreadyBounded) {
  const child = spawn(process.execPath, [`--max-old-space-size=${heap}`, self, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, UNMINIFY_REEXEC: '1' },
  });
  child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 1));
} else {
  main(process.argv)
    .then((code) => process.exit(code || 0))
    .catch((e) => {
      process.stderr.write(`unminify: ${e.message}\n`);
      if (process.env.UNMINIFY_DEBUG) process.stderr.write(e.stack + '\n');
      process.exit(1);
    });
}
