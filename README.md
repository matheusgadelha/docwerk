# DocWerk

A local-first, HTML-native **document** editor for technical reports,
documentation and explainers: long-form prose, editable vector figures and
diagrams, math, code, tables, cross-references, comments, and **Send to agent**
for existing OpenCode or Pi sessions.

DocWerk starts from the author's [DeckWerk](https://github.com/vsitzmann/deckwerk)
fork (`opencode-send-comment`); it keeps DeckWerk's renderer, media handling and
agent-link stack where they fit, and replaces the slide model with a block
document model. See [`docs/implementation-plan.md`](docs/implementation-plan.md)
for the full design and roadmap.

## Try it

```bash
npm ci                        # once (Node 22+, Python 3.10+ for postinstall)
npm run dev -- examples/demo-report
```

The demo report at `examples/demo-report` shows headings, auto-numbering, a
table of contents, a native vector diagram, an image figure, a table, math,
code, callouts, cross-references and comments.

- Edit prose directly in the page (contenteditable blocks). Enter splits a
  paragraph, Backspace at the start merges/converts, Ctrl/Cmd+Z and Shift+Z
  undo/redo, Ctrl/Cmd+S saves immediately.
- Hover a block's left gutter for **+** (insert paragraph) and the comment
  bubble. The **Insert** menu adds headings, lists, quotes, callouts, code,
  math, tables, figures, a TOC and dividers.
- Click a figure's pencil to edit it: add rectangles/ellipses/arrows/text/
  images, drag/resize, double-click text, delete, Done. Figures are native
  vector objects (shape/path/text/image/code/web), not flattened pictures.
- Right panel: document properties (title, authors, date, page size, margins),
  block settings, and a live `theme.css` editor.
- **Print or save as PDF** uses the browser print pipeline with the document's
  page size and margins (also Ctrl/Cmd+P).
- The robot **Agent** icon opens the agent panel: paste an OpenCode session link
  or `ses_…` id, or a Pi session id/name/file. Then comment on any block and
  click **Send to agent**; the prompt names the document, section, block id and
  quoted text so the agent does not need it described.

## Agent CLI

Every document is a folder: `doc.json`, `theme.css`, `assets/`, `AGENTS.md`.
`bin/doc-agent` is the agent interface:

```bash
bin/doc-agent context examples/demo-report
bin/doc-agent validate examples/demo-report
bin/doc-agent inspect examples/demo-report --html --section blk-h-pipeline > /tmp/edit.html
bin/doc-agent apply examples/demo-report --html /tmp/edit.html
bin/doc-agent comments examples/demo-report --unresolved
bin/doc-agent comments examples/demo-report --add "make this bigger" --block blk-fig-pipeline
bin/doc-agent new ~/reports/new-report --title "New report"
```

`inspect --html` exports semantic HTML (headings/paragraphs/lists/tables/code/
math/figures) with a scope marker; edit it and `apply` replaces/inserts/deletes
the governed blocks. With DocWerk open on the document, an external `apply`
(or any change to `doc.json`/`theme.css`) reloads the window live. Each folder
gets an `AGENTS.md` brief pointing at `doc-agent`.

## Status (v0.1)

Implemented: document schema and canonical `doc.json`; flow renderer and
DeckWerk-style contenteditable block editing (no new rich-text dependency);
lists, tables, code, KaTeX math, callouts, quotes, TOC, dividers, cross-refs;
native editable figure canvases with drag/resize/text editing and add/delete;
comments with Reply/Resolve/Delete/Send to agent; OpenCode + Pi agent link
(reused from the DeckWerk fork); Pi bridge extension; external-change watcher;
print CSS; `doc-agent` context/inspect/apply/comments/validate/new; demo report.

Not yet: exact paginated preview / TOC page numbers / footnotes, inline range
comments, collaboration, citations/DOCX/Markdown export, GitHub repo/remote
(`origin` still points at the DeckWerk fork), full figure-canvas parity with
DeckWerk (smart connectors, code/web toolbar insert, path editing), rich text
table formatting.

## Development

```bash
npm run typecheck
npx vitest run test/docwerkCore.test.ts test/docwerkText.test.ts test/docwerkCli.test.ts
npx vitest run --config vitest.browser.config.ts test/docwerkDesktopBrowser.test.ts
npm run build
```

Legacy DeckWerk slide files and tests are still present in the tree for
reference and reuse; the DocWerk app entry points are `src/main/docwerk.ts`,
`src/docwerk/preload.ts` and `src/renderer/docwerk/`.

Based on DeckWerk © Vincent Sitzmann, MIT licensed.
