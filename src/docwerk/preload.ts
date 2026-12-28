import { contextBridge, ipcRenderer } from 'electron';
import type { AgentLinkStatus } from '@shared/agentLink.js';
import type { Doc } from '@shared/doc.js';
import type { DocApi, DocCollabHostResult, DocExportDocxInput, DocExportResult, DocImportedImage, DocSessionState } from '@shared/docIpc.js';

function on<T>(channel: string, fn: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
}

const api: DocApi = {
  getDocState: (): Promise<DocSessionState | null> => ipcRenderer.invoke('doc:get'),
  openDoc: (): Promise<DocSessionState | null> => ipcRenderer.invoke('doc:open'),
  openDocPath: (path: string): Promise<DocSessionState | null> => ipcRenderer.invoke('doc:openPath', path),
  saveDoc: (doc: Doc): Promise<Doc> => ipcRenderer.invoke('doc:save', doc),
  saveTheme: (css: string): Promise<void> => ipcRenderer.invoke('doc:saveTheme', css),
  importImage: (): Promise<DocImportedImage | null> => ipcRenderer.invoke('doc:importImage'),
  exportDocx: (input: DocExportDocxInput): Promise<DocExportResult> => ipcRenderer.invoke('doc:exportDocx', input),
  exportHtml: (input: { html: string }): Promise<DocExportResult> => ipcRenderer.invoke('doc:exportHtml', input),
  exportPdf: (): Promise<DocExportResult> => ipcRenderer.invoke('doc:exportPdf'),
  collabHost: (port?: number): Promise<DocCollabHostResult> => ipcRenderer.invoke('doc:collabHost', port),
  collabStop: (): Promise<void> => ipcRenderer.invoke('doc:collabStop'),
  onDocState: (fn: (state: DocSessionState | null) => void): (() => void) => on('doc:state', fn),

  getAgentLinkStatus: (): Promise<AgentLinkStatus> => ipcRenderer.invoke('agentLink:status'),
  connectAgentLink: (input: string): Promise<AgentLinkStatus> => ipcRenderer.invoke('agentLink:connect', input),
  disconnectAgentLink: (): Promise<AgentLinkStatus> => ipcRenderer.invoke('agentLink:disconnect'),
  sendAgentPrompt: (text: string): Promise<void> => ipcRenderer.invoke('agentLink:send', text),
};

contextBridge.exposeInMainWorld('api', api);
