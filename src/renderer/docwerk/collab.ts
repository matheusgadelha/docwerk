import type { Doc } from '@shared/doc.js';
import { makeClientId, type CollabPeer, type DocCollabClientMessage, type DocCollabServerMessage } from '@shared/docCollab.js';
import { mergeDoc } from '@shared/docMerge.js';

export type CollabConnectionState = 'disconnected' | 'connecting' | 'connected';

export interface DocCollabHooks {
  getDoc(): Doc;
  /** Adopt a merged document; called synchronously and must update getDoc(). */
  setDoc(doc: Doc, info: { from: string; label?: string; conflicts: number }): void;
  onState(): void;
  setStatus(message: string): void;
}

function sameDoc(a: Doc | null, b: Doc | null): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Live collaboration client: connects to a DocWerk collaboration server over
 * WebSocket, merges remote documents three ways and serialises pushes so only
 * one update is in flight at a time.
 */
export class DocCollabClient {
  state: CollabConnectionState = 'disconnected';
  readonly clientId = makeClientId();
  name = 'Guest';
  peers: CollabPeer[] = [];
  error: string | null = null;
  url: string | null = null;

  private ws: WebSocket | null = null;
  private baseDoc: Doc | null = null;
  private revision = 0;
  private pushing = false;
  private pending: Doc | null = null;
  private pushTimer: number | null = null;
  private readonly hooks: DocCollabHooks;

  constructor(hooks: DocCollabHooks) {
    this.hooks = hooks;
  }

  connect(rawUrl: string, name: string): void {
    this.disconnect(true);
    let url = rawUrl.trim();
    if (!url) {
      this.error = 'Enter a collaboration server address.';
      this.state = 'disconnected';
      this.hooks.onState();
      return;
    }
    if (url.startsWith('http://')) url = `ws://${url.slice('http://'.length)}`;
    else if (url.startsWith('https://')) url = `wss://${url.slice('https://'.length)}`;
    else if (!/^wss?:\/\//i.test(url)) url = `ws://${url}`;
    this.url = url;
    this.name = name.trim() || 'Guest';
    this.error = null;
    this.peers = [];
    this.state = 'connecting';
    this.hooks.onState();
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.state = 'disconnected';
      this.hooks.onState();
      return;
    }
    this.ws = socket;
    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.send({ type: 'hello', clientId: this.clientId, name: this.name });
    };
    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      let message: DocCollabServerMessage;
      try {
        message = JSON.parse(String(event.data)) as DocCollabServerMessage;
      } catch {
        return;
      }
      this.handleMessage(message);
    };
    socket.onerror = () => {
      if (this.ws !== socket) return;
      if (this.state === 'connecting') this.error = `Could not connect to ${url}`;
    };
    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      const wasConnected = this.state === 'connected';
      this.state = 'disconnected';
      this.peers = [];
      this.baseDoc = null;
      this.pending = null;
      this.pushing = false;
      if (wasConnected) this.error = 'Disconnected from the collaboration session.';
      this.hooks.onState();
    };
  }

  disconnect(silent = false): void {
    if (this.pushTimer !== null) {
      window.clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // already closed
      }
    }
    this.baseDoc = null;
    this.pending = null;
    this.pushing = false;
    this.revision = 0;
    this.peers = [];
    this.state = 'disconnected';
    if (!silent) this.hooks.onState();
  }

  private send(message: DocCollabClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private handleMessage(message: DocCollabServerMessage): void {
    switch (message.type) {
      case 'welcome': {
        const local = this.hooks.getDoc();
        this.baseDoc = structuredClone(message.doc);
        this.revision = message.revision;
        this.peers = message.peers;
        this.state = 'connected';
        this.error = null;
        this.pushing = false;
        if (!sameDoc(local, message.doc)) {
          this.hooks.setDoc(structuredClone(message.doc), { from: 'server', conflicts: 0 });
        }
        this.hooks.setStatus('Connected to collaboration session');
        this.hooks.onState();
        break;
      }
      case 'doc': {
        const local = this.hooks.getDoc();
        const base = this.baseDoc ?? message.doc;
        let merged;
        try {
          merged = mergeDoc(base, local, message.doc);
        } catch (error) {
          this.error = `Merge failed: ${error instanceof Error ? error.message : String(error)}`;
          this.hooks.setStatus(this.error);
          this.hooks.onState();
          break;
        }
        this.baseDoc = structuredClone(message.doc);
        this.revision = message.revision;
        this.pushing = false;
        if (!sameDoc(merged.doc, local)) {
          this.hooks.setDoc(merged.doc, {
            from: message.from === this.clientId ? 'server' : message.from,
            ...(message.label ? { label: message.label } : {}),
            conflicts: message.conflicts.length,
          });
        }
        if (message.from !== this.clientId && message.conflicts.length > 0) {
          this.hooks.setStatus(`Merged a concurrent edit with ${message.conflicts.length} conflict${message.conflicts.length === 1 ? '' : 's'}`);
        }
        const now = this.hooks.getDoc();
        if (!sameDoc(now, this.baseDoc)) {
          this.pending = now;
          this.schedulePushTimer();
        } else {
          this.pending = null;
        }
        this.hooks.onState();
        break;
      }
      case 'resync': {
        this.baseDoc = structuredClone(message.doc);
        this.revision = message.revision;
        this.pushing = false;
        this.pending = null;
        this.hooks.setDoc(structuredClone(message.doc), { from: 'server', conflicts: 0 });
        this.hooks.onState();
        break;
      }
      case 'peers':
      case 'presence': {
        this.peers = message.peers;
        this.hooks.onState();
        break;
      }
      case 'error': {
        this.error = message.message;
        this.hooks.setStatus(message.message);
        this.hooks.onState();
        break;
      }
    }
  }

  /** Queue the current document for pushing (debounced; ignored while disconnected). */
  schedulePush(doc: Doc): void {
    if (this.state !== 'connected') return;
    this.pending = doc;
    this.schedulePushTimer();
  }

  private schedulePushTimer(): void {
    if (this.pushTimer !== null) window.clearTimeout(this.pushTimer);
    this.pushTimer = window.setTimeout(() => {
      this.pushTimer = null;
      this.trySend();
    }, 120);
  }

  private trySend(): void {
    if (this.state !== 'connected' || this.pushing || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const doc = this.pending;
    if (!doc) return;
    if (this.baseDoc && sameDoc(doc, this.baseDoc)) {
      this.pending = null;
      return;
    }
    this.pending = null;
    this.pushing = true;
    this.send({ type: 'update', doc, baseRevision: this.revision });
  }

  sendPresence(blockId: string | null): void {
    if (this.state === 'connected') this.send({ type: 'presence', blockId });
  }

  peerName(clientId: string): string {
    if (clientId === this.clientId) return this.name || 'You';
    return this.peers.find((peer) => peer.clientId === clientId)?.name ?? 'Collaborator';
  }
}
