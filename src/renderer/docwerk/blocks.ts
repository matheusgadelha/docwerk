import katex from 'katex';
import {
  makeBlockId,
  parseDocBlock,
  type CalloutBlock,
  type CodeBlock,
  type Doc,
  type DocBlock,
  type FigureBlock,
  type HeadingBlock,
  type ListBlock,
  type MathBlock,
  type ParagraphBlock,
  type QuoteBlock,
  type TableBlock,
  type TocBlock,
  type BibliographyBlock,
} from '@shared/doc.js';
import {
  dropBlockRelative,
  groupBlockRuns,
  type BlockDropPosition,
} from '@shared/docLayout.js';
import { numberDoc, referenceLabel, type HeadingEntry } from '@shared/docRefs.js';
import { bibliographyEntries, citationEntryText, citationLabel } from '@shared/docCitations.js';
import { COMMENT_ICON, PLUS_ICON } from '../editor/icons.js';
import { renderFigure } from './figure.js';
import {
  caretAtStart,
  caretOffsetInHost,
  deleteInlineRange,
  placeCaret,
  placeCaretAtTextOffset,
  readHostHtml,
  sanitizeInlineHtml,
  splitHostAtCaret,
  splitInlineHtmlAtOffset,
} from './text.js';
import type { DocViewContext, FocusRequest } from './context.js';

/** A partial render of a block placed on one page by the paginator. */
export interface FragmentSpec {
  /** 0-based page-fragment index for this block. */
  index: number;
  /** Number of fragments this block was split into. */
  total: number;
  /** Prose fragment HTML (heading/paragraph/quote/callout). */
  html?: string;
  /** List item subset, each with its global item index. */
  items?: Array<{ index: number; html: string }>;
  /** Table body row indices on this page; header renders on the first fragment. */
  rowIndices?: number[];
  /** Code lines on this page. */
  lines?: string;
  /** TOC entries on this page. */
  tocEntries?: HeadingEntry[];
  /** Bibliography entries on this page. */
  bibEntries?: Array<{ entry: Doc['bibliography'][number]; cited: boolean }>;
}

export interface BlockRenderOptions {
  fragment?: FragmentSpec;
  /** Heading block id -> 1-based page number, for TOC entries. */
  pageNumbers?: Map<string, number>;
}

const DRAG_HANDLE_ICON = '<svg class="ui-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><circle cx="5.5" cy="4" r="1.2"/><circle cx="10.5" cy="4" r="1.2"/><circle cx="5.5" cy="8" r="1.2"/><circle cx="10.5" cy="8" r="1.2"/><circle cx="5.5" cy="12" r="1.2"/><circle cx="10.5" cy="12" r="1.2"/></svg>';

let activeDrag: {
  sourceId: string;
  targetId: string | null;
  position: BlockDropPosition | null;
  indicator: HTMLElement | null;
  ghost: HTMLElement | null;
} | null = null;

function clearDragOverlay(): void {
  activeDrag?.indicator?.remove();
  activeDrag?.ghost?.remove();
  document.body.classList.remove('block-dragging');
  document.querySelectorAll('.block.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
  activeDrag = null;
}

function beginBlockDrag(block: DocBlock, ctx: DocViewContext, startEvent: PointerEvent, sourceWrapper: HTMLElement): void {
  startEvent.preventDefault();
  startEvent.stopPropagation();
  clearDragOverlay();

  const indicator = document.createElement('div');
  indicator.className = 'block-drop-indicator';
  indicator.hidden = true;
  document.body.append(indicator);

  const ghost = document.createElement('div');
  ghost.className = 'block-drag-ghost';
  ghost.textContent = block.type === 'figure' ? 'Figure' : block.type === 'table' ? 'Table' : block.type.charAt(0).toUpperCase() + block.type.slice(1);
  ghost.style.left = `${startEvent.clientX + 12}px`;
  ghost.style.top = `${startEvent.clientY + 12}px`;
  document.body.append(ghost);

  document.body.classList.add('block-dragging');
  sourceWrapper.classList.add('is-dragging');

  activeDrag = { sourceId: block.id, targetId: null, position: null, indicator, ghost };

  const computeDropTarget = (clientX: number, clientY: number): { target: HTMLElement; targetId: string; position: BlockDropPosition } | null => {
    const elements = document.elementsFromPoint(clientX, clientY);
    let candidate: HTMLElement | null = null;
    for (const el of elements) {
      const blk = (el as HTMLElement).closest?.<HTMLElement>('.block[data-block-id]');
      if (blk && blk.dataset.blockId && blk.dataset.blockId !== block.id) {
        candidate = blk;
        break;
      }
    }
    if (!candidate) {
      // Fallback: nearest block vertically within the document page.
      let bestDist = 48;
      for (const blk of document.querySelectorAll<HTMLElement>('#doc-page .block[data-block-id]')) {
        if (blk.dataset.blockId === block.id) continue;
        const r = blk.getBoundingClientRect();
        if (clientX < r.left - 60 || clientX > r.right + 60) continue;
        const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
        if (dy < bestDist) {
          bestDist = dy;
          candidate = blk;
        }
      }
    }
    if (!candidate || !candidate.dataset.blockId) return null;
    const rect = candidate.getBoundingClientRect();
    const relX = (clientX - rect.left) / Math.max(1, rect.width);
    const relY = (clientY - rect.top) / Math.max(1, rect.height);
    const sideZone = Math.min(0.28, 120 / Math.max(1, rect.width));
    let position: BlockDropPosition;
    if (relX <= sideZone) position = 'left';
    else if (relX >= 1 - sideZone) position = 'right';
    else position = relY < 0.5 ? 'before' : 'after';
    return { target: candidate, targetId: candidate.dataset.blockId, position };
  };

  const onMove = (event: PointerEvent): void => {
    if (!activeDrag) return;
    ghost.style.left = `${event.clientX + 12}px`;
    ghost.style.top = `${event.clientY + 12}px`;
    const hit = computeDropTarget(event.clientX, event.clientY);
    if (!hit) {
      activeDrag.targetId = null;
      activeDrag.position = null;
      indicator.hidden = true;
      return;
    }
    activeDrag.targetId = hit.targetId;
    activeDrag.position = hit.position;
    const rect = hit.target.getBoundingClientRect();
    indicator.hidden = false;
    if (hit.position === 'left' || hit.position === 'right') {
      indicator.className = 'block-drop-indicator vertical';
      indicator.style.left = `${Math.round(hit.position === 'left' ? rect.left - 4 : rect.right + 1)}px`;
      indicator.style.top = `${Math.round(rect.top)}px`;
      indicator.style.width = '4px';
      indicator.style.height = `${Math.max(24, Math.round(rect.height))}px`;
    } else {
      const rowEl = hit.target.closest<HTMLElement>('.doc-row');
      const box = rowEl ? rowEl.getBoundingClientRect() : rect;
      indicator.className = 'block-drop-indicator horizontal';
      indicator.style.left = `${Math.round(box.left)}px`;
      indicator.style.top = `${Math.round(hit.position === 'before' ? box.top - 3 : box.bottom + 1)}px`;
      indicator.style.width = `${Math.max(40, Math.round(box.width))}px`;
      indicator.style.height = '4px';
    }
  };

  const onUp = (): void => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('keydown', onKey);
    const result = activeDrag ? { sourceId: activeDrag.sourceId, targetId: activeDrag.targetId, position: activeDrag.position } : null;
    clearDragOverlay();
    if (result && result.targetId && result.position) {
      ctx.transact((doc) => {
        dropBlockRelative(doc, result.sourceId, result.targetId!, result.position!);
      });
      ctx.selectBlock(result.sourceId);
    }
  };

  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('keydown', onKey);
    clearDragOverlay();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('keydown', onKey);
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function wrapperFor(block: DocBlock, ctx: DocViewContext, fragment?: FragmentSpec): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = `block block-${block.type}`;
  wrapper.dataset.blockId = block.id;
  wrapper.id = `block-${block.id}`;
  const fragmentIndex = fragment?.index ?? 0;
  if (fragment) wrapper.dataset.fragmentIndex = String(fragment.index);

  if (fragmentIndex === 0) {
    const gutter = document.createElement('div');
    gutter.className = 'block-gutter';
    const dragHandle = document.createElement('button');
    dragHandle.type = 'button';
    dragHandle.className = 'block-gutter-button block-drag-handle';
    dragHandle.title = 'Drag to move or drop beside another block for columns';
    dragHandle.setAttribute('aria-label', 'Drag block');
    dragHandle.innerHTML = DRAG_HANDLE_ICON;
    dragHandle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      beginBlockDrag(block, ctx, event, wrapper);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'block-gutter-button';
    add.title = 'Insert paragraph below';
    add.setAttribute('aria-label', 'Insert paragraph below');
    add.innerHTML = PLUS_ICON;
    add.addEventListener('click', (event) => {
      event.stopPropagation();
      const next = parseDocBlock({ id: makeBlockId(), type: 'paragraph', html: '' });
      ctx.transact((doc) => insertAfter(doc, block.id, next), { focus: { blockId: next.id, where: 'start' } });
    });
    const commentButton = document.createElement('button');
    commentButton.type = 'button';
    commentButton.className = `block-gutter-button block-comment-button${block.comments?.length ? ' has-comments' : ''}`;
    const open = block.comments?.filter((comment) => !comment.parentId && !comment.resolved).length ?? 0;
    commentButton.title = open > 0 ? `${open} open comment${open === 1 ? '' : 's'}` : 'Add a comment';
    commentButton.setAttribute('aria-label', commentButton.title);
    commentButton.innerHTML = `${COMMENT_ICON}${open > 0 ? `<span class="comment-count">${open}</span>` : ''}`;
    commentButton.addEventListener('click', (event) => {
      event.stopPropagation();
      ctx.openComments(block.id, commentButton.getBoundingClientRect());
    });
    if (block.comments?.length) gutter.classList.add('has-comments');
    gutter.append(dragHandle, add, commentButton);
    wrapper.append(gutter);
  }
  wrapper.addEventListener('mousedown', () => ctx.selectBlock(block.id));
  return wrapper;
}

