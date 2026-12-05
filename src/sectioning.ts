/*
 * Sectioning in the standard classes (article, report, book), derived from the LaTeX sources
 * instead of calibrated against output:
 *
 *   article.cls / report.cls / book.cls   \section … \subparagraph = \@startsection{name}{level}{indent}
 *                                          {beforeskip}{afterskip}{style}
 *   latex.ltx                             \@startsection, \@sect, \@xsect, \@hangfrom, \@seccntformat
 *   size10/11/12.clo                      \normalsize, \large, \Large … and their \baselineskip
 *
 * \@startsection with a positive afterskip does, for a heading set in a group with `style`:
 *
 *   \addpenalty\@secpenalty  \addvspace{|beforeskip|}   (a negative beforeskip is negated, and
 *   {style \@hangfrom{\hskip indent \@svsec} text \par}  also stops the next paragraph's indent)
 *   \nobreak \vskip afterskip
 *
 * The skips are in `ex` of the font in force where \section is called, i.e. \normalsize (cmr10 at the
 * body size: x-height .430555 em), not of the heading's own font.
 *
 * Between two lines TeX puts \baselineskip - depth(previous) - height(next) (§679), glue and the
 * previous line's depth carrying through glue, so the distance from the baseline above to the baseline
 * below is simply: the glue between + \baselineskip of the group the lower line is set in.
 *   before the heading:  beforeskip + \baselineskip(style)       (\Large: 18pt at 10pt)
 *   after the heading:   afterskip  + \baselineskip(\normalsize) (the group has ended)
 * A CSS line box puts the baseline (line-height / 2 + (ascent - descent) / 2) below its top, which is
 * how the margins below are derived from those two distances.
 *
 * A run-in heading (\paragraph, \subparagraph: afterskip -1em) is the start of the next paragraph:
 * \@xsect's \everypar removes the \parindent box, sets the head (style, then \hskip 1em =
 * -afterskip) and the paragraph goes on. Only the beforeskip separates it from the lines above.
 */

/** one \@startsection skip: natural length, stretch, shrink (ex of \normalsize) */
export type Skip = [natural: number, plus: number, minus: number]

interface SectionSpec {
  /** the style's size command */
  size: 'normalsize' | 'large' | 'Large'
  /** |beforeskip| (the sign only decides whether the next paragraph is indented) and afterskip, in ex */
  before: Skip
  after: Skip
  /** a run-in head: afterskip is -1em; the indent before it */
  runIn?: boolean
  indent?: 'parindent' | '0'
}

export const SECTION_SPECS: Record<'section' | 'subsection' | 'subsubsection' | 'paragraph' | 'subparagraph', SectionSpec> = {
  // \@startsection{section}{1}{\z@}{-3.5ex \@plus -1ex \@minus -.2ex}{2.3ex \@plus.2ex}{\normalfont\Large\bfseries}
  section: { size: 'Large', before: [3.5, 1, 0.2], after: [2.3, 0.2, 0] },
  // {subsection}{2}{\z@}{-3.25ex\@plus -1ex \@minus -.2ex}{1.5ex \@plus .2ex}{\normalfont\large\bfseries}
  subsection: { size: 'large', before: [3.25, 1, 0.2], after: [1.5, 0.2, 0] },
  // {subsubsection}{3}{\z@}{-3.25ex\@plus -1ex \@minus -.2ex}{1.5ex \@plus .2ex}{\normalfont\normalsize\bfseries}
  subsubsection: { size: 'normalsize', before: [3.25, 1, 0.2], after: [1.5, 0.2, 0] },
  // {paragraph}{4}{\z@}{3.25ex \@plus1ex \@minus.2ex}{-1em}{\normalfont\normalsize\bfseries}
  paragraph: { size: 'normalsize', before: [3.25, 1, 0.2], after: [0, 0, 0], runIn: true, indent: '0' },
  // {subparagraph}{5}{\parindent}{3.25ex \@plus1ex \@minus .2ex}{-1em}{\normalfont\normalsize\bfseries}
  subparagraph: { size: 'normalsize', before: [3.25, 1, 0.2], after: [0, 0, 0], runIn: true, indent: 'parindent' },
}

