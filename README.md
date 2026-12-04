# Visual LaTeX

A web-based, real-time **visual LaTeX editor**. There is no split screen between code and output: you edit the typeset page directly, like a word processor, and get real LaTeX out.

## Features

- **Equations as you type.** Press `$` to open an inline equation and `$` again to leave it; `$$` on an empty line makes a display equation. Inside math (powered by [MathLive](https://mathlive.io)), you work like on a graphing calculator: `/` builds a fraction, `^`/`_` make super/subscripts, arrow keys and Tab move between slots, and commands like `\log`, `\int`, `\alpha`, `\infinity` or `\RR` become the right symbol. Arrow keys and Backspace walk in and out of equations.
- **Word-processor formatting.** Paragraph styles (Title, Section, Subsection, …), LaTeX text sizes (`\tiny` … `\Huge`), bold, italic, underline, strikethrough, typewriter, colour, links, alignment, lists, quotes, code blocks, tables, and horizontal rules. Markdown shortcuts work (`# `, `- `, `1. `, `**bold**`, `---`), and `/` opens a block menu.
- **Images.** Drag and drop or paste images. Drag to move them, drag a corner to scale them (stored as a fraction of `\linewidth`), align them left, centre or right, and add a caption to make a numbered figure.
- **Real pages.** The document is laid out on Letter or A4 sheets with 1in margins in Computer Modern type, with section, equation and figure numbering, so it looks like the compiled PDF. Content flows across pages automatically, and `Ctrl/Cmd+Enter` starts a new page (`\newpage`).
- **LaTeX in and out.** Download `.tex`, a `.zip` with `main.tex` plus `images/`, or a native `.vlx` file, print or save as PDF, or open the document in Overleaf. You can open `.tex`, `.zip` and `.vlx` files (or drop them on the page). The **LaTeX source** view shows the generated code and lets you edit it and apply the changes.
- **Local documents.** Every document autosaves to the browser's IndexedDB. Use the document list (top-left menu) to switch, create or delete documents. Nothing leaves your machine unless you download or export it.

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
| `src/main.ts` | Editor setup, toolbar, documents, import/export UI |
| `src/math.ts` | Inline and display math nodes (MathLive), plus the `$` and arrow-key glue |
| `src/pages.ts` | Page breaks and the pagination engine that places blocks on sheets |
| `src/figure.ts` | Image node: drop/paste, move, resize, align, caption |
| `src/slash.ts` | `/` block menu |
| `src/latex-export.ts` | Document → LaTeX |
| `src/latex-import.ts` | LaTeX → document (best-effort parser for common LaTeX) |
| `src/storage.ts` | IndexedDB document store |

Built with [Tiptap](https://tiptap.dev)/ProseMirror and MathLive. The KaTeX fonts in `public/fonts` (SIL OFL) give the page its Computer Modern look.

### Known limitations

- Pagination moves whole blocks. A single paragraph taller than a page is not split across pages.
- The importer handles the common subset of LaTeX (sectioning, text formatting, math environments, lists, tables, figures, alignment). Custom macros and unusual packages are reduced to their text.
