/*
 * Line breaking as TeX does it (The TeXbook ch. 14, TeX: The Program §813-890).
 *
 * A justified paragraph is turned into TeX's list of boxes (words, inline math), glue (interword
 * spaces with the stretch and shrink of the font, scaled by the space factor) and penalties
 * (hyphenation points from Knuth's patterns, explicit hyphens, forced breaks). Breaks are chosen
 * for the whole paragraph at once by minimising demerits: a first pass without hyphenation at
 * \pretolerance, a second with it at \tolerance. Each line's glue is then set to fill \hsize
 * exactly, stretching or shrinking every space by its share, as TeX's \hbox to\hsize does.
 *
 * In the page the result is drawn with decorations: a <br> at each break (a "-" before it at a
 * hyphenation point) and each space's width as word-spacing. The document itself is not changed.
 */
import { Extension } from '@tiptap/core'
import { registerPass, scheduleLayout, observeSize, measure } from './layout'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { PATTERNS, EXCEPTIONS } from './hyphen-patterns'
import { TFM_CHARS } from './tfm-metrics'

/* ------------------------------------------------------------ hyphenation */

let patternTable: Map<string, number[]> | null = null
let exceptionTable: Map<string, number[]> | null = null

function loadPatterns() {
  patternTable = new Map()
  for (const p of PATTERNS.split(' ')) {
    const letters = p.replace(/\d/g, '')
    const digits: number[] = new Array(letters.length + 1).fill(0)
    let i = 0
    for (const ch of p) {
      if (/\d/.test(ch)) digits[i] = Number(ch)
      else i++
    }
    patternTable.set(letters, digits)
  }
  exceptionTable = new Map()
  for (const e of EXCEPTIONS.split(' ')) {
    const pts: number[] = []
    let n = 0
    for (const ch of e) {
      if (ch === '-') pts.push(n)
      else n++
    }
    exceptionTable.set(e.replace(/-/g, ''), pts)
  }
}

/** TeX's \lefthyphenmin and \righthyphenmin for English */
export const LEFT_HYPHEN_MIN = 2
export const RIGHT_HYPHEN_MIN = 3

/**
 * Where TeX may hyphenate a word of letters (Liang's algorithm with Knuth's hyphen.tex):
 * the number of letters before each permitted hyphen.
 */
export function hyphenPoints(word: string): number[] {
  if (!patternTable) loadPatterns()
  const w = word.toLowerCase()
  const n = w.length
  if (n < LEFT_HYPHEN_MIN + RIGHT_HYPHEN_MIN || !/^[a-z]+$/.test(w)) return []
  const exc = exceptionTable!.get(w)
  if (exc) return exc.filter((k) => k >= LEFT_HYPHEN_MIN && n - k >= RIGHT_HYPHEN_MIN)
  const s = `.${w}.`
  const pts = new Array(s.length + 1).fill(0)
  for (let i = 0; i < s.length; i++) {
    for (let j = i + 1; j <= s.length; j++) {
      const d = patternTable!.get(s.slice(i, j))
      if (d) for (let k = 0; k < d.length; k++) if (d[k] > pts[i + k]) pts[i + k] = d[k]
    }
  }
  // pts[k + 1] is the value between letters k-1 and k of the word (the leading '.' shifts by one)
  const out: number[] = []
  for (let k = LEFT_HYPHEN_MIN; k <= n - RIGHT_HYPHEN_MIN; k++) if (pts[k + 1] % 2 === 1) out.push(k)
  return out
}

/* -------------------------------------------------------------- the lists */

export type Item =
  /** cw: the width the browser draws the box at, when it is not TeX's */
  /** ms: a piece of an inline formula (between the places TeX may break it); h, d: its height and depth (px), as TeX has them */
  | { k: 'box'; w: number; cw?: number; ms?: MathSeg; h?: number; d?: number }
  /** glue: natural width, stretch, shrink; fil = infinite stretch; pos = the space character in the document; cw: drawn width */
  | { k: 'glue'; w: number; y: number; z: number; fil?: boolean; pos?: number; adv?: number; nobreak?: boolean; carry?: boolean; cw?: number }
  /** penalty: w = width added at a break (the hyphen); f = flagged (a discretionary); hy = only in the second pass; mb: after an operator of a formula;
   *  next: where the line after a forced break (\\) starts */
  | { k: 'pen'; w: number; p: number; f?: boolean; hy?: boolean; pos?: number; final?: boolean; mb?: MathBreak; next?: number }

/** a piece of an inline formula: the formula's position and the px of 1mu (its glue stretches with the line the piece is on) */
export interface MathSeg {
  pos: number
  mu: number
}

/** a place TeX may break an inline formula: after the top-level binary operator or relation drawn by child `cut` of MathLive's .ML__base */
export interface MathBreak {
  pos: number
  cut: number
}

export interface Params {
  pretolerance: number
  tolerance: number
  linepenalty: number
  hyphenpenalty: number
  exhyphenpenalty: number
  adjdemerits: number
  doublehyphendemerits: number
  finalhyphendemerits: number
  binoppenalty: number
  relpenalty: number
}

/** LaTeX's defaults (latex.ltx, plain.tex) */
export const LATEX_PARAMS: Params = {
  pretolerance: 100,
  tolerance: 200,
  linepenalty: 10,
  hyphenpenalty: 50,
  exhyphenpenalty: 50,
  adjdemerits: 10000,
  doublehyphendemerits: 10000,
  finalhyphendemerits: 5000,
  binoppenalty: 700,
  relpenalty: 500,
}

const INF_BAD = 10000
const AWFUL = 0x3fffffff

/** TeX's badness (§108): about 100 (t/s)^3, computed as TeX does */
export function badness(t: number, s: number): number {
  if (t <= 0) return 0
  if (s <= 0) return INF_BAD
  const r = Math.floor((t * 297) / s)
  if (r > 1290) return INF_BAD
  return Math.floor((r * r * r + 0x20000) / 0x40000)
}

interface Active {
  idx: number
  fit: number
  total: number
  hyph: boolean
  prev: Active | null
  line: number
}

export interface Line {
  /** item index the line starts at (after discarding) and the break item that ends it */
  start: number
  end: number
  /** glue set: ratio and whether it stretches (>0) or shrinks (<0); fil when infinite glue takes the stretch */
  ratio: number
  sign: 1 | -1 | 0
  fil: boolean
  badness: number
}

/**
 * Chooses the breaks of a paragraph (§813ff). Returns the lines, or null if there are no items.
 * width: \hsize; the first line's indent is a box in the list.
 */
