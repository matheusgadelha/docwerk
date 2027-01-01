import { z } from 'zod';
import { CommentSchema, ElementSchema, type SlideElement } from './deck.js';

/**
 * The DocWerk document format. A document is a flat, ordered list of blocks
 * with stable ids; flowing prose reflows, while a `figure` block is an
 * embedded fixed-size canvas of DeckWerk-style vector elements.
 */

export const DOC_VERSION = 1;

/** Standard page sizes in CSS pixels at 96 dpi. */
export const PAGE_SIZES = {
  letter: { w: 816, h: 1056 },
  a4: { w: 794, h: 1123 },
} as const;

export function pageDimensions(page: PageSettings): { w: number; h: number } {
  return typeof page.size === 'string' ? PAGE_SIZES[page.size] : page.size;
}

export function pageCssSize(page: PageSettings): string {
  if (typeof page.size === 'string') return page.size;
  return `${page.size.w / 96}in ${page.size.h / 96}in`;
}

export const PageSizeSchema = z.union([
  z.enum(['letter', 'a4']),
  z.object({ w: z.number().positive(), h: z.number().positive() }),
]);

export const PageSettingsSchema = z.object({
  /** Whether the document is paginated into discrete pages or a single continuous document. */
  paginated: z.boolean().default(true),
  /** Page width in CSS pixels at 96 dpi (letter = 816, a4 = 794). */
  size: PageSizeSchema.default('letter'),
  /** Page margins in CSS pixels. */
  margins: z.object({
    top: z.number().min(0).default(72),
    right: z.number().min(0).default(72),
    bottom: z.number().min(0).default(72),
    left: z.number().min(0).default(72),
  }).default({ top: 72, right: 72, bottom: 72, left: 72 }),
});

const BlockBase = z.object({
  id: z.string().min(1),
  comments: z.array(CommentSchema).optional(),
  /** Shared id for consecutive blocks rendered side-by-side in a multi-column row. */
  rowGroup: z.string().min(1).optional(),
  /** Relative column width weight inside a `rowGroup` (default 1). */
  colWeight: z.number().min(0.15).max(5).optional(),
});

export const HeadingBlockSchema = BlockBase.extend({
  type: z.literal('heading'),
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  html: z.string().default(''),
});

export const ParagraphBlockSchema = BlockBase.extend({
  type: z.literal('paragraph'),
  html: z.string().default(''),
});

export const ListBlockSchema = BlockBase.extend({
  type: z.literal('list'),
  ordered: z.boolean().default(false),
  items: z.array(z.string()).default(['']),
});

export const QuoteBlockSchema = BlockBase.extend({
  type: z.literal('quote'),
  html: z.string().default(''),
});

export const CalloutBlockSchema = BlockBase.extend({
  type: z.literal('callout'),
  variant: z.enum(['note', 'tip', 'warning']).default('note'),
  html: z.string().default(''),
});

export const CodeBlockSchema = BlockBase.extend({
  type: z.literal('code'),
  language: z.string().default('plaintext'),
  code: z.string().default(''),
  lineNumbers: z.boolean().default(false),
  caption: z.string().default(''),
});

export const MathBlockSchema = BlockBase.extend({
  type: z.literal('math'),
  tex: z.string().default(''),
});

export const TableBlockSchema = BlockBase.extend({
  type: z.literal('table'),
  header: z.array(z.string()).default([]),
  rows: z.array(z.array(z.string())).default([['']]),
  caption: z.string().default(''),
  label: z.string().optional(),
});

export const FigureCanvasSchema = z.object({
  w: z.number().positive().default(1200),
  h: z.number().positive().default(600),
  background: z.string().nullable().optional(),
  elements: z.array(ElementSchema).default([]),
});

export const FigureBlockSchema = BlockBase.extend({
  type: z.literal('figure'),
  label: z.string().optional(),
  caption: z.string().default(''),
  width: z.enum(['column', 'wide']).default('column'),
  /** Display width as a percentage of the text column (30–100, or >100 when wide). */
  scale: z.number().min(25).max(140).optional(),
  canvas: FigureCanvasSchema.default({ w: 1200, h: 600, elements: [] }),
});

export const TocBlockSchema = BlockBase.extend({
  type: z.literal('toc'),
  title: z.string().default('Contents'),
});

export const DividerBlockSchema = BlockBase.extend({
  type: z.literal('divider'),
});

export const BibliographyBlockSchema = BlockBase.extend({
  type: z.literal('bibliography'),
  title: z.string().default('References'),
});

export const CitationSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['article', 'book', 'web', 'report', 'chapter', 'other']).default('article'),
  /** Full names, e.g. "Jane Smith" or "Smith, Jane". */
  authors: z.array(z.string()).default([]),
  title: z.string().default(''),
  year: z.string().default(''),
  container: z.string().optional(),
  publisher: z.string().optional(),
  volume: z.string().optional(),
  pages: z.string().optional(),
  url: z.string().optional(),
  doi: z.string().optional(),
});

export const DocBlockSchema = z.discriminatedUnion('type', [
  HeadingBlockSchema,
  ParagraphBlockSchema,
  ListBlockSchema,
  QuoteBlockSchema,
  CalloutBlockSchema,
  CodeBlockSchema,
  MathBlockSchema,
  TableBlockSchema,
  FigureBlockSchema,
  TocBlockSchema,
  DividerBlockSchema,
  BibliographyBlockSchema,
]);

