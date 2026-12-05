import { Mark, mergeAttributes } from '@tiptap/core'

/*
 * itemize / enumerate / description as LaTeX sets them (latex.ltx \list, \@item, \@trivlist; article.cls;
 * size10/11/12.clo \@listi..\@listvi; amsart.cls). Lengths are TeX points; an em is the quad of the body
 * font (cmr10 at 10pt, 10.95pt at 11pt, cmr12 at 12pt: 10.00003, 10.9502, 11.74988).
 *
 * The rules, and how this file renders each:
 *  - \list: \leftmargin is \leftmargin<depth> (depth = \@listdepth: itemize, enumerate, description, quote,
 *    quotation and verse all count) and it ADDS to the enclosing list's: text of depth d starts at the sum of
 *    the \leftmargins -> padding-left of every list element.
 *  - \@item: the label is \hbox to\labelwidth{\hfil label} followed by \hskip\labelsep, and \labelwidth is
 *    \leftmargin - \labelsep, so the label ends \labelsep before the text. A label wider than \labelwidth is set
 *    at its natural width from the same left edge and pushes the first line's text right. amsart's labels are
 *    \hss\llap{...}: zero wide, flush right at the same place, never pushing.
 *  - label text: \labelitemi..iv = bullet, bold en dash, asterisk, centred period (counted by itemize depth);
 *    \labelenumi..iv = "1." "(a)" "i." "A." (counted by enumerate depth).
 *  - description: \labelwidth 0, \itemindent -\leftmargin; \descriptionlabel = \hspace\labelsep \bfseries #1,
 *    so the bold label starts at the outer margin and the text follows it by \labelsep (amsart: itemindent
 *    -12pt, and the label ends with a colon).
 *  - vertical: \@trivlist makes \@topsep = \topsep (+\partopsep, only if the list starts in vertical mode) + the \parskip of
 *    the context (a nested list: the enclosing \parsep). \item at the start of a list does \addvspace\@topsep and \addvspace{-\parskip}; the
 *    paragraph's own \parskip (= \parsep inside a list) then cancels that. Later items: \addvspace\itemsep, then
 *    the new paragraph's \parskip (= \parsep): itemsep + parsep. \addvspace of consecutive skips keeps the larger
 *    (CSS margin collapsing is the same rule), so the end of a nested list (\topsep of the inner list) and the
 *    next \itemsep merge to the larger one. Further paragraphs of an item are \parsep apart. The list's end is
 *    \addvspace\topsep again.
 */

export type Glue = [natural: number, stretch: number, shrink: number]

export interface ListLevel {
  /** \leftmargin<depth> */
  lm: number
  topsep: Glue
  parsep: Glue
  itemsep: Glue
  partopsep: Glue
}

export interface ListParams {
  /** the quad of the body font */
  em: number
  labelsep: number
  levels: ListLevel[]
  /** amsart: labels are zero-width \llap boxes; description's labels end in a colon */
  ams: boolean
  /** a description's \itemindent when it is not -\leftmargin */
  itemindentDesc: number
  /** the \parskip outside any list */
  parskip: Glue
}

const g = (n: number, p = 0, m = 0): Glue => [n, p, m]
const Z = g(0)

/**
 * size10/11/12.clo: \@listi..\@listiii (\@listiv and up set no vertical skips and keep iii's).
 * \itemsep is \parsep at levels i and ii and \topsep at iii (\@listiii: \itemsep \topsep); \partopsep is
 * the class's 2/3/3pt plus 1/1/2pt minus 1/1/2pt, which \@listiii sets to 1pt plus 0pt minus 1pt.
 */
const STD_VERT: Record<number, { t: Glue[]; p: Glue[]; pt: Glue }> = {
  10: { t: [g(8, 2, 4), g(4, 2, 1), g(2, 1, 1)], p: [g(4, 2, 1), g(2, 1, 1), Z], pt: g(2, 1, 1) },
  11: { t: [g(9, 3, 5), g(4.5, 2, 1), g(2, 1, 1)], p: [g(4.5, 2, 1), g(2, 1, 1), Z], pt: g(3, 1, 1) },
  12: { t: [g(10, 4, 6), g(5, 2.5, 1), g(2.5, 1, 1)], p: [g(5, 2.5, 1), g(2.5, 1, 1), Z], pt: g(3, 2, 2) },
}

