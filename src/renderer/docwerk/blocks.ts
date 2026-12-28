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
} from '@shared/doc.js';
import { numberDoc, referenceLabel } from '@shared/docRefs.js';
import { COMMENT_ICON, PLUS_ICON } from '../editor/icons.js';
import { renderFigure } from './figure.js';
import {
  caretAtStart,
  placeCaret,
  readHostHtml,
  sanitizeInlineHtml,
  splitHostAtCaret,
} from './text.js';
import type { DocViewContext, FocusRequest } from './context.js';

function wrapperFor(block: DocBlock, ctx: DocViewContext): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = `block block-${block.type}`;
  wrapper.dataset.blockId = block.id;

  const gutter = document.createElement('div');
  gutter.className = 'block-gutter';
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
  gutter.append(add, commentButton);
  wrapper.append(gutter);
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

interface EditableOptions {
  placeholder: string;
  onKeyDown?: (event: KeyboardEvent, host: HTMLElement) => boolean;
  /** Called after each input with the sanitized html; default replaces block.html. */
  onInput?: (html: string) => void;
  onBlur?: (host: HTMLElement) => void;
}

function bindEditable(host: HTMLElement, block: DocBlock, ctx: DocViewContext, options: EditableOptions): void {
  host.classList.add('doc-editable');
  host.contentEditable = 'true';
  host.spellcheck = true;
  host.dataset.placeholder = options.placeholder;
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
    host.innerHTML = sanitizeInlineHtml(host.innerHTML);
    if (options.onBlur) options.onBlur(host);
  });
  host.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (options.onKeyDown?.(event, host)) return;
  });
}

function bindProseKeys(
  _host: HTMLElement,
  block: HeadingBlock | ParagraphBlock | QuoteBlock | CalloutBlock,
  ctx: DocViewContext,
): (event: KeyboardEvent, host: HTMLElement) => boolean {
  return (event, target) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const { before, after } = splitHostAtCaret(target);
      target.innerHTML = before;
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
      ctx.transact((doc) => {
        const current = findBlock<typeof block>(doc, block.id);
        if (current) current.html = before;
        insertAfter(doc, block.id, next);
      }, { focus: { blockId: next.id, where: 'start' } });
      return true;
    }
    if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (!caretAtStart(target)) return false;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return false;
      event.preventDefault();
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
          const current = findBlock<typeof block>(draft, block.id);
          if (!prev || !current) return;
          prev.html = sanitizeInlineHtml(prev.html + current.html);
          draft.blocks.splice(index, 1);
        }, { focus: { blockId: previous.id, where: 'end' } });
        return true;
      }
      if (!stripInline(target) && doc.blocks.length > 1) {
        ctx.transact((draft) => {
          draft.blocks.splice(index, 1);
        }, { focus: previous ? { blockId: previous.id, where: 'end' } : undefined });
        return true;
      }
    }
    return false;
  };
}

function stripInline(host: HTMLElement): string {
  return sanitizeInlineHtml(host.innerHTML).replace(/<[^>]*>/g, '').trim();
}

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
    onInput: (html) => ctx.updateBlock({ ...block, html }, { render: false, history: false }),
    onKeyDown: bindProseKeys(heading, block, ctx),
  });
  row.append(numberEl, heading);
  return row;
}

function renderParagraph(block: ParagraphBlock, ctx: DocViewContext): HTMLElement {
  const p = document.createElement('p');
  p.innerHTML = block.html;
  bindEditable(p, block, ctx, {
    placeholder: 'Write something…',
    onKeyDown: bindProseKeys(p, block, ctx),
    onInput: (html) => ctx.updateBlock({ ...block, html }, { render: false, history: false }),
  });
  return p;
}

function renderQuote(block: QuoteBlock, ctx: DocViewContext): HTMLElement {
  const quote = document.createElement('blockquote');
  quote.innerHTML = block.html;
  bindEditable(quote, block, ctx, {
    placeholder: 'Quote',
    onKeyDown: bindProseKeys(quote, block, ctx),
    onInput: (html) => ctx.updateBlock({ ...block, html }, { render: false, history: false }),
  });
  return quote;
}

