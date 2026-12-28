# DocWerk — implementation plan

DocWerk is a local-first, HTML-native **document** editor: long-form reports,
documentation and explainers with prose, editable vector figures/diagrams,
math/code/tables, comments, and **Send to agent** (OpenCode or Pi). It starts
from the DeckWerk fork branch `opencode-send-comment` (commit `8d22312`), which
already carries the agent-link stack, Pi bridge, icon system and comment UX.

This plan is deliberately concrete: schemas, module map, phases and
acceptance checks.

---

## 1. Product scope

**v1 is:** one document = one folder (`doc.json`, `theme.css`, `assets/`,
`edit/`, `AGENTS.md`); continuous flow of text blocks on a page-width column;
figures as embedded canvas blocks with native vector objects and captions;
cross-references and section numbering; block comments with Send to agent for
OpenCode and Pi; an agent CLI (`doc-agent`) that authors documents from
semantic HTML; standalone HTML and PDF export.

**v1 is not:** presentation mode, slides, speaker view, animations/morph,
audio/video editing, real-time collaboration, citations/bibliography
management, tracked changes, mobile app, DOCX/EPUB export, or a general
Word/Docs replacement.

**Deferred but designed for:** collaboration, footnotes per page and TOC page
numbers, bibliography, interactive HTML blocks outside figures, smart
connectors, DOCX/Markdown export, multiple document tabs.

---

## 2. Starting point

- Repo: `~/Projects/docwerk`, branch `docwerk`, cloned from
  `matheusgadelha/deckwerk@opencode-send-comment` (`8d22312`).
- The fork already has:
  - `src/shared/agentLink.ts` — target parsing, annotation/prompt format, status.
  - `src/main/agentLinkClient.ts` — OpenCode HTTP + Pi backend dispatch.
  - `src/main/piBridge.ts`, `src/pi-extension/deckwerk-comments.ts` — Pi bridge.
  - `src/renderer/editor/agentLinkSession.ts`, `agentLinkCard.ts`, `agentPanel.ts`,
    `icons.ts`, `agentContext.ts` — panel/card/icons/context.
  - Comments "Send to agent" button, Pi/OpenCode tests, manual section.
- Keep DeckWerk available as the reference checkout at `~/Projects/deckwerk`
  (or `upstream` remote) while building. Nothing in this plan depends on
  DeckWerk being modified further.

### Bootstrap (Phase 0)

1. `git switch -c docwerk` (already done in this folder).
2. Rename package/app identity: `package.json` `name` → `docwerk`, product
   names, Electron `app.setName('DocWerk')`, window titles, user-data folder,
   app id, `bin/doc-agent`, `scripts/doc-agent.mts`, local plugin/doc folders.
3. Keep DeckWerk tests running initially, then delete slide-only tests with the
   code they cover. Never carry half-ported slide modules: either a module is
   reused unchanged (with renamed imports) or it is removed.
4. Rename `deckwerk` bridge paths to `docwerk` to avoid colliding with a
   DeckWerk installation: `~/.docwerk/runtime`, `~/.docwerk/pi-bridge`,
   `~/.pi/agent/extensions/docwerk-comments.ts`, env
   `DOCWERK_PI_BRIDGE_DIR`, `DECKWERK_*` → `DOCWERK_*`.

---

## 3. Key architectural decisions

