import {
  pageDimensions,
  type Doc,
  type DocBlock,
  type ListBlock,
  type TableBlock,
  type TocBlock,
  type BibliographyBlock,
  type CodeBlock,
  type HeadingBlock,
  type ParagraphBlock,
  type QuoteBlock,
  type CalloutBlock,
} from '@shared/doc.js';
import { bibliographyEntries } from '@shared/docCitations.js';
import { groupBlockRuns } from '@shared/docLayout.js';
import { numberDoc, type HeadingEntry } from '@shared/docRefs.js';
import {
  renderBlock,
  renderBlockRow,
  applyReferences,
  applyCommentHighlights,
  type FragmentSpec,
  type BlockRenderOptions,
} from './blocks.js';
import { splitInlineHtmlAtOffset, textSegments } from './text.js';
import type { DocViewContext } from './context.js';

export interface PageMetrics {
  width: number;
  height: number;
  margins: { top: number; right: number; bottom: number; left: number };
  contentWidth: number;
  contentHeight: number;
}

export function pageMetrics(doc: Doc): PageMetrics {
  const size = pageDimensions(doc.page);
  const margins = doc.page.margins;
  return {
    width: size.w,
    height: size.h,
    margins,
    contentWidth: Math.max(80, size.w - margins.left - margins.right),
    contentHeight: Math.max(80, size.h - margins.top - margins.bottom),
  };
}

export interface PaginatedResult {
  pageCount: number;
  headingPages: Map<string, number>;
  /** Footnote count in the whole document. */
  footnoteCount: number;
}

interface PageState {
  sheet: HTMLElement;
  body: HTMLElement;
  flow: HTMLElement;
  notes: HTMLElement;
  numberEl: HTMLElement;
  startFootnote: number;
}

type SplitProseBlock = HeadingBlock | ParagraphBlock | QuoteBlock | CalloutBlock;

function probeContext(ctx: DocViewContext): DocViewContext {
  // Probe renders never receive input; keep the same context so rendering is
  // identical to the live page (assets, figure edit flags, numbering).
  return ctx;
}

function textCharRect(host: HTMLElement, offset: number): DOMRect | null {
  const segments = textSegments(host);
  if (segments.length === 0) return null;
  const total = segments[segments.length - 1]!.end;
  if (total === 0) return null;
  let target = Math.max(0, Math.min(total - 1, offset));
  for (const segment of segments) {
    if (target < segment.end) {
      const node = segment.node;
      const local = Math.max(0, Math.min(node.nodeValue!.length - 1, target - segment.start));
      const range = document.createRange();
      range.setStart(node, local);
      range.setEnd(node, Math.min(node.nodeValue!.length, local + 1));
      const rect = range.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) return rect;
    }
  }
  return null;
}

/**
 * Character offset of the first character that does not fit within
 * `maxHeight` pixels of the host's content box. Returns the total text length
 * when everything fits, and 0 when not even the first line fits.
 */
export function splitOffsetForHeight(host: HTMLElement, maxHeight: number): number {
  if (maxHeight <= 0) return 0;
  const segments = textSegments(host);
  const total = segments[segments.length - 1]?.end ?? 0;
  if (total === 0) return 0;
  const hostRect = host.getBoundingClientRect();
  const limit = hostRect.top + maxHeight + 0.5;
  const fits = (offset: number): boolean => {
    const rect = textCharRect(host, offset);
    if (!rect) return true;
    return rect.bottom <= limit;
  };
  if (fits(total - 1)) return total;
  let low = 0;
  let high = total - 1;
  // If even the first character does not fit, nothing fits.
  if (!fits(0)) return 0;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  // Offset of the first character AFTER the last one that fits.
  return Math.min(total, low + 1);
}