/** \leftmargini..vi of article/report/book (article.cls) in em */
const STD_LM_EM = [2.5, 2.2, 1.87, 1.7, 1, 1]
const QUAD: Record<number, number> = { 10: 10.00003, 11: 10.9502, 12: 11.74988 }

/**
 * amsart: \leftmargini..iv are \settowidth of "13.", "(m)", "xiii.", "M." plus \labelsep (+ \normalparindent at
 * level i), measured with the font of the size (values read back from pdflatex); \smallskipamount is its
 * \topsep at level i, everything else is 0. \labelsep is 5pt.
 */
const AMS_LM: Record<number, number[]> = {
  10: [34.77783, 21.11116, 26.38896, 21.94449, 10, 10],
  11: [36.4667, 22.64171, 28.4209, 23.55421, 10, 10],
  12: [37.88867, 23.93036, 30.13168, 24.90535, 10, 10],
}
const AMS_TOP: Record<number, Glue> = { 10: g(2.1, 2.1), 11: g(2.27498, 2.27498), 12: g(2.44998, 2.44998) }

/** the document's \parskip (pt) and whether the parskip package set it (it also redefines the list skips) */
export interface Parskip {
  nat: number
  plus: number
  pkg: boolean
}

export function listParams(ams: boolean, size: number, ps: Parskip = { nat: 0, plus: 0, pkg: false }): ListParams {
  const k = size >= 12 ? 12 : size === 11 ? 11 : 10
  const doc = g(ps.nat, ps.plus)
  if (ams) {
    const levels: ListLevel[] = AMS_LM[k].map((lm, i) => ({ lm, topsep: i === 0 ? AMS_TOP[k] : Z, parsep: Z, itemsep: Z, partopsep: Z }))
    return { em: QUAD[k], labelsep: 5, levels, ams: true, itemindentDesc: -12, parskip: doc }
  }
  const em = QUAD[k]
  const { t, p, pt } = STD_VERT[k]
  const lv = (i: number, lm: number): ListLevel => ({ lm, topsep: t[i], parsep: p[i], itemsep: i === 2 ? t[2] : p[i], partopsep: i === 2 ? g(1, 0, 1) : pt })
  // parskip.sty (with \parskip > 0): \@listi..iii get \topsep 0, \parsep \parskip, \itemsep 0, and \partopsep is 0
  // (level iv and up keep iii's)
  const pk = (l: ListLevel): ListLevel => (ps.pkg && ps.nat > 0 ? { ...l, topsep: Z, parsep: doc, itemsep: Z, partopsep: Z } : l)
  const levels = STD_LM_EM.map((e, i) => pk(lv(Math.min(i, 2), e * em)))
  return { em, labelsep: em / 2, levels, ams: false, itemindentDesc: 0, parskip: doc }
}

const PX = 96 / 72.27
const px = (pt: number) => `${Math.round(pt * PX * 1000) / 1000}px`

/** the list skips (nat stretch shrink, pt) of the first four levels, for the page breaker (pages.ts) */
export function listGlueVars(p: ListParams): string {
  const f = (x: Glue) => x.join(' ')
  return `--lg-doc: ${f(p.parskip)}; ` + p.levels
    .slice(0, 4)
    .map((l, i) => `--lg-top${i + 1}: ${f(l.topsep)}; --lg-par${i + 1}: ${f(l.parsep)}; --lg-item${i + 1}: ${f(l.itemsep)}; --lg-pt${i + 1}: ${f(l.partopsep)};`)
    .join(' ')
}

