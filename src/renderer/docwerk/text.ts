/**
 * Inline prose editing helpers for DocWerk's contenteditable blocks, in the
 * same spirit as DeckWerk's text engine: HTML strings are the model, caret /
 * range helpers bridge DOM edits, and sanitizeInlineHtml keeps only safe
 * formatting tags so pasted markup never reaches doc.json or export unchecked.
 */

const INLINE_TAGS = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'S', 'STRIKE', 'CODE', 'A', 'BR', 'SUP', 'SUB']);
const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TR', 'TD', 'TH', 'SECTION', 'ARTICLE']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'IMG', 'VIDEO', 'AUDIO', 'SVG', 'MATH', 'TEMPLATE']);

function escapeText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\u00a0/g, ' ');
}

function cleanNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText(node.nodeValue ?? '');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const element = node as HTMLElement;
  const tag = element.tagName;
  if (DROP_TAGS.has(tag)) return '';
  if (tag === 'BR') return '<br>';
  if (INLINE_TAGS.has(tag)) {
    const inner = [...element.childNodes].map(cleanNode).join('');
    if (!inner) return tag === 'BR' ? '<br>' : '';
    if (tag === 'A') {
      const rawHref = element.getAttribute('href') ?? '';
      const ref = element.getAttribute('data-ref');
      let attrs = '';
      if (ref) {
        attrs = ` data-ref="${escapeText(ref)}" href="#ref:${escapeText(ref)}"`;
      } else if (rawHref && /^(https?:|mailto:|#|\/)/i.test(rawHref)) {
        attrs = ` href="${escapeText(rawHref)}"`;
      }
      return `<a${attrs}>${inner}</a>`;
    }
    const name = tag === 'STRONG' ? 'strong' : tag === 'B' ? 'strong' : tag === 'EM' ? 'em' : tag === 'I' ? 'em' : tag === 'STRIKE' ? 's' : tag.toLowerCase();
    if ((name === 'strong' || name === 'em' || name === 's') && element.children.length === 0 && !inner.trim()) return '';
    return `<${name}>${inner}</${name}>`;
  }
  const inner = [...element.childNodes].map(cleanNode).join('');
  if (!inner) return '';
  if (BLOCK_TAGS.has(tag)) return `${inner}<br>`;
  return inner;
}

function tidy(html: string, preserveWhitespace = false): string {
  const cleaned = html
    .replace(/<br>\s*$/i, '')
    .replace(/^(?:\s*<br>\s*)+/i, '')
    .replace(/(<br>\s*){3,}/gi, '<br><br>')
    .replace(/&nbsp;/g, ' ');
  return preserveWhitespace ? cleaned : cleaned.trim();
}

/** Keep only safe inline HTML; block markup is flattened to inline content. */
export function sanitizeInlineHtml(html: string, options: { preserveWhitespace?: boolean } = {}): string {
  if (!html) return '';
  const template = document.createElement('template');
  template.innerHTML = html;
  const cleaned = [...template.content.childNodes].map(cleanNode).join('');
  const result = tidy(cleaned, options.preserveWhitespace === true);
  // An empty editable often holds only a placeholder <br>.
  return /^(?:<br>|\s)*$/i.test(result) ? '' : result;
}

/** Sanitize to plain text only (table cells, captions). */
export function plainTextOf(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = sanitizeInlineHtml(html);
  return (template.content.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function escapeHtml(text: string): string {
  return escapeText(text);
}

/** Whether the current selection is collapsed inside this host. */
export function selectionInHost(host: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return null;
  return range;
}

/** Split the host's HTML at the current selection caret. */
export function splitHostAtCaret(host: HTMLElement): { before: string; after: string } {
  const range = selectionInHost(host);
  if (!range) return { before: sanitizeInlineHtml(host.innerHTML), after: '' };
  if (!range.collapsed) range.deleteContents();
  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(host);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const afterRange = document.createRange();
  afterRange.selectNodeContents(host);
  afterRange.setStart(range.endContainer, range.endOffset);
  const beforeBox = document.createElement('div');
  const afterBox = document.createElement('div');
  beforeBox.appendChild(beforeRange.cloneContents());
  afterBox.appendChild(afterRange.cloneContents());
  return {
    before: sanitizeInlineHtml(beforeBox.innerHTML, { preserveWhitespace: true }),
    after: sanitizeInlineHtml(afterBox.innerHTML, { preserveWhitespace: true }),
  };
}

/** Whether the caret is at the very start of the host's content. */
export function caretAtStart(host: HTMLElement): boolean {
  const range = selectionInHost(host);
  if (!range) return false;
  if (!range.collapsed) return false;
  const probe = document.createRange();
  probe.selectNodeContents(host);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString().replace(/\u200b/g, '').length === 0;
}

/** Whether the caret is at the very end of the host's content. */
export function caretAtEnd(host: HTMLElement): boolean {
  const range = selectionInHost(host);
  if (!range) return false;
  if (!range.collapsed) return false;
  const probe = document.createRange();
  probe.selectNodeContents(host);
  probe.setStart(range.endContainer, range.endOffset);
  return probe.toString().length === 0;
}

export function placeCaret(host: HTMLElement, where: 'start' | 'end' = 'end'): void {
  host.focus({ preventScroll: false });
  const range = document.createRange();
  range.selectNodeContents(host);
  range.collapse(where === 'start');
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Wrap or unwrap the selection in a simple inline tag (B, I, CODE). */
export function formatInline(tag: 'strong' | 'em' | 'code'): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  let host: HTMLElement | null = null;
  let cursor: Element | null = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? (range.startContainer as Element)
    : range.startContainer.parentElement;
  while (cursor) {
    if (cursor instanceof HTMLElement && (cursor.isContentEditable || cursor.contentEditable === 'true' || cursor.getAttribute('contenteditable') === 'true')) {
      host = cursor;
      break;
    }
    cursor = cursor.parentElement;
  }
  if (!host) return;
  const existing = closestTag(range.startContainer, tag);
  if (existing && host.contains(existing)) {
    const parent = existing.parentNode;
    if (!parent) return;
    while (existing.firstChild) parent.insertBefore(existing.firstChild, existing);
    parent.removeChild(existing);
  } else {
    const wrapper = document.createElement(tag);
    try {
      range.surroundContents(wrapper);
    } catch {
      wrapper.appendChild(range.extractContents());
      range.insertNode(wrapper);
    }
    const next = document.createRange();
    next.selectNodeContents(wrapper);
    selection.removeAllRanges();
    selection.addRange(next);
  }
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'formatInline' }));
}

function closestTag(node: Node, tag: string): HTMLElement | null {
  let current: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
  while (current) {
    if (current instanceof HTMLElement && current.tagName.toLowerCase() === tag) return current;
    current = current.parentNode;
  }
  return null;
}

/** Turn inline HTML from the document model into safe DOM inside a host. */
export function setHostHtml(host: HTMLElement, html: string): void {
  host.innerHTML = sanitizeInlineHtml(html);
}

/** Read the host's current HTML in canonical, sanitized form. */
export function readHostHtml(host: HTMLElement): string {
  const cleaned = sanitizeInlineHtml(host.innerHTML);
  return cleaned;
}

/** Move focus to the next/previous editable block in document order. */
export function moveCaretToBlock(root: HTMLElement, blockId: string, where: 'start' | 'end' = 'start'): boolean {
  const editable = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"] [contenteditable="true"]`);
  if (!editable) return false;
  placeCaret(editable, where);
  return true;
}
