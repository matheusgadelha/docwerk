import type { Doc, DocBlock } from './doc.js';
import { blockPlainText } from './doc.js';
import { sectionLabel } from './docRefs.js';

/**
 * Prompt building for Send to agent from a DocWerk comment. Mirrors the fork's
 * slide-centred agent link, with document context: the document folder, the
 * section number/title, the block id and quoted text.
 */

export interface DocAgentMessage {
  author: string;
  text: string;
}

export interface DocAgentAnnotation {
  doc: { title: string; dir: string | null };
  section: { blockId: string | null; number: string; title: string };
  block: { id: string; type: string; excerpt: string; label?: string };
  /** Exact text selected for an inline range comment, when there is one. */
  quote?: string;
  thread: DocAgentMessage[];
  comment: DocAgentMessage;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function blockExcerpt(block: DocBlock, max = 500): string {
  if (block.type === 'figure') return truncate(oneLine(block.caption), max);
  if (block.type === 'table') return truncate(oneLine([block.caption, block.header.join(' · ')].filter(Boolean).join(' — ')), max);
  return truncate(oneLine(blockPlainText(block)), max);
}

export function buildDocAgentAnnotation(input: {
  doc: Doc;
  docDir: string | null;
  blockId: string;
  quote?: string;
  thread: readonly { author: string; text: string }[];
  comment: { author: string; text: string };
}): DocAgentAnnotation {
  const { doc, docDir, blockId, thread, comment } = input;
  const block = doc.blocks.find((candidate) => candidate.id === blockId);
  if (!block) throw new Error('The block this comment belongs to is no longer in the document.');
  const section = sectionLabel(doc, blockId);
  return {
    doc: { title: doc.title, dir: docDir },
    section: section
      ? { blockId: section.blockId, number: section.number, title: section.title }
      : { blockId: null, number: '', title: '' },
    block: {
      id: block.id,
      type: block.type,
      excerpt: blockExcerpt(block),
      ...(block.type === 'figure' && block.label ? { label: block.label } : {}),
      ...(block.type === 'table' && block.label ? { label: block.label } : {}),
    },
    ...(input.quote ? { quote: input.quote } : {}),
    thread: thread.map((message) => ({ author: message.author, text: message.text })),
    comment: { author: comment.author, text: comment.text },
  };
}

export function formatDocAgentPrompt(annotation: DocAgentAnnotation): string {
  const lines: string[] = [];
  const title = oneLine(annotation.doc.title) || 'Untitled document';
  const section = annotation.section.number
    ? `section ${annotation.section.number}${annotation.section.title ? ` “${oneLine(annotation.section.title)}”` : ''} of `
    : '';
  lines.push(`DocWerk comment in ${section}the document “${title}”.`);
  const kind = annotation.block.type === 'paragraph' || annotation.block.type === 'heading' ? '' : ` (${annotation.block.type})`;
  lines.push(`Block: ${annotation.block.id}${kind}${annotation.block.label ? `, label ${annotation.block.label}` : ''}.`);
  if (annotation.block.excerpt) lines.push(`Text: “${annotation.block.excerpt}”`);
  if (annotation.quote) lines.push(`Quoted text: “${annotation.quote}”`);
  if (annotation.doc.dir) lines.push(`Document folder: ${annotation.doc.dir}`);

  if (annotation.thread.length > 0) {
    lines.push('', 'Thread so far:');
    for (const message of annotation.thread) {
      lines.push(`- ${oneLine(message.author) || 'Someone'}: ${message.text.trim()}`);
    }
  }
  lines.push('', 'New comment (act on this):', annotation.comment.text.trim(), '');
  lines.push(
    'Use the document\'s own AGENTS.md workflow in the document folder to inspect and edit the document (doc-agent); '
    + 'do not hand-edit doc.json. If the comment is a question, answer it in this conversation instead.',
  );
  return lines.join('\n');
}