/** Split a prose host into before/after HTML around a given height budget. */
function splitProseAtHeight(
  block: DocBlock,
  html: string,
  availableHeight: number,
  ctx: DocViewContext,
  numbering: ReturnType<typeof numberDoc>,
  probe: HTMLElement,
): { fits: boolean; offset: number; wrapper: HTMLElement | null } {
  const probeBlock = { ...block, html } as DocBlock;
  const wrapper = renderBlock(probeBlock, probeContext(ctx), numbering);
  probe.replaceChildren(wrapper);
  const wrapperHeight = wrapper.getBoundingClientRect().height;
  if (wrapperHeight <= availableHeight + 0.5) {
    return { fits: true, offset: htmlTextLength(html), wrapper: null };
  }
  const host = wrapper.querySelector<HTMLElement>('[data-doc-edit="true"]');
  if (!host) return { fits: false, offset: 0, wrapper };
  const hostHeight = host.getBoundingClientRect().height;
  const extra = Math.max(0, wrapperHeight - hostHeight);
  const maxHost = Math.max(0, availableHeight - extra);
  const offset = splitOffsetForHeight(host, maxHost);
  return { fits: false, offset, wrapper };
}

function htmlTextLength(html: string): number {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.textContent?.length ?? 0;
}

function refreshPageNotes(page: PageState): number {
  const refs = [...page.flow.querySelectorAll<HTMLElement>('sup[data-footnote]')];
  page.notes.replaceChildren();
  page.notes.hidden = refs.length === 0;
  let number = page.startFootnote;
  for (const ref of refs) {
    number += 1;
    ref.textContent = `[${number}]`;
    ref.classList.add('footnote-ref');
    const text = ref.dataset.footnote ?? '';
    ref.title = text;
    if (text) {
      const row = document.createElement('div');
      row.className = 'page-footnote';
      const num = document.createElement('span');
      num.className = 'page-footnote-number';
      num.textContent = `[${number}]`;
      const body = document.createElement('span');
      body.className = 'page-footnote-text';
      body.textContent = text;
      row.append(num, body);
      row.title = 'Jump to reference';
      row.addEventListener('click', () => ref.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      page.notes.append(row);
    }
  }
  return number - page.startFootnote;
}

function createPage(metrics: PageMetrics, startFootnote: number, index: number): PageState {
  const sheet = document.createElement('section');
  sheet.className = 'doc-sheet doc';
  sheet.dataset.page = String(index + 1);
  sheet.style.width = `${metrics.width}px`;
  sheet.style.height = `${metrics.height}px`;
  sheet.style.padding = `${metrics.margins.top}px ${metrics.margins.right}px ${metrics.margins.bottom}px ${metrics.margins.left}px`;
  const body = document.createElement('div');
  body.className = 'page-body';
  body.style.height = `${metrics.contentHeight}px`;
  const flow = document.createElement('div');
  flow.className = 'page-flow';
  const notes = document.createElement('div');
  notes.className = 'page-notes';
  notes.hidden = true;
  body.append(flow, notes);
  const numberEl = document.createElement('div');
  numberEl.className = 'page-number';
  sheet.append(body, numberEl);
  return { sheet, body, flow, notes, numberEl, startFootnote };
}

function pageHasContent(page: PageState): boolean {
  return page.flow.childElementCount > 0;
}

function pageFlowUsed(page: PageState): number {
  const children = page.flow.children;
  if (children.length === 0) return 0;
  const last = children[children.length - 1] as HTMLElement;
  const flowTop = page.flow.getBoundingClientRect().top;
  return last.getBoundingClientRect().bottom - flowTop;
}

function flowRemaining(page: PageState): number {
  return page.flow.clientHeight - pageFlowUsed(page);
}

function tryPlace(page: PageState, wrapper: HTMLElement): { placed: boolean; overflow: number } {
  page.flow.append(wrapper);
  refreshPageNotes(page);
  const overflow = pageFlowUsed(page) - page.flow.clientHeight;
  if (overflow > 1) return { placed: false, overflow };
  return { placed: true, overflow: 0 };
}

function rollbackLast(page: PageState): void {
  page.flow.lastElementChild?.remove();
  refreshPageNotes(page);
}

function probeHeight(probe: HTMLElement, wrapper: HTMLElement): number {
  probe.replaceChildren(wrapper);
  const height = wrapper.getBoundingClientRect().height;
  return height;
}

/**
 * Binary-search the largest prefix of `units` whose rendered fragment fits in
 * `available` height. Returns at least 0.
 */
function maxUnitsThatFit(totalUnits: number, available: number, heightOf: (count: number) => number): number {
  if (totalUnits <= 0) return 0;
  if (heightOf(totalUnits) <= available + 0.5) return totalUnits;
  let low = 0;
  let high = totalUnits;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (heightOf(mid) <= available + 0.5) low = mid;
    else high = mid - 1;
  }
  return low;
}

