// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeInlineHtml, splitHostAtCaret, placeCaret, caretAtStart, caretAtEnd, plainTextOf, formatInline } from '../src/renderer/docwerk/text.js';

function host(html: string): HTMLElement {
  const div = document.createElement('div');
  div.contentEditable = 'true';
  div.innerHTML = html;
  document.body.append(div);
  return div;
}

describe('DocWerk inline text engine', () => {
  it('keeps safe inline formatting and strips scripts, images and unsafe links', () => {
    expect(sanitizeInlineHtml('<strong>bold</strong> and <em>italic</em> and <code>x</code>')).toBe(
      '<strong>bold</strong> and <em>italic</em> and <code>x</code>',
    );
    expect(sanitizeInlineHtml('<script>alert(1)</script><img src=x onerror=1><span onclick=x>safe</span>')).toBe('safe');
    expect(sanitizeInlineHtml('<a href="javascript:alert(1)">bad</a>')).toBe('<a>bad</a>');
    expect(sanitizeInlineHtml('<a data-ref="fig:phase" href="#ref:fig:phase">Figure 1</a>')).toBe(
      '<a data-ref="fig:phase" href="#ref:fig:phase">Figure 1</a>',
    );
    expect(sanitizeInlineHtml('<p>one</p><p>two</p>')).toBe('one<br>two');
    expect(sanitizeInlineHtml('<br>')).toBe('');
    expect(plainTextOf('<strong>Hello</strong> world')).toBe('Hello world');
  });

  it('splits a host at the caret and moves carets to either end', () => {
    const editor = host('Hello <strong>big</strong> world');
    // Put the caret after "Hello big".
    const textNode = editor.querySelector('strong')!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 3);
    range.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(splitHostAtCaret(editor)).toEqual({ before: 'Hello <strong>big</strong>', after: ' world' });
    placeCaret(editor, 'start');
    expect(caretAtStart(editor)).toBe(true);
    expect(caretAtEnd(editor)).toBe(false);
    placeCaret(editor, 'end');
    expect(caretAtEnd(editor)).toBe(true);
    editor.remove();
  });

  it('wraps the selected text in an inline tag', () => {
    const editor = host('Hello world');
    const node = editor.firstChild!;
    const range = document.createRange();
    range.setStart(node, 6);
    range.setEnd(node, 11);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    formatInline('strong');
    expect(editor.innerHTML).toBe('Hello <strong>world</strong>');
    editor.remove();
  });
});