function insertAfter(doc: Doc, afterId: string, block: DocBlock): void {
  const index = doc.blocks.findIndex((candidate) => candidate.id === afterId);
  if (index < 0) doc.blocks.push(block);
  else doc.blocks.splice(index + 1, 0, block);
}

function insertAt(doc: Doc, index: number, block: DocBlock): void {
  doc.blocks.splice(Math.max(0, Math.min(doc.blocks.length, index)), 0, block);
}

function findBlock<T extends DocBlock>(doc: Doc, id: string): T | null {
  return (doc.blocks.find((block) => block.id === id) as T | undefined) ?? null;
}

// --- fragment gathering (pages mode) ---------------------------------------

function inlineFragmentHosts(blockId: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-frag-block="${CSS.escape(blockId)}"][data-frag-kind="inline"]`)]
    .sort((a, b) => Number(a.dataset.fragIndex) - Number(b.dataset.fragIndex));
}

export function gatherInlineFragments(blockId: string): string {
  const hosts = inlineFragmentHosts(blockId);
  const joined = hosts.map((host) => sanitizeInlineHtml(host.innerHTML, { preserveWhitespace: true })).join('');
  return sanitizeInlineHtml(joined);
}

function listItemHosts(blockId: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-frag-block="${CSS.escape(blockId)}"][data-frag-kind="list-item"]`)];
}

export function gatherListFragments(blockId: string): string[] {
  return listItemHosts(blockId).map((host) => sanitizeInlineHtml(host.innerHTML, { preserveWhitespace: true }));
}

function codeFragments(blockId: string): HTMLTextAreaElement[] {
  return [...document.querySelectorAll<HTMLTextAreaElement>(`textarea[data-frag-block="${CSS.escape(blockId)}"][data-frag-kind="code"]`)]
    .sort((a, b) => Number(a.dataset.fragIndex) - Number(b.dataset.fragIndex));
}

function gatherCodeFragments(blockId: string): string {
  return codeFragments(blockId).map((area) => area.value).join('\n');
}

function globalInlineOffset(blockId: string, host: HTMLElement): number {
  let total = 0;
  for (const candidate of inlineFragmentHosts(blockId)) {
    if (candidate === host) return total + (caretOffsetInHost(host) ?? 0);
    total += candidate.textContent?.length ?? 0;
  }
  return caretOffsetInHost(host) ?? 0;
}

function insertBlockAfterBlock(ctx: DocViewContext, blockId: string, next: DocBlock, beforeHtml: string): void {
  ctx.transact((draft) => {
    const current = draft.blocks.find((candidate) => candidate.id === blockId);
    const editable = current as { html?: string } | null;
    if (editable && typeof editable.html === 'string') editable.html = beforeHtml;
    insertAfter(draft, blockId, next);
  }, { focus: { blockId: next.id, where: 'start' } });
}

// --- editable hosts --------------------------------------------------------

interface EditableOptions {
  placeholder: string;
  onKeyDown?: (event: KeyboardEvent, host: HTMLElement) => boolean;
  /** Called after each input with the sanitized html; default replaces block.html. */
  onInput?: (html: string) => void;
  onBlur?: (host: HTMLElement) => void;
  fragment?: { kind: string; index: number };
}

