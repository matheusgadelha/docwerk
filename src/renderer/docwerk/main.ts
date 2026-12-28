import 'katex/dist/katex.min.css';
import './style.css';
import type { Doc, DocBlock, FigureBlock, TableBlock } from '@shared/doc.js';
import { blockPlainText, emptyDoc, makeBlockId, newBlock, parseDocBlock } from '@shared/doc.js';
import { docOutline } from '@shared/docRefs.js';
import type { DocApi, DocSessionState } from '@shared/docIpc.js';
import { AgentPanel } from '../editor/agentPanel.js';
import { AgentLinkCard } from '../editor/agentLinkCard.js';
import { installAgentLink, setAgentLinkConnectRequest } from '../editor/agentLinkSession.js';
import {
  AGENT_ICON,
  COPY_ICON,
  DOWN_ICON,
  FILE_ICON,
  PENCIL_ICON,
  PLUS_ICON,
  PRINT_ICON,
  TRASH_ICON,
  UP_ICON,
  iconButton,
} from '../editor/icons.js';
import { renderDocumentBlocks, applyReferences, focusRequestedBlock } from './blocks.js';
import { DocComments, setCommentDocDir } from './comments.js';
import { formatInline } from './text.js';
import type { DocViewContext, FocusRequest, UpdateOptions } from './context.js';

const api = (window as unknown as { api: DocApi }).api;

const PAGE_SIZES = {
  letter: { w: 816, h: 1056 },
  a4: { w: 794, h: 1123 },
} as const;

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
  transact,
  openComments: (blockId, anchor) => comments?.open(blockId, anchor),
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
  if (options.focus) focusRequestedBlock(page, options.focus);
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

function setFigureEditing(blockId: string | null): void {
  editingFigureId = blockId;
  if (blockId) selectedBlockId = blockId;
  renderDoc();
}

function duplicateBlock(block: DocBlock): void {
  const copy = structuredClone(block);
  copy.id = makeBlockId();
  delete copy.comments;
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
  updateStatus();
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void flushSave();
  }, delay);
}

async function flushSave(): Promise<void> {
  if (!dir) return;
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (saving) return;
  saving = true;
  updateStatus();
  try {
    const saved = await api.saveDoc(doc);
    doc = saved;
    dirty = false;
    setStatusMessage(`Saved to ${dir}`);
  } catch (error) {
    setStatusMessage(error instanceof Error ? error.message : String(error));
  } finally {
    saving = false;
    updateStatus();
  }
}

async function openDocument(): Promise<void> {
  const state = await api.openDoc();
  if (state) loadState(state);
}

