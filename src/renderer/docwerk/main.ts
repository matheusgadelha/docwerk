import 'katex/dist/katex.min.css';
import './style.css';
import type { Citation, Doc, DocBlock, FigureBlock, TableBlock } from '@shared/doc.js';
import { blockPlainText, emptyDoc, makeBlockId, newBlock, pageCssSize, pageDimensions, parseDocBlock } from '@shared/doc.js';
import { docOutline } from '@shared/docRefs.js';
import { citationLabel } from '@shared/docCitations.js';
import type { DocApi, DocCollabHostResult, DocExportDocxInput, DocExportFigure, DocSessionState } from '@shared/docIpc.js';
import { figureToSvg } from '@shared/docFigures.js';
import { normalizeRowGroups, unstackBlock } from '@shared/docLayout.js';
import { AgentPanel } from '../editor/agentPanel.js';
import { AgentLinkCard } from '../editor/agentLinkCard.js';
import { installAgentLink, setAgentLinkConnectRequest } from '../editor/agentLinkSession.js';
import {
  AGENT_ICON,
  COMMENT_ICON,
  COPY_ICON,
  DOWN_ICON,
  EXPORT_ICON,
  FILE_ICON,
  PENCIL_ICON,
  PLUS_ICON,
  SHARE_ICON,
  TRASH_ICON,
  UP_ICON,
  iconButton,
} from '../editor/icons.js';
import { renderDocumentBlocks, applyReferences, applyCommentHighlights, focusRequestedBlock, captureDocumentFocus } from './blocks.js';
import { renderPaginatedBlocks } from './pages.js';
import { DocComments, setCommentDocDir } from './comments.js';
import { DocCollabClient } from './collab.js';
import { CollabPanel } from './collabPanel.js';
import { formatInline } from './text.js';
import type { CommentRangeAnchor, DocViewContext, FocusRequest, UpdateOptions } from './context.js';

const api = (window as unknown as { api: DocApi }).api;

let dir: string | null = null;
let doc: Doc = emptyDoc();
let themeCss = '';
let selectedBlockId: string | null = null;
let editingFigureId: string | null = null;
let undoStack: Doc[] = [];
let redoStack: Doc[] = [];
let dirty = false;
let saving = false;
let saveTimer: number | null = null;
let statusMessage: string | null = null;
let statusTimer: number | null = null;
let viewMode: 'pages' | 'flow' = 'pages';
let pageCount = 0;
let repaginateTimer: number | null = null;

interface PendingSelection {
  blockId: string;
  range: CommentRangeAnchor;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}
let lastSelection: PendingSelection | null = null;
let lastCaret: { blockId: string; host: HTMLElement; range: Range } | null = null;
let lastHeadingPages = new Map<string, number>();
let lastFootnoteCount = 0;
let hosting: DocCollabHostResult | null = null;
let collab: DocCollabClient | null = null;
let collabPanel: CollabPanel | null = null;
let shareButton: HTMLButtonElement | null = null;
let collabWasConnected = false;
let citePopover: HTMLElement | null = null;

function describeSelection(): PendingSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!page.contains(range.commonAncestorContainer)) return null;
  const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? (range.startContainer as HTMLElement)
    : range.startContainer.parentElement;
  const host = startEl?.closest<HTMLElement>('[data-doc-edit="true"][contenteditable="true"]');
  if (!host || !page.contains(host)) return null;
  const wrapper = host.closest<HTMLElement>('[data-block-id]');
  const blockId = wrapper?.dataset.blockId;
  if (!blockId) return null;
  const quote = selection.toString();
  if (!quote.trim()) return null;
  const text = host.textContent ?? '';
  const before = document.createRange();
  before.selectNodeContents(host);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  const end = start + quote.length;
  const rect = range.getBoundingClientRect();
  const fallback = host.getBoundingClientRect();
  const box = rect.width || rect.height ? rect : fallback;
  return {
    blockId,
    range: {
      quote,
      prefix: text.slice(Math.max(0, start - 24), start),
      suffix: text.slice(end, end + 24),
      start,
      end,
    },
    rect: { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height },
  };
}

function describeCaret(): { blockId: string; host: HTMLElement; range: Range } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!page.contains(range.startContainer) || !page.contains(range.endContainer)) return null;
  const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? (range.startContainer as HTMLElement)
    : range.startContainer.parentElement;
  const host = startEl?.closest<HTMLElement>('[data-doc-edit="true"][contenteditable="true"]');
  if (!host || !page.contains(host)) return null;
  const wrapper = host.closest<HTMLElement>('[data-block-id]');
  if (!wrapper?.dataset.blockId) return null;
  return { blockId: wrapper.dataset.blockId, host, range: range.cloneRange() };
}

document.addEventListener('selectionchange', () => {
  const described = describeSelection();
  if (described) lastSelection = described;
  const caret = describeCaret();
  if (caret) lastCaret = caret;
});

function openCommentForSelection(): void {
  const current = describeSelection() ?? lastSelection;
  if (current && doc.blocks.some((block) => block.id === current.blockId)) {
    lastSelection = current;
    ctx.openComments(current.blockId, current.rect as DOMRect, { range: current.range });
    return;
  }
  if (selectedBlockId) {
    const wrapper = page.querySelector<HTMLElement>(`.block[data-block-id="${CSS.escape(selectedBlockId)}"]`);
    if (wrapper) ctx.openComments(selectedBlockId, wrapper.getBoundingClientRect());
    return;
  }
  setStatusMessage('Select text or a block to comment on');
}

const page = document.getElementById('doc-page') as HTMLElement;
const themeStyle = document.getElementById('doc-theme') as HTMLStyleElement;
const printStyle = document.getElementById('page-print-style') as HTMLStyleElement;
const outlineHost = document.getElementById('outline') as HTMLElement;
const inspectorHost = document.getElementById('inspector') as HTMLElement;
const statusLeft = document.getElementById('status-left') as HTMLElement;
const statusRight = document.getElementById('status-right') as HTMLElement;
const toolbarCenter = document.getElementById('toolbar-center') as HTMLElement;
const toolbarRight = document.getElementById('toolbar-right') as HTMLElement;
const docTitleEl = document.getElementById('doc-title') as HTMLElement;

let comments: DocComments;
let agentButton: HTMLButtonElement | null = null;

const ctx: DocViewContext = {
  get doc() { return doc; },
  assetUrl: (src) => `doc://asset/${src.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`,
  checkpoint,
  selectBlock,
  updateBlock,
  patchBlock,
  transact,
  openComments: (blockId, anchor, options) => comments?.open(blockId, anchor, options),
  get editingFigureId() { return editingFigureId; },
  setFigureEditing,
  changeFigure,
  importImage,
  setStatus,
  figureBlock: (blockId) => {
    const block = doc.blocks.find((candidate) => candidate.id === blockId);
    return block?.type === 'figure' ? block : null;
  },
};

// --- document mutations ----------------------------------------------------

function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function checkpoint(): void {
  if (undoStack.length && jsonEqual(undoStack[undoStack.length - 1], doc)) return;
  undoStack.push(structuredClone(doc));
  if (undoStack.length > 120) undoStack.shift();
  redoStack = [];
}

function transact(mutate: (draft: Doc) => void, options: { history?: boolean; render?: boolean; focus?: FocusRequest } = {}): void {
  if (options.history !== false) checkpoint();
  const draft = structuredClone(doc);
  mutate(draft);
  doc = draft;
  scheduleSave();
  if (options.render !== false) {
    renderDoc(options.focus);
  } else {
    renderOutline();
    updateStatus();
    if (options.focus) focusRequestedBlock(page, options.focus);
  }
}

function updateBlock(block: DocBlock, options: UpdateOptions & { focus?: FocusRequest } = {}): void {
  const index = doc.blocks.findIndex((candidate) => candidate.id === block.id);
  if (index < 0) return;
  if (options.render !== false) {
    transact((draft) => {
      const at = draft.blocks.findIndex((candidate) => candidate.id === block.id);
      if (at >= 0) draft.blocks[at] = block;
    }, { history: options.history, render: true, focus: options.focus });
    return;
  }
  if (options.history !== false) checkpoint();
  doc.blocks[index] = block;
  scheduleSave();
  if (block.type === 'heading') renderOutline();
  updateStatus();
  scheduleRepaginate();
  if (options.focus) focusRequestedBlock(page, options.focus);
}

function patchBlock(blockId: string, updater: (block: DocBlock) => DocBlock, options: UpdateOptions & { focus?: FocusRequest } = {}): void {
  const current = doc.blocks.find((candidate) => candidate.id === blockId);
  if (!current) return;
  const next = updater(current);
  if (jsonEqual(current, next)) return;
  updateBlock(next, options);
}

function changeFigure(blockId: string, canvas: FigureBlock['canvas'], options: UpdateOptions = {}): void {
  const block = doc.blocks.find((candidate) => candidate.id === blockId);
  if (!block || block.type !== 'figure') return;
  updateBlock({ ...block, canvas }, { history: options.history ?? true, render: false });
}