function bindEditable(host: HTMLElement, block: DocBlock, ctx: DocViewContext, options: EditableOptions): void {
  host.classList.add('doc-editable');
  host.contentEditable = 'true';
  host.spellcheck = true;
  host.dataset.placeholder = options.placeholder;
  host.dataset.docEdit = 'true';
  if (options.fragment) {
    host.dataset.fragBlock = block.id;
    host.dataset.fragIndex = String(options.fragment.index);
    host.dataset.fragKind = options.fragment.kind;
  }
  host.addEventListener('focus', () => {
    ctx.selectBlock(block.id);
    ctx.checkpoint();
  });
  host.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text/plain');
    if (text !== undefined) {
      event.preventDefault();
      document.execCommand('insertText', false, text.replace(/\r\n?/g, '\n'));
    }
  });
  host.addEventListener('input', () => {
    if (options.onInput) options.onInput(readHostHtml(host));
  });
  host.addEventListener('blur', () => {
    if (!host.dataset.fragBlock) {
      host.innerHTML = sanitizeInlineHtml(host.innerHTML);
    }
    if (options.onBlur) options.onBlur(host);
  });
  host.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (options.onKeyDown?.(event, host)) return;
  });
}

/** Merge or remove the block when Backspace is pressed at the very start. */
function backspaceAtBlockStart(block: DocBlock, ctx: DocViewContext): boolean {
  const doc = ctx.doc;
  const index = doc.blocks.findIndex((candidate) => candidate.id === block.id);
  const previous = index > 0 ? doc.blocks[index - 1] : undefined;
  if (block.type === 'heading') {
    ctx.transact((draft) => {
      const current = findBlock<HeadingBlock>(draft, block.id);
      if (!current) return;
      const replacement = parseDocBlock({ id: current.id, type: 'paragraph', html: current.html, ...(current.comments ? { comments: current.comments } : {}) });
      draft.blocks.splice(index, 1, replacement);
    }, { focus: { blockId: block.id, where: 'start' } });
    return true;
  }
  const mergeable = previous && (previous.type === 'paragraph' || previous.type === 'heading' || previous.type === 'quote' || previous.type === 'callout');
  if (mergeable && previous && (previous.type === 'paragraph' || previous.type === 'heading' || previous.type === 'quote' || previous.type === 'callout')) {
    ctx.transact((draft) => {
      const prev = findBlock<ParagraphBlock>(draft, previous.id);
      const current = findBlock<HeadingBlock | ParagraphBlock | QuoteBlock | CalloutBlock>(draft, block.id);
      if (!prev || !current || !('html' in current)) return;
      prev.html = sanitizeInlineHtml(prev.html + (current as { html: string }).html);
      draft.blocks.splice(index, 1);
    }, { focus: { blockId: previous.id, where: 'end' } });
    return true;
  }
  return false;
}

function bindProseKeys(
  block: HeadingBlock | ParagraphBlock | QuoteBlock | CalloutBlock,
  ctx: DocViewContext,
  fragmentMode: boolean,
): (event: KeyboardEvent, host: HTMLElement) => boolean {
  return (event, target) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      let before: string;
      let after: string;
      if (fragmentMode) {
        const current = findBlock<HeadingBlock | ParagraphBlock | QuoteBlock | CalloutBlock>(ctx.doc, block.id);
        if (!current) return true;
        const offset = globalInlineOffset(block.id, target);
        const parts = splitInlineHtmlAtOffset(current.html, offset);
        before = parts.before;
        after = parts.after;
      } else {
        const parts = splitHostAtCaret(target);
        before = parts.before;
        after = parts.after;
        target.innerHTML = before;
      }
      let next: DocBlock;
      if (block.type === 'heading') {
        next = parseDocBlock({ id: makeBlockId(), type: 'paragraph', html: after });
      } else if (block.type === 'quote') {
        next = parseDocBlock({ id: makeBlockId(), type: 'quote', html: after });
      } else if (block.type === 'callout') {
        next = parseDocBlock({ id: makeBlockId(), type: 'callout', variant: block.variant, html: after });
      } else {
        next = parseDocBlock({ id: makeBlockId(), type: 'paragraph', html: after });
      }
      insertBlockAfterBlock(ctx, block.id, next, before);
      return true;
    }
    if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (!caretAtStart(target)) return false;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return false;
      event.preventDefault();
      const current = findBlock<HeadingBlock | ParagraphBlock | QuoteBlock | CalloutBlock>(ctx.doc, block.id);
      if (!current) return true;
      if (fragmentMode) {
        const offset = globalInlineOffset(block.id, target);
        if (offset > 0) {
          ctx.transact((draft) => {
            const live = findBlock<HeadingBlock | ParagraphBlock | QuoteBlock | CalloutBlock>(draft, block.id);
            if (live) (live as { html: string }).html = deleteInlineRange((live as { html: string }).html, offset - 1, offset);
          }, { focus: { blockId: block.id, offset: offset - 1 } });
          return true;
        }
      }
      if (!stripInline(target) && ctx.doc.blocks.length > 1) {
        const index = ctx.doc.blocks.findIndex((candidate) => candidate.id === block.id);
        const previous = index > 0 ? ctx.doc.blocks[index - 1] : undefined;
        ctx.transact((draft) => {
          draft.blocks.splice(index, 1);
        }, { focus: previous ? { blockId: previous.id, where: 'end' } : undefined });
        return true;
      }
      backspaceAtBlockStart(current, ctx);
      return true;
    }
    return false;
  };
}

function stripInline(host: HTMLElement): string {
  return sanitizeInlineHtml(host.innerHTML).replace(/<[^>]*>/g, '').trim();
}

// --- block renderers -------------------------------------------------------

function renderHeading(block: HeadingBlock, ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>): HTMLElement {
  const row = document.createElement('div');
  row.className = 'heading-row';
  const number = numbering.headings.get(block.id)?.number;
  const numberEl = document.createElement('span');
  numberEl.className = 'heading-number';
  numberEl.textContent = number ? `${number}` : '';
  const heading = document.createElement(`h${block.level}`) as HTMLElement;
  heading.innerHTML = block.html;
  bindEditable(heading, block, ctx, {
    placeholder: block.level === 1 ? 'Title' : 'Heading',
    onInput: (html) => ctx.patchBlock(block.id, (current) => ({ ...current, html } as DocBlock), { render: false, history: false }),
    onKeyDown: bindProseKeys(block, ctx, false),
  });
  row.append(numberEl, heading);
  return row;
}

function renderParagraph(block: ParagraphBlock, ctx: DocViewContext, fragment?: FragmentSpec): HTMLElement {
  const p = document.createElement('p');
  p.innerHTML = fragment?.html ?? block.html;
  bindEditable(p, block, ctx, {
    placeholder: 'Write something…',
    fragment: fragment ? { kind: 'inline', index: fragment.index } : undefined,
    onKeyDown: bindProseKeys(block, ctx, Boolean(fragment)),
    onInput: (html) => {
      if (fragment) {
        ctx.patchBlock(block.id, (current) => ({ ...current, html: gatherInlineFragments(block.id) } as DocBlock), { render: false, history: false });
      } else {
        ctx.patchBlock(block.id, (current) => ({ ...current, html } as DocBlock), { render: false, history: false });
      }
      void html;
    },
  });
  return p;
}

