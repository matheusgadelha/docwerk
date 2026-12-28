import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname, resolve, sep } from 'node:path';
import {
  ensureDocFolder,
  loadDocFolder,
  saveDocFolder,
} from '../main/docStore.js';
import { writeDocGuide } from '../main/docGuide.js';
import {
  blockPlainText,
  makeBlockId,
  makeCommentId,
  parseDoc,
  type Doc,
  type DocBlock,
  type DocComment,
} from '@shared/doc.js';
import { docOutline, referenceLabel, sectionLabel } from '@shared/docRefs.js';
import { citedKeys } from '@shared/docCitations.js';
import { docToAuthoringHtml, docToStaticHtml, parseDocHtml, blockToHtml } from './docHtml.js';
import { buildDocx } from '@shared/docx.js';
import { figureToSvg } from '@shared/docFigures.js';

const USAGE = `DocWerk agent CLI (doc-agent)

  doc-agent context [doc] [--block <id>]
      JSON: document info, outline, blocks (id, type, section, label, excerpt, comments).

  doc-agent validate [doc]
      Check doc.json schema, duplicate ids/labels and unresolved references.

  doc-agent bibliography [doc] [--add <json>] [--remove <id>]
      List references and cited keys, or add/update a reference from a JSON
      object (id, authors, title, year, container, publisher, url, doi) or remove one.

  doc-agent inspect [doc] --html [--block <id> | --section <headingId>] [--output <file>]
      Export an authoring HTML page. Edit it and apply (or save under edit/ while DocWerk is open).

  doc-agent apply [doc] --html <file> [--after <blockId>]
      Compile an authoring page into blocks and save doc.json.
      A page with a docwerk-scope marker replaces/reorders those blocks; a page without
      one is add-only (inserted after --after, or appended).

  doc-agent comments [doc] [--unresolved]
  doc-agent comments [doc] --add <text> --block <blockId> [--quote <text>] [--author <name>]
  doc-agent comments [doc] --add <text> --reply <commentId> [--author <name>]
  doc-agent comments [doc] --resolve <commentId> [--author <name>]
      Read or update block comment threads.

  doc-agent export [doc] --html <file> | --docx <file>
      Export standalone HTML (reflowable) and/or DOCX (Word). --html prints the
      file path written; figures are embedded as SVG.

  doc-agent new [folder] [--title <title>]
      Create a new empty document folder (doc.json, theme.css, AGENTS.md).

  doc-agent docs
      Print this help.
`;

interface CliIo {
  out(text: string): void;
  err(text: string): void;
  cwd(): string;
}

const VALUE_FLAGS = new Set(['block', 'section', 'output', 'add', 'reply', 'resolve', 'author', 'after', 'title', 'html-file', 'quote', 'docx', 'remove']);
const BOOLEAN_FLAGS = new Set(['html', 'unresolved', 'help']);

