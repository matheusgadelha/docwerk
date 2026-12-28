import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDocFolder, loadDocFolder, saveDocFolder } from '../src/main/docStore.js';
import { parseDoc } from '../src/shared/doc.js';
import { docOutline } from '../src/shared/docRefs.js';
import { docToAuthoringHtml, parseDocHtml } from '../src/cli/docHtml.js';
import { runDocAgentCli } from '../src/cli/docAgentCli.js';

const stops: Array<() => Promise<void>> = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });

async function fixtureDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'docwerk-cli-'));
  stops.push(() => rm(dir, { recursive: true, force: true }));
  await ensureDocFolder(dir, 'CLI test');
  const doc = parseDoc({
    version: 1,
    title: 'CLI test',
    page: { size: 'letter', margins: { top: 80, right: 80, bottom: 80, left: 80 } },
    blocks: [
      { id: 'b-title', type: 'heading', level: 1, html: 'CLI test' },
      { id: 'b-lead', type: 'paragraph', html: 'See <a data-ref="fig:one">Figure 1</a>.' },
      { id: 'b-h', type: 'heading', level: 2, html: 'Section' },
      { id: 'b-fig', type: 'figure', label: 'fig:one', caption: 'A figure', canvas: { w: 600, h: 300, elements: [
        { id: 'shape-1', type: 'shape', shape: 'rect', x: 10, y: 20, w: 120, h: 60, fill: '#fff', stroke: '#000', strokeWidth: 2, radius: 4 },
      ] } },
      { id: 'b-tail', type: 'paragraph', html: 'Tail paragraph.' },
    ],
  });
  await saveDocFolder(dir, doc);
  return dir;
}

async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runDocAgentCli(argv, { out: (t) => { out += t; }, err: (t) => { err += t; }, cwd: () => process.cwd() });
  return { code, out, err };
}