async function importImage(): Promise<string | null> {
  const result = await api.importImage();
  return result?.src ?? null;
}

function syncFigureFocusBackdrop(): void {
  const existing = document.getElementById('fig-focus-backdrop');
  if (!editingFigureId || !dir) {
    existing?.remove();
    return;
  }
  const backdrop = existing ?? document.createElement('div');
  if (!existing) {
    backdrop.id = 'fig-focus-backdrop';
    backdrop.className = 'fig-focus-backdrop';
    backdrop.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    backdrop.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      setFigureEditing(null);
    });
    document.body.append(backdrop);
  }
  const scrollRect = document.getElementById('doc-scroll')?.getBoundingClientRect();
  if (scrollRect) {
    backdrop.style.top = `${Math.round(scrollRect.top)}px`;
    backdrop.style.left = `${Math.round(scrollRect.left)}px`;
    backdrop.style.width = `${Math.round(scrollRect.width)}px`;
    backdrop.style.height = `${Math.round(scrollRect.height)}px`;
  }
}

function setFigureEditing(blockId: string | null): void {
  editingFigureId = blockId;
  if (blockId) selectedBlockId = blockId;
  renderDoc();
}

function duplicateBlock(block: DocBlock): void {
  const copy = structuredClone(block);
  copy.id = makeBlockId();
  delete copy.comments;
  delete copy.rowGroup;
  delete copy.colWeight;
  if (copy.type === 'figure') {
    copy.canvas.elements = copy.canvas.elements.map((element, index) => ({ ...element, id: `${element.id}-copy-${index}` }));
  }
  transact((draft) => {
    const at = draft.blocks.findIndex((candidate) => candidate.id === block.id);
    draft.blocks.splice(at + 1, 0, copy);
  }, { focus: { blockId: copy.id } });
  selectedBlockId = copy.id;
}

function deleteBlock(blockId: string): void {
  const index = doc.blocks.findIndex((candidate) => candidate.id === blockId);
  if (index < 0) return;
  const neighbor = doc.blocks[index + 1] ?? doc.blocks[index - 1] ?? null;
  if (editingFigureId === blockId) editingFigureId = null;
  transact((draft) => {
    draft.blocks = draft.blocks.filter((candidate) => candidate.id !== blockId);
    normalizeRowGroups(draft);
  }, { focus: neighbor ? { blockId: neighbor.id } : undefined });
  selectedBlockId = neighbor?.id ?? null;
  if (selectedBlockId) selectBlock(selectedBlockId);
}

function moveBlock(blockId: string, delta: number): void {
  const index = doc.blocks.findIndex((candidate) => candidate.id === blockId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= doc.blocks.length) return;
  transact((draft) => {
    const [moved] = draft.blocks.splice(index, 1);
    if (moved) draft.blocks.splice(target, 0, moved);
  });
}

function insertBlock(type: DocBlock['type'], options: { level?: number; ordered?: boolean } = {}): void {
  let block = newBlock(type);
  if (block.type === 'heading' && options.level) {
    block = parseDocBlock({ ...block, level: Math.min(4, Math.max(1, options.level)) });
  }
  if (block.type === 'list' && options.ordered !== undefined) {
    block = parseDocBlock({ ...block, ordered: options.ordered });
  }
  const anchor = selectedBlockId ?? doc.blocks[doc.blocks.length - 1]?.id ?? null;
  transact((draft) => {
    const index = anchor ? draft.blocks.findIndex((candidate) => candidate.id === anchor) : draft.blocks.length - 1;
    const at = index >= 0 ? index + 1 : draft.blocks.length;
    draft.blocks.splice(at, 0, block);
  }, { focus: focusForNewBlock(block) });
  selectedBlockId = block.id;
  selectBlock(block.id);
}

function focusForNewBlock(block: DocBlock): FocusRequest | undefined {
  if (block.type === 'table') return { blockId: block.id, row: -1, col: 0 };
  if (block.type === 'heading' || block.type === 'paragraph' || block.type === 'quote' || block.type === 'callout' || block.type === 'list' || block.type === 'code' || block.type === 'math') {
    return { blockId: block.id, where: 'start' };
  }
  return { blockId: block.id };
}

function undo(): void {
  let snapshot = undoStack.pop();
  while (snapshot && jsonEqual(snapshot, doc)) snapshot = undoStack.pop();
  if (!snapshot) return;
  redoStack.push(structuredClone(doc));
  doc = snapshot;
  if (editingFigureId && !doc.blocks.some((block) => block.id === editingFigureId)) editingFigureId = null;
  scheduleSave();
  renderDoc();
}

function redo(): void {
  let snapshot = redoStack.pop();
  while (snapshot && jsonEqual(snapshot, doc)) snapshot = redoStack.pop();
  if (!snapshot) return;
  undoStack.push(structuredClone(doc));
  doc = snapshot;
  scheduleSave();
  renderDoc();
}

// --- saving / loading ------------------------------------------------------

function scheduleSave(delay = 350): void {
  dirty = true;
  collab?.schedulePush(doc);
  updateStatus();
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void flushSave();
  }, delay);
}

let saveQueued = false;
async function flushSave(): Promise<void> {
  if (!dir) return;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (saving) {
    saveQueued = true;
    return;
  }
  saving = true;
  // Snapshot: live edits mutate `doc` in place, so the sent reference would
  // otherwise look unchanged after a keystroke raced the save.
  const sent = structuredClone(doc);
  updateStatus();
  try {
    const saved = await api.saveDoc(sent);
    if (jsonEqual(doc, sent)) {
      doc = saved;
      dirty = false;
      setStatusMessage(`Saved to ${dir}`);
    } else {
      // Edits landed while the write was in flight; keep them and save again.
      dirty = true;
      saveQueued = true;
    }
  } catch (error) {
    setStatusMessage(error instanceof Error ? error.message : String(error));
  } finally {
    saving = false;
    updateStatus();
    if (saveQueued && dir) {
      saveQueued = false;
      scheduleSave(150);
    }
  }
}

async function openDocument(): Promise<void> {
  const state = await api.openDoc();
  if (state) loadState(state);
}

function stopCollabSession(): void {
  collab?.disconnect(true);
  collabPanel?.update();
  if (hosting) {
    hosting = null;
    void api.collabStop();
  }
}

function loadState(state: DocSessionState | null): void {
  if (!state) {
    stopCollabSession();
    dir = null;
    doc = emptyDoc();
    themeCss = '';
    undoStack = [];
    redoStack = [];
    selectedBlockId = null;
    editingFigureId = null;
    dirty = false;
    comments?.close();
    setCommentDocDir(null);
    renderWelcome();
    return;
  }
  if (dir !== state.dir) stopCollabSession();
  dir = state.dir;
  doc = state.doc;
  viewMode = doc.page.paginated === false ? 'flow' : 'pages';
  themeCss = state.themeCss;
  undoStack = [];
  redoStack = [];
  selectedBlockId = null;
  editingFigureId = null;
  dirty = false;
  if (repaginateTimer !== null) { window.clearTimeout(repaginateTimer); repaginateTimer = null; }
  comments?.close();
  setCommentDocDir(dir);
  applyTheme();
  agentPanel.setConnectCommand(dir);
  renderDoc();
  renderToolbarState();
  docTitleEl.textContent = doc.title;
  document.title = `DocWerk — ${doc.title}`;
}

function applyTheme(): void {
  themeStyle.textContent = themeCss;
}

function applyPageCss(): void {
  const size = pageDimensions(doc.page);
  const root = document.documentElement.style;
  root.setProperty('--page-width', `${size.w}px`);
  root.setProperty('--page-height', `${size.h}px`);
  root.setProperty('--margin-top', `${doc.page.margins.top}px`);
  root.setProperty('--margin-right', `${doc.page.margins.right}px`);
  root.setProperty('--margin-bottom', `${doc.page.margins.bottom}px`);
  root.setProperty('--margin-left', `${doc.page.margins.left}px`);
  // Pages carry their own margins; the print sheet has no extra @page margin.
  printStyle.textContent = `@page { size: ${pageCssSize(doc.page)}; margin: 0; }`;
}

function setStatus(message: string): void {
  setStatusMessage(message);
}

function setStatusMessage(message: string, ms = 4000): void {
  statusMessage = message;
  if (statusTimer !== null) window.clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    statusTimer = null;
    statusMessage = null;
    updateStatus();
  }, ms);
  updateStatus();
}

function wordCount(): number {
  return doc.blocks.reduce((sum, block) => {
    const text = block.type === 'figure' ? block.caption : blockPlainText(block);
    return sum + text.split(/\s+/).filter(Boolean).length;
  }, 0);
}

function updateStatus(): void {
  statusLeft.textContent = statusMessage ?? `${wordCount()} words${viewMode === 'pages' ? ` · ${pageCount} page${pageCount === 1 ? '' : 's'}${lastFootnoteCount ? ` · ${lastFootnoteCount} footnote${lastFootnoteCount === 1 ? '' : 's'}` : ''}` : ''}`;
  statusRight.textContent = !dir ? 'No document open' : saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved';
}

