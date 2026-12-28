import { JSDOM } from 'jsdom';
import {
  parseDocBlock,
  type Doc,
  type DocBlock,
  type FigureCanvas,
} from '@shared/doc.js';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function attr(name: string, value: string | undefined | null): string {
  return value === undefined || value === null || value === '' ? '' : ` ${name}="${esc(value)}"`;
}

export interface HtmlScope {
  /** Existing block ids the page governs. Empty/undefined = add-only page. */
  ids?: string[];
}

/** Serialize a block to semantic authoring HTML (an existing block carries its id). */
export function blockToHtml(block: DocBlock, authoring = true): string {
  const id = attr('data-block-id', block.id);
  switch (block.type) {
    case 'heading':
      return `<h${block.level}${id}>${block.html}</h${block.level}>`;
    case 'paragraph':
      return `<p${id}>${block.html}</p>`;
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      return `<${tag}${id}>\n${block.items.map((item) => `  <li>${item}</li>`).join('\n')}\n</${tag}>`;
    }
    case 'quote':
      return `<blockquote${id}>${block.html}</blockquote>`;
    case 'callout':
      return `<div data-callout="${block.variant}"${id}>${block.html}</div>`;
    case 'code':
      return `<pre${attr('data-language', block.language)}${attr('data-caption', block.caption)}${attr('data-line-numbers', block.lineNumbers ? 'true' : '')}${id}><code>${esc(block.code)}</code></pre>`;
    case 'math':
      return `<div data-math="${esc(block.tex)}"${id}></div>`;
    case 'table': {
      const th = block.header.map((cell) => `<th>${esc(cell)}</th>`).join('');
      const rows = block.rows.map((row) => `    <tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('\n');
      return `<table${attr('data-label', block.label)}${attr('data-caption', block.caption)}${id}>\n  <thead><tr>${th}</tr></thead>\n  <tbody>\n${rows}\n  </tbody>\n</table>`;
    }
    case 'figure': {
      const json = JSON.stringify(block.canvas).replace(/</g, '\\u003c');
      return `<figure${attr('data-label', block.label)}${attr('data-width', block.width)}${attr('data-caption', block.caption)}${id}>\n  <script type="application/json" data-figure-json>${json}</script>\n  <figcaption>${esc(block.caption)}</figcaption>\n</figure>`;
    }
    case 'toc':
      return `<nav data-toc${attr('data-title', block.title)}${id}></nav>`;
    case 'divider':
      return `<hr${id}>`;
  }
  void authoring;
}

/**
 * Build an authoring HTML page. With `ids`, the exported blocks are the
 * governed scope; without, every block is exported as a new add-only page.
 */
export function docToAuthoringHtml(doc: Doc, blocks: DocBlock[], options: { scoped: boolean }): string {
  const ids = blocks.map((block) => block.id);
  const scope = options.scoped ? `<!-- docwerk-scope:${JSON.stringify(ids)} -->\n` : '';
  const body = blocks.map((block) => blockToHtml(block, options.scoped)).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>DocWerk authoring — ${blocks.length} block${blocks.length === 1 ? '' : 's'}</title>
${scope}<!--
  DocWerk authoring page.

  Use semantic HTML. A block carrying data-block-id replaces that existing
  block; an element without data-block-id inserts a new block after the
  previous one in this page. Removing an exported block deletes it.
  Apply it with: doc-agent apply . --html <file>

  Blocks: h1–h4, p, ul/ol with li, blockquote, div[data-callout], pre with code,
  div[data-math="tex"], table (th/td + data-caption/data-label), nav[data-toc],
  hr, and figure (figcaption, data-caption/data-label/data-width, optional
  <script type="application/json" data-figure-json> with the figure canvas).
-->
</head>
<body>
<main data-doc-title="${esc(doc.title)}">
${body}
</main>
</body>
</html>
`;
}

export interface ParsedBlock {
  /** Existing id (if authored with data-block-id), otherwise a fresh id. */
  block: DocBlock;
  existing: boolean;
}

function plainText(node: Element): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function internalHtml(node: Element): string {
  return node.innerHTML.trim();
}

function parseFigure(el: Element): DocBlock {
  const script = el.querySelector('script[data-figure-json]');
  const figcaption = el.querySelector('figcaption');
  const caption = el.getAttribute('data-caption') ?? (figcaption ? plainText(figcaption) : '');
  const label = el.getAttribute('data-label') ?? undefined;
  const width = el.getAttribute('data-width') === 'wide' ? 'wide' : 'column';
  let canvas: FigureCanvas;
  if (script?.textContent) {
    canvas = JSON.parse(script.textContent) as FigureCanvas;
  } else {
    const img = el.querySelector('img');
    const svg = el.querySelector('svg');
    const src = img?.getAttribute('src') ?? '';
    const w = Number(el.getAttribute('data-w') ?? 1200) || 1200;
    const h = Number(el.getAttribute('data-h') ?? 600) || 600;
    const elements: unknown[] = [];
    if (src) {
      elements.push({ id: `el-image-${Date.now().toString(36)}`, type: 'image', x: 0, y: 0, w, h, src, fit: 'contain', alt: img?.getAttribute('alt') ?? '' });
    } else if (svg) {
      // Inline SVG figure authored by hand: embed its markup as a data-ish image is
      // not supported; leave the canvas empty rather than inventing an asset.
      elements.push({ id: `el-text-${Date.now().toString(36)}`, type: 'text', x: 20, y: 20, w: w - 40, h: h - 40, html: svg.outerHTML, align: 'center', valign: 'middle' });
    }
    canvas = { w, h, elements: elements as never[] };
  }
  return parseDocBlock({
    id: 'pending',
    type: 'figure',
    label,
    caption,
    width,
    canvas,
  });
}

/** Parse an authored page into blocks, keeping existing ids where present. */
export function parseDocHtml(html: string): { scope: string[] | null; blocks: ParsedBlock[]; warnings: string[] } {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const scopeMatch = /<!--\s*docwerk-scope:([^\s]+)\s*-->/.exec(html);
  let scope: string[] | null = null;
  if (scopeMatch) {
    try {
      const parsed = JSON.parse(scopeMatch[1]!) as unknown;
      if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')) scope = parsed;
    } catch {
      scope = null;
    }
  }
  const root = document.querySelector('main') ?? document.body;
  const warnings: string[] = [];
  const blocks: ParsedBlock[] = [];

  const make = (partial: Record<string, unknown>, existingId?: string | null): ParsedBlock => {
    const existing = Boolean(existingId);
    const block = parseDocBlock({ ...partial, id: existingId ?? `blk-tmp-${Math.random().toString(36).slice(2, 10)}` });
    return { block, existing };
  };

  for (const child of [...root.children]) {
    const tag = child.tagName.toLowerCase();
    const existingId = child.getAttribute('data-block-id');
    if (/^h[1-4]$/.test(tag)) {
      blocks.push(make({ type: 'heading', level: Number(tag[1]), html: internalHtml(child) }, existingId));
    } else if (tag === 'p') {
      blocks.push(make({ type: 'paragraph', html: internalHtml(child) }, existingId));
    } else if (tag === 'ul' || tag === 'ol') {
      const items = [...child.querySelectorAll(':scope > li')].map((li) => internalHtml(li));
      blocks.push(make({ type: 'list', ordered: tag === 'ol', items: items.length ? items : [''] }, existingId));
    } else if (tag === 'blockquote') {
      blocks.push(make({ type: 'quote', html: internalHtml(child) }, existingId));
    } else if (tag === 'div' && child.hasAttribute('data-callout')) {
      const variant = child.getAttribute('data-callout');
      blocks.push(make({ type: 'callout', variant: ['note', 'tip', 'warning'].includes(variant ?? '') ? variant : 'note', html: internalHtml(child) }, existingId));
    } else if (tag === 'pre') {
      const codeEl = child.querySelector('code') ?? child;
      const language = child.getAttribute('data-language') ?? 'plaintext';
      blocks.push(make({
        type: 'code', language: language || 'plaintext', code: codeEl.textContent ?? '',
        lineNumbers: child.getAttribute('data-line-numbers') === 'true',
        caption: child.getAttribute('data-caption') ?? '',
      }, existingId));
    } else if (tag === 'div' && child.hasAttribute('data-math')) {
      blocks.push(make({ type: 'math', tex: child.getAttribute('data-math') ?? '' }, existingId));
    } else if (tag === 'table') {
      const header = [...child.querySelectorAll('thead th')].map((cell) => plainText(cell));
      const rows = [...child.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => plainText(td)));
      blocks.push(make({
        type: 'table', header, rows: rows.length ? rows : [['']],
        caption: child.getAttribute('data-caption') ?? '',
        label: child.getAttribute('data-label') ?? undefined,
      }, existingId));
    } else if (tag === 'figure') {
      blocks.push(make({ ...(parseFigure(child) as object) }, existingId));
    } else if (tag === 'nav' && child.hasAttribute('data-toc')) {
      blocks.push(make({ type: 'toc', title: child.getAttribute('data-title') ?? 'Contents' }, existingId));
    } else if (tag === 'hr') {
      blocks.push(make({ type: 'divider' }, existingId));
    } else if (tag === 'main' || tag === 'script' || tag === 'style') {
      // Wrapper or metadata; ignore.
    } else {
      warnings.push(`Ignored unsupported element <${tag}>`);
    }
  }
  return { scope, blocks, warnings };
}