function renderCallout(block: CalloutBlock, ctx: DocViewContext): HTMLElement {
  const box = document.createElement('div');
  box.className = `callout callout-${block.variant}`;
  const label = document.createElement('div');
  label.className = 'callout-label';
  label.textContent = block.variant === 'tip' ? 'Tip' : block.variant === 'warning' ? 'Warning' : 'Note';
  const body = document.createElement('div');
  body.innerHTML = block.html;
  bindEditable(body, block, ctx, {
    placeholder: 'Callout text…',
    onKeyDown: bindProseKeys(body, block, ctx),
    onInput: (html) => ctx.updateBlock({ ...block, html }, { render: false, history: false }),
  });
  box.append(label, body);
  return box;
}

function renderList(block: ListBlock, ctx: DocViewContext): HTMLElement {
  const list = document.createElement(block.ordered ? 'ol' : 'ul');
  list.className = 'doc-list';
  block.items.forEach((itemHtml, index) => {
    const li = document.createElement('li');
    const host = document.createElement('div');
    host.className = 'list-item-host';
    host.innerHTML = itemHtml;
    host.dataset.itemIndex = String(index);
    bindEditable(host, block, ctx, {
      placeholder: 'List item',
      onInput: (html) => {
        const items = [...block.items];
        items[index] = html;
        ctx.updateBlock({ ...block, items }, { render: false, history: false });
      },
      onKeyDown: (event, target) => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          const { before, after } = splitHostAtCaret(target);
          target.innerHTML = before;
          const items = [...block.items];
          items[index] = before;
          items.splice(index + 1, 0, after);
          ctx.transact((draft) => {
            const current = findBlock<ListBlock>(draft, block.id);
            if (current) current.items = items;
          }, { focus: { blockId: block.id, item: index + 1, where: 'start' } });
          return true;
        }
        if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey) {
          if (!caretAtStart(target)) return false;
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed) return false;
          event.preventDefault();
          const items = [...block.items];
          if (index > 0) {
            items[index - 1] = sanitizeInlineHtml(items[index - 1]! + items[index]!);
            items.splice(index, 1);
            ctx.transact((draft) => {
              const current = findBlock<ListBlock>(draft, block.id);
              if (current) current.items = items;
            }, { focus: { blockId: block.id, item: index - 1, where: 'end' } });
          } else if (items.length > 1) {
            const first = items.shift()!;
            const paragraph = parseDocBlock({ id: makeBlockId(), type: 'paragraph', html: first });
            ctx.transact((draft) => {
              const current = findBlock<ListBlock>(draft, block.id);
              if (!current) return;
              current.items = items;
              const at = draft.blocks.findIndex((candidate) => candidate.id === block.id);
              insertAt(draft, at, paragraph);
            }, { focus: { blockId: paragraph.id, where: 'end' } });
          } else {
            const paragraph = parseDocBlock({ id: block.id, type: 'paragraph', html: items[0] ?? '', ...(block.comments ? { comments: block.comments } : {}) });
            ctx.transact((draft) => {
              const at = draft.blocks.findIndex((candidate) => candidate.id === block.id);
              if (at >= 0) draft.blocks.splice(at, 1, paragraph);
            }, { focus: { blockId: block.id, where: 'start' } });
          }
          return true;
        }
        return false;
      },
    });
    li.append(host);
    list.append(li);
  });
  return list;
}