export function breakParagraph(items: Item[], width: number, P: Params = LATEX_PARAMS): { lines: Line[]; pass: number } | null {
  if (!items.length) return null
  const n = items.length
  // running totals before item i
  const W = new Float64Array(n + 1)
  const Y = new Float64Array(n + 1)
  const Z = new Float64Array(n + 1)
  const F = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) {
    const it = items[i]
    W[i + 1] = W[i] + (it.k === 'pen' ? 0 : it.w)
    Y[i + 1] = Y[i] + (it.k === 'glue' && !it.fil ? it.y : 0)
    Z[i + 1] = Z[i] + (it.k === 'glue' ? it.z : 0)
    F[i + 1] = F[i] + (it.k === 'glue' && it.fil ? 1 : 0)
  }
  /** first item of a line that follows a break at b: glue and penalties after a break are discarded */
  const startAfter = (b: number) => {
    if (b < 0) return 0
    let s = b + 1
    while (s < n && items[s].k !== 'box' && !(items[s].k === 'pen' && (items[s] as { p: number }).p <= -10000)) s++
    return s
  }
  const measure = (a: number, b: number) => {
    const s = startAfter(a)
    const it = items[b]
    const L = W[b] - W[s] + (it.k === 'pen' ? it.w : 0)
    return { s, L, Y: Y[b] - Y[s], Z: Z[b] - Z[s], F: F[b] - F[s] }
  }

  const tryPass = (threshold: number, second: boolean, finalPass: boolean): Active | null => {
    let actives: Active[] = [{ idx: -1, fit: 2, total: 0, hyph: false, prev: null, line: 0 }]
    for (let b = 0; b < n; b++) {
      const it = items[b]
      let pi = 0
      let flagged = false
      if (it.k === 'glue') {
        if (b === 0 || items[b - 1].k !== 'box' || it.nobreak) continue
      } else if (it.k === 'pen') {
        if (it.p >= 10000 || (it.hy && !second)) continue
        pi = it.p
        flagged = !!it.f
      } else continue
      const best = [AWFUL, AWFUL, AWFUL, AWFUL]
      const from: (Active | null)[] = [null, null, null, null]
      let minD = AWFUL
      const keep: Active[] = []
      for (let ai = 0; ai < actives.length; ai++) {
        const a = actives[ai]
        const m = measure(a.idx, b)
        const short = width - m.L
        let bad: number
        let fit: number
        if (short > 0) {
          if (m.F > 0) {
            bad = 0
            fit = 2
          } else {
            bad = badness(short, m.Y)
            fit = bad > 99 ? 0 : bad > 12 ? 1 : 2
          }
        } else if (short < 0) {
          bad = -short > m.Z + 1e-9 ? INF_BAD + 1 : badness(-short, m.Z)
          fit = bad > 12 ? 3 : 2
        } else {
          bad = 0
          fit = 2
        }
        let artificial = false
        let deactivate = false
        if (bad > INF_BAD || pi <= -10000) {
          // §854: in the final pass, an overfull line is accepted when nothing else is left
          if (finalPass && minD === AWFUL && ai === actives.length - 1 && keep.length === 0 && bad > INF_BAD) artificial = true
          else if (bad > threshold) continue // deactivated
          deactivate = true
        } else if (bad > threshold) {
          keep.push(a)
          continue
        }
        let d: number
        if (artificial) d = 0
        else {
          d = P.linepenalty + bad
          d = Math.abs(d) >= 10000 ? 100000000 : d * d
          if (pi !== 0) {
            if (pi > 0) d += pi * pi
            else if (pi > -10000) d -= pi * pi
          }
          if (flagged && a.hyph) d += it.k === 'pen' && it.final ? P.finalhyphendemerits : P.doublehyphendemerits
          if (Math.abs(fit - a.fit) > 1) d += P.adjdemerits
        }
        d += a.total
        if (d <= best[fit]) {
          best[fit] = d
          from[fit] = a
          if (d < minD) minD = d
        }
        if (!deactivate) keep.push(a)
      }
      actives = keep
      if (minD < AWFUL) {
        const lim = minD + P.adjdemerits
        for (let f = 0; f < 4; f++) {
          if (best[f] <= lim && from[f]) actives.push({ idx: b, fit: f, total: best[f], hyph: flagged, prev: from[f], line: from[f]!.line + 1 })
        }
      }
      if (!actives.length) return null
    }
    // the last item is the forced break ending the paragraph: the active nodes there are the candidates
    let bestA: Active | null = null
    for (const a of actives) if (a.idx === n - 1 && (!bestA || a.total < bestA.total)) bestA = a
    return bestA
  }

  let end: Active | null = null
  let pass = 1
  if (P.pretolerance >= 0) end = tryPass(P.pretolerance, false, false)
  if (!end) {
    pass = 2
    end = tryPass(P.tolerance, true, true)
  }
  if (!end) return null
  const breaks: number[] = []
  for (let a: Active | null = end; a && a.idx >= 0; a = a.prev) breaks.unshift(a.idx)
  const lines: Line[] = []
  let prev = -1
  for (const b of breaks) {
    const m = measure(prev, b)
    const short = width - m.L
    let ratio = 0
    let sign: 1 | -1 | 0 = 0
    let fil = false
    let bad = 0
    if (short > 0) {
      if (m.F > 0) {
        fil = true
        sign = 1
        ratio = short / m.F
      } else if (m.Y > 0) {
        sign = 1
        ratio = short / m.Y
        bad = badness(short, m.Y)
      } else bad = INF_BAD
    } else if (short < 0 && m.Z > 0) {
      sign = -1
      ratio = Math.min(1, -short / m.Z)
      bad = -short > m.Z ? INF_BAD + 1 : badness(-short, m.Z)
    }
    lines.push({ start: m.s, end: b, ratio, sign, fil, badness: bad })
    prev = b
  }
  return { lines, pass }
}

/** the width each glue item of a line is set to (by item index) */
export function glueWidths(items: Item[], line: Line): Map<number, number> {
  const out = new Map<number, number>()
  for (let i = line.start; i < line.end; i++) {
    const g = items[i]
    if (g.k !== 'glue') continue
    let w = g.w
    if (line.sign > 0) {
      if (line.fil) w += g.fil ? line.ratio : 0
      else w += g.fil ? 0 : line.ratio * g.y
    } else if (line.sign < 0) w -= line.ratio * g.z
    out.set(i, w)
  }
  return out
}

/* ---------------------------------------------------------- font metrics */

/** \fontdimen 2-4 and 7 (space, stretch, shrink, extra space) of the cm fonts, in em of their size */
const TFM: Record<string, [number, number, number, number]> = {
  cmr5: [0.472229, 0.208338, 0.138891, 0.138891],
  cmr6: [0.416661, 0.194443, 0.129628, 0.129628],
  cmr7: [0.384923, 0.184525, 0.123016, 0.123016],
  cmr8: [0.354172, 0.177086, 0.118057, 0.118057],
  cmr9: [0.34259, 0.171295, 0.114197, 0.114197],
  cmr10: [0.333334, 0.166667, 0.111112, 0.111112],
  cmr12: [0.3263855, 0.163193, 0.108795, 0.108795],
  cmr17: [0.3018875, 0.156731, 0.104487, 0.104487],
  cmbx5: [0.516657, 0.241663, 0.161108, 0.161108],
  cmbx6: [0.468516, 0.224998, 0.149999, 0.149999],
  cmbx7: [0.434126, 0.213096, 0.142064, 0.142064],
  cmbx8: [0.408337, 0.204168, 0.136112, 0.136112],
  cmbx9: [0.39444, 0.19722, 0.13148, 0.13148],
  cmbx10: [0.383331, 0.191666, 0.127777, 0.127777],
  cmbx12: [0.375, 0.1875, 0.125, 0.125],
  cmti7: [0.426989, 0.176193, 0.117462, 0.117462],
  cmti8: [0.384029, 0.164583, 0.109722, 0.109722],
  cmti9: [0.36729, 0.15741, 0.104939, 0.104939],
  cmti10: [0.357776, 0.153333, 0.1022215, 0.1022215],
  cmti12: [0.350003, 0.150002, 0.100001, 0.100001],
  cmbxti10: [0.414441, 0.176664, 0.117777, 0.117777],
  cmsl10: [0.333334, 0.166667, 0.111112, 0.111112],
  cmsl12: [0.3263855, 0.163193, 0.108795, 0.108795],
  cmcsc10: [0.377774, 0.174998, 0.116666, 0.116666],
  cmtt8: [0.531258, 0, 0, 0.531258],
  cmtt9: [0.524994, 0, 0, 0.524994],
  cmtt10: [0.524996, 0, 0, 0.524996],
  cmtt12: [0.514584, 0, 0, 0.514584],
}

interface Font {
  /** canvas font string */
  css: string
  upper: boolean
  px: number
  space: number
  stretch: number
  shrink: number
  extra: number
  /** the width the browser gives a space character in this font */
  adv: number
  /** the drawn width of a no-break space (Latin Modern's is wider than its space) */
  nbsp: number
  hyphen: number
  /** false if the face is not loaded yet (measuring would use a fallback) */
  ready: boolean
  /** the cm font whose TFM widths, kerns and ligatures TeX would set this text with */
  tfm: string | null
}

