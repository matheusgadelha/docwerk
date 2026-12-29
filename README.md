# DocWerk

Repository: <https://github.com/matheusgadelha/docwerk> (the fork of DeckWerk is kept as the `deckwerk-fork` remote).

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
table of contents with page numbers, a native vector diagram with smart
connectors, an image figure, a table, math, code, callouts, cross-references,
footnotes, citations/bibliography and comments.

- Edit prose directly in the page (contenteditable blocks). Enter splits a
  paragraph, Backspace at the start merges/converts, Ctrl/Cmd+Z and Shift+Z
  undo/redo, Ctrl/Cmd+S saves immediately.
- **Pages / Flow** toggle in the toolbar: Pages lays the document out into
  exact pages with page-number footers, TOC page numbers and per-page
  footnotes (editing across page breaks works); Flow shows one continuous page.
- Hover a block's left gutter for **+** (insert paragraph) and the comment
  bubble. The **Insert** menu adds headings, lists, quotes, callouts, code,
  math, tables, figures, a TOC, bibliography and dividers.
- Select text and click the comment icon in the toolbar to add an **inline
  range comment**; it is highlighted in the page and the quote is carried into
  the comment thread and the agent prompt. **Cite** inserts author-year
  citations and manages references.
- Click a figure's pencil to edit it: add rectangles, rounded rectangles,
  ellipses, diamonds, triangles, hexagons, stars, chevrons, cylinders, lines,
  arrows, braces, text, images and code; drag/resize, double-click text, drag
  from a shape's blue connector port onto another shape to create a **smart
  connector** that follows both shapes, and style the selection (fill, stroke,
  width, arrowheads, duplicate, z-order). Figures are native vector objects,
  not flattened pictures.
- Right panel: document properties (title, authors, date, page size, margins),
  block settings, references, and a live `theme.css` editor.
- **Export** menu: PDF, standalone HTML (exact paginated layout), DOCX (Word),
  and Print. **Share** hosts a live collaboration session (copy the
  `ws://…` address for another DocWerk window or `npm run collab:doc`) or joins
  one; edits merge three ways and remote selection shows a name badge.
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
bin/doc-agent bibliography examples/demo-report
bin/doc-agent export examples/demo-report --html /tmp/report.html --docx /tmp/report.docx
bin/doc-agent new ~/reports/new-report --title "New report"
npm run collab:doc -- examples/demo-report 4717   # standalone collaboration server
```

`inspect --html` exports semantic HTML (headings/paragraphs/lists/tables/code/
math/figures) with a scope marker; edit it and `apply` replaces/inserts/deletes
the governed blocks. With DocWerk open on the document, an external `apply`
(or any change to `doc.json`/`theme.css`) reloads the window live. Each folder
gets an `AGENTS.md` brief pointing at `doc-agent`.

## Status

Implemented: document schema and canonical `doc.json`; exact paginated Pages
view with TOC page numbers, per-page footnotes and PDF/HTML/DOCX export;
DeckWerk-style contenteditable block editing (no new rich-text dependency);
lists, tables, code, KaTeX math, callouts, quotes, TOC, bibliography,
dividers, cross-references and citations; native editable figure canvases
with shape presets, style controls and smart connectors; block and inline
range comments with Reply/Resolve/Delete/Send to agent; OpenCode + Pi agent
link and Pi bridge extension; live collaboration (host/join, three-way merge,
presence); external-change watcher; `doc-agent`
context/inspect/apply/comments/bibliography/validate/new/export; demo report.

Still to do: Markdown/EPUB export, tracked changes and path-point editing in
figures.

## Development

```bash
npm run typecheck
npm run typecheck
npx vitest run test/docwerkCore.test.ts test/docwerkText.test.ts test/docwerkCli.test.ts test/docwerkAdvanced.test.ts test/docwerkCollab.test.ts
npx vitest run --config vitest.browser.config.ts test/docwerkDesktopBrowser.test.ts
npm run build
```

Legacy DeckWerk slide files and tests are still present in the tree for
reference and reuse; the DocWerk app entry points are `src/main/docwerk.ts`,
`src/docwerk/preload.ts` and `src/renderer/docwerk/`.

Based on DeckWerk © Vincent Sitzmann, MIT licensed.