function renderQuote(block: QuoteBlock, ctx: DocViewContext, fragment?: FragmentSpec): HTMLElement {
  const quote = document.createElement('blockquote');
  quote.innerHTML = fragment?.html ?? block.html;
  bindEditable(quote, block, ctx, {
    placeholder: 'Quote',
    fragment: fragment ? { kind: 'inline', index: fragment.index } : undefined,
    onKeyDown: bindProseKeys(block, ctx, Boolean(fragment)),
    onInput: () => {
      ctx.patchBlock(block.id, (current) => ({ ...current, html: fragment ? gatherInlineFragments(block.id) : quote.innerHTML } as DocBlock), { render: false, history: false });
    },
  });
  return quote;
}

function renderCallout(block: CalloutBlock, ctx: DocViewContext, fragment?: FragmentSpec): HTMLElement {
  const box = document.createElement('div');
  box.className = `callout callout-${block.variant}`;
  const label = document.createElement('div');
  label.className = 'callout-label';
  label.textContent = block.variant === 'tip' ? 'Tip' : block.variant === 'warning' ? 'Warning' : 'Note';
  const body = document.createElement('div');
  body.innerHTML = fragment?.html ?? block.html;
  bindEditable(body, block, ctx, {
    placeholder: 'Callout text…',
    fragment: fragment ? { kind: 'inline', index: fragment.index } : undefined,
    onKeyDown: bindProseKeys(block, ctx, Boolean(fragment)),
    onInput: () => {
      ctx.patchBlock(block.id, (current) => ({ ...current, html: fragment ? gatherInlineFragments(block.id) : sanitizeInlineHtml(body.innerHTML) } as DocBlock), { render: false, history: false });
    },
  });
  box.append(label, body);
  return box;
}

function renderList(block: ListBlock, ctx: DocViewContext, fragment?: FragmentSpec): HTMLElement {
  const list = document.createElement(block.ordered ? 'ol' : 'ul');
  list.className = 'doc-list';
  const items = fragment?.items ?? block.items.map((html, index) => ({ index, html }));
  for (const item of items) {
    const li = document.createElement('li');
    const host = document.createElement('div');
    host.className = 'list-item-host';
    host.innerHTML = item.html;
    host.dataset.itemIndex = String(item.index);
    bindEditable(host, block, ctx, {
      placeholder: 'List item',
      fragment: { kind: 'list-item', index: item.index },
      onInput: () => {
        ctx.patchBlock(block.id, (current) => ({ ...current, items: gatherListFragments(block.id) } as DocBlock), { render: false, history: false });
      },
      onKeyDown: (event, target) => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          const hosts = listItemHosts(block.id);
          const position = hosts.indexOf(target as HTMLElement);
          const all = gatherListFragments(block.id);
          const at = position >= 0 ? position : item.index;
          const parts = splitHostAtCaret(target);
          target.innerHTML = parts.before;
          all[at] = parts.before;
          all.splice(at + 1, 0, parts.after);
          ctx.patchBlock(block.id, (current) => ({ ...current, items: all } as DocBlock), { render: true, history: true, focus: { blockId: block.id, item: at + 1, where: 'start' } });
          return true;
        }
        if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey) {
          if (!caretAtStart(target)) return false;
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed) return false;
          event.preventDefault();
          const hosts = listItemHosts(block.id);
          const position = hosts.indexOf(target as HTMLElement);
          const all = gatherListFragments(block.id);
          const at = position >= 0 ? position : item.index;
          if (at > 0) {
            all[at - 1] = sanitizeInlineHtml(all[at - 1]! + all[at]!);
            all.splice(at, 1);
            ctx.patchBlock(block.id, (current) => ({ ...current, items: all } as DocBlock), { render: true, history: true, focus: { blockId: block.id, item: at - 1, where: 'end' } });
          } else if (all.length > 1) {
            const first = all.shift()!;
            const paragraph = parseDocBlock({ id: makeBlockId(), type: 'paragraph', html: first });
            ctx.transact((draft) => {
              const current = findBlock<ListBlock>(draft, block.id);
              if (!current) return;
              current.items = all;
              const atIndex = draft.blocks.findIndex((candidate) => candidate.id === block.id);
              insertAt(draft, atIndex, paragraph);
            }, { focus: { blockId: paragraph.id, where: 'end' } });
          } else {
            const paragraph = parseDocBlock({ id: block.id, type: 'paragraph', html: all[0] ?? '', ...(block.comments ? { comments: block.comments } : {}) });
            ctx.transact((draft) => {
              const atIndex = draft.blocks.findIndex((candidate) => candidate.id === block.id);
              if (atIndex >= 0) draft.blocks.splice(atIndex, 1, paragraph);
            }, { focus: { blockId: block.id, where: 'start' } });
          }
          return true;
        }
        return false;
      },
    });
    li.append(host);
    list.append(li);
  }
  return list;
}

function renderTable(block: TableBlock, ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>, fragment?: FragmentSpec): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'table-figure';
  const table = document.createElement('table');
  const showHeader = !fragment || fragment.index === 0;
  if (showHeader) {
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    block.header.forEach((value, col) => {
      const th = document.createElement('th');
      th.textContent = value;
      th.dataset.row = '-1';
      th.dataset.col = String(col);
      bindCell(th, block, ctx, -1, col);
      headRow.append(th);
    });
    thead.append(headRow);
    table.append(thead);
  }
  const tbody = document.createElement('tbody');
  const rowIndices = fragment?.rowIndices ?? block.rows.map((_, index) => index);
  for (const rowIndex of rowIndices) {
    const row = block.rows[rowIndex] ?? [];
    const tr = document.createElement('tr');
    row.forEach((value, col) => {
      const td = document.createElement('td');
      td.textContent = value;
      td.dataset.row = String(rowIndex);
      td.dataset.col = String(col);
      bindCell(td, block, ctx, rowIndex, col);
      tr.append(td);
    });
    tbody.append(tr);
  }
  table.append(tbody);
  figure.append(table);

  const lastFragment = !fragment || fragment.index === fragment.total - 1;
  if (lastFragment) {
    const caption = document.createElement('figcaption');
    caption.className = 'table-caption';
    const label = numbering.labels.get(block.label ?? '')?.text ?? (block.label ? '' : tableText(ctx.doc, block.id));
    if (label) {
      const num = document.createElement('span');
      num.className = 'caption-number';
      num.textContent = `${label}. `;
      caption.append(num);
    }
    const cap = document.createElement('span');
    cap.className = 'doc-editable caption-edit';
    cap.contentEditable = 'true';
    cap.dataset.placeholder = 'Table caption';
    cap.textContent = block.caption;
    cap.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
    cap.addEventListener('input', () => ctx.patchBlock(block.id, (current) => ({ ...current, caption: cap.innerText.trim() } as DocBlock), { render: false, history: false }));
    cap.addEventListener('blur', () => { cap.textContent = cap.innerText.trim(); });
    cap.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); cap.blur(); }
    });
    caption.append(cap);
    figure.append(caption);
  }
  return figure;
}

