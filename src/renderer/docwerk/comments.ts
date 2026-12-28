import type { Doc, DocBlock, DocComment } from '@shared/doc.js';
import { makeCommentId } from '@shared/doc.js';
import { buildDocAgentAnnotation, formatDocAgentPrompt } from '@shared/docAgent.js';
import { CLOSE_ICON, SEND_ICON, TRASH_ICON, iconButton } from '../editor/icons.js';
import {
  agentLinkAvailable,
  agentLinkStatus,
  errorText,
  requestAgentLinkConnect,
  sendAgentPromptText,
} from '../editor/agentLinkSession.js';
import type { CommentRangeAnchor, DocViewContext, OpenCommentsOptions } from './context.js';

interface CommentThread {
  root: DocComment;
  replies: DocComment[];
}

function threadsOf(comments: DocComment[] | undefined): CommentThread[] {
  const list = comments ?? [];
  const ids = new Set(list.map((comment) => comment.id));
  const map = new Map<string, CommentThread>();
  for (const comment of list) {
    if (comment.parentId && ids.has(comment.parentId)) continue;
    map.set(comment.id, { root: comment, replies: [] });
  }
  for (const comment of list) {
    if (comment.parentId) map.get(comment.parentId)?.replies.push(comment);
  }
  const threads = [...map.values()];
  for (const thread of threads) thread.replies.sort((a, b) => a.ts.localeCompare(b.ts));
  return threads;
}

function newComment(text: string, range?: CommentRangeAnchor): DocComment {
  return {
    id: makeCommentId(),
    author: 'You',
    text,
    ts: new Date().toISOString(),
    resolved: false,
    ...(range ? { range: { ...range } } : {}),
  };
}

