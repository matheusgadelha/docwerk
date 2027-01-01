import type { Doc, DocBlock } from './doc.js';
import { blockPlainText, pageDimensions } from './doc.js';
import { bibliographyEntries, citationEntryText, citationLabel } from './docCitations.js';
import { numberDoc, referenceLabel } from './docRefs.js';
import { buildZip, type ZipInput } from './zip.js';

/**
 * Minimal DOCX (WordprocessingML) writer for DocWerk documents. It emits a
 * real Office Open XML package — styles, headings, lists, tables, figures
 * (SVG with optional PNG fallback), hyperlinks, footnotes, citations,
 * bibliography, TOC (static with page numbers when the caller knows the
 * paginated layout, otherwise a Word TOC field) and page-numbered footer.
 */

export interface DocxFigureImage {
  png?: Uint8Array;
  svg?: string;
}

export interface DocxOptions {
  /** Heading block id -> 1-based page number, for a static TOC. */
  headingPages?: Map<string, number>;
  /** Figure block id -> rendered figure image. */
  figures?: Map<string, DocxFigureImage>;
}

const encoder = new TextEncoder();

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeEntity(entity: string): string {
  switch (entity) {
    case 'amp': return '&';
    case 'lt': return '<';
    case 'gt': return '>';
    case 'quot': return '"';
    case 'apos': return "'";
    case 'nbsp': return ' ';
    default:
      if (entity.startsWith('#x')) {
        const code = parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : '';
      }
      if (entity.startsWith('#')) {
        const code = parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : '';
      }
      return `&${entity};`;
  }
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_match, entity: string) => decodeEntity(entity.toLowerCase()));
}

interface InlineRun {
  text?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  sup?: boolean;
  sub?: boolean;
  link?: string;
  footnoteId?: number;
  breakLine?: boolean;
}

interface InlineFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  sup: boolean;
  sub: boolean;
  link?: string;
  internal?: boolean;
}

interface InlineContext {
  doc: Doc;
  footnotes: Array<{ id: number; text: string }>;
  bookmarks: Map<string, string>;
}

