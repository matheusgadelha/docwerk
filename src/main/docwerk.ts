import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, net, protocol } from 'electron';
import type { AgentLinkStatus } from '@shared/agentLink.js';
import type { Doc } from '@shared/doc.js';
import type { DocCollabHostResult, DocExportDocxInput, DocExportResult, DocImportedImage, DocSessionState } from '@shared/docIpc.js';
import { buildDocx } from '@shared/docx.js';
import { figureToSvg } from '@shared/docFigures.js';
import { startDocCollabServer, type RunningDocCollabServer } from '../server/docCollabServer.js';
import { AgentLinkClient } from './agentLinkClient.js';
import { writeDocGuide } from './docGuide.js';
import {
  ensureDocFolder,
  loadDocFolder,
  saveDocFolder,
  saveDocTheme,
  serializeDoc,
  type LoadedDoc,
} from './docStore.js';

/**
 * DocWerk main process: one window on one document folder at a time. It owns
 * doc.json / theme.css on disk, serves `doc://asset/...` URLs for images and
 * themes, and hosts the shared agent-link connection (OpenCode or Pi).
 */

const HEADLESS_TEST = process.env.DECKWERK_HEADLESS_TEST === '1';
const agentLink = new AgentLinkClient();

let win: BrowserWindow | null = null;
let current: LoadedDoc | null = null;
let docWatcher: FSWatcher | null = null;
let collabServer: RunningDocCollabServer | null = null;

app.setName('DocWerk');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'doc',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

function sendDocState(): void {
  if (win && !win.isDestroyed()) win.webContents.send('doc:state', current);
}

function setCurrent(next: LoadedDoc | null): DocSessionState | null {
  current = next;
  if (next) {
    watchDocumentFolder(next.dir);
  } else {
    docWatcher?.close();
    docWatcher = null;
  }
  sendDocState();
  return next;
}

/** Reload doc.json / theme.css when an external tool (doc-agent, editor) changes them. */
function watchDocumentFolder(dir: string): void {
  docWatcher?.close();
  docWatcher = null;
  let docTimer: NodeJS.Timeout | null = null;
  let themeTimer: NodeJS.Timeout | null = null;
  try {
    docWatcher = watch(dir, (_event, filename) => {
      const name = filename ? String(filename) : '';
      if (name === 'doc.json') {
        if (docTimer) clearTimeout(docTimer);
        docTimer = setTimeout(async () => {
          try {
            if (!current || current.dir !== dir) return;
            const loaded = await loadDocFolder(dir);
            const canonical = serializeDoc(loaded.doc);
            // Compare canonical documents so our own saves (or formatting-only
            // differences) never look like an external edit racing typing.
            if (current && canonical === serializeDoc(current.doc)) return;
            current = loaded;
            sendDocState();
          } catch {
            // Mid-write; the next watch event retries.
          }
        }, 180);
      } else if (name === 'theme.css') {
        if (themeTimer) clearTimeout(themeTimer);
        themeTimer = setTimeout(async () => {
          try {
            if (!current || current.dir !== dir) return;
            const css = await readFile(join(dir, 'theme.css'), 'utf8');
            if (css === current.themeCss) return;
            current.themeCss = css;
            sendDocState();
          } catch {
            // Deleted or mid-write; keep the last good theme.
          }
        }, 120);
      }
    });
  } catch {
    docWatcher = null;
  }
}

function docFromArgv(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (!arg || arg.startsWith('-')) continue;
    try {
      if (!existsSync(arg)) continue;
      if (existsSync(join(arg, 'doc.json'))) return resolve(arg);
    } catch {
      // Not a path; keep looking.
    }
  }
  return null;
}