/** size10/11/12.clo: font size and \baselineskip (pt) of the commands the headings use, and \topskip */
export interface StdSize {
  body: number
  normalsize: [number, number]
  large: [number, number]
  Large: [number, number]
  LARGE: [number, number]
  huge: [number, number]
  Huge: [number, number]
  small: [number, number]
  footnotesize: [number, number]
  topskip: number
  parindent: number
  /** the x-height and quad (pt) of the body font (cmr10 at 10 / 10.95pt, cmr12 at 12pt) */
  ex: number
  em: number
}

export const STD_SIZE: Record<10 | 11 | 12, StdSize> = {
  10: { body: 10, normalsize: [10, 12], large: [12, 14], Large: [14.4, 18], LARGE: [17.28, 22], huge: [20.74, 25], Huge: [24.88, 30], small: [9, 11], footnotesize: [8, 9.5], topskip: 10, parindent: 15, ex: 0.430555 * 10, em: 1.000003 * 10 },
  11: { body: 10.95, normalsize: [10.95, 13.6], large: [12, 14], Large: [14.4, 18], LARGE: [17.28, 22], huge: [20.74, 25], Huge: [24.88, 30], small: [10, 12], footnotesize: [9, 11], topskip: 11, parindent: 17, ex: 0.430555 * 10.95, em: 1.000003 * 10.95 },
  12: { body: 12, normalsize: [12, 14.5], large: [14.4, 18], Large: [17.28, 22], LARGE: [20.74, 25], huge: [24.88, 30], Huge: [24.88, 30], small: [10.95, 13.6], footnotesize: [10, 12], topskip: 12, parindent: 18, ex: 0.430556 * 12, em: 0.9791565 * 12 },
}

export const PX = 96 / 72.27

/**
 * (ascent - descent) / 2 of the Latin Modern face used at `pt` (em), from the fonts' hhea tables:
 * in a line box of height L the baseline is L/2 + this * size below the top.
 */
export function halfDiff(pt: number, bold: boolean): number {
  const d = pt < 5.5 ? 5 : pt < 6.5 ? 6 : pt < 7.5 ? 7 : pt < 8.5 ? 8 : pt < 9.5 ? 9 : pt < 11.5 ? 10 : pt < 15.5 ? 12 : 17
  const reg: Record<number, number> = { 5: 0.4115, 6: 0.4135, 7: 0.416, 8: 0.4165, 9: 0.418, 10: 0.4185, 12: 0.4235, 17: 0.4195 }
  // LM17 bold is lmroman12-bold, LM5 and LM6 bold are lmroman7-bold
  const bd: Record<number, number> = { 5: 0.421, 6: 0.421, 7: 0.421, 8: 0.415, 9: 0.4185, 10: 0.419, 12: 0.424, 17: 0.424 }
  return (bold ? bd : reg)[d]
}

/** distance (pt) from the top of a line box (height L) to its baseline, for a font of size s */
export const above = (L: number, s: number, bold = false) => L / 2 + halfDiff(s, bold) * s
/** and from the baseline to the bottom */
export const below = (L: number, s: number, bold = false) => L / 2 - halfDiff(s, bold) * s

/** the ex-based skip in pt for a body size */
export const skipPt = (sk: Skip, z: StdSize): Skip => [sk[0] * z.ex, sk[1] * z.ex, sk[2] * z.ex]

export interface HeadingPlan {
  /** font size and \baselineskip (pt) of the heading */
  size: number
  lineHeight: number
  /** CSS margins (pt) between a body line above / below and the heading's line box */
  marginTop: number
  marginBottom: number
  /** glue above and below as TeX sets it (pt): natural, stretch, shrink */
  glueAbove: Skip
  glueBelow: Skip
  /** where a heading at the top of a page is: margin-top (pt) that puts its baseline at \topskip */
  topAdj: number
}

/**
 * The layout of a displayed heading (\section, \subsection, \subsubsection) among body lines of the
 * size's \normalsize: margins that give TeX's baseline-to-baseline distances.
 */
