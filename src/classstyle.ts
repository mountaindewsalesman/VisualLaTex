import { theoremCounterCss } from './envs'
import { parseLength } from './vspace'
import { PX, STD_SIZE, TOPSEP, above, below, planAbstract, planHeading, planHeadingAfterHeading, planChapter, planRunIn, planTitle } from './sectioning'
import { listCss } from './lists'

/*
 * How the document class and heading packages style titles and headings, so
 * the page looks like the compiled PDF: amsart's capitalised title and
 * small-caps sections, revtex's "I. INTRODUCTION", titlesec/sectsty formats,
 * \renewcommand\thesection{\Roman{section}} and so on. Produces CSS for #pages.
 */

interface Look {
  upper?: boolean
  sc?: boolean
  weight?: number
  italic?: boolean
  align?: 'left' | 'center' | 'right'
  size?: string
  sans?: boolean
  color?: string
}

type Part = 'title' | 'author' | 'section' | 'subsection' | 'subsubsection' | 'chapter'
type Profile = Partial<Record<Part, Look>> & {
  numbers?: Partial<Record<'section' | 'subsection' | 'subsubsection', string>>
  /** subsections numbered on their own ("A.") rather than "1.2", as revtex and IEEEtran do */
  separate?: boolean
}

/** CSS counter() styles for \arabic, \Roman… */
const COUNTER_STYLE: Record<string, string> = { arabic: 'decimal', Roman: 'upper-roman', roman: 'lower-roman', Alph: 'upper-alpha', alph: 'lower-alpha' }

const CLASSES: Record<string, Profile> = {
  amsart: {
    title: { upper: true, weight: 700, size: '1em' },
    author: { upper: true, size: '0.84em' },
    section: { sc: true, weight: 400, align: 'center', size: '1em' },
    subsection: { weight: 700, size: '1em' },
    subsubsection: { italic: true, weight: 400, size: '1em' },
  },
  revtex: {
    title: { weight: 700, size: '1.2em' },
    section: { upper: true, weight: 700, align: 'center', size: '0.9em' },
    subsection: { weight: 700, align: 'center', size: '0.9em' },
    subsubsection: { italic: true, weight: 700, align: 'center', size: '0.9em' },
    numbers: { section: 'Roman', subsection: 'Alph', subsubsection: 'arabic' },
    separate: true,
  },
  IEEEtran: {
    title: { weight: 400, size: '2em' },
    section: { sc: true, weight: 400, align: 'center', size: '1em' },
    subsection: { italic: true, weight: 400, size: '1em' },
    subsubsection: { italic: true, weight: 400, size: '1em' },
    numbers: { section: 'Roman', subsection: 'Alph', subsubsection: 'arabic' },
    separate: true,
  },
  acmart: {
    title: { weight: 700, sans: true, size: '1.6em', align: 'left' },
    section: { upper: true, weight: 700, sans: true, size: '1em' },
    subsection: { weight: 700, sans: true, size: '1em' },
    subsubsection: { italic: true, weight: 400, sans: true, size: '1em' },
  },
  sigconf: {},
}
CLASSES.amsproc = CLASSES.amsart
CLASSES.amsbook = { ...CLASSES.amsart, chapter: { upper: true, weight: 700, align: 'center' } }
CLASSES.revtex4 = CLASSES['revtex4-1'] = CLASSES['revtex4-2'] = CLASSES.revtex
CLASSES.IEEEconf = CLASSES.IEEEtran

const SIZES: Record<string, string> = { tiny: '0.5em', scriptsize: '0.7em', footnotesize: '0.8em', small: '0.9em', normalsize: '1em', large: '1.2em', Large: '1.44em', LARGE: '1.728em', huge: '2.074em', Huge: '2.488em' }

/** Read a titlesec / sectsty format such as {\normalfont\Large\bfseries\MakeUppercase}. */
export function lookFromFormat(fmt: string): Look {
  const l: Look = {}
  for (const m of fmt.matchAll(/\\([a-zA-Z]+)\*?(?:\{([^{}]*)\})?/g)) {
    const [, cmd, arg] = m
    if (cmd === 'MakeUppercase' || cmd === 'uppercase' || cmd === 'MakeTextUppercase') l.upper = true
    else if (cmd === 'scshape' || cmd === 'textsc') l.sc = true
    else if (cmd === 'bfseries' || cmd === 'textbf') l.weight = 700
    else if (cmd === 'mdseries' || cmd === 'normalfont') {
      l.weight = 400
      if (cmd === 'normalfont') l.italic = false
    } else if (cmd === 'itshape' || cmd === 'slshape' || cmd === 'textit') l.italic = true
    else if (cmd === 'upshape') l.italic = false
    else if (cmd === 'centering' || cmd === 'center' || cmd === 'filcenter') l.align = 'center'
    else if (cmd === 'raggedleft' || cmd === 'filleft') l.align = 'right'
    else if (cmd === 'raggedright' || cmd === 'filright') l.align = 'left'
    else if (cmd === 'sffamily' || cmd === 'textsf') l.sans = true
    else if (cmd === 'rmfamily') l.sans = false
    else if (cmd === 'color' && arg) l.color = arg
    else if (cmd in SIZES) l.size = SIZES[cmd]
  }
  return l
}

/** Arguments of every occurrence of \name in the preamble, as raw strings. */
function args(src: string, name: string, count: number): string[][] {
  const out: string[][] = []
  const re = new RegExp(`\\\\${name.replace('*', '\\*')}(?![a-zA-Z*])`, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length
    const got: string[] = []
    while (got.length < count) {
      while (/\s/.test(src[i] ?? '')) i++
      if (src[i] === '[') {
        const e = src.indexOf(']', i)
        if (e < 0) break
        i = e + 1
        continue
      }
      if (src[i] !== '{') {
        // \renewcommand\thesection{…}: a bare control word as the argument
        const w = /^\\[a-zA-Z]+/.exec(src.slice(i))
        if (!w) break
        got.push(w[0])
        i += w[0].length
        continue
      }
      let d = 0
      let j = i
      for (; j < src.length; j++) {
        if (src[j] === '\\') j++
        else if (src[j] === '{') d++
        else if (src[j] === '}' && --d === 0) break
      }
      got.push(src.slice(i + 1, j))
      i = j + 1
    }
    out.push(got)
  }
  return out
}

