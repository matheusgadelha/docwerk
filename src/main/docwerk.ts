import { existsSync, statSync, watch, type FSWatcher } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, net, protocol } from 'electron';
import type { AgentLinkStatus } from '@shared/agentLink.js';
import type { Doc } from '@shared/doc.js';
import type { DocImportedImage, DocSessionState } from '@shared/docIpc.js';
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
let lastSavedDoc = '';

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
    lastSavedDoc = serializeDoc(next.doc);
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
            const raw = await readFile(join(dir, 'doc.json'), 'utf8');
            if (raw === lastSavedDoc) return;
            const loaded = await loadDocFolder(dir);
            current = loaded;
            lastSavedDoc = serializeDoc(loaded.doc);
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
      if (existsSync(join(arg, 'doc.json')) || statSync(arg).isDirectory()) return resolve(arg);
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

async function openDocumentFolder(dir: string): Promise<LoadedDoc | null> {
  try {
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
    lastSavedDoc = serializeDoc(saved);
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
  const fromArgv = docFromArgv([...(envOpen ? [envOpen] : []), ...process.argv]);
  if (fromArgv) await openDocumentFolder(fromArgv);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) win = createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
