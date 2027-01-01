import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { saveDocFolder } from '../src/main/docStore.js';
import { parseDoc } from '../src/shared/doc.js';
import { electronBinary, eventually, findTarget, stopBrowser, Cdp } from './support/browserSession.js';
import { launchDesktopApp, type RunningApp } from './support/desktopApp.js';

let app: RunningApp | null = null;
let cdp: Cdp | null = null;
let work = '';

afterEach(async () => {
  cdp?.close();
  cdp = null;
  if (app) { await stopBrowser(app.process); app = null; }
  if (work) { await rm(work, { recursive: true, force: true }); work = ''; }
});

async function launch(docDir: string): Promise<Cdp> {
  work = await mkdtemp(join(tmpdir(), 'docwerk-flow-'));
  const appDir = join(work, 'app');
  const profile = join(work, 'profile');
  await mkdir(appDir, { recursive: true });
  await mkdir(profile, { recursive: true });
  await symlink(join(process.cwd(), 'out'), join(appDir, 'out'), 'dir');
  await symlink(join(process.cwd(), 'node_modules'), join(appDir, 'node_modules'), 'dir');
  await writeFile(join(appDir, 'package.json'), JSON.stringify({ name: 'docwerk', version: '0.0.1', type: 'module', main: 'out/main/docwerk.js' }));
  app = await launchDesktopApp(appDir, [docDir], {
    profileDir: profile,
    env: { OPENCODE_PASSWORD: 'test-opencode-password' },
  });
  const target = await findTarget(app.debugPort, (t) => t.title.includes('DocWerk') || t.url.includes('/docwerk/'), app.log, 20_000);
  cdp = await Cdp.connect(target.webSocketDebuggerUrl!);
  await cdp.call('Runtime.enable');
  await eventually(async () => cdp!.evaluate<number>(`document.querySelectorAll('#doc-page .block').length`), 'blocks did not render', (n) => n > 5);
  return cdp;
}

async function fakeOpenCode(): Promise<{ url: string; prompts: string[]; close: () => Promise<void> }> {
  const prompts: string[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/api/session/ses_test123') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { id: 'ses_test123', title: 'Doc review session', agent: 'build', location: { directory: '/home/ada/docs' } } }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/session/ses_test123/prompt') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        prompts.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text: string }).text);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { id: 'msg_1' } }));
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { url: `http://127.0.0.1:${address.port}`, prompts, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

async function tempCopy(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'docwerk-fixture-'));
  await mkdir(join(dir, 'assets'), { recursive: true });
  await copyFile(join(process.cwd(), 'examples/demo-report/doc.json'), join(dir, 'doc.json'));
  await copyFile(join(process.cwd(), 'examples/demo-report/theme.css'), join(dir, 'theme.css'));
  await copyFile(join(process.cwd(), 'examples/demo-report/assets/figure-phase.svg'), join(dir, 'assets/figure-phase.svg'));
  return dir;
}