/** the cm font TeX uses for a Latin Modern family at a weight and style */
function tfmName(family: string, bold: boolean, italic: boolean, pt: number): string | null {
  const fam = family.split(',')[0].trim().replace(/^["']|["']$/g, '')
  if (fam === 'CMU Typewriter') return pt < 8.5 ? 'cmtt8' : pt < 9.5 ? 'cmtt9' : pt < 11 ? 'cmtt10' : 'cmtt12'
  if (fam === 'LM Caps') return 'cmcsc10'
  if (fam === 'LM Slanted') return 'cmsl10'
  const m = /^LM(\d+)$/.exec(fam)
  const d = m ? Number(m[1]) : fam === 'CMU' ? 10 : null
  if (d === null) return null
  if (bold && italic) return 'cmbxti10'
  if (bold) return `cmbx${d >= 12 ? 12 : d}`
  if (italic) return `cmti${d >= 12 ? 12 : Math.max(7, d)}`
  return `cmr${d}`
}

let ctx: CanvasRenderingContext2D | null = null
/** set by the plugin: lay paragraphs out again once a font they wait for has loaded */
let fontsLoaded: (() => void) | null = null
const fontCache = new Map<string, Font>()

function fontOf(el: Element): Font {
  const cs = getComputedStyle(el)
  const caps = cs.fontVariantCaps === 'small-caps' ? 'small-caps ' : ''
  const css = `${cs.fontStyle} ${caps}${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
  const key = `${css}|${cs.textTransform}|${cs.letterSpacing}`
  const hit = fontCache.get(key)
  if (hit && hit.ready) return hit
  ctx ??= document.createElement('canvas').getContext('2d')!
  ctx.font = css
  ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing
  const px = parseFloat(cs.fontSize)
  const bold = parseInt(cs.fontWeight) >= 600
  const italic = cs.fontStyle !== 'normal'
  const name = tfmName(cs.fontFamily, bold, italic, (px * 72.27) / 96)
  const adv = ctx.measureText(' ').width
  const nbsp = ctx.measureText('\u00a0').width
  // fonts we have no TeX metrics for: glue from the space of the face itself, in cmr10's proportions
  const [sp, st, sh, ex] = name && TFM[name] ? TFM[name].map((v) => v * px) : [adv, adv / 2, adv / 3, adv / 3]
  const f: Font = {
    css,
    upper: cs.textTransform === 'uppercase',
    px,
    space: sp,
    stretch: st,
    shrink: sh,
    extra: ex,
    adv,
    nbsp,
    hyphen: name && TFM_CHARS[name] ? TFM_CHARS[name].w[45] * px : ctx.measureText('-').width,
    tfm: name && TFM_CHARS[name] ? name : null,
    ready: document.fonts ? document.fonts.check(css) : true,
  }
  // a face already loaded fires no 'loadingdone' when a new size or style of it is first asked for: measure again when it is ready
  if (!f.ready) document.fonts.load(css).then(() => fontsLoaded?.(), () => {})
  fontCache.set(key, f)
  return f
}

/** what the browser draws a piece of text as */
function drawnWidth(f: Font, s: string) {
  ctx!.font = f.css
  return ctx!.measureText(f.upper ? s.toUpperCase() : s).width
}

/** OT1 positions of the characters that are not at their ASCII code in cm's text fonts */
const OT1: Record<string, number> = {
  '\u2019': 0o47, "'": 0o47, '\u2018': 0o140, '`': 0o140, '\u201c': 0o134, '\u201d': 0o42, '\u2013': 0o173, '\u2014': 0o174,
  'ß': 0o31, 'æ': 0o32, 'œ': 0o33, 'ø': 0o34, 'Æ': 0o35, 'Œ': 0o36, 'Ø': 0o37, 'ı': 0o20, 'ȷ': 0o21,
  '¡': 0o74, '¿': 0o76, '\ufb00': 0o13, '\ufb01': 0o14, '\ufb02': 0o15, '\ufb03': 0o16, '\ufb04': 0o17,
}

function ot1(ch: string, tt: boolean): number | null {
  if (!tt && ch in OT1) return OT1[ch]
  let c = ch.charCodeAt(0)
  // an accented letter is the letter with an accent over it (\accent): the letter's width
  if (c > 127) c = ch.normalize('NFD').charCodeAt(0)
  if (c < 33 || c > 126) return null
  // cm's roman fonts have other characters at these ASCII positions
  if (!tt && '"<>\\_^{|}~'.includes(String.fromCharCode(c))) return null
  return c
}

/**
 * The width TeX gives a piece of text in a cm font: the TFM widths of its characters with the font's
 * ligatures and kerns, as TeX's main loop forms them. Null if a character is not in the font.
 */
function tfmWidth(name: string, px: number, s: string): number | null {
  const font = TFM_CHARS[name]
  const tt = name.startsWith('cmtt') || name.startsWith('cmitt')
  const codes: number[] = []
  for (const ch of s) {
    const c = ot1(ch, tt)
    if (c === null || font.w[c] < 0) return null
    codes.push(c)
  }
  let w = 0
  let cur = codes[0]
  for (let i = 1; i <= codes.length; i++) {
    const next = codes[i]
    const op = next === undefined ? undefined : font.lk[cur]?.find((o) => o[0] === next)
    if (op && op[1] === 1) {
      cur = op[2] // a ligature: it is the left character for what follows
      continue
    }
    w += font.w[cur] + (op ? op[2] : 0)
    cur = next
  }
  return w * px
}

/** the height and depth TeX gives a piece of text (px): the largest of its characters' in the TFM */
function textHD(f: Font, s: string): { h: number; d: number } {
  const name = f.tfm ?? 'cmr10'
  const font = TFM_CHARS[name]
  const tt = name.startsWith('cmtt') || name.startsWith('cmitt')
  let h = 0
  let d = 0
  for (const ch of f.upper ? s.toUpperCase() : s) {
    const c = ot1(ch, tt)
    let ht = 0.6944
    let cd = 0
    if (c !== null && font.w[c] >= 0) {
      ht = font.h[c]
      cd = font.d[c]
      // an accented letter (\accent): the accent (an acute's height) raised by what the letter has above the x-height
      if (ch.charCodeAt(0) > 127 && ch.normalize('NFD').length > 1) ht += font.h[19] - font.h[120]
    }
    if (ht > h) h = ht
    if (cd > d) d = cd
  }
  return { h: h * f.px, d: d * f.px }
}

/** the width TeX gives a piece of text, and what the browser draws it as */
function textWidth(f: Font, s: string): { w: number; cw: number } {
  const t = f.upper ? s.toUpperCase() : s
  const cw = drawnWidth(f, s)
  const w = f.tfm && t ? tfmWidth(f.tfm, f.px, t) : null
  return { w: w ?? cw, cw }
}

/**
 * How much wider TeX sets the text of a label drawn as one box (a theorem head, "Proof.") than the browser
 * draws it: the TFM widths of its words and the font's interword spaces, less the drawn ones.
 */
function texCorrection(el: Element): number {
  if (el.querySelector('math-field, .ML__latex, img, svg, .katex')) return 0
  let d = 0
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const host = n.parentElement
    if (!host || host.closest('.env-tag')) continue
    const f = fontOf(host)
    if (!f.tfm) continue
    const parts = (n.textContent ?? '').split(' ')
    for (const w of parts) if (w) d += textWidth(f, w).w - textWidth(f, w).cw
    d += (parts.length - 1) * (f.space - f.adv)
  }
  return d
}

/* ------------------------------------------------------ building the list */

/** \sfcode: 999 for capitals, 3000 after sentence-ending punctuation, 0 (no change) for closing marks */
function sfCode(ch: string): number {
  if (/[A-Z]/.test(ch)) return 999
  if (ch === '.' || ch === '?' || ch === '!') return 3000
  if (ch === ':') return 2000
  if (ch === ';') return 1500
  if (ch === ',') return 1250
  if (/[)\]'"’”]/.test(ch)) return 0
  return 1000
}

const isLetter = (c: string) => /[A-Za-z]/.test(c)

interface Piece {
  text: string
  font: Font
  /** document position of text[0] */
  pos: number
}

/**
 * Builds a paragraph's item list from what is fed to it in order: text (words in TFM widths with kerns and
 * ligatures, interword glue of the font with its space factor, hyphenation points), boxes (inline math,
 * marks) and forced breaks. Positions are whatever the caller wants to find the breaks by (document
 * positions, or character offsets into the text of a DOM element).
 */
export class ItemBuilder {
  items: Item[] = []
  sf = 1000
  /** false if a font was not loaded yet */
  ready = true
  /** the fixed gap after a theorem head, set by the caller and used by the next space */
  headGap = 0
  headFlex = false
  private word: Piece[] = []
  /** a word may follow glue only if TeX is to hyphenate it */
  private afterGlue = false

  /** ends the word being collected: its boxes and hyphenation penalties */
  flush() {
    const { items, word } = this
    if (!word.length) return
    const text = word.map((p) => p.text).join('')
    // break offsets within the word: after explicit hyphens, and hyphenation points of its letters
    const cuts = new Map<number, 'ex' | 'hy'>()
    for (let i = 0; i < text.length - 1; i++) if (text[i] === '-' && text[i + 1] !== '-' && i > 0) cuts.set(i + 1, 'ex')
    if (this.afterGlue && !text.includes('-')) {
      let a = 0
      while (a < text.length && !isLetter(text[a])) a++
      let b = a
      while (b < text.length && isLetter(text[b])) b++
      if (b > a && !/[A-Za-z0-9]/.test(text.slice(b))) for (const k of hyphenPoints(text.slice(a, b))) cuts.set(a + k, 'hy')
    }
    const offs = [...cuts.keys()].sort((x, y) => x - y)
    let at = 0
    const pieceAt = (o: number) => {
      let acc = 0
      for (const p of word) {
        if (o < acc + p.text.length) return { p, o: o - acc }
        acc += p.text.length
      }
      const last = word[word.length - 1]
      return { p: last, o: last.text.length }
    }
    // widths of the word up to each cut, so kerns and ligatures across a hyphenation point stay in
    const pre = (to: number) => {
      let acc = 0
      let w = 0
      let cw = 0
      for (const p of word) {
        const b = Math.min(to, acc + p.text.length)
        if (b > acc) {
          const m = textWidth(p.font, p.text.slice(0, b - acc))
          w += m.w
          cw += m.cw
        }
        acc += p.text.length
      }
      return { w, cw }
    }
    const boxes = (from: number, to: number) => {
      const a = pre(from)
      const b = pre(to)
      // the box's height and depth: its characters'
      let h = 0
      let d = 0
      let acc = 0
      for (const p of word) {
        const x = Math.max(from, acc)
        const y = Math.min(to, acc + p.text.length)
        if (y > x) {
          const m = textHD(p.font, p.text.slice(x - acc, y - acc))
          h = Math.max(h, m.h)
          d = Math.max(d, m.d)
        }
        acc += p.text.length
      }
      return { w: b.w - a.w, cw: b.cw - a.cw, h, d }
    }
    for (const o of [...offs, text.length]) {
      const bx = boxes(at, o)
      items.push({ k: 'box', w: bx.w, cw: bx.cw, h: bx.h, d: bx.d })
      if (o < text.length) {
        const { p, o: po } = pieceAt(o)
        const type = cuts.get(o)!
        items.push({ k: 'pen', w: type === 'hy' ? p.font.hyphen : 0, p: type === 'hy' ? LATEX_PARAMS.hyphenpenalty : LATEX_PARAMS.exhyphenpenalty, f: true, hy: type === 'hy', pos: p.pos + po })
      }
      at = o
    }
    this.word = []
    this.afterGlue = false
  }

  space(f: Font, at: number, nobreak: boolean) {
    this.flush()
    const { items } = this
    const last = items[items.length - 1]
    if (!last || last.k === 'glue') return // leading or doubled spaces
    if (this.headGap) {
      const pt = 96 / 72.27
      items.push({ k: 'glue', w: this.headGap, y: this.headFlex ? pt : 0, z: this.headFlex ? pt : 0, pos: at, adv: f.adv, nobreak: true })
      this.headGap = 0
      return
    }
    let { space: w, stretch: y, shrink: z } = f
    // a control space (~) is always a plain interword space
    const s = nobreak ? 1000 : this.sf
    if (s !== 1000) {
      if (s >= 2000) w += f.extra
      y = (y * s) / 1000
      z = (z * 1000) / s
    }
    items.push({ k: 'glue', w, y, z, pos: at, adv: nobreak ? f.nbsp : f.adv, nobreak })
    this.afterGlue = true
  }

  /** a run of text in one font whose first character is at position `at` */
  text(t: string, f: Font, at: number) {
    if (!f.ready) this.ready = false
    let i = 0
    while (i < t.length) {
      const c = t[i]
      if (c === ' ' || c === '\u00a0' || c === '\n' || c === '\t') {
        this.space(f, at + i, c === '\u00a0')
        i++
        continue
      }
      let j = i
      while (j < t.length && !/[ \u00a0\n\t]/.test(t[j])) {
        const code = sfCode(t[j])
        if (code) this.sf = code > 1000 && this.sf < 1000 ? 1000 : code
        j++
      }
      this.word.push({ text: t.slice(i, j), font: f, pos: at + i })
      i = j
    }
  }

  /** what is not text ends the word and the glue before it */
  interrupt() {
    this.flush()
    this.afterGlue = false
    this.headGap = 0
  }

  /** \\ and \newline: \hfil\break (next: where the next line starts) */
  hardBreak(next?: number) {
    this.interrupt()
    this.items.push({ k: 'pen', w: 0, p: 10000 }, { k: 'glue', w: 0, y: 0, z: 0, fil: true }, { k: 'pen', w: 0, p: -10000, next })
    this.sf = 1000
  }

  /** \unskip, then \penalty10000 \parfillskip \penalty-10000 (with TeX's final break counting as hyphenated) */
  finish(): Item[] | null {
    const { items } = this
    this.flush()
    if (!this.ready) return null
    while (items.length && items[items.length - 1].k === 'glue') items.pop()
    items.push({ k: 'pen', w: 0, p: 10000 }, { k: 'glue', w: 0, y: 0, z: 0, fil: true }, { k: 'pen', w: 0, p: -10000, f: true, final: true })
    return items
  }
}

/**
 * The item list of a paragraph node at `pos` (the position before it), measured with the fonts
 * the page uses. Returns null when something cannot be measured yet (fonts loading).
 */
export function paragraphItems(view: EditorView, node: PMNode, pos: number, el: HTMLElement, natural = false): Item[] | null {
  const b = new ItemBuilder()
  const items = b.items
  const pcs = getComputedStyle(el)
  const indent = parseFloat(pcs.textIndent) || 0
  // a run-in head floated beside the paragraph (amsart's "Abstract.", theorem heads) shortens its first line
  const r = document.createRange()
  r.selectNodeContents(el)
  const first = [...r.getClientRects()].find((x) => x.width > 0)
  const box = el.getBoundingClientRect()
  const intrude = first ? Math.max(0, first.left - box.left - (parseFloat(pcs.paddingLeft) || 0) - (parseFloat(pcs.borderLeftWidth) || 0) - indent) : 0
  // a floated head (amsart's "Abstract.", a theorem head, a run-in \\subsection): TeX's width of its text
  const floatHead = intrude > 0 ? (!el.previousElementSibling && el.parentElement?.classList.contains('env-body') ? el.parentElement.previousElementSibling : el.previousElementSibling) : null
  const fix = floatHead && getComputedStyle(floatHead).float !== 'none' ? texCorrection(floatHead) : 0
  // a negative indent (a description's first line starts \\itemindent before the list text) is a box of negative width
  // (natural: the text alone, set on one line, as in a tabular's cell; where it starts on its line is the cell's alignment)
  if (!natural && (indent + intrude > 0.01 || indent < -0.01)) items.push({ k: 'box', w: indent + intrude + fix, cw: indent + intrude })
  const amsthm = getComputedStyle(el).getPropertyValue('--amsthm').trim() === '1'
  // a floated theorem head: with amsthm its spaces and the 5pt gap after it are glue of the first line
  // (the float cannot stretch, so what they gain or lose is carried to the line's first space)
  const head = !el.previousElementSibling && el.parentElement?.classList.contains('env-body') ? el.parentElement.previousElementSibling : null
  const thm = head?.classList.contains('env-head') && intrude > 0 ? head.querySelector('.thm-head:not(.proof-head)') : null
  if (amsthm && thm) headGlue(items, thm)
  let labelText = ''
  let labelFont: Font = fontOf(el)
  node.forEach((child, offset) => {
    const at = pos + 1 + offset
    if (child.isText) {
      const dom = view.domAtPos(at + 1)
      const host = dom.node.nodeType === 3 ? dom.node.parentElement : (dom.node as Element)
      // a description's label is one hbox (\\descriptionlabel in \\@labels): unbreakable, its spaces natural, then
      // \\hskip\\labelsep (amsart ends the label with a colon)
      const label = host?.closest('.desc-label') as HTMLElement | null
      if (label) {
        labelText += child.text!
        labelFont = fontOf(host ?? el)
        if (!(offset + 1 < node.childCount && node.child(offset + 1).marks.some((m) => m.type.name === 'descLabel'))) {
          if (getComputedStyle(label, '::after').content.includes(':')) labelText += ':'
          const f = labelFont
          const parts = labelText.split(' ')
          const pad = parseFloat(getComputedStyle(label).paddingRight) || 0
          let w = (parts.length - 1) * f.space + pad
          let cw = (parts.length - 1) * f.adv + pad
          for (const x of parts) {
            if (!x) continue
            const m = textWidth(f, x)
            w += m.w
            cw += m.cw
          }
          b.interrupt()
          items.push({ k: 'box', w, cw, ...textHD(f, labelText) })
          b.sf = 1000
          labelText = ''
        }
        return
      }
      b.text(child.text!, fontOf(host ?? el), at)
      return
    }
    if (child.type.name === 'hardBreak') {
      b.hardBreak(at + 1)
      return
    }
    b.interrupt()
    const d = view.nodeDOM(at) as HTMLElement | null
    if (!d || !(d instanceof HTMLElement)) return
    const cs = getComputedStyle(d)
    if (child.type.name === 'mathInline') {
      // broken as TeX breaks it, also while it is edited (its parts are then edited in place)
      const m = inlineMath(d, parseFloat(getComputedStyle(el).fontSize))
      if (m) {
        // TeX's list: the formula's pieces with their glue, \binoppenalty or \relpenalty after an operator at
        // its top level (where a break discards the glue after it), then math-off (a zero box, so the space
        // after the formula can still break)
        for (const s of m.segs) {
          items.push({ k: 'box', w: s.w, cw: s.cw, ms: { pos: at, mu: m.mu }, h: m.h, d: m.d })
          if (s.y || s.z) items.push({ k: 'glue', w: 0, y: s.y, z: s.z, nobreak: true })
          if (s.op) {
            items.push({ k: 'pen', w: 0, p: s.op.rel ? LATEX_PARAMS.relpenalty : LATEX_PARAMS.binoppenalty, mb: { pos: at, cut: s.op.cut } })
            items.push({ k: 'glue', w: s.op.w, cw: s.op.cw, y: s.op.y, z: s.op.z, nobreak: true })
          }
        }
        if (items[items.length - 1].k !== 'box' || m.segs.length > 1) items.push({ k: 'box', w: 0 })
        b.sf = 1000
        return
      }
    }
    const w = d.getBoundingClientRect().width + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0)
    items.push(d.matches('.thm-head') || d.querySelector(':scope > .thm-head') ? { k: 'box', w: w + texCorrection(d), cw: w } : { k: 'box', w })
    // \footnote keeps the space factor of what precedes it; math sets 1000
    if (child.type.name !== 'footnote') b.sf = 1000
    // a theorem head ends with \\labelsep or amsthm's \\thm@headsep (5pt) and \\ignorespaces: the space after it is
    // that gap, fixed in LaTeX's \\newtheorem, 5pt plus1pt minus1pt (and the head's own spaces stretch) with amsthm
    const th = d.matches('.thm-head') ? d : d.querySelector('.thm-head')
    if (th) {
      b.headGap = (5 * 96) / 72.27
      b.headFlex = amsthm && !th.classList.contains('proof-head')
      if (b.headFlex) headGlue(items, th, true)
    }
  })
  return b.finish()
}

