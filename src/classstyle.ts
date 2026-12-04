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
    title: { upper: true, weight: 700, size: '1.2em' },
    author: { upper: true, size: '0.9em' },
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

function lookCss(l: Look | undefined): string {
  if (!l) return ''
  const r: string[] = []
  if (l.upper) r.push('text-transform: uppercase')
  if (l.sc) r.push('font-variant: small-caps')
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
  add(`${S} .doc-title + p[style*="center"]`, p.author)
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
  return rules.join('\n')
}

export function applyClassStyle(preamble: string) {
  let el = document.getElementById('class-style')
  if (!el) {
    el = document.createElement('style')
    el.id = 'class-style'
    document.head.append(el)
  }
  el.textContent = classStyleCss(preamble)
}