function registerDocProtocol(): void {
  protocol.handle('doc', async (request) => {
    try {
      if (!current) return new Response('No document is open', { status: 404 });
      const url = new URL(request.url);
      const relative = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      const dir = resolve(current.dir);
      const filePath = resolve(dir, relative);
      if (filePath !== dir && !filePath.startsWith(dir + sep)) {
        return new Response('Forbidden', { status: 403 });
      }
      return await net.fetch(pathToFileURL(filePath).href);
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1500,
    height: 980,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#16161e',
    show: false,
    title: 'DocWerk',
    webPreferences: {
      backgroundThrottling: !HEADLESS_TEST,
      offscreen: HEADLESS_TEST,
      preload: join(import.meta.dirname, '../preload/preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const protocolName = new URL(url).protocol;
      if ((protocolName === 'http:' || protocolName === 'https:') && !HEADLESS_TEST) {
        void import('electron').then(({ shell }) => shell.openExternal(url)).catch(() => {});
      }
    } catch {
      // Invalid URL; stay closed.
    }
    return { action: 'deny' };
  });
  window.once('ready-to-show', () => {
    if (!HEADLESS_TEST) window.show();
  });
  window.on('closed', () => {
    if (win === window) win = null;
  });
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) void window.loadURL(`${devUrl}/docwerk/index.html`);
  else void window.loadFile(join(import.meta.dirname, '../renderer/docwerk/index.html'));
  return window;
}

async function stopCollabServer(): Promise<void> {
  if (!collabServer) return;
  const server = collabServer;
  collabServer = null;
  await server.close().catch(() => undefined);
}

function collabUrls(port: number): string[] {
  const urls = [`ws://127.0.0.1:${port}`];
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const entry of list ?? []) {
        if (entry.family === 'IPv4' && !entry.internal) urls.push(`ws://${entry.address}:${port}`);
      }
    }
  } catch {
    // Interface enumeration unavailable; the local URL still works.
  }
  return urls;
}

async function openDocumentFolder(dir: string): Promise<LoadedDoc | null> {
  try {
    await stopCollabServer();
    const loaded = existsSync(join(dir, 'doc.json'))
      ? await loadDocFolder(dir)
      : await ensureDocFolder(dir);
    setCurrent(loaded);
    void writeDocGuide(loaded.dir).catch((error) => console.error('Could not write AGENTS.md:', error));
    if (win && !win.isDestroyed()) win.setTitle(`DocWerk — ${loaded.doc.title}`);
    return loaded;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (win && !win.isDestroyed() && !HEADLESS_TEST) {
      await dialog.showMessageBox(win, { type: 'error', message: 'Could not open document', detail: message });
    } else {
      console.error(message);
    }
    return null;
  }
}


function exportBaseName(): string {
  const title = current?.doc.title || 'Untitled document';
  return title.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';
}

const EXPORT_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif',
};

function assetDataUriForExport(src: string): string | undefined {
  try {
    if (!current) return undefined;
    const root = resolve(current.dir);
    const path = resolve(root, src);
    if (path !== root && !path.startsWith(root + sep)) return undefined;
    const bytes = readFileSync(path);
    const mime = EXPORT_IMAGE_MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return undefined;
  }
}

async function askExportPath(extension: string, filterName: string): Promise<string | null> {
  if (!win) return null;
  const result = await dialog.showSaveDialog(win, {
    title: `Export ${filterName}`,
    defaultPath: join(app.getPath('documents'), `${exportBaseName()}${extension}`),
    filters: [{ name: filterName, extensions: [extension.slice(1)] }],
  });
  if (result.canceled || !result.filePath) return null;
  return result.filePath;
}

async function exportDocxHandler(input: DocExportDocxInput | undefined): Promise<DocExportResult> {
  if (!current) throw new Error('No document is open');
  const file = await askExportPath('.docx', 'Word document');
  if (!file) return { status: 'cancelled' };
  const figures = new Map<string, { svg?: string; png?: Uint8Array }>();
  for (const block of current.doc.blocks) {
    if (block.type !== 'figure') continue;
    const supplied = input?.figures?.[block.id];
    const svg = supplied?.svg ?? figureToSvg(block.canvas, { resolveImage: assetDataUriForExport });
    const png = supplied?.pngBase64 ? Buffer.from(supplied.pngBase64, 'base64') : undefined;
    figures.set(block.id, { svg, ...(png ? { png } : {}) });
  }
  const headingPages = input?.headingPages?.length ? new Map(input.headingPages) : undefined;
  const bytes = buildDocx(current.doc, { figures, headingPages });
  await writeFile(file, Buffer.from(bytes));
  return { status: 'saved', file };
}

async function exportHtmlHandler(input: { html: string }): Promise<DocExportResult> {
  if (!current) throw new Error('No document is open');
  if (!input || typeof input.html !== 'string') throw new Error('Missing HTML content');
  const file = await askExportPath('.html', 'HTML document');
  if (!file) return { status: 'cancelled' };
  await writeFile(file, input.html, 'utf8');
  return { status: 'saved', file };
}