function tableText(doc: Doc, blockId: string): string {
  let count = 0;
  for (const block of doc.blocks) {
    if (block.type !== 'table') continue;
    count += 1;
    if (block.id === blockId) return `Table ${count}`;
  }
  return 'Table';
}

function bindCell(cell: HTMLElement, block: TableBlock, ctx: DocViewContext, row: number, col: number): void {
  cell.contentEditable = 'true';
  cell.spellcheck = true;
  cell.dataset.docEdit = 'true';
  cell.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  cell.addEventListener('input', () => {
    const value = cell.innerText.replace(/\n+/g, ' ').trim();
    ctx.patchBlock(block.id, (current) => {
      if (current.type !== 'table') return current;
      const header = current.header.map((entry, i) => (row === -1 && i === col ? value : entry));
      const rows = current.rows.map((entries, r) => entries.map((entry, c) => (r === row && c === col ? value : entry)));
      return { ...current, header, rows };
    }, { render: false, history: false });
  });
  cell.addEventListener('blur', () => {
    cell.textContent = cell.innerText.replace(/\n+/g, ' ').trim();
  });
  cell.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      moveTableCell(cell, block, ctx, 1, 0);
      cell.blur();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      moveTableCell(cell, block, ctx, 0, event.shiftKey ? -1 : 1);
    }
  });
}

function moveTableCell(from: HTMLElement, block: TableBlock, ctx: DocViewContext, dRow: number, dCol: number): void {
  const root = document.getElementById('doc-page');
  if (!root) return;
  const cells = [...root.querySelectorAll<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"] th, [data-block-id="${CSS.escape(block.id)}"] td`)];
  const index = cells.indexOf(from);
  if (index < 0) return;
  if (dRow !== 0) {
    const row = Number(from.dataset.row);
    const col = from.dataset.col;
    const nextRow = row + dRow;
    const maxRow = block.rows.length - 1;
    if (nextRow > maxRow) {
      ctx.transact((draft) => {
        const current = findBlock<TableBlock>(draft, block.id);
        if (current) current.rows.push(current.header.map(() => ''));
      }, { render: true });
      requestAnimationFrame(() => {
        const newCell = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"] [data-row="${maxRow + 1}"][data-col="${col}"]`);
        if (newCell) placeCaret(newCell, 'end');
      });
      return;
    }
    if (nextRow < -1) return;
    const target = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"] [data-row="${nextRow}"][data-col="${col}"]`);
    target?.focus();
    return;
  }
  const targetIndex = index + dCol;
  if (targetIndex >= 0 && targetIndex < cells.length) cells[targetIndex]!.focus();
}

function renderCode(block: CodeBlock, ctx: DocViewContext, fragment?: FragmentSpec): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'code-block';
  const showBar = !fragment || fragment.index === 0;
  if (showBar) {
    const bar = document.createElement('div');
    bar.className = 'code-bar';
    const lang = document.createElement('input');
    lang.className = 'code-language';
    lang.value = block.language;
    lang.spellcheck = false;
    lang.title = 'Language';
    lang.setAttribute('aria-label', 'Code language');
    lang.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
    lang.addEventListener('input', () => ctx.patchBlock(block.id, (current) => ({ ...current, language: lang.value.trim() || 'plaintext' } as DocBlock), { render: false, history: false }));
    bar.append(lang);
    figure.append(bar);
  }
  const textarea = document.createElement('textarea');
  textarea.className = 'code-editor';
  textarea.spellcheck = false;
  textarea.wrap = 'off';
  textarea.value = fragment?.lines ?? block.code;
  textarea.rows = Math.max(2, textarea.value.split('\n').length);
  textarea.dataset.docEdit = 'true';
  if (fragment) {
    textarea.dataset.fragBlock = block.id;
    textarea.dataset.fragIndex = String(fragment.index);
    textarea.dataset.fragKind = 'code';
  }
  const fit = (): void => {
    if (fragment) {
      // Fixed line count per fragment keeps page breaks stable while typing.
      textarea.style.height = '';
      return;
    }
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(52, textarea.scrollHeight + 4)}px`;
  };
  textarea.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  textarea.addEventListener('input', () => {
    fit();
    if (fragment) {
      ctx.patchBlock(block.id, (current) => ({ ...current, code: gatherCodeFragments(block.id) } as DocBlock), { render: false, history: false });
    } else {
      ctx.patchBlock(block.id, (current) => ({ ...current, code: textarea.value } as DocBlock), { render: false, history: false });
    }
  });
  requestAnimationFrame(fit);
  figure.append(textarea);
  const lastFragment = !fragment || fragment.index === fragment.total - 1;
  if (lastFragment) {
    const caption = document.createElement('figcaption');
    caption.className = 'code-caption doc-editable';
    caption.contentEditable = 'true';
    caption.dataset.placeholder = 'Code caption';
    caption.textContent = block.caption;
    caption.dataset.docEdit = 'true';
    caption.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
    caption.addEventListener('input', () => ctx.patchBlock(block.id, (current) => ({ ...current, caption: caption.innerText.trim() } as DocBlock), { render: false, history: false }));
    caption.addEventListener('blur', () => { caption.textContent = caption.innerText.trim(); });
    caption.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); caption.blur(); } });
    figure.append(caption);
  }
  return figure;
}

function renderMath(block: MathBlock, ctx: DocViewContext): HTMLElement {
  const box = document.createElement('div');
  box.className = 'math-block';
  const render = document.createElement('div');
  render.className = 'math-render';
  const source = document.createElement('textarea');
  source.className = 'math-source';
  source.spellcheck = false;
  source.hidden = true;
  source.value = block.tex;
  const draw = (): void => {
    if (!block.tex.trim()) {
      render.innerHTML = '<span class="math-empty">Empty math block — double-click to edit</span>';
      return;
    }
    try {
      katex.render(block.tex, render, { displayMode: true, throwOnError: false });
    } catch {
      render.textContent = block.tex;
    }
  };
  draw();
  const edit = (): void => {
    render.hidden = true;
    source.hidden = false;
    source.style.height = 'auto';
    source.style.height = `${Math.max(64, source.scrollHeight + 4)}px`;
    source.focus();
    source.select();
  };
  const finish = (save: boolean): void => {
    if (source.hidden) return;
    if (save && source.value !== block.tex) {
      const next = { ...block, tex: source.value };
      source.hidden = true;
      render.hidden = false;
      ctx.updateBlock(next, { history: true, render: true });
      return;
    }
    source.hidden = true;
    render.hidden = false;
  };
  render.title = 'Double-click to edit';
  render.addEventListener('dblclick', edit);
  box.addEventListener('click', () => ctx.selectBlock(block.id));
  source.addEventListener('blur', () => finish(true));
  source.addEventListener('input', () => {
    source.style.height = 'auto';
    source.style.height = `${Math.max(64, source.scrollHeight + 4)}px`;
  });
  source.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      source.value = block.tex;
      finish(false);
    }
    event.stopPropagation();
  });
  box.append(render, source);
  return box;
}

function figureScalePercent(block: FigureBlock): number {
  if (typeof block.scale === 'number' && Number.isFinite(block.scale)) {
    return Math.round(Math.max(25, Math.min(140, block.scale)));
  }
  return block.width === 'wide' ? 115 : 100;
}

function applyFigureScaleStyle(figure: HTMLElement, scale: number): void {
  if (scale <= 100) {
    figure.style.width = scale === 100 ? '' : `${scale}%`;
    figure.style.marginLeft = scale === 100 ? '' : 'auto';
    figure.style.marginRight = scale === 100 ? '' : 'auto';
  } else {
    // Expand symmetrically into the page margins.
    const extraPct = (scale - 100) / 2;
    figure.style.width = `${scale}%`;
    figure.style.marginLeft = `-${extraPct}%`;
    figure.style.marginRight = `-${extraPct}%`;
  }
}

function renderFigureBlock(block: FigureBlock, ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>): HTMLElement {
  const figure = document.createElement('figure');
  const inRow = Boolean(block.rowGroup);
  const scale = inRow ? 100 : figureScalePercent(block);
  figure.className = `figure-block figure-width-${scale > 100 ? 'wide' : 'column'}`;
  applyFigureScaleStyle(figure, scale);
  figure.append(renderFigure(block, ctx));
  const caption = document.createElement('figcaption');
  caption.className = 'figure-caption';
  const number = figureNumberText(ctx.doc, block.id);
  const num = document.createElement('span');
  num.className = 'caption-number';
  num.textContent = `${number}. `;
  const cap = document.createElement('span');
  cap.className = 'doc-editable caption-edit';
  cap.contentEditable = 'true';
  cap.dataset.placeholder = 'Add a caption';
  cap.textContent = block.caption;
  cap.dataset.docEdit = 'true';
  cap.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  cap.addEventListener('input', () => ctx.patchBlock(block.id, (current) => ({ ...current, caption: cap.innerText.replace(/\n+/g, ' ').trim() } as DocBlock), { render: false, history: false }));
  cap.addEventListener('blur', () => { cap.textContent = cap.innerText.replace(/\n+/g, ' ').trim(); });
  cap.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); cap.blur(); }
  });
  caption.append(num, cap);
  figure.append(caption);
  if (block.label) {
    const tag = document.createElement('div');
    tag.className = 'figure-label';
    tag.textContent = block.label;
    figure.append(tag);
  }
  void numbering;
  return figure;
}

function figureNumberText(doc: Doc, blockId: string): string {
  let count = 0;
  for (const block of doc.blocks) {
    if (block.type !== 'figure') continue;
    count += 1;
    if (block.id === blockId) return `Figure ${count}`;
  }
  return 'Figure';
}

function renderToc(block: TocBlock, _ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>, fragment?: FragmentSpec, pageNumbers?: Map<string, number>): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = 'toc';
  const firstFragment = !fragment || fragment.index === 0;
  if (firstFragment) {
    const title = document.createElement('div');
    title.className = 'toc-title';
    title.textContent = block.title;
    nav.append(title);
  }
  const entries = fragment?.tocEntries ?? [...numbering.headings.values()];
  if (entries.length === 0 && firstFragment) {
    const empty = document.createElement('div');
    empty.className = 'toc-empty';
    empty.textContent = 'Headings will appear here.';
    nav.append(empty);
    return nav;
  }
  const list = document.createElement('ol');
  for (const heading of entries) {
    const li = document.createElement('li');
    li.className = `toc-level-${heading.level}`;
    const link = document.createElement('a');
    link.href = `#block-${heading.blockId}`;
    const titleSpan = document.createElement('span');
    titleSpan.className = 'toc-entry-title';
    titleSpan.textContent = `${heading.number}  ${heading.title || '(untitled)'}`;
    link.append(titleSpan);
    if (pageNumbers) {
      const page = document.createElement('span');
      page.className = 'toc-page';
      page.textContent = String(pageNumbers.get(heading.blockId) ?? '');
      link.append(page);
    }
    link.addEventListener('click', (event) => {
      event.preventDefault();
      const target = document.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(heading.blockId)}"]`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    li.append(link);
    list.append(li);
  }
  nav.append(list);
  return nav;
}