/** the style MathLive gives the spans it draws \\medmuskip and \\thickmuskip as (0.2222em and 0.2778em, rounded up) */
export const MED_SKIP = 'display:inline-block;width:0.23em'
export const THICK_SKIP = 'display:inline-block;width:0.28em'

/** LaTeX's \\DeclareMathSizes: the text, script and scriptscript sizes for a text size (pt) */
function mathSizes(pt: number): [number, number, number] {
  const t: [number, number, number][] = [[5, 5, 5], [6, 5, 5], [7, 5, 5], [8, 6, 5], [9, 6, 5], [10, 7, 5], [10.95, 8, 6], [12, 8, 6], [14.4, 10, 7], [17.28, 12, 10], [20.74, 14.4, 12], [24.88, 20.74, 14.4]]
  let best = t[0]
  for (const r of t) if (Math.abs(r[0] - pt) < Math.abs(best[0] - pt)) best = r
  return [pt, best[1], best[2]]
}

/** the cm roman design size LaTeX loads for a size (ot1cmr.fd) */
function cmr(pt: number) {
  const d = pt < 5.5 ? 5 : pt < 6.5 ? 6 : pt < 7.5 ? 7 : pt < 8.5 ? 8 : pt < 9.5 ? 9 : pt < 11 ? 10 : pt < 14 ? 12 : 17
  return `cmr${d}`
}