export function planHeading(name: 'section' | 'subsection' | 'subsubsection', z: StdSize): HeadingPlan {
  const sp = SECTION_SPECS[name]
  const [s, bs] = z[sp.size]
  const [bodyS, bodyBS] = z.normalsize
  const before = skipPt(sp.before, z)
  const after = skipPt(sp.after, z)
  // above: baseline to baseline = |beforeskip| + \baselineskip(heading)
  const marginTop = before[0] + bs - above(bs, s, true) - below(bodyBS, bodyS)
  // below: afterskip + \baselineskip(\normalsize)
  const marginBottom = after[0] + bodyBS - below(bs, s, true) - above(bodyBS, bodyS)
  // at the top of a page the glue is discarded and the first box sits \topskip below the top (or its height if more:
  // 0.694 em is the ascender height of cmbx)
  const base = Math.max(z.topskip, 0.69444 * s)
  return { size: s, lineHeight: bs, marginTop, marginBottom, glueAbove: before, glueBelow: after, topAdj: above(bs, s, true) - base }
}

export interface RunInPlan {
  /** the beforeskip (pt), natural / stretch / shrink: baseline to baseline it is this + \baselineskip, and the paragraph's own line box makes up the baselineskip */
  glueAbove: Skip
  /** \hskip -afterskip (-1em of the body font) after the head, and the indent before it */
  gap: number
  indent: number
}

/** \paragraph and \subparagraph: the head starts the paragraph that follows */
export function planRunIn(name: 'paragraph' | 'subparagraph', z: StdSize): RunInPlan {
  const sp = SECTION_SPECS[name]
  return { glueAbove: skipPt(sp.before, z), gap: z.em, indent: sp.indent === 'parindent' ? z.parindent : 0 }
}

/**
 * A heading right after a heading: \@startsection skips \addvspace{beforeskip} while \if@nobreak holds (set by
 * \@afterheading), so what is left is the first one's afterskip: baseline to baseline, afterskip + the second's
 * \baselineskip. The margin (pt) between the two line boxes.
 */
export function planHeadingAfterHeading(first: 'section' | 'subsection' | 'subsubsection', second: 'section' | 'subsection' | 'subsubsection', z: StdSize): number {
  const [s1, bs1] = z[SECTION_SPECS[first].size]
  const [s2, bs2] = z[SECTION_SPECS[second].size]
  return skipPt(SECTION_SPECS[first].after, z)[0] + bs2 - below(bs1, s1, true) - above(bs2, s2, true)
}

/**
 * \maketitle of article.cls (not twocolumn, not titlepage):
 *
 *   \newpage \null \vskip 2em
 *   \begin{center}
 *     {\LARGE \@title \par}  \vskip 1.5em
 *     {\large \lineskip .5em \begin{tabular}[t]{c} \@author \end{tabular}\par}  \vskip 1em
 *     {\large \@date}
 *   \end{center} \par \vskip 1.5em
 *
 * Distances between baselines, checked against the page's vertical list (\tracingoutput, \showbox):
 *   first line (\null) at \topskip; title: 2em + \baselineskip(\LARGE); authors: 1.5em + \baselineskip(\large)
 *   (the tabular's rows are \baselineskip apart, its depth is .3\baselineskip below the last row);
 *   date: depth of the tabular + 1em + \lineskip (1pt; \baselineskip(\normalsize) is smaller than depth +
 *   height) + the date's height; then \end{center} adds \topsep+\partopsep and \vskip 1.5em.
 */
export interface TitlePlan {
  title: { size: number; lineHeight: number; marginTop: number }
  author: { size: number; lineHeight: number; marginTop: number }
  date: { size: number; lineHeight: number; marginTop: number }
  /** distance (pt) from the last baseline of the block to the next block's: glue (without that block's \baselineskip) */
  afterGlue: number
  /** \topsep + \partopsep (pt): natural, plus, minus (a list, \begin{center}, quotation) */
  topsep: Skip
}