export function profileFromPreamble(preamble: string): Profile {
  const src = preamble.replace(/(^|[^\\])%.*$/gm, '$1')
  const cls = /\\documentclass(?:\[[^\]]*\])?\{([^}]*)\}/.exec(src)?.[1]?.trim() ?? 'article'
  const base = CLASSES[cls] ?? {}
  const p: Profile = { ...base, numbers: { ...(base.numbers ?? {}) } }
  // acmart's "manuscript" etc. keep the same look; IEEE journal sections are the same
  const merge = (part: Part, l: Look) => (p[part] = { ...(p[part] ?? {}), ...l })
  const parts: Part[] = ['chapter', 'section', 'subsection', 'subsubsection']
  // titlesec
  for (const part of parts) {
    for (const a of args(src, `titleformat*`, 2)) if (a[0]?.trim() === `\\${part}`) merge(part, lookFromFormat(a[1] ?? ''))
    for (const a of args(src, 'titleformat', 2)) if (a[0]?.trim() === `\\${part}`) merge(part, lookFromFormat(a[1] ?? ''))
  }
  // titlesec \titleformat{\section}{…}{\thesection}{…}{\MakeUppercase} — case in the before-code
  for (const a of args(src, 'titleformat', 5)) {
    const part = a[0]?.trim().slice(1) as Part
    if (parts.includes(part) && /\\(MakeUppercase|uppercase)/.test(a[4] ?? '')) merge(part, { upper: true })
  }
  // sectsty
  for (const [cmd, part] of [['chapterfont', 'chapter'], ['sectionfont', 'section'], ['subsectionfont', 'subsection'], ['subsubsectionfont', 'subsubsection']] as const)
    for (const a of args(src, cmd, 1)) merge(part, lookFromFormat(a[0] ?? ''))
  for (const a of args(src, 'allsectionsfont', 1)) for (const part of parts) merge(part, lookFromFormat(a[0] ?? ''))
  // \renewcommand{\thesection}{\Roman{section}}
  for (const a of args(src, 'renewcommand', 2)) {
    const m = /^\\the(section|subsection|subsubsection)$/.exec(a[0]?.trim() ?? '')
    const style = /\\(arabic|Roman|roman|Alph|alph)\{/.exec(a[1] ?? '')
    if (m && style) p.numbers![m[1] as 'section'] = style[1]
  }
  return p
}

/**
 * The Latin Modern design TeX uses for text at `pt` (OT1 cmr: cmr5-cmr10 at their sizes, cmr10 at
 * 10.95pt, cmr12 at 12 and 14.4pt, cmr17 above). Bold and italic follow inside each family.
 */
export function lmDesign(pt: number): number {
  return pt < 5.5 ? 5 : pt < 6.5 ? 6 : pt < 7.5 ? 7 : pt < 8.5 ? 8 : pt < 9.5 ? 9 : pt < 11.5 ? 10 : pt < 15.5 ? 12 : 17
}
export const lmFont = (pt: number) => `font-family: 'LM${lmDesign(pt)}', 'CMU', serif`

function lookCss(l: Look | undefined): string {
  if (!l) return ''
  const r: string[] = []
  if (l.upper) r.push('text-transform: uppercase')
  // TeX's small caps are their own design (cmcsc10), not shrunken capitals
  if (l.sc) r.push(l.weight && Number(l.weight) >= 600 ? 'font-variant: small-caps' : "font-family: 'LM Caps', 'CMU', serif; font-variant: normal")
  if (l.weight) r.push(`font-weight: ${l.weight}`)
  if (l.italic !== undefined) r.push(`font-style: ${l.italic ? 'italic' : 'normal'}`)
  if (l.align) r.push(`text-align: ${l.align}`)
  if (l.size) r.push(`font-size: ${l.size}`)
  if (l.sans) r.push('font-family: var(--sans-doc, "Helvetica Neue", Arial, sans-serif)')
  if (l.color) r.push(`color: ${/^[a-zA-Z]+$/.test(l.color) ? l.color : 'inherit'}`)
  return r.join('; ')
}

/** CSS for #pages reflecting the document class and heading packages. */
export function classStyleCss(preamble: string): string {
  const p = profileFromPreamble(preamble)
  const S = '#pages .ProseMirror'
  const rules: string[] = []
  const add = (sel: string, l: Look | undefined) => {
    const css = lookCss(l)
    if (css) rules.push(`${sel} { ${css}; }`)
  }
  add(`${S} .doc-title`, p.title)
  // \maketitle's author line: the centered paragraph right after the title
  add(`${S} p[data-role="author"]`, p.author)
  add(`${S} h1:not([data-cmd="chapter"]):not([data-cmd="part"])`, p.section)
  add(`${S} h1[data-cmd="chapter"]`, p.chapter)
  add(`${S} h2`, p.subsection)
  add(`${S} h3`, p.subsubsection)
  const n = p.numbers ?? {}
  const c = (k: 'section' | 'subsection' | 'subsubsection') => COUNTER_STYLE[n[k] ?? 'arabic'] ?? 'decimal'
  if (n.section || n.subsection || n.subsubsection) {
    // revtex / IEEE style: "I. Introduction", "A. Setup", "1. Detail"
    const roman = !!p.separate
    const sep = "'.'"
    rules.push(`#pages.numbered-sections .ProseMirror h1::before { content: counter(sec, ${c('section')})${(n.section ?? 'arabic') !== 'arabic' ? " '.'" : ''}; }`)
    rules.push(`#pages.numbered-sections .ProseMirror h2::before { content: ${roman ? `counter(subsec, ${c('subsection')}) '.'` : `counter(sec, ${c('section')}) ${sep} counter(subsec, ${c('subsection')})`}; }`)
    rules.push(`#pages.numbered-sections .ProseMirror h3::before { content: ${roman ? `counter(subsubsec, ${c('subsubsection')}) ')'` : `counter(sec, ${c('section')}) ${sep} counter(subsec, ${c('subsection')}) ${sep} counter(subsubsec, ${c('subsubsection')})`}; }`)
  }
  rules.push(theoremCounterCss(preamble))
  rules.push(bodyCss(preamble))
  rules.push(tableSizeCss(preamble))
  return rules.join('\n')
}

