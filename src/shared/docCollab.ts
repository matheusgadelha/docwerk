import type { Doc } from './doc.js';
import type { MergeConflict } from './docMerge.js';

/**
 * Wire protocol for DocWerk live collaboration. The server holds the
 * authoritative document and a short revision history so concurrent updates
 * from several editors can be merged three ways against the revision they
 * were based on. Messages are plain JSON over a WebSocket.
 */

export interface CollabPeer {
  clientId: string;
  name: string;
  color: string;
  blockId: string | null;
}

export type DocCollabClientMessage =
  | { type: 'hello'; clientId: string; name: string }
  | { type: 'update'; doc: Doc; baseRevision: number; label?: string }
  | { type: 'presence'; blockId: string | null };

export type DocCollabServerMessage =
  | { type: 'welcome'; revision: number; doc: Doc; you: CollabPeer; peers: CollabPeer[] }
  | { type: 'doc'; revision: number; doc: Doc; from: string; label?: string; conflicts: MergeConflict[] }
  | { type: 'peers'; peers: CollabPeer[] }
  | { type: 'presence'; peers: CollabPeer[] }
  | { type: 'resync'; revision: number; doc: Doc }
  | { type: 'error'; message: string };

export const COLLAB_COLORS = ['#3b82f6', '#e0463c', '#0f9d76', '#c2701a', '#8b5cf6', '#d946ef', '#0891b2', '#65a30d'];

export function colorForClient(clientId: string, offset = 0): string {
  let hash = 0;
  for (let index = 0; index < clientId.length; index++) hash = (hash * 31 + clientId.charCodeAt(index)) >>> 0;
  return COLLAB_COLORS[(hash + offset) % COLLAB_COLORS.length]!;
}

/** Append a local unique participant id. */
export function makeClientId(): string {
  return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
