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
 *  - vertical: \item at the start of a list does \addvspace\topsep (+\partopsep) and \addvspace{-\parskip}; the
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

export function listParams(ams: boolean, size: number): ListParams {
  const k = size >= 12 ? 12 : size === 11 ? 11 : 10
  if (ams) {
    const levels: ListLevel[] = AMS_LM[k].map((lm, i) => ({ lm, topsep: i === 0 ? AMS_TOP[k] : Z, parsep: Z, itemsep: Z, partopsep: Z }))
    return { em: QUAD[k], labelsep: 5, levels, ams: true, itemindentDesc: -12 }
  }
  const em = QUAD[k]
  const { t, p, pt } = STD_VERT[k]
  const lv = (i: number, lm: number): ListLevel => ({ lm, topsep: t[i], parsep: p[i], itemsep: i === 2 ? t[2] : p[i], partopsep: i === 2 ? g(1, 0, 1) : pt })
  const levels = STD_LM_EM.map((e, i) => lv(Math.min(i, 2), e * em))
  return { em, labelsep: em / 2, levels, ams: false, itemindentDesc: 0 }
}

const PX = 96 / 72.27
const px = (pt: number) => `${Math.round(pt * PX * 1000) / 1000}px`

/** the list skips (nat stretch shrink, pt) of the first four levels, for the page breaker (pages.ts) */
export function listGlueVars(p: ListParams): string {
  const f = (x: Glue) => x.join(' ')
  return p.levels
    .slice(0, 4)
    .map((l, i) => `--lg-top${i + 1}: ${f(l.topsep)}; --lg-par${i + 1}: ${f(l.parsep)}; --lg-item${i + 1}: ${f(l.itemsep)};`)
    .join(' ')
}

/** CSS for the lists of a standard class or amsart at a body size; S is the editor selector */
export function listCss(S: string, ams: boolean, size: number): string[] {
  const p = listParams(ams, size)
  const r: string[] = []
  // the nesting depth \@listdepth: lists and quotes above the list
  const anc = ':is(ul, ol, blockquote)'
  const at = (d: number) => `${S} ${d > 1 ? `${Array(d - 1).fill(anc).join(' ')} ` : ''}:is(ul, ol)`
  r.push(`#pages { ${listGlueVars(p)} }`)
  r.push(`${S} :is(ul, ol) { list-style: none; }`)
  r.push(`${S} li > p { margin: 0; }`)
  for (let d = 1; d <= 6; d++) {
    const l = p.levels[d - 1]
    const L = at(d)
    const lw = Math.max(0, l.lm - p.labelsep)
    // \@trivlist: \@topsep = \topsep (+\partopsep) + the \parskip of the context the list stands in, which for a list
    // inside an item is the enclosing list's \parsep (\list sets \parskip\parsep only after \@trivlist)
    const outer = d > 1 ? p.levels[d - 2].parsep[0] : 0
    // \partopsep is added when the list starts in vertical mode (after a blank line): the default; lists begun in a
    // paragraph carry data-hm
    const pt = l.partopsep[0]
    r.push(`${L} { padding-left: ${px(l.lm)}; margin: ${px(l.topsep[0] + pt + outer)} 0 ${px(l.topsep[0] + pt)}; }`)
    r.push(`${L}[data-hm] { margin: ${px(l.topsep[0] + outer)} 0 ${px(l.topsep[0])}; }`)
    // first item: topsep only (\addvspace{-\parskip} cancels the paragraph's \parskip); then itemsep + parsep
    r.push(`${L} > li:first-child { margin-top: 0; padding-top: 0; }`)
    r.push(`${L} > li + li { margin-top: ${px(l.itemsep[0])}; padding-top: ${px(l.parsep[0])}; }`)
    r.push(`${L} > li > p + p { margin-top: ${px(l.parsep[0])}; }`)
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
  const enums = [`counter(list-item, decimal) '.'`, `'(' counter(list-item, lower-alpha) ')'`, `counter(list-item, lower-roman) '.'`, `counter(list-item, upper-alpha) '.'`]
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
