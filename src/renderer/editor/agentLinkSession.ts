import type { AgentAnnotation, AgentLinkStatus } from '@shared/agentLink.js';
import { formatAgentPrompt } from '@shared/agentLink.js';

/**
 * Renderer-side face of the agent-session connection.
 *
 * The main process owns the session and any credentials; this module only
 * keeps the last status the renderer saw, so the agent panel and the comment
 * popover agree about whether "Send to agent" can send right now. Nothing
 * here is persisted.
 */
export interface AgentLinkRendererApi {
  status(): Promise<AgentLinkStatus>;
  connect(input: string): Promise<AgentLinkStatus>;
  disconnect(): Promise<AgentLinkStatus>;
  /** Sends prompt text to the connected session; rejects with a readable error. */
  send(text: string): Promise<void>;
}

let api: AgentLinkRendererApi | null = null;
let current: AgentLinkStatus = { connected: false };
let connectRequest: (() => void) | null = null;
const listeners = new Set<(status: AgentLinkStatus) => void>();

/** Called once by the desktop editor with the preload bridge. */
export function installAgentLink(rendererApi: AgentLinkRendererApi): void {
  api = rendererApi;
  void refreshAgentLinkStatus().catch(() => {});
}

/** Whether "Send to agent" exists in this window at all (desktop only). */
export function agentLinkAvailable(): boolean {
  return api !== null;
}

export function agentLinkStatus(): AgentLinkStatus {
  return current;
}

export function onAgentLinkStatus(listener: (status: AgentLinkStatus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next: AgentLinkStatus): void {
  current = next;
  for (const listener of listeners) listener(current);
}

export async function refreshAgentLinkStatus(): Promise<AgentLinkStatus> {
  if (!api) return current;
  publish(await api.status());
  return current;
}

export async function connectAgentLink(input: string): Promise<AgentLinkStatus> {
  if (!api) throw new Error('Agent sessions are only available in the desktop app.');
  publish(await api.connect(input));
  return current;
}

export async function disconnectAgentLink(): Promise<AgentLinkStatus> {
  if (!api) return current;
  publish(await api.disconnect());
  return current;
}

/** Send raw prompt text to the connected agent session. */
export async function sendAgentPromptText(text: string): Promise<void> {
  if (!api) throw new Error('Agent sessions are only available in the desktop app.');
  if (!current.connected) {
    throw new Error('No agent session is connected. Open Agent… and connect one first.');
  }
  await api.send(text);
}

/** Send one slide annotation as a prompt to the connected agent session. */
export async function sendAgentAnnotation(annotation: AgentAnnotation): Promise<void> {
  await sendAgentPromptText(formatAgentPrompt(annotation));
}

/**
 * What the comment popover calls when a person clicks "Send to agent"
 * without a session connected: the editor opens the agent panel and puts the
 * caret in the session field.
 */
export function setAgentLinkConnectRequest(request: (() => void) | null): void {
  connectRequest = request;
}

export function requestAgentLinkConnect(): void {
  connectRequest?.();
}

/** Turn an Electron ipcRenderer rejection into the sentence the person should read. */
export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim() || 'Something went wrong.';
}
