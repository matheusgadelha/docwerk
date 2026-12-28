import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ensureDocFolder, loadDocFolder, saveDocFolder } from '../src/main/docStore.js';
import { parseDoc } from '../src/shared/doc.js';
import { startDocCollabServer, type RunningDocCollabServer } from '../src/server/docCollabServer.js';
import type { DocCollabServerMessage } from '../src/shared/docCollab.js';

const stops: Array<() => Promise<void>> = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });

interface TestClient {
  ws: WebSocket;
  messages: DocCollabServerMessage[];
  send(message: unknown): void;
  waitFor<T extends DocCollabServerMessage>(predicate: (message: DocCollabServerMessage) => message is T, timeoutMs?: number): Promise<T>;
}

async function connect(url: string, clientId: string, name: string): Promise<TestClient> {
  const ws = new WebSocket(url);
  const messages: DocCollabServerMessage[] = [];
  ws.on('message', (raw) => {
    messages.push(JSON.parse(String(raw)) as DocCollabServerMessage);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ type: 'hello', clientId, name }));
  const client: TestClient = {
    ws,
    messages,
    send: (message) => ws.send(JSON.stringify(message)),
    waitFor: async (predicate, timeoutMs = 4000) => {
      const start = Date.now();
      for (;;) {
        const found = messages.find(predicate);
        if (found) {
          messages.splice(messages.indexOf(found), 1);
          return found;
        }
        if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for collab message');
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    },
  };
  stops.push(async () => {
    ws.close();
  });
  return client;
}

describe('DocWerk collaboration server', () => {
  it('merges concurrent updates three ways, persists them and relays presence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'docwerk-collab-'));
    stops.push(() => rm(dir, { recursive: true, force: true }));
    await ensureDocFolder(dir, 'Collab test');
    const initial = parseDoc({
      version: 1,
      title: 'Collab test',
      blocks: [
        { id: 'h1', type: 'heading', level: 1, html: 'Collab test' },
        { id: 'p1', type: 'paragraph', html: 'First paragraph.' },
        { id: 'p2', type: 'paragraph', html: 'Second paragraph.' },
      ],
    });
    await saveDocFolder(dir, initial);
    let server: RunningDocCollabServer | null = await startDocCollabServer({ dir, host: '127.0.0.1', port: 0 });
    stops.push(async () => { if (server) await server.close(); });
    const live = server;

    const a = await connect(live.wsUrl, 'client-a', 'Ada');
    const b = await connect(live.wsUrl, 'client-b', 'Ben');
    const welcomeA = await a.waitFor((m): m is Extract<DocCollabServerMessage, { type: 'welcome' }> => m.type === 'welcome');
    expect(welcomeA.revision).toBe(0);
    expect(welcomeA.doc.blocks[1]).toMatchObject({ html: 'First paragraph.' });
    await b.waitFor((m) => m.type === 'welcome');

    // Both edit from revision 0 concurrently, each on a different block.
    const docA = structuredClone(welcomeA.doc);
    const docB = structuredClone(welcomeA.doc);
    (docA.blocks[1] as { html: string }).html = 'First paragraph edited by Ada.';
    (docB.blocks[2] as { html: string }).html = 'Second paragraph edited by Ben.';
    // Plus a comment each on p1, to check comment merging.
    (docA.blocks[1] as { comments?: unknown[] }).comments = [{ id: 'c-a', author: 'Ada', text: 'from Ada', ts: '2026-01-01T00:00:00.000Z', resolved: false }];
    (docB.blocks[1] as { comments?: unknown[] }).comments = [{ id: 'c-b', author: 'Ben', text: 'from Ben', ts: '2026-01-01T00:00:01.000Z', resolved: false }];
    a.send({ type: 'update', doc: docA, baseRevision: 0 });
    b.send({ type: 'update', doc: docB, baseRevision: 0 });

    await a.waitFor((m): m is Extract<DocCollabServerMessage, { type: 'doc' }> => m.type === 'doc' && m.revision === 2);
    const finalOnB = await b.waitFor((m): m is Extract<DocCollabServerMessage, { type: 'doc' }> => m.type === 'doc' && m.revision === 2);
    expect(finalOnB.doc.blocks.find((block) => block.id === 'p1')).toMatchObject({ html: 'First paragraph edited by Ada.' });
    expect(finalOnB.doc.blocks.find((block) => block.id === 'p2')).toMatchObject({ html: 'Second paragraph edited by Ben.' });
    const p1 = finalOnB.doc.blocks.find((block) => block.id === 'p1') as { comments?: Array<{ id: string }> };
    expect(p1.comments?.map((comment) => comment.id).sort()).toEqual(['c-a', 'c-b']);

    // Presence is relayed to the other peers.
    a.send({ type: 'presence', blockId: 'p2' });
    const presence = await b.waitFor((m): m is Extract<DocCollabServerMessage, { type: 'presence' }> => m.type === 'presence' && m.peers.some((peer) => peer.clientId === 'client-a' && peer.blockId === 'p2'));
    expect(presence.peers.find((peer) => peer.clientId === 'client-a')?.name).toBe('Ada');

    // A stale base revision asks the client to resync instead of overwriting.
    a.send({ type: 'update', doc: docA, baseRevision: 99 });
    const resync = await a.waitFor((m): m is Extract<DocCollabServerMessage, { type: 'resync' }> => m.type === 'resync');
    expect(resync.revision).toBe(2);

    await live.close();
    server = null;
    const saved = await loadDocFolder(dir);
    expect(saved.doc.blocks.find((block) => block.id === 'p1')).toMatchObject({ html: 'First paragraph edited by Ada.' });
    expect(saved.doc.blocks.find((block) => block.id === 'p2')).toMatchObject({ html: 'Second paragraph edited by Ben.' });
  }, 20_000);
});
