import type { Citation, Doc, DocBlock } from './doc.js';

/** Surname of the first author for author-year citations. */
export function authorSurname(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  if (trimmed.includes(',')) return trimmed.split(',')[0]!.trim();
  const parts = trimmed.split(/\s+/);
  return parts[parts.length - 1] ?? trimmed;
}

export function citationLabel(doc: Doc, key: string): string | null {
  const entry = (doc.bibliography ?? []).find((candidate) => candidate.id === key);
  if (!entry) return null;
  const surnames = entry.authors.map(authorSurname).filter(Boolean);
  let who: string;
  if (surnames.length === 0) who = entry.title ? entry.title.split(/\s+/).slice(0, 2).join(' ') : 'Anonymous';
  else if (surnames.length === 1) who = surnames[0]!;
  else if (surnames.length === 2) who = `${surnames[0]} & ${surnames[1]}`;
  else who = `${surnames[0]} et al.`;
  return `(${who}, ${entry.year || 'n.d.'})`;
}

export function citationEntryText(entry: Citation): string {
  const authors = entry.authors.length ? `${entry.authors.join(', ')}.` : '';
  const year = entry.year ? ` (${entry.year}).` : '';
  const title = entry.title ? ` ${entry.title}.` : '';
  const container = entry.container ? ` ${entry.container}${entry.volume ? `, ${entry.volume}` : ''}${entry.pages ? `, ${entry.pages}` : ''}.` : '';
  const publisher = entry.publisher ? ` ${entry.publisher}.` : '';
  const link = entry.doi ? ` https://doi.org/${entry.doi}` : entry.url ? ` ${entry.url}` : '';
  return `${authors}${year}${title}${container}${publisher}${link}`.replace(/\s+/g, ' ').trim();
}

const CITE_RE = /data-cite="([^"]+)"/g;

/** All cited keys in document order. */
export function citedKeys(doc: Doc): string[] {
  const keys: string[] = [];
  const scan = (html: string): void => {
    for (const match of html.matchAll(CITE_RE)) {
      if (!keys.includes(match[1]!)) keys.push(match[1]!);
    }
  };
  for (const block of doc.blocks) {
    switch (block.type) {
      case 'heading':
      case 'paragraph':
      case 'quote':
      case 'callout':
        scan(block.html);
        break;
      case 'list':
        block.items.forEach(scan);
        break;
      case 'table':
        block.header.forEach(scan);
        block.rows.forEach((row) => row.forEach(scan));
        break;
      case 'bibliography':
        break;
      default:
        break;
    }
  }
  return keys;
}

/** Bibliography entries worth printing: cited entries first (in citation order),
 * then uncited entries that were added to the bibliography list. */
export function bibliographyEntries(doc: Doc): Array<{ entry: Citation; cited: boolean }> {
  const cited = citedKeys(doc);
  const byId = new Map((doc.bibliography ?? []).map((entry) => [entry.id, entry]));
  const out: Array<{ entry: Citation; cited: boolean }> = [];
  for (const key of cited) {
    const entry = byId.get(key);
    if (entry) out.push({ entry, cited: true });
  }
  for (const entry of doc.bibliography ?? []) {
    if (!cited.includes(entry.id)) out.push({ entry, cited: false });
  }
  return out;
}

export function citationKeyFromHtml(html: string): string[] {
  const keys: string[] = [];
  for (const match of html.matchAll(CITE_RE)) keys.push(match[1]!);
  return keys;
}

export type { Citation, DocBlock };