| Area | Decision | Why |
| --- | --- | --- |
| Layout model | **Flow blocks + embedded figure canvases** (hybrid). Prose is reflowable; figures are fixed-aspect mini-canvases. | Long-form text must reflow and wrap; diagrams/figures need DeckWerk's precise editing. |
| Prose editing | **ProseMirror** for inline/flow text (headings, paragraphs, lists, blockquote, code, tables), with custom node views for figure, math, TOC, callout. | Selection, input rules, undo/redo, paste, tables and cross-block editing are already solved; avoids rebuilding DeckWerk's canvas text editor for flow. |
| Canonical storage | `doc.json` stores **plain `DocBlock[]`** (inline HTML strings), not raw ProseMirror JSON. | Agent CLI, diffing, comments, export and collab stay readable; PM state is rebuilt on load and serialized on change. |
| Block identity | Every block has a stable `id` (e.g. `blk_…`); edits are block-level ops. | Comments, cross-refs, undo, agent edits and future CRDT all address blocks by id. |
| Figures | Reuse DeckWerk's element schema + rendering/canvas core for a `figure` block; drop slide-only features. | Vector diagrams, shapes, text, images, code/web already exist and are agent-compatible. |
| Math/code | Reuse DeckWerk's KaTeX and Shiki/code-block rendering. | Existing libraries and styling. |
| Media | v1: images + SVG; drop video/audio/ffmpeg from the hot path (keep code dormant or later). | Reports mostly need figures/images; removes heavy surface. |
| Pagination | v1 PDF via hidden Chromium window + `printToPDF` (CSS page breaks + header/footer page numbers). Phase 6+ adds a measured paginator (or Paged.js) for page-numbered TOC/footnotes. | Fast, reliable acceptable PDF early; exact pagination later. |
| Collaboration | Out of scope for v1; use serializable block ops + ids so the DeckWerk collab approach can be ported. | Avoid blocking v1 on merge semantics for rich text. |
| Repo | Independent DocWerk repo forked from the DeckWerk fork; shared code copied/renamed, not a runtime dependency on DeckWerk. | Keep DeckWerk stable for slides; diverge freely. |

**Open decision to validate in Phase 2 spike:** ProseMirror is the
recommendation; if pulling it in proves awkward for custom nodes, fallback is
adapting DeckWerk's contenteditable text engine block-by-block. Do not start
prose editing without a 1–2 day spike of the chosen approach.

---

## 4. Document model (`doc.json`)

Proposed schema in `src/shared/doc.ts` (zod, mirroring `src/shared/deck.ts`):

```ts
export const DOC_VERSION = 1;

export interface PageSettings {
  size: 'letter' | 'a4' | { w: number; h: number };   // points or px @ 96dpi
  margins: { top: number; right: number; bottom: number; left: number };
}

export interface Doc {
  version: 1;
  title: string;
  subtitle?: string;
  authors?: string[];
  date?: string;
  theme: 'theme.css';
  page: PageSettings;
  blocks: DocBlock[];
}

interface BlockBase {
  id: string;                 // stable block id
  comments?: Comment[];       // reuse DeckWerk CommentSchema
}

type DocBlock =
  | (BlockBase & { type: 'heading';   level: 1 | 2 | 3 | 4; html: string })
  | (BlockBase & { type: 'paragraph'; html: string })
  | (BlockBase & { type: 'list';      ordered: boolean; items: string[] }) // inline html per item
  | (BlockBase & { type: 'quote' | 'callout'; variant?: 'note' | 'tip' | 'warning'; html: string })
  | (BlockBase & { type: 'code';      language: string; code: string; lineNumbers?: boolean; caption?: string })
  | (BlockBase & { type: 'math';      tex: string })
  | (BlockBase & { type: 'table';     header: string[][]; rows: string[][]; caption?: string; label?: string })
  | (BlockBase & { type: 'figure';    label?: string; caption?: string; width: 'column' | 'wide';
                    canvas: { w: number; h: number; background?: string; elements: FigureElement[] } })
  | (BlockBase & { type: 'toc';       title?: string })
  | (BlockBase & { type: 'divider' });
```

- **Inline text** is sanitized HTML (same convention as DeckWerk text elements):
  `strong/em/code/a/sub/sup/br/span`, links with `data-ref` for cross-references,
  `$…$` inline math if enabled. Reuse `htmlSafety.ts` helpers.
- **Figure elements** are DeckWerk's element union subset: `text`, `shape`,
  `image`, `code`, `web` (drop `video`/`audio`/`unsupported` for v1). Keep
  `ElementSchema`/`ShapeSchema` field conventions (x/y/w/h, rot, z, opacity,
  class, style, shape path/pathSize/stroke*, text html/align/valign/autofit)
  so rendering and authoring reuse is direct.
- **References & labels:** a block may carry `label` (e.g. `fig:phase`,
  `sec:method`, `tab:results`). Inline cross-references are links
  `<a href="#ref:fig:phase" data-ref="fig:phase">`. The renderer resolves the
  number from document order ("Figure 3", "Section 2.1"); unresolved refs are
  visibly marked. Numbering is derived, never stored.
- **Section numbering:** computed from heading levels (1 → 1., 2 → 1.1, etc.).
- **Comments:** stored on blocks (`comments`), using DeckWerk's `CommentSchema`
  (`id, author, text, ts, parentId, resolved, resolvedBy, edited`). v1 anchors
  a thread to a block (or figure caption); inline range anchoring comes later
  with a quote/prefix/suffix record.