/**
 * An inline formula as TeX sets it in a paragraph (TeX: The Program §719ff, §761ff).
 *
 * Width: MathLive draws every style with the 10pt design of the cm fonts, scaled (scripts at 70% and 50%),
 * where TeX uses the design size nearest to each style's size (cmr12 at 12pt, cmr7 for a script at 10pt,
 * which is 14% wider than 70% of cmr10). Each glyph is given TeX's width: the TFM width for the roman
 * characters, and for the others its drawn advance scaled as cmr's widths scale between the designs.
 *
 * Glue: 4mu plus 2mu minus 4mu on each side of a binary operator and 5mu plus 5mu around a relation at
 * the formula's top level, 18mu being the quad of the math symbols font (the formula's font size).
 *
 * Breaks (§761, §767): after a binary operator or a relation at the top level, unless it ends the formula
 * or a relation follows it, TeX puts \binoppenalty or \relpenalty, where the line may break; the glue
 * after the operator is then discarded. MathLive draws a top-level operator as a child of .ML__base between
 * two spacer spans of its kind, so the formula is cut into pieces there (when `breakable`).
 *
 * Each piece: w, TeX's width (natural glue); cw, what the browser draws it at with the glue unstretched;
 * y, z: the stretch and shrink of its glue. op: the operator ending it and the glue after that.
 */
/**
 * The atoms of a formula's rendering (MathLive's .ML__base row), without the caret, which MathLive draws
 * as an element of its own: indices into this list name the places a formula is broken at, the same
 * whether the formula is being edited or not and wherever its caret is.
 */
export function mathAtoms(base: Element | null | undefined): HTMLElement[] {
  return base ? (Array.from(base.children) as HTMLElement[]).filter((c) => !c.classList.contains('ML__caret')) : []
}

function inlineMath(d: HTMLElement, textPx: number) {
  const mf = d.querySelector('math-field')
  const latex = mf?.shadowRoot?.querySelector('.ML__latex')
  const base = latex?.querySelector('.ML__base')
  if (!mf || !latex || !base) return null
  const em = parseFloat(getComputedStyle(base).fontSize)
  const mu = em / 18
  // the glyphs: TeX's widths for MathLive's
  const sizes = mathSizes((textPx * 72.27) / 96)
  ctx ??= document.createElement('canvas').getContext('2d')!
  const fixOf = (el: Element) => {
    let fix = 0
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = n.textContent ?? ''
      const host = n.parentElement
      if (!t.trim() || !host) continue
      const cs = getComputedStyle(host)
      const fs = parseFloat(cs.fontSize)
      const pt = sizes[fs > 0.85 * em ? 0 : fs > 0.6 * em ? 1 : 2]
      const px = (pt * 96) / 72.27
      const name = cmr(pt)
      ctx!.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
      const adv = ctx!.measureText(t).width
      const tfm = host.classList.contains('ML__cmr') ? tfmWidth(name, px, t) : null
      // math italic (cmmi) has the designs cmr has; the symbol fonts (cmsy, cmex) none above 10pt
      const design = host.classList.contains('ML__mathit') ? name : cmr(Math.min(pt, 10))
      fix += (tfm ?? (adv * px * TFM_CHARS[design].w[50]) / (fs * TFM_CHARS.cmr10.w[50])) - adv
    }
    return fix
  }
  const L = latex.getBoundingClientRect()
  // the formula's height and depth: MathLive's struts are TeX's box, the first as high as the formula, the second
  // down to its depth (none when it has no depth)
  const strut = latex.querySelector(':scope > .ML__strut')?.getBoundingClientRect()
  const bottom = latex.querySelector(':scope > .ML__strut--bottom')?.getBoundingClientRect()
  const h = strut ? strut.height : L.height
  const dp = strut && bottom ? Math.max(0, bottom.bottom - strut.bottom) : 0
  const kids = mathAtoms(base)
  // 1: a \medmuskip spacer, 2: a \thickmuskip one
  const kind = kids.map((c) => {
    const st = c.getAttribute('style')
    return st === MED_SKIP ? 1 : st === THICK_SKIP ? 2 : 0
  })
  const cuts = new Set<number>()
  for (let i = 1; i + 2 < kids.length; i++) {
    if (!kind[i] && kind[i - 1] && kind[i - 1] === kind[i + 1] && !kind[i + 2]) cuts.add(i)
  }
  type Op = { cut: number; rel: boolean; w: number; cw: number; y: number; z: number }
  const segs: { w: number; cw: number; y: number; z: number; op: Op | null }[] = []
  let start = 0
  let drawn = 0
  let med = 0
  let thick = 0
  let fix = 0
  const close = (end: number, op: Op | null) => {
    const span = end - start - drawn
    segs.push({
      w: span + (med * 4 + thick * 5) * mu + fix,
      cw: span + (med * 0.23 + thick * 0.28) * em,
      y: (med * 2 + thick * 5) * mu,
      z: med * 4 * mu,
      op,
    })
    drawn = med = thick = fix = 0
  }
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i]
    if (kind[i]) {
      if (cuts.has(i - 1)) continue // the glue after an operator where the formula may break
      drawn += c.getBoundingClientRect().width
      if (kind[i] === 1) med++
      else thick++
      continue
    }
    fix += fixOf(c)
    // a subscript without a superscript goes right after the nucleus, without its italic correction (§756),
    // which MathLive draws as the nucleus's right margin
    const prev = kids[i - 1] as HTMLElement | undefined
    if (c.classList.contains('ML__msubsup') && prev && !kind[i - 1] && prev.style.marginRight) {
      // the scripts' rows: a subscript is shifted down from MathLive's 3em strut (top above -3em), a superscript up
      const rows = Array.from(c.querySelectorAll<HTMLElement>(':scope > .ML__vlist-t > .ML__vlist-r > .ML__vlist > span'), (r) => parseFloat(r.style.top))
      if (rows.length && rows.every((t) => t > -3)) fix -= parseFloat(getComputedStyle(prev).marginRight) || 0
    }
    if (cuts.has(i)) {
      const rel = kind[i + 1] === 2
      close(c.getBoundingClientRect().right - L.left, { cut: i, rel, w: (rel ? 5 : 4) * mu, cw: (rel ? 0.28 : 0.23) * em, y: (rel ? 5 : 2) * mu, z: rel ? 0 : 4 * mu })
      start = kids[i + 2].getBoundingClientRect().left - L.left
    }
  }
  close(L.width, null)
  // the math field's box beyond what it draws (its minimum width) and the margins of the formula's element
  const ds = getComputedStyle(d)
  segs[segs.length - 1].cw += mf.getBoundingClientRect().width - L.width + (parseFloat(ds.marginLeft) || 0) + (parseFloat(ds.marginRight) || 0)
  return { segs, mu, h, d: dp }
}