/** \topsep + \partopsep of size10/11/12.clo at \normalsize */
export const TOPSEP: Record<10 | 11 | 12, Skip> = { 10: [10, 3, 5], 11: [12, 4, 6], 12: [13, 6, 8] }

export function planTitle(z: StdSize, zk: 10 | 11 | 12): TitlePlan {
  const [sL, bsL] = z.LARGE
  const [sl, bsl] = z.large
  const em = z.em
  const topsep = TOPSEP[zk]
  return {
    title: { size: sL, lineHeight: bsL, marginTop: z.topskip + 2 * em + bsL - above(bsL, sL) },
    author: { size: sl, lineHeight: bsl, marginTop: 1.5 * em + bsl - below(bsL, sL) - above(bsl, sl) },
    // the author box (n rows) is CSS-tall n * \baselineskip, TeX's tabular is (n-1) * \baselineskip + .3 \baselineskip deep
    date: { size: sl, lineHeight: bsl, marginTop: above(bsl, sl) - 0.7 * bsl + em + 1 + 0.683 * sl - above(bsl, sl) },
    afterGlue: topsep[0] + 1.5 * em,
    topsep,
  }
}

/** the \small abstract: heading to first line is \topsep+\partopsep - .5em (of bold \small, \vspace{-.5em}) + \baselineskip */
export function planAbstract(z: StdSize, zk: 10 | 11 | 12) {
  const [ss, bss] = z.small
  // quad of cmbx9 (1.183319), cmbx10 (1.149994) at \small's size
  const quadBx = ss < 9.5 ? 1.183319 * ss : 1.149994 * ss
  const ts = TOPSEP[zk]
  return { size: ss, lineHeight: bss, headGap: ts[0] - 0.5 * quadBx, topsep: ts }
}

/**
 * \chapter of report.cls and book.cls (\@makechapterhead, \@makeschapterhead):
 *
 *   \clearpage (\cleardoublepage in book) \thispagestyle{plain} \@afterindentfalse
 *   \vspace*{50\p@}
 *   {\parindent \z@ \raggedright \normalfont
 *     \huge\bfseries \@chapapp\space \thechapter \par\nobreak \vskip 20\p@     (numbered chapters only)
 *     \interlinepenalty\@M \Huge \bfseries #1\par\nobreak \vskip 40\p@}
 *
 * \vspace* is an empty \vbox{} (the page's first box, so at \topskip) and a glue that is not discarded:
 * the first baseline is \topskip + 50pt + \baselineskip of its size below the top of the text area.
 */
export interface ChapterPlan {
  tag: { size: number; lineHeight: number }
  title: { size: number; lineHeight: number }
  /** margin-top (pt) of the heading at the top of a page, with and without the "Chapter N" line */
  marginTop: number
  marginTopStar: number
  /** between the "Chapter N" line and the title (pt) */
  tagGap: number
  /** below the title: 40pt and the first line's baselineskip */
  marginBottom: number
  /** \vskip 40pt then a heading that has no beforeskip right after one: its margin-top (pt) per section level */
  after: Record<'section' | 'subsection' | 'subsubsection', number>
}

export function planChapter(z: StdSize): ChapterPlan {
  const [sh, bsh] = z.huge
  const [sH, bsH] = z.Huge
  const [nS, nBS] = z.normalsize
  const top = z.topskip + 50
  const bTitle = below(bsH, sH, true)
  const after = (k: 'section' | 'subsection' | 'subsubsection') => {
    const [s, bs] = z[SECTION_SPECS[k].size]
    return 40 + bs - bTitle - above(bs, s, true)
  }
  return {
    tag: { size: sh, lineHeight: bsh },
    title: { size: sH, lineHeight: bsH },
    marginTop: top + bsh - above(bsh, sh, true),
    marginTopStar: top + bsH - above(bsH, sH, true),
    tagGap: 20 + bsH - below(bsh, sh, true) - above(bsH, sH, true),
    marginBottom: 40 + below(nBS, nS) - bTitle,
    after: { section: after('section'), subsection: after('subsection'), subsubsection: after('subsubsection') },
  }
}