/** size10/11/12.clo: the size commands' font size and \\baselineskip (pt) */
const CLO_SIZES: Record<10 | 11 | 12, Record<string, [number, number]>> = {
  10: { tiny: [5, 6], scriptsize: [7, 8], footnotesize: [8, 9.5], small: [9, 11], normalsize: [10, 12], large: [12, 14], Large: [14.4, 18], LARGE: [17.28, 22], huge: [20.74, 25], Huge: [24.88, 30] },
  11: { tiny: [6, 7], scriptsize: [8, 9.5], footnotesize: [9, 11], small: [10, 12], normalsize: [10.95, 13.6], large: [12, 14], Large: [14.4, 18], LARGE: [17.28, 22], huge: [20.74, 25], Huge: [24.88, 30] },
  12: { tiny: [6, 7], scriptsize: [8, 9.5], footnotesize: [10, 12], small: [10.95, 13.6], normalsize: [12, 14.5], large: [14.4, 18], Large: [17.28, 22], LARGE: [20.74, 25], huge: [24.88, 30], Huge: [24.88, 30] },
}
/** the quad (\\fontdimen6, booktabs' em) of the cm font TeX sets text of `pt` in, in units of its size */
function cmQuad(pt: number): number {
  const d = lmDesign(pt)
  return ({ 5: 1.361133, 6: 1.222209, 7: 1.138894, 8: 1.062515, 9: 1.027771, 10: 1.000003, 12: 0.9791565, 17: 0.917237 } as Record<number, number>)[d] ?? 1
}

/**
 * A table's size (tables.ts: \\small… declared for the tabular) as LaTeX sets it: the size's font and \\baselineskip (so the
 * rows' struts, .7 and .3 \\baselineskip, follow), and its quad (--tq, for em in the tabular). \\tabcolsep, \\arrayrulewidth and
 * booktabs' rules and spaces are lengths, the same at every size. A float's caption is \\normalsize (\\@caption).
 */
export function tableSizeCss(preamble: string): string {
  const src = preamble.replace(/(^|[^\\])%.*$/gm, '$1')
  const cls = /\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/.exec(src)
  const n = Number(/(\d+)pt/.exec(cls?.[1] ?? '')?.[1] ?? 10)
  const z = CLO_SIZES[n >= 12 ? 12 : n === 11 ? 11 : 10]
  const body = z.normalsize[0]
  const S = '#pages .ProseMirror .tableWrapper'
  // a | in the column spec takes the rule's width with the array package (and the packages that load it), none without
  const arrayPkg = /\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*\b(array|tabularx|tabulary|colortbl|makecell|dcolumn|siunitx|arydshln|tabu)\b/.test(src)
  const r = [`${S} { --tq: ${cmQuad(body)};${arrayPkg ? ' --vrw: calc(0.4 * 96px / 72.27);' : ''} }`]
  for (const [cmd, [pt, B]] of Object.entries(z)) {
    if (cmd === 'normalsize') continue
    r.push(`${S}[data-size="${cmd}"] table { font-size: ${Math.round((pt / body) * 100000) / 100000}em; line-height: ${Math.round((B / pt) * 100000) / 100000}; ${lmFont(pt)}; --tq: ${cmQuad(pt)}; }`)
  }
  return r.join('\n')
}

let dateNote = false
/** amsart and friends print \date as an unnumbered footnote on the first page */
export const dateAsFootnote = () => dateNote

export function applyClassStyle(preamble: string) {
  dateNote = /\\documentclass(\[[^\]]*\])?\{ams(art|proc)\}/.test(preamble.replace(/(^|[^\\])%.*$/gm, '$1'))
  let el = document.getElementById('class-style')
  if (!el) {
    el = document.createElement('style')
    el.id = 'class-style'
    document.head.append(el)
  }
  el.textContent = classStyleCss(preamble)
}

/** the value of \setlength{\name}{…} or \name=… in the preamble */
function lengthSetting(src: string, name: string): string | null {
  const re = new RegExp(`\\\\setlength\\s*\\{?\\\\${name}\\}?\\s*\\{([^}]*)\\}|\\\\${name}\\s*=?\\s*(-?[\\d.]+\\s*[a-z]{2})`, 'g')
  let v: string | null = null
  for (const m of src.matchAll(re)) v = (m[1] ?? m[2]).trim()
  return v
}

/**
 * Paragraph layout as LaTeX sets it: indented paragraphs with no gap unless the
 * preamble uses parskip or sets \parindent / \parskip; line spacing of the font size;
 * display and list spacing of the class. Documents made here keep the app defaults.
 */