/** CSS for the lists of a standard class or amsart at a body size; S is the editor selector */
export function listCss(S: string, ams: boolean, size: number, ps?: Parskip): string[] {
  const p = listParams(ams, size, ps)
  const r: string[] = []
  // the nesting depth \@listdepth: lists and quotes above the list
  const anc = ':is(ul, ol, blockquote)'
  const at = (d: number) => `${S} ${d > 1 ? `${Array(d - 1).fill(anc).join(' ')} ` : ''}:is(ul, ol)`
  r.push(`#pages { ${listGlueVars(p)} }`)
  r.push(`${S} :is(ul, ol) { list-style: none; }`)
  r.push(`${S} li > p { margin: 0; }`)
  // after a list the next paragraph's \parskip comes on top of the list's closing \topsep (\addvspace, then the
  // paragraph start's glue): no collapsing
  if (p.parskip[0] > 0) r.push(`${S} > :is(ul, ol, blockquote) + p { padding-top: ${px(p.parskip[0])}; }`)
  for (let d = 1; d <= 6; d++) {
    const l = p.levels[d - 1]
    const L = at(d)
    const lw = Math.max(0, l.lm - p.labelsep)
    // \@trivlist: \@topsep = \topsep (+\partopsep) + the \parskip of the context the list stands in, which for a list
    // inside an item is the enclosing list's \parsep (\list sets \parskip\parsep only after \@trivlist)
    const outer = d > 1 ? p.levels[d - 2].parsep[0] : p.parskip[0]
    // \partopsep is added when the list starts in vertical mode (after a blank line): the default; lists begun in a
    // paragraph carry data-hm
    const pt = l.partopsep[0]
    r.push(`${L} { padding-left: ${px(l.lm)}; margin: ${px(l.topsep[0] + pt + outer)} 0 ${px(l.topsep[0] + pt)}; }`)
    r.push(`${L}[data-hm] { margin: ${px(l.topsep[0] + outer)} 0 ${px(l.topsep[0])}; }`)
    // first item: topsep only (\addvspace{-\parskip} cancels the paragraph's \parskip); then itemsep + parsep
    r.push(`${L} > li:first-child { margin-top: 0; padding-top: 0; }`)
    r.push(`${L} > li + li { margin-top: ${px(l.itemsep[0])}; padding-top: ${px(l.parsep[0])}; }`)
    r.push(`${L} > li > p + p { margin-top: ${px(l.parsep[0])}; }`)
    // quote / quotation / verse are lists too (\list{}{\rightmargin\leftmargin}): the same margins on both sides and
    // skips; their paragraphs are \parsep apart (quotation: 0pt plus 1pt, indented by \listparindent 1.5em, and
    // so is the first, by \itemindent)
    const Q = `${S} ${d > 1 ? `${Array(d - 1).fill(anc).join(' ')} ` : ''}blockquote`
    r.push(`${Q} { padding-left: ${px(l.lm)}; padding-right: ${px(l.lm)}; margin: ${px(l.topsep[0] + pt + outer)} 0 ${px(l.topsep[0] + pt)}; }`)
    r.push(`${Q}[data-hm] { margin: ${px(l.topsep[0] + outer)} 0 ${px(l.topsep[0])}; }`)
    r.push(`${Q} > p + p { margin-top: ${px(l.parsep[0])}; }`)
    r.push(`${Q} > :is(ul, ol, blockquote) + p { padding-top: ${px(l.parsep[0])}; }`)
    r.push(`${Q} > p { text-indent: 0; }`)
    r.push(`${Q}[data-kind="quotation"] > p { text-indent: ${px(p.ams ? 12 : 1.5 * p.em)}; }`)
    r.push(`${Q}[data-kind="quotation"] > p + p { margin-top: 0; }`)
    // a paragraph after a nested list: \parskip comes on top of the list's closing \topsep (no collapsing)
    r.push(`${L} > li > :is(ul, ol, blockquote) + p { padding-top: ${px(l.parsep[0])}; }`)
    // the label: a box \labelwidth wide, flush right, \labelsep before the text; net width 0
    const w = p.ams ? `width: ${px(lw)}` : `min-width: ${px(lw)}`
    r.push(
      `${L} > li > p:first-child::before { display: inline-block; ${w}; margin-left: -${px(l.lm)}; margin-right: ${px(p.labelsep)}; text-align: right; text-indent: 0; white-space: nowrap; font-weight: 400; font-style: normal; }`,
    )
  }
  // labels by kind and depth of that kind: \labelitemi..iv, \labelenumi..iv
  const bullets = ['\\2022', '\\2013', '\\2217', '\\00B7']
  // article: "1." "(a)" "i." "A."; amsart: "(1)" "(a)" "(i)" "(A)" (amsart.cls \labelenumi..iv)
  const enums = p.ams
    ? [`'(' counter(list-item, decimal) ')'`, `'(' counter(list-item, lower-alpha) ')'`, `'(' counter(list-item, lower-roman) ')'`, `'(' counter(list-item, upper-alpha) ')'`]
    : [`counter(list-item, decimal) '.'`, `'(' counter(list-item, lower-alpha) ')'`, `counter(list-item, lower-roman) '.'`, `counter(list-item, upper-alpha) '.'`]
  for (let n = 1; n <= 4; n++) {
    const ulc = Array(n).fill('ul:not([data-desc])').join(' ')
    r.push(`${S} ${ulc} > li > p:first-child::before { content: '${bullets[n - 1]}'; ${n === 2 ? 'font-weight: 700 !important;' : ''} }`)
    r.push(`${S} ${Array(n).fill('ol').join(' ')} > li > p:first-child::before { content: ${enums[n - 1]}; }`)
  }
  // description: the first line starts \itemindent before the text (the outer margin), label bold, then \labelsep
  r.push(`${S} ul[data-desc] > li > p:first-child::before { content: none; }`)
  for (let d = 1; d <= 6; d++) {
    const l = p.levels[d - 1]
    r.push(`${at(d)}[data-desc] > li > p:first-child { text-indent: ${px(p.ams ? p.itemindentDesc : -l.lm)}; }`)
  }
  // \item[label] in itemize / enumerate replaces the label (and does not step the counter)
  r.push(`${S} :is(ul, ol) > li[data-lbl] { counter-increment: list-item 0; }`)
  r.push(`${S} :is(ul, ol) > li[data-lbl] > p:first-child::before { content: attr(data-lbl) !important; font-weight: 400 !important; }`)
  r.push(`${S} .desc-label { font-weight: 700; font-style: normal; padding-right: ${px(p.labelsep)}; }`)
  if (p.ams) r.push(`${S} .desc-label::after { content: ':'; }`)
  // \listparindent: amsart indents the later paragraphs of a first-level item by \normalparindent
  if (p.ams) r.push(`${at(1)} > li > p + p { text-indent: ${px(12)}; }`)
  return r
}