- **IDs:** `makeId('blk')`, `makeId('comment')` style helpers; fixture tests
  enforce stability across parse/serialize.

### Atomic operations (`src/shared/docDiff.ts`, `src/shared/agent.ts` port)

```ts
type DocOp =
  | { op: 'insertBlocks'; afterBlockId: string | null; blocks: DocBlock[] }
  | { op: 'replaceBlock'; blockId: string; block: DocBlock }
  | { op: 'deleteBlock'; blockId: string }
  | { op: 'moveBlock'; blockId: string; afterBlockId: string | null }
  | { op: 'updateBlockComments'; blockId: string; comments: Comment[] }
  | { op: 'setDocProperties'; patch: Partial<Pick<Doc, 'title' | 'subtitle' | 'authors' | 'date' | 'page'>> };
```

`diffDocs(before, after)` produces minimal ops (replace/insert/delete/move),
with comment changes separate from content ops — copy DeckWerk's discipline
from `deckDiff.ts`/`comments.ts` so undo never eats comment threads.

---

## 5. Layout, rendering and editing

### Rendering

- `src/renderer/doc/flow.ts` (or React-free DOM builders) renders each block
  into its semantic element under a `.doc-page` column:
  - `--doc-page-width`, margins from `doc.page`; continuous scroll in editor.
  - Heading/paragraph/list/quote/callout/code/math/table/divider static
    renderers.
  - `figure` renders a scaled figure canvas: internal canvas `w×h` fitted to
    the column width (`wide` may extend into margins); aspect ratio preserved.
    Reuse DeckWerk's element renderers (`src/renderer/player/render.ts`,
    `shapeSvg.ts`, `pathNodes.ts`, `codeHighlight`, KaTeX helpers) factored
    into `src/renderer/elements/` so both figure canvas and export use them.
  - `toc` renders dynamically from headings, with links.
- `theme.css` defines prose and block typography (classes like `.doc`, `.role-*`
  or explicit `.doc-h1`, `.doc-code`, `.doc-table`, `.figure-caption`).
  Keep DeckWerk convention: theme authored by user, editor never rewrites it.

### Prose editing (ProseMirror)

- `src/renderer/editor/prose/schema.ts` maps `DocBlock` types to PM nodes:
  heading, paragraph, bullet/ordered list, blockquote, code_block, table
  (prosemirror-tables), hard_break; inline marks; custom nodes for
  `figure`, `math_inline`/`math_block`, `toc`, `divider`, `callout`.
- `src/renderer/editor/prose/bridge.ts`: load `DocBlock[]` → PM doc; on change
  serialize back to `DocBlock[]` preserving block ids (node attr `id`), emit
  doc ops/diff for `EditorStore`.
- Node views:
  - `figure` node view mounts the figure canvas, handles selection outline,
    caption editing, label editing, "Edit figure" enter/exit.
  - `math` uses KaTeX render + click-to-edit source popover.
  - `code` uses DeckWerk's code-block editor/display.
  - `toc` is derived/readonly in editor (insert from Insert menu).
- Block-level affordances outside PM: hover gutter with add-block, drag
  handle, block menu (duplicate/delete/move up/down), comment bubble.
- Undo/redo: PM history for text; store-level snapshots for structural/doc
  ops; unify at `EditorStore` level so one Ctrl+Z ordering (commit checkpoints).

### Editor shell

```
┌ Toolbar: brand · title · File · Insert · Theme · Export/Print · [robot Agent] ┐
├────────────┬──────────────────────────────────────────┬──────────────────────┤
│ Outline    │  .doc-page                                │ Inspector            │
│ (headings, │   [block] paragraph                       │ - Block: heading...  │
│ figures,   │   [block] figure (editable canvas)        │ - Document: title,   │
│ comments)  │   [block] code/table/...                  │   page size/margins  │
│            │                                           │ - Theme              │
├────────────┴──────────────────────────────────────────┴──────────────────────┤
│ Status: word count · ~pages · saved · agent status                             │
└───────────────────────────────────────────────────────────────────────────────┘
```

- Toolbar: brand wordmark, document title, File, Insert menus (Text, Heading,
  List, Quote, Callout, Code, Math, Table, Figure, Divider, TOC), Export,
  Print, Agent robot icon (existing icons + hover tooltips).
