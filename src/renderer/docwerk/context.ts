import type { Doc, DocBlock, FigureBlock, FigureCanvas } from '@shared/doc.js';

export interface UpdateOptions {
  /** Persist/derive update without rerendering the whole document (live typing / figure drag). */
  render?: boolean;
  /** Push an undo snapshot before applying (default true). */
  history?: boolean;
}

export interface FocusRequest {
  blockId: string;
  /** Which editable host inside the block (list item index, table cell, caption). */
  item?: number;
  row?: number;
  col?: number;
  part?: 'caption' | 'main';
  where?: 'start' | 'end';
}

export interface TransactOptions extends UpdateOptions {
  focus?: FocusRequest;
}

export interface DocViewContext {
  doc: Doc;
  assetUrl(src: string): string;
  /** Snapshot the document before a typing session (called on focus). */
  checkpoint(): void;
  selectBlock(blockId: string | null): void;
  updateBlock(block: DocBlock, options?: UpdateOptions & { focus?: FocusRequest }): void;
  transact(mutate: (doc: Doc) => void, options?: TransactOptions): void;
  openComments(blockId: string, anchor: DOMRect): void;
  editingFigureId: string | null;
  setFigureEditing(blockId: string | null): void;
  changeFigure(blockId: string, canvas: FigureCanvas, options?: UpdateOptions): void;
  importImage(): Promise<string | null>;
  setStatus(message: string): void;
  figureBlock(blockId: string): FigureBlock | null;
}