/**
 * The glue of an amsthm head already drawn as one box: the interword spaces inside it ("Theorem 1 (Note).")
 * and, for a floated head, \\thm@headsep's stretch and shrink. Natural widths are in the box already.
 */
function headGlue(items: Item[], th: Element, inline = false) {
  const b = th.querySelector('b, i') ?? th
  const f = fontOf(b)
  const spaces = (th.textContent ?? '').replace(/\s+$/, '').split(' ').length - 1
  for (let i = 0; i < spaces; i++) items.push({ k: 'glue', w: 0, y: f.stretch, z: f.shrink, carry: true, nobreak: true })
  if (!inline) items.push({ k: 'glue', w: 0, y: 96 / 72.27, z: 96 / 72.27, carry: true, nobreak: true })
}

/* ------------------------------------------------------------- the plugin */

const key = new PluginKey<DecorationSet>('texbreak')

/** decorations of one paragraph, positions relative to the paragraph's start */
interface Rel {
  br: { at: number; hy: boolean }[]
  ws: { at: number; px: number }[]
  /** inline formulas whose glue is set: what each \\medmuskip and \\thickmuskip gains (px, <0: loses) */
  mg: { at: number; med: number; thick: number }[]
  /** inline formulas broken across lines: the children of .ML__base they are broken after, and the glue of each part
   *  (sk, st: the space above the line the part starts, as for `sk` below) */
  ms: { at: number; cuts: number[]; parts: { med: number; thick: number; sk?: number; st?: number }[] }[]
  /** lines whose interline glue is more than \baselineskip: where the line starts and how much more (px); top: at the
   *  top of a page, where the glue is dropped, how much higher than \topskip the line is (TeX sets it that far lower) */
  sk: { at: number; px: number; top: number }[]
  /** the height and depth (px) of the first and of the last line, and where the last starts (null: in a formula) */
  first: { h: number; d: number }
  last: { h: number; d: number; at: number | null }
}

/**
 * The vertical list a paragraph's lines go into (TeX: The Program §679, append_to_vlist): each line is an hbox
 * as high and deep as what is in it, and the glue between two lines is \baselineskip less the depth of the line
 * above and the height of the line below, or \lineskip when that would be less than \lineskiplimit (LaTeX: 1pt
 * and 0pt). B: \baselineskip, ls: \lineskip (px); prevDepth: the depth of what comes before the paragraph
 * (TeX's \prevdepth), null when that sets its own space (a display, a table...).
 */
export interface Vertical {
  B: number
  ls: number
  prevDepth: number | null
  /** \topskip (px) */
  topskip: number
}

/** what the interline glue between a box of depth d and one of height h adds to \baselineskip (§679) */
export function lineskipExtra(v: { B: number; ls: number }, d: number, h: number): number {
  // \lineskiplimit is 0pt: \baselineskip stays while the two boxes do not overlap (a hair of rounding allowed)
  return v.B - d - h >= -0.01 ? 0 : d + h + v.ls - v.B
}

const SAFETY = 0.25 // px left free at the end of a line so rounding never wraps the last word

function decorate(items: Item[], width: number, base: number, vt?: Vertical): Rel | null {
  const res = breakParagraph(items, width)
  if (!res) return null
  const out: Rel = { br: [], ws: [], mg: [], ms: [], sk: [], first: { h: 0, d: 0 }, last: { h: 0, d: 0, at: null } }
  /** the inline formulas by position: the operators they are broken after and the glue of each part */
  const formulas = new Map<number, { cuts: number[]; parts: { med: number; thick: number; sk?: number; st?: number }[] }>()
  /** where the next line starts: a position, or a part of a formula broken there */
  let start: { at: number } | { formula: number } | null = { at: base + 1 }
  let prevDepth = vt ? vt.prevDepth : null
  for (const [n, line] of res.lines.entries()) {
    const end = items[line.end]
    // the line's box: as high and deep as the boxes in it
    let lh = 0
    let ld = 0
    for (let i = line.start; i < line.end; i++) {
      const it = items[i]
      if (it.k !== 'box') continue
      if ((it.h ?? 0) > lh) lh = it.h!
      if ((it.d ?? 0) > ld) ld = it.d!
    }
    if (n === 0) out.first = { h: lh, d: ld }
    out.last = { h: lh, d: ld, at: start && 'at' in start ? start.at - base : null }
    const extra = vt && prevDepth !== null ? lineskipExtra(vt, prevDepth, lh) : 0
    const top = vt ? Math.max(0, lh - vt.topskip) : 0
    prevDepth = ld
    if ((extra > 0.001 || top > 0.001) && start && n > 0) {
      const px = Math.round(extra * 1000) / 1000
      const st = Math.round(top * 1000) / 1000
      if ('at' in start) out.sk.push({ at: start.at - base, px, top: st })
      else {
        const f = formulas.get(start.formula)
        if (f) f.parts.push({ med: 0, thick: 0, sk: px, st }) // the part's glue is set below
      }
    }
    // the glue is set against a width a hair short of \hsize (rounding must never push a word over)
    let L = end.k === 'pen' ? end.w : 0
    let Y = 0
    let Z = 0
    let F = 0
    for (let i = line.start; i < line.end; i++) {
      const it = items[i]
      if (it.k === 'pen') continue
      // the browser draws the words a hair off TeX's widths (it rounds advances): fill the line as drawn
      L += it.cw !== undefined ? it.cw : it.w
      if (it.k === 'glue') {
        if (it.fil) F++
        else Y += it.y
        Z += it.z
      }
    }
    const s = width - SAFETY - L
    const short: Line = { ...line, sign: 0, ratio: 0, fil: false }
    if (s > 0 && (F > 0 || Y > 0)) Object.assign(short, { sign: 1, fil: F > 0, ratio: F > 0 ? s / F : s / Y })
    else if (s < 0 && Z > 0) Object.assign(short, { sign: -1, ratio: Math.min(1, -s / Z) })
    const set = glueWidths(items, short)
    // glue inside a box we cannot stretch (a floated head): its change goes to the line's first real space
    let carry = 0
    for (const [i, w] of set) {
      const g = items[i] as Extract<Item, { k: 'glue' }>
      if (g.carry) carry += w - g.w
    }
    if (carry) {
      for (const [i, w] of set) {
        const g = items[i] as Extract<Item, { k: 'glue' }>
        if (!g.carry && g.pos !== undefined) {
          set.set(i, w + carry)
          break
        }
      }
    }
    // the glue of inline formulas: what each \\medmuskip and \\thickmuskip of the pieces on this line gains or loses
    const r = short.fil ? 0 : short.ratio * short.sign
    for (let i = line.start; i <= line.end; i++) {
      const it = items[i]
      if (it.k !== 'box' || !it.ms) continue
      const f = formulas.get(it.ms.pos) ?? { cuts: [], parts: [] }
      formulas.set(it.ms.pos, f)
      const mu = it.ms.mu
      const glue = { med: Math.round((r > 0 ? r * 2 * mu : r * 4 * mu) * 1000) / 1000, thick: Math.round((r > 0 ? r * 5 * mu : 0) * 1000) / 1000 }
      // a part already begun (by a piece earlier on the line, or by the space above its line)
      const part = f.parts.length === f.cuts.length + 1 ? f.parts[f.parts.length - 1] : null
      if (!part) f.parts.push(glue)
      else if (part.sk !== undefined && part.med === 0 && part.thick === 0) Object.assign(part, glue)
    }
    if (end.k === 'pen' && end.mb) formulas.get(end.mb.pos)?.cuts.push(end.mb.cut)
    start =
      end.k === 'pen' && end.mb
        ? { formula: end.mb.pos }
        : end.k === 'glue' && end.pos !== undefined
          ? { at: end.pos + 1 }
          : end.k === 'pen' && end.pos !== undefined
            ? { at: end.pos }
            : end.k === 'pen' && end.next !== undefined
              ? { at: end.next }
              : null
    for (const [i, w] of set) {
      const g = items[i] as Extract<Item, { k: 'glue' }>
      if (g.pos === undefined) continue
      const px = Math.round((w - (g.adv ?? 0)) * 1000) / 1000
      if (Math.abs(px) > 0.001) out.ws.push({ at: g.pos - base, px })
    }
    if (end.k === 'glue' && end.pos !== undefined) out.br.push({ at: end.pos + 1 - base, hy: false })
    else if (end.k === 'pen' && end.pos !== undefined) out.br.push({ at: end.pos - base, hy: !!end.hy })
  }
  for (const [pos, f] of formulas) {
    if (f.cuts.length) out.ms.push({ at: pos - base, cuts: f.cuts, parts: f.parts })
    else if (Math.abs(f.parts[0].med) > 0.001 || Math.abs(f.parts[0].thick) > 0.001) out.mg.push({ at: pos - base, ...f.parts[0] })
  }
  return out
}