describe('DocWerk agent CLI', () => {
  it('context, validate and inspect return the document structure', async () => {
    const dir = await fixtureDir();
    const context = await run(['context', dir]);
    expect(context.code).toBe(0);
    const data = JSON.parse(context.out) as { document: { title: string; blockCount: number }; outline: unknown[] };
    expect(data.document.title).toBe('CLI test');
    expect(data.document.blockCount).toBe(5);
    expect(data.outline).toHaveLength(2);
    expect(JSON.parse((await run(['validate', dir])).out)).toEqual({ ok: true, blockCount: 5, errors: [] });

    const html = await run(['inspect', dir, '--html', '--section', 'b-h']);
    expect(html.code).toBe(0);
    expect(html.out).toContain('<!-- docwerk-scope:["b-h","b-fig","b-tail"] -->');
    expect(html.out).toContain('data-block-id="b-fig"');
    expect(html.out).toContain('data-figure-json');
  });

  it('applies an edited authoring page: replace, insert, delete and keep comments', async () => {
    const dir = await fixtureDir();
    const doc = (await loadDocFolder(dir)).doc;
    doc.blocks[1]!.comments = [{ id: 'c-1', author: 'Ada', text: 'keep me', ts: '2026-01-01T00:00:00.000Z', resolved: false }];
    await saveDocFolder(dir, doc);
    const html = docToAuthoringHtml((await loadDocFolder(dir)).doc, (await loadDocFolder(dir)).doc.blocks.slice(1, 4), { scoped: true });
    const parsedBefore = parseDocHtml(html);
    expect(parsedBefore.blocks.map((entry) => entry.block.id)).toEqual(['b-lead', 'b-h', 'b-fig']);

    const edited = html
      .replace('See <a data-ref="fig:one">Figure 1</a>.', 'See <a data-ref="fig:one">the figure</a> and note.')
      .replace('Section</h2>', 'Section (renamed)</h2>\n<p>A new paragraph.</p>')
      .replace(/<figure[\s\S]*?<\/figure>/, ''); // delete the figure
    const file = join(dir, 'edit.html');
    await writeFile(file, edited, 'utf8');
    const applied = await run(['apply', dir, '--html', file]);
    expect(applied.code).toBe(0);
    const summary = JSON.parse(applied.out) as { changes: { replaced: string[]; inserted: string[]; deleted: string[] }; blockCount: number };
    expect(summary.changes.replaced).toEqual(['b-lead', 'b-h']);
    expect(summary.changes.deleted).toEqual(['b-fig']);
    expect(summary.changes.inserted).toHaveLength(1);
    expect(summary.blockCount).toBe(5);

    const saved = (await loadDocFolder(dir)).doc;
    expect(saved.blocks.map((block) => block.id)).toEqual(['b-title', 'b-lead', 'b-h', summary.changes.inserted[0], 'b-tail']);
    expect(saved.blocks[1]).toMatchObject({ type: 'paragraph', comments: [{ id: 'c-1', text: 'keep me' }] });
    expect(saved.blocks[1]!.type === 'paragraph' && saved.blocks[1]!.html).toContain('the figure');
    expect(saved.blocks[2]!.type === 'heading' && saved.blocks[2]!.html).toBe('Section (renamed)');
    expect(saved.blocks[3]!.type === 'paragraph' && saved.blocks[3]!.html).toBe('A new paragraph.');
    expect(docOutline(saved).map((entry) => entry.title)).toEqual(['CLI test', 'Section (renamed)']);
  });

  it('adds an add-only page after a block', async () => {
    const dir = await fixtureDir();
    const html = `<!doctype html><html><body><main><h3>Inserted</h3><p>Fresh text.</p></main></body></html>`;
    const file = join(dir, 'add.html');
    await writeFile(file, html, 'utf8');
    const applied = await run(['apply', dir, '--html', file, '--after', 'b-lead']);
    expect(applied.code).toBe(0);
    const summary = JSON.parse(applied.out) as { changes: { inserted: string[] }; blockCount: number };
    expect(summary.blockCount).toBe(7);
    const doc = (await loadDocFolder(dir)).doc;
    expect(doc.blocks[2]).toMatchObject({ type: 'heading', level: 3, html: 'Inserted' });
    expect(doc.blocks[3]).toMatchObject({ type: 'paragraph', html: 'Fresh text.' });
    expect(doc.blocks[4]!.id).toBe('b-h');
  });

  it('manages block comment threads: add, reply, resolve and list', async () => {
    const dir = await fixtureDir();
    const added = JSON.parse((await run(['comments', dir, '--add', 'make this bigger', '--block', 'b-fig', '--author', 'Ada'])).out) as { commentId: string };
    type CommentListing = {
      comments: Array<{ id: string; text?: string; blockId?: string; resolved?: boolean; resolvedBy?: string; parentId?: string; author?: string }>;
    };
    let listing = JSON.parse((await run(['comments', dir, '--unresolved'])).out) as CommentListing;
    expect(listing.comments).toHaveLength(1);
    expect(listing.comments[0]).toMatchObject({ text: 'make this bigger', blockId: 'b-fig' });

    const reply = JSON.parse((await run(['comments', dir, '--add', 'done: enlarged', '--reply', added.commentId])).out) as { commentId: string };
    expect(reply.commentId).not.toBe(added.commentId);
    await run(['comments', dir, '--resolve', added.commentId, '--author', 'agent']);
    listing = JSON.parse((await run(['comments', dir])).out) as CommentListing;
    expect(listing.comments).toHaveLength(2);
    expect(listing.comments.find((entry) => entry.id === added.commentId)).toMatchObject({ resolved: true, resolvedBy: 'agent' });
    expect(listing.comments.find((entry) => entry.id === reply.commentId)).toMatchObject({ parentId: added.commentId, author: 'agent' });
    expect(JSON.parse((await run(['comments', dir, '--unresolved'])).out).comments).toHaveLength(0);
  });

  it('anchors inline range comments with a quote', async () => {
    const dir = await fixtureDir();
    const added = JSON.parse((await run(['comments', dir, '--add', 'check this anchor', '--block', 'b-lead', '--quote', 'Figure 1'])).out) as {
      commentId: string;
      range: { quote: string; start: number; end: number };
    };
    expect(added.range).toMatchObject({ quote: 'Figure 1' });
    expect(added.range.start).toBeGreaterThanOrEqual(0);
    const listing = JSON.parse((await run(['comments', dir])).out) as { comments: Array<{ id: string; range?: { quote: string } }> };
    expect(listing.comments.find((comment) => comment.id === added.commentId)?.range?.quote).toBe('Figure 1');
  });

  it('validates citations against the bibliography', async () => {
    const dir = await fixtureDir();
    const doc = (await loadDocFolder(dir)).doc;
    const broken = { ...doc, blocks: [...doc.blocks, { id: 'b-cite', type: 'paragraph', html: 'A claim <span data-cite="missing2024">(Missing, 2024)</span>.' }] };
    await writeFile(join(dir, 'doc.json'), JSON.stringify(broken), 'utf8');
    const result = await run(['validate', dir]);
    expect(result.code).toBe(1);
    expect((JSON.parse(result.out) as { errors: string[] }).errors.join('\n')).toContain('unresolved citation “missing2024”');
  });

  it('reads and updates the bibliography', async () => {
    const dir = await fixtureDir();
    const added = await run(['bibliography', dir, '--add', JSON.stringify({ id: 'smith2024', authors: ['Jane Smith'], title: 'A Paper', year: '2024' })]);
    expect(added.code).toBe(0);
    type Bib = { references: Array<{ id: string; title?: string }>; cited: string[] };
    let listing = JSON.parse((await run(['bibliography', dir])).out) as Bib;
    expect(listing.references.map((entry) => entry.id)).toEqual(['smith2024']);
    expect(listing.references[0]).toMatchObject({ title: 'A Paper' });
    const doc = (await loadDocFolder(dir)).doc;
    doc.blocks[1] = { ...doc.blocks[1]!, html: 'See <span data-cite="smith2024">(Smith, 2024)</span>.' } as typeof doc.blocks[number];
    await saveDocFolder(dir, doc);
    listing = JSON.parse((await run(['bibliography', dir])).out) as Bib;
    expect(listing.cited).toEqual(['smith2024']);
    const removed = await run(['bibliography', dir, '--remove', 'smith2024']);
    expect(removed.code).toBe(0);
    listing = JSON.parse((await run(['bibliography', dir])).out) as Bib;
    expect(listing.references).toEqual([]);
  });

  it('exports standalone HTML and DOCX files', async () => {
    const dir = await fixtureDir();
    const outDir = await mkdtemp(join(tmpdir(), 'docwerk-export-'));
    stops.push(() => rm(outDir, { recursive: true, force: true }));
    const htmlFile = join(outDir, 'report.html');
    const docxFile = join(outDir, 'report.docx');
    const result = await run(['export', dir, '--html', htmlFile, '--docx', docxFile]);
    expect(result.code).toBe(0);
    const html = await readFile(htmlFile, 'utf8');
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('id="block-b-h"');
    expect(html).toContain('<svg');
    expect(html).toContain('Section');
    const docx = await readFile(docxFile);
    expect(docx.subarray(0, 2).toString('utf8')).toBe('PK');
    expect(docx.length).toBeGreaterThan(1000);
  });

  it('reports invalid documents and unresolved references', async () => {
    const dir = await fixtureDir();
    const doc = (await loadDocFolder(dir)).doc;
    const broken = { ...doc, blocks: [...doc.blocks, { id: 'b-lead', type: 'paragraph', html: 'Duplicate id, <a data-ref="fig:nope">bad ref</a>' }] };
    await writeFile(join(dir, 'doc.json'), JSON.stringify(broken), 'utf8');
    const result = await run(['validate', dir]);
    expect(result.code).toBe(1);
    const parsed = JSON.parse(result.out) as { ok: boolean; errors: string[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.errors.join('\n')).toContain('duplicate block id “b-lead”');
    expect(parsed.errors.join('\n')).toContain('unresolved reference “fig:nope”');
  });

  it('creates a new document folder with doc.json, theme.css and AGENTS.md', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'docwerk-new-')), 'notes');
    stops.push(() => rm(join(dir, '..'), { recursive: true, force: true }));
    const result = await run(['new', dir, '--title', 'Team Notes']);
    expect(result.code).toBe(0);
    const loaded = await loadDocFolder(dir);
    expect(loaded.doc.title).toBe('Team Notes');
    expect(loaded.themeCss).toContain('.doc h1');
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toContain('doc-agent context');
  });
});