function blockKindLabel(block: DocBlock): string {
  switch (block.type) {
    case 'heading': return 'heading';
    case 'paragraph': return 'paragraph';
    case 'quote': return 'quote';
    case 'callout': return 'callout';
    case 'list': return 'list';
    case 'table': return 'table';
    case 'code': return 'code block';
    case 'math': return 'math block';
    case 'figure': return 'figure';
    case 'toc': return 'table of contents';
    case 'bibliography': return 'bibliography';
    case 'divider': return 'divider';
  }
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sameDay = new Date().toDateString() === date.toDateString();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Comment thread popover anchored to a block, with Send to agent. */
export class DocComments {
  private pop: HTMLElement | null = null;
  private blockId: string | null = null;
  private threadId: string | null = null;
  private pendingRange: CommentRangeAnchor | null = null;
  private note: HTMLElement | null = null;
  private noteTimer: number | null = null;
  private readonly ctx: DocViewContext;
  private readonly onOutside = (event: Event): void => {
    if (!this.pop) return;
    const target = event.target as Node | null;
    if (!target) return;
    if (this.pop.contains(target)) return;
    if ((target as HTMLElement).closest?.('#agent-chat-panel')) return;
    this.close();
  };
  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.close();
  };

  constructor(ctx: DocViewContext) {
    this.ctx = ctx;
  }

  open(blockId: string, anchor: DOMRect, options: OpenCommentsOptions = {}): void {
    if (this.pop && this.blockId === blockId && this.threadId === (options.threadId ?? null) && !options.range) {
      this.close();
      return;
    }
    this.close();
    const block = this.ctx.doc.blocks.find((candidate) => candidate.id === blockId);
    if (!block) return;
    this.blockId = blockId;
    this.threadId = options.threadId ?? null;
    this.pendingRange = options.range ?? null;
    const pop = document.createElement('div');
    pop.className = 'comments-popover';
    pop.id = 'comments-popover';
    pop.addEventListener('pointerdown', (event) => event.stopPropagation());
    pop.addEventListener('keydown', (event) => event.stopPropagation());
    this.pop = pop;
    document.body.append(pop);
    this.render();
    this.place(anchor);
    setTimeout(() => {
      if (!this.pop) return;
      document.addEventListener('pointerdown', this.onOutside, true);
      document.addEventListener('keydown', this.onKey, true);
    }, 0);
    // Focus the new-comment box unless we opened a specific thread.
    if (!this.threadId) pop.querySelector<HTMLTextAreaElement>('.comments-new textarea')?.focus();
  }

  close(): void {
    if (!this.pop) return;
    this.pop.remove();
    this.pop = null;
    this.blockId = null;
    this.threadId = null;
    this.pendingRange = null;
    this.note = null;
    if (this.noteTimer !== null) {
      window.clearTimeout(this.noteTimer);
      this.noteTimer = null;
    }
    document.removeEventListener('pointerdown', this.onOutside, true);
    document.removeEventListener('keydown', this.onKey, true);
  }

  /** Rebuild the open popover after a document change (if block still exists). */
  refresh(): void {
    if (!this.pop || !this.blockId) return;
    if (!this.ctx.doc.blocks.some((block) => block.id === this.blockId)) {
      this.close();
      return;
    }
    this.render();
  }

  private block(): DocBlock | null {
    return this.ctx.doc.blocks.find((candidate) => candidate.id === this.blockId) ?? null;
  }

  private mutate(_label: string, change: (comments: DocComment[]) => DocComment[]): void {
    if (!this.blockId) return;
    const blockId = this.blockId;
    this.ctx.transact((draft: Doc) => {
      const block = draft.blocks.find((candidate) => candidate.id === blockId);
      if (block) block.comments = change(block.comments ?? []);
    }, { history: true, render: true });
    this.refresh();
  }

  private showNote(text: string, kind: 'info' | 'error' = 'info'): void {
    if (!this.note) return;
    if (this.noteTimer !== null) {
      window.clearTimeout(this.noteTimer);
      this.noteTimer = null;
    }
    this.note.textContent = text;
    this.note.dataset.kind = kind;
    this.note.hidden = false;
    if (kind === 'info') {
      this.noteTimer = window.setTimeout(() => {
        this.noteTimer = null;
        if (this.note?.isConnected) this.note!.hidden = true;
      }, 5000);
    }
  }

  private async sendToAgent(text: string, clearDraft: () => void, thread: DocComment[]): Promise<boolean> {
    if (!agentLinkAvailable()) return false;
    if (!agentLinkStatus().connected) {
      this.showNote('Paste an agent session link or id into the Agent panel and press Enter, then click Send to agent again.');
      requestAgentLinkConnect();
      return false;
    }
    const blockId = this.blockId;
    if (!blockId) return false;
    const block = this.block();
    if (!block) return false;
    const range = this.pendingRange ?? thread.find((entry) => entry.range)?.range ?? undefined;
    const comment = newComment(text, range);
    let prompt: string;
    try {
      prompt = formatDocAgentPrompt(buildDocAgentAnnotation({
        doc: this.ctx.doc,
        docDir: this.ctx.doc.blocks.length >= 0 ? currentDocDir(this.ctx) : null,
        blockId,
        ...(range?.quote ? { quote: range.quote } : {}),
        thread: thread.map((entry) => ({ author: entry.author, text: entry.text })),
        comment,
      }));
      await sendAgentPromptText(prompt);
    } catch (error) {
      this.showNote(errorText(error), 'error');
      return false;
    }
    clearDraft();
    this.pendingRange = null;
    this.ctx.transact((draft: Doc) => {
      const target = draft.blocks.find((candidate) => candidate.id === blockId);
      if (!target) return;
      const comments = [...(target.comments ?? []), comment];
      target.comments = comments;
    }, { history: true, render: true });
    this.refresh();
    this.showNote('Sent to agent.');
    return true;
  }

  private composer(
    placeholder: string,
    postLabel: string,
    onPost: (text: string, clear: () => void) => void,
    onSendAgent: (text: string, clear: () => void) => Promise<boolean>,
    compact: boolean,
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = `comment-compose${compact ? ' creply' : ''} has-send-agent`;
    const box = document.createElement('textarea');
    box.placeholder = placeholder;
    box.rows = compact ? 1 : 2;
    const postButton = document.createElement('button');
    postButton.type = 'button';
    postButton.className = 'comment-post';
    postButton.textContent = postLabel;
    let sendButton: HTMLButtonElement | null = null;
    if (agentLinkAvailable()) {
      sendButton = document.createElement('button');
      sendButton.type = 'button';
      sendButton.className = 'comment-send-agent';
      sendButton.title = 'Post this comment and send it to the connected agent session';
      sendButton.setAttribute('aria-label', 'Send to agent');
      sendButton.innerHTML = `${SEND_ICON}<span>Send to agent</span>`;
    }
    const updateButtons = (): void => {
      if (compact) postButton.hidden = !box.value.trim();
      if (sendButton && compact) sendButton.hidden = !box.value.trim();
    };
    box.addEventListener('input', updateButtons);
    if (compact) updateButtons();
    box.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        const text = box.value.trim();
        if (!text) return;
        box.value = '';
        updateButtons();
        onPost(text, () => {});
      } else if (event.key === 'Escape') {
        this.close();
      }
    });
    const clear = (): void => {
      box.value = '';
      box.style.height = 'auto';
      updateButtons();
    };
    postButton.addEventListener('click', () => {
      const text = box.value.trim();
      if (!text) return box.focus();
      clear();
      onPost(text, clear);
    });
    if (sendButton) {
      const button = sendButton;
      button.addEventListener('click', () => {
        const text = box.value.trim();
        if (!text) return box.focus();
        if (button.disabled) return;
        button.disabled = true;
        void onSendAgent(text, clear).then(
          (sent) => {
            if (!sent && button.isConnected) button.disabled = false;
            if (sent) updateButtons();
          },
          (error) => {
            if (button.isConnected) button.disabled = false;
            this.showNote(errorText(error), 'error');
          },
        );
      });
    }
    row.append(box, postButton);
    if (sendButton) row.append(sendButton);
    return row;
  }

  private render(): void {
    const pop = this.pop;
    const block = this.block();
    if (!pop || !block || !this.blockId) return;
    const keepNote = this.note;
    pop.replaceChildren();

    const header = document.createElement('div');
    header.className = 'comments-title';
    const titleText = document.createElement('span');
    titleText.textContent = `Comments on this ${blockKindLabel(block)}`;
    const close = iconButton(CLOSE_ICON, 'Close comments', () => this.close(), 'ui-icon-button comments-close');
    header.append(titleText, close);

    const list = document.createElement('div');
    list.className = 'comments-list';
    const threads = threadsOf(block.comments);
    if (threads.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'comments-empty';
      empty.textContent = 'No comments yet.';
      list.append(empty);
    }
    for (const thread of threads) list.append(this.threadCard(thread));

    this.note = keepNote ?? document.createElement('div');
    this.note.className = 'comments-note';
    if (this.note.parentElement !== pop && !this.note.textContent) this.note.hidden = true;

    const pending = this.pendingRange;
    const placeholder = pending
      ? `Comment on “${pending.quote.length > 48 ? `${pending.quote.slice(0, 47)}…` : pending.quote}”`
      : `Comment on this ${blockKindLabel(block)}…`;
    const newComposer = this.composer(
      placeholder,
      'Comment',
      (text) => {
        const range = this.pendingRange ?? undefined;
        this.pendingRange = null;
        this.mutate('Add comment', (comments) => [...comments, newComment(text, range)]);
      },
      (text, clear) => this.sendToAgent(text, clear, threads.flatMap((thread) => [thread.root, ...thread.replies])),
      false,
    );
    newComposer.classList.add('comments-new');
    pop.append(header, list, this.note, newComposer);
    this.note = pop.querySelector<HTMLElement>('.comments-note');
    if (this.threadId) {
      const focused = list.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(this.threadId)}"]`);
      focused?.classList.add('focused');
      focused?.scrollIntoView({ block: 'nearest' });
    }
  }

  private threadCard(thread: CommentThread): HTMLElement {
    const card = document.createElement('div');
    card.className = `cthread${thread.root.resolved ? ' resolved' : ''}`;
    card.dataset.threadId = thread.root.id;
    const head = document.createElement('div');
    head.className = 'cthread-head';
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    const resolve = document.createElement('button');
    resolve.type = 'button';
    resolve.className = 'cthread-resolve';
    resolve.textContent = thread.root.resolved ? 'Reopen' : 'Resolve';
    resolve.title = thread.root.resolved ? 'Reopen this thread' : 'Mark as resolved';
    resolve.addEventListener('click', () => {
      this.mutate('Resolve comment', (comments) => comments.map((comment) =>
        comment.id === thread.root.id ? { ...comment, resolved: !thread.root.resolved, ...(thread.root.resolved ? { resolvedBy: undefined } : { resolvedBy: 'You' }) } : comment));
    });
    const remove = iconButton(TRASH_ICON, 'Delete comment', () => {
      this.mutate('Delete comment', (comments) => comments.filter((comment) =>
        comment.id !== thread.root.id && comment.parentId !== thread.root.id));
    }, 'ui-icon-button cthread-delete');
    head.append(spacer, resolve, remove);
    card.append(head);
    if (thread.root.range?.quote) {
      const quote = document.createElement('div');
      quote.className = 'comment-quote';
      quote.textContent = `“${thread.root.range.quote}”`;
      quote.title = 'Anchored to this text in the document';
      card.append(quote);
    }
    for (const message of [thread.root, ...thread.replies]) {
      const row = document.createElement('div');
      row.className = 'cmsg';
      const meta = document.createElement('div');
      meta.className = 'comment-meta';
      const author = document.createElement('span');
      author.className = 'comment-author';
      author.textContent = message.author || 'Unknown';
      const when = document.createElement('span');
      when.className = 'comment-when';
      when.textContent = formatWhen(message.ts);
      meta.append(author, when);
      const text = document.createElement('div');
      text.className = 'comment-text';
      text.textContent = message.text;
      row.append(meta, text);
      card.append(row);
    }
    const replyComposer = this.composer(
      thread.root.resolved ? 'Reply (reopens the thread)…' : 'Reply…',
      'Reply',
      (text) => {
        this.mutate('Reply to comment', (comments) => [
          ...comments.map((comment) => (comment.id === thread.root.id ? { ...comment, resolved: false, resolvedBy: undefined } : comment)),
          { ...newComment(text), parentId: thread.root.id },
        ]);
      },
      (text, clear) => this.sendToAgent(text, clear, [thread.root, ...thread.replies]),
      true,
    );
    replyComposer.classList.add('creply');
    card.append(replyComposer);
    return card;
  }

  private place(anchor: DOMRect): void {
    if (!this.pop) return;
    const rect = this.pop.getBoundingClientRect();
    let left = anchor.right + 10;
    if (left + rect.width > window.innerWidth - 10) left = anchor.left - rect.width - 10;
    left = Math.max(10, Math.min(left, window.innerWidth - rect.width - 10));
    let top = anchor.top;
    if (top + rect.height > window.innerHeight - 10) top = window.innerHeight - rect.height - 10;
    top = Math.max(10, top);
    this.pop.style.left = `${left}px`;
    this.pop.style.top = `${top}px`;
  }
}

// Set by main so the prompt carries the document folder; avoids threading it
// through every block interaction.
let docDir: string | null = null;
export function setCommentDocDir(dir: string | null): void {
  docDir = dir;
}
function currentDocDir(_ctx: DocViewContext): string | null {
  return docDir;
}
