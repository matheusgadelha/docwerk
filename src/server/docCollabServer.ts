import { createServer, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseDoc, type Doc } from '@shared/doc.js';
import { mergeDoc } from '@shared/docMerge.js';
import {
  colorForClient,
  type CollabPeer,
  type DocCollabClientMessage,
  type DocCollabServerMessage,
} from '@shared/docCollab.js';
import { loadDocFolder, saveDocFolder } from '../main/docStore.js';

export interface DocCollabServerOptions {
  /** Document folder the session is for. */
  dir: string;
  port?: number;
  host?: string;
  /** Write merged documents back to doc.json (default true). */
  persist?: boolean;
}

export interface RunningDocCollabServer {
  port: number;
  host: string;
  wsUrl: string;
  httpUrl: string;
  close(): Promise<void>;
  doc(): Doc;
  revision(): number;
  peerCount(): number;
}

const MAX_HISTORY = 120;

interface ClientInfo {
  clientId: string;
  name: string;
  color: string;
  blockId: string | null;
}

/**
 * Host a DocWerk document for live collaboration. Clients send full documents
 * with the revision they edited from; the server merges them three ways against
 * that snapshot, stores the result and broadcasts it to every connected peer.
 */
export async function startDocCollabServer(options: DocCollabServerOptions): Promise<RunningDocCollabServer> {
  const loaded = await loadDocFolder(options.dir);
  let currentDoc: Doc = loaded.doc;
  let revision = 0;
  const snapshots = new Map<number, Doc>([[0, structuredClone(currentDoc)]]);
  const clients = new Map<WebSocket, ClientInfo>();
  let saveTimer: NodeJS.Timeout | null = null;

  const persist = options.persist !== false;
  const schedulePersist = (): void => {
    if (!persist) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void saveDocFolder(options.dir, currentDoc).catch((error) => {
        console.error('DocWerk collab: could not save doc.json:', error);
      });
    }, 80);
  };

  const peerList = (): CollabPeer[] => [...clients.values()].map((client) => ({ ...client }));

  const send = (socket: WebSocket, message: DocCollabServerMessage): void => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  const broadcast = (message: DocCollabServerMessage, except?: WebSocket): void => {
    const payload = JSON.stringify(message);
    for (const socket of clients.keys()) {
      if (socket === except) continue;
      if (socket.readyState === socket.OPEN) socket.send(payload);
    }
  };

  const server: Server = createServer((request, response) => {
    if (request.url === '/api/info') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ title: currentDoc.title, revision, peers: peerList().length }));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{}');
  });

  const wss = new WebSocketServer({ server });

  wss.on('connection', (socket) => {
    const provisionalId = `pending-${Math.random().toString(36).slice(2, 8)}`;
    const info: ClientInfo = {
      clientId: provisionalId,
      name: 'Guest',
      color: colorForClient(provisionalId),
      blockId: null,
    };
    clients.set(socket, info);

    socket.on('message', (raw) => {
      let message: DocCollabClientMessage;
      try {
        message = JSON.parse(String(raw)) as DocCollabClientMessage;
      } catch {
        send(socket, { type: 'error', message: 'Invalid JSON message' });
        return;
      }
      if (!message || typeof message !== 'object' || typeof (message as { type?: unknown }).type !== 'string') {
        send(socket, { type: 'error', message: 'Invalid message' });
        return;
      }
      if (message.type === 'hello') {
        const clientId = typeof message.clientId === 'string' && message.clientId.trim() ? message.clientId.trim().slice(0, 80) : info.clientId;
        info.clientId = clientId;
        info.name = typeof message.name === 'string' && message.name.trim() ? message.name.trim().slice(0, 60) : 'Guest';
        info.color = colorForClient(clientId);
        send(socket, {
          type: 'welcome',
          revision,
          doc: structuredClone(currentDoc),
          you: { ...info },
          peers: peerList(),
        });
        broadcast({ type: 'peers', peers: peerList() });
        return;
      }
      if (message.type === 'presence') {
        info.blockId = typeof message.blockId === 'string' ? message.blockId : null;
        broadcast({ type: 'presence', peers: peerList() });
        return;
      }
      if (message.type === 'update') {
        let incoming: Doc;
        try {
          incoming = parseDoc(message.doc);
        } catch (error) {
          send(socket, { type: 'error', message: `Invalid document: ${error instanceof Error ? error.message : String(error)}` });
          return;
        }
        const baseRevision = Number(message.baseRevision);
        if (!Number.isInteger(baseRevision) || baseRevision > revision || baseRevision < 0 || !snapshots.has(baseRevision)) {
          send(socket, { type: 'resync', revision, doc: structuredClone(currentDoc) });
          return;
        }
        const base = snapshots.get(baseRevision)!;
        let merged;
        try {
          merged = mergeDoc(base, currentDoc, incoming);
        } catch (error) {
          send(socket, { type: 'error', message: `Merge failed: ${error instanceof Error ? error.message : String(error)}` });
          return;
        }
        currentDoc = merged.doc;
        revision += 1;
        snapshots.set(revision, structuredClone(currentDoc));
        while (snapshots.size > MAX_HISTORY) {
          const oldest = Math.min(...snapshots.keys());
          if (oldest === revision) break;
          snapshots.delete(oldest);
        }
        schedulePersist();
        broadcast({
          type: 'doc',
          revision,
          doc: structuredClone(currentDoc),
          from: info.clientId,
          ...(message.label ? { label: String(message.label).slice(0, 200) } : {}),
          conflicts: merged.conflicts,
        });
        return;
      }
      send(socket, { type: 'error', message: `Unknown message type` });
    });

    const cleanup = (): void => {
      if (!clients.delete(socket)) return;
      broadcast({ type: 'peers', peers: peerList() });
      broadcast({ type: 'presence', peers: peerList() });
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, options.host ?? '0.0.0.0', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port ?? 0;

  return {
    port,
    host: options.host ?? '0.0.0.0',
    wsUrl: `ws://127.0.0.1:${port}`,
    httpUrl: `http://127.0.0.1:${port}`,
    peerCount: () => clients.size,
    doc: () => structuredClone(currentDoc),
    revision: () => revision,
    close: async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
        if (persist) {
          await saveDocFolder(options.dir, currentDoc).catch(() => undefined);
        }
      }
      for (const socket of clients.keys()) {
        try {
          socket.close();
        } catch {
          // already gone
        }
      }
      clients.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