- Inspector adapts DeckWerk's panel idioms: block properties vs document
  properties vs theme.
- Comments: block-level highlight/marker in gutter; thread popover reusing
  DeckWerk's `comments.ts` UI (simplified to blocks); "Send to agent" primary
  button (icon + label) exactly as in the fork. Comment list in outline panel.
- Keep old DeckWerk comments/agent styling; port CSS sections progressively.

### EditorStore

- `src/renderer/editor/store.ts`: `{ doc, dir, selection: { blockId? }, wordCount, dirty }`,
  subscribe/emit, `commit(label, recipe)` with op log, undo/redo, save queue.
- Autosave via main process debounce; external edits (`edit/` HTML or
  `doc.json`/`theme.css`) watched and reloaded like DeckWerk's `watchDeck`.

---

## 6. Figures and diagrams

- `src/renderer/figure/` is the reused DeckWerk canvas core:
  - selection, move/resize/rotate handles, snapping/guides as available,
  - text boxes with inline rich-text editing (DeckWerk's existing text editing),
  - shapes (rect, ellipse, line, arrow, path, brace), images, code, `web`
    iframe element,
  - z-order, duplicate/delete/group? (skip group v1), copy/paste.
- Remove slide-only concepts from the port: slides, morph, builds/timeline,
  presentation playback, slide rail. `FigureCanvas` operates on a plain
  `FigureBlock` canvas and emits block updates.
- Figure block UX:
  - rendered inline in flow with light frame; double-click or "Edit" enters a
    focused figure mode (editor chrome swaps to figure inspector: fill, stroke,
    width/height, aspect).
  - caption edited below the figure; label field (`fig:...`) for references.
  - default figure canvas e.g. 1200×600 units scaled to column width; figure
    can be `column` or `wide`.
- SVG import: allow importing an SVG as native path/shape elements (reuse
  DeckWerk's imported vector path support) or as an image element; both valid.
- Phase 7 additions: connector endpoints attached to shapes (simple anchor
  math), arrow routing, Mermaid/diagram import.

---

## 7. Comments and Send to agent

Port the fork's feature almost verbatim, replacing slide context with document context.

### Shared / main

- `src/shared/agentLink.ts`: keep `AgentProvider`, `parseAgentTarget`,
  `parseOpenCodeTarget`, `formatAgentPrompt`; change annotation type:

```ts
interface AgentAnnotation {
  doc: { title: string; dir: string | null };
  section: { blockId: string; number: string; title: string };
  block: { id: string; type: string; excerpt?: string; label?: string };
  thread: { author: string; text: string }[];
  comment: { author: string; text: string };
}
```

Prompt example:

```
DocWerk comment in section 2.1 “Phase response at a glance”
(block blk_42, figure caption “Figure 3: …”) in the document “Spectral remapping”.
Block id: blk_42; quoted text: “Figure 3: Phase response of the adjusted signal.”
Document folder: /home/ada/reports/remapping

New comment (act on this):
make this bigger

Use the document's AGENTS.md workflow in the document folder (doc-agent) …
```

- `src/main/agentLinkClient.ts`, `piBridge.ts`, `src/pi-extension/docwerk-comments.ts`:
  copy from fork; rename deckwerk paths/labels to docwerk (`~/.docwerk/pi-bridge`,
  `~/.pi/agent/extensions/docwerk-comments.ts`, `DOCWERK_PI_BRIDGE_DIR`).
- IPC channels: keep generic `agentLinkStatus/Connect/Disconnect/Send`.
- `src/renderer/editor/agentLinkSession.ts`, `agentLinkCard.ts`, `icons.ts`,
  `agentPanel.ts`: copy from fork; panel title/doc wording becomes document,
  fields unchanged ("paste an OpenCode link or ses_… id, or a Pi session
  id, name or file").

### Comments

- `src/shared/comments.ts`: copy DeckWerk comment-thread logic; block targets.
- `src/renderer/editor/comments.ts`: adapt popover to a block (and its
  caption) instead of slide/element:
  - openFromBlock(blockId, anchor), threads list, compose, reply/resolve/edit/delete.
  - "Send to agent" button icon + label, primary accent — reuse exact CSS.
  - when no session connected: note + open agent panel + focus session field
    (same behavior as fork; draft preserved).
- `src/renderer/editor/agentContext.ts`: `buildAgentAnnotation({ doc, docDir,
  blocks, blockId, thread, comment })` deriving section number/title from
  preceding headings, excerpt from block (text/caption/figure description).
- Inline range comments later: add `range: { quote, prefix, suffix }` anchor
  and re-anchor on edit.

### UI

- No changes to the Agent panel/card/icons UX we built: robot toolbar icon
  with tooltip and active border highlight, panel close X, icon Connect /
  Disconnect, icon Copy, "Send to agent" icon+label button.
- The panel copy ("Open your agent here:") becomes document folder wording.

---

## 8. Agent authoring CLI (`doc-agent`)

`src/cli/docAgentCli.ts` ported from `src/cli/agentCli.ts`; `bin/doc-agent`,
`scripts/doc-agent.mts`; `docs/doc-brief.md` becomes `AGENTS.md` template via
`agentGuide.ts`.

Commands (v1):

| Command | Purpose |
| --- | --- |
| `doc-agent context [doc]` | Outline (sections, figures, labels), active block/selection, word count. |
| `doc-agent inspect [doc] --html [--section <headingId|blockId>]` | Export a scoped authoring HTML page for a range of blocks. |
| `doc-agent new [doc]` | Blank add-only authoring page. |
| `doc-agent apply [doc] --html <file>` | Compile authoring HTML → blocks and apply as one labelled change. |
| `doc-agent validate [doc]` | Schema errors, unresolved refs, overflow warnings, duplicate labels. |
| `doc-agent render [doc] --html\|--pdf [--output dir]` | Static render/PDF for review. |
| `doc-agent comments [doc] [--unresolved] [--reply id --add text] [--resolve id]` | Same comment workflow as `slide-agent`. |
| `doc-agent figure inspect <blockId> --html` / `apply` | (Phase 5b) author a figure canvas via HTML. |

Authoring HTML grammar (`src/shared/docHtml.ts`, `docMeasure.ts`):

```html
<main data-doc-scope="blk_1,blk_2,...">
  <h2 id="blk_3">Methods</h2>
  <p id="blk_4">We measure <a data-ref="fig:phase">the phase response</a> …</p>
  <ul><li>…</li></ul>
  <pre><code data-language="ts">…</code></pre>
  <figure id="blk_5" data-label="fig:phase">
    <!-- figure canvas elements authored like DeckWerk positions/semantic HTML -->
    <figcaption>Figure: Phase response …</figcaption>
  </figure>
  <table>…</table>
  <div data-math="…">…</div>
</main>
```

- Scoped edits: sections/blocks in the exported page govern those block ids;
  edited blocks replace, new elements insert, removed blocks delete — same
  semantics as DeckWerk's `htmlSyncOperations`, implemented in `docHtml.ts`.
- Prose blocks compile without browser measurement (HTML → sanitized inline
  HTML); figures use the measured browser compiler (same pipeline as
  DeckWerk's `htmlMeasure.ts`/`htmlSlides.ts`).
- `edit/` watcher: saving an authoring page applies live through the editor
  renderer (as DeckWerk's `onHtmlEdit`/AgentBridge does).
- `AGENTS.md` generated with the document brief (`docs/doc-brief.md`): loop
  steps, block semantics, refs, figure authoring, comments.

---

## 9. Main process, IPC, files

| DeckWerk module | DocWerk module / action |
| --- | --- |
| `src/shared/deck.ts` | `src/shared/doc.ts` (new schema; extract reusable element schemas to `elements.ts`) |
| `src/shared/deckDiff.ts`, `comments.ts` | `docDiff.ts`; port `comments.ts` block-targeted |
| `src/shared/htmlSlides.ts`, `htmlMeasure.ts` | `docHtml.ts` + `htmlMeasure.ts` adapted (figure canvas measurement kept) |
| `src/shared/agentLink.ts`, `src/main/agentLinkClient.ts`, `piBridge.ts` | renamed DocWerk paths/labels; keep logic |
| `src/main/deckStore.ts`, `deckWindows.ts` | `docStore.ts`, `docWindows.ts`: load/save `doc.json`, `theme.css`, `assets/`, `edit/`, watcher |
| `src/main/agentRuntime.ts` | `docAgentRuntime.ts` (publish context, file inbox) |
| `src/main/agentGuide.ts` | ported; writes `AGENTS.md` from `docs/doc-brief.md` |
| `src/main/exportDeck.ts`, `exportPlayer.ts`, print/PDF paths | new `exportDocument.ts` (HTML bundle, print HTML, PDF) |
| `src/main/index.ts` | rewrite IPC wiring: doc open/new/save, theme, doc state, agent link, export, export/import |
| `src/preload/index.ts`, `src/shared/ipc.ts` | rename channels (`doc:*`, `theme:*`, `agentLink:*`, `export:*`) |
| `src/renderer/editor/main.ts` | DocWerk editor shell (outline, flow, inspector, toolbar) |
| `src/renderer/editor/store.ts` | adapted `EditorStore` with doc ops/undo/save |
| `src/renderer/editor/canvas.ts` + player render | extract `src/renderer/figure/` + `src/renderer/elements/` (canvas subset) |
| `src/renderer/editor/comments.ts`, agent files, `icons.ts` | ported, block anchors |
| `src/renderer/editor/agentPanel.ts`, `agentLinkCard.ts` | ported with doc wording |
| `src/renderer/player/` (player/present) | mostly deleted; keep render primitives factored into `elements/` and print/export styles |
| `src/server/*` collab | deferred; reuse ideas later |
| `decks`, `manual`, `site`, release packaging | adapt later; keep README/manual for docs |

IPC surface (v1):

- `doc:new`, `doc:open`, `doc:openPath`, `doc:get`, `doc:save`, `doc:state`,
  `doc:reload`, `doc:assetUrl`, `doc:importAsset`.
- `theme:get`, `theme:save` (live watcher).
- `agentLink:status|connect|disconnect|send` (from fork).
- `export:html`, `export:pdf`, `print:open`.
- `agent:*` authoring file inbox if `edit/` is applied in renderer (port).

---

## 10. Export and print

1. **Standalone HTML export** (`exportDocumentHtml(doc, themeCss, assetsDir)`):
   one self-contained HTML page (inlined theme CSS; assets either copied
   beside `index.html` or optionally inlined as data URLs), semantic markup
   from the same renderers, resolved references/numbering/TOC. This is the
   canonical "what you see is what you get" artifact for sharing.
2. **PDF export** (`exportDocumentPdf`):
   - build print HTML with `@page { size: …; margin: … }`;
   - hidden `BrowserWindow.loadURL`/`loadFile`, then `webContents.printToPDF`
     with `printBackground: true`, page size, margins, displayed header/footer
     (`displayHeaderFooter`, footer template with page number / total, title);
   - CSS rules on blocks: `figure { break-inside: avoid }`, headings
     `break-after: avoid`, table `thead { display: table-header-group }`,
     `.callout` keep-together; allow explicit page breaks later;
   - embedded images via data URLs/file paths; fonts as theme defines.
3. **Print preview**: "Print…" opens print HTML in a window/pane; browser print
   as fallback.
4. **Phase 6+ exact pagination**: measured paginator or Paged.js for
   TOC page numbers, per-page footnotes, page-aware figure placement; keep
   the export API stable and swap backend.
5. **PNG render**: `doc-agent render` / export previews; reuse DeckWerk's
   hidden Electron capture pipeline.

Acceptance for v1 export: a sample report with headings, TOC (links),
figure/caption, table, code, math and references exports to a standalone HTML
file that opens without DocWerk and to a multi-page PDF with page numbers,
without clipped figures or split captions.

---

## 11. Implementation phases

Effort estimates are rough for one developer.

### Phase 0 — Bootstrap the DocWerk repo (0.5–1 day)

- [ ] Start branch `docwerk` from fork `opencode-send-comment` (done here).
- [ ] Rename package/app metadata and user-facing names; add `docwerk` paths.
- [ ] Delete or quarantine slide-only build targets (presenter, audience,
      trim, raster, export player) so the build stays green.
- [ ] Add `docs/implementation-plan.md`; run `npm ci`, `npm run typecheck`,
      baseline unit tests.
- **Done when:** `npm run dev` opens an (empty) DocWerk shell; typecheck and
  existing agent-link/Pi tests pass.

### Phase 1 — Document model + read-only flow renderer (2–4 days)

- [ ] `src/shared/doc.ts` schema (`Doc`, blocks, figure elements subset),
      `parseDoc`, `emptyDoc`, serialize/canonical JSON; fixture document.
- [ ] `docStore.ts` load/save/watch; open a folder; theme.css loading.
- [ ] Static block renderer + page column CSS; TOC/ref/numbering resolver
      (`src/shared/docRefs.ts`) with tests.
- [ ] Minimal CLI/fixture render script producing HTML/PNG of the sample doc
      (reuses hidden Electron/puppeteer-like capture).
- **Done when:** sample `demo-doc/` opens read-only and renders headings,
  paragraphs, lists, code, math, table, figure (static image element initially),
  caption, TOC, resolved reference.

### Phase 2 — Editor shell + prose editing (5–8 days)

- [ ] ProseMirror spike (1–2 days): schema, load/save bridge, contenteditable
      block editing, lists, code, tables; decision check vs DeckWerk editor.
- [ ] `EditorStore` with doc ops, undo/redo, dirty/save queue, external file
      reload; ProseMirror selection ↔ block selection; comment markers hooks.
- [ ] App shell: toolbar (brand, File, Insert menu, Export, Agent robot),
      outline panel, inspector (document/page/block), status bar.
- [ ] Block affordances: insert after, drag/reorder, delete, duplicate, block
      menu; math/code/table node views; theme.css editor/theme panel? (at
      minimum theme reload).
- **Done when:** create a new document from scratch; write headings,
      paragraphs, lists, quote, code, math, table; reorder blocks; undo/redo;
      save, close, reopen identical; `doc.json` validates.

### Phase 3 — Figures and diagrams (5–8 days)

- [ ] Extract `src/renderer/elements/` renderers (text, shape/path, image,
      code, web) from DeckWerk player; unit/render checks.
- [ ] `figure` block node view + `FigureCanvas`: selection, drag, resize,
      rotate, shape insert, line/arrow, text edit, image insert/paste, delete,
      z-order, copy/paste; text/shape inspector.
- [ ] Figure mode enter/exit, caption/label editing, autosize/aspect, scaled
      rendering in flow, print/export rendering of figures.
- [ ] Figure fixture (like the demo deck's phase-response plot) as native
      vector block.
- **Done when:** insert a figure, build a diagram with boxes, arrows, text and
  an image, caption it, save/reload, export HTML/PDF correctly; figure
  editing does not disturb prose layout.

### Phase 4 — Comments + Send to agent (2–3 days)

- [ ] Port `comments.ts` popover logic to block targets; block gutter bubbles,
      highlights, comment list; resolve/reopen/reply/edit/delete.
- [ ] Port `agentLink.ts`/`agentContext.ts` (doc/section/block prompt), IPC,
      `agentLinkSession`, `agentLinkCard`, `agentPanel`, `icons`.
- [ ] Rename Pi bridge paths; update tests `agentLink*`, `piBridge`,
      `piExtension`, desktop E2E to `docAgentDesktopBrowser`.
- [ ] Wire "Send to agent" button (icon + label, primary) in comment composer,
      disconnected flow → panel focus → connect → send; note states.
- **Done when:** fake OpenCode server E2E passes: right-click/block comment →
  Send to agent → connect (link/ID) → exact doc prompt arrives → comment saved;
  Pi extension tests pass and real Pi smoke works.

### Phase 5 — `doc-agent` authoring (4–6 days)

- [ ] `docs/doc-brief.md` + `agentGuide.ts`; `bin/doc-agent`,
      `scripts/doc-agent.mts`, `src/cli/` port.
- [ ] `context`, `inspect --html`, `new`, `apply`, `validate`, `comments`,
      `render`; scoped HTML compile (`docHtml.ts`) via electron measure;
      `edit/` watcher applies live (AgentBridge port).
- [ ] Figure authoring: inspect/apply figure canvas HTML (semantic HTML/CSS
      measurement as in DeckWerk) or at minimum import figure JSON/HTML;
      document clearly in brief.
- [ ] Validate: broken refs, unknown labels, overflow warnings for figures/text.
- **Done when:** `doc-agent new` → edit HTML → save in `edit/` updates open
  document; replacing/adding/removing blocks reports changes; an OpenCode/Pi
  session can add a section with a figure from the brief alone.

### Phase 6 — Export HTML/PDF + print (3–5 days)

- [ ] Standalone HTML writer (inlined theme, resolved TOC/refs, figures/KaTeX/
      Shiki) and asset copying; open-in-browser.
- [ ] PDF via `printToPDF` with page size/margins, page numbers/footer, CSS
      break rules; print preview; export dialog.
- [ ] Tests for PDF page count/no clipped captions/figure; compare PNG render.
- [ ] Optional: measured pagination/TOC page numbers/footnotes (stretch).
- **Done when:** demo report exports HTML/PDF matching the editor; Export
      buttons are icons with tooltips per the UX conventions.

### Phase 7 — Hardening and next features (ongoing)

- [ ] Performance for 100+ block documents; large images; incremental
      re-render; keyboard map.
- [ ] Inline range comments (quote anchoring).
- [ ] Collab server port (block CRDT/ops), if wanted.
- [ ] Citations/bibliography (CSL), footnotes, smart connectors, DOCX/Markdown
      export, multi-doc tabs, packaging/release scripts, website/docs.

---

## 12. Testing strategy

- **Unit (vitest, `test/*.test.ts`):** doc schema parse/defaults/validation;
  numbering + reference resolution; docDiff ops round-trip and comment
  isolation; HTML authoring compile (`docHtml`); prompt formatter doc context;
  target parsing; Pi bridge/extension (port existing tests); export HTML
  snapshots; TOC generation.
- **jsdom UI tests:** block components, comment popover flow (`agentLinkComments`
  port), AgentLinkCard, AgentPanel icons/tooltips, editor store undo/redo.
- **Desktop Electron E2E** (`test/support/desktopEditorSession.ts` adapted):
  launch DocWerk on a fixture doc; type/edit prose; insert figure + shapes;
  add comment on a paragraph/caption; Send to agent with fake OpenCode server;
  export PDF and assert file exists/pages.
- **Visual/render:** fixture doc rendered to PNG/HTML/PDF; contact sheet/snapshots
  review; check no overflow/clipping.
- **Agent smoke:** run real `doc-agent` commands from a temp dir; real Pi RPC
  extension load check (used already in fork: registry write, inbox consume);
  real OpenCode fake/real session smoke.
- **Regression:** keep the fork's send-to-agent tests passing through port.

---

## 13. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Prose editing (selection, IME, paste, tables) eats the schedule | ProseMirror first; 1–2 day spike before Phase 2 continues; defer inline comments/citations. |
| Flow layout vs DeckWerk canvas coupling | Isolate reused render/element code under `src/renderer/elements/`; fake a minimal `FigureCanvas` API early. |
| PDF layout quality (page breaks, TOC page numbers, footnotes) | v1 uses Chromium print CSS + page-number footer; schedule measured paginator only after export API stable. |
| Feature creep (docs tools are endless) | Lock v1 table (Section 1); reject citations/DOCX/collab to Phase 7. |
| Breaking the working send-to-agent stack during rename | Port files mechanically, keep tests alongside, run them every phase; keep Pi paths distinct from DeckWerk (`docwerk-*`, `~/.docwerk`). |
| Large-document performance | Block-level render/measure, incremental updates, virtualization later; benchmark fixture at 150 blocks. |
| Agent figure authoring complexity | Ship prose HTML authoring first; figure HTML inspect/apply second; allow figure edits via UI meanwhile; document JSON fallback only for advanced agents. |
| Divergence from DeckWerk upstream | Separate repo; copy don't depend; cherry-pick bug fixes manually when relevant. |

---

## 14. Open questions to settle before/inside Phase 2

1. ProseMirror vs adapting DeckWerk's contenteditable: run the spike, pick one.
2. TOC/footnote page numbers: accept link-only TOC in v1 PDF? (Suggested yes.)
3. Do figures need `wide`/full-bleed widths in v1, or column width only?
4. Keep video/audio blocks available in figures later, or permanently drop?
5. Bibliography/citations scope (CSL JSON + BibTeX) for Phase 7?
6. Name of the authoring CLI: `doc-agent` (suggested) vs `docwerk-agent`.
7. Repo remote: create `matheusgadelha/docwerk` on GitHub and set origin/tracking.

---

## 15. Immediate next steps (Phase 0 checklist)

- [x] Clone fork branch `opencode-send-comment` into `~/Projects/docwerk`,
      branch `docwerk`.
- [x] Write this plan (`docs/implementation-plan.md`).
- [ ] Rename package/app identity; remove slide-only build entry points.
- [ ] Create `demo-doc` fixture (target report: title, authors, 3 sections,
      TOC block, figure with caption/label, cross-ref, table, code, math).
- [ ] Run the ProseMirror spike and lock the editing decision.