interface ParsedArgs {
  positional: string[];
  values: Map<string, string>;
  flags: Set<string>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      flags.add('help');
    } else if (arg.startsWith('--')) {
      const name = arg.slice(2);
      if (name === 'html' && argv[i + 1] && !argv[i + 1]!.startsWith('--')) {
        // `inspect --html` is a flag; `apply --html <file>` names a file.
        values.set('html-file', argv[++i]!);
        flags.add(name);
      } else if (BOOLEAN_FLAGS.has(name)) {
        flags.add(name);
      } else if (VALUE_FLAGS.has(name)) {
        const value = argv[++i];
        if (value === undefined) throw new Error(`--${name} needs a value`);
        values.set(name, value);
      } else {
        throw new Error(`Unknown flag --${name}`);
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, values, flags };
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function docDirFor(positional: string[], cwd: string): string {
  return resolve(cwd, positional[0] ?? '.');
}

function allComments(doc: Doc): Array<{ block: DocBlock; comment: DocComment; root: DocComment | null }> {
  const out: Array<{ block: DocBlock; comment: DocComment; root: DocComment | null }> = [];
  for (const block of doc.blocks) {
    for (const comment of block.comments ?? []) {
      const root = comment.parentId ? (block.comments ?? []).find((candidate) => candidate.id === comment.parentId) ?? null : comment;
      out.push({ block, comment, root });
    }
  }
  return out;
}

function blockSection(doc: Doc, blockId: string): { number: string; title: string } | null {
  const section = sectionLabel(doc, blockId);
  return section ? { number: section.number, title: section.title } : null;
}

function excerpt(block: DocBlock, max = 180): string {
  const text = block.type === 'figure' ? block.caption : blockPlainText(block);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function contextFor(doc: Doc, dir: string): unknown {
  const outline = docOutline(doc);
  const blocks = doc.blocks.map((block, index) => ({
    index,
    id: block.id,
    type: block.type,
    section: blockSection(doc, block.id),
    ...(block.type === 'figure' && block.label ? { label: block.label } : {}),
    ...(block.type === 'table' && block.label ? { label: block.label } : {}),
    excerpt: excerpt(block),
    openComments: (block.comments ?? []).filter((comment) => !comment.parentId && !comment.resolved).length,
  }));
  return {
    document: {
      dir,
      title: doc.title,
      subtitle: doc.subtitle ?? null,
      authors: doc.authors ?? [],
      date: doc.date ?? null,
      page: doc.page,
      blockCount: doc.blocks.length,
    },
    outline,
    blocks,
  };
}

function unresolvedRefs(doc: Doc): string[] {
  const errors: string[] = [];
  const citationIds = new Set((doc.bibliography ?? []).map((entry) => entry.id));
  const scan = (html: string, where: string): void => {
    for (const match of html.matchAll(/data-ref="([^"]+)"/g)) {
      const target = match[1]!;
      if (!referenceLabel(doc, target)) errors.push(`${where}: unresolved reference “${target}”`);
    }
    for (const match of html.matchAll(/data-cite="([^"]+)"/g)) {
      const key = match[1]!;
      if (!citationIds.has(key)) errors.push(`${where}: unresolved citation “${key}”`);
    }
  };
  for (const block of doc.blocks) {
    const where = `block ${block.id} (${block.type})`;
    switch (block.type) {
      case 'heading':
      case 'paragraph':
      case 'quote':
      case 'callout':
        scan(block.html, where);
        break;
      case 'list':
        block.items.forEach((item, index) => scan(item, `${where} item ${index + 1}`));
        break;
      case 'table':
        block.header.forEach((cell) => scan(cell, where));
        block.rows.forEach((row) => row.forEach((cell) => scan(cell, where)));
        break;
      default:
        break;
    }
  }
  return errors;
}

function validateDoc(doc: Doc): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const labels = new Set<string>();
  for (const block of doc.blocks) {
    if (ids.has(block.id)) errors.push(`duplicate block id “${block.id}”`);
    ids.add(block.id);
    const label = block.type === 'figure' || block.type === 'table' ? block.label : undefined;
    if (label) {
      if (labels.has(label)) errors.push(`duplicate label “${label}”`);
      labels.add(label);
    }
    if (block.type === 'heading' && !blockPlainText(block).trim()) errors.push(`heading ${block.id} is empty`);
  }
  errors.push(...unresolvedRefs(doc));
  return errors;
}

async function loadFor(dir: string) {
  return loadDocFolder(dir);
}

async function commandContext(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = docDirFor(args.positional, io.cwd());
  const { doc } = await loadFor(dir);
  const result = contextFor(doc, dir) as { blocks: Array<Record<string, unknown>> };
  const only = args.values.get('block');
  if (only) result.blocks = result.blocks.filter((block) => block.id === only);
  io.out(json(result));
  return 0;
}

async function commandValidate(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = docDirFor(args.positional, io.cwd());
  const { doc } = await loadFor(dir);
  const errors = validateDoc(doc);
  io.out(json({ ok: errors.length === 0, blockCount: doc.blocks.length, errors }));
  return errors.length === 0 ? 0 : 1;
}