export function bodyCss(preamble: string): string {
  const src = preamble.replace(/(^|[^\\])%.*$/gm, '$1')
  if (!/\\documentclass/.test(src)) return ''
  const S = '#pages .ProseMirror'
  const cls = /\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/.exec(src)
  const size = Number(/(\d+)pt/.exec(cls?.[1] ?? '')?.[1] ?? 10)
  // LaTeX's 11pt option is a 10.95pt \\normalsize
  const bodyPt = size === 11 ? 10.95 : Math.min(size, 12)
  const fontPx = (bodyPt * 96) / 72.27
  const toCss = (v: string) => `${Math.round(parseLength(v, fontPx).px * 100) / 100}px`
  const parskipPkg = /\\usepackage(\[[^\]]*\])?\{[^}]*\bparskip\b[^}]*\}/.test(src)
  const amsClass = /^ams(art|proc|book)$/.test(cls?.[2]?.trim() ?? '')
  const indent = lengthSetting(src, 'parindent') ?? (parskipPkg ? '0pt' : amsClass ? '12pt' : size >= 12 ? '1.5em' : size === 11 ? '17pt' : '15pt')
  const skip = lengthSetting(src, 'parskip') ?? (parskipPkg ? '0.5\\baselineskip' : '0pt')
  const ams = /^ams(art|proc|book)$/.test(cls?.[2]?.trim() ?? '')
  // \parskip in pt (\baselineskip: 12/13/14pt in amsart, 12/13.6/14.5pt in the standard classes)
  const blPt = ams ? (size >= 12 ? 14 : size === 11 ? 13 : 12) : size >= 12 ? 14.5 : size === 11 ? 13.6 : 12
  const skipPt = skip.includes('baselineskip') ? (parseLength(skip, 1).px / 1.2) * blPt : parseLength(skip, fontPx).px / (96 / 72.27)
  // \\baselineskip: 12/13.6/14.5pt in the standard classes, 12/13/14pt in amsart
  const lh = ams ? (size >= 12 ? 14 / 12 : size === 11 ? 13 / 10.95 : 1.2) : size >= 12 ? 14.5 / 12 : size === 11 ? 13.6 / 10.95 : 1.2
  // amsthm unboxes a theorem head into the paragraph: its spaces and \\thm@headsep (5pt plus1pt minus1pt) stretch
  const amsthm = amsClass || /\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*\bamsthm\b/.test(src)
  // the display skips in TeX points (display.ts): \\abovedisplayskip, \\abovedisplayshortskip, \\belowdisplayskip,
  // \\belowdisplayshortskip, \\jot and \\baselineskip. size1x.clo: 10/0/10/6pt, 11/0/11/6.5pt, 12/0/12/6.5pt and
  // \\jot 3pt; amsart's \\@adjustvertspacing: \\medskipamount (.35\\baselineskip) above and below, 0 for the short
  // skip above, \\smallskipamount (.175\\baselineskip) for the short skip below, \\jot a quarter \\baselineskip
  // equation numbers on the left: amsart's default (its reqno option puts them right), the leqno option elsewhere
  const opts = (cls?.[1] ?? '').split(',').map((o) => o.trim())
  const leqno = opts.includes('leqno') || (ams && !opts.includes('reqno'))
  const B = ams ? (size >= 12 ? 14 : size === 11 ? 13 : 12) : size >= 12 ? 14.5 : size === 11 ? 13.6 : 12
  const dsk = ams ? [0.35 * B, 0, 0.35 * B, 0.175 * B, B / 4] : size >= 12 ? [12, 0, 12, 6.5, 3] : size === 11 ? [11, 0, 11, 6.5, 3] : [10, 0, 10, 6, 3]
  const r = [
    `#pages { --tex-display: ${[...dsk, B].map((x) => Math.round(x * 1000) / 1000).join(' ')}; --tex-leqno: ${leqno ? 1 : 0}; }`,
    // --tex-glue: the class's vertical glue and penalties, for page breaking (pages.ts)
    `#pages { --amsthm: ${amsthm ? 1 : 0}; --tex-glue: ${ams ? 'ams' : 'std'}; --parindent: ${toCss(indent)}; --centersep: ${size >= 12 ? 13 : size === 11 ? 12 : 10}; --intextsep: ${size >= 12 ? 14 : 12}; }`,
    `${S} :is(td, th) > p { margin: var(--xt, 0px) 0 var(--xb, 0px); text-indent: 0; min-height: 0; }`,
    // interword spacing is TeX's glue, set per space by texbreak.ts
    `${S} { line-height: ${lh}; ${lmFont(size === 11 ? 10.95 : size)}; }`,
    `#pages .page-number { ${lmFont(size === 11 ? 10.95 : size)}; }`,
    // footnote marks are \\scriptsize superscripts: 7pt at 10pt, 8pt at 11 and 12pt
    `${S} sup.fn-mark { ${lmFont(size >= 11 ? 8 : 7)}; }`,
    // spaces collapse and never start a line, as in TeX (pre-wrap can carry one onto the next line)
    `${S} :is(p, h1, h2, h3, li) { white-space: normal; }`,
    `${S} p { margin: 0 0 ${skip.includes('baselineskip') ? `${Math.round((parseLength(skip, 1).px / 1.2) * lh * 1000) / 1000}em` : toCss(skip)}; text-indent: ${toCss(indent)}; min-height: ${lh}em; }`,
    // LaTeX does not indent after headings and displays, in list items, centred text or at theorem heads
    // (amsart indents after headings too)
    `${S} :is(${amsClass ? '' : 'h1, h2, h3, '}.doc-title) + p, ${S} p[data-cont], ${S} li p, ${S} p[style*="center"], ${S} p[style*="right"], ${S} .env-body > p:first-child, ${S} p:has(> .raw-thm:first-child), ${S} p:has(> img.ProseMirror-separator:first-child + .raw-thm) { text-indent: 0; }`,
    `${S} .math-display { margin: ${ams ? '0.45em' : '0.6em'} 0; padding-top: 0; padding-bottom: 0; }`,
    `${S} .math-display.short-above { margin-top: ${ams ? '-0.25em' : '-0.24em'}; }`,
    // itemize / enumerate / description: margins, labels and skips of the class (lists.ts)
    ...listCss(S, ams, size, { nat: skipPt, plus: parskipPkg ? 2 : 0, pkg: parskipPkg }),
  ]
  const std = /^(article|report|book|extarticle|extreport)$/.test(cls?.[2]?.trim() ?? '')
  // \footnotesize and its baselineskip (8/9.5, 9/11, 10/12 pt)
  const fn = size >= 12 ? [10, 12] : size === 11 ? [9, 11] : [8, 9.5]
  r.push(`#pages { --fn-size: ${Math.round((fn[0] / bodyPt) * 1000) / 1000}em; --fn-lh: ${Math.round((fn[1] / fn[0]) * 1000) / 1000}; --fn-skip: 0.7em; }`)
  r.push(`#pages .footnotes { ${lmFont(fn[0])}; } #pages .footnotes .fn sup { ${lmFont(fn[0] * 0.7)}; }`)
  // the mark: article's \@makefntext sets it flush right in a 1.8em box (an em is the font's quad: cmr8, 9, 10
  // have 1.0625, 1.0278, 1.0000 of their size), amsart's after a 12pt \indent
  const quad = fn[0] === 8 ? 1.062515 : fn[0] === 9 ? 1.027771 : 1.000003
  if (std) r.push(`#pages .footnotes .fn { text-indent: 0; } #pages .footnotes .fn sup { display: inline-block; box-sizing: border-box; width: ${((1.8 * quad * fn[0] * 96) / 72.27).toFixed(3)}px; margin: 0; text-align: right; line-height: 0; }`)
  if (ams) r.push(`#pages .footnotes .fn { text-indent: 0; } #pages .footnotes .fn sup { margin: 0 0 0 ${((12 * 96) / 72.27).toFixed(3)}px; }`)
  const chapterClass = /^(report|book|extreport)$/.test(cls?.[2]?.trim() ?? '')
  // report and book set \maketitle on a page of its own (\if@titlepage); article does with the titlepage option
  const titlepage = chapterClass ? !opts.includes('notitlepage') : opts.includes('titlepage')
  if (std) r.push(...standardClassCss(S, size, fontPx, chapterClass, titlepage))
  if (ams) {
    // amsart's \\maketitle: title on a 42pt \\topskip, authors 30pt below in \\footnotesize, then the
    // \\Small abstract between 3pc margins (calibrated against pdflatex)
    // \\Small: 8/10pt, 9/11pt, 10/12pt at 10/11/12pt
    const small = size >= 12 ? [10, 12] : size === 11 ? [9, 11] : [8, 10]
    r.push(`${S} .env-block[data-env="abstract"] { border: 0; padding: 0; margin: 0 3pc 35pt; font-size: ${Math.round((small[0] / bodyPt) * 1000) / 1000}em; line-height: ${small[1] / small[0]}; ${lmFont(small[0])}; }`)
    r.push(`${S} h1:not([data-cmd="chapter"]) { margin-top: 0.84em; margin-bottom: 0.39em; }`)
    r.push(`${S} :is(p[data-role="author"], p[data-role="date"]) + .env-block[data-env="abstract"] { margin-top: 18pt; }`)
    r.push(`${S} .env-block[data-env="abstract"] > .env-head { float: left; margin-right: 6.642px; }`)
    // the editor's environment tag stays out of the run-in head's width
    r.push(`${S} .env-block[data-env="abstract"] > .env-head .env-tag { position: absolute; right: -2.5em; top: 0; }`)
    r.push(`${S} .env-block[data-env="abstract"] > .env-head .env-name { font: inherit; font-family: 'LM Caps', 'CMU', serif; font-variant: normal; color: inherit; letter-spacing: 0; }`)
    r.push(`${S} .env-block[data-env="abstract"] > .env-head .env-name::after { content: '.'; }`)
    r.push(`${S} .env-block[data-env="abstract"] > .env-body > p { text-indent: 0; }`)
    r.push(`${S} .doc-title { margin: calc(42pt - 1em) 0 0; line-height: 1.2; }`)
    r.push(`${S} p[data-role="author"] { margin-top: 20.5pt; margin-bottom: 0; font-size: ${Math.round((fn[0] / bodyPt) * 1000) / 1000}em; ${lmFont(fn[0])}; }`)
    // the first baseline is a fixed ~36.5pt below the authors' whatever the size, so the gap shrinks as the font grows
    r.push(`${S} p[data-role="author"] + p, ${S} p[data-role="date"] + p { margin-top: calc(42pt - 1.6em) !important; }`)
    // page numbers in \\footnotesize, a 5pc footnote rule
    r.push(`#pages .page-number { font-size: var(--fn-size); ${lmFont(fn[0])}; } #pages { --fn-rule: 5pc; } #pages .footnotes { margin-bottom: -2.5pt; }`)
    r.push(`${S} p[data-role="date"] { display: none; }`)
    // running heads in \\scriptsize capitals: 7pt at 10pt, 8pt at 11 and 12pt
    const sc = size >= 11 ? 8 : 7
    r.push(`#pages .running-head { font-size: ${Math.round((sc / bodyPt) * 1000) / 1000}em; ${lmFont(sc)}; }`)
    // \@seccntformat: the number in upright type with a period, then \enspace
    r.push(`#pages.numbered-sections .ProseMirror h1:not([data-cmd="chapter"])::before { content: counter(sec) '.'; margin-right: 0.5em; font-style: normal; }`)
    r.push(`#pages.numbered-sections .ProseMirror h2::before { content: counter(sec) '.' counter(subsec) '.'; margin-right: 0.5em; font-weight: 400; font-style: normal; }`)
    r.push(`#pages.numbered-sections .ProseMirror h3::before { content: counter(sec) '.' counter(subsec) '.' counter(subsubsec) '.'; margin-right: 0.5em; font-weight: 400; font-style: normal; }`)
    // \subsection and \subsubsection are run in (an afterskip of -.5em): the head, with a period, starts the
    // paragraph. The head floats at the paragraph's first line; the space above goes on the paragraph so both
    // start at the same height (.5\linespacing)
    r.push(`${S} :is(h2, h3):has(+ p) { float: left; margin: 0.5lh 0.5em 0 0 !important; line-height: inherit; font-size: 1em; }`)
    r.push(`${S} :is(h2, h3):has(+ p)::after { content: '.'; }`)
    r.push(`${S} :is(h2, h3) + p { padding-top: 0.5lh; margin-top: 0 !important; text-indent: 0 !important; }`)
  }
  return r.join('\n')
}