const MIN_SPLIT_HEIGHT = 46;

/**
 * Lay the document out into exact pages, splitting prose/list/table/code/TOC/
 * bibliography content where it crosses a page break and attaching footnotes
 * to the page that carries their reference. Iterates so TOC page numbers
 * converge with the final pagination.
 */
export function renderPaginatedBlocks(root: HTMLElement, ctx: DocViewContext): PaginatedResult {
  const metrics = pageMetrics(ctx.doc);
  const probe = document.createElement('div');
  probe.className = 'doc-page-probe doc';
  probe.style.width = `${metrics.contentWidth}px`;
  document.body.append(probe);

  let headingPages = new Map<string, number>();
  let footnoteCount = 0;
  let pageCount = 1;

  try {
    for (let pass = 0; pass < 4; pass++) {
      const passResult = buildPages(root, ctx, metrics, probe, headingPages);
      footnoteCount = passResult.footnoteCount;
      pageCount = passResult.pageCount;
      const changed = passResult.headingPages.size !== headingPages.size
        || [...passResult.headingPages].some(([id, page]) => headingPages.get(id) !== page);
      headingPages = passResult.headingPages;
      if (!changed) break;
    }
  } finally {
    probe.remove();
  }

  applyReferences(root, ctx.doc);
  applyCommentHighlights(root, ctx.doc, ctx);
  return { pageCount, headingPages, footnoteCount };
}