function selectBlocks(doc: Doc, args: ParsedArgs): DocBlock[] {
  const blockId = args.values.get('block');
  if (blockId) {
    const block = doc.blocks.find((candidate) => candidate.id === blockId);
    if (!block) throw new Error(`No block “${blockId}”`);
    return [block];
  }
  const sectionId = args.values.get('section');
  if (sectionId) {
    const start = doc.blocks.findIndex((candidate) => candidate.id === sectionId);
    if (start < 0) throw new Error(`No block “${sectionId}”`);
    const heading = doc.blocks[start]!;
    if (heading.type !== 'heading') throw new Error(`Block “${sectionId}” is not a heading`);
    const level = heading.level;
    const selected: DocBlock[] = [];
    for (let index = start; index < doc.blocks.length; index++) {
      const block = doc.blocks[index]!;
      if (index > start && block.type === 'heading' && block.level <= level) break;
      selected.push(block);
    }
    return selected;
  }
  return [...doc.blocks];
}

async function commandInspect(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = docDirFor(args.positional, io.cwd());
  const { doc } = await loadFor(dir);
  const blocks = selectBlocks(doc, args);
  if (args.flags.has('html')) {
    const html = docToAuthoringHtml(doc, blocks, { scoped: true });
    const output = args.values.get('output');
    if (output) {
      await writeFile(resolve(io.cwd(), output), html, 'utf8');
      io.out(json({ status: 'exported', file: resolve(io.cwd(), output), blocks: blocks.map((block) => block.id) }));
    } else {
      io.out(html);
    }
    return 0;
  }
  io.out(json({ blocks: blocks.map((block) => ({ id: block.id, type: block.type, html: blockToHtml(block) })) }));
  return 0;
}

async function commandApply(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = docDirFor(args.positional, io.cwd());
  const file = args.values.get('html-file') ?? args.values.get('html');
  if (!file) throw new Error('apply needs --html <file>');
  const path = resolve(io.cwd(), file);
  if (!existsSync(path)) throw new Error(`No such file: ${path}`);
  const html = await readFile(path, 'utf8');
  const parsed = parseDocHtml(html);
  const { doc, themeCss } = await loadFor(dir);
  const before = doc.blocks;
  const byId = new Map(before.map((block) => [block.id, block]));
  let next: DocBlock[];
  const replaced: string[] = [];
  const inserted: string[] = [];
  const deleted: string[] = [];

  if (parsed.scope) {
    const scope = parsed.scope;
    const known = scope.filter((id) => byId.has(id));
    const missing = scope.filter((id) => !byId.has(id));
    if (missing.length) throw new Error(`Scope names blocks no longer in the document: ${missing.join(', ')}`);
    const indices = known.map((id) => before.findIndex((block) => block.id === id));
    const first = Math.min(...indices);
    const authoredIds = new Set(parsed.blocks.filter((entry) => entry.existing).map((entry) => entry.block.id));
    for (const entry of parsed.blocks) {
      if (entry.existing) {
        const old = byId.get(entry.block.id);
        if (old) {
          if (old.comments?.length && !entry.block.comments) entry.block.comments = structuredClone(old.comments);
        }
        replaced.push(entry.block.id);
      } else {
        entry.block.id = makeBlockId();
        inserted.push(entry.block.id);
      }
    }
    for (const id of known) if (!authoredIds.has(id)) deleted.push(id);
    const replacement = parsed.blocks.map((entry) => entry.block);
    const scopeSet = new Set(known);
    const beforeScope = before.slice(0, first).filter((block) => !scopeSet.has(block.id));
    const afterScope = before.slice(first).filter((block) => !scopeSet.has(block.id));
    next = [...beforeScope, ...replacement, ...afterScope];
  } else {
    const afterId = args.values.get('after');
    let at = before.length;
    if (afterId) {
      const index = before.findIndex((block) => block.id === afterId);
      if (index < 0) throw new Error(`No block “${afterId}” to insert after`);
      at = index + 1;
    }
    const added = parsed.blocks.map((entry) => {
      entry.block.id = makeBlockId();
      delete entry.block.comments;
      inserted.push(entry.block.id);
      return entry.block;
    });
    next = [...before.slice(0, at), ...added, ...before.slice(at)];
  }

  const updated = parseDoc({ ...doc, blocks: next });
  await saveDocFolder(dir, updated);
  io.out(json({
    status: 'applied',
    changes: { replaced, inserted, deleted },
    warnings: parsed.warnings,
    blockCount: updated.blocks.length,
  }));
  void themeCss;
  return 0;
}