// --- rendering -------------------------------------------------------------


function renderRemotePresence(): void {
  for (const badge of page.querySelectorAll('.remote-presence')) badge.remove();
  if (!collab || collab.state !== 'connected') return;
  for (const peer of collab.peers) {
    if (peer.clientId === collab.clientId || !peer.blockId) continue;
    const wrapper = page.querySelector<HTMLElement>(`.block[data-block-id="${CSS.escape(peer.blockId)}"]`);
    if (!wrapper) continue;
    const badge = document.createElement('span');
    badge.className = 'remote-presence';
    badge.textContent = peer.name;
    badge.style.background = peer.color;
    badge.title = `${peer.name} is looking here`;
    wrapper.append(badge);
  }
}

function adoptRemoteDoc(next: Doc, info: { from: string; label?: string; conflicts: number }): void {
  doc = next;
  if (selectedBlockId && !doc.blocks.some((block) => block.id === selectedBlockId)) selectedBlockId = null;
  if (editingFigureId && !doc.blocks.some((block) => block.id === editingFigureId)) editingFigureId = null;
  renderDoc();
  scheduleSave(250);
  if (info.conflicts > 0) {
    setStatusMessage(`Merged collaboration edits (${info.conflicts} conflict${info.conflicts === 1 ? '' : 's'})`);
  } else if (info.from !== 'server') {
    setStatusMessage(`Updated from ${collab?.peerName(info.from) ?? 'collaborator'}`);
  }
}

function renderDoc(focus?: FocusRequest): void {
  applyTheme();
  applyPageCss();
  if (!dir) {
    renderWelcome();
    return;
  }
  viewMode = doc.page.paginated === false ? 'flow' : 'pages';
  renderToolbarState();
  const preservedFocus = focus ?? captureDocumentFocus(page);
  document.title = `DocWerk — ${doc.title}`;
  docTitleEl.textContent = doc.title;
  page.hidden = false;
  if (viewMode === 'pages') {
    page.classList.add('pages-mode');
    page.classList.remove('doc');
    const result = renderPaginatedBlocks(page, ctx);
    pageCount = result.pageCount;
    lastHeadingPages = result.headingPages;
    lastFootnoteCount = result.footnoteCount;
  } else {
    page.classList.remove('pages-mode');
    page.classList.add('doc');
    pageCount = 1;
    renderDocumentBlocks(page, ctx);
    applyReferences(page, doc);
    applyCommentHighlights(page, doc, ctx);
  }
  markSelection();
  syncFigureFocusBackdrop();
  renderRemotePresence();
  renderOutline();
  renderInspector();
  comments?.refresh();
  updateStatus();
  agentPanel.setConnectCommand(dir);
  if (preservedFocus) requestAnimationFrame(() => focusRequestedBlock(page, preservedFocus));
}

function scheduleRepaginate(): void {
  if (viewMode !== 'pages' || !dir || editingFigureId) return;
  if (repaginateTimer !== null) window.clearTimeout(repaginateTimer);
  repaginateTimer = window.setTimeout(() => {
    repaginateTimer = null;
    if (!dir || viewMode !== 'pages') return;
    renderDoc();
  }, 450);
}

function setViewMode(mode: 'pages' | 'flow'): void {
  const paginated = mode === 'pages';
  if (viewMode === mode && doc.page.paginated === paginated) return;
  viewMode = mode;
  const focus = captureDocumentFocus(page);
  if (dir && doc.page.paginated !== paginated) {
    transact((draft) => { draft.page.paginated = paginated; }, { focus: focus ?? undefined });
  } else {
    renderDoc(focus ?? undefined);
  }
  renderToolbarState();
}

function renderWelcome(): void {
  syncFigureFocusBackdrop();
  page.hidden = false;
  page.classList.remove('pages-mode');
  page.classList.add('doc');
  page.replaceChildren();
  const card = document.createElement('div');
  card.className = 'welcome-card';
  const title = document.createElement('h1');
  title.textContent = 'DocWerk';
  const lead = document.createElement('p');
  lead.textContent = 'A local-first document editor for reports, documentation and explainers with editable figures.';
  const hint = document.createElement('p');
  hint.className = 'welcome-hint';
  hint.textContent = 'Open a document folder (one containing doc.json), or pick an empty folder to start a new document.';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'welcome-open';
  open.innerHTML = `${FILE_ICON}<span>Open document folder…</span>`;
  open.addEventListener('click', () => void openDocument());
  card.append(title, lead, hint, open);
  page.append(card);
  docTitleEl.textContent = '';
  renderOutline();
  renderInspector();
  updateStatus();
}

function markSelection(): void {
  for (const node of page.querySelectorAll<HTMLElement>('.block')) {
    node.classList.toggle('selected', node.dataset.blockId === selectedBlockId);
  }
}

function selectBlock(blockId: string | null): void {
  if (selectedBlockId === blockId) {
    renderInspector();
    return;
  }
  selectedBlockId = blockId;
  markSelection();
  renderInspector();
  collab?.sendPresence(blockId);
}

