/**
 * Inline prose editing helpers for DocWerk's contenteditable blocks, in the
 * same spirit as DeckWerk's text engine: HTML strings are the model, caret /
 * range helpers bridge DOM edits, and sanitizeInlineHtml keeps only safe
 * formatting tags so pasted markup never reaches doc.json or export unchecked.
 */

const INLINE_TAGS = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'S', 'STRIKE', 'CODE', 'A', 'BR', 'SUP', 'SUB', 'SPAN']);
const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TR', 'TD', 'TH', 'SECTION', 'ARTICLE']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'IMG', 'VIDEO', 'AUDIO', 'SVG', 'MATH', 'TEMPLATE']);

function escapeText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\u00a0/g, ' ');
}

function escapeAttr(text: string): string {
  return escapeText(text).replace(/"/g, '&quot;');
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
        attrs = ` data-ref="${escapeAttr(ref)}" href="#ref:${escapeAttr(ref)}"`;
      } else if (rawHref && /^(https?:|mailto:|#|\/)/i.test(rawHref)) {
        attrs = ` href="${escapeAttr(rawHref)}"`;
      }
      return `<a${attrs}>${inner}</a>`;
    }
    if (tag === 'SUP') {
      const note = element.getAttribute('data-footnote');
      return note !== null ? `<sup data-footnote="${escapeAttr(note)}">${inner}</sup>` : `<sup>${inner}</sup>`;
    }
    if (tag === 'SPAN') {
      const cite = element.getAttribute('data-cite');
      return cite !== null ? `<span data-cite="${escapeAttr(cite)}">${inner}</span>` : inner;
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

export interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

/** Text nodes inside an element in document order, with global offsets. */
export function textSegments(root: Node): TextSegment[] {
  const segments: TextSegment[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let cursor = 0;
  let node = walker.nextNode() as Text | null;
  while (node) {
    const length = node.nodeValue?.length ?? 0;
    if (length > 0) segments.push({ node, start: cursor, end: cursor + length });
    cursor += length;
    node = walker.nextNode() as Text | null;
  }
  return segments;
}

/** Character offset of the caret inside `host`'s text content, or null. */
export function caretOffsetInHost(host: HTMLElement): number | null {
  const range = selectionInHost(host);
  if (!range) return null;
  const probe = document.createRange();
  probe.selectNodeContents(host);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString().length;
}

/** Place the caret at a character offset inside an element's text content. */
export function placeCaretAtTextOffset(host: HTMLElement, offset: number): void {
  host.focus({ preventScroll: false });
  const segments = textSegments(host);
  const range = document.createRange();
  if (segments.length === 0) {
    range.selectNodeContents(host);
    range.collapse(true);
  } else {
    let placed = false;
    for (const segment of segments) {
      if (offset <= segment.end) {
        range.setStart(segment.node, Math.max(0, Math.min(segment.node.nodeValue!.length, offset - segment.start)));
        range.collapse(true);
        placed = true;
        break;
      }
    }
    if (!placed) {
      const last = segments[segments.length - 1]!;
      range.setStart(last.node, last.node.nodeValue!.length);
      range.collapse(true);
    }
  }
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function rangeAtTextOffset(template: DocumentFragment, offset: number): Range {
  const container = template; // DocumentFragment is a Node
  const range = document.createRange();
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, offset);
  let node = walker.nextNode() as Text | null;
  let lastText: Text | null = null;
  while (node) {
    const length = node.nodeValue?.length ?? 0;
    if (remaining <= length) {
      range.setStart(node, remaining);
      lastText = node;
      break;
    }
    remaining -= length;
    lastText = node;
    node = walker.nextNode() as Text | null;
  }
  if (!lastText) {
    range.selectNodeContents(container);
    range.collapse(true);
    return range;
  }
  range.setStart(lastText, Math.max(0, Math.min(lastText.nodeValue!.length, remaining)));
  return range;
}

/** Split inline HTML at a character offset in its text content. */
export function splitInlineHtmlAtOffset(html: string, offset: number): { before: string; after: string } {
  const template = document.createElement('template');
  template.innerHTML = html;
  const range = rangeAtTextOffset(template.content, offset);
  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(template.content);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const afterRange = document.createRange();
  afterRange.selectNodeContents(template.content);
  afterRange.setStart(range.endContainer, range.endOffset);
  const beforeBox = document.createElement('div');
  const afterBox = document.createElement('div');
  beforeBox.append(beforeRange.cloneContents());
  afterBox.append(afterRange.cloneContents());
  return {
    before: sanitizeInlineHtml(beforeBox.innerHTML, { preserveWhitespace: true }),
    after: sanitizeInlineHtml(afterBox.innerHTML, { preserveWhitespace: true }),
  };
}

/** Remove characters [start, end) of inline HTML's text content. */
export function deleteInlineRange(html: string, start: number, end: number): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  if (end <= start) return sanitizeInlineHtml(html);
  const range = document.createRange();
  const startPoint = rangeAtTextOffset(template.content, start);
  const endPoint = rangeAtTextOffset(template.content, end);
  // rangeAtTextOffset sets only the start; rebuild both ends explicitly.
  const segments = textSegments(template.content);
  const pointAt = (offset: number): { node: Node; offset: number } => {
    let remaining = Math.max(0, offset);
    for (const segment of segments) {
      const length = segment.node.nodeValue!.length;
      if (remaining <= length) return { node: segment.node, offset: remaining };
      remaining -= length;
    }
    const last = segments[segments.length - 1];
    return last ? { node: last.node, offset: last.node.nodeValue!.length } : { node: template.content, offset: 0 };
  };
  void startPoint;
  void endPoint;
  const a = pointAt(start);
  const b = pointAt(end);
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  range.deleteContents();
  const box = document.createElement('div');
  box.append(template.content.cloneNode(true));
  return sanitizeInlineHtml(box.innerHTML, { preserveWhitespace: true });
}