async function commandBibliography(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = docDirFor(args.positional, io.cwd());
  const { doc } = await loadFor(dir);
  const addJson = args.values.get('add');
  const removeId = args.values.get('remove');
  if (addJson !== undefined || removeId !== undefined) {
    let bibliography = [...(doc.bibliography ?? [])];
    if (removeId !== undefined) {
      const before = bibliography.length;
      bibliography = bibliography.filter((entry) => entry.id !== removeId);
      if (bibliography.length === before) throw new Error(`No reference “${removeId}”`);
    }
    if (addJson !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(addJson);
      } catch (error) {
        throw new Error(`--add expects a JSON reference object: ${(error as Error).message}`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('--add expects a JSON reference object');
      const pending = parsed as Record<string, unknown>;
      if (typeof pending.id !== 'string' || !pending.id.trim()) throw new Error('Reference needs an id');
      const index = bibliography.findIndex((entry) => entry.id === pending.id);
      if (index >= 0) bibliography[index] = { ...bibliography[index], ...pending } as typeof bibliography[number];
      else bibliography.push(pending as typeof bibliography[number]);
    }
    const updated = parseDoc({ ...doc, bibliography });
    await saveDocFolder(dir, updated);
    io.out(json({ status: 'applied', bibliography: updated.bibliography, cited: citedKeys(updated) }));
    return 0;
  }
  io.out(json({ references: doc.bibliography ?? [], cited: citedKeys(doc) }));
  return 0;
}

async function commandComments(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = docDirFor(args.positional, io.cwd());
  const { doc } = await loadFor(dir);
  const author = args.values.get('author') ?? 'agent';
  const addText = args.values.get('add');
  const replyId = args.values.get('reply');
  const resolveId = args.values.get('resolve');
  const ts = new Date().toISOString();

  if (addText !== undefined) {
    if (replyId) {
      let host: DocBlock | undefined;
      let root: DocComment | undefined;
      for (const block of doc.blocks) {
        const comments = block.comments ?? [];
        const target = comments.find((comment) => comment.id === replyId);
        if (!target) continue;
        root = target.parentId ? comments.find((comment) => comment.id === target.parentId) ?? target : target;
        host = block;
        break;
      }
      if (!host || !root) throw new Error(`No comment “${replyId}”`);
      const reply: DocComment = { id: makeCommentId(), author, text: addText, ts, resolved: false, parentId: root.id };
      root.resolved = false;
      delete root.resolvedBy;
      host.comments = [...(host.comments ?? []), reply];
      await saveDocFolder(dir, doc);
      io.out(json({ status: 'applied', commentId: reply.id, blockId: host.id, replyTo: root.id }));
      return 0;
    }
    const blockId = args.values.get('block');
    if (!blockId) throw new Error('--add needs --block <blockId> or --reply <commentId>');
    const block = doc.blocks.find((candidate) => candidate.id === blockId);
    if (!block) throw new Error(`No block “${blockId}”`);
    const quote = args.values.get('quote');
    let range: DocComment['range'];
    if (quote) {
      const plain = blockPlainText(block);
      const start = plain.indexOf(quote);
      range = {
        quote,
        ...(start >= 0 ? { start, end: start + quote.length } : {}),
      };
    }
    const comment: DocComment = { id: makeCommentId(), author, text: addText, ts, resolved: false, ...(range ? { range } : {}) };
    block.comments = [...(block.comments ?? []), comment];
    await saveDocFolder(dir, doc);
    io.out(json({ status: 'applied', commentId: comment.id, blockId, ...(range ? { range } : {}) }));
    return 0;
  }

  if (resolveId) {
    let host: DocBlock | undefined;
    let root: DocComment | undefined;
    for (const block of doc.blocks) {
      const comments = block.comments ?? [];
      const target = comments.find((comment) => comment.id === resolveId);
      if (!target) continue;
      root = target.parentId ? comments.find((comment) => comment.id === target.parentId) ?? target : target;
      host = block;
      break;
    }
    if (!host || !root) throw new Error(`No comment “${resolveId}”`);
    root.resolved = true;
    root.resolvedBy = author;
    await saveDocFolder(dir, doc);
    io.out(json({ status: 'applied', resolved: root.id, blockId: host.id }));
    return 0;
  }

  const onlyUnresolved = args.flags.has('unresolved');
  const rows = allComments(doc)
    .filter(({ root }) => !onlyUnresolved || (root ? !root.resolved : true))
    .map(({ block, comment }) => ({
      blockId: block.id,
      blockType: block.type,
      section: blockSection(doc, block.id),
      id: comment.id,
      author: comment.author,
      text: comment.text,
      ts: comment.ts,
      resolved: comment.resolved,
      ...(comment.resolvedBy ? { resolvedBy: comment.resolvedBy } : {}),
      ...(comment.parentId ? { parentId: comment.parentId } : {}),
      ...(comment.range ? { range: comment.range } : {}),
    }));
  io.out(json({ commentCount: rows.length, comments: rows }));
  return 0;
}


const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif',
};