function loadState(state: DocSessionState | null): void {
  if (!state) {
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
  dir = state.dir;
  doc = state.doc;
  themeCss = state.themeCss;
  undoStack = [];
  redoStack = [];
  selectedBlockId = null;
  editingFigureId = null;
  dirty = false;
  comments?.close();
  setCommentDocDir(dir);
  applyTheme();
  agentPanel.setConnectCommand(dir);
  renderDoc();
  docTitleEl.textContent = doc.title;
  document.title = `DocWerk — ${doc.title}`;
}

function applyTheme(): void {
  themeStyle.textContent = themeCss;
}

function applyPageCss(): void {
  const size = typeof doc.page.size === 'string' ? PAGE_SIZES[doc.page.size] : doc.page.size;
  const root = document.documentElement.style;
  root.setProperty('--page-width', `${size.w}px`);
  root.setProperty('--page-height', `${size.h}px`);
  root.setProperty('--margin-top', `${doc.page.margins.top}px`);
  root.setProperty('--margin-right', `${doc.page.margins.right}px`);
  root.setProperty('--margin-bottom', `${doc.page.margins.bottom}px`);
  root.setProperty('--margin-left', `${doc.page.margins.left}px`);
  const sizeCss = typeof doc.page.size === 'string'
    ? doc.page.size
    : `${doc.page.size.w / 96}in ${doc.page.size.h / 96}in`;
  printStyle.textContent = `@page { size: ${sizeCss}; margin: ${doc.page.margins.top}px ${doc.page.margins.right}px ${doc.page.margins.bottom}px ${doc.page.margins.left}px; }`;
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
  statusLeft.textContent = statusMessage ?? `${wordCount()} words`;
  statusRight.textContent = !dir ? 'No document open' : saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved';
}

// --- rendering -------------------------------------------------------------

function renderDoc(focus?: FocusRequest): void {
  applyTheme();
  applyPageCss();
  if (!dir) {
    renderWelcome();
    return;
  }
  document.title = `DocWerk — ${doc.title}`;
  docTitleEl.textContent = doc.title;
  page.hidden = false;
  renderDocumentBlocks(page, ctx);
  applyReferences(page, doc);
  markSelection();
  renderOutline();
  renderInspector();
  comments?.refresh();
  updateStatus();
  agentPanel.setConnectCommand(dir);
  if (focus) requestAnimationFrame(() => focusRequestedBlock(page, focus));
}

function renderWelcome(): void {
  page.hidden = false;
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
    case 'figure':
      section.append(textField('Label', block.label ?? '', (value) => updateBlock({ ...block, label: value.trim() || undefined })));
      section.append(selectField('Width', block.width, [
        { value: 'column', label: 'Column width' }, { value: 'wide', label: 'Wide (into margins)' },
      ], (value) => updateBlock({ ...block, width: value as 'column' | 'wide' })));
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
    case 'toc':
      section.append(textField('Title', block.title, (value) => updateBlock({ ...block, title: value || 'Contents' })));
      break;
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

function renderDocumentInspector(): void {
  const docSection = inspectorSection('Document');
  docSection.append(
    textField('Title', doc.title, (value) => transact((draft) => { draft.title = value.trim() || 'Untitled document'; })),
    textField('Subtitle', doc.subtitle ?? '', (value) => transact((draft) => { draft.subtitle = value.trim() || undefined; })),
    textField('Authors', (doc.authors ?? []).join(', '), (value) => transact((draft) => {
      draft.authors = value.split(',').map((entry) => entry.trim()).filter(Boolean);
    })),
    textField('Date', doc.date ?? '', (value) => transact((draft) => { draft.date = value.trim() || undefined; })),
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
}

// --- toolbar ---------------------------------------------------------------

interface MenuItem {
  label: string;
  action: () => void;
}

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
    button.textContent = item.label;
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

function buildToolbar(): void {
  toolbarCenter.replaceChildren();
  toolbarRight.replaceChildren();
  const barLeft = document.querySelector<HTMLElement>('.bar-left')!;
  const openButton = iconButton(FILE_ICON, 'Open document folder', () => void openDocument(), 'ui-icon-button toolbar-button');
  openButton.id = 'open-doc-button';
  barLeft.append(openButton);

  const insert = document.createElement('button');
  insert.type = 'button';
  insert.className = 'toolbar-text-button';
  insert.textContent = 'Insert';
  insert.title = 'Insert a block';
  insert.addEventListener('click', () => openMenu(insert, [
    { label: 'Paragraph', action: () => insertBlock('paragraph') },
    { label: 'Heading 1', action: () => insertBlock('heading', { level: 1 }) },
    { label: 'Heading 2', action: () => insertBlock('heading', { level: 2 }) },
    { label: 'Heading 3', action: () => insertBlock('heading', { level: 3 }) },
    { label: 'Bulleted list', action: () => insertBlock('list') },
    { label: 'Numbered list', action: () => insertBlock('list', { ordered: true }) },
    { label: 'Quote', action: () => insertBlock('quote') },
    { label: 'Callout', action: () => insertBlock('callout') },
    { label: 'Code block', action: () => insertBlock('code') },
    { label: 'Math block', action: () => insertBlock('math') },
    { label: 'Table', action: () => insertBlock('table') },
    { label: 'Figure', action: () => insertBlock('figure') },
    { label: 'Table of contents', action: () => insertBlock('toc') },
    { label: 'Divider', action: () => insertBlock('divider') },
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
  toolbarCenter.append(
    insert,
    formatButton('B', 'Bold (Ctrl+B)', () => formatInline('strong')),
    formatButton('I', 'Italic (Ctrl+I)', () => formatInline('em')),
    formatButton('</>', 'Inline code', () => formatInline('code')),
  );

  const printButton = iconButton(PRINT_ICON, 'Print or save as PDF', () => window.print(), 'ui-icon-button toolbar-button');
  printButton.id = 'print-document-button';
  toolbarRight.append(printButton);
  agentButton = iconButton(AGENT_ICON, 'Agent — send comments to an agent', () => toggleAgentPanel(), 'bar-icon-button agent-toolbar-button');
  agentButton.setAttribute('aria-expanded', String(!agentPanel.element.hidden));
  agentButton.setAttribute('aria-controls', 'agent-chat-panel');
  toolbarRight.append(agentButton);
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
  }
});
void (async () => {
  const state = await api.getDocState();
  if (state) loadState(state);
  else renderWelcome();
})();
