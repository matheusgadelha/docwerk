import type { Doc } from './doc.js';

export interface DocSessionState {
  dir: string;
  doc: Doc;
  themeCss: string;
}

export interface DocImportedImage {
  /** Path relative to the document folder, ready for `doc://asset/<src>`. */
  src: string;
  name: string;
}

export interface DocExportFigure {
  svg?: string;
  /** Raw base64 PNG fallback for Word versions without SVG support. */
  pngBase64?: string;
}

export interface DocExportDocxInput {
  headingPages?: Array<[string, number]>;
  figures?: Record<string, DocExportFigure>;
}

export interface DocExportResult {
  status: 'saved' | 'cancelled';
  file?: string;
}

export interface DocCollabHostResult {
  port: number;
  urls: string[];
}

/** The bridge exposed to the DocWerk renderer by the preload script. */
export interface DocApi {
  getDocState(): Promise<DocSessionState | null>;
  openDoc(): Promise<DocSessionState | null>;
  openDocPath(path: string): Promise<DocSessionState | null>;
  saveDoc(doc: Doc): Promise<Doc>;
  saveTheme(css: string): Promise<void>;
  importImage(): Promise<DocImportedImage | null>;
  exportDocx(input: DocExportDocxInput): Promise<DocExportResult>;
  exportHtml(input: { html: string }): Promise<DocExportResult>;
  exportPdf(): Promise<DocExportResult>;
  collabHost(port?: number): Promise<DocCollabHostResult>;
  collabStop(): Promise<void>;
  onDocState(fn: (state: DocSessionState | null) => void): () => void;

  /** Agent sessions (OpenCode or Pi) — the shared agent-link contract. */
  getAgentLinkStatus(): Promise<import('./agentLink.js').AgentLinkStatus>;
  connectAgentLink(input: string): Promise<import('./agentLink.js').AgentLinkStatus>;
  disconnectAgentLink(): Promise<import('./agentLink.js').AgentLinkStatus>;
  sendAgentPrompt(text: string): Promise<void>;
}