function parseInlineRuns(html: string, ctx: InlineContext): InlineRun[] {
  const runs: InlineRun[] = [];
  const stack: Array<{ tag: string; format: InlineFormat; skip?: boolean }> = [];
  const currentFormat = (): InlineFormat => stack.length ? stack[stack.length - 1]!.format : {
    bold: false, italic: false, underline: false, strike: false, code: false, sup: false, sub: false,
  };
  const skipping = (): boolean => stack.some((entry) => entry.skip);
  const pushText = (text: string, force = false): void => {
    if (!text) return;
    if (!force && skipping()) return;
    const format = currentFormat();
    const last = runs[runs.length - 1];
    const same = last && !last.footnoteId && !last.breakLine
      && last.bold === (format.bold || undefined)
      && last.italic === (format.italic || undefined)
      && last.underline === (format.underline || undefined)
      && last.strike === (format.strike || undefined)
      && last.code === (format.code || undefined)
      && last.sup === (format.sup || undefined)
      && last.sub === (format.sub || undefined)
      && last.link === format.link;
    if (same) last.text = (last.text ?? '') + text;
    else {
      runs.push({
        text,
        ...(format.bold ? { bold: true } : {}),
        ...(format.italic ? { italic: true } : {}),
        ...(format.underline ? { underline: true } : {}),
        ...(format.strike ? { strike: true } : {}),
        ...(format.code ? { code: true } : {}),
        ...(format.sup ? { sup: true } : {}),
        ...(format.sub ? { sub: true } : {}),
        ...(format.link ? { link: format.link } : {}),
      });
    }
  };
  const tokens = html.match(/<[^>]*>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (!token) continue;
    if (!token.startsWith('<')) {
      pushText(decodeEntities(token));
      continue;
    }
    if (token.startsWith('<!--')) continue;
    const close = /^<\s*\/\s*([a-zA-Z0-9]+)/.exec(token);
    if (close) {
      const tag = close[1]!.toLowerCase();
      for (let index = stack.length - 1; index >= 0; index--) {
        if (stack[index]!.tag === tag) {
          stack.splice(index, 1);
          break;
        }
      }
      continue;
    }
    const open = /^<\s*([a-zA-Z0-9]+)([^>]*)>/ .exec(token);
    if (!open) continue;
    const tag = open[1]!.toLowerCase();
    const attributes = open[2] ?? '';
    const selfClosing = /\/\s*>$/.test(token);
    if (tag === 'br') {
      runs.push({ breakLine: true });
      continue;
    }
    if (tag === 'sup') {
      const noteMatch = /data-footnote\s*=\s*"([^"]*)"/i.exec(attributes) ?? /data-footnote\s*=\s*'([^']*)'/i.exec(attributes);
      if (noteMatch) {
        const id = ctx.footnotes.length + 1;
        ctx.footnotes.push({ id, text: decodeEntities(noteMatch[1]!) });
        runs.push({ footnoteId: id });
        if (!selfClosing) stack.push({ tag: 'sup', format: { ...currentFormat() }, skip: true });
        continue;
      }
    }
    if (tag === 'span') {
      const cite = /data-cite\s*=\s*"([^"]*)"/i.exec(attributes) ?? /data-cite\s*=\s*'([^']*)'/i.exec(attributes);
      if (cite) {
        const key = decodeEntities(cite[1]!);
        pushText(citationLabel(ctx.doc, key) ?? `[${key}?]`, true);
        if (!selfClosing) stack.push({ tag: 'span', format: { ...currentFormat() }, skip: true });
        continue;
      }
      if (!selfClosing) stack.push({ tag: 'span', format: { ...currentFormat() } });
      continue;
    }
    if (tag === 'a') {
      const ref = /data-ref\s*=\s*"([^"]*)"/i.exec(attributes)?.[1] ?? /data-ref\s*=\s*'([^']*)'/i.exec(attributes)?.[1];
      const href = /href\s*=\s*"([^"]*)"/i.exec(attributes)?.[1] ?? /href\s*=\s*'([^']*)'/i.exec(attributes)?.[1];
      if (!selfClosing) {
        if (ref) {
          const decodedRef = decodeEntities(ref);
          const target = resolveRefTarget(ctx.doc, decodedRef);
          const bookmark = target ? ctx.bookmarks.get(target) : undefined;
          const label = referenceLabel(ctx.doc, decodedRef) ?? `[${decodedRef}?]`;
          pushText(label, true);
          stack.push({ tag: 'a', format: { ...currentFormat(), internal: Boolean(bookmark), link: bookmark ? `#${bookmark}` : undefined }, skip: true });
        } else if (href && /^(https?:|mailto:)/i.test(href)) {
          stack.push({ tag: 'a', format: { ...currentFormat(), link: decodeEntities(href) } });
        } else {
          stack.push({ tag: 'a', format: { ...currentFormat() } });
        }
      }
      continue;
    }
    if (['strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'code', 'sub'].includes(tag)) {
      if (selfClosing) continue;
      const base = currentFormat();
      const next: InlineFormat = { ...base };
      if (tag === 'strong' || tag === 'b') next.bold = true;
      if (tag === 'em' || tag === 'i') next.italic = true;
      if (tag === 'u') next.underline = true;
      if (tag === 's' || tag === 'strike' || tag === 'del') next.strike = true;
      if (tag === 'code') next.code = true;
      if (tag === 'sub') next.sub = true;
      stack.push({ tag, format: next });
      continue;
    }
    if (!selfClosing && ['span', 'font'].includes(tag)) stack.push({ tag, format: { ...currentFormat() } });
  }
  // A footnote only has to be emitted once per occurrence; consecutive duplicate
  // refs would each get their own footnote, which is fine.
  return runs;
}