/** the exact content width of a block (clientWidth rounds to whole pixels) */
function contentWidth(cs: CSSStyleDeclaration) {
  return parseFloat(cs.width) - (cs.boxSizing === 'border-box' ? (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0) : 0)
}

/** what is drawn at a chosen break: a forced line break, after a "-" at a hyphenation point */
function breakSpan(hy: boolean) {
  const s = document.createElement('span')
  s.className = 'tex-br'
  if (hy) s.append(Object.assign(document.createElement('span'), { className: 'tex-hy', textContent: '-' }))
  s.append(document.createElement('br'))
  return s
}

/* ------------------------------------------------- paragraphs outside the editor */

/** what sets as one box in a line: a footnote's mark, inline math, pictures */
const ATOMIC = 'sup, math-field, .ML__latex, img, svg, .katex'

/**
 * Gives the text of a block that is not in the editor (a footnote) TeX's line breaks: its text, inline
 * formatting and boxes become an item list, the breaks are chosen as for a paragraph of the editor and
 * drawn into the element itself (a <br> at each break, a "-" at hyphenation points, the width of every
 * space as word-spacing). The element must be freshly built, laid out and no wider than its text needs;
 * returns false (leaving it alone) when a font is not loaded yet.
 */
export function texJustify(el: HTMLElement): boolean {
  return measure(() => texJustifyNow(el))
}
function texJustifyNow(el: HTMLElement): boolean {
  const cs = getComputedStyle(el)
  const b = new ItemBuilder()
  const indent = parseFloat(cs.textIndent) || 0
  if (indent > 0.01) b.items.push({ k: 'box', w: indent })
  const texts: { node: Text; at: number }[] = []
  let at = 0
  const walk = (parent: Node) => {
    for (const n of Array.from(parent.childNodes)) {
      if (n.nodeType === 3) {
        const t = n.textContent ?? ''
        b.text(t, fontOf(n.parentElement ?? el), at)
        texts.push({ node: n as Text, at })
        at += t.length
      } else if (n instanceof HTMLElement) {
        if (n.tagName === 'BR') b.hardBreak()
        else if (n.matches(ATOMIC)) {
          b.interrupt()
          const ns = getComputedStyle(n)
          b.items.push({ k: 'box', w: n.getBoundingClientRect().width + (parseFloat(ns.marginLeft) || 0) + (parseFloat(ns.marginRight) || 0) })
          // a footnote mark keeps the space factor of what precedes it; math sets 1000
          if (n.tagName !== 'SUP') b.sf = 1000
        } else walk(n)
      }
    }
  }
  walk(el)
  const items = b.finish()
  if (!items) return false
  const rel = decorate(items, contentWidth(cs), 0)
  if (!rel) return false
  const spaces = new Map(rel.ws.map((w) => [w.at, w.px]))
  const breaks = new Map(rel.br.map((x) => [x.at, x.hy]))
  for (const { node, at: start } of texts) {
    const t = node.textContent ?? ''
    const frag = document.createDocumentFragment()
    let from = 0
    const cut = (to: number) => {
      if (to > from) frag.append(t.slice(from, to))
      from = to
    }
    for (let i = 0; i < t.length; i++) {
      const hy = breaks.get(start + i)
      if (hy !== undefined) {
        cut(i)
        frag.append(breakSpan(hy))
      }
      const px = spaces.get(start + i)
      if (px !== undefined) {
        cut(i)
        const w = document.createElement('span')
        w.style.wordSpacing = `${px}px`
        w.textContent = t[i]
        frag.append(w)
        from = i + 1
      }
    }
    cut(t.length)
    node.replaceWith(frag)
  }
  el.classList.add('tex-par')
  return true
}

const cache = new WeakMap<PMNode, { key: string; rel: Rel | null }>()
/** counts font loads: a paragraph measured before one (its equations drawn in a fallback face) is measured again */
let fontGeneration = 0
/** changes when a font has loaded: what was measured before may have been measured in a fallback */
export const fontsGeneration = () => fontGeneration

/**
 * The natural width TeX gives the text of a paragraph set on one line, as in a cell of an l, c or r column
 * (\\halign sets each cell as an \\hbox of its natural width): its boxes and glue at their natural widths, the
 * widest piece between forced breaks. Null when it cannot be measured yet (a font is loading).
 */
export function naturalWidth(view: EditorView, node: PMNode, pos: number, el: HTMLElement): number | null {
  const items = paragraphItems(view, node, pos, el, true)
  if (!items) return null
  let max = 0
  // a piece's glue at its ends is dropped (\\ignorespaces at a cell's start, \\unskip at its end)
  let w = 0
  let glue = 0
  let started = false
  for (const it of items) {
    if (it.k === 'pen') {
      if (it.p <= -10000) {
        max = Math.max(max, w)
        w = glue = 0
        started = false
      }
    } else if (it.k === 'glue') {
      if (started && !it.fil) glue += it.w
    } else {
      w += glue + it.w
      glue = 0
      started = true
    }
  }
  return Math.max(max, w)
}

/** the interline glue above a line beyond \\baselineskip (§679): a zero-width box in the line, as high above the
 *  baseline as the paragraph's strut and `px` more (its own strut is the paragraph's: font and line height from --tex-pf) */
export function lineSkip(px: number, below = 0, top = 0): HTMLElement {
  const s = document.createElement('span')
  s.className = 'tex-lsk'
  s.style.paddingTop = `${px}px`
  if (below) s.style.paddingBottom = `${below}px`
  // at the top of a page (after a page's gap, pages.ts) the glue is dropped: \topskip, or the line's height if more
  if (top) s.style.setProperty('--tex-top', `${top}px`)
  return s
}

/** \\lineskip: 1pt */
const LINESKIP = 96 / 72.27

/** the boxes of a paragraph that is not broken into lines here (a table cell): its height and depth */
function boxHD(items: Item[]): { h: number; d: number } {
  let h = 0
  let d = 0
  for (const it of items) if (it.k === 'box') {
    h = Math.max(h, it.h ?? 0)
    d = Math.max(d, it.d ?? 0)
  }
  return { h, d }
}
const cellCache = new WeakMap<PMNode, { key: string; hd: { h: number; d: number } | null }>()

