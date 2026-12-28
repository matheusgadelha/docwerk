import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseDoc, type Doc } from '@shared/doc.js';

export const DOC_FILE = 'doc.json';
export const DOC_THEME_FILE = 'theme.css';
export const DOC_ASSETS_DIR = 'assets';
export const DOC_EDIT_DIR = 'edit';

export const DEFAULT_DOC_THEME = `/* DocWerk theme: typography, colours and figure styles. The editor never rewrites this file. */

.doc {
  background: #f7f4ee;
  color: #141821;
  font-family: "Helvetica Neue", Inter, system-ui, -apple-system, sans-serif;
  font-size: 18px;
  line-height: 1.62;
}

.doc h1 {
  font-family: Charter, "Bitstream Charter", "Iowan Old Style", Palatino, Georgia, serif;
  font-size: 42px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.12;
  color: #10141d;
  margin: 0 0 14px;
}

.doc h2 {
  font-family: Charter, "Bitstream Charter", "Iowan Old Style", Palatino, Georgia, serif;
  font-size: 30px;
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.2;
  color: #10141d;
  margin: 34px 0 10px;
}

.doc h3 {
  font-family: Charter, "Bitstream Charter", "Iowan Old Style", Palatino, Georgia, serif;
  font-size: 23px;
  font-weight: 700;
  line-height: 1.25;
  color: #10141d;
  margin: 26px 0 8px;
}

.doc h4 {
  font-family: Charter, "Bitstream Charter", "Iowan Old Style", Palatino, Georgia, serif;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.3;
  color: #10141d;
  margin: 20px 0 6px;
}

.doc p { margin: 0 0 14px; }
.doc a { color: #1d5fa8; text-decoration: underline; text-underline-offset: 2px; }

.doc blockquote {
  margin: 18px 0;
  padding: 4px 0 4px 18px;
  border-left: 3px solid #c9bfa9;
  color: #4b5565;
  font-style: italic;
}

.doc .callout {
  margin: 18px 0;
  padding: 14px 18px;
  border-radius: 12px;
  border: 1px solid #d9d2c2;
  background: #fffdf8;
}

.doc .callout-note { border-left: 4px solid #3b82f6; }
.doc .callout-tip { border-left: 4px solid #0f766e; }
.doc .callout-warning { border-left: 4px solid #b6552d; background: #fff8f2; }

.doc pre {
  margin: 18px 0;
  padding: 16px 18px;
  overflow-x: auto;
  border-radius: 12px;
  background: #111827;
  color: #e5e7eb;
  font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace;
  font-size: 13.5px;
  line-height: 1.55;
}

.doc code {
  font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace;
  font-size: 0.9em;
  background: rgba(148, 178, 255, 0.13);
  border-radius: 4px;
  padding: 0.08em 0.32em;
}

.doc pre code { background: none; padding: 0; font-size: inherit; }

.doc table {
  width: 100%;
  border-collapse: collapse;
  margin: 18px 0;
  font-size: 15px;
}

.doc th, .doc td {
  border: 1px solid #d9d2c2;
  padding: 8px 10px;
  text-align: left;
  vertical-align: top;
}

.doc th { background: #efe9dc; font-weight: 700; }

.doc .figure-caption, .doc .table-caption {
  margin-top: 8px;
  color: #5c6475;
  font-size: 13.5px;
  line-height: 1.45;
}

.doc .figure-block { margin: 24px 0; }
.doc .figure-canvas { border-radius: 14px; }

.doc .toc { margin: 18px 0 26px; padding: 14px 18px; border-radius: 12px; background: #fffdf8; border: 1px solid #e4ddcf; }
.doc .toc-title { font-weight: 700; margin-bottom: 6px; }
.doc .toc ol { list-style: none; padding: 0; margin: 0; }
.doc .toc li { margin: 3px 0; }
.doc .toc a { color: #263042; text-decoration: none; }
.doc .toc-level-2 { padding-left: 18px; }
.doc .toc-level-3 { padding-left: 36px; }
.doc .toc-level-4 { padding-left: 54px; }
`;

export interface LoadedDoc {
  dir: string;
  doc: Doc;
  themeCss: string;
}

export async function loadDocFolder(dir: string): Promise<LoadedDoc> {
  const full = resolve(dir);
  const docPath = join(full, DOC_FILE);
  let raw: string;
  try {
    raw = await readFile(docPath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error(`No ${DOC_FILE} in ${full}`);
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Could not parse ${docPath}: ${(error as Error).message}`);
  }
  const doc = parseDoc(parsed);
  let themeCss = DEFAULT_DOC_THEME;
  try {
    themeCss = await readFile(join(full, doc.theme), 'utf8');
  } catch {
    // Fall back to the built-in theme.
  }
  return { dir: full, doc, themeCss };
}

async function writeAtomic(path: string, contents: string): Promise<void> {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, contents, 'utf8');
  await rename(temp, path);
}

export function serializeDoc(doc: Doc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export async function saveDocFolder(dir: string, doc: Doc): Promise<Doc> {
  const full = resolve(dir);
  const parsed = parseDoc(doc);
  await writeAtomic(join(full, DOC_FILE), serializeDoc(parsed));
  return parsed;
}

export async function saveDocTheme(dir: string, css: string): Promise<void> {
  await writeAtomic(join(resolve(dir), DOC_THEME_FILE), css);
}

export async function ensureDocFolder(dir: string, title?: string): Promise<LoadedDoc> {
  const full = resolve(dir);
  if (existsSync(join(full, DOC_FILE))) return loadDocFolder(full);
  await mkdir(join(full, DOC_ASSETS_DIR), { recursive: true });
  await mkdir(join(full, DOC_EDIT_DIR), { recursive: true });
  const { emptyDoc } = await import('@shared/doc.js');
  const doc = emptyDoc(title ?? full.split(/[\\/]/).filter(Boolean).pop() ?? 'Untitled document');
  await saveDocFolder(full, doc);
  await writeAtomic(join(full, DOC_THEME_FILE), DEFAULT_DOC_THEME);
  return { dir: full, doc, themeCss: DEFAULT_DOC_THEME };
}