function renderTable(block: TableBlock, ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'table-figure';
  const table = document.createElement('table');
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
  const tbody = document.createElement('tbody');
  block.rows.forEach((row, rowIndex) => {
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
  });
  table.append(tbody);
  figure.append(table);

  const caption = document.createElement('figcaption');
  caption.className = 'table-caption';
  const number = numbering.labels.get(block.label ?? '')?.text ?? (block.label ? '' : tableText(ctx.doc, block.id));
  if (number) {
    const num = document.createElement('span');
    num.className = 'caption-number';
    num.textContent = `${number}. `;
    caption.append(num);
  }
  const cap = document.createElement('span');
  cap.className = 'doc-editable caption-edit';
  cap.contentEditable = 'true';
  cap.dataset.placeholder = 'Table caption';
  cap.textContent = block.caption;
  cap.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  cap.addEventListener('input', () => ctx.updateBlock({ ...block, caption: cap.innerText.trim() }, { render: false, history: false }));
  cap.addEventListener('blur', () => { cap.textContent = cap.innerText.trim(); });
  cap.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); cap.blur(); }
  });
  caption.append(cap);
  figure.append(caption);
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
  cell.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  cell.addEventListener('input', () => {
    const value = cell.innerText.replace(/\n+/g, ' ').trim();
    const header = block.header.map((entry, i) => (row === -1 && i === col ? value : entry));
    const rows = block.rows.map((entries, r) => entries.map((entry, c) => (r === row && c === col ? value : entry)));
    ctx.updateBlock({ ...block, header, rows }, { render: false, history: false });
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
  const root = from.closest<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`);
  if (!root) return;
  const cells = [...root.querySelectorAll<HTMLElement>('th, td')];
  const index = cells.indexOf(from);
  if (index < 0) return;
  if (dRow !== 0) {
    const row = Number(from.dataset.row);
    const col = from.dataset.col;
    let nextRow = row + dRow;
    const maxRow = block.rows.length - 1;
    if (nextRow > maxRow) {
      ctx.transact((draft) => {
        const current = findBlock<TableBlock>(draft, block.id);
        if (current) current.rows.push(current.header.map(() => ''));
      }, { render: false });
      requestAnimationFrame(() => {
        const newCell = root.querySelector<HTMLElement>(`[data-row="${maxRow + 1}"][data-col="${col}"]`);
        if (newCell) placeCaret(newCell, 'end');
      });
      return;
    }
    if (nextRow < -1) return;
    const target = root.querySelector<HTMLElement>(`[data-row="${nextRow}"][data-col="${col}"]`);
    target?.focus();
    return;
  }
  const targetIndex = index + dCol;
  if (targetIndex >= 0 && targetIndex < cells.length) cells[targetIndex]!.focus();
}

function renderCode(block: CodeBlock, ctx: DocViewContext): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'code-block';
  const bar = document.createElement('div');
  bar.className = 'code-bar';
  const lang = document.createElement('input');
  lang.className = 'code-language';
  lang.value = block.language;
  lang.spellcheck = false;
  lang.title = 'Language';
  lang.setAttribute('aria-label', 'Code language');
  lang.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  lang.addEventListener('input', () => ctx.updateBlock({ ...block, language: lang.value.trim() || 'plaintext' }, { render: false, history: false }));
  bar.append(lang);
  const textarea = document.createElement('textarea');
  textarea.className = 'code-editor';
  textarea.spellcheck = false;
  textarea.wrap = 'off';
  textarea.value = block.code;
  textarea.rows = Math.max(2, block.code.split('\n').length);
  const fit = (): void => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(52, textarea.scrollHeight + 4)}px`;
  };
  textarea.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  textarea.addEventListener('input', () => {
    fit();
    ctx.updateBlock({ ...block, code: textarea.value }, { render: false, history: false });
  });
  requestAnimationFrame(fit);
  const caption = document.createElement('figcaption');
  caption.className = 'code-caption doc-editable';
  caption.contentEditable = 'true';
  caption.dataset.placeholder = 'Code caption';
  caption.textContent = block.caption;
  caption.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  caption.addEventListener('input', () => ctx.updateBlock({ ...block, caption: caption.innerText.trim() }, { render: false, history: false }));
  caption.addEventListener('blur', () => { caption.textContent = caption.innerText.trim(); });
  caption.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); caption.blur(); } });
  figure.append(bar, textarea, caption);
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

