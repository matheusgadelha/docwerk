#!/usr/bin/env node
/**
 * `npm run dev [-- <document-folder>]`
 *
 * electron-vite treats its first positional argument as the project root, so
 * a document path passed through `npm run dev -- <folder>` must not reach it.
 * This wrapper takes the document path, hands it to the app in
 * DOCWERK_OPEN, and starts `electron-vite dev` on the DocWerk repo itself.
 */
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
let open = process.env.DOCWERK_OPEN ?? '';
const passthrough = [];
for (const arg of args) {
  if (!open && !arg.startsWith('-')) {
    const candidate = resolve(process.cwd(), arg);
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      open = candidate;
      continue;
    }
  }
  passthrough.push(arg);
}

const bin = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
const child = spawn(process.execPath, [bin, 'dev', ...passthrough], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, ...(open ? { DOCWERK_OPEN: open } : {}) },
});
const forward = (signal) => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