export const DocSchema = z.object({
  version: z.literal(DOC_VERSION).default(DOC_VERSION),
  title: z.string().default('Untitled document'),
  subtitle: z.string().optional(),
  authors: z.array(z.string()).default([]),
  date: z.string().optional(),
  theme: z.string().default('theme.css'),
  page: PageSettingsSchema.default({ size: 'letter', margins: { top: 72, right: 72, bottom: 72, left: 72 } }),
  bibliography: z.array(CitationSchema).default([]),
  blocks: z.array(DocBlockSchema).default([]),
});

export type PageSettings = z.infer<typeof PageSettingsSchema>;
export type DocBlock = z.infer<typeof DocBlockSchema>;
export type HeadingBlock = z.infer<typeof HeadingBlockSchema>;
export type ParagraphBlock = z.infer<typeof ParagraphBlockSchema>;
export type ListBlock = z.infer<typeof ListBlockSchema>;
export type QuoteBlock = z.infer<typeof QuoteBlockSchema>;
export type CalloutBlock = z.infer<typeof CalloutBlockSchema>;
export type CodeBlock = z.infer<typeof CodeBlockSchema>;
export type MathBlock = z.infer<typeof MathBlockSchema>;
export type TableBlock = z.infer<typeof TableBlockSchema>;
export type FigureBlock = z.infer<typeof FigureBlockSchema>;
export type TocBlock = z.infer<typeof TocBlockSchema>;
export type DividerBlock = z.infer<typeof DividerBlockSchema>;
export type BibliographyBlock = z.infer<typeof BibliographyBlockSchema>;
export type Citation = z.infer<typeof CitationSchema>;
export type FigureCanvas = z.infer<typeof FigureCanvasSchema>;
export type Doc = z.infer<typeof DocSchema>;
export type DocComment = z.infer<typeof CommentSchema>;
export { CommentSchema, ElementSchema, type SlideElement };

export function parseDoc(input: unknown): Doc {
  return DocSchema.parse(input) as Doc;
}

let blockCounter = 0;
export function makeBlockId(): string {
  blockCounter = (blockCounter + 1) % 46656;
  return `blk-${Date.now().toString(36)}${blockCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function makeCommentId(): string {
  return `comment-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyDoc(title = 'Untitled document'): Doc {
  return parseDoc({
    version: DOC_VERSION,
    title,
    theme: 'theme.css',
    page: { size: 'letter', margins: { top: 72, right: 72, bottom: 72, left: 72 } },
    blocks: [
      { id: makeBlockId(), type: 'heading', level: 1, html: title },
      { id: makeBlockId(), type: 'paragraph', html: '' },
    ],
  });
}

/** Plain text of a block's main prose, for outline labels and agent prompts. */
export function blockPlainText(block: DocBlock): string {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
    case 'quote':
    case 'callout':
      return stripHtml(block.html);
    case 'list':
      return block.items.map(stripHtml).join(' · ');
    case 'code':
      return block.code;
    case 'math':
      return block.tex;
    case 'table':
      return [block.caption, block.header.join(' · '), ...block.rows.map((row) => row.join(' · '))]
        .filter(Boolean)
        .join(' · ');
    case 'figure':
      return [block.caption, block.label].filter(Boolean).join(' · ');
    case 'toc':
      return block.title;
    case 'bibliography':
      return block.title;
    case 'divider':
      return '';
  }
}

export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** A new block of the given type with sensible defaults. */
export function newBlock(type: DocBlock['type']): DocBlock {
  const id = makeBlockId();
  switch (type) {
    case 'heading':
      return parseDocBlock({ id, type: 'heading', level: 2, html: 'Heading' });
    case 'paragraph':
      return parseDocBlock({ id, type: 'paragraph', html: '' });
    case 'list':
      return parseDocBlock({ id, type: 'list', ordered: false, items: [''] });
    case 'quote':
      return parseDocBlock({ id, type: 'quote', html: '' });
    case 'callout':
      return parseDocBlock({ id, type: 'callout', variant: 'note', html: '' });
    case 'code':
      return parseDocBlock({ id, type: 'code', language: 'plaintext', code: '' });
    case 'math':
      return parseDocBlock({ id, type: 'math', tex: 'E = mc^2' });
    case 'table':
      return parseDocBlock({ id, type: 'table', header: ['Column 1', 'Column 2'], rows: [['', '']] });
    case 'figure':
      return parseDocBlock({
        id, type: 'figure', caption: 'Figure caption',
        canvas: {
          w: 1200, h: 600,
          elements: [
            { id: `el-${makeBlockId()}`, type: 'shape', shape: 'rect', x: 420, y: 220, w: 360, h: 160, fill: '#ffffff', stroke: '#3b82f6', strokeWidth: 3, radius: 18 },
            { id: `el-${makeBlockId()}`, type: 'text', x: 420, y: 270, w: 360, h: 60, html: '<p style="text-align:center">Diagram</p>', align: 'center', valign: 'middle' },
          ],
        },
      });
    case 'toc':
      return parseDocBlock({ id, type: 'toc', title: 'Contents' });
    case 'bibliography':
      return parseDocBlock({ id, type: 'bibliography', title: 'References' });
    case 'divider':
      return parseDocBlock({ id, type: 'divider' });
  }
}

export function parseDocBlock(input: unknown): DocBlock {
  return DocBlockSchema.parse(input) as DocBlock;
}