function assetDataUri(dir: string, src: string): string | undefined {
  try {
    const root = resolve(dir);
    const path = resolve(root, src);
    if (path !== root && !path.startsWith(root + sep)) return undefined;
    const bytes = readFileSync(path);
    const mime = IMAGE_MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return undefined;
  }
}

async function commandExport(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = docDirFor(args.positional, io.cwd());
  const { doc, themeCss } = await loadFor(dir);
  const htmlOut = args.values.get('html-file');
  const docxOut = args.values.get('docx');
  if (!htmlOut && !docxOut) throw new Error('export needs --html <file> or --docx <file>');
  const files: string[] = [];
  if (htmlOut) {
    const path = resolve(io.cwd(), htmlOut);
    const html = docToStaticHtml(doc, {
      themeCss,
      resolveImage: (src) => assetDataUri(dir, src),
    });
    await writeFile(path, html, 'utf8');
    files.push(path);
  }
  if (docxOut) {
    const path = resolve(io.cwd(), docxOut);
    const figures = new Map<string, { svg?: string }>();
    for (const block of doc.blocks) {
      if (block.type !== 'figure') continue;
      figures.set(block.id, {
        svg: figureToSvg(block.canvas, { resolveImage: (src) => assetDataUri(dir, src) }),
      });
    }
    const bytes = buildDocx(doc, { figures });
    await writeFile(path, Buffer.from(bytes));
    files.push(path);
  }
  io.out(json({ status: 'exported', files }));
  return 0;
}

async function commandNew(args: ParsedArgs, io: CliIo): Promise<number> {
  const dir = resolve(io.cwd(), args.positional[0] ?? 'untitled-document');
  const title = args.values.get('title') ?? basename(dir);
  const loaded = await ensureDocFolder(dir, title);
  await writeDocGuide(dir);
  io.out(json({ status: 'created', dir: loaded.dir, title: loaded.doc.title }));
  return 0;
}

/** Validate/clean blocks before saving so a hand edit cannot corrupt doc.json. */
export async function applyDocBlocks(dir: string, blocks: DocBlock[]): Promise<Doc> {
  const { doc } = await loadFor(dir);
  const updated = parseDoc({ ...doc, blocks });
  await saveDocFolder(dir, updated);
  return updated;
}

export async function runDocAgentCli(argv: string[], io: CliIo): Promise<number> {
  try {
    const args = parseArgs(argv);
    const command = args.positional.shift() ?? 'help';
    if (args.flags.has('help') || command === 'help' || command === 'docs' || command === '--help') {
      io.out(USAGE);
      return 0;
    }
    switch (command) {
      case 'context':
        return await commandContext(args, io);
      case 'validate':
        return await commandValidate(args, io);
      case 'inspect':
        return await commandInspect(args, io);
      case 'apply':
        return await commandApply(args, io);
      case 'bibliography':
        return await commandBibliography(args, io);
      case 'comments':
        return await commandComments(args, io);
      case 'new':
        return await commandNew(args, io);
      case 'export':
        return await commandExport(args, io);
      default:
        throw new Error(`Unknown command “${command}”. Run doc-agent docs.`);
    }
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