function renderBibliography(block: BibliographyBlock, ctx: DocViewContext, fragment?: FragmentSpec): HTMLElement {
  const section = document.createElement('section');
  section.className = 'bibliography';
  const firstFragment = !fragment || fragment.index === 0;
  if (firstFragment) {
    const title = document.createElement('h2');
    title.className = 'bibliography-title';
    title.textContent = block.title || 'References';
    section.append(title);
  }
  const entries = fragment?.bibEntries ?? bibliographyEntries(ctx.doc);
  if (entries.length === 0 && firstFragment) {
    const empty = document.createElement('p');
    empty.className = 'bibliography-empty';
    empty.textContent = 'No references yet — add entries in the Document panel.';
    section.append(empty);
    return section;
  }
  for (const { entry } of entries) {
    const row = document.createElement('p');
    row.className = 'bibliography-entry';
    row.id = `cite-${entry.id}`;
    row.textContent = citationEntryText(entry);
    section.append(row);
  }
  return section;
}

/** Render one block wrapper with optional pagination fragment. */
export function renderBlock(block: DocBlock, ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>, options: BlockRenderOptions = {}): HTMLElement {
  const fragment = options.fragment;
  const wrapper = wrapperFor(block, ctx, fragment);
  switch (block.type) {
    case 'heading':
      wrapper.append(renderHeading(block, ctx, numbering));
      break;
    case 'paragraph':
      wrapper.append(renderParagraph(block, ctx, fragment));
      break;
    case 'quote':
      wrapper.append(renderQuote(block, ctx, fragment));
      break;
    case 'callout':
      wrapper.append(renderCallout(block, ctx, fragment));
      break;
    case 'list':
      wrapper.append(renderList(block, ctx, fragment));
      break;
    case 'table':
      wrapper.append(renderTable(block, ctx, numbering, fragment));
      break;
    case 'code':
      wrapper.append(renderCode(block, ctx, fragment));
      break;
    case 'math':
      wrapper.append(renderMath(block, ctx));
      break;
    case 'figure':
      wrapper.append(renderFigureBlock(block, ctx, numbering));
      break;
    case 'toc':
      wrapper.append(renderToc(block, ctx, numbering, fragment, options.pageNumbers));
      break;
    case 'bibliography':
      wrapper.append(renderBibliography(block, ctx, fragment));
      break;
    case 'divider': {
      const hr = document.createElement('hr');
      hr.className = 'doc-divider';
      wrapper.append(hr);
      break;
    }
  }
  return wrapper;
}

