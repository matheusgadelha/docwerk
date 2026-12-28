import type { Doc, DocBlock } from './doc.js';
import { stripHtml } from './doc.js';

export interface HeadingEntry {
  blockId: string;
  level: number;
  number: string;
  title: string;
}

export interface DocOutline extends HeadingEntry {
  sections: HeadingEntry[];
}

export interface NumberedBlock {
  block: DocBlock;
  index: number;
  /** The heading section this block belongs to (itself, for a heading). */
  section: HeadingEntry | null;
}

export interface DocNumbering {
  headings: Map<string, HeadingEntry>;
  labels: Map<string, { blockId: string; label: string; kind: 'figure' | 'table' | 'other'; text: string }>;
  blocks: NumberedBlock[];
}

function headingTitle(html: string): string {
  return stripHtml(html);
}

/**
 * Compute heading numbers (1, 1.1, 1.2, 2 …), figure/table numbers and the
 * section each block lives in. Everything here is derived, never stored.
 */
export function numberDoc(doc: Doc): DocNumbering {
  const headings = new Map<string, HeadingEntry>();
  const labels = new Map<string, { blockId: string; label: string; kind: 'figure' | 'table' | 'other'; text: string }>();
  const blocks: NumberedBlock[] = [];
  const counters = [0, 0, 0, 0];
  let figureCount = 0;
  let tableCount = 0;
  let currentSection: HeadingEntry | null = null;

  for (let index = 0; index < doc.blocks.length; index++) {
    const block = doc.blocks[index]!;
    if (block.type === 'heading') {
      const level = Math.min(4, Math.max(1, block.level));
      counters[level - 1] = (counters[level - 1] ?? 0) + 1;
      for (let deeper = level; deeper < counters.length; deeper++) counters[deeper] = 0;
      const number = counters.slice(0, level).join('.');
      const entry: HeadingEntry = {
        blockId: block.id,
        level,
        number,
        title: headingTitle(block.html),
      };
      headings.set(block.id, entry);
      currentSection = entry;
      blocks.push({ block, index, section: entry });
    } else {
      blocks.push({ block, index, section: currentSection });
    }
    if (block.type === 'figure') {
      figureCount += 1;
      if (block.label) labels.set(block.label, { blockId: block.id, label: block.label, kind: 'figure', text: `Figure ${figureCount}` });
    } else if (block.type === 'table') {
      tableCount += 1;
      if (block.label) labels.set(block.label, { blockId: block.id, label: block.label, kind: 'table', text: `Table ${tableCount}` });
    }
  }

  return { headings, labels, blocks };
}

export function docOutline(doc: Doc): HeadingEntry[] {
  return numberDoc(doc).headings.size > 0 ? [...numberDoc(doc).headings.values()] : [];
}

export function figureNumber(doc: Doc, blockId: string): number | null {
  let count = 0;
  for (const block of doc.blocks) {
    if (block.type === 'figure') {
      count += 1;
      if (block.id === blockId) return count;
    }
  }
  return null;
}

export function tableNumber(doc: Doc, blockId: string): number | null {
  let count = 0;
  for (const block of doc.blocks) {
    if (block.type === 'table') {
      count += 1;
      if (block.id === blockId) return count;
    }
  }
  return null;
}

/** Display text a cross-reference resolves to, or null when unresolved. */
export function referenceLabel(doc: Doc, target: string): string | null {
  const numbering = numberDoc(doc);
  const labelled = numbering.labels.get(target);
  if (labelled) return labelled.text;
  const heading = numbering.headings.get(target);
  if (heading) return `Section ${heading.number}`;
  // Also accept a label without its prefix separator: "#ref:fig:phase" and
  // "fig:phase" are the same target.
  for (const [label, info] of numbering.labels) {
    if (label === target || label.replace(/^[a-z]+:/i, '') === target) return info.text;
  }
  return null;
}

export function sectionLabel(doc: Doc, blockId: string): { number: string; title: string; blockId: string } | null {
  const numbering = numberDoc(doc);
  const entry = numbering.blocks.find((candidate) => candidate.block.id === blockId);
  const section = entry?.section;
  return section ? { blockId: section.blockId, number: section.number, title: section.title } : null;
}