/** font sizes (pt) of the standard classes' size10/11/12.clo */
const STD_SIZES: Record<number, Record<string, number>> = {
  10: { small: 9, footnotesize: 8, large: 12, Large: 14.4, LARGE: 17.28 },
  11: { small: 10, footnotesize: 9, large: 12, Large: 14.4, LARGE: 17.28 },
  12: { small: 10.95, footnotesize: 10, large: 14.4, Large: 17.28, LARGE: 20.74 },
}
const STD_SKIP: Record<number, number> = { 9: 11, 10: 12, 10.95: 13.6, 12: 14.5, 14.4: 18, 17.28: 22, 20.74: 25 }

/**
 * article / report: \maketitle, abstract and \section sizes and spacing as the
 * class sets them (heading sizes in em of the body font; spacing calibrated
 * against pdflatex output).
 */
export const STD_TUNE = { listTop: 0.96, listBottom: 0.65, item: 0.96 }
function standardClassCss(S: string, size: number, fontPx: number, chapters: boolean, titlepage: boolean): string[] {
  const z = STD_SIZES[size >= 12 ? 12 : size === 11 ? 11 : 10]
  const body = size >= 12 ? 12 : size === 11 ? 10.95 : 10
  const em = (pt: number) => `${Math.round((pt / body) * 1000) / 1000}em`
  const lh = (pt: number) => Math.round(((STD_SKIP[pt] ?? pt * 1.2) / pt) * 1000) / 1000
  const px = (e: number) => `${Math.round(e * fontPx * 100) / 100}px`
  const T = STD_TUNE
  const zk = size >= 12 ? 12 : size === 11 ? 11 : 10
  const Z = STD_SIZE[zk]
  const TP = planTitle(Z, zk)
  const AB = planAbstract(Z, zk)
  const pxp = (pt: number) => `${Math.round(pt * PX * 1000) / 1000}px`
  const P = { section: planHeading('section', Z), subsection: planHeading('subsection', Z), subsubsection: planHeading('subsubsection', Z) }
  // the last block of the title (what \@maketitle ends with), by what is below its last baseline, and what follows it
  const lasts: [string, number][] = [
    ['.doc-title:not(:has(+ p[data-role]))', below(TP.title.lineHeight, TP.title.size)],
    ['p[data-role="author"]:not(:has(+ p[data-role="date"]))', below(TP.author.lineHeight, TP.author.size)],
    ['p[data-role="date"]', below(TP.date.lineHeight, TP.date.size)],
  ]
  const [nS, nBS] = Z.normalsize
  const bBody = below(nBS, nS)
  const afterTitle = lasts.flatMap(([sel, bl]) => [
    // a paragraph: the glue, then its line's \baselineskip
    `${S} ${sel} + p:not([data-role]) { margin-top: ${pxp(TP.afterGlue + bBody - bl)}; }`,
    // the abstract: \topsep+\partopsep again, its head set at \small's \baselineskip
    `${S} ${sel} + .env-block[data-env="abstract"] { margin-top: ${pxp(TP.afterGlue + TP.topsep[0] + AB.lineHeight - above(AB.lineHeight, AB.size, true) - bl)}; }`,
    // a heading: \addvspace{beforeskip} merges with the 1.5em (the larger stays) and the \baselineskip of its style
    ...(['section', 'subsection', 'subsubsection'] as const).map(
      (k, i) => `${S} ${sel} + h${i + 1}:not([data-cmd]) { margin-top: ${pxp(TP.topsep[0] + Math.max(1.5 * Z.em, P[k].glueAbove[0]) + P[k].lineHeight - above(P[k].lineHeight, P[k].size, true) - bl)}; }`,
    ),
  ])
  // how much lower a heading's baseline sits in its line box than a body line's (calibrated)
  const bodyLh = ({ 10: 12, 10.95: 13.6, 12: 14.5 } as Record<number, number>)[body]
  const topAdj = (pt: number, lineH: number) => `${Math.round(((lineH * pt - bodyLh) / 2 + 0.388 * (pt - body)) * (96 / 72.27) * 100) / 100}px`
  const out = [
    ...(chapters ? chapterCss(S, Z, P) : []),
    // \maketitle (sectioning.ts planTitle): \vskip 2em, {\LARGE title}, \vskip 1.5em, {\large authors}, \vskip 1em, {\large date},
    // then \end{center}'s \topsep+\partopsep and \vskip 1.5em. Margins give the baseline distances of that vertical list.
    `${S} .doc-title { font-size: ${em(TP.title.size)}; ${lmFont(TP.title.size)}; font-weight: 400; line-height: ${pxp(TP.title.lineHeight)}; margin: ${pxp(TP.title.marginTop)} 0 0; }`,
    // each author is a tabular column (front.ts): a centred line of columns, top-aligned, the \and between them 1em plus .17fil
    `${S} p[data-role="author"] { display: flex; justify-content: center; align-items: flex-start; font-size: ${em(TP.author.size)}; ${lmFont(TP.author.size)}; line-height: ${pxp(TP.author.lineHeight)}; margin: ${pxp(TP.author.marginTop)} 0 0; text-indent: 0; }`,
    `${S} p[data-role="author"]::before, ${S} p[data-role="author"]::after { content: ''; flex: 1 1 0; }`,
    `${S} p[data-role="author"] > .au-col { display: block; flex: 0 0 auto; text-align: center; white-space: nowrap; padding: 0 ${pxp(6)}; }`,
    `${S} p[data-role="author"] > .raw-and { display: block; flex: 0.17 1 ${pxp(Z.em)}; min-width: 0; font-size: 0; }`,
    `${S} p[data-role="date"] { font-size: ${em(TP.date.size)}; ${lmFont(TP.date.size)}; line-height: ${pxp(TP.date.lineHeight)}; margin: ${pxp(TP.date.marginTop)} 0 0; text-indent: 0; text-align: center; }`,
    `${S} p[data-role="author"] + p[data-role="date"] { margin-top: ${pxp(TP.date.marginTop)}; }`,
    // the author box is a row of n * \baselineskip, TeX's tabular is (n-1) * \baselineskip + .3\baselineskip deep: date and what
    // follows are placed from the last row's baseline
    `${S} .doc-title:has(+ p[data-role="author"]) { margin-bottom: 0; }`,
    ...afterTitle,
    // abstract: centred bold heading, \small quotation between margins of 2.5em
    `${S} .env-block[data-env="abstract"] { border: 0; padding: 0; margin: ${pxp(TP.topsep[0] + AB.lineHeight - above(AB.lineHeight, AB.size, true))} ${px(2.5)} 0; font-size: ${em(AB.size)}; ${lmFont(AB.size)}; line-height: ${pxp(AB.lineHeight)}; }`,
    `${S} .env-block[data-env="abstract"] > .env-head { display: block; text-align: center; margin-bottom: ${pxp(AB.headGap)}; }`,
    `${S} .env-block[data-env="abstract"] > .env-head .env-name { font: inherit; font-weight: 700; color: inherit; letter-spacing: 0; }`,
    `${S} .env-block[data-env="abstract"] > .env-head .env-tag { position: absolute; right: -2.5em; top: 0; }`,
    `${S} .env-block[data-env="abstract"] > .env-body > p { text-indent: 1.5em; }`,
    `${S} .env-block[data-env="abstract"] > .env-body > :first-child { margin-top: 0; }`,
    // quote / quotation: list margins of 2.5em, no editor border
    `${S} .env-block:is([data-env="quote"], [data-env="quotation"]) { border: 0; padding: 0 ${px(2.5)}; margin: ${px(T.listTop)} 0 ${px(T.listBottom)}; }`,
    `${S} .env-block:is([data-env="quote"], [data-env="quotation"], [data-env="abstract"]) > .env-head .env-name { display: none; }`,
    `${S} .env-block[data-env="abstract"] > .env-head .env-name { display: inline; }`,
    `${S} .env-block[data-env="quote"] > .env-body > p { text-indent: 0; }`,
    // \section \Large, \subsection \large, \subsubsection \normalsize, all bold: sizes, \baselineskip and the skips
    // above and below are \@startsection's (sectioning.ts), the margins make the baseline distances TeX has
    `${S} h1:not([data-cmd]) { font-size: ${em(P.section.size)}; ${lmFont(P.section.size)}; line-height: ${P.section.lineHeight * PX}px; margin: ${P.section.marginTop * PX}px 0 ${P.section.marginBottom * PX}px; }`,
    `${S} h2:not([data-cmd]) { font-size: ${em(P.subsection.size)}; ${lmFont(P.subsection.size)}; line-height: ${P.subsection.lineHeight * PX}px; margin: ${P.subsection.marginTop * PX}px 0 ${P.subsection.marginBottom * PX}px; }`,
    `${S} h3:not([data-cmd]) { font-size: ${em(P.subsubsection.size)}; ${lmFont(P.subsubsection.size)}; line-height: ${P.subsubsection.lineHeight * PX}px; margin: ${P.subsubsection.marginTop * PX}px 0 ${P.subsubsection.marginBottom * PX}px; }`,
    `#pages.numbered-sections .ProseMirror :is(h1, h2, h3)::before { margin-right: 1em; }`,
    // the glue TeX puts above and below, for the page breaker (pages.ts reads these)
    ...(['section', 'subsection', 'subsubsection'] as const).map((k, i) => {
      const g = P[k]
      const f = (v: number) => `${Math.round(v * PX * 1000) / 1000}px`
      return `${S} h${i + 1}:not([data-cmd]) { --g-above-s: ${f(g.glueAbove[2])}; --g-above-t: ${f(g.glueAbove[1])}; --g-below-t: ${f(g.glueBelow[1])}; }`
    }),
    // a heading directly after a heading has no beforeskip (\@nobreak): the first one's afterskip + the second's \baselineskip
    ...(['section', 'subsection', 'subsubsection'] as const).flatMap((a, i) =>
      (['section', 'subsection', 'subsubsection'] as const).map((b, j) => `${S} h${i + 1}:not([data-cmd]) + h${j + 1}:not([data-cmd]) { margin-top: ${planHeadingAfterHeading(a, b, Z) * PX}px; }`),
    ),
    // \paragraph, \subparagraph: the head floats at the start of the paragraph after it (\@xsect's \everypar sets
    // the head, then \hskip 1em, in the paragraph's first line); only the beforeskip separates it from the line above
    ...(['paragraph', 'subparagraph'] as const).flatMap((k) => {
      const r = planRunIn(k, Z)
      const f = (v: number) => `${Math.round(v * PX * 1000) / 1000}px`
      return [
        `${S} h3[data-cmd="${k}"] { float: left; font-size: 1em; line-height: inherit; margin: ${f(r.glueAbove[0])} ${f(r.gap)} 0 ${f(r.indent)}; --g-above-s: ${f(r.glueAbove[2])}; --g-above-t: ${f(r.glueAbove[1])}; }`,
        `${S} h3[data-cmd="${k}"] + p { margin-top: ${f(r.glueAbove[0])}; text-indent: 0 !important; }`,
      ]
    }),
    // space above a heading is dropped at the top of a page, and its baseline goes to \topskip (or its height)
    `${S} > :first-child:not(.doc-title) { margin-top: 0 !important; }`,
    ...(['section', 'subsection'] as const).flatMap((k, i) => {
      const t = `${P[k].topAdj * PX}px`
      const sel = `h${i + 1}:not([data-cmd])`
      return [
        `${S} > ${sel}:first-child { margin-top: -${t} !important; }`,
        `#pages:not(.measuring) .ProseMirror > ${sel}.pb { margin-top: calc(var(--pb) - ${t}) !important; }`,
        `@media print { #pages:not(.measuring) .ProseMirror > ${sel}.pb { margin-top: calc(var(--pbt, var(--margin)) - ${t}) !important; } }`,
      ]
    }),
  ]
  return titlepage ? [...out, ...titlepageCss(S, Z, zk)] : out
}


