import { parseDoc, type Doc, type DocBlock } from './doc.js';
import { mergeComments } from './comments.js';

/**
 * Three-way merge of DocWerk documents, used by the collaboration server and
 * clients. Everything is keyed by stable block ids; within a block, fields are
 * merged three ways and prose HTML uses a token-level diff3 so two people
 * editing different sentences of the same paragraph both keep their edits.
 */

export interface MergeConflict {
  blockId?: string;
  field: string;
  message: string;
}

export interface DocMergeResult {
  doc: Doc;
  conflicts: MergeConflict[];
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function tokenizeHtml(html: string): string[] {
  return html.match(/<[^>]+>|&[a-zA-Z#0-9]+;|\s+|[^\s<&]+|[<&]/g) ?? [];
}

interface TextEdit {
  start: number;
  end: number;
  insert: string[];
}

/** Levenshtein-style token edits turning `base` into `next`. */
function diffTokens(base: readonly string[], next: readonly string[]): TextEdit[] {
  const n = base.length;
  const m = next.length;
  if (n === 0) return m === 0 ? [] : [{ start: 0, end: 0, insert: [...next] }];
  if (m === 0) return [{ start: 0, end: n, insert: [] }];
  if (n * m > 4_000_000) {
    // Very long paragraph: fall back to one coarse edit.
    let prefix = 0;
    while (prefix < n && prefix < m && base[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (suffix < n - prefix && suffix < m - prefix && base[n - 1 - suffix] === next[m - 1 - suffix]) suffix++;
    return [{ start: prefix, end: n - suffix, insert: next.slice(prefix, m - suffix) }];
  }
  const dp: Uint16Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = base[i] === next[j]
        ? dp[i + 1]![j + 1]! + 1
        : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const lcs: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (base[i] === next[j]) {
      lcs.push(base[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  const edits: TextEdit[] = [];
  // Simpler reconstruction from the LCS sequence.
  let bpos = 0;
  let npos = 0;
  for (const token of lcs) {
    let bmatch = bpos;
    while (bmatch < n && base[bmatch] !== token) bmatch++;
    let nmatch = npos;
    while (nmatch < m && next[nmatch] !== token) nmatch++;
    if (bmatch > bpos || nmatch > npos) {
      edits.push({ start: bpos, end: bmatch, insert: next.slice(npos, nmatch) });
    }
    bpos = bmatch + 1;
    npos = nmatch + 1;
  }
  if (bpos < n || npos < m) edits.push({ start: bpos, end: n, insert: next.slice(npos, m) });
  return edits;
}

function editsConflict(a: TextEdit, b: TextEdit): boolean {
  const aIns = a.start === a.end;
  const bIns = b.start === b.end;
  if (aIns && bIns) return false; // both insert at the same point: keep both
  if (aIns) return b.start < a.start && a.start < b.end;
  if (bIns) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/** Token-level diff3 of two HTML strings; null when both changed the same span. */
export function mergeHtml3(base: string, local: string, remote: string): string | null {
  if (local === remote) return local;
  if (local === base) return remote;
  if (remote === base) return local;
  const baseTokens = tokenizeHtml(base);
  const localEdits = diffTokens(baseTokens, tokenizeHtml(local));
  const remoteEdits = diffTokens(baseTokens, tokenizeHtml(remote));
  for (const a of localEdits) for (const b of remoteEdits) if (editsConflict(a, b)) return null;
  const all: Array<{ edit: TextEdit; order: number }> = [
    ...localEdits.map((edit) => ({ edit, order: 0 })),
    ...remoteEdits.map((edit) => ({ edit, order: 1 })),
  ];
  all.sort((a, b) => {
    if (a.edit.start !== b.edit.start) return a.edit.start - b.edit.start;
    if (a.edit.start === a.edit.end && b.edit.start === b.edit.end) return a.order - b.order;
    return a.edit.end - b.edit.end;
  });
  const out: string[] = [];
  let cursor = 0;
  // Merge insertions at the same position (they sort adjacent at that point).
  const grouped: TextEdit[] = [];
  for (const { edit } of all) {
    const last = grouped[grouped.length - 1];
    if (last && last.start === edit.start && last.end === edit.end && edit.start === edit.end) {
      last.insert = [...last.insert, ...edit.insert];
    } else {
      grouped.push({ ...edit, insert: [...edit.insert] });
    }
  }
  for (const edit of grouped) {
    if (edit.start < cursor) continue; // defensive; conflicts already returned null
    out.push(...baseTokens.slice(cursor, edit.start));
    out.push(...edit.insert);
    cursor = edit.end;
  }
  out.push(...baseTokens.slice(cursor));
  return out.join('');
}

/** Generic sequence diff3 using deep equality of items. */
function mergeSequence<T>(base: readonly T[], local: readonly T[], remote: readonly T[]): T[] | null {
  if (equal(local, remote)) return clone([...local]);
  if (equal(local, base)) return clone([...remote]);
  if (equal(remote, base)) return clone([...local]);
  const baseTokens = base.map((item) => JSON.stringify(item));
  const localEdits = diffTokens(baseTokens, local.map((item) => JSON.stringify(item)));
  const remoteEdits = diffTokens(baseTokens, remote.map((item) => JSON.stringify(item)));
  for (const a of localEdits) for (const b of remoteEdits) if (editsConflict(a, b)) return null;
  const all: Array<{ edit: TextEdit; order: number }> = [
    ...localEdits.map((edit) => ({ edit, order: 0 })),
    ...remoteEdits.map((edit) => ({ edit, order: 1 })),
  ];
  all.sort((a, b) => a.edit.start - b.edit.start || ((a.edit.start === a.edit.end) ? -1 : 0) - ((b.edit.start === b.edit.end) ? -1 : 0) || a.order - b.order);
  const grouped: TextEdit[] = [];
  for (const { edit } of all) {
    const last = grouped[grouped.length - 1];
    if (last && last.start === edit.start && last.end === edit.end && edit.start === edit.end) {
      last.insert = [...last.insert, ...edit.insert];
    } else {
      grouped.push({ ...edit, insert: [...edit.insert] });
    }
  }
  const out: T[] = [];
  let cursor = 0;
  for (const edit of grouped) {
    if (edit.start < cursor) return null;
    out.push(...clone(base.slice(cursor, edit.start)));
    for (const token of edit.insert) {
      // Look the item up in whichever side contains it; JSON strings identify it.
      const fromLocal = local.find((item) => JSON.stringify(item) === token);
      const fromRemote = remote.find((item) => JSON.stringify(item) === token);
      out.push(clone((fromLocal ?? fromRemote ?? JSON.parse(token)) as T));
    }
    cursor = edit.end;
  }
  out.push(...clone(base.slice(cursor)));
  return out;
}

function mergeCommentsFor(base: DocBlock | undefined, local: DocBlock, remote: DocBlock): DocBlock['comments'] {
  const current = local.comments ?? [];
  const remoteList = remote.comments ?? [];
  if (!base && remoteList.length === 0) return local.comments?.length ? clone(local.comments) : undefined;
  const merged = mergeComments(current, base?.comments ?? [], remoteList);
  return merged.length ? clone(merged) : undefined;
}

function mergeBlock(base: DocBlock | undefined, local: DocBlock, remote: DocBlock, conflicts: MergeConflict[]): DocBlock {
  if (equal(local, remote)) return clone(local);
  if (base && equal(local, base)) return clone(remote);
  if (base && equal(remote, base)) return clone(local);
  if (!base) {
    conflicts.push({ blockId: local.id, field: 'block', message: 'Both sides created this block differently; kept the incoming version.' });
    return clone(remote);
  }
  if (local.type !== remote.type) {
    conflicts.push({ blockId: local.id, field: 'type', message: `Block type changed from ${local.type} to different types; kept the incoming version.` });
    return clone(remote);
  }
  const merged: Record<string, unknown> = clone(remote as unknown as Record<string, unknown>);
  const keys = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base)]);
  for (const key of keys) {
    if (key === 'comments') {
      const comments = mergeCommentsFor(base, local, remote);
      if (comments?.length) merged.comments = comments;
      else delete merged.comments;
      continue;
    }
    if (key === 'id' || key === 'type') continue;
    const b = (base as unknown as Record<string, unknown>)[key];
    const l = (local as unknown as Record<string, unknown>)[key];
    const r = (remote as unknown as Record<string, unknown>)[key];
    if (equal(l, r)) {
      if (l === undefined) delete merged[key];
      else merged[key] = clone(l);
      continue;
    }
    if (equal(l, b)) {
      if (r === undefined) delete merged[key];
      else merged[key] = clone(r);
      continue;
    }
    if (equal(r, b)) {
      if (l === undefined) delete merged[key];
      else merged[key] = clone(l);
      continue;
    }
    // Both sides changed this field.
    if (key === 'html' && typeof l === 'string' && typeof r === 'string' && typeof b === 'string') {
      const text = mergeHtml3(b, l, r);
      if (text !== null) {
        merged[key] = text;
        continue;
      }
      conflicts.push({
        blockId: local.id,
        field: key,
        message: 'Both sides edited the same words; kept the incoming text.',
      });
      merged[key] = r;
      continue;
    }
    if (Array.isArray(b) && Array.isArray(l) && Array.isArray(r)) {
      const sequence = mergeSequence(b, l, r);
      if (sequence !== null) {
        merged[key] = sequence;
        continue;
      }
      conflicts.push({
        blockId: local.id,
        field: key,
        message: 'Both sides changed the same entry; kept the incoming list.',
      });
      merged[key] = clone(r);
      continue;
    }
    conflicts.push({
      blockId: local.id,
      field: key,
      message: 'Both sides changed this field; kept the incoming value.',
    });
    if (r === undefined) delete merged[key];
    else merged[key] = clone(r);
  }
  return merged as unknown as DocBlock;
}

/**
 * Merge `local` and `remote` relative to their common ancestor `base`.
 * Conflicts keep the incoming (`remote`) value and are reported so callers can
 * surface them; comments are merged independently by id.
 */
export function mergeDoc(base: Doc, local: Doc, remote: Doc): DocMergeResult {
  const conflicts: MergeConflict[] = [];
  const baseBlocks = new Map(base.blocks.map((block) => [block.id, block]));
  const localBlocks = new Map(local.blocks.map((block) => [block.id, block]));
  const remoteBlocks = new Map(remote.blocks.map((block) => [block.id, block]));
  const localIds = local.blocks.map((block) => block.id);
  const remoteIds = remote.blocks.map((block) => block.id);

  const resultIds: string[] = [];
  for (const id of localIds) {
    const inBase = baseBlocks.has(id);
    const inRemote = remoteBlocks.has(id);
    if (inBase && !inRemote) {
      const localBlock = localBlocks.get(id)!;
      if (equal(localBlock, baseBlocks.get(id))) continue; // remote deleted; local untouched
      conflicts.push({ blockId: id, field: 'deleted', message: 'The incoming side deleted a block this side edited; kept the edited block.' });
    }
    resultIds.push(id);
  }
  for (let index = 0; index < remoteIds.length; index++) {
    const id = remoteIds[index]!;
    if (resultIds.includes(id)) continue;
    const inBase = baseBlocks.has(id);
    if (inBase) {
      if (equal(remoteBlocks.get(id), baseBlocks.get(id))) continue; // local deleted; remote untouched
      conflicts.push({ blockId: id, field: 'deleted', message: 'This side deleted a block the incoming side edited; restored the incoming block.' });
    }
    let insertAt = resultIds.length;
    for (let before = index - 1; before >= 0; before--) {
      const at = resultIds.indexOf(remoteIds[before]!);
      if (at >= 0) {
        insertAt = at + 1;
        break;
      }
    }
    if (insertAt === resultIds.length) {
      for (let after = index + 1; after < remoteIds.length; after++) {
        const at = resultIds.indexOf(remoteIds[after]!);
        if (at >= 0) {
          insertAt = at;
          break;
        }
      }
    }
    resultIds.splice(insertAt, 0, id);
  }

  const blocks: DocBlock[] = [];
  for (const id of resultIds) {
    const baseBlock = baseBlocks.get(id);
    const localBlock = localBlocks.get(id);
    const remoteBlock = remoteBlocks.get(id);
    if (localBlock && remoteBlock) {
      blocks.push(mergeBlock(baseBlock, localBlock, remoteBlock, conflicts));
    } else if (localBlock && !remoteBlock) {
      // Remote deleted it but local edited it (kept above).
      blocks.push(clone(localBlock));
    } else if (!localBlock && remoteBlock) {
      // Local deleted it but remote edited it (restored above).
      blocks.push(clone(remoteBlock));
    }
  }

  const pick = <T>(field: string, b: T, l: T, r: T): T => {
    if (equal(l, r)) return clone(l);
    if (equal(l, b)) return clone(r);
    if (equal(r, b)) return clone(l);
    conflicts.push({ field, message: 'Both sides changed this setting; kept the incoming value.' });
    return clone(r);
  };

  let authors: string[] = remote.authors;
  if (!equal(local.authors, remote.authors)) {
    if (equal(local.authors, base.authors)) authors = clone(remote.authors);
    else if (equal(remote.authors, base.authors)) authors = clone(local.authors);
    else {
      const mergedAuthors = mergeSequence(base.authors, local.authors, remote.authors);
      if (mergedAuthors) authors = mergedAuthors;
      else {
        conflicts.push({ field: 'authors', message: 'Both sides changed authors; kept the incoming list.' });
        authors = clone(remote.authors);
      }
    }
  }
  let bibliography = remote.bibliography;
  if (!equal(local.bibliography, remote.bibliography)) {
    if (equal(local.bibliography, base.bibliography)) bibliography = clone(remote.bibliography);
    else if (equal(remote.bibliography, base.bibliography)) bibliography = clone(local.bibliography);
    else {
      const mergedBib = mergeSequence(base.bibliography, local.bibliography, remote.bibliography);
      if (mergedBib) bibliography = mergedBib;
      else {
        conflicts.push({ field: 'bibliography', message: 'Both sides changed the same reference; kept the incoming list.' });
        bibliography = clone(remote.bibliography);
      }
    }
  }

  const mergedDoc = parseDoc({
    ...remote,
    version: remote.version,
    title: pick('title', base.title, local.title, remote.title),
    subtitle: pick('subtitle', base.subtitle, local.subtitle, remote.subtitle),
    authors,
    date: pick('date', base.date, local.date, remote.date),
    theme: pick('theme', base.theme, local.theme, remote.theme),
    page: pick('page', base.page, local.page, remote.page),
    bibliography,
    blocks,
  });
  return { doc: mergedDoc, conflicts };
}
