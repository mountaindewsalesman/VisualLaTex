# Visual LaTeX

A web-based, real-time **visual LaTeX editor**. There is no split screen between code and output: you edit the typeset page directly, like a word processor, and get real LaTeX out.

## Features

- **Equations as you type.** Press `$` to open an inline equation and `$` again to leave it; `$$` on an empty line makes a display equation. Inside math (powered by [MathLive](https://mathlive.io)), you work like on a graphing calculator: `/` builds a fraction, `^`/`_` make super/subscripts, arrow keys and Tab move between slots, and commands like `\log`, `\int`, `\alpha`, `\infinity` or `\RR` become the right symbol. Up and down go to whatever is visually above or below the caret (sum limits, fraction parts, exponents, matrix rows), brackets close themselves as on Desmos, and the `\` command list is a compact menu. Arrow keys and Backspace walk in and out of equations.
- **Word-processor formatting.** Paragraph styles (Title, Section, Subsection, …), LaTeX text sizes (`\tiny` … `\Huge`), bold, italic, underline, strikethrough, typewriter, colour, links, alignment, lists, quotes, code blocks, tables, and horizontal rules. Markdown shortcuts work (`# `, `- `, `1. `, `**bold**`, `---`), and `/` opens a block menu.
- **Images.** Drag and drop or paste images. Drag to move them, drag a corner to scale them (stored as a fraction of `\linewidth`), align them left, centre or right, and add a caption to make a numbered figure.
- **Real pages.** The document is laid out on Letter or A4 sheets with 1in margins in Computer Modern type, with section, equation and figure numbering, so it looks like the compiled PDF. Content flows across pages automatically, and `Ctrl/Cmd+Enter` starts a new page (`\newpage`).
- **Copy and paste math anywhere.** Select inside an equation and copy; paste into another equation, or into text, where it arrives as `$…$`. Text selections that contain equations copy as LaTeX, and pasted text with `$…$`, `\[…\]` or `equation`/`align` environments becomes live equations.
- **Projects with several files.** Each project is a folder like an Overleaf project: `main.tex`, sub-files pulled in with `\input{…}` (shown as a block you can open), images, `.bib` and other files, in folders. The file panel (left) creates, uploads, renames, duplicates, moves (drag) and deletes files; drag an image from it onto the page to insert it. Plain-text files open in a text editor.
- **Library with folders and search.** The library (top-left menu, `Ctrl/Cmd+O`) holds every project in nested folders. Search covers names and contents. Projects can be renamed, duplicated, moved between folders (menu or drag) and deleted, and you can download a project, a folder or the whole library as one `.zip`.
- **LaTeX in and out.** **Save to disk** writes a project as a standard LaTeX `.zip` (Overleaf-compatible), the current file as `.tex`, or a `.vlx` backup; **Export** makes a PDF (from the print dialog, so it can also print) or opens the project in Overleaf. The PDF matches what the editor shows, which is close to LaTeX's output but not identical; Export to Overleaf compiles it with real LaTeX. Import `.tex` files, `.vlx` backups, library zips, or any LaTeX project `.zip` (e.g. an Overleaf download). Its main file, sub-files, images, preamble and `\newcommand` macros are picked up. The **Visual / Source** switch shows and edits the code behind the current file.
- **Works with real LaTeX projects and packages.** Unknown environments (theorems, proofs, boxes from any package) stay editable blocks that export as written. Drawings and code-like LaTeX (TikZ, algorithms, `\tableofcontents`, bibliographies) are kept verbatim as coloured code you can edit. `\cite`, `\ref`, `\label`, siunitx units and your own `\newcommand` macros are kept exactly and rendered inline. Common math packages (physics, mathtools, bm, siunitx, braket) render in equations, and needed `\usepackage`/`\newtheorem` lines are added on export. `\chapter`, `\section*`, `\subfile`, `% !TEX root`, nested main files and stand-alone sub-files round-trip; paths are written relative to the main file.
- **Spacing and document look.** `\vspace`, `\bigskip`, `\vfill` and `\\[2em]` show as real space; drag its lower edge or click its label to change it (or type `/vertical space`). Titles and headings follow the document class and heading packages: amsart's capitalised title and small-caps sections, revtex/IEEE "I. INTRODUCTION", acmart, `titlesec`, `sectsty` and `\renewcommand\thesection`. `\textsc` and `\MakeUppercase` are toolbar buttons.
- **Any file in the project.** Each `.tex` file can be edited visually or as source (Visual / Source switch). PDFs open in a page viewer and render as figures; images, video and audio preview; text files open in a syntax-coloured editor. Pasted or dropped images always become project files.
- **Dark mode, spell check, code colouring.** Light, dark or system theme for the app (pages stay white like paper). An English spell checker runs in a worker, ignores equations, code and LaTeX commands, and offers suggestions on right-click; words can be added to the document's own dictionary or to yours. Settings are split into this document and all documents. Code blocks and the LaTeX source view are syntax-coloured.
- **Live shared editing.** **Share** starts a session and gives an edit link and a view-only link (either can be renewed to revoke it). People who open a link pick a name and edit with you in real time, with coloured cursors and selections. The host's browser keeps the project; guests keep nothing on their device and can download a copy. The host sees who is in, can make someone a viewer or an editor, ban a name, or hand the session to another person, who then keeps the project (it is removed from the old host's device; closing the tab while others are connected asks first, and **End session** offers to hand over instead). Browsers connect directly to each other (WebRTC); only the first contact goes through a PeerJS signalling server (`0.peerjs.com` unless `VITE_PEER_SERVER` is set at build time). Some networks block direct connections.
- **Local storage.** Everything autosaves to the browser's IndexedDB. Nothing leaves your machine unless you download, export or share it.

## Use it

Visual LaTeX runs entirely in your browser: there is no server, and documents are stored in the browser itself.
It deploys as a static site to GitHub Pages: under **Settings → Pages**, set **Source** to **GitHub Actions**. Every push then builds, tests and publishes it to `https://<user>.github.io/<repo>/`.

## Development

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # LaTeX export/import round-trip tests
npm run build    # static site in dist/ (relative paths, host anywhere)
```

### Layout

| File | Purpose |
| --- | --- |
| `src/main.ts` | Editor setup, toolbar, views, saving, import/export UI |
| `src/project.ts` | Project model (files, assets, folders), zip ↔ project conversion |
| `src/library.ts` | Library drawer: folders, search, import, download-all |
| `src/files.ts` | Per-project file panel |
| `src/include.ts` | `\input{…}` block |
| `src/menu.ts` | Context menus and inline rename |
| `src/math.ts` | Inline and display math nodes (MathLive), plus the `$` and arrow-key glue |
| `src/pages.ts` | Page breaks and the pagination engine that places blocks on sheets |
| `src/figure.ts` | Image node: drop/paste, move, resize, align, caption |
| `src/slash.ts` | `/` block menu |
| `src/latex-export.ts` | Document → LaTeX |
| `src/latex-import.ts` | LaTeX → document (best-effort parser for common LaTeX) |
| `src/storage.ts` | IndexedDB store for projects, assets and folders |
| `src/collab/` | Shared editing: wire protocol and host rules, PeerJS transport, Yjs mirror of a project, host/guest sessions, Share UI |

Built with [Tiptap](https://tiptap.dev)/ProseMirror and MathLive. The KaTeX fonts in `public/fonts` (SIL OFL) give the page its Computer Modern look.

### Known limitations

- Pagination moves whole blocks. A single paragraph taller than a page is not split across pages.
- The importer handles the common subset of LaTeX (sectioning, text formatting, math environments, lists, tables, figures, alignment). Custom macros and unusual packages are reduced to their text.