function renderOutline(): void {
  outlineHost.replaceChildren();
  const title = document.createElement('div');
  title.className = 'panel-title';
  title.textContent = 'Outline';
  outlineHost.append(title);
  if (!dir) return;
  const entries = docOutline(doc);
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'panel-empty';
    empty.textContent = 'Headings will appear here.';
    outlineHost.append(empty);
    return;
  }
  const list = document.createElement('div');
  list.className = 'outline-list';
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `outline-item outline-level-${entry.level}${entry.blockId === selectedBlockId ? ' active' : ''}`;
    button.textContent = `${entry.number}  ${entry.title || 'Untitled'}`;
    button.title = `Section ${entry.number} — ${entry.title}`;
    button.addEventListener('click', () => {
      selectBlock(entry.blockId);
      page.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(entry.blockId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    list.append(button);
  }
  outlineHost.append(list);
}

// --- inspector -------------------------------------------------------------

function inspectorSection(titleText: string): HTMLElement {
  const section = document.createElement('section');
  section.className = 'insp-section';
  const heading = document.createElement('div');
  heading.className = 'panel-title';
  heading.textContent = titleText;
  section.append(heading);
  return section;
}

function field(labelText: string, input: HTMLElement): HTMLElement {
  const row = document.createElement('label');
  row.className = 'insp-field';
  const label = document.createElement('span');
  label.className = 'insp-label';
  label.textContent = labelText;
  row.append(label, input);
  return row;
}

function textField(label: string, value: string, onChange: (value: string) => void): HTMLElement {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value;
  input.addEventListener('change', () => onChange(input.value));
  input.addEventListener('keydown', (event) => event.stopPropagation());
  return field(label, input);
}

function numberField(label: string, value: number, onChange: (value: number) => void, min = 0): HTMLElement {
  const input = document.createElement('input');
  input.type = 'number';
  input.min = String(min);
  input.value = String(value);
  input.addEventListener('change', () => {
    const parsed = Number(input.value);
    if (Number.isFinite(parsed)) onChange(Math.max(min, parsed));
  });
  input.addEventListener('keydown', (event) => event.stopPropagation());
  return field(label, input);
}

function selectField(label: string, value: string, options: Array<{ value: string; label: string }>, onChange: (value: string) => void): HTMLElement {
  const select = document.createElement('select');
  for (const option of options) {
    const node = document.createElement('option');
    node.value = option.value;
    node.textContent = option.label;
    node.selected = option.value === value;
    select.append(node);
  }
  select.addEventListener('change', () => onChange(select.value));
  select.addEventListener('keydown', (event) => event.stopPropagation());
  return field(label, select);
}

function checkField(label: string, value: boolean, onChange: (value: boolean) => void): HTMLElement {
  const row = document.createElement('label');
  row.className = 'insp-check';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = value;
  input.addEventListener('change', () => onChange(input.checked));
  const span = document.createElement('span');
  span.textContent = label;
  row.append(input, span);
  return row;
}

function blockActions(block: DocBlock): HTMLElement {
  const index = doc.blocks.findIndex((candidate) => candidate.id === block.id);
  const row = document.createElement('div');
  row.className = 'insp-actions';
  const up = iconButton(UP_ICON, 'Move block up', () => moveBlock(block.id, -1), 'ui-icon-button');
  up.disabled = index <= 0;
  const down = iconButton(DOWN_ICON, 'Move block down', () => moveBlock(block.id, 1), 'ui-icon-button');
  down.disabled = index >= doc.blocks.length - 1;
  const duplicate = iconButton(COPY_ICON, 'Duplicate block', () => duplicateBlock(block), 'ui-icon-button');
  const remove = iconButton(TRASH_ICON, 'Delete block', () => deleteBlock(block.id), 'ui-icon-button insp-danger');
  row.append(up, down, duplicate, remove);
  return row;
}

function renderInspector(): void {
  inspectorHost.replaceChildren();
  if (!dir) return;

  if (!selectedBlockId) {
    renderDocumentInspector();
    return;
  }
  const block = doc.blocks.find((candidate) => candidate.id === selectedBlockId);
  if (!block) {
    selectedBlockId = null;
    renderDocumentInspector();
    return;
  }
  const section = inspectorSection(`Block · ${block.type}`);
  const actions = blockActions(block);
  section.append(actions);
  if (block.rowGroup) {
    const unstackBtn = document.createElement('button');
    unstackBtn.type = 'button';
    unstackBtn.className = 'insp-link-button insp-unstack-button';
    unstackBtn.textContent = 'Move out of columns (full width)';
    unstackBtn.title = 'Remove this block from its side-by-side column row';
    unstackBtn.addEventListener('click', () => {
      transact((draft) => { unstackBlock(draft, block.id); });
    });
    section.append(unstackBtn);
  }

  switch (block.type) {
    case 'heading':
      section.append(selectField('Level', String(block.level), [
        { value: '1', label: 'Heading 1' }, { value: '2', label: 'Heading 2' },
        { value: '3', label: 'Heading 3' }, { value: '4', label: 'Heading 4' },
      ], (value) => updateBlock({ ...block, level: Number(value) as 1 | 2 | 3 | 4 })));
      break;
    case 'callout':
      section.append(selectField('Style', block.variant, [
        { value: 'note', label: 'Note' }, { value: 'tip', label: 'Tip' }, { value: 'warning', label: 'Warning' },
      ], (value) => updateBlock({ ...block, variant: value as 'note' | 'tip' | 'warning' })));
      break;
    case 'list':
      section.append(checkField('Numbered list', block.ordered, (checked) => updateBlock({ ...block, ordered: checked })));
      break;
    case 'table': {
      section.append(textField('Label', block.label ?? '', (value) => updateBlock({ ...block, label: value.trim() || undefined })));
      section.append(textField('Caption', block.caption, (value) => updateBlock({ ...block, caption: value })));
      const row = document.createElement('div');
      row.className = 'insp-actions';
      const addRow = iconButton(PLUS_ICON, 'Add row', () => updateBlock({
        ...block,
        rows: [...block.rows, block.header.map(() => '')],
      }), 'ui-icon-button');
      const addCol = iconButton(PLUS_ICON, 'Add column', () => updateBlock({
        ...block,
        header: [...block.header, 'Column'],
        rows: block.rows.map((entries) => [...entries, '']),
      } as TableBlock), 'ui-icon-button');
      const labelRow = document.createElement('span');
      labelRow.className = 'insp-label';
      labelRow.textContent = 'Row / column';
      row.append(labelRow, addRow, addCol);
      section.append(row);
      break;
    }
    case 'code':
      section.append(checkField('Line numbers', block.lineNumbers, (checked) => updateBlock({ ...block, lineNumbers: checked })));
      break;
    case 'figure': {
      section.append(textField('Label', block.label ?? '', (value) => updateBlock({ ...block, label: value.trim() || undefined })));
      const currentScale = typeof block.scale === 'number'
        ? Math.round(Math.max(25, Math.min(140, block.scale)))
        : block.width === 'wide' ? 115 : 100;
      const setScale = (nextScale: number, commitHistory: boolean) => {
        const clamped = Math.round(Math.max(25, Math.min(140, nextScale)));
        updateBlock({ ...block, scale: clamped, width: clamped > 100 ? 'wide' : 'column' }, { history: commitHistory });
      };

      const sizeBlock = document.createElement('div');
      sizeBlock.className = 'insp-size-block';
      const sizeHead = document.createElement('div');
      sizeHead.className = 'insp-size-head';
      const sizeLabel = document.createElement('span');
      sizeLabel.className = 'insp-label';
      sizeLabel.textContent = 'Size';
      const sizeValue = document.createElement('span');
      sizeValue.className = 'insp-size-value';
      sizeValue.textContent = `${currentScale}%`;
      sizeHead.append(sizeLabel, sizeValue);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'insp-range';
      slider.min = '25';
      slider.max = '140';
      slider.step = '1';
      slider.value = String(currentScale);
      slider.setAttribute('aria-label', 'Figure size percentage');
      slider.addEventListener('input', () => {
        const pct = Number(slider.value);
        sizeValue.textContent = `${pct}%`;
        const figEl = page.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"] .figure-block`);
        if (figEl) {
          if (pct <= 100) {
            figEl.style.width = pct === 100 ? '' : `${pct}%`;
            figEl.style.marginLeft = pct === 100 ? '' : 'auto';
            figEl.style.marginRight = pct === 100 ? '' : 'auto';
          } else {
            const extra = (pct - 100) / 2;
            figEl.style.width = `${pct}%`;
            figEl.style.marginLeft = `-${extra}%`;
            figEl.style.marginRight = `-${extra}%`;
          }
        }
        presetRow.querySelectorAll<HTMLButtonElement>('.insp-size-preset').forEach((btn) => {
          btn.classList.toggle('active', Number(btn.dataset.scale) === pct);
        });
      });
      slider.addEventListener('change', () => setScale(Number(slider.value), true));

      const presetRow = document.createElement('div');
      presetRow.className = 'insp-size-presets';
      const presets: Array<{ label: string; scale: number; title: string }> = [
        { label: '50%', scale: 50, title: 'Half of text column width' },
        { label: '75%', scale: 75, title: 'Three-quarters of text column width' },
        { label: '100%', scale: 100, title: 'Full text column width' },
        { label: 'Wide', scale: 115, title: 'Wider than text column (into margins)' },
      ];
      for (const preset of presets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `insp-size-preset${currentScale === preset.scale ? ' active' : ''}`;
        btn.dataset.scale = String(preset.scale);
        btn.textContent = preset.label;
        btn.title = preset.title;
        btn.addEventListener('click', () => setScale(preset.scale, true));
        presetRow.append(btn);
      }

      sizeBlock.append(sizeHead, slider, presetRow);
      section.append(sizeBlock);

      section.append(numberField('Canvas width', block.canvas.w, (value) => updateBlock({
        ...block, canvas: { ...block.canvas, w: Math.max(100, value) },
      }), 100));
      section.append(numberField('Canvas height', block.canvas.h, (value) => updateBlock({
        ...block, canvas: { ...block.canvas, h: Math.max(100, value) },
      }), 100));
      {
        const editRow = document.createElement('div');
        editRow.className = 'insp-actions';
        const edit = iconButton(PENCIL_ICON, 'Edit figure', () => setFigureEditing(block.id), 'ui-icon-button');
        editRow.append(edit);
        section.append(editRow);
      }
      break;
    }
    case 'toc':
      section.append(textField('Title', block.title, (value) => updateBlock({ ...block, title: value || 'Contents' })));
      break;
    case 'bibliography': {
      section.append(textField('Title', block.title, (value) => updateBlock({ ...block, title: value || 'References' })));
      const refsLink = document.createElement('button');
      refsLink.type = 'button';
      refsLink.className = 'insp-link-button';
      refsLink.textContent = 'Edit references…';
      refsLink.title = 'Show the document reference list';
      refsLink.addEventListener('click', () => selectBlock(null));
      section.append(refsLink);
      break;
    }
    default:
      break;
  }
  inspectorHost.append(section);

  const docSection = inspectorSection('Document');
  const openDocInspector = document.createElement('button');
  openDocInspector.type = 'button';
  openDocInspector.className = 'insp-link-button';
  openDocInspector.title = 'Show document settings';
  openDocInspector.textContent = 'Document settings…';
  openDocInspector.addEventListener('click', () => selectBlock(null));
  docSection.append(openDocInspector);
  inspectorHost.append(docSection);
}


function renderReferencesInspector(host: HTMLElement): void {
  const section = inspectorSection('References');
  const entries = doc.bibliography ?? [];
  const list = document.createElement('div');
  list.className = 'refs-list';
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'panel-empty';
    empty.textContent = 'No references yet. Use Cite or add one below.';
    list.append(empty);
  }
  entries.forEach((entry, index) => {
    const card = document.createElement('div');
    card.className = 'ref-card';
    const head = document.createElement('div');
    head.className = 'ref-card-head';
    const label = document.createElement('span');
    label.className = 'ref-key';
    label.textContent = entry.id;
    const remove = iconButton(TRASH_ICON, 'Delete reference', () => {
      transact((draft) => { draft.bibliography.splice(index, 1); });
    }, 'ui-icon-button insp-danger');
    head.append(label, remove);
    card.append(head);
    const update = (patch: Partial<Citation>): void => {
      transact((draft) => {
        const target = draft.bibliography.find((candidate) => candidate.id === entry.id);
        if (target) Object.assign(target, patch);
      });
    };
    const compactField = (labelText: string, value: string, onCommit: (next: string) => void, placeholder = ''): HTMLElement => {
      const row = document.createElement('label');
      row.className = 'ref-field';
      const span = document.createElement('span');
      span.textContent = labelText;
      const input = document.createElement('input');
      input.value = value;
      input.placeholder = placeholder;
      input.addEventListener('keydown', (event) => event.stopPropagation());
      input.addEventListener('change', () => onCommit(input.value.trim()));
      row.append(span, input);
      return row;
    };
    card.append(
      compactField('Authors', entry.authors.join(', '), (value) => update({ authors: value.split(',').map((name) => name.trim()).filter(Boolean) })),
      compactField('Title', entry.title, (value) => update({ title: value })),
      compactField('Year', entry.year, (value) => update({ year: value })),
      compactField('Container', entry.container ?? '', (value) => update({ container: value || undefined })),
      compactField('Publisher', entry.publisher ?? '', (value) => update({ publisher: value || undefined })),
      compactField('URL', entry.url ?? '', (value) => update({ url: value || undefined })),
      compactField('DOI', entry.doi ?? '', (value) => update({ doi: value || undefined })),
    );
    list.append(card);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'insp-button';
  add.textContent = 'Add reference';
  add.title = 'Add an uncited reference to the bibliography';
  add.addEventListener('click', () => {
    transact((draft) => {
      let n = draft.bibliography.length + 1;
      while (draft.bibliography.some((entry) => entry.id === `ref-${n}`)) n += 1;
      draft.bibliography.push({ id: `ref-${n}`, type: 'article', authors: [], title: '', year: '' });
    });
  });
  section.append(list, add);
  host.append(section);
}

function renderDocumentInspector(): void {
  const docSection = inspectorSection('Document');
  docSection.append(
    textField('Title', doc.title, (value) => transact((draft) => { draft.title = value.trim() || 'Untitled document'; })),
    textField('Subtitle', doc.subtitle ?? '', (value) => transact((draft) => { draft.subtitle = value.trim() || undefined; })),
    textField('Authors', (doc.authors ?? []).join(', '), (value) => transact((draft) => {
      draft.authors = value.split(',').map((entry) => entry.trim()).filter(Boolean);
    })),
    textField('Date', doc.date ?? '', (value) => transact((draft) => { draft.date = value.trim() || undefined; })),
    checkField('Paginate into pages', doc.page.paginated !== false, (checked) => setViewMode(checked ? 'pages' : 'flow')),
    selectField('Page size', typeof doc.page.size === 'string' ? doc.page.size : 'letter', [
      { value: 'letter', label: 'Letter (8.5 × 11 in)' }, { value: 'a4', label: 'A4 (210 × 297 mm)' },
    ], (value) => transact((draft) => { draft.page.size = value as 'letter' | 'a4'; })),
  );
  const margins = document.createElement('div');
  margins.className = 'margin-grid';
  for (const key of ['top', 'right', 'bottom', 'left'] as const) {
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.value = String(doc.page.margins[key]);
    input.title = `${key[0]!.toUpperCase()}${key.slice(1)} margin`;
    input.addEventListener('change', () => {
      const value = Number(input.value);
      if (!Number.isFinite(value)) return;
      transact((draft) => { draft.page.margins[key] = Math.max(0, value); });
    });
    input.addEventListener('keydown', (event) => event.stopPropagation());
    const wrapper = document.createElement('label');
    wrapper.className = 'margin-field';
    const label = document.createElement('span');
    label.textContent = key[0]!.toUpperCase();
    label.title = input.title;
    wrapper.append(label, input);
    margins.append(wrapper);
  }
  docSection.append(margins);
  inspectorHost.append(docSection);

  const themeSection = inspectorSection('Theme CSS');
  const textarea = document.createElement('textarea');
  textarea.className = 'theme-editor';
  textarea.spellcheck = false;
  textarea.value = themeCss;
  textarea.rows = 12;
  textarea.addEventListener('keydown', (event) => event.stopPropagation());
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'insp-button';
  apply.textContent = 'Apply theme';
  apply.addEventListener('click', async () => {
    themeCss = textarea.value;
    applyTheme();
    await api.saveTheme(themeCss);
    setStatusMessage('Theme applied and saved');
    renderInspector();
  });
  themeSection.append(textarea, apply);
  inspectorHost.append(themeSection);
  renderReferencesInspector(inspectorHost);
}


// --- export -----------------------------------------------------------------

const EXPORT_PAGE_CSS = `
* { box-sizing: border-box; }
body { margin: 0; background: #e9e6df; }
#doc-page.pages-mode { display: flex; flex-direction: column; align-items: center; gap: 26px; padding: 24px 12px; }
#doc-page.doc:not(.pages-mode) {
  width: var(--page-width);
  max-width: calc(100% - 24px);
  margin: 24px auto;
  padding: var(--margin-top) var(--margin-right) var(--margin-bottom) var(--margin-left);
  border-radius: 2px;
  box-shadow: 0 12px 40px rgb(0 0 0 / 16%);
}
.doc-sheet { position: relative; flex: none; overflow: hidden; border-radius: 2px; box-shadow: 0 12px 40px rgb(0 0 0 / 22%); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.doc-sheet .page-body { position: relative; display: flex; flex-direction: column; min-height: 0; }
.page-flow { flex: 1 1 auto; min-height: 0; overflow: hidden; }
.page-notes { flex: none; margin-top: 10px; padding-top: 7px; border-top: 1px solid rgb(20 24 33 / 18%); color: #4b5565; font-size: 11.5px; line-height: 1.42; }
.page-notes[hidden] { display: none; }
.page-footnote { display: flex; gap: 6px; }
.page-footnote-number { flex: none; font-weight: 600; }
.page-number { position: absolute; right: 0; bottom: calc(var(--margin-bottom) * 0.38); left: 0; color: #7b8494; font-size: 11px; letter-spacing: 0.04em; text-align: center; }
.doc .block { position: relative; display: flow-root; }
.doc .doc-row { display: flex; align-items: flex-start; gap: 18px; margin: 12px 0; }
.doc .doc-row-col { min-width: 0; }
.doc .doc-row-col .figure-block, .doc .doc-row-col .table-figure { margin-top: 0; margin-bottom: 0; }
.doc .heading-row > h1, .doc .heading-row > h2, .doc .heading-row > h3, .doc .heading-row > h4 { flex: 1; min-width: 0; }
.doc .doc-list { margin: 12px 0; padding-left: 28px; }
.doc .doc-list li { margin: 4px 0; }
.doc .list-item-host { min-height: 1em; }
.doc .callout-label { font-weight: 700; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 4px; }
.doc .figure-block { margin: 24px 0; }
.doc .figure-view { position: relative; }
.doc .figure-stage { position: relative; width: 100%; overflow: hidden; border-radius: 14px; }
.doc .figure-canvas { position: absolute; left: 0; top: 0; transform-origin: top left; overflow: hidden; }
.doc .fig-el { position: absolute; user-select: none; }
.doc .fig-el svg { pointer-events: none; }
.doc .code-block { margin: 18px 0; border-radius: 12px; overflow: hidden; background: #111827; }
.doc .code-export-lang { display: block; padding: 6px 10px; background: #0b1220; border-bottom: 1px solid rgba(148, 163, 184, 0.14); color: #94a3b8; font: 500 11px ui-monospace, Menlo, monospace; }
.doc .code-export { margin: 0; padding: 14px 16px; overflow: visible; border-radius: 0; background: #111827; color: #e5e7eb; font: 13.5px/1.55 "SF Mono", ui-monospace, Menlo, Consolas, monospace; white-space: pre-wrap; }
.doc .math-export { padding: 12px; text-align: center; font: italic 16px/1.5 Georgia, serif; }
.doc .caption-number { font-weight: 600; }
.doc .figure-caption, .doc .table-caption { margin-top: 8px; color: #5c6475; font-size: 13.5px; line-height: 1.45; }
.doc .code-caption { padding: 6px 16px 10px; color: #94a3b8; font-size: 12px; }
.doc .heading-row { display: flex; align-items: baseline; gap: 10px; }
.doc .heading-number { flex: 0 0 auto; min-width: 2.2em; color: #a89c83; font: 500 0.62em/1.2 ui-monospace, monospace; text-align: right; }
.doc .toc a { display: flex; align-items: baseline; gap: 8px; }
.doc .toc-entry-title { flex: 1; min-width: 0; }
.doc .toc-page { flex: none; font-variant-numeric: tabular-nums; }
.doc-endnotes { margin-top: 32px; padding-top: 12px; border-top: 1px solid rgb(20 24 33 / 18%); color: #4b5565; font-size: 12px; line-height: 1.48; }
@media print {
  @page { margin: 0; }
  body { background: #fff; }
  #doc-page.pages-mode { display: block; padding: 0; }
  #doc-page.doc:not(.pages-mode) { width: auto; max-width: none; margin: 0; box-shadow: none; }
  .doc-sheet { margin: 0 auto; border-radius: 0; box-shadow: none; break-after: page; page-break-after: always; }
  .doc-sheet:last-child { break-after: auto; page-break-after: always; }
}
`;

function ensurePagesLayout(): void {
  if (viewMode === 'pages') return;
  viewMode = 'pages';
  renderDoc();
  renderToolbarState();
}

async function assetToDataUrl(src: string): Promise<string | null> {
  try {
    const response = await fetch(ctx.assetUrl(src));
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

async function svgToPngBase64(svg: string, width: number, height: number): Promise<string | null> {
  try {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    const scale = Math.min(2, 1600 / Math.max(1, width));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/png');
    return dataUrl.slice(dataUrl.indexOf(',') + 1);
  } catch {
    return null;
  }
}

async function collectFigureImages(): Promise<Record<string, DocExportFigure>> {
  const out: Record<string, DocExportFigure> = {};
  for (const block of doc.blocks) {
    if (block.type !== 'figure') continue;
    const dataUrls = new Map<string, string>();
    for (const element of block.canvas.elements) {
      if (element.type !== 'image' || dataUrls.has(element.src)) continue;
      const dataUrl = await assetToDataUrl(element.src);
      if (dataUrl) dataUrls.set(element.src, dataUrl);
    }
    const svg = figureToSvg(block.canvas, { resolveImage: (src) => dataUrls.get(src) });
    const pngBase64 = await svgToPngBase64(svg, block.canvas.w, block.canvas.h);
    out[block.id] = { svg, ...(pngBase64 ? { pngBase64 } : {}) };
  }
  return out;
}

function buildStandaloneHtml(): string {
  const clone = page.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.block-gutter, .doc-row-divider, .figure-edit-button, .figure-resize-handle, .figure-resize-badge, .fig-toolbar, .fig-shape-menu, .fig-edit-footer, .fig-focus-backdrop, .fig-props, .fig-handle, .fig-port, .fig-overlays, .figure-label, .comments-popover').forEach((node) => node.remove());
  clone.querySelectorAll('mark.comment-highlight').forEach((mark) => mark.replaceWith(...[...mark.childNodes]));
  clone.querySelectorAll<HTMLElement>('[contenteditable]').forEach((node) => {
    node.removeAttribute('contenteditable');
    node.removeAttribute('spellcheck');
    node.removeAttribute('data-placeholder');
    node.removeAttribute('data-doc-edit');
    node.removeAttribute('data-frag-block');
    node.removeAttribute('data-frag-index');
    node.removeAttribute('data-frag-kind');
  });
  clone.querySelectorAll('.selected').forEach((node) => node.classList.remove('selected'));
  clone.querySelectorAll<HTMLElement>('.block').forEach((node) => node.removeAttribute('data-fragment-index'));
  // Code blocks are live textareas in the editor; export static text instead.
  for (const blockEl of clone.querySelectorAll<HTMLElement>('.block-code')) {
    const block = doc.blocks.find((candidate) => candidate.id === blockEl.dataset.blockId);
    const textarea = blockEl.querySelector('textarea.code-editor');
    if (block?.type === 'code' && textarea) {
      const pre = document.createElement('pre');
      pre.className = 'code-export';
      pre.textContent = block.code;
      textarea.replaceWith(pre);
    }
    const lang = blockEl.querySelector<HTMLInputElement>('input.code-language');
    if (lang) {
      const span = document.createElement('span');
      span.className = 'code-export-lang';
      span.textContent = lang.value;
      lang.replaceWith(span);
    }
  }
  // Math blocks render KaTeX (whose CSS is not inlined); keep the TeX readable.
  for (const blockEl of clone.querySelectorAll<HTMLElement>('.block-math')) {
    const block = doc.blocks.find((candidate) => candidate.id === blockEl.dataset.blockId);
    if (block?.type === 'math') {
      blockEl.replaceChildren();
      const math = document.createElement('div');
      math.className = 'math-export';
      math.textContent = block.tex;
      blockEl.append(math);
    }
  }
  const size = pageDimensions(doc.page);
  const variables = `:root { --page-width: ${size.w}px; --page-height: ${size.h}px; --margin-top: ${doc.page.margins.top}px; --margin-right: ${doc.page.margins.right}px; --margin-bottom: ${doc.page.margins.bottom}px; --margin-left: ${doc.page.margins.left}px; }`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeStaticTitle(doc.title)}</title>
<style>
${variables}
${viewMode === 'pages' ? `@page { size: ${pageCssSize(doc.page)}; margin: 0; }` : ''}
${EXPORT_PAGE_CSS}
${themeCss}
</style>
</head>
<body>
${clone.outerHTML}
</body>
</html>
`;
}

function escapeStaticTitle(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function exportDocx(): Promise<void> {
  ensurePagesLayout();
  setStatusMessage('Building Word document…', 60000);
  try {
    const figures = await collectFigureImages();
    const input: DocExportDocxInput = { headingPages: [...lastHeadingPages], figures };
    const result = await api.exportDocx(input);
    setStatusMessage(result.status === 'saved' ? `Exported DOCX to ${result.file}` : 'Export cancelled');
  } catch (error) {
    setStatusMessage(error instanceof Error ? error.message : String(error), 8000);
  }
}

async function exportHtml(): Promise<void> {
  setStatusMessage('Preparing HTML export…', 60000);
  try {
    const html = buildStandaloneHtml();
    const result = await api.exportHtml({ html });
    setStatusMessage(result.status === 'saved' ? `Exported HTML to ${result.file}` : 'Export cancelled');
  } catch (error) {
    setStatusMessage(error instanceof Error ? error.message : String(error), 8000);
  }
}

async function exportPdf(): Promise<void> {
  ensurePagesLayout();
  setStatusMessage('Printing PDF…', 60000);
  try {
    const result = await api.exportPdf();
    setStatusMessage(result.status === 'saved' ? `Exported PDF to ${result.file}` : 'Export cancelled');
  } catch (error) {
    setStatusMessage(error instanceof Error ? error.message : String(error), 8000);
  }
}

// --- toolbar ---------------------------------------------------------------

interface MenuItem {
  label: string;
  icon?: string;
  action: () => void;
}

function menuIcon(body: string): string {
  return `<svg class="ui-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

const INSERT_ICONS = {
  paragraph: menuIcon('<path d="M9.5 3v10M12 3v10M9.5 3H6.8a2.8 2.8 0 0 0 0 5.6h2.7"/>'),
  h1: menuIcon('<path d="M2.5 3.5v9M7.5 3.5v9M2.5 8h5M11.5 6l1.5-1.5v8"/>'),
  h2: menuIcon('<path d="M2.5 3.5v9M7.5 3.5v9M2.5 8h5M10.5 6.3a1.7 1.7 0 0 1 3.2.8c0 1.3-1.6 2-3.2 3.8v.6h3.5"/>'),
  h3: menuIcon('<path d="M2.5 3.5v9M7.5 3.5v9M2.5 8h5M10.6 5.5a1.6 1.6 0 0 1 3 .7c0 .8-.5 1.3-1.4 1.5 1 .2 1.6.8 1.6 1.7a1.8 1.8 0 0 1-3.3 1"/>'),
  bulletList: menuIcon('<circle cx="3" cy="4.5" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="11.5" r="1" fill="currentColor" stroke="none"/><path d="M6 4.5h7.5M6 8h7.5M6 11.5h7.5"/>'),
  orderedList: menuIcon('<path d="M2.6 4.2l.9-.8v3M2.4 10.6a1.1 1.1 0 0 1 2 .5c0 .7-.8 1.1-2 2.1v.3h2.2M6.5 4.5h7M6.5 8h7M6.5 11.5h7"/>'),
  quote: menuIcon('<path d="M3 4v8M6.5 5.5h6.5M6.5 8.5h5M6.5 11.5h6"/>'),
  callout: menuIcon('<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M8 6.8v3.2M8 5h.01"/>'),
  code: menuIcon('<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9.2 3.2 6.8 12.8"/>'),
  math: menuIcon('<path d="M12.5 3.5H4.2l4.1 4.5-4.1 4.5h8.3"/>'),
  table: menuIcon('<rect x="2" y="3" width="12" height="10" rx="1.4"/><path d="M2 6.5h12M2 9.8h12M6.5 3v10M10.5 3v10"/>'),
  figure: menuIcon('<rect x="2" y="3" width="12" height="10" rx="1.8"/><circle cx="5.6" cy="6.2" r="1.1"/><path d="M2.5 11.2 6 8l2.5 2.4 2-1.8 3 2.6"/>'),
  toc: menuIcon('<path d="M2.5 4h11M4.5 7.2h9M4.5 10.4h9M6.5 13h7"/>'),
  divider: menuIcon('<path d="M2 8h12"/>'),
};

function closeMenus(): void {
  document.querySelectorAll('.menu-popover').forEach((node) => node.remove());
}

function openMenu(anchor: HTMLElement, items: MenuItem[]): void {
  const existing = document.querySelector('.menu-popover');
  if (existing) {
    closeMenus();
    return;
  }
  const menu = document.createElement('div');
  menu.className = 'menu-popover';
  menu.setAttribute('role', 'menu');
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.role = 'menuitem';
    if (item.icon) {
      const iconSpan = document.createElement('span');
      iconSpan.className = 'menu-item-icon';
      iconSpan.innerHTML = item.icon;
      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;
      button.append(iconSpan, labelSpan);
    } else {
      button.textContent = item.label;
    }
    button.addEventListener('click', () => {
      closeMenus();
      item.action();
    });
    menu.append(button);
  }
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${rect.bottom + 6}px`;
  const off = (event: PointerEvent): void => {
    if (event.target instanceof Node && (menu.contains(event.target) || anchor.contains(event.target))) return;
    closeMenus();
    document.removeEventListener('pointerdown', off, true);
  };
  setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
}


function closeCitePopover(): void {
  citePopover?.remove();
  citePopover = null;
  document.removeEventListener('pointerdown', onCiteOutside, true);
  document.removeEventListener('keydown', onCiteKey, true);
}
function onCiteOutside(event: PointerEvent): void {
  if (!citePopover) return;
  if (event.target instanceof Node && citePopover.contains(event.target)) return;
  closeCitePopover();
}
function onCiteKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeCitePopover();
}

function insertCitationAtCaret(key: string): boolean {
  const saved = lastCaret;
  if (!saved || !saved.host.isConnected || !page.contains(saved.host)) {
    setStatusMessage('Place the cursor in a text block before inserting a citation.');
    return false;
  }
  const block = doc.blocks.find((candidate) => candidate.id === saved.blockId);
  if (!block || !('html' in block || block.type === 'list')) {
    setStatusMessage('Citations can be inserted into prose blocks.');
    return false;
  }
  saved.host.focus();
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(saved.range);
  const label = citationLabel(doc, key) ?? `[${key}?]`;
  const span = document.createElement('span');
  span.className = 'citation';
  span.dataset.cite = key;
  span.textContent = label;
  span.title = `Citation: ${key}`;
  const range = saved.range;
  if (!range.collapsed) range.deleteContents();
  range.insertNode(span);
  const after = document.createRange();
  after.setStartAfter(span);
  after.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(after);
  lastCaret = { blockId: saved.blockId, host: saved.host, range: after.cloneRange() };
  saved.host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCitation' }));
  applyReferences(page, doc);
  return true;
}

function refreshCitePopover(): void {
  if (!citePopover) return;
  citePopover.replaceChildren();
  const title = document.createElement('div');
  title.className = 'cite-title';
  title.textContent = 'Cite a reference';
  const list = document.createElement('div');
  list.className = 'cite-list';
  const entries = doc.bibliography ?? [];
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cite-empty';
    empty.textContent = 'No references yet. Add one below.';
    list.append(empty);
  }
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cite-entry';
    const label = document.createElement('span');
    label.className = 'cite-entry-label';
    label.textContent = citationLabel(doc, entry.id) ?? entry.id;
    const detail = document.createElement('span');
    detail.className = 'cite-entry-detail';
    detail.textContent = entry.title || entry.id;
    button.append(label, detail);
    button.title = `Insert ${citationLabel(doc, entry.id) ?? entry.id}`;
    button.addEventListener('click', () => {
      if (insertCitationAtCaret(entry.id)) {
        closeCitePopover();
        renderDoc();
      }
    });
    list.append(button);
  }
  citePopover.append(title, list);

  const form = document.createElement('div');
  form.className = 'cite-new';
  const formTitle = document.createElement('div');
  formTitle.className = 'cite-new-title';
  formTitle.textContent = 'Add a reference';
  const key = document.createElement('input');
  key.placeholder = 'Key, e.g. smith2024';
  key.setAttribute('aria-label', 'Reference key');
  const authors = document.createElement('input');
  authors.placeholder = 'Authors (Jane Smith, …)';
  authors.setAttribute('aria-label', 'Authors');
  const refTitle = document.createElement('input');
  refTitle.placeholder = 'Title';
  refTitle.setAttribute('aria-label', 'Title');
  const year = document.createElement('input');
  year.placeholder = 'Year';
  year.setAttribute('aria-label', 'Year');
  year.className = 'cite-year';
  for (const input of [key, authors, refTitle, year]) {
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        addAndCiteRef();
      }
    });
  }
  const message = document.createElement('div');
  message.className = 'cite-message';
  message.hidden = true;
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'cite-add';
  add.textContent = 'Add & cite';
  const addAndCiteRef = (): void => {
    const id = key.value.trim().replace(/\s+/g, '-');
    if (!id) {
      message.textContent = 'Enter a reference key.';
      message.hidden = false;
      key.focus();
      return;
    }
    if (entries.some((entry) => entry.id === id)) {
      message.textContent = `A reference named “${id}” already exists.`;
      message.hidden = false;
      key.focus();
      return;
    }
    const parsedAuthors = authors.value.split(',').map((entry) => entry.trim()).filter(Boolean);
    const citation: Citation = {
      id,
      type: 'article',
      authors: parsedAuthors,
      title: refTitle.value.trim(),
      year: year.value.trim(),
    };
    transact((draft) => {
      draft.bibliography.push(citation);
    }, { render: false, history: true });
    const savedCaret = lastCaret;
    if (!savedCaret) {
      message.textContent = 'Place the cursor in a text block first.';
      message.hidden = false;
      return;
    }
    lastCaret = savedCaret;
    if (!insertCitationAtCaret(id)) {
      message.textContent = 'Place the cursor in a text block first.';
      message.hidden = false;
      return;
    }
    closeCitePopover();
    renderDoc();
  };
  add.addEventListener('click', addAndCiteRef);
  const row = document.createElement('div');
  row.className = 'cite-new-row';
  row.append(year, add);
  form.append(formTitle, key, authors, refTitle, row, message);
  citePopover.append(form);
}

function openCitePopover(anchor: HTMLElement): void {
  if (citePopover) {
    closeCitePopover();
    return;
  }
  const pop = document.createElement('div');
  pop.className = 'cite-popover';
  citePopover = pop;
  document.body.append(pop);
  refreshCitePopover();
  const rect = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.min(window.innerHeight - pop.offsetHeight - 8, rect.bottom + 6)}px`;
  setTimeout(() => {
    document.addEventListener('pointerdown', onCiteOutside, true);
    document.addEventListener('keydown', onCiteKey, true);
  }, 0);
}

function buildToolbar(): void {
  toolbarCenter.replaceChildren();
  toolbarRight.replaceChildren();
  const barLeft = document.querySelector<HTMLElement>('.bar-left')!;
  const openButton = iconButton(FILE_ICON, 'Open document folder', () => void openDocument(), 'ui-icon-button toolbar-button');
  openButton.id = 'open-doc-button';
  barLeft.append(openButton);

  const quickInsertGroup = document.createElement('div');
  quickInsertGroup.className = 'toolbar-insert-group';
  const quickInsertBtn = (icon: string, title: string, action: () => void): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-icon-button toolbar-quick-insert';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = icon;
    btn.addEventListener('mousedown', (event) => event.preventDefault());
    btn.addEventListener('click', action);
    return btn;
  };
  quickInsertGroup.append(
    quickInsertBtn(INSERT_ICONS.figure, 'Insert figure', () => insertBlock('figure')),
    quickInsertBtn(INSERT_ICONS.table, 'Insert table', () => insertBlock('table')),
    quickInsertBtn(INSERT_ICONS.math, 'Insert math block', () => insertBlock('math')),
    quickInsertBtn(INSERT_ICONS.code, 'Insert code block', () => insertBlock('code')),
  );

  const insert = document.createElement('button');
  insert.type = 'button';
  insert.className = 'toolbar-text-button toolbar-insert-button';
  insert.innerHTML = `${PLUS_ICON}<span>Insert</span>`;
  insert.title = 'Insert a block';
  insert.addEventListener('click', () => openMenu(insert, [
    { label: 'Paragraph', icon: INSERT_ICONS.paragraph, action: () => insertBlock('paragraph') },
    { label: 'Heading 1', icon: INSERT_ICONS.h1, action: () => insertBlock('heading', { level: 1 }) },
    { label: 'Heading 2', icon: INSERT_ICONS.h2, action: () => insertBlock('heading', { level: 2 }) },
    { label: 'Heading 3', icon: INSERT_ICONS.h3, action: () => insertBlock('heading', { level: 3 }) },
    { label: 'Bulleted list', icon: INSERT_ICONS.bulletList, action: () => insertBlock('list') },
    { label: 'Numbered list', icon: INSERT_ICONS.orderedList, action: () => insertBlock('list', { ordered: true }) },
    { label: 'Quote', icon: INSERT_ICONS.quote, action: () => insertBlock('quote') },
    { label: 'Callout', icon: INSERT_ICONS.callout, action: () => insertBlock('callout') },
    { label: 'Code block', icon: INSERT_ICONS.code, action: () => insertBlock('code') },
    { label: 'Math block', icon: INSERT_ICONS.math, action: () => insertBlock('math') },
    { label: 'Table', icon: INSERT_ICONS.table, action: () => insertBlock('table') },
    { label: 'Figure', icon: INSERT_ICONS.figure, action: () => insertBlock('figure') },
    { label: 'Table of contents', icon: INSERT_ICONS.toc, action: () => insertBlock('toc') },
    { label: 'Divider', icon: INSERT_ICONS.divider, action: () => insertBlock('divider') },
  ]));

  const formatButton = (text: string, title: string, action: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toolbar-format-button';
    button.textContent = text;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', action);
    return button;
  };
  const citeButton = document.createElement('button');
  citeButton.type = 'button';
  citeButton.className = 'toolbar-text-button';
  citeButton.textContent = 'Cite';
  citeButton.title = 'Cite a reference';
  citeButton.addEventListener('mousedown', (event) => event.preventDefault());
  citeButton.addEventListener('click', () => openCitePopover(citeButton));

  const commentButton = document.createElement('button');
  commentButton.type = 'button';
  commentButton.className = 'toolbar-format-button toolbar-comment-button';
  commentButton.title = 'Comment on selection';
  commentButton.setAttribute('aria-label', 'Comment on selection');
  commentButton.innerHTML = COMMENT_ICON;
  commentButton.addEventListener('mousedown', (event) => event.preventDefault());
  commentButton.addEventListener('click', () => openCommentForSelection());

  const sep = () => {
    const el = document.createElement('span');
    el.className = 'toolbar-sep';
    el.setAttribute('aria-hidden', 'true');
    return el;
  };

  toolbarCenter.append(
    insert,
    quickInsertGroup,
    sep(),
    formatButton('B', 'Bold (Ctrl+B)', () => formatInline('strong')),
    formatButton('I', 'Italic (Ctrl+I)', () => formatInline('em')),
    formatButton('</>', 'Inline code', () => formatInline('code')),
    commentButton,
    citeButton,
  );

  const viewToggle = document.createElement('div');
  viewToggle.className = 'view-toggle';
  const pagesButton = document.createElement('button');
  pagesButton.type = 'button';
  pagesButton.className = 'view-toggle-button';
  pagesButton.textContent = 'Pages';
  pagesButton.title = 'Exact paginated pages with footnotes and TOC page numbers';
  pagesButton.dataset.viewMode = 'pages';
  pagesButton.addEventListener('click', () => setViewMode('pages'));
  const flowButton = document.createElement('button');
  flowButton.type = 'button';
  flowButton.className = 'view-toggle-button';
  flowButton.textContent = 'Flow';
  flowButton.title = 'Continuous flowing text';
  flowButton.dataset.viewMode = 'flow';
  flowButton.addEventListener('click', () => setViewMode('flow'));
  viewToggle.append(pagesButton, flowButton);
  toolbarCenter.append(viewToggle);
  renderToolbarState();

  const exportButton = iconButton(EXPORT_ICON, 'Export document', () => openMenu(exportButton, [
    { label: 'Export PDF…', action: () => void exportPdf() },
    { label: 'Export HTML…', action: () => void exportHtml() },
    { label: 'Export DOCX (Word)…', action: () => void exportDocx() },
    { label: 'Print / Save as PDF…', action: () => printDocument() },
  ]), 'ui-icon-button toolbar-button');
  exportButton.id = 'export-document-button';
  toolbarRight.append(exportButton);
  shareButton = iconButton(SHARE_ICON, 'Collaborate — share this document live', () => collabPanel?.toggle(), 'ui-icon-button toolbar-button');
  shareButton.id = 'share-document-button';
  shareButton.setAttribute('aria-expanded', 'false');
  shareButton.setAttribute('aria-controls', 'collab-panel');
  toolbarRight.append(shareButton);
  agentButton = iconButton(AGENT_ICON, 'Agent — send comments to an agent', () => toggleAgentPanel(), 'bar-icon-button agent-toolbar-button');
  agentButton.setAttribute('aria-expanded', String(!agentPanel.element.hidden));
  agentButton.setAttribute('aria-controls', 'agent-chat-panel');
  toolbarRight.append(agentButton);
}

function renderToolbarState(): void {
  for (const button of toolbarCenter.querySelectorAll<HTMLButtonElement>('.view-toggle-button')) {
    button.classList.toggle('active', button.dataset.viewMode === viewMode);
    button.setAttribute('aria-pressed', String(button.dataset.viewMode === viewMode));
  }
}

function printDocument(): void {
  if (viewMode === 'pages') {
    window.print();
    return;
  }
  setViewMode('pages');
  requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
}

// --- agent panel -----------------------------------------------------------

installAgentLink({
  status: () => api.getAgentLinkStatus(),
  connect: (input) => api.connectAgentLink(input),
  disconnect: () => api.disconnectAgentLink(),
  send: (text) => api.sendAgentPrompt(text),
});

const agentPanel = new AgentPanel({
  currentDeckPath: () => dir,
  connectCommand: 'Open a document first',
  mode: 'local',
  onOpenChange: (open) => {
    agentButton?.setAttribute('aria-expanded', String(open));
  },
});
const agentLinkCard = new AgentLinkCard();
agentPanel.element.append(agentLinkCard.element);
setAgentLinkConnectRequest(() => {
  toggleAgentPanel(true);
  agentLinkCard.focus();
});

function toggleAgentPanel(forceOpen = false): void {
  if (agentPanel.element.hidden) {
    agentPanel.setConnectCommand(dir ?? 'Open a document first');
    agentPanel.show();
    if (forceOpen) agentLinkCard.focus();
  } else if (!forceOpen) {
    agentPanel.hide();
  }
}

// --- global events ---------------------------------------------------------

window.addEventListener('keydown', (event) => {
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key.toLowerCase() === 's') {
    event.preventDefault();
    void flushSave();
    return;
  }
  if (mod && (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y')) {
    const active = document.activeElement as HTMLElement | null;
    const editingDoc = active?.isContentEditable && active.closest('#doc-page');
    if (!editingDoc) return;
    event.preventDefault();
    if (event.key.toLowerCase() === 'y' || event.shiftKey) redo();
    else undo();
  }
});

window.addEventListener('beforeunload', () => {
  if (!dirty || !dir) return;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  void api.saveDoc(doc);
});

// --- boot ------------------------------------------------------------------

collab = new DocCollabClient({
  getDoc: () => doc,
  setDoc: (next, info) => adoptRemoteDoc(next, info),
  onState: () => {
    const connected = collab?.state === 'connected';
    if (connected && !collabWasConnected) collab?.sendPresence(selectedBlockId);
    collabWasConnected = connected;
    collabPanel?.update();
    renderRemotePresence();
    shareButton?.setAttribute('aria-expanded', String(Boolean(collabPanel && !collabPanel.element.hidden)));
  },
  setStatus: (message) => setStatusMessage(message),
});
try {
  collab.name = localStorage.getItem('docwerk-collab-name') || 'Guest';
} catch {
  // localStorage unavailable; stay Guest.
}
collabPanel = new CollabPanel(collab, {
  ensureName: () => collab?.name || 'Guest',
  hostingUrls: () => hosting?.urls ?? [],
  host: async () => {
    if (!dir) {
      collab!.error = 'Open a document before hosting a session.';
      collabPanel?.update();
      return;
    }
    try {
      // Make sure the server loads the latest document from disk.
      await flushSave();
      hosting = await api.collabHost();
      const url = hosting.urls[0];
      if (!url) throw new Error('The collaboration server did not report an address.');
      collab!.connect(url, collab!.name);
    } catch (error) {
      collab!.error = error instanceof Error ? error.message : String(error);
      collabPanel?.update();
    }
  },
  disconnect: async () => {
    collab!.disconnect();
    hosting = null;
    try {
      await api.collabStop();
    } catch {
      // nothing to stop
    }
    collabPanel?.update();
  },
});
collabPanel.setOnOpenChange((open) => shareButton?.setAttribute('aria-expanded', String(open)));
document.body.append(collabPanel.element);

comments = new DocComments(ctx);
buildToolbar();
api.onDocState((state) => {
  if (!state) {
    if (dir) loadState(null);
    return;
  }
  if (!dir || state.dir !== dir) {
    loadState(state);
    return;
  }
  if (state.themeCss !== themeCss) {
    themeCss = state.themeCss;
    applyTheme();
    if (!selectedBlockId) renderDocumentInspector();
  }
  if (JSON.stringify(state.doc) !== JSON.stringify(doc)) {
    // An external tool (doc-agent, an editor) changed doc.json: adopt it live.
    doc = state.doc;
    if (selectedBlockId && !doc.blocks.some((block) => block.id === selectedBlockId)) selectedBlockId = null;
    if (editingFigureId && !doc.blocks.some((block) => block.id === editingFigureId)) editingFigureId = null;
    undoStack = [];
    redoStack = [];
    dirty = false;
    applyTheme();
    renderDoc();
    docTitleEl.textContent = doc.title;
    document.title = `DocWerk — ${doc.title}`;
    if (selectedBlockId) selectBlock(selectedBlockId);
    collab?.schedulePush(doc);
  }
});
void (async () => {
  const state = await api.getDocState();
  if (state) loadState(state);
  else renderWelcome();
})();