/** Render a side-by-side multi-column row with draggable column splitters. */
export function renderBlockRow(
  groupId: string,
  blocks: DocBlock[],
  ctx: DocViewContext,
  numbering: ReturnType<typeof numberDoc>,
  options: BlockRenderOptions = {},
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'doc-row';
  row.dataset.rowGroup = groupId;
  const weights = blocks.map((b) => (typeof b.colWeight === 'number' && Number.isFinite(b.colWeight) ? b.colWeight : 1));
  const cols: HTMLElement[] = [];

  blocks.forEach((block, index) => {
    const col = document.createElement('div');
    col.className = 'doc-row-col';
    col.style.flex = `${weights[index]} 1 0%`;
    col.append(renderBlock(block, ctx, numbering, options));
    cols.push(col);
    row.append(col);

    if (index < blocks.length - 1) {
      const divider = document.createElement('div');
      divider.className = 'doc-row-divider';
      divider.title = 'Drag to resize columns';
      divider.setAttribute('aria-label', 'Resize columns');
      divider.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const leftBlock = blocks[index]!;
        const rightBlock = blocks[index + 1]!;
        const leftCol = cols[index]!;
        const rightCol = cols[index + 1]!;
        const startX = event.clientX;
        const leftWidth = leftCol.getBoundingClientRect().width;
        const rightWidth = rightCol.getBoundingClientRect().width;
        const pairWidth = Math.max(1, leftWidth + rightWidth);
        const startLeftW = weights[index]!;
        const startRightW = weights[index + 1]!;
        const pairWeight = startLeftW + startRightW;
        let nextLeftW = startLeftW;
        let nextRightW = startRightW;
        row.classList.add('resizing-cols');

        const onMove = (moveEvent: PointerEvent) => {
          const dx = moveEvent.clientX - startX;
          const frac = Math.max(0.2, Math.min(0.8, (leftWidth + dx) / pairWidth));
          // Gentle snap to 50/50 within 2%.
          const snapped = Math.abs(frac - 0.5) <= 0.02 ? 0.5 : frac;
          nextLeftW = Math.round(pairWeight * snapped * 100) / 100;
          nextRightW = Math.round((pairWeight - nextLeftW) * 100) / 100;
          leftCol.style.flex = `${nextLeftW} 1 0%`;
          rightCol.style.flex = `${nextRightW} 1 0%`;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          row.classList.remove('resizing-cols');
          if (nextLeftW !== startLeftW || nextRightW !== startRightW) {
            weights[index] = nextLeftW;
            weights[index + 1] = nextRightW;
            ctx.transact((doc) => {
              const lb = doc.blocks.find((b) => b.id === leftBlock.id);
              const rb = doc.blocks.find((b) => b.id === rightBlock.id);
              if (lb) lb.colWeight = nextLeftW;
              if (rb) rb.colWeight = nextRightW;
            });
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      row.append(divider);
    }
  });
  return row;
}

/**
 * Render all blocks into the document page as a single flowing page (Flow
 * view, and the building block for the paginator).
 */
export function renderDocumentBlocks(container: HTMLElement, ctx: DocViewContext): void {
  container.replaceChildren();
  const numbering = numberDoc(ctx.doc);
  for (const run of groupBlockRuns(ctx.doc.blocks)) {
    if (run.kind === 'row') {
      container.append(renderBlockRow(run.groupId, run.blocks, ctx, numbering));
    } else {
      container.append(renderBlock(run.block, ctx, numbering));
    }
  }
  const refs = [...container.querySelectorAll<HTMLElement>('sup[data-footnote]')];
  if (refs.length > 0) {
    const endnotes = document.createElement('section');
    endnotes.className = 'doc-endnotes';
    refs.forEach((ref, index) => {
      const row = document.createElement('div');
      row.className = 'page-footnote';
      const num = document.createElement('span');
      num.className = 'page-footnote-number';
      num.textContent = `[${index + 1}]`;
      const body = document.createElement('span');
      body.className = 'page-footnote-text';
      body.textContent = ref.dataset.footnote ?? '';
      row.append(num, body);
      row.title = 'Jump to reference';
      row.addEventListener('click', () => ref.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      endnotes.append(row);
    });
    container.append(endnotes);
  }
}

/**
 * Resolve cross-references, citations and footnote numbers inside rendered
 * content. Runs after every render of the document page.
 */
export function applyReferences(root: HTMLElement, doc: Doc): void {
  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[data-ref]')) {
    const target = anchor.dataset.ref ?? '';
    const label = referenceLabel(doc, target);
    anchor.textContent = label ?? `[${target}?]`;
    anchor.classList.toggle('unresolved-ref', !label);
    anchor.title = label ? `Go to ${label}` : `Unresolved reference: ${target}`;
    let targetBlock: string | null = null;
    for (const block of doc.blocks) {
      if (block.id === target) targetBlock = block.id;
      const lab = 'label' in block ? block.label : undefined;
      if (lab && lab === target) targetBlock = block.id;
    }
    if (targetBlock) anchor.href = `#block-${targetBlock}`;
    anchor.onclick = (event) => {
      event.preventDefault();
      if (!label || !targetBlock) return;
      root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(targetBlock)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }
  for (const citation of root.querySelectorAll<HTMLElement>('[data-cite]')) {
    const key = citation.dataset.cite ?? '';
    const label = citationLabel(doc, key);
    citation.textContent = label ?? `[${key}?]`;
    citation.classList.add('citation');
    citation.classList.toggle('unresolved-citation', !label);
    citation.title = label ? `Citation: ${key}` : `Unresolved citation: ${key}`;
    citation.dataset.citeLabel = label ?? `[${key}?]`;
    citation.onclick = (event) => {
      event.preventDefault();
      root.querySelector<HTMLElement>(`#cite-${CSS.escape(key)}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
  }
  let footnoteNumber = 0;
  for (const ref of root.querySelectorAll<HTMLElement>('sup[data-footnote]')) {
    footnoteNumber += 1;
    ref.textContent = `[${footnoteNumber}]`;
    ref.classList.add('footnote-ref');
    ref.title = ref.dataset.footnote ?? '';
  }
}

function locateCommentRange(host: HTMLElement, range: { quote: string; start?: number; end?: number; prefix?: string; suffix?: string }): { start: number; end: number } | null {
  const text = host.textContent ?? '';
  if (!range.quote) return null;
  if (range.start !== undefined && range.end !== undefined && range.end <= text.length) {
    if (text.slice(range.start, range.end) === range.quote) return { start: range.start, end: range.end };
  }
  let from = 0;
  while (from <= text.length) {
    const at = text.indexOf(range.quote, from);
    if (at < 0) break;
    if (!range.prefix && !range.suffix) return { start: at, end: at + range.quote.length };
    const prefixOk = !range.prefix || text.slice(Math.max(0, at - range.prefix.length), at) === range.prefix;
    const suffixOk = !range.suffix || text.slice(at + range.quote.length, at + range.quote.length + range.suffix.length) === range.suffix;
    if (prefixOk || suffixOk) return { start: at, end: at + range.quote.length };
    from = at + 1;
  }
  return null;
}

/** Wrap comment anchors in the rendered prose with highlight marks. */
export function applyCommentHighlights(root: HTMLElement, doc: Doc, ctxRef?: DocViewContext): void {
  for (const block of doc.blocks) {
    const roots = block.comments?.filter((comment) => !comment.parentId && comment.range) ?? [];
    if (roots.length === 0) continue;
    const hosts = [...root.querySelectorAll<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"] [data-doc-edit="true"]`)]
      .filter((host) => host.tagName !== 'TEXTAREA' && host.tagName !== 'INPUT' && !host.classList.contains('caption-edit'));
    if (hosts.length === 0) continue;
    for (const comment of roots) {
      for (const host of hosts) {
        const located = locateCommentRange(host, comment.range!);
        if (!located) continue;
        wrapTextRange(host, located.start, located.end, comment.id, comment.resolved, comment.text, ctxRef);
        break;
      }
    }
  }
}

function wrapTextRange(host: HTMLElement, start: number, end: number, commentId: string, resolved: boolean, text: string, ctxRef?: DocViewContext): void {
  if (end <= start) return;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  let cursor = 0;
  let node = walker.nextNode() as Text | null;
  while (node) {
    if (node.parentElement?.closest('mark.comment-highlight')) {
      // already highlighted by an earlier range
    } else {
      const length = node.nodeValue?.length ?? 0;
      nodes.push({ node, start: cursor, end: cursor + length });
      cursor += length;
    }
    node = walker.nextNode() as Text | null;
  }
  for (const segment of nodes) {
    if (segment.end <= start || segment.start >= end) continue;
    const from = Math.max(0, start - segment.start);
    const to = Math.min(segment.node.nodeValue!.length, end - segment.start);
    if (to <= from) continue;
    const range = document.createRange();
    range.setStart(segment.node, from);
    range.setEnd(segment.node, to);
    const mark = document.createElement('mark');
    mark.className = `comment-highlight${resolved ? ' resolved' : ''}`;
    mark.dataset.commentId = commentId;
    mark.title = text;
    try {
      range.surroundContents(mark);
      mark.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const blockId = host.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
        if (blockId) ctxRef?.openComments(blockId, mark.getBoundingClientRect(), { threadId: commentId });
      });
    } catch {
      // Skip ranges that cross element boundaries in an unusual way.
    }
  }
}

/** Find the editable host for a focus request after rendering. */
export function focusRequestedBlock(root: HTMLElement, focus: FocusRequest): void {
  const wrappers = [...root.querySelectorAll<HTMLElement>(`[data-block-id="${CSS.escape(focus.blockId)}"]`)];
  if (wrappers.length === 0) return;
  let host: HTMLElement | null = null;
  if (focus.row !== undefined && focus.col !== undefined) {
    host = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(focus.blockId)}"] [data-row="${focus.row}"][data-col="${focus.col}"]`);
  } else if (focus.part === 'caption') {
    host = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(focus.blockId)}"] .caption-edit, [data-block-id="${CSS.escape(focus.blockId)}"] .code-caption`);
  } else if (focus.item !== undefined) {
    host = root.querySelector<HTMLElement>(`.list-item-host[data-item-index="${focus.item}"]`);
    if (!host || !host.closest(`[data-block-id="${CSS.escape(focus.blockId)}"]`)) {
      host = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(focus.blockId)}"] .list-item-host[data-item-index="${focus.item}"]`)
        ?? root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(focus.blockId)}"] .list-item-host`);
    }
  } else {
    host = wrappers[0]!.querySelector<HTMLElement>('[contenteditable="true"], textarea, .math-source');
  }
  if (!host) {
    wrappers[0]!.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (focus.offset !== undefined && host.isContentEditable) {
    if (host.dataset.fragBlock) {
      const hosts = inlineFragmentHosts(focus.blockId);
      let remaining = focus.offset;
      let chosen = hosts[0] ?? host;
      let local = remaining;
      for (const candidate of hosts) {
        const length = candidate.textContent?.length ?? 0;
        if (remaining <= length) {
          chosen = candidate;
          local = remaining;
          break;
        }
        remaining -= length;
        chosen = candidate;
        local = length;
      }
      chosen.scrollIntoView({ block: 'nearest' });
      placeCaretAtTextOffset(chosen, Math.max(0, local));
      return;
    }
    host.scrollIntoView({ block: 'nearest' });
    placeCaretAtTextOffset(host, focus.offset);
    return;
  }
  if (host.classList.contains('list-item-host') && focus.offset !== undefined) {
    host.scrollIntoView({ block: 'nearest' });
    placeCaretAtTextOffset(host, focus.offset);
    return;
  }
  wrappers[0]!.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (host instanceof HTMLTextAreaElement || host instanceof HTMLInputElement) {
    host.focus();
    return;
  }
  placeCaret(host, focus.where ?? 'start');
}