function renderFigureBlock(block: FigureBlock, ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = `figure-block figure-width-${block.width}`;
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
  cap.addEventListener('focus', () => { ctx.selectBlock(block.id); ctx.checkpoint(); });
  cap.addEventListener('input', () => ctx.updateBlock({ ...block, caption: cap.innerText.replace(/\n+/g, ' ').trim() }, { render: false, history: false }));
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

function renderToc(block: TocBlock, _ctx: DocViewContext, numbering: ReturnType<typeof numberDoc>): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = 'toc';
  const title = document.createElement('div');
  title.className = 'toc-title';
  title.textContent = block.title;
  const list = document.createElement('ol');
  const headings = [...numbering.headings.values()];
  if (headings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'toc-empty';
    empty.textContent = 'Headings will appear here.';
    nav.append(title, empty);
    return nav;
  }
  for (const heading of headings) {
    const li = document.createElement('li');
    li.className = `toc-level-${heading.level}`;
    const link = document.createElement('a');
    link.href = `#${heading.blockId}`;
    link.textContent = `${heading.number}  ${heading.title || '(untitled)'}`;
    link.addEventListener('click', (event) => {
      event.preventDefault();
      nav.closest('.doc-page')?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(heading.blockId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    li.append(link);
    list.append(li);
  }
  nav.append(title, list);
  return nav;
}

/**
 * Render all blocks into the document page. Returns nothing; callers rerender
 * from the store when structural changes occur. Live typing updates the store
 * silently and does not rebuild the DOM.
 */
export function renderDocumentBlocks(container: HTMLElement, ctx: DocViewContext): void {
  container.replaceChildren();
  const numbering = numberDoc(ctx.doc);
  for (const block of ctx.doc.blocks) {
    const wrapper = wrapperFor(block, ctx);
    switch (block.type) {
      case 'heading':
        wrapper.append(renderHeading(block, ctx, numbering));
        break;
      case 'paragraph':
        wrapper.append(renderParagraph(block, ctx));
        break;
      case 'quote':
        wrapper.append(renderQuote(block, ctx));
        break;
      case 'callout':
        wrapper.append(renderCallout(block, ctx));
        break;
      case 'list':
        wrapper.append(renderList(block, ctx));
        break;
      case 'table':
        wrapper.append(renderTable(block, ctx, numbering));
        break;
      case 'code':
        wrapper.append(renderCode(block, ctx));
        break;
      case 'math':
        wrapper.append(renderMath(block, ctx));
        break;
      case 'figure':
        wrapper.append(renderFigureBlock(block, ctx, numbering));
        break;
      case 'toc':
        wrapper.append(renderToc(block, ctx, numbering));
        break;
      case 'divider': {
        const hr = document.createElement('hr');
        hr.className = 'doc-divider';
        wrapper.append(hr);
        break;
      }
    }
    container.append(wrapper);
  }
}

/** Resolve cross-reference links inside rendered content. */
export function applyReferences(root: HTMLElement, doc: Doc): void {
  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[data-ref]')) {
    const target = anchor.dataset.ref ?? '';
    const label = referenceLabel(doc, target);
    anchor.textContent = label ?? `[${target}?]`;
    anchor.classList.toggle('unresolved-ref', !label);
    anchor.title = label ? `Go to ${label}` : `Unresolved reference: ${target}`;
    anchor.onclick = (event) => {
      event.preventDefault();
      if (!label) return;
      let targetBlock: string | null = null;
      for (const block of doc.blocks) {
        if (block.id === target) targetBlock = block.id;
        const lab = 'label' in block ? block.label : undefined;
        if (lab && lab === target) targetBlock = block.id;
      }
      if (targetBlock) {
        root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(targetBlock)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };
  }
}

/** Find the editable host for a focus request after rendering. */
export function focusRequestedBlock(root: HTMLElement, focus: FocusRequest): void {
  const wrapper = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(focus.blockId)}"]`);
  if (!wrapper) return;
  let host: HTMLElement | null = null;
  if (focus.row !== undefined && focus.col !== undefined) {
    host = wrapper.querySelector<HTMLElement>(`[data-row="${focus.row}"][data-col="${focus.col}"]`);
  } else if (focus.part === 'caption') {
    host = wrapper.querySelector<HTMLElement>('.caption-edit, .code-caption');
  } else if (focus.item !== undefined) {
    host = wrapper.querySelector<HTMLElement>(`.list-item-host[data-item-index="${focus.item}"]`);
  } else {
    host = wrapper.querySelector<HTMLElement>('[contenteditable="true"], textarea, .math-source');
  }
  if (!host) {
    wrapper.scrollIntoView({ block: 'nearest' });
    return;
  }
  wrapper.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (host instanceof HTMLTextAreaElement || host instanceof HTMLInputElement) {
    host.focus();
    return;
  }
  placeCaret(host, focus.where ?? 'start');
}