function runTextXml(text: string): string {
  if (!text) return '<w:t xml:space="preserve"></w:t>';
  const lines = text.split('\n');
  let xml = '';
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) xml += '<w:br/>';
    const parts = line.split('\t');
    parts.forEach((part, partIndex) => {
      if (partIndex > 0) xml += '<w:tab/>';
      if (part) xml += `<w:t xml:space="preserve">${esc(part)}</w:t>`;
    });
  });
  return xml;
}

function resolveRefTarget(doc: Doc, target: string): string | null {
  const numbering = numberDoc(doc);
  const labelled = numbering.labels.get(target);
  if (labelled) return labelled.blockId;
  if (numbering.headings.has(target)) return target;
  for (const block of doc.blocks) {
    if (block.id === target) return block.id;
    if (block.type === 'figure' || block.type === 'table') {
      if (block.label === target) return block.id;
    }
  }
  return null;
}

class DocumentBuilder {
  parts: string[] = [];
  readonly doc: Doc;
  readonly options: DocxOptions;
  readonly rels: Array<{ id: string; type: string; target: string; mode?: 'External' }> = [];
  readonly media: Array<{ name: string; data: Uint8Array }> = [];
  readonly footnotes: Array<{ id: number; text: string }> = [];
  readonly bookmarks = new Map<string, string>();
  private nextRelId = 6;
  private nextBookmarkId = 1;
  private nextDrawingId = 1;
  private readonly numbering;
  private readonly headingPages?: Map<string, number>;
  private readonly figures?: Map<string, DocxFigureImage>;

