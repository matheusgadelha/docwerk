import { describe, expect, it } from 'vitest';
import { parseDoc } from '../src/shared/doc.js';
import { parseDocBlock } from '../src/shared/doc.js';
import { mergeDoc, mergeHtml3 } from '../src/shared/docMerge.js';
import { bibliographyEntries, citationEntryText, citationLabel } from '../src/shared/docCitations.js';
import { newFigureShapeElement, updateConnectorGeometry, newConnectorElement, figureToSvg, boundaryPointToward } from '../src/shared/docFigures.js';
import { buildDocx } from '../src/shared/docx.js';

function baseDoc() {
  return parseDoc({
    version: 1,
    title: 'Merge test',
    authors: ['Ada'],
    bibliography: [{ id: 'ref1', type: 'article', authors: ['Jane Smith'], title: 'First', year: '2020' }],
    blocks: [
      { id: 'h1', type: 'heading', level: 1, html: 'Title' },
      { id: 'p1', type: 'paragraph', html: 'The quick brown fox jumps over the lazy dog.' },
      { id: 'p2', type: 'paragraph', html: 'Second paragraph.' },
      { id: 'p3', type: 'paragraph', html: 'Third paragraph.' },
    ],
  });
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function setHtml(doc: ReturnType<typeof baseDoc>, index: number, html: string): void {
  (doc.blocks[index] as { html?: string }).html = html;
}

function block(doc: ReturnType<typeof baseDoc>, id: string): { html?: string; comments?: Array<{ id: string }> } & Record<string, unknown> {
  return doc.blocks.find((candidate) => candidate.id === id) as { html?: string; comments?: Array<{ id: string }> } & Record<string, unknown>;
}

function unzipStored(bytes: Uint8Array): Map<string, string> {
  const files = new Map<string, string>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const decoder = new TextDecoder();
  while (offset + 30 <= bytes.length) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.slice(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    files.set(name, decoder.decode(bytes.slice(dataStart, dataStart + size)));
    offset = dataStart + size;
  }
  return files;
}

describe('DocWerk three-way merge', () => {
  it('merges edits on different blocks and inserts remote additions in place', () => {
    const base = baseDoc();
    const local = clone(base);
    const remote = clone(base);
    setHtml(local, 1, 'The quick brown fox leaps over the lazy dog.');
    setHtml(remote, 2, 'Second paragraph, revised remotely.');
    const inserted = parseDocBlock({ id: 'p-new', type: 'paragraph', html: 'Inserted remotely.' });
    remote.blocks.splice(2, 0, inserted);
    const { doc, conflicts } = mergeDoc(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(doc.blocks.map((block) => block.id)).toEqual(['h1', 'p1', 'p-new', 'p2', 'p3']);
    expect(block(doc, 'p1').html).toBe('The quick brown fox leaps over the lazy dog.');
    expect(block(doc, 'p2').html).toBe('Second paragraph, revised remotely.');
  });

  it('merges non-overlapping prose edits inside the same paragraph', () => {
    const base = baseDoc();
    const local = clone(base);
    const remote = clone(base);
    setHtml(local, 1, 'The quick brown fox jumps over the lazy dog. Local tail.');
    setHtml(remote, 1, 'Remote start. The quick brown fox jumps over the lazy dog.');
    const { doc, conflicts } = mergeDoc(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(block(doc, 'p1').html).toBe('Remote start. The quick brown fox jumps over the lazy dog. Local tail.');
    expect(mergeHtml3('<p>a b c</p>', '<p>A b c</p>', '<p>a b C</p>')).toBe('<p>A b C</p>');
    expect(mergeHtml3('<p>a b c</p>', '<p>a X c</p>', '<p>a Y c</p>')).toBeNull();
  });

  it('honours deletes, restores edited remote blocks, and merges comments by id', () => {
    const base = baseDoc();
    const local = clone(base);
    const remote = clone(base);
    // local deletes p3; remote leaves it alone -> deleted
    local.blocks = local.blocks.filter((block) => block.id !== 'p3');
    // remote adds a comment; local edits p1 and adds another comment
    (remote.blocks[1] as { comments?: unknown[] }).comments = [{ id: 'c-r', author: 'R', text: 'remote note', ts: '2026-01-01T00:00:00.000Z', resolved: false }];
    setHtml(local, 1, 'Local edit.');
    (local.blocks[1] as { comments?: unknown[] }).comments = [{ id: 'c-l', author: 'L', text: 'local note', ts: '2026-01-01T00:00:01.000Z', resolved: false }];
    const { doc } = mergeDoc(base, local, remote);
    expect(doc.blocks.some((block) => block.id === 'p3')).toBe(false);
    const p1 = block(doc, 'p1');
    expect(p1.html).toBe('Local edit.');
    expect(p1.comments?.map((comment) => comment.id).sort()).toEqual(['c-l', 'c-r']);
  });

  it('surfaces conflicts and keeps the incoming value when both sides change the same words', () => {
    const base = baseDoc();
    const local = clone(base);
    const remote = clone(base);
    setHtml(local, 1, 'Alpha only.');
    setHtml(remote, 1, 'Beta only.');
    const { doc, conflicts } = mergeDoc(base, local, remote);
    expect(conflicts.length).toBeGreaterThan(0);
    expect(block(doc, 'p1').html).toBe('Beta only.');
  });
});

describe('DocWerk citations', () => {
  it('formats author-year labels and bibliography entries', () => {
    const doc = parseDoc({
      ...baseDoc(),
      bibliography: [
        { id: 'a', type: 'article', authors: ['Jane Smith', 'John Doe'], title: 'Paper', year: '2020', container: 'Journal', volume: '3', pages: '1-9', doi: '10.1/x' },
        { id: 'b', type: 'book', authors: ['Solo Author'], title: 'Book', year: '1999', publisher: 'Press' },
        { id: 'c', type: 'web', authors: ['A One', 'B Two', 'C Three'], title: 'Web', year: '2024', url: 'https://example.com' },
      ],
    });
    expect(citationLabel(doc, 'a')).toBe('(Smith & Doe, 2020)');
    expect(citationLabel(doc, 'b')).toBe('(Author, 1999)');
    expect(citationLabel(doc, 'c')).toBe('(One et al., 2024)');
    expect(citationLabel(doc, 'missing')).toBeNull();
    expect(citationEntryText(doc.bibliography[0]!)).toContain('https://doi.org/10.1/x');
    expect(bibliographyEntries(doc).map(({ entry }) => entry.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('DocWerk figure tools', () => {
  it('builds vector shape presets and syncs smart connectors when shapes move', () => {
    const diamond = newFigureShapeElement('diamond', 10, 20, 120, 80);
    expect(diamond.type).toBe('shape');
    if (diamond.type === 'shape') {
      expect(diamond.shape).toBe('path');
      expect(diamond.path).toContain('M 50');
      expect(diamond.pathSize).toEqual({ w: 100, h: 100 });
    }
    const left = newFigureShapeElement('rect', 100, 100, 160, 80);
    const right = newFigureShapeElement('ellipse', 500, 100, 160, 80);
    const canvas = { elements: [left, right] as ReturnType<typeof newFigureShapeElement>[] };
    const connector = newConnectorElement({ fromId: left.id, toId: right.id, x1: 180, y1: 140, x2: 580, y2: 140 });
    canvas.elements.push(connector);
    updateConnectorGeometry(canvas);
    const line = canvas.elements[2]!;
    expect(line.type).toBe('shape');
    if (line.type === 'shape') {
      expect(line.connectorFrom).toBe(left.id);
      expect(line.connectorTo).toBe(right.id);
      expect(line.rot).toBeCloseTo(0, 1);
      expect(line.w).toBeGreaterThan(200);
      expect(line.w).toBeLessThan(300);
    }
    // Moving the right shape down rotates the connector toward it and leaves it anchored.
    right.y = 400;
    updateConnectorGeometry(canvas);
    expect(Math.abs(line.rot)).toBeGreaterThan(10);
    // Boundary points sit on the outline.
    const point = boundaryPointToward(left, { x: 180, y: 140 }, { x: 580, y: 140 });
    expect(point.x).toBeCloseTo(262, 0);
    expect(point.y).toBeCloseTo(140, 0);
  });

  it('renders a standalone SVG with shapes and text', () => {
    const svg = figureToSvg({
      w: 400, h: 200, background: '#ffffff',
      elements: [
        newFigureShapeElement('rect', 10, 20, 100, 60),
        { id: 't1', type: 'text', x: 20, y: 30, w: 300, h: 40, rot: 0, z: 1, opacity: 1, class: [], style: { 'font-size': '24px', color: '#111111' }, html: '<p>Hello &amp; welcome</p>', align: 'left', valign: 'top' },
      ],
    });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('<rect');
    expect(svg).toContain('Hello &amp; welcome');
  });
});

describe('DocWerk DOCX export', () => {
  it('writes a valid WordprocessingML package with headings, citations, footnotes, tables, figures and TOC', () => {
    const doc = parseDoc({
      version: 1,
      title: 'DOCX test',
      authors: ['Ada'],
      bibliography: [{ id: 'smith2020', type: 'article', authors: ['Jane Smith'], title: 'A Paper', year: '2020', container: 'Journal' }],
      blocks: [
        { id: 'h1', type: 'heading', level: 1, html: 'DOCX test' },
        { id: 'toc', type: 'toc', title: 'Contents' },
        { id: 'p1', type: 'paragraph', html: 'See <a data-ref="fig:one">Figure 1</a>, <span data-cite="smith2020">(Smith, 2020)</span>, and<a data-footnote="A note about the method.">[1]</a>.' },
        { id: 'ul', type: 'list', ordered: false, items: ['<strong>One</strong>', 'Two'] },
        { id: 'table', type: 'table', label: 'tab:one', caption: 'Numbers', header: ['A', 'B'], rows: [['1', '2']] },
        { id: 'fig', type: 'figure', label: 'fig:one', caption: 'A diagram', canvas: { w: 400, h: 200, background: '#fff', elements: [newFigureShapeElement('rect', 10, 10, 100, 60)] } },
        { id: 'bib', type: 'bibliography', title: 'References' },
      ],
    });
    // Footnote marker must be a sup element in real docs; exercise that shape directly.
    doc.blocks[2] = parseDocBlock({ id: 'p1', type: 'paragraph', html: 'See <a data-ref="fig:one">Figure 1</a>, <span data-cite="smith2020">x</span>, and<sup data-footnote="A note about the method.">[1]</sup>.' });
    const svg = figureToSvg({ w: 400, h: 200, elements: [newFigureShapeElement('rect', 10, 10, 100, 60)] });
    const bytes = buildDocx(doc, {
      headingPages: new Map([['h1', 1]]),
      figures: new Map([['fig', { svg }]]),
    });
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const files = unzipStored(bytes);
    const documentXml = files.get('word/document.xml')!;
    expect(documentXml).toContain('Heading1');
    expect(documentXml).toContain('TOC1');
    expect(documentXml).toContain('<w:t>1</w:t>');
    expect(documentXml).not.toContain('[1].');
    expect(documentXml).toContain('(Smith, 2020)');
    expect(documentXml).toContain('Figure 1');
    expect(documentXml).toContain('<w:footnoteReference w:id="1"/>');
    expect(documentXml).toContain('<w:tbl>');
    expect(documentXml).toContain('<w:drawing>');
    expect(documentXml).toContain('w:anchor="ref_h1"');
    expect(files.get('word/footnotes.xml')).toContain('A note about the method.');
    expect(files.get('word/styles.xml')).toContain('FootnoteReference');
    expect(files.get('word/numbering.xml')).toContain('w:numId="1"');
    expect(files.get('word/footer1.xml')).toContain('NUMPAGES');
    expect(files.get('word/media/image1.svg')).toContain('<svg');
    expect(files.has('[Content_Types].xml')).toBe(true);
  });
});
