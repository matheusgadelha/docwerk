import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
  app = await launchDesktopApp(appDir, [docDir], { profileDir: profile });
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
    await eventually(async () => (await readDoc()).blocks.length, 'split did not add a block', (n: number) => n === 22);
    expect(await page.evaluate<boolean>(`document.activeElement?.closest('.block')?.dataset.blockId !== 'blk-pitch'`)).toBe(true);

    // 3. Undo restores block count
    await page.chord('z', 'KeyZ', 90, 2);
    await eventually(async () => (await readDoc()).blocks.length, 'undo did not restore block count', (n: number) => n === 21);

    // 4. figure edit: enter edit mode, add a rectangle, exit
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-edit-button').click()`);
    await eventually(async () => page.evaluate<boolean>(`Boolean(document.querySelector('[data-block-id="blk-fig-pipeline"] .figure-view.editing'))`), 'figure edit mode did not open');
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-toolbar button[title="Add rectangle"]').click()`);
    await eventually(async () => {
      const block = (await readDoc()).blocks.find((b: any) => b.id === 'blk-fig-pipeline');
      return block?.canvas?.elements?.length ?? 0;
    }, 'added figure element not saved', (n: number) => n === 12);
    await page.evaluate(`document.querySelector('[data-block-id="blk-fig-pipeline"] .fig-toolbar button[title="Done editing figure"]').click()`);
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
});