/**
 * report and book: \chapter heads (sectioning.ts planChapter), section numbers "1.2" (\thesection is
 * \thechapter.\arabic{section}), and secnumdepth 2: \subsubsection, \paragraph and \subparagraph are unnumbered.
 */
function chapterCss(S: string, Z: (typeof STD_SIZE)[10], P: Record<'section' | 'subsection' | 'subsubsection', ReturnType<typeof planHeading>>): string[] {
  const C = planChapter(Z)
  const f = (v: number) => `${Math.round(v * PX * 1000) / 1000}px`
  const N = `#pages.numbered-sections ${S.replace('#pages ', '')}`
  const H = `${S} h1[data-cmd="chapter"]`
  return [
    `${S} { counter-reset: sec subsec subsubsec eq fig fn fnsym tab chap; }`,
    `${H} { font-size: ${C.title.size / Z.body}em; ${lmFont(C.title.size)}; line-height: ${f(C.title.lineHeight)}; text-align: left; margin: ${f(C.marginTopStar)} 0 ${f(C.marginBottom)}; }`,
    // the "Chapter N" line is set \huge, 20pt above the title
    `${N} h1[data-cmd="chapter"]:not([data-star]) { counter-increment: chap; counter-set: sec 0 subsec 0 subsubsec 0; margin-top: ${f(C.marginTop)}; }`,
    `${N} h1[data-cmd="chapter"]:not([data-star])::before { content: 'Chapter ' counter(chap); display: block; margin: 0 0 ${f(C.tagGap)}; font-size: ${C.tag.size / C.title.size}em; line-height: ${f(C.tag.lineHeight)}; }`,
    `${N} h1:not([data-cmd])::before { content: counter(chap) '.' counter(sec); }`,
    `${N} h2::before { content: counter(chap) '.' counter(sec) '.' counter(subsec); }`,
    `${N} h3:not([data-cmd])::before { content: none !important; }`,
    `${S} > h1[data-cmd="chapter"]:first-child { margin-top: ${f(C.marginTopStar)} !important; }`,
    `${N} > h1[data-cmd="chapter"]:not([data-star]):first-child { margin-top: ${f(C.marginTop)} !important; }`,
    // (pages.ts starts every chapter on a new page and counts the head's own margin, the \vspace*{50pt}, as part of it)
    // a section right after a chapter head: no beforeskip, the head's \vskip 40pt and the section's \baselineskip
    `${S} h1[data-cmd="chapter"] + h1:not([data-cmd]) { margin-top: ${f(C.after.section)}; }`,
    `${S} h1[data-cmd="chapter"] + h2:not([data-cmd]) { margin-top: ${f(C.after.subsection)}; }`,

  ]
}