async function exportPdfHandler(): Promise<DocExportResult> {
  if (!current || !win) throw new Error('No document is open');
  const file = await askExportPath('.pdf', 'PDF document');
  if (!file) return { status: 'cancelled' };
  const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
  await writeFile(file, pdf);
  return { status: 'saved', file };
}

function registerIpc(): void {
  ipcMain.handle('doc:get', (): DocSessionState | null => current);
  ipcMain.handle('doc:open', async (): Promise<DocSessionState | null> => {
    if (!win) return null;
    const picked = await dialog.showOpenDialog(win, {
      title: 'Open a DocWerk document folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const loaded = await openDocumentFolder(picked.filePaths[0]!);
    return loaded;
  });
  ipcMain.handle('doc:openPath', async (_event, path: unknown): Promise<DocSessionState | null> => {
    if (typeof path !== 'string' || !path.trim()) return null;
    return openDocumentFolder(resolve(path));
  });
  ipcMain.handle('doc:save', async (_event, doc: Doc): Promise<Doc> => {
    if (!current) throw new Error('No document is open');
    const saved = await saveDocFolder(current.dir, doc);
    current.doc = saved;
    if (win && !win.isDestroyed()) win.setTitle(`DocWerk — ${saved.title}`);
    return saved;
  });
  ipcMain.handle('doc:saveTheme', async (_event, css: unknown): Promise<void> => {
    if (!current) throw new Error('No document is open');
    if (typeof css !== 'string') throw new Error('Theme CSS must be text');
    await saveDocTheme(current.dir, css);
    current.themeCss = css;
  });
  ipcMain.handle('doc:importImage', async (): Promise<DocImportedImage | null> => {
    if (!current || !win) return null;
    const picked = await dialog.showOpenDialog(win, {
      title: 'Insert image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const source = picked.filePaths[0]!;
    const assetsDir = join(current.dir, 'assets');
    await mkdir(assetsDir, { recursive: true });
    const ext = extname(source);
    const stem = basename(source, ext).replace(/[^a-zA-Z0-9._-]+/g, '-');
    let name = `${stem}${ext}`;
    let destination = join(assetsDir, name);
    for (let n = 2; existsSync(destination); n++) {
      name = `${stem}-${n}${ext}`;
      destination = join(assetsDir, name);
    }
    await copyFile(source, destination);
    return { src: `assets/${name}`, name };
  });

  ipcMain.handle('doc:exportDocx', (_event, input: unknown) => exportDocxHandler((input ?? {}) as DocExportDocxInput));
  ipcMain.handle('doc:exportHtml', (_event, input: unknown) => exportHtmlHandler((input ?? {}) as { html: string }));
  ipcMain.handle('doc:exportPdf', () => exportPdfHandler());


  ipcMain.handle('doc:collabHost', async (_event, port: unknown): Promise<DocCollabHostResult> => {
    if (!current) throw new Error('No document is open');
    if (collabServer) return { port: collabServer.port, urls: collabUrls(collabServer.port) };
    const requested = typeof port === 'number' && Number.isInteger(port) && port > 0 ? port : undefined;
    // The editor saves merged documents through the normal doc:save path;
    // the server does not write doc.json behind it (that would race typing).
    collabServer = await startDocCollabServer({ dir: current.dir, port: requested, persist: false });
    return { port: collabServer.port, urls: collabUrls(collabServer.port) };
  });
  ipcMain.handle('doc:collabStop', async (): Promise<void> => {
    await stopCollabServer();
  });

  // Shared agent-link connection (OpenCode HTTP or Pi bridge extension).
  ipcMain.handle('agentLink:status', (): AgentLinkStatus => agentLink.status());
  ipcMain.handle('agentLink:connect', (_event, input: unknown) =>
    agentLink.connect(typeof input === 'string' ? input : ''));
  ipcMain.handle('agentLink:disconnect', () => agentLink.disconnect());
  ipcMain.handle('agentLink:send', (_event, text: unknown) => agentLink.send(typeof text === 'string' ? text : ''));
}

app.whenReady().then(async () => {
  registerDocProtocol();
  registerIpc();
  win = createWindow();
  const envOpen = process.env.DOCWERK_OPEN ?? process.env.DOCWERK_DOC ?? '';
  if (envOpen && existsSync(envOpen)) await openDocumentFolder(resolve(envOpen));
  else {
    const fromArgv = docFromArgv(process.argv);
    if (fromArgv) await openDocumentFolder(fromArgv);
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) win = createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