/** Capture the caret as a focus request that survives re-rendering. */
export function captureDocumentFocus(root: HTMLElement): FocusRequest | null {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !root.contains(active)) return null;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    const wrapper = active.closest<HTMLElement>('[data-block-id]');
    if (!wrapper?.dataset.blockId) return null;
    if (active.dataset.fragBlock) {
      const hosts = codeFragments(active.dataset.fragBlock);
      const index = hosts.indexOf(active as HTMLTextAreaElement);
      const preceding = hosts.slice(0, Math.max(0, index)).reduce((sum, area) => sum + area.value.split('\n').length, 0);
      const line = active.value.slice(0, active.selectionStart ?? 0).split('\n').length - 1;
      return { blockId: active.dataset.fragBlock, offset: preceding + line };
    }
    return { blockId: wrapper.dataset.blockId };
  }
  if (!active.isContentEditable) return null;
  const wrapper = active.closest<HTMLElement>('[data-block-id]');
  if (!wrapper?.dataset.blockId) return null;
  const blockId = wrapper.dataset.blockId;
  if (active.dataset.fragBlock && active.dataset.fragKind === 'inline') {
    return { blockId, offset: globalInlineOffset(blockId, active) };
  }
  if (active.classList.contains('list-item-host') || active.closest('.list-item-host')) {
    const itemHost = active.classList.contains('list-item-host') ? active : active.closest<HTMLElement>('.list-item-host')!;
    const item = Number(itemHost.dataset.itemIndex ?? 0);
    return { blockId, item, offset: caretOffsetInHost(itemHost) ?? 0 };
  }
  if (active.closest('.code-caption')) return { blockId, part: 'caption' };
  if (active.classList.contains('caption-edit')) return { blockId, part: 'caption' };
  if (active.tagName === 'TH' || active.tagName === 'TD') {
    return { blockId, row: Number(active.dataset.row ?? -1), col: Number(active.dataset.col ?? 0) };
  }
  if (active.closest('.fig-text-content')) return null;
  const host = active.dataset.docEdit ? active : active.closest<HTMLElement>('[data-doc-edit="true"]') ?? active;
  const offset = caretOffsetInHost(host);
  return offset !== null ? { blockId, offset } : { blockId };
}

export function escapedBlockId(id: string): string {
  return escapeAttr(id);
}