function buildPages(
  root: HTMLElement,
  ctx: DocViewContext,
  metrics: PageMetrics,
  probe: HTMLElement,
  pageNumbers: Map<string, number>,
): { pageCount: number; footnoteCount: number; headingPages: Map<string, number> } {
  const doc = ctx.doc;
  const numbering = numberDoc(doc);
  const numberingPages = new Map(pageNumbers);

  const pages: PageState[] = [];
  root.replaceChildren();

  let pageIndex = 0;
  let startFootnote = 0;
  let page = createPage(metrics, startFootnote, pageIndex);
  root.append(page.sheet);

  const pushPage = (): void => {
    pages.push(page);
    startFootnote += page.flow.querySelectorAll('sup[data-footnote]').length;
    pageIndex += 1;
    page = createPage(metrics, startFootnote, pageIndex);
    root.append(page.sheet);
  };

  const renderOptions = (): BlockRenderOptions => ({ pageNumbers: numberingPages });

  /** Try to place an atomic block; returns true when placed. */
  const placeAtomic = (block: DocBlock, wrapper: HTMLElement): boolean => {
    const available = flowRemaining(page);
    const height = probeHeight(probe, wrapper);
    if (pageHasContent(page)) {
      if (height > available + 0.5) {
        probe.replaceChildren();
        return false;
      }
    }
    // Heading keep-with-next: don't strand a heading at the bottom of a page.
    if (block.type === 'heading' && pageHasContent(page)) {
      const nextBlock = doc.blocks[doc.blocks.indexOf(block) + 1];
      if (nextBlock) {
        const nextHeight = measureBlock(probe, nextBlock, ctx, numbering, renderOptions());
        if (height + nextHeight > available + 0.5 && available - height < 72) return false;
      }
    }
    const result = tryPlace(page, wrapper);
    if (result.placed) return true;
    rollbackLast(page);
    if (!pageHasContent(page)) {
      // Oversized atomic block on an empty page: place it rather than loop.
      page.flow.append(wrapper);
      refreshPageNotes(page);
      return true;
    }
    return false;
  };

  for (const run of groupBlockRuns(doc.blocks)) {
    if (run.kind === 'row') {
      let placed = false;
      while (!placed) {
        const available = flowRemaining(page);
        if (available <= 4 && pageHasContent(page)) {
          pushPage();
          continue;
        }
        const rowEl = renderBlockRow(run.groupId, run.blocks, ctx, numbering, renderOptions());
        if (placeAtomic(run.blocks[0]!, rowEl)) placed = true;
        else pushPage();
      }
      continue;
    }
    const block = run.block;
    let done = false;
    while (!done) {
      const available = flowRemaining(page);
      if (available <= 4 && pageHasContent(page)) {
        pushPage();
        continue;
      }
      if (block.type === 'toc' && numbering.headings.size === 0) {
        if (!placeAtomic(block, renderBlock(block, ctx, numbering, renderOptions()))) pushPage();
        else done = true;
        continue;
      }
      if (block.type === 'paragraph' || block.type === 'quote' || block.type === 'callout' || block.type === 'heading') {
        if (block.type === 'heading') {
          const wrapper = renderBlock(block, ctx, numbering, renderOptions());
          if (placeAtomic(block, wrapper)) done = true;
          else pushPage();
          continue;
        }
        const prose = block as SplitProseBlock;
        const totalText = htmlTextLength(prose.html);
        if (totalText === 0) {
          const wrapper = renderBlock(block, ctx, numbering, renderOptions());
          if (tryPlace(page, wrapper).placed) done = true;
          else {
            rollbackLast(page);
            if (!pageHasContent(page)) {
              page.flow.append(wrapper);
              refreshPageNotes(page);
              done = true;
            } else pushPage();
          }
          continue;
        }
        let textOffset = 0;
        let partIndex = 0;
        // Continue placing fragments of this prose block until consumed.
        while (!done) {
          const currentAvailable = flowRemaining(page);
          if (currentAvailable <= 4 && pageHasContent(page)) {
            pushPage();
            continue;
          }
          const remainder = textOffset === 0 ? prose.html : splitInlineHtmlAtOffset(prose.html, textOffset).after;
          const remainingLen = totalText - textOffset;
          if (remainingLen <= 0) {
            done = true;
            break;
          }
          const probeResult = splitProseAtHeight(block, remainder, currentAvailable, ctx, numbering, probe);
          if (probeResult.fits) {
            const fragment: FragmentSpec = { index: partIndex, total: partIndex + 1, html: remainder };
            const wrapper = renderBlock(block, ctx, numbering, { ...renderOptions(), fragment });
            const placed = tryPlace(page, wrapper);
            if (placed.placed) {
              done = true;
            } else {
              rollbackLast(page);
              if (!pageHasContent(page)) {
                // Even alone it overflows; place it so the loop terminates.
                page.flow.append(wrapper);
                refreshPageNotes(page);
                done = true;
              } else {
                pushPage();
              }
            }
            continue;
          }
          // Does not fit whole; compute a split offset, shrinking if notes overflow.
          let budget = currentAvailable;
          let placedFragment = false;
          for (let attempt = 0; attempt < 8; attempt++) {
            if (budget < MIN_SPLIT_HEIGHT) break;
            const measured = splitProseAtHeight(block, remainder, budget, ctx, numbering, probe);
            if (measured.fits) {
              // Whole remainder fits in this budget (may be larger than currentAvailable? clamp).
              budget = currentAvailable;
            }
            let offset = measured.fits ? remainingLen : measured.offset;
            offset = Math.max(0, Math.min(remainingLen, offset));
            if (offset <= 0) break;
            // Do not split mid-surrogate or leave a dangling tag; split helper sanitizes.
            const parts = splitInlineHtmlAtOffset(remainder, offset);
            const headHtml = parts.before;
            if (!headHtml.trim()) break;
            const headLen = htmlTextLength(headHtml);
            if (headLen >= remainingLen) {
              // Entire text would be in head; place whole.
              const fragment: FragmentSpec = { index: partIndex, total: partIndex + 1, html: remainder };
              const wrapper = renderBlock(block, ctx, numbering, { ...renderOptions(), fragment });
              const placed = tryPlace(page, wrapper);
              if (placed.placed) {
                done = true;
                placedFragment = true;
              } else {
                rollbackLast(page);
                if (!pageHasContent(page)) {
                  page.flow.append(wrapper);
                  refreshPageNotes(page);
                  done = true;
                  placedFragment = true;
                } else {
                  pushPage();
                }
              }
              break;
            }
            const fragment: FragmentSpec = { index: partIndex, total: partIndex + 2, html: headHtml };
            const wrapper = renderBlock(block, ctx, numbering, { ...renderOptions(), fragment });
            const placed = tryPlace(page, wrapper);
            if (placed.placed) {
              textOffset += headLen;
              partIndex += 1;
              placedFragment = true;
              // If everything remaining is next, move to a new page.
              if (textOffset < totalText) pushPage();
              else done = true;
              break;
            }
            rollbackLast(page);
            const overflow = placed.overflow;
            if (!pageHasContent(page) && attempt >= 6) {
              // Something pathological (e.g. a giant footnote): place one line anyway.
              page.flow.append(wrapper);
              refreshPageNotes(page);
              textOffset += headLen;
              placedFragment = true;
              if (textOffset < totalText) pushPage();
              else done = true;
              break;
            }
            budget = Math.max(0, budget - Math.max(18, overflow + 6));
          }
          if (!placedFragment) {
            if (pageHasContent(page)) pushPage();
            else {
              // Empty page and no split possible: place the remainder whole to make progress.
              const fragment: FragmentSpec = { index: partIndex, total: partIndex + 1, html: remainder };
              const wrapper = renderBlock(block, ctx, numbering, { ...renderOptions(), fragment });
              page.flow.append(wrapper);
              refreshPageNotes(page);
              done = true;
            }
          }
        }
        continue;
      }
      if (block.type === 'list') {
        done = placeUnitBlock(block as ListBlock, 'list');
        continue;
      }
      if (block.type === 'table') {
        done = placeUnitBlock(block as TableBlock, 'table');
        continue;
      }
      if (block.type === 'code') {
        done = placeUnitBlock(block as CodeBlock, 'code');
        continue;
      }
      if (block.type === 'toc') {
        done = placeUnitBlock(block as TocBlock, 'toc');
        continue;
      }
      if (block.type === 'bibliography') {
        done = placeUnitBlock(block as BibliographyBlock, 'bibliography');
        continue;
      }
      // Figures, math, dividers, bibliography handled above as atomic.
      if (block.type === 'figure' || block.type === 'math' || block.type === 'divider') {
        const wrapper = renderBlock(block, ctx, numbering, renderOptions());
        if (placeAtomic(block, wrapper)) done = true;
        else pushPage();
      }

      /** Place a unit-splittable block, possibly across several pages. */
      function placeUnitBlock(
        target: ListBlock | TableBlock | CodeBlock | TocBlock | BibliographyBlock,
        kind: 'list' | 'table' | 'code' | 'toc' | 'bibliography',
      ): boolean {
        let cursor = 0;
        let partIndex = 0;
        const tocEntries: HeadingEntry[] = kind === 'toc' ? [...numbering.headings.values()] : [];
        const bibEntries = kind === 'bibliography' ? bibliographyEntries(doc) : [];
        const codeLines = kind === 'code' ? (target as CodeBlock).code.split('\n') : [];
        const totalUnits = kind === 'list' ? (target as ListBlock).items.length
          : kind === 'table' ? (target as TableBlock).rows.length
            : kind === 'code' ? codeLines.length
              : kind === 'toc' ? tocEntries.length
                : bibEntries.length;
        if (totalUnits <= 0) {
          const wrapper = renderBlock(target, ctx, numbering, renderOptions());
          if (tryPlace(page, wrapper).placed) return true;
          rollbackLast(page);
          if (!pageHasContent(page)) return true;
          pushPage();
          const wrapper2 = renderBlock(target, ctx, numbering, renderOptions());
          page.flow.append(wrapper2);
          refreshPageNotes(page);
          return true;
        }
        const makeFragment = (count: number, index: number, isLast: boolean): FragmentSpec => {
          const total = isLast ? index + 1 : index + 2;
          const spec: FragmentSpec = { index, total };
          if (kind === 'list') spec.items = (target as ListBlock).items.slice(cursor, cursor + count).map((html, i) => ({ index: cursor + i, html }));
          else if (kind === 'table') spec.rowIndices = (target as TableBlock).rows.slice(cursor, cursor + count).map((_, i) => cursor + i);
          else if (kind === 'code') spec.lines = codeLines.slice(cursor, cursor + count).join('\n');
          else if (kind === 'toc') spec.tocEntries = tocEntries.slice(cursor, cursor + count);
          else spec.bibEntries = bibEntries.slice(cursor, cursor + count);
          return spec;
        };
        while (cursor < totalUnits) {
          let available = flowRemaining(page);
          if (available <= 4 && pageHasContent(page)) {
            pushPage();
            continue;
          }
          const remainingUnits = totalUnits - cursor;
          const heightFor = (count: number): number => {
            const isLast = count === remainingUnits;
            const fragment = makeFragment(count, partIndex, isLast);
            const wrapper = renderBlock(target, ctx, numbering, { ...renderOptions(), fragment });
            return probeHeight(probe, wrapper);
          };
          let count = maxUnitsThatFit(remainingUnits, available, heightFor);
          if (count <= 0) {
            if (pageHasContent(page)) {
              pushPage();
              continue;
            }
            count = 1; // oversized first unit: place on empty page
          }
          // Place, shrinking if footnotes added by this fragment overflow the page.
          let placedOk = false;
          for (let attempt = 0; attempt < 8 && count > 0; attempt++) {
            const isLast = count === remainingUnits;
            const fragment = makeFragment(count, partIndex, isLast);
            const wrapper = renderBlock(target, ctx, numbering, { ...renderOptions(), fragment });
            const result = tryPlace(page, wrapper);
            if (result.placed) {
              cursor += count;
              partIndex += count < remainingUnits || partIndex > 0 ? 1 : 0;
              placedOk = true;
              break;
            }
            rollbackLast(page);
            if (!pageHasContent(page)) {
              if (attempt >= 6 || count === 1) {
                page.flow.append(wrapper);
                refreshPageNotes(page);
                cursor += count;
                partIndex += 1;
                placedOk = true;
                break;
              }
            }
            if (count === 1) break;
            // Retry with fewer units based on overflow.
            available = Math.max(0, available - Math.max(16, result.overflow + 4));
            count = Math.min(count - 1, maxUnitsThatFit(count - 1, available, heightFor));
            if (count < 1) break;
          }
          if (!placedOk) {
            if (pageHasContent(page)) pushPage();
            else count = 1; // fallback will be handled next loop
          } else if (cursor < totalUnits) {
            pushPage();
          }
        }
        return true;
      }
    }
  }

  // Finish the in-progress page when it has content (or the document is empty).
  if (pageHasContent(page) || pages.length === 0) pushPage();

  // Page number footers and heading page map.
  const headingPages = new Map<string, number>();
  const blockById = new Map(doc.blocks.map((block) => [block.id, block]));
  const finalSheets: HTMLElement[] = [];
  pages.forEach((state, index) => {
    state.numberEl.textContent = `Page ${index + 1}`;
    finalSheets.push(state.sheet);
    for (const wrapper of state.flow.querySelectorAll<HTMLElement>(':scope > .block[data-block-id]')) {
      const id = wrapper.dataset.blockId!;
      const block = blockById.get(id);
      if (block?.type === 'heading' && !headingPages.has(id)) headingPages.set(id, index + 1);
    }
  });
  root.replaceChildren(...finalSheets);

  const footnoteCount = pages.reduce((sum, state) => sum + state.flow.querySelectorAll('sup[data-footnote]').length, 0);
  return { pageCount: pages.length, footnoteCount, headingPages };
}

function measureBlock(
  probe: HTMLElement,
  block: DocBlock,
  ctx: DocViewContext,
  numbering: ReturnType<typeof numberDoc>,
  options: BlockRenderOptions,
): number {
  const wrapper = renderBlock(block, ctx, numbering, options);
  return probeHeight(probe, wrapper);
}