/** \item[label] of a description: the bold label run at the start of an item */
export const DescLabel = Mark.create({
  name: 'descLabel',
  inclusive: false,
  parseHTML() {
    return [{ tag: 'span.desc-label' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'desc-label' }), 0]
  },
})

/** the list skips the stylesheet sets (listGlueVars), nat/stretch/shrink in px, by depth 1..4 */
export interface ListGlue {
  top: Glue[]
  par: Glue[]
  item: Glue[]
  pt: Glue[]
  /** the \parskip outside lists */
  doc: Glue
}

export function readListGlue(cs: CSSStyleDeclaration): ListGlue | null {
  const get = (name: string): Glue[] | null => {
    const out: Glue[] = []
    for (let d = 1; d <= 4; d++) {
      const v = cs.getPropertyValue(`--lg-${name}${d}`).trim().split(/\s+/).map(Number)
      if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) return null
      out.push([v[0] * PX, v[1] * PX, v[2] * PX])
    }
    return out
  }
  const top = get('top')
  const par = get('par')
  const item = get('item')
  const pt = get('pt')
  const doc = cs.getPropertyValue('--lg-doc').trim().split(/\s+/).map(Number)
  const docG: Glue = doc.length === 3 && doc.every(Number.isFinite) ? [doc[0] * PX, doc[1] * PX, doc[2] * PX] : [0, 0, 0]
  return top && par && item && pt ? { top, par, item, pt, doc: docG } : null
}