  constructor(doc: Doc, options: DocxOptions) {
    this.doc = doc;
    this.options = options;
    this.numbering = numberDoc(doc);
    this.headingPages = options.headingPages;
    this.figures = options.figures;
    this.rels = [
      { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
      { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings', target: 'settings.xml' },
      { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes', target: 'footnotes.xml' },
      { id: 'rId4', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
      { id: 'rId5', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer', target: 'footer1.xml' },
    ];
    for (let index = 0; index < doc.blocks.length; index++) {
      const block = doc.blocks[index]!;
      const name = `ref_${block.id.replace(/[^a-zA-Z0-9_]/g, '_')}`.slice(0, 38);
      this.bookmarks.set(block.id, name);
    }
  }

  private addRel(type: string, target: string, mode?: 'External'): string {
    const id = `rId${this.nextRelId++}`;
    this.rels.push({ id, type, target, ...(mode ? { mode } : {}) });
    return id;
  }

  private linkRel(url: string): string {
    const existing = this.rels.find((rel) => rel.mode === 'External' && rel.target === url);
    if (existing) return existing.id;
    return this.addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', url, 'External');
  }

  private runsXml(runs: InlineRun[]): string {
    let xml = '';
    for (const run of runs) {
      if (run.breakLine) {
        xml += '<w:r><w:br/></w:r>';
        continue;
      }
      if (run.footnoteId !== undefined) {
        xml += `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${run.footnoteId}"/></w:r>`;
        continue;
      }
      const props: string[] = [];
      if (run.code) props.push('<w:rStyle w:val="CodeChar"/>');
      if (run.bold) props.push('<w:b/>');
      if (run.italic) props.push('<w:i/>');
      if (run.underline) props.push('<w:u w:val="single"/>');
      if (run.strike) props.push('<w:strike/>');
      if (run.sup) props.push('<w:vertAlign w:val="superscript"/>');
      if (run.sub) props.push('<w:vertAlign w:val="subscript"/>');
      if (run.link) {
        props.push('<w:color w:val="1D5FA8"/>');
        if (!run.link.startsWith('#')) props.push('<w:u w:val="single"/>');
      }
      const textXml = runTextXml(run.text ?? '');
      const runXml = `<w:r>${props.length ? `<w:rPr>${props.join('')}</w:rPr>` : ''}${textXml}</w:r>`;
      if (run.link) {
        if (run.link.startsWith('#')) xml += `<w:hyperlink w:anchor="${esc(run.link.slice(1))}">${runXml}</w:hyperlink>`;
        else xml += `<w:hyperlink r:id="${this.linkRel(run.link)}">${runXml}</w:hyperlink>`;
      } else {
        xml += runXml;
      }
    }
    return xml;
  }

  private pPr(options: {
    style?: string;
    align?: 'left' | 'center' | 'right' | 'both';
    indentLeft?: number;
    hanging?: number;
    numId?: number;
    spBefore?: number;
    spAfter?: number;
    shading?: string;
    borderLeft?: { color: string; size: number };
    borderBottom?: string;
    borderBox?: string;
    keepNext?: boolean;
    tabs?: Array<{ pos: number; leader?: 'dot' | 'none'; val: 'right' }>;
  }): string {
    const p: string[] = [];
    if (options.style) p.push(`<w:pStyle w:val="${options.style}"/>`);
    if (options.keepNext) p.push('<w:keepNext/>');
    if (options.numId !== undefined) p.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${options.numId}"/></w:numPr>`);
    if (options.borderLeft) p.push(`<w:pBdr><w:left w:val="single" w:sz="${options.borderLeft.size}" w:space="8" w:color="${options.borderLeft.color}"/></w:pBdr>`);
    if (options.borderBottom) p.push(`<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="${options.borderBottom}"/></w:pBdr>`);
    if (options.borderBox) p.push(`<w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="${options.borderBox}"/><w:left w:val="single" w:sz="4" w:space="4" w:color="${options.borderBox}"/><w:bottom w:val="single" w:sz="4" w:space="4" w:color="${options.borderBox}"/><w:right w:val="single" w:sz="4" w:space="4" w:color="${options.borderBox}"/></w:pBdr>`);
    if (options.shading) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${options.shading}"/>`);
    if (options.tabs?.length) p.push(`<w:tabs>${options.tabs.map((tab) => `<w:tab w:val="${tab.val}"${tab.leader ? ` w:leader="${tab.leader}"` : ''} w:pos="${tab.pos}"/>`).join('')}</w:tabs>`);
    if (options.spBefore !== undefined || options.spAfter !== undefined) {
      p.push(`<w:spacing${options.spBefore !== undefined ? ` w:before="${options.spBefore}"` : ''}${options.spAfter !== undefined ? ` w:after="${options.spAfter}"` : ''}/>`);
    }
    if (options.indentLeft !== undefined) p.push(`<w:ind w:left="${options.indentLeft}"${options.hanging !== undefined ? ` w:hanging="${options.hanging}"` : ''}/>`);
    if (options.align) p.push(`<w:jc w:val="${options.align}"/>`);
    return p.length ? `<w:pPr>${p.join('')}</w:pPr>` : '';
  }

  private paragraph(runs: InlineRun[], options: Parameters<DocumentBuilder['pPr']>[0] = {}, bookmarkId?: string): string {
    let content = this.runsXml(runs);
    if (bookmarkId) {
      const id = this.nextBookmarkId++;
      const name = this.bookmarks.get(bookmarkId);
      if (name) content = `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${content}<w:bookmarkEnd w:id="${id}"/>`;
    }
    return `<w:p>${this.pPr(options)}${content}</w:p>`;
  }

  private inline(html: string): InlineRun[] {
    return parseInlineRuns(html, { doc: this.doc, footnotes: this.footnotes, bookmarks: this.bookmarks });
  }

  private addImage(data: Uint8Array, extension: string, contentType: string): { mediaName: string; relId: string } {
    const n = this.media.length + 1;
    const mediaName = `image${n}.${extension}`;
    this.media.push({ name: mediaName, data });
    const relId = this.addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', `media/${mediaName}`);
    void contentType;
    return { mediaName, relId };
  }

  private figureParagraph(block: Extract<DocBlock, { type: 'figure' }>): string {
    const image = this.figures?.get(block.id);
    const size = pageDimensions(this.doc.page);
    const margins = this.doc.page.margins;
    const maxWidthPx = size.w - margins.left - margins.right;
    const maxHeightPx = (size.h - margins.top - margins.bottom) * 0.82;
    const scalePct = typeof block.scale === 'number' && Number.isFinite(block.scale)
      ? Math.max(25, Math.min(140, block.scale))
      : block.width === 'wide' ? 115 : 100;
    let widthPx = Math.min(size.w - 36, maxWidthPx * (scalePct / 100));
    let heightPx = widthPx * (block.canvas.h / block.canvas.w);
    if (heightPx > maxHeightPx) {
      heightPx = maxHeightPx;
      widthPx = heightPx * (block.canvas.w / block.canvas.h);
    }
    const cx = Math.round(widthPx * 9525);
    const cy = Math.round(heightPx * 9525);
    let xml = '';
    let docPrId = this.nextDrawingId++;
    if (image && (image.png || image.svg)) {
      let blip: string;
      if (image.png && image.svg) {
        const png = this.addImage(image.png, 'png', 'image/png');
        const svg = this.addImage(encoder.encode(image.svg), 'svg', 'image/svg+xml');
        blip = `<a:blip r:embed="${png.relId}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svg.relId}"/></a:ext></a:extLst></a:blip>`;
      } else if (image.png) {
        blip = `<a:blip r:embed="${this.addImage(image.png, 'png', 'image/png').relId}"/>`;
      } else {
        blip = `<a:blip r:embed="${this.addImage(encoder.encode(image.svg!), 'svg', 'image/svg+xml').relId}"/>`;
      }
      xml = `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="60"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${docPrId}" name="Figure ${esc(block.id)}" descr="${esc(block.caption)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="Figure ${esc(block.id)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    }
    return xml;
  }

  private tableXml(block: Extract<DocBlock, { type: 'table' }>): string {
    const rows: string[][] = [block.header, ...block.rows];
    const colCount = Math.max(1, ...rows.map((row) => row.length));
    let xml = '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:left w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:right w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/></w:tblBorders><w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="110" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>';
    for (let col = 0; col < colCount; col++) xml += '<w:gridCol w:w="0"/>';
    xml += '</w:tblGrid>';
    rows.forEach((row, rowIndex) => {
      xml += `<w:tr>${rowIndex === 0 && block.header.length ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}`;
      for (let col = 0; col < colCount; col++) {
        const value = row[col] ?? '';
        const isHeader = rowIndex === 0 && block.header.length > 0;
        const shading = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="EFE9DC"/>' : '';
        xml += `<w:tc><w:tcPr>${shading}</w:tcPr>${this.paragraph(isHeader ? [{ text: value, bold: true }] : [{ text: value }], { spAfter: 0, spBefore: 0 })}</w:tc>`;
      }
      xml += '</w:tr>';
    });
    xml += '</w:tbl>';
    return xml;
  }

  buildBody(): string {
    const blocks = this.doc.blocks;
    const blockById = new Map(blocks.map((block) => [block.id, block]));
    for (const block of blocks) {
      switch (block.type) {
        case 'heading': {
          const level = Math.min(4, Math.max(1, block.level));
          const number = this.numbering.headings.get(block.id)?.number;
          const runs = [
            ...(number ? [{ text: `${number} ` }] : []),
            ...this.inline(block.html),
          ];
          this.parts.push(this.paragraph(runs, { style: `Heading${level}`, keepNext: true }, block.id));
          break;
        }
        case 'paragraph':
          this.parts.push(this.paragraph(this.inline(block.html), { style: 'Normal' }, block.id));
          break;
        case 'list': {
          const numId = block.ordered ? 2 : 1;
          block.items.forEach((item, index) => {
            this.parts.push(this.paragraph(this.inline(item), { style: 'ListParagraph', numId }, index === 0 ? block.id : undefined));
          });
          break;
        }
        case 'quote':
          this.parts.push(this.paragraph(this.inline(block.html), { style: 'Quote' }, block.id));
          break;
        case 'callout': {
          const fill = block.variant === 'warning' ? 'FFF8F2' : block.variant === 'tip' ? 'F0FBF8' : 'F3F8FF';
          const border = block.variant === 'warning' ? 'B6552D' : block.variant === 'tip' ? '0F766E' : '3B82F6';
          const label = block.variant === 'tip' ? 'Tip' : block.variant === 'warning' ? 'Warning' : 'Note';
          const runs = [{ text: `${label} — `, bold: true }, ...this.inline(block.html)];
          this.parts.push(this.paragraph(runs, { style: 'Callout', shading: fill, borderLeft: { color: border, size: 18 } }, block.id));
          break;
        }
        case 'code': {
          const lines = block.code.split('\n');
          lines.forEach((line, index) => {
            this.parts.push(this.paragraph([{ text: line || ' ' }], { style: 'CodeBlock' }, index === 0 ? block.id : undefined));
          });
          if (block.caption) this.parts.push(this.paragraph([{ text: block.caption }], { style: 'Caption' }));
          break;
        }
        case 'math':
          this.parts.push(this.paragraph([{ text: block.tex, italic: true }], { style: 'MathBlock' }, block.id));
          break;
        case 'table': {
          this.parts.push(this.tableXml(block));
          const caption = this.paragraph([{ text: `${this.numbering.labels.get(block.label ?? '')?.text ?? ''}${block.label ? '. ' : ''}${block.caption}`.trim() }], { style: 'Caption' }, block.id);
          this.parts.push(caption);
          break;
        }
        case 'figure': {
          const figureXml = this.figureParagraph(block);
          if (figureXml) this.parts.push(figureXml);
          const number = this.numbering.labels.get(block.label ?? '')?.text ?? (() => {
            let count = 0;
            for (const candidate of blocks) {
              if (candidate.type === 'figure') count += 1;
              if (candidate.id === block.id) break;
            }
            return `Figure ${count}`;
          })();
          const caption = `${number}${block.caption ? `. ${block.caption}` : ''}`;
          this.parts.push(this.paragraph([{ text: caption }], { style: 'Caption' }, block.id));
          if (block.label) {
            this.parts.push(this.paragraph([{ text: block.label }], { style: 'FigureLabel' }));
          }
          break;
        }
        case 'toc': {
          this.parts.push(this.paragraph([{ text: block.title || 'Contents' }], { style: 'TOCHeading' }, block.id));
          const headings = [...this.numbering.headings.values()];
          if (this.headingPages) {
            const marginPx = this.doc.page.margins.left + this.doc.page.margins.right;
            const pagePx = pageDimensions(this.doc.page).w - marginPx;
            const tabPos = Math.round(pagePx * 15);
            for (const heading of headings) {
              const page = this.headingPages.get(heading.blockId);
              const indent = (heading.level - 1) * 260;
              const runs: InlineRun[] = [];
              const label = `${heading.number}  ${heading.title || '(untitled)'}`;
              const linkTarget = this.bookmarks.get(heading.blockId);
              if (linkTarget) {
                this.parts.push(`<w:p>${this.pPr({ style: `TOC${Math.min(4, heading.level)}`, indentLeft: indent, tabs: [{ pos: tabPos, leader: 'dot', val: 'right' }] })}<w:hyperlink w:anchor="${esc(linkTarget)}"><w:r><w:t xml:space="preserve">${esc(label)}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>${page ?? ''}</w:t></w:r></w:hyperlink></w:p>`);
              } else {
                runs.push({ text: label });
                runs.push({ text: '\t' });
                runs.push({ text: String(page ?? '') });
                this.parts.push(this.paragraph(runs, { style: `TOC${Math.min(4, heading.level)}`, indentLeft: indent, tabs: [{ pos: tabPos, leader: 'dot', val: 'right' }] }));
              }
            }
          } else if (headings.length === 0) {
            this.parts.push(this.paragraph([{ text: 'No headings yet.' }], { style: 'Caption' }));
          } else {
            this.parts.push('<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-4" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Table of contents — update this field in Word to refresh page numbers.</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
          }
          break;
        }
        case 'bibliography': {
          this.parts.push(this.paragraph([{ text: block.title || 'References' }], { style: 'Heading1' }, block.id));
          const entries = bibliographyEntries(this.doc);
          if (entries.length === 0) {
            this.parts.push(this.paragraph([{ text: 'No references.' }], { style: 'Caption' }));
          }
          for (const { entry } of entries) {
            const text = `${citationEntryText(entry)}${entry.doi ? '' : ''}`;
            this.parts.push(`<w:p>${this.pPr({ style: 'BibliographyEntry', indentLeft: 360, hanging: 360 })}<w:bookmarkStart w:id="${this.nextBookmarkId++}" w:name="cite_${esc(entry.id.replace(/[^a-zA-Z0-9_]/g, '_'))}"/>${this.runsXml([{ text }])}<w:bookmarkEnd w:id="${this.nextBookmarkId - 1}"/></w:p>`);
          }
          break;
        }
        case 'divider':
          this.parts.push(this.paragraph([], { borderBottom: 'BFB7A6', spBefore: 120, spAfter: 120 }, block.id));
          break;
      }
    }
    void blockById;
    const selected = new Set<DocBlock['type']>();
    void selected;
    return this.parts.join('');
  }
}

function contentTypesXml(hasPng: boolean, hasJpg: boolean, hasSvg: boolean): string {
  const defaults = [
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
  ];
  if (hasPng) defaults.push('<Default Extension="png" ContentType="image/png"/>');
  if (hasJpg) defaults.push('<Default Extension="jpg" ContentType="image/jpeg"/>');
  if (hasSvg) defaults.push('<Default Extension="svg" ContentType="image/svg+xml"/>');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.join('')}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
}

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;

function docRelsXml(rels: DocumentBuilder['rels']): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.map((rel) => `<Relationship Id="${rel.id}" Type="${rel.type}" Target="${esc(rel.target)}"${rel.mode ? ` TargetMode="${rel.mode}"` : ''}/>`).join('')}</Relationships>`;
}

function font(name: string): string {
  const safe = esc(name);
  return `<w:rFonts w:ascii="${safe}" w:hAnsi="${safe}" w:eastAsia="${safe}" w:cs="${safe}"/>`;
}

function stylesXml(): string {
  const heading = (level: number, size: number, before: number, after: number, fontName = 'Georgia'): string =>
    `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:UiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="${after}" w:line="276" w:lineRule="auto"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr>${font(fontName)}<w:b/><w:color w:val="10141D"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${font('Helvetica Neue')}<w:color w:val="141821"/><w:sz w:val="18"/><w:szCs w:val="18"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="90" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>
${heading(1, 42, 0, 120)}${heading(2, 32, 260, 90)}${heading(3, 25, 200, 70)}${heading(4, 22, 160, 60)}
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="50"/><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="12" w:color="C9BFA9"/></w:pBdr><w:spacing w:before="110" w:after="110"/><w:ind w:left="300"/></w:pPr><w:rPr><w:i/><w:color w:val="4B5565"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Callout"><w:name w:val="Callout"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="110" w:after="110"/><w:ind w:left="200" w:right="120"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="111827"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="160" w:right="160"/></w:pPr><w:rPr>${font('Menlo')}<w:color w:val="E5E7EB"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr>${font('Menlo')}<w:color w:val="1F2937"/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="MathBlock"><w:name w:val="Math Block"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:before="160" w:after="160"/></w:pPr><w:rPr>${font('Cambria Math')}<w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:before="40" w:after="110"/></w:pPr><w:rPr><w:i/><w:color w:val="5C6475"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="FigureLabel"><w:name w:val="Figure Label"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="160"/></w:pPr><w:rPr>${font('Consolas')}<w:color w:val="6B5E48"/><w:sz w:val="17"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Heading1"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
${[1, 2, 3, 4].map((level) => `<w:style w:type="paragraph" w:styleId="TOC${level}"><w:name w:val="toc ${level}"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="20"/></w:pPr><w:rPr><w:sz w:val="17"/></w:rPr></w:style>`).join('')}
<w:style w:type="paragraph" w:styleId="BibliographyEntry"><w:name w:val="Bibliography Entry"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:sz w:val="16"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:color w:val="1D5FA8"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:left w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:right w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFB7A6"/></w:tblBorders></w:tblPr></w:style>
</w:styles>`;
}

const SETTINGS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:updateFields w:val="true"/><w:footnotePr><w:numFmt w:val="decimal"/></w:footnotePr><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

const NUMBERING_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;

function footerXml(): string {
  const fieldRun = (instr: string, placeholder: string): string =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${placeholder}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r>${fieldRun('PAGE', '1')}<w:r><w:t xml:space="preserve"> of </w:t></w:r>${fieldRun('NUMPAGES', '1')}</w:p></w:ftr>`;
}

function footnotesXml(footnotes: Array<{ id: number; text: string }>): string {
  const entries = footnotes.map((footnote) =>
    `<w:footnote w:id="${footnote.id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> ${esc(footnote.text)}</w:t></w:r></w:p></w:footnote>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${entries}</w:footnotes>`;
}

function coreXml(doc: Doc): string {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(doc.title)}</dc:title><dc:creator>${esc((doc.authors ?? []).join(', ') || 'DocWerk')}</dc:creator><cp:lastModifiedBy>DocWerk</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
}

const APP_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>DocWerk</Application></Properties>`;

/**
 * Build a .docx package from a DocWerk document.
 */
export function buildDocx(doc: Doc, options: DocxOptions = {}): Uint8Array {
  const builder = new DocumentBuilder(doc, options);
  const bodyXml = builder.buildBody();
  const size = pageDimensions(doc.page);
  const pxToTwips = 15;
  let hasPng = false;
  let hasJpg = false;
  let hasSvg = false;
  for (const media of builder.media) {
    if (media.name.endsWith('.png')) hasPng = true;
    else if (media.name.endsWith('.jpg') || media.name.endsWith('.jpeg')) hasJpg = true;
    else if (media.name.endsWith('.svg')) hasSvg = true;
  }
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${bodyXml}<w:sectPr><w:footerReference w:type="default" r:id="rId5"/><w:pgSz w:w="${Math.round(size.w * pxToTwips)}" w:h="${Math.round(size.h * pxToTwips)}"/><w:pgMar w:top="${Math.round(doc.page.margins.top * pxToTwips)}" w:right="${Math.round(doc.page.margins.right * pxToTwips)}" w:bottom="${Math.round(doc.page.margins.bottom * pxToTwips)}" w:left="${Math.round(doc.page.margins.left * pxToTwips)}" w:header="720" w:footer="360" w:gutter="0"/><w:footnotePr><w:numFmt w:val="decimal"/></w:footnotePr></w:sectPr></w:body></w:document>`;

  const files: ZipInput[] = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml(hasPng, hasJpg, hasSvg)) },
    { name: '_rels/.rels', data: encoder.encode(ROOT_RELS) },
    { name: 'docProps/core.xml', data: encoder.encode(coreXml(doc)) },
    { name: 'docProps/app.xml', data: encoder.encode(APP_XML) },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(docRelsXml(builder.rels)) },
    { name: 'word/styles.xml', data: encoder.encode(stylesXml()) },
    { name: 'word/settings.xml', data: encoder.encode(SETTINGS_XML) },
    { name: 'word/numbering.xml', data: encoder.encode(NUMBERING_XML) },
    { name: 'word/footer1.xml', data: encoder.encode(footerXml()) },
    { name: 'word/footnotes.xml', data: encoder.encode(footnotesXml(builder.footnotes)) },
  ];
  for (const media of builder.media) {
    files.push({ name: `word/media/${media.name}`, data: media.data });
  }
  return buildZip(files);
}

/** Plain-text preview summary used by tests and CLI output. */
export function docxPlainText(doc: Doc): string {
  return doc.blocks.map((block) => blockPlainText(block)).filter(Boolean).join('\n');
}
