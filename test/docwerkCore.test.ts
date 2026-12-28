import { describe, expect, it } from 'vitest';
import { emptyDoc, makeBlockId, newBlock, parseDoc } from '../src/shared/doc.js';
import { docOutline, numberDoc, referenceLabel, sectionLabel } from '../src/shared/docRefs.js';
import { buildDocAgentAnnotation, formatDocAgentPrompt } from '../src/shared/docAgent.js';

function fixture() {
  return parseDoc({
    version: 1,
    title: 'Demo report',
    authors: ['Ada'],
    page: { size: 'letter', margins: { top: 80, right: 80, bottom: 80, left: 80 } },
    blocks: [
      { id: 'b-title', type: 'heading', level: 1, html: 'Demo report' },
      { id: 'b-lead', type: 'paragraph', html: 'See <a data-ref="fig:phase" href="#ref:fig:phase">Figure 1</a> and <a data-ref="tab:results">Table 1</a>.' },
      { id: 'b-intro', type: 'heading', level: 2, html: 'Introduction' },
      { id: 'b-p', type: 'paragraph', html: '<strong>Hello</strong> world.' },
      { id: 'b-fig', type: 'figure', label: 'fig:phase', caption: 'Phase response', canvas: { w: 400, h: 200, elements: [] } },
      { id: 'b-method', type: 'heading', level: 2, html: 'Method' },
      { id: 'b-sub', type: 'heading', level: 3, html: 'Details' },
      { id: 'b-table', type: 'table', label: 'tab:results', header: ['A', 'B'], rows: [['1', '2']], caption: 'Results' },
    ],
  });
}

describe('DocWerk document model', () => {
  it('fills defaults and creates new blocks of every kind', () => {
    const doc = emptyDoc('My doc');
    expect(doc.version).toBe(1);
    expect(doc.theme).toBe('theme.css');
    expect(doc.page.size).toBe('letter');
    expect(doc.blocks.map((block) => block.type)).toEqual(['heading', 'paragraph']);
    const types = ['heading', 'paragraph', 'list', 'quote', 'callout', 'code', 'math', 'table', 'figure', 'toc', 'divider'] as const;
    for (const type of types) {
      const block = newBlock(type);
      expect(block.type).toBe(type);
      expect(block.id.length).toBeGreaterThan(3);
    }
    expect(new Set([makeBlockId(), makeBlockId(), makeBlockId()]).size).toBe(3);
  });

  it('numbers headings, figures and tables, and resolves cross-references', () => {
    const doc = fixture();
    expect(docOutline(doc).map((heading) => `${heading.number} ${heading.title}`)).toEqual([
      '1 Demo report', '1.1 Introduction', '1.2 Method', '1.2.1 Details',
    ]);
    const numbering = numberDoc(doc);
    expect(numbering.labels.get('fig:phase')?.text).toBe('Figure 1');
    expect(numbering.labels.get('tab:results')?.text).toBe('Table 1');
    expect(referenceLabel(doc, 'fig:phase')).toBe('Figure 1');
    expect(referenceLabel(doc, 'tab:results')).toBe('Table 1');
    expect(referenceLabel(doc, 'b-method')).toBe('Section 1.2');
    expect(referenceLabel(doc, 'missing')).toBeNull();
    expect(sectionLabel(doc, 'b-p')).toMatchObject({ number: '1.1', title: 'Introduction' });
    expect(sectionLabel(doc, 'b-sub')).toMatchObject({ number: '1.2.1', title: 'Details' });
  });
});

describe('DocWerk agent prompt', () => {
  it('names the document, section, block and the user comment', () => {
    const doc = fixture();
    const annotation = buildDocAgentAnnotation({
      doc,
      docDir: '/home/ada/reports/demo',
      blockId: 'b-p',
      thread: [{ author: 'Ada', text: 'tighten this' }],
      comment: { author: 'You', text: 'make it shorter' },
    });
    expect(annotation.section).toMatchObject({ number: '1.1', title: 'Introduction' });
    expect(annotation.block).toMatchObject({ id: 'b-p', type: 'paragraph', excerpt: 'Hello world.' });
    const prompt = formatDocAgentPrompt(annotation);
    expect(prompt).toContain('DocWerk comment in section 1.1 “Introduction” of the document “Demo report”.');
    expect(prompt).toContain('Block: b-p.');
    expect(prompt).toContain('Text: “Hello world.”');
    expect(prompt).toContain('Document folder: /home/ada/reports/demo');
    expect(prompt).toContain('Thread so far:\n- Ada: tighten this');
    expect(prompt).toContain('New comment (act on this):\nmake it shorter');
    expect(prompt).toContain('AGENTS.md');
    expect(prompt).toContain('doc-agent');
  });

  it('carries an inline quoted range into the agent annotation and prompt', () => {
    const doc = fixture();
    const annotation = buildDocAgentAnnotation({
      doc,
      docDir: '/tmp/demo',
      blockId: 'b-p',
      quote: 'Hello world',
      thread: [],
      comment: { author: 'You', text: 'double-check this' },
    });
    expect(annotation.quote).toBe('Hello world');
    expect(formatDocAgentPrompt(annotation)).toContain('Quoted text: “Hello world”');
  });

  it('reports figures with label and caption, and blocks outside any section cleanly', () => {
    const doc = fixture();
    const figure = buildDocAgentAnnotation({
      doc, docDir: null, blockId: 'b-fig', thread: [], comment: { author: 'Ada', text: 'make this bigger' },
    });
    expect(figure.block).toMatchObject({ id: 'b-fig', type: 'figure', excerpt: 'Phase response', label: 'fig:phase' });
    const prompt = formatDocAgentPrompt(figure);
    expect(prompt).toContain('Block: b-fig (figure), label fig:phase.');
    expect(prompt).not.toContain('Document folder:');
    const noSection = buildDocAgentAnnotation({
      doc: parseDoc({ ...doc, blocks: [{ id: 'only', type: 'paragraph', html: 'First' }] }),
      docDir: '/tmp', blockId: 'only', thread: [], comment: { author: 'Ada', text: 'edit' },
    });
    expect(formatDocAgentPrompt(noSection)).toContain('DocWerk comment in the document “Demo report”.');
  });
});
