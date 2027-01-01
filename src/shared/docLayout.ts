import type { Doc, DocBlock } from './doc.js';

export type LayoutRun =
  | { kind: 'single'; block: DocBlock }
  | { kind: 'row'; groupId: string; blocks: DocBlock[] };

const MAX_ROW_COLUMNS = 3;

export function makeRowGroupId(): string {
  return `row-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Group consecutive blocks that share a `rowGroup` id into multi-column runs.
 * A singleton `rowGroup` degrades cleanly to a normal single-column block.
 */
export function groupBlockRuns(blocks: DocBlock[]): LayoutRun[] {
  const runs: LayoutRun[] = [];
  let i = 0;
  while (i < blocks.length) {
    const first = blocks[i]!;
    if (!first.rowGroup) {
      runs.push({ kind: 'single', block: first });
      i += 1;
      continue;
    }
    const groupId = first.rowGroup;
    const grouped: DocBlock[] = [first];
    let j = i + 1;
    while (j < blocks.length && blocks[j]!.rowGroup === groupId && grouped.length < MAX_ROW_COLUMNS) {
      grouped.push(blocks[j]!);
      j += 1;
    }
    if (grouped.length >= 2) {
      runs.push({ kind: 'row', groupId, blocks: grouped });
    } else {
      runs.push({ kind: 'single', block: first });
    }
    i = j;
  }
  return runs;
}

/** Remove orphan single-member `rowGroup` / `colWeight` metadata. */
export function normalizeRowGroups(doc: Doc): void {
  const counts = new Map<string, number>();
  for (const block of doc.blocks) {
    if (block.rowGroup) counts.set(block.rowGroup, (counts.get(block.rowGroup) ?? 0) + 1);
  }
  for (const block of doc.blocks) {
    if (block.rowGroup && (counts.get(block.rowGroup) ?? 0) < 2) {
      delete block.rowGroup;
      delete block.colWeight;
    }
  }
}

export type BlockDropPosition = 'before' | 'after' | 'left' | 'right';

/**
 * Move `sourceId` relative to `targetId`:
 * - `before` / `after`: reorder into a standalone full-width block above/below target.
 * - `left` / `right`: place side-by-side with target in a multi-column row (up to 3 cols).
 */
export function dropBlockRelative(
  doc: Doc,
  sourceId: string,
  targetId: string,
  position: BlockDropPosition,
): boolean {
  if (sourceId === targetId) return false;
  const sourceIndex = doc.blocks.findIndex((b) => b.id === sourceId);
  if (sourceIndex < 0) return false;
  const [source] = doc.blocks.splice(sourceIndex, 1);
  if (!source) return false;

  const targetIndex = doc.blocks.findIndex((b) => b.id === targetId);
  if (targetIndex < 0) {
    doc.blocks.splice(sourceIndex, 0, source);
    return false;
  }
  const target = doc.blocks[targetIndex]!;

  if (position === 'before' || position === 'after') {
    delete source.rowGroup;
    delete source.colWeight;
    // If target is part of a multi-column row, insert outside the entire row run.
    let insertAt = position === 'before' ? targetIndex : targetIndex + 1;
    if (target.rowGroup) {
      const groupId = target.rowGroup;
      if (position === 'before') {
        while (insertAt > 0 && doc.blocks[insertAt - 1]!.rowGroup === groupId) insertAt -= 1;
      } else {
        while (insertAt < doc.blocks.length && doc.blocks[insertAt]!.rowGroup === groupId) insertAt += 1;
      }
    }
    doc.blocks.splice(insertAt, 0, source);
    normalizeRowGroups(doc);
    return true;
  }

  // Side-by-side placement ('left' or 'right')
  const existingGroupId = target.rowGroup;
  const groupMembers = existingGroupId
    ? doc.blocks.filter((b) => b.rowGroup === existingGroupId)
    : [target];

  if (groupMembers.length >= MAX_ROW_COLUMNS) {
    // Row is full; restore source and no-op.
    doc.blocks.splice(sourceIndex, 0, source);
    return false;
  }

  const groupId = existingGroupId ?? makeRowGroupId();
  target.rowGroup = groupId;
  source.rowGroup = groupId;
  if (target.colWeight === undefined) target.colWeight = 1;
  source.colWeight = 1;

  const insertAt = position === 'left' ? targetIndex : targetIndex + 1;
  doc.blocks.splice(insertAt, 0, source);
  normalizeRowGroups(doc);
  return true;
}

/** Pull a block out of its multi-column row into its own full-width line. */
export function unstackBlock(doc: Doc, blockId: string): boolean {
  const block = doc.blocks.find((b) => b.id === blockId);
  if (!block || !block.rowGroup) return false;
  delete block.rowGroup;
  delete block.colWeight;
  normalizeRowGroups(doc);
  return true;
}