const ZERO: Glue = [0, 0, 0]
const sum = (...a: Glue[]): Glue => [a.reduce((x, y) => x + y[0], 0), a.reduce((x, y) => x + y[1], 0), a.reduce((x, y) => x + y[2], 0)]
/** \addvspace of two skips keeps the larger one (by its natural size) */
const larger = (a: Glue | null, b: Glue): Glue => (a && a[0] > b[0] ? a : b)

const LISTY = /^(UL|OL|BLOCKQUOTE)$/
/** \@listdepth of a list element: itself and the lists and quotes around it (at most the four levels read) */
function depthOf(el: Element): number {
  let d = 1
  for (let p = el.parentElement; p; p = p.parentElement) if (LISTY.test(p.tagName)) d++
  return Math.min(d, 4)
}

/** a list's own \topsep + \partopsep (no \partopsep when it began in a paragraph) */
const own = (list: Element, g: ListGlue): Glue => {
  const d = depthOf(list)
  return list.hasAttribute('data-hm') ? g.top[d - 1] : sum(g.top[d - 1], g.pt[d - 1])
}

/** the skips at the end of a list (and of the lists ending inside its last item): \addvspace keeps the largest */
function endGlue(list: HTMLElement, g: ListGlue): Glue {
  let best = own(list, g)
  for (let el: Element | null = list.lastElementChild; el; el = el.lastElementChild) if (LISTY.test(el.tagName)) best = larger(best, own(el, g))
  return best
}

/**
 * The glue (natural, stretch, shrink in px) the list rules put between prev and el, or null if the gap is not
 * a list's: above a list (\topsep + \partopsep + the enclosing \parsep), below it (\topsep + \partopsep, or the
 * larger of the ends of nested lists), between items (\itemsep or a nested list's end, whichever is larger,
 * + \parsep) and between an item's paragraphs (\parsep).
 */
export function listGapGlue(el: HTMLElement, prev: HTMLElement, g: ListGlue): Glue | null {
  const tag = el.tagName
  if (tag === 'LI') {
    const d = depthOf(el.parentElement!)
    let a: Glue = g.item[d - 1]
    for (let e: Element | null = prev; e; e = e.lastElementChild) if (LISTY.test(e.tagName)) a = larger(a, own(e, g))
    return sum(a, g.par[d - 1])
  }
  if (LISTY.test(tag)) {
    const outer = el.parentElement?.tagName === 'LI' ? g.par[depthOf(el.parentElement.parentElement!) - 1] : g.doc
    return sum(own(el, g), outer)
  }
  if (LISTY.test(prev.tagName)) return tag === 'P' && el.parentElement?.tagName !== 'LI' ? sum(endGlue(prev, g), g.doc) : endGlue(prev, g)
  if (tag === 'P' && el.parentElement?.tagName === 'LI') return g.par[depthOf(el.parentElement.parentElement!) - 1]
  return null
}

/** the glyphs of a custom \item[label] as far as the editor can show them (plain text, the usual symbols) */
export function labelText(tex: string): string {
  return tex
    .replace(/\$([^$]*)\$/g, '$1')
    .replace(/\\(?:textbullet|bullet)(?![a-zA-Z])/g, '•')
    .replace(/\\(?:cdot|textperiodcentered)(?![a-zA-Z])/g, '·')
    .replace(/\\(?:ast|textasteriskcentered)(?![a-zA-Z])/g, '∗')
    .replace(/\\(?:star)(?![a-zA-Z])/g, '⋆')
    .replace(/\\(?:diamond)(?![a-zA-Z])/g, '⋄')
    .replace(/\\(?:textendash)(?![a-zA-Z])/g, '–')
    .replace(/\\(?:textemdash)(?![a-zA-Z])/g, '—')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/\\(?:textbf|textit|emph|textrm|mathrm|mathbf|text)\{([^}]*)\}/g, '$1')
    .replace(/[{}]/g, '')
}
