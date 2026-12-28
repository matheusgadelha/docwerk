# Working on this document

This folder is a DocWerk document. It is a long-form HTML-native report:
`doc.json` holds the blocks (prose, headings, lists, tables, code, math and
figure canvases), `theme.css` styles them, and `assets/` holds images. Do not
hand-edit `doc.json`; use the `doc-agent` CLI from this folder.

{{LAUNCHER_HINT}}

## 1. Read the document first

    doc-agent context .                 # outline, blocks with ids/sections/excerpts, open comments
    doc-agent context . --block <id>    # one block in detail
    doc-agent comments . --unresolved   # comments people left on blocks

Block ids look like `blk-…`. Headings have computed section numbers (1, 1.1,
1.2, …). Figures and tables can carry labels such as `fig:pipeline`; inline
references use `<a data-ref="fig:pipeline">`.

## 2. Edit through authoring HTML

Export a page, edit its HTML, then apply it (DocWerk reloads the open document
when `doc.json` changes on disk):

    doc-agent inspect . --html --section <headingBlockId> > /tmp/edit.html
    # or: doc-agent inspect . --html > /tmp/edit.html      (whole document)
    # edit /tmp/edit.html
    doc-agent apply . --html /tmp/edit.html

The exported page has a `docwerk-scope:[ids]` marker. An element carrying
`data-block-id="…"` replaces that block; an element without it inserts a new
block after the previous one in the page; removing an exported block deletes it.
With DocWerk open, placing the page in `edit/` applies it live when saved.

Semantic elements map to blocks:

- `<h1>–<h4>` → heading, `<p>` → paragraph
- `<ul>/<ol>` with `<li>` → list
- `<blockquote>` → quote; `<div data-callout="note|tip|warning">` → callout
- `<pre data-language="python" data-caption="…"><code>…</code></pre>` → code
- `<div data-math="tex"></div>` → math block
- `<table data-caption="…" data-label="tab:…">` with `thead th` and `tbody td`
- `<nav data-toc data-title="Contents"></nav>` → table of contents
- `<hr>` → divider
- `<figure data-label="fig:…" data-width="column|wide" data-caption="…">` with
  a `<figcaption>` and either an `<img>` or a
  `<script type="application/json" data-figure-json>` holding the figure
  canvas (`{ w, h, elements: [...] }`). Figure elements are native objects:
  `shape` (rect/ellipse/line with arrowEnd/path), `text`, `image`, `code`,
  `web` — edit them by editing the JSON or in DocWerk's figure editor.

Inline HTML in paragraphs/headings/lists is limited to
`strong, em, code, a, br, sup, sub, s`. Use `<a href="#ref:fig:pipeline"
data-ref="fig:pipeline">Figure 1</a>` for cross-references (numbers are
resolved automatically).

## 3. Check

    doc-agent validate .

Reports schema errors, duplicate block ids/labels and unresolved references.
Render/open the document in DocWerk to check layout; comments are the task
list. After acting on a comment, reply to it (`doc-agent comments . --add
"done: …" --reply <commentId>`) and resolve it (`--resolve <commentId>`).