/**
 * \maketitle and abstract of the titlepage option (report and book always, article with the option); the titlepage
 * environment sets  \null\vfil … \vfil\null  and \newpage adds a \vfil: pages.ts puts a third of the free space above.
 *
 *   \null\vfil \vskip 60\p@ \begin{center}
 *     {\LARGE \@title \par} \vskip 3em  {\large \lineskip .75em \begin{tabular}[t]{c}\@author\end{tabular}\par}
 *     \vskip 1.5em  {\large \@date}
 *   \end{center}\par \@thanks \vfil\null
 *   abstract: \null\vfil  \begin{center}\bfseries Abstract\end{center}  text  \par\vfil\null
 */
function titlepageCss(S: string, Z: (typeof STD_SIZE)[10], zk: 10 | 11 | 12): string[] {
  const f = (v: number) => `${Math.round(v * PX * 1000) / 1000}px`
  const [sL, bsL] = Z.LARGE
  const [sl, bsl] = Z.large
  const [nS, nBS] = Z.normalsize
  const TP0 = TOPSEP[zk][0]
  const bDate = below(bsl, sl)
  const lasts = ['.doc-title', 'p[data-role="author"]', 'p[data-role="date"]']
  // :not(.tp-bump) only raises specificity over the article rules; the .pb/.tp-first margins are !important and win when printing,
  // while the measuring pass (which disables them) must see these natural margins
  return [
    `#pages { --titlepage: 1; --tp-tail-title: ${f(TP0 + nBS - bDate)}; --tp-tail-abs: ${f(nBS - below(nBS, nS))}; }`,
    `${S} .doc-title:not(.tp-bump) { margin: ${f(Z.topskip + 60 + bsL - above(bsL, sL))} 0 0; }`,
    `${S} p[data-role="author"] { margin-top: ${f(3 * Z.em + bsl - below(bsL, sL) - above(bsl, sl))}; }`,
    `${S} p[data-role="author"] + p[data-role="date"], ${S} p[data-role="date"] { margin-top: ${f(above(bsl, sl) - 0.7 * bsl + 1.5 * Z.em + 1 + 0.683 * sl - above(bsl, sl))}; }`,
    // no space-after rules: whatever follows starts a new page
    ...lasts.map((sel) => `${S} ${sel} { margin-bottom: 0; padding-bottom: 0; }`),
    // the abstract page: a centred bold heading and ordinary paragraphs at full width
    `${S} .env-block[data-env="abstract"]:not(.tp-bump) { margin: ${f(Z.topskip + TP0 + nBS - above(nBS, nS, true))} 0 0; font-size: 1em; line-height: ${f(nBS)}; ${lmFont(nS)}; }`,
    `${S} .env-block[data-env="abstract"] > .env-head { margin-bottom: ${f(TP0)}; }`,
    `${S} .env-block[data-env="abstract"] > .env-body > p { text-indent: var(--parindent); }`,
  ]
}
