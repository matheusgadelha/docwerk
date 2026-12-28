import { resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { startDocCollabServer } from '../src/server/docCollabServer.js';

/** Standalone DocWerk collaboration server: `npm run collab:doc -- <document-folder> [port]`. */
const args = process.argv.slice(2).filter((arg) => arg !== '--');
const dir = resolve(process.cwd(), args[0] ?? '.');
const port = args[1] ? Number(args[1]) : 4717;
const server = await startDocCollabServer({ dir, port, host: '0.0.0.0' });
const urls = [`ws://127.0.0.1:${server.port}`];
for (const list of Object.values(networkInterfaces())) {
  for (const entry of list ?? []) {
    if (entry.family === 'IPv4' && !entry.internal) urls.push(`ws://${entry.address}:${server.port}`);
  }
}
process.stdout.write(`${JSON.stringify({ status: 'listening', dir, port: server.port, urls }, null, 2)}\n`);
const stop = (): void => {
  void server.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