describe.skipIf(!electronBinary)('DocWerk desktop editor', () => {
  it('opens a document, edits and splits prose, edits a figure, and sends a comment to an agent', async () => {
    const docDir = await tempCopy();
    const page = await launch(docDir);
    const readDoc = async () => JSON.parse(await readFile(join(docDir, 'doc.json'), 'utf8'));

    // 1. edit paragraph via contenteditable and autosave
    await page.evaluate(`(() => {
      const host = document.querySelector('[data-block-id="blk-pitch"] p');
      host.focus();
      const range = document.createRange(); range.selectNodeContents(host); range.collapse(false);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      return true;
    })()`);
    await page.call('Input.insertText', { text: ' EDITED' });
    await eventually(async () => (await readDoc()).blocks.find((b: any) => b.id === 'blk-pitch')?.html, 'edit not saved', (t: string) => t.includes('EDITED'));
    expect(await page.evaluate<string>(`document.querySelector('[data-block-id="blk-pitch"] p').textContent`)).toContain('EDITED');

    // 2. Enter splits paragraph after caret
    await page.key('Enter', 13);
    await eventually(async () => (await readDoc()).blocks.length, 'split did not add a block', (n: number) => n === 23);
    expect(await page.evaluate<boolean>(`document.activeElement?.closest('.block')?.dataset.blockId !== 'blk-pitch'`)).toBe(true);

    // 3. Undo restores block count
    await page.chord('z', 'KeyZ', 90, 2);
    await eventually(async () => (await readDoc()).blocks.length, 'undo did not restore block count', (n: number) => n === 22);

    // 4. figure edit: enter edit mode, add a rectangle, exit
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-edit-button').click()`);
    await eventually(async () => page.evaluate<boolean>(`Boolean(document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-view.editing'))`), 'figure edit mode did not open');
    expect(await page.evaluate<boolean>(`Boolean(document.getElementById('fig-focus-backdrop'))`)).toBe(true);
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-toolbar .fig-shape-trigger').click()`);
    await eventually(async () => {
      const block = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline');
      return block?.canvas?.elements?.length ?? 0;
    }, 'added figure element not saved', (n: number) => n === 12);
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-accept-button[title="Done editing figure"]').click()`);
    await eventually(async () => page.evaluate<boolean>(`!document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-view.editing')`), 'figure edit mode did not close');

    // 5. comment -> Send to agent while disconnected opens the panel and keeps draft
    const server = await fakeOpenCode();
    try {
      await page.evaluate(`document.querySelector('[data-block-id="blk-pitch"] .block-comment-button').click()`);
      await eventually(async () => page.evaluate<boolean>(`Boolean(document.querySelector('.comments-popover .comments-new textarea'))`), 'comments popover did not open');
      await page.evaluate(`(() => {
        const box = document.querySelector('.comments-popover .comments-new textarea');
        box.focus(); box.value = 'tighten this sentence'; box.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await page.evaluate(`document.querySelector('.comments-popover .comment-send-agent').click()`);
      await eventually(async () => page.evaluate<boolean>(`document.activeElement?.classList.contains('agent-link-input') && !document.querySelector('#agent-chat-panel')?.hasAttribute('hidden')`), 'agent panel did not focus');
      expect(await page.evaluate<string>(`document.querySelector('.comments-popover .comments-new textarea')?.value ?? ''`)).toBe('tighten this sentence');
      expect(server.prompts).toHaveLength(0);

      // connect via the session link
      await page.call('Input.insertText', { text: `${server.url}/session/ses_test123` });
      await page.key('Enter', 13);
      await eventually(async () => page.evaluate<boolean>(`document.querySelector('.agent-link-session-title')?.textContent === 'Doc review session' && document.querySelector('.agent-link-session-detail')?.textContent === 'OpenCode · build · ses_test123'`), 'did not connect to fake opencode');
      await page.evaluate(`document.querySelector('.comments-popover .comment-send-agent').click()`);
      await eventually(async () => server.prompts.length, 'prompt not received', (n: number) => n === 1);
      const prompt = server.prompts[0]!;
      expect(prompt).toContain('DocWerk comment in section 1.1 “The pitch-shift problem” of the document “Real-Time Frequency Adjustment”.');
      expect(prompt).toContain('Block: blk-pitch');
      expect(prompt).toContain('New comment (act on this):\ntighten this sentence');
      expect(prompt).toContain(`Document folder: ${docDir}`);
      await eventually(async () => (await readDoc()).blocks.find((b: any) => b.id === 'blk-pitch')?.comments?.length ?? 0, 'comment not saved', (n: number) => n === 1);
      await eventually(async () => page.evaluate<string>(`document.querySelector('.comments-popover .comments-note')?.textContent ?? ''`), 'note missing', (t: string) => t === 'Sent to agent.');
      // close panel via icon
      await page.evaluate(`document.querySelector('.agent-chat-close').click()`);
      await eventually(async () => page.evaluate<boolean>(`document.querySelector('#agent-chat-panel')?.hasAttribute('hidden') === true`), 'panel did not close');
    } finally {
      await server.close();
    }

    // 6. An external change on disk (an agent editing doc.json / doc-agent apply) reloads live.
    const external = await readDoc();
    const target = external.blocks.find((b: any) => b.id === 'blk-lead');
    target.html = `${target.html} <em>Edited externally.</em>`;
    await saveDocFolder(docDir, parseDoc(external));
    await eventually(
      async () => page.evaluate<string>(`document.querySelector('[data-block-id="blk-lead"] p')?.innerHTML ?? ''`),
      'external doc.json change was not picked up live',
      (html: string) => html.includes('Edited externally.'),
    );
  }, 120_000);

  it('renders exact pages with TOC page numbers, footnotes, range comments, figure connectors and citations', async () => {
    const docDir = await tempCopy();
    const page = await launch(docDir);
    const readDoc = async () => JSON.parse(await readFile(join(docDir, 'doc.json'), 'utf8'));

    // 1. Exact pagination: TOC page numbers match the page each heading lands on.
    const toc = await page.evaluate<{ rows: Array<{ href: string; page: string }>; headings: Record<string, string>; pages: number }>(`(() => {
      const rows = [...document.querySelectorAll('.toc li a')].map((a) => ({ href: a.getAttribute('href') || '', page: a.querySelector('.toc-page')?.textContent?.trim() || '' }));
      const headings = Object.fromEntries([...document.querySelectorAll('.block-heading')].map((b) => ['#block-' + b.dataset.blockId, b.closest('.doc-sheet')?.dataset.page || '']));
      return { rows, headings, pages: document.querySelectorAll('.doc-sheet').length };
    })()`);
    expect(toc.pages).toBeGreaterThanOrEqual(4);
    expect(toc.rows.length).toBeGreaterThan(2);
    for (const row of toc.rows) {
      expect(row.page).not.toBe('');
      expect(row.page).toBe(toc.headings[row.href]);
    }
    expect(toc.rows[1]!.page).toBe('1');

    // 2. Footnote markers and per-page footnote areas.
    const note = await page.evaluate<{ ref: string; note: string; samePage: boolean }>(`(() => {
      const ref = document.querySelector('[data-block-id="blk-pitch"] sup[data-footnote]');
      const sheet = ref?.closest('.doc-sheet');
      const noteEl = sheet?.querySelector('.page-footnote');
      return { ref: ref?.textContent || '', note: noteEl?.textContent || '', samePage: Boolean(ref && noteEl) };
    })()`);
    expect(note.ref).toBe('[1]');
    expect(note.samePage).toBe(true);
    expect(note.note).toContain('resonance of the vocal tract');

    // 3. Inline range comment: select a phrase, comment via the toolbar, highlight and reopen.
    await page.evaluate(`(() => {
      const host = document.querySelector('[data-block-id="blk-pitch"] p[data-doc-edit="true"]');
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && !node.nodeValue.includes('cartoonish')) node = walker.nextNode();
      if (!node) throw new Error('no cartoonish text');
      const start = node.nodeValue.indexOf('cartoonish');
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + 'cartoonish'.length);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      document.querySelector('.toolbar-comment-button').click();
      return true;
    })()`);
    await eventually(async () => page.evaluate<string>(`document.querySelector('.comments-popover .comments-new textarea')?.placeholder || ''`), 'range comment popover did not open', (t: string) => t.includes('cartoonish'));
    await page.evaluate(`(() => {
      const box = document.querySelector('.comments-popover .comments-new textarea');
      box.focus();
      box.value = 'is this the right wording?';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.comments-popover .comment-post').click();
      return true;
    })()`);
    await eventually(async () => {
      const block = (await readDoc()).blocks.find((b: any) => b.id === 'blk-pitch');
      return block?.comments?.length ?? 0;
    }, 'range comment not saved', (n: number) => n === 1);
    const comment = (await readDoc()).blocks.find((b: any) => b.id === 'blk-pitch').comments[0];
    expect(comment.range).toMatchObject({ quote: 'cartoonish' });
    expect(comment.range.start).toBeGreaterThan(0);
    await eventually(async () => page.evaluate<string>(`document.querySelector('[data-block-id="blk-pitch"] mark.comment-highlight')?.textContent || ''`), 'comment highlight not rendered', (t: string) => t === 'cartoonish');
    await page.evaluate(`document.querySelector('.comments-close').click()`);

    // 4. Figure tools: shape menu presets via tiny arrow trigger and smart connector drag between shapes.
    const beforeElements = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline').canvas.elements.length;
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-edit-button').click()`);
    await eventually(async () => page.evaluate<boolean>(`Boolean(document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-view.editing'))`), 'figure edit mode did not open');
    const toolTitles = await page.evaluate<string>(`JSON.stringify([...document.querySelectorAll('[data-block-id="blk-fig-pipeline"] .fig-toolbar button')].map((b) => b.title))`);
    expect(toolTitles).toContain('Add code block');
    expect(toolTitles).toContain('Choose shape');
    expect(await page.evaluate<number>(`document.querySelectorAll('[data-block-id="blk-fig-pipeline"] .fig-toolbar button').length`)).toBe(6);
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-toolbar .fig-shape-menu-trigger').click()`);
    await eventually(async () => page.evaluate<boolean>(`Boolean(document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-shape-menu'))`), 'shape menu did not open on arrow click');
    const shapeMenuTitles = await page.evaluate<string>(`JSON.stringify([...document.querySelectorAll('[data-block-id="blk-fig-pipeline"] .fig-shape-menu button')].map((b) => b.title))`);
    expect(shapeMenuTitles).toContain('Add diamond');
    expect(shapeMenuTitles).toContain('Add star');
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-shape-menu button[title="Add diamond"]').click()`);
    await eventually(async () => {
      const block = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline');
      return block.canvas.elements.length;
    }, 'diamond not added', (n: number) => n === beforeElements + 1);
    expect(await page.evaluate<boolean>(`!document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-shape-menu')`)).toBe(true);
    expect(await page.evaluate<string>(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-toolbar .fig-shape-trigger')?.title ?? ''`)).toContain('Add diamond');
    expect(await page.evaluate<number>(`document.querySelectorAll('[data-block-id="blk-fig-pipeline"] .fig-port').length`)).toBe(4);
    // Select fig-box-1 and drag a connector from its right port onto fig-box-2.
    await page.evaluate(`(() => {
      const stage = document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-stage');
      const source = document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-el[data-element-id="fig-box-1"]');
      const target = document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-el[data-element-id="fig-box-2"]');
      const sr = source.getBoundingClientRect(); const tr = target.getBoundingClientRect();
      const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: sr.left + sr.width / 2, clientY: sr.top + sr.height / 2, pointerId: 1 });
      source.dispatchEvent(down);
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sr.left + sr.width / 2, clientY: sr.top + sr.height / 2, pointerId: 1 }));
      return true;
    })()`);
    await eventually(async () => page.evaluate<number>(`document.querySelectorAll('[data-block-id="blk-fig-pipeline"] .fig-port').length`), 'ports did not appear for selected box', (n: number) => n === 4);
    await page.evaluate(`(() => {
      const port = document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-port[data-side="right"]');
      const target = document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-el[data-element-id="fig-box-2"]');
      const pr = port.getBoundingClientRect(); const tr = target.getBoundingClientRect();
      port.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: pr.left + pr.width / 2, clientY: pr.top + pr.height / 2, pointerId: 2 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: tr.left + tr.width / 2, clientY: tr.top + tr.height / 2, pointerId: 2 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: tr.left + tr.width / 2, clientY: tr.top + tr.height / 2, pointerId: 2 }));
      return true;
    })()`);
    await eventually(async () => {
      const block = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline');
      return block.canvas.elements.length;
    }, 'smart connector not created', (n: number) => n === beforeElements + 2);
    const connector = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline').canvas.elements.find((e: any) => e.connectorFrom === 'fig-box-1' && e.connectorTo === 'fig-box-2' && e.connectorFrom !== undefined);
    // Existing demo arrow is also connected; both must exist.
    const connectors = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline').canvas.elements.filter((e: any) => e.connectorFrom === 'fig-box-1' && e.connectorTo === 'fig-box-2');
    expect(connectors.length).toBeGreaterThanOrEqual(2);
    expect(connector).toBeTruthy();
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-accept-button[title="Done editing figure"]').click()`);
    await eventually(async () => page.evaluate<boolean>(`!document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-view.editing')`), 'figure edit mode did not close');

    // Resize figure relative to text column via inspector preset and via edge handle drag.
    await page.evaluate(`document.querySelector('#inspector .insp-size-preset[data-scale="75"]').click()`);
    await eventually(async () => {
      const block = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline');
      return block?.scale;
    }, 'figure scale preset not saved', (s: number) => s === 75);
    expect(await page.evaluate<string>(`document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-block')?.style.width ?? ''`)).toBe('75%');
    await page.evaluate(`(() => {
      const handle = document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-resize-right');
      const r = handle.getBoundingClientRect();
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: r.left + 2, clientY: r.top + 10, pointerId: 9 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left - 80, clientY: r.top + 10, pointerId: 9 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left - 80, clientY: r.top + 10, pointerId: 9 }));
      return true;
    })()`);
    await eventually(async () => {
      const block = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline');
      return block?.scale ?? 100;
    }, 'figure drag resize not saved', (s: number) => s < 75 && s >= 25);

    // Drag-to-side columns: drag a block beside blk-fig-pipeline to form a 2-column row, then unstack.
    await page.evaluate(`(() => {
      const sourceHandle = document.querySelector('[data-block-id="blk-callout"] .block-drag-handle');
      const target = document.querySelector('[data-block-id="blk-fig-pipeline"]');
      const sr = sourceHandle.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      sourceHandle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: sr.left + 8, clientY: sr.top + 8, pointerId: 11 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: tr.right - 12, clientY: tr.top + tr.height / 2, pointerId: 11 }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: tr.right - 12, clientY: tr.top + tr.height / 2, pointerId: 11 }));
      return true;
    })()`);
    await eventually(async () => page.evaluate<number>(`document.querySelectorAll('.doc-row .doc-row-col').length`), 'drag-to-side did not create 2-column row', (n: number) => n === 2);
    // Move the block back out of columns via inspector button
    await page.evaluate(`document.querySelector('#inspector .insp-unstack-button').click()`);
    await eventually(async () => page.evaluate<number>(`document.querySelectorAll('.doc-row').length`), 'unstack did not collapse row', (n: number) => n === 0);

    // 5. Citations: insert existing reference, then add and cite a new one.
    await page.evaluate(`(() => {
      const host = document.querySelector('[data-block-id="blk-callout"] [data-doc-edit="true"]');
      host.focus();
      const range = document.createRange(); range.selectNodeContents(host); range.collapse(false);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      const citeButton = [...document.querySelectorAll('#toolbar-center button')].find((b) => b.textContent?.trim() === 'Cite');
      citeButton.click();
      return true;
    })()`);
    await eventually(async () => page.evaluate<number>(`document.querySelectorAll('.cite-popover .cite-entry').length`), 'citation popover did not list references', (n: number) => n === 2);
    expect(await page.evaluate<string>(`document.querySelector('.cite-popover .cite-entry-label')?.textContent || ''`)).toBe('(Cooley & Tukey, 1965)');
    await page.evaluate(`(() => {
      const inputs = [...document.querySelectorAll('.cite-popover .cite-new input')];
      const values = ['new2025', 'New Author', 'A Novel Reference', '2025'];
      inputs.forEach((input, index) => { input.value = values[index]; input.dispatchEvent(new Event('input', { bubbles: true })); });
      document.querySelector('.cite-popover .cite-add').click();
      return true;
    })()`);
    await eventually(async () => {
      const d = await readDoc();
      const callout = d.blocks.find((b: any) => b.id === 'blk-callout');
      return { bib: d.bibliography.length, has: String(callout?.html || '').includes('data-cite="new2025"') };
    }, 'new citation not saved', (state: { bib: number; has: boolean }) => state.bib === 3 && state.has);
    await eventually(async () => page.evaluate<string>(`document.querySelector('[data-block-id="blk-callout"] .citation[data-cite="new2025"]')?.textContent || ''`), 'citation label not rendered', (t: string) => t === '(Author, 2025)');
    await eventually(async () => page.evaluate<string>(`document.querySelector('.bibliography')?.textContent || ''`), 'bibliography entry not rendered', (t: string) => t.includes('A Novel Reference'));

    // 6. Long prose splits across pages and stays editable across fragments.
    const longText = Array.from({ length: 90 }, (_, index) => `Sentence ${index + 1} explains the phase response in careful detail.`).join(' ');
    const external = await readDoc();
    const longBlock = external.blocks.find((b: any) => b.id === 'blk-pitch');
    longBlock.html = longText;
    await saveDocFolder(docDir, parseDoc(external));
    await eventually(async () => page.evaluate<number>(`document.querySelectorAll('.block[data-block-id="blk-pitch"]').length`), 'long paragraph did not split across pages', (n: number) => n >= 2);
    const overflow = await page.evaluate<number>(`Math.max(0, ...[...document.querySelectorAll('.page-flow')].map((flow) => flow.scrollHeight - flow.clientHeight))`);
    expect(overflow).toBeLessThanOrEqual(2);
    await page.evaluate(`(() => {
      const hosts = [...document.querySelectorAll('[data-block-id="blk-pitch"] [data-doc-edit="true"]')];
      const host = hosts[hosts.length - 1];
      host.focus();
      const range = document.createRange(); range.selectNodeContents(host); range.collapse(false);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      return true;
    })()`);
    await page.call('Input.insertText', { text: ' TAIL-EDIT' });
    await eventually(async () => (await readDoc()).blocks.find((b: any) => b.id === 'blk-pitch')?.html, 'continuation edit not saved', (html: string) => html.includes('TAIL-EDIT') && html.includes('Sentence 1 '));

    // 7. Toggle off pages (Flow mode) -> persisted in doc.json, omits .doc-sheet, shows endnotes, and can be toggled back on.
    const footnotesDoc = await readDoc();
    const fnPitch = footnotesDoc.blocks.find((b: any) => b.id === 'blk-pitch');
    if (fnPitch && !String(fnPitch.html).includes('data-footnote')) {
      fnPitch.html = `${fnPitch.html}<sup data-footnote="Test endnote in Flow mode"></sup>`;
      await saveDocFolder(docDir, parseDoc(footnotesDoc));
      await eventually(async () => page.evaluate<number>(`document.querySelectorAll('sup[data-footnote]').length`), 'injected footnote did not reload', (n: number) => n >= 1);
    }
    await page.evaluate(`document.querySelector('.view-toggle-button[data-view-mode="flow"]').click()`);
    await eventually(async () => (await readDoc()).page?.paginated, 'paginated=false not saved', (v: boolean) => v === false);
    expect(await page.evaluate<number>(`document.querySelectorAll('#doc-page .doc-sheet').length`)).toBe(0);
    expect(await page.evaluate<number>(`document.querySelectorAll('#doc-page .doc-endnotes .page-footnote').length`)).toBeGreaterThanOrEqual(1);
    await page.evaluate(`document.querySelector('.view-toggle-button[data-view-mode="pages"]').click()`);
    await eventually(async () => (await readDoc()).page?.paginated, 'paginated=true not saved', (v: boolean) => v === true);
    expect(await page.evaluate<number>(`document.querySelectorAll('#doc-page .doc-sheet').length`)).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it('hosts a collaboration session and syncs edits with a remote peer both ways', async () => {
    const docDir = await tempCopy();
    const page = await launch(docDir);
    const readDoc = async () => JSON.parse(await readFile(join(docDir, 'doc.json'), 'utf8'));
    await page.evaluate(`document.querySelector('#share-document-button').click()`);
    await eventually(async () => page.evaluate<boolean>(`!document.querySelector('#collab-panel')?.hasAttribute('hidden')`), 'collab panel did not open');
    await page.evaluate(`document.querySelector('#collab-panel .collab-primary').click()`);
    const url = await eventually(async () => {
      return page.evaluate<string>(`[...document.querySelectorAll('#collab-panel .collab-url-row code')].map((c) => c.textContent).find((t) => t?.startsWith('ws://127.0.0.1:') && !t.includes('http')) || ''`);
    }, 'hosted collaboration URL did not appear once', (t: string) => t.startsWith('ws://127.0.0.1:'));
    const ws = new WebSocket(url);
    const inbox: any[] = [];
    ws.on('message', (raw) => inbox.push(JSON.parse(String(raw))));
    await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    ws.send(JSON.stringify({ type: 'hello', clientId: 'remote-peer', name: 'Remote Peer' }));
    const waitInbox = async <T,>(predicate: (message: any) => boolean, timeoutMs = 6000): Promise<T> => {
      const start = Date.now();
      for (;;) {
        const index = inbox.findIndex(predicate);
        if (index >= 0) return inbox.splice(index, 1)[0] as T;
        if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for collab message: ${JSON.stringify(inbox.map((m) => ({ type: m.type, revision: m.revision, from: m.from, peers: m.peers?.map((p: any) => p.name) })))}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const welcome = await waitInbox<{ revision: number; doc: any }>((m) => m.type === 'welcome');
    await eventually(async () => page.evaluate<string>(`document.querySelector('#collab-panel')?.textContent || ''`), 'peer did not appear in panel', (t: string) => t.includes('Remote Peer'));
    const remoteDoc = structuredClone(welcome.doc);
    const target = remoteDoc.blocks.find((b: any) => b.id === 'blk-try');
    target.html += ' <em>from remote</em>';
    ws.send(JSON.stringify({ type: 'update', doc: remoteDoc, baseRevision: welcome.revision }));
    await waitInbox((m) => m.type === 'doc' && m.revision === 1);
    await eventually(async () => page.evaluate<string>(`document.querySelector('[data-block-id="blk-try"]')?.innerHTML || ''`), 'remote edit did not reach the editor', (html: string) => html.includes('from remote'));
    await eventually(async () => (await readDoc()).blocks.find((b: any) => b.id === 'blk-try')?.html, 'remote edit not saved locally', (html: string) => html.includes('from remote'));
    // Local edit flows out to the remote peer.
    await page.evaluate(`(() => {
      const host = document.querySelector('[data-block-id="blk-lead"] p[data-doc-edit="true"]');
      host.focus();
      const range = document.createRange(); range.selectNodeContents(host); range.collapse(false);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      return true;
    })()`);
    await page.call('Input.insertText', { text: ' LIVE-EDIT' });
    const pushed = await waitInbox<{ revision: number; doc: any }>((m) => m.type === 'doc' && m.revision >= 2);
    expect(pushed.doc.blocks.find((b: any) => b.id === 'blk-lead').html).toContain('LIVE-EDIT');
    expect(pushed.doc.blocks.find((b: any) => b.id === 'blk-try').html).toContain('from remote');
    ws.close();
    await page.evaluate(`document.querySelector('#collab-panel .collab-secondary')?.click()`);
  }, 120_000);
});