function compute(view: EditorView): { decos: Decoration[]; sig: string } {
  const decos: Decoration[] = []
  const sig: string[] = []
  /** TeX's \\prevdepth: the depth of the last line set (px), null after what sets its own space below */
  let prevDepth: number | null = null
  /** where the table being walked ends: its cells are boxes of their own */
  let tableEnd = -1
  /** a tabular in the text just walked: the line after it is spaced from it by its first line's height */
  let tableAbove: { pos: number; size: number } | null = null
  const skip = (at: number, px: number, below = 0, top = 0) => {
    const r = Math.round(px * 1000) / 1000
    const rb = Math.round(below * 1000) / 1000
    const rt = Math.round(top * 1000) / 1000
    decos.push(Decoration.widget(at, () => lineSkip(r, rb, rt), { side: 0, key: `lsk${r}-${rb}-${rt}`, ignoreSelection: true }))
    sig.push(`lsk${at}:${r}:${rb}:${rt}`)
  }
  // \topskip: the class's size (10, 11 or 12pt)
  const topskip = (Math.round((parseFloat(getComputedStyle(view.dom).fontSize) * 72.27) / 96) * 96) / 72.27
  /** a style on a block, as a node decoration */
  const styled = (pos: number, size: number, style: string, cls?: string) => {
    decos.push(Decoration.node(pos, pos + size, cls ? { class: cls, style } : { style }))
    sig.push(`st${pos}:${cls ?? ''}:${style}`)
  }
  const font = (cs: CSSStyleDeclaration) => `--tex-pf:${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily}`
  view.state.doc.descendants((node, pos) => {
    if (tableEnd >= 0 && pos >= tableEnd) {
      prevDepth = null
      tableEnd = -1
    }
    // what follows a tabular: a paragraph's first line is spaced from it below (else the table's own default)
    const after = tableAbove
    if (after && pos >= after.pos + after.size) tableAbove = null
    if (!node.isTextblock) {
      // a block between two lines that is not glue (\\vspace is) sets its own space: a display, a figure
      if (node.isLeaf && node.type.name !== 'vspace') prevDepth = null
      if (/^table/.test(node.type.name)) {
        if (node.type.name === 'table' && tableEnd < 0) {
          tableEnd = pos + node.nodeSize
          // a tabular in the text is a box in a line of its own: \\lineskip below the line above it (its depth)
          // and above the line below it (its height); the table's margins have the two (tables in style.css)
          if (!node.attrs.float) {
            if (prevDepth !== null) styled(pos, node.nodeSize, `--tex-prevd:${Math.round(prevDepth * 1000) / 1000}px`)
            tableAbove = { pos, size: node.nodeSize }
          }
        }
        prevDepth = null
      }
      return true
    }
    const before = prevDepth
    prevDepth = null
    const el = view.nodeDOM(pos) as HTMLElement | null
    if (!el || !(el instanceof HTMLElement) || !el.getClientRects().length) {
      // not drawn (amsart's date, printed as a footnote): nothing in the vertical list
      prevDepth = before
      return false
    }
    const cs = getComputedStyle(el)
    if (node.type.name === 'heading') {
      // a run-in head (\\paragraph) is part of the paragraph that follows it
      if (cs.float !== 'none') {
        prevDepth = before
        return false
      }
      // a heading is a paragraph of its own, set in its size: the glue above its line is that of its \\baselineskip
      const f = fontOf(el)
      const hd = textHD(f, el.textContent ?? '')
      const B = parseFloat(cs.lineHeight)
      if (before !== null && B > 0) {
        const x = lineskipExtra({ B, ls: LINESKIP }, before, hd.h)
        if (x > 0.001) skip(pos + 1, x)
      }
      prevDepth = hd.d
      return false
    }
    if (node.type.name !== 'paragraph' || !node.childCount) return false
    const B = parseFloat(cs.lineHeight)
    /** a tabular's cell (\\halign): its row is as high and deep as its strut (.7 and .3 \\baselineskip, \\arraystretch
     *  and \\extrarowheight) or as its tallest box; the formulas do not spread it themselves */
    const cell = tableEnd >= 0 && pos < tableEnd && B > 0
    const rowStrut = () => {
      const st = parseFloat(cs.getPropertyValue('--stretch')) || 1
      return { h: 0.7 * B * st + (parseFloat(cs.getPropertyValue('--extra')) || 0), d: 0.3 * B * st }
    }
    if (cs.textAlign !== 'justify') {
      if (!cell) return false
      const k = `${cs.font}|${cs.lineHeight}|${fontGeneration}`
      let c = cellCache.get(node)
      if (!c || c.key !== k) {
        const items = paragraphItems(view, node, pos, el)
        if (!items) return false
        c = { key: k, hd: boxHD(items) }
        cellCache.set(node, c)
      }
      if (!c.hd) return false
      const S = rowStrut()
      styled(pos, node.nodeSize, font(cs), 'tex-cell')
      const top = Math.max(0, c.hd.h - S.h)
      const bottom = Math.max(0, c.hd.d - S.d)
      if (top > 0.001 || bottom > 0.001) skip(pos + 1, top, bottom)
      return false
    }
    // the exact content width (clientWidth rounds to whole pixels)
    const width = contentWidth(cs)
    const k = `${width}|${cs.textIndent}|${cs.font}|${cs.lineHeight}|${cs.textTransform}|${topskip}|${fontGeneration}`
    let c = cache.get(node)
    if (!c || c.key !== k) {
      const items = paragraphItems(view, node, pos, el)
      if (!items) return false // fonts loading: try again when they are
      c = { key: k, rel: decorate(items, width, pos, B > 0 ? { B, ls: LINESKIP, prevDepth: null, topskip } : undefined) }
      cache.set(node, c)
    }
    if (!c.rel) return false
    sig.push(`${pos}:${JSON.stringify(c.rel)}`)
    decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'tex-par', style: font(cs) }))
    if (cell) {
      // a p{} cell: a \\vtop with \\@arstrut in its first and last lines
      const S = rowStrut()
      const top = Math.max(0, c.rel.first.h - S.h)
      const bottom = Math.max(0, c.rel.last.d - S.d)
      if (c.rel.last.at === 1 || c.rel.last.at === null) {
        if (top > 0.001 || bottom > 0.001) skip(pos + 1, top, c.rel.last.at === 1 ? bottom : 0)
      } else {
        if (top > 0.001) skip(pos + 1, top)
        if (bottom > 0.001) skip(pos + c.rel.last.at, 0, bottom)
      }
    } else if (B > 0) {
      // the glue above the first line: against the last line before the paragraph
      const x = before !== null ? lineskipExtra({ B, ls: LINESKIP }, before, c.rel.first.h) : 0
      const top = Math.max(0, c.rel.first.h - topskip)
      if (x > 0.001 || top > 0.001) {
        skip(pos + 1, x, 0, top)
        // pages.ts: a page that starts with the paragraph drops the glue (and puts the line at \topskip or its height)
        sig.push(`first${pos}`)
        decos.push(Decoration.node(pos, pos + node.nodeSize, { 'data-tex-first': `${Math.round(x * 1000) / 1000} ${Math.round(top * 1000) / 1000}` }))
        // a run-in head (amsthm's "Theorem 1.") floats at the body's first line: it goes down with the line
        const body = el.parentElement
        if (body?.classList.contains('env-body') && !el.previousElementSibling) {
          const head = body.previousElementSibling
          if (head instanceof HTMLElement && head.classList.contains('env-head') && getComputedStyle(head).float !== 'none') {
            const $p = view.state.doc.resolve(pos)
            if ($p.depth > 0) styled($p.before(), $p.parent.nodeSize, `--tex-headtop:${Math.round(x * 1000) / 1000}px;--tex-headtop-p:${Math.round(top * 1000) / 1000}px`)
          }
        }
      }
    }
    if (after && !cell) styled(after.pos, after.size, `--tex-nexth:${Math.round(c.rel.first.h * 1000) / 1000}px`)
    tableAbove = null
    for (const s of c.rel.sk) skip(pos + s.at, s.px, 0, s.top)
    prevDepth = c.rel.last.d
    for (const b of c.rel.br) {
      const at = pos + b.at
      decos.push(
        Decoration.widget(
          at,
          () => breakSpan(b.hy),
          { side: -2, key: b.hy ? 'tbh' : 'tb', ignoreSelection: true },
        ),
      )
    }
    for (const m of c.rel.ms) {
      const split = JSON.stringify({ cuts: m.cuts, parts: m.parts })
      decos.push(Decoration.node(pos + m.at, pos + m.at + 1, { 'data-tex-split': m.cuts.join(' ') }, { texSplit: split }))
    }
    for (const m of c.rel.mg) decos.push(Decoration.node(pos + m.at, pos + m.at + 1, { style: `--tex-med:${m.med}px;--tex-thick:${m.thick}px` }))
    for (const w of c.rel.ws) decos.push(Decoration.inline(pos + w.at, pos + w.at + 1, { style: `word-spacing:${w.px}px` }))
    return false
  })
  return { decos, sig: sig.join('|') }
}

export const TexBreak = Extension.create({
  name: 'texBreak',
  addProseMirrorPlugins() {
    let last = ''
    /** the document changed since the breaks were set: the decorations shown are mapped, perhaps wrongly */
    let mapped = false
    const run = (view: EditorView): boolean => {
      if (view.isDestroyed) return false
      const { decos, sig } = compute(view)
      if (sig === last && !mapped) return false
      last = sig
      mapped = false
      view.dispatch(view.state.tr.setMeta(key, decos).setMeta('addToHistory', false))
      return true
    }
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set, _o, state) {
            const meta = tr.getMeta(key) as Decoration[] | undefined
            if (meta) return DecorationSet.create(state.doc, meta)
            // a break mapped through an edit can land anywhere in the new text (Enter carries the breaks
            // of the paragraph's end into the new paragraph): the next pass sends fresh ones
            if (tr.docChanged && set !== DecorationSet.empty) mapped = true
            return set.map(tr.mapping, tr.doc)
          },
        },
        props: {
          decorations: (state) => key.getState(state),
        },
        view(view) {
          // a new plugin view (the editor reconfigured, e.g. bound to a shared document) starts from empty
          // decorations: lay out again even if the paragraphs are unchanged
          last = ''
          registerPass('texbreak', 10, run)
          const again = () => {
            fontCache.clear()
            fontGeneration++
            last = ''
            scheduleLayout(view)
          }
          document.fonts?.addEventListener('loadingdone', again)
          fontsLoaded = again
          const unobserve = observeSize(view.dom, view)
          scheduleLayout(view)
          return {
            destroy: () => {
              document.fonts?.removeEventListener('loadingdone', again)
              if (fontsLoaded === again) fontsLoaded = null
              unobserve()
            },
          }
        },
      }),
    ]
  },
})
