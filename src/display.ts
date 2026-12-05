/**
 * Vertical placement of displayed equations as TeX does it.
 *
 * TeX: The Program §1199–1206 (after_math, finishing a display) and §679 (append_to_vlist):
 *
 *  - before the display: \predisplaypenalty, then the glue g1, then the display's box, appended
 *    with the usual interline glue against the paragraph's last line (prev_depth). So the
 *    display's baseline lies g1 + max(\baselineskip, prevdepth + h + \lineskip) below the
 *    line's baseline (\lineskiplimit is 0 in LaTeX).
 *  - g1 is \abovedisplayskip, or \abovedisplayshortskip when the formula starts to the right of
 *    where the last line of text ends plus two quads (§1146 pre_display_size, §1203: "d + s <=
 *    pre_display_size" keeps the long skip). With no text before the display in the paragraph
 *    (one display right after another) pre_display_size is -\maxdimen: the short skip.
 *  - after it: \postdisplaypenalty and \belowdisplayskip (or \belowdisplayshortskip when the short
 *    skip was taken above), then the text resumes with prev_depth the display's depth: the next
 *    line's baseline is g2 + max(\baselineskip, depth + its height + \lineskip) further down.
 *  - an equation number set on the formula's line is hpacked with it (§1204): the line is at least
 *    as high and deep as "(1)".
 *
 * amsmath's align, gather, multline (and LaTeX's eqnarray) are $$\halign{...}$$: TeX finishes a
 * display alignment in §1206, always with \abovedisplayskip and \belowdisplayskip. The rows are
 * built under \openup\jot (\baselineskip, \lineskip and \lineskiplimit all \jot larger), the first
 * one against the paragraph's prev_depth (§775); amsmath's \@display@init puts
 * \vskip-\lineskiplimit\vskip\normallineskiplimit (-\jot) above the first row, so the first row's
 * baseline is g1 + max(\baselineskip, prevdepth + h + \lineskip) below the text, as for an equation,
 * and each row carries \strut@ (.7\baselineskip high, .3\baselineskip deep). multline measures its
 * body first, which clears the flag that adds that -\jot: its first row comes \jot lower.
 */

const PT = 96 / 72.27

/** TeX heights and depths (em) of cmr10's characters (from the TFM; other faces are within a few %) */
const CHAR_HD: [string, number, number][] = [
  ['.', 0.1056, 0],
  [',', 0.1056, 0.1944],
  ['=', 0.3669, 0],
  ['-:acemnorsuvwxz{|', 0.4306, 0],
  [';gpqy', 0.4306, 0.1944],
  ['<>', 0.5, 0.1944],
  ['+', 0.5833, 0.0833],
  ['t', 0.6151, 0],
  ['0123456789', 0.6444, 0],
  ['_i~', 0.6679, 0],
  ['j', 0.6679, 0.1944],
  ['ABCDEFGHIJKLMNOPRSTUVWXYZ', 0.6833, 0],
  ['Q', 0.6833, 0.1944],
  ['!"&\'?@\\^`bdfhkl}’‘“”', 0.6944, 0],
  ['#', 0.6944, 0.1944],
  ['*', 0.75, 0],
  ['$%', 0.75, 0.0556],
  ['()/[]', 0.75, 0.25],
]
const HD = new Map<string, [number, number]>()
for (const [cs, h, d] of CHAR_HD) for (const c of cs) HD.set(c, [h, d])
function charHD(c: string): [number, number] {
  return HD.get(c) ?? (/\p{Ll}/u.test(c) ? [0.4306, 0] : [0.6944, 0])
}

/** one line of a paragraph as TeX sees it: its baseline, height and depth, and where its text ends (px) */
interface TextLine {
  base: number
  h: number
  d: number
  right: number
  /** the font size (a quad, for \predisplaysize) */
  fs: number
}

/** the boxes on the first or last line of a paragraph: characters and inline formulas */
function lineOf(p: HTMLElement, last: boolean): TextLine | null {
  type Box = { base: number; h: number; d: number; right: number; fs: number }
  const boxes: Box[] = []
  const texts: Text[] = []
  const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const el = n.parentElement
    if (el?.closest('sup, sub, .math-inline, .raw-thm')) continue
    texts.push(n as Text)
  }
  if (last) texts.reverse()
  const range = document.createRange()
  let seen = 0
  outer: for (const t of texts) {
    const fs = parseFloat(getComputedStyle(t.parentElement!).fontSize) || 16
    const s = t.data
    for (let k = 0; k < s.length; k++) {
      const i = last ? s.length - 1 - k : k
      const c = s[i]
      if (/\s|­|​/.test(c)) continue
      range.setStart(t, i)
      range.setEnd(t, i + 1)
      const r = range.getBoundingClientRect()
      if (!r.width && !r.height) continue
      // the text's box spans Latin Modern's ascent and descent (hhea: 1.127em and 0.29em) around the baseline
      const [h, d] = charHD(c)
      boxes.push({ base: r.bottom - 0.29 * fs, h: h * fs, d: d * fs, right: r.right, fs })
      if (++seen > 160) break outer
    }
  }
  for (const m of Array.from(p.querySelectorAll<HTMLElement>('.math-inline'))) {
    const f = formulaBox(m.querySelector('math-field'))
    if (f) boxes.push({ base: f.base, h: f.h, d: f.d, right: f.right, fs: f.fs })
  }
  if (!boxes.length) return null
  const base = last ? Math.max(...boxes.map((b) => b.base)) : Math.min(...boxes.map((b) => b.base))
  const on = boxes.filter((b) => Math.abs(b.base - base) < 2)
  return {
    base,
    h: Math.max(...on.map((b) => b.h)),
    d: Math.max(...on.map((b) => b.d)),
    right: Math.max(...on.map((b) => b.right)),
    fs: on[0].fs,
  }
}

/** a formula's box as MathLive set it: baseline, height, depth, left and right edges (px) and its rows */
interface FormulaBox {
  base: number
  h: number
  d: number
  left: number
  right: number
  fs: number
  /** the baselines of the rows, when the formula is an alignment (aligned, gathered...) */
  rows: number[]
}

function formulaBox(mf: Element | null): FormulaBox | null {
  const lat = mf?.shadowRoot?.querySelector('.ML__latex')
  if (!mf || !lat) return null
  const strut = lat.querySelector(':scope > .ML__strut')
  const bottom = lat.querySelector(':scope > .ML__strut--bottom')
  const body = lat.querySelector(':scope > .ML__base')
  if (!strut || !bottom || !body) return null
  // MathLive's struts are TeX's box: the first as high as the formula, the second down to its depth
  const s = strut.getBoundingClientRect()
  const b = bottom.getBoundingClientRect()
  const r = body.getBoundingClientRect()
  const rows: number[] = []
  const table = body.querySelector(':scope > .ML__mtable')
  if (table) {
    // each cell sits on a 3em \pstrut whose foot is the row's baseline
    for (const ps of Array.from(table.querySelectorAll(':scope > span > .ML__vlist-t > .ML__vlist-r > .ML__vlist > span > .ML__pstrut'))) {
      const y = ps.getBoundingClientRect().bottom
      if (!rows.some((x) => Math.abs(x - y) < 1)) rows.push(y)
    }
    rows.sort((x, y) => x - y)
  }
  return { base: s.bottom, h: s.height, d: b.bottom - s.bottom, left: r.left, right: r.right, fs: parseFloat(getComputedStyle(mf).fontSize) || 16, rows }
}

/** amsmath's alignment displays (and eqnarray): TeX's §1206, not §1199 */
const ALIGN_ENVS = /^(align|gather|multline|flalign|alignat|eqnarray|xalignat|xxalignat)\*?$/

/** CSS margins collapse: the larger positive one plus the most negative one */
function collapse(a: number, b: number): number {
  return Math.max(a, b, 0) + Math.min(a, b, 0)
}
/** the margin m with collapse(m, other) = e */
function uncollapse(e: number, other: number): number {
  if (other >= 0) return e >= other ? e : e - other
  return e - other >= 0 ? e - other : e
}

interface Plan {
  el: HTMLElement
  f: FormulaBox
  /** the y of the formula's first and last baselines, and the height above the first and depth below the last */
  top: number
  bottom: number
  h: number
  d: number
  align: boolean
  multline: boolean
  short: boolean
  mt: number
  mb: number
}

/** splits an alignment's body into its rows: at the \\ outside braces and inner environments */
export function alignRows(latex: string): string[] {
  const body = latex.trim().replace(/^\\begin\{(aligned|gathered|split)\}([\s\S]*)\\end\{\1\}$/, '$2')
  const rows: string[] = []
  let depth = 0
  let cur = ''
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') {
      if (body.startsWith('\\begin{', i)) depth++
      else if (body.startsWith('\\end{', i)) depth--
      else if (body[i + 1] === '\\' && depth === 0) {
        rows.push(cur)
        cur = ''
        i++
        // \\[dimen] and \\* belong to the break
        const m = /^\*?\s*(\[[^\]]*\])?/.exec(body.slice(i + 1))
        if (m) i += m[0].length
        continue
      }
      cur += c + (body[i + 1] ?? '')
      i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    cur += c
  }
  if (cur.trim() || !rows.length) rows.push(cur)
  return rows
}

/**
 * The equation number of each row of a display: '' for the next number, the text of a \tag, null for none.
 * equation: one number; align, gather...: one per row but those with \notag or \nonumber (amsmath's
 * \math@cr@@@align steps the counter for each row when \if@eqnsw); multline: one, on the last row
 * (the first with the numbers on the left).
 */
export function rowTags(latex: string, env: string, numbered: boolean, leqno: boolean): (string | null)[] {
  const tagOf = (s: string): string | null => {
    const m = /\\tag(\*?)\s*\{([^}]*)\}/.exec(s)
    return m ? (m[1] ? m[2] : `(${m[2]})`) : null
  }
  if (!ALIGN_ENVS.test(env)) return [tagOf(latex) ?? (numbered ? '' : null)]
  const rows = alignRows(latex)
  if (/^multline/.test(env)) {
    const t = tagOf(latex) ?? (numbered && !/\\(notag|nonumber)\b/.test(latex) ? '' : null)
    return rows.map((_, i) => (i === (leqno ? 0 : rows.length - 1) ? t : null))
  }
  return rows.map((r) => tagOf(r) ?? (numbered && !/\\(notag|nonumber)\b/.test(r) ? '' : null))
}

/** draws the equation numbers of a display, each on its row's baseline (§1204: the number is hpacked with the formula) */
function placeTags(el: HTMLElement, f: FormulaBox, leqno: boolean): HTMLElement[] {
  const mf = el.querySelector('math-field') as (HTMLElement & { value?: string }) | null
  const env = el.dataset.env ?? ''
  const tags = rowTags(mf?.value ?? '', env, el.classList.contains('numbered'), leqno)
  const rows = ALIGN_ENVS.test(env) && f.rows.length ? f.rows : [f.base]
  const old = Array.from(el.querySelectorAll<HTMLElement>(':scope > .eq-tag'))
  const out: HTMLElement[] = []
  tags.forEach((t, i) => {
    if (t === null || i >= rows.length) return
    const span = old.shift() ?? el.appendChild(document.createElement('span'))
    span.className = t === '' ? 'eq-tag auto' : 'eq-tag'
    span.textContent = t
    span.contentEditable = 'false'
    span.classList.toggle('left', leqno)
    // an empty inline-block sits on the baseline: it says where the number's baseline is
    const probe = span.appendChild(document.createElement('i'))
    probe.className = 'eq-probe'
    span.style.top = '0px'
    span.style.top = `${(rows[i] - probe.getBoundingClientRect().bottom).toFixed(2)}px`
    probe.remove()
    out.push(span)
  })
  for (const s of old) s.remove()
  return out
}

/**
 * Sets the margins of the displays under root so that their baselines (and the text's after them)
 * land where TeX puts them. Reads the class's skips from --tex-display (classstyle.ts): nothing
 * happens for documents without a LaTeX class.
 */
export function layoutDisplays(root: HTMLElement): boolean {
  const cs = getComputedStyle(root)
  // §1203: with the number on the left (\leqno) the long skips are always taken
  const leqno = cs.getPropertyValue('--tex-leqno').trim() === '1'
  const displays = Array.from(root.querySelectorAll<HTMLElement>('.math-display'))
  const v = cs.getPropertyValue('--tex-display').trim().split(/\s+/).map(Number)
  const tex = v.length >= 6 && v.every((x) => Number.isFinite(x))
  const tagged = new Map<HTMLElement, HTMLElement[]>()
  for (const el of displays) {
    const f = formulaBox(el.querySelector('math-field'))
    if (f) tagged.set(el, placeTags(el, f, leqno))
  }
  if (!tex) return false
  const [above, aboveShort, below, belowShort, jot, B] = v.map((x) => x * PT)
  const lineskip = PT // \lineskip 1pt, \lineskiplimit 0pt
  if (!displays.length) return true
  const plans = new Map<HTMLElement, Plan>()
  // measure everything first: changing one margin moves what follows, not the distances
  for (const el of displays) {
    const f = formulaBox(el.querySelector('math-field'))
    if (!f) continue
    const env = el.dataset.env ?? ''
    const align = ALIGN_ENVS.test(env)
    const multline = /^multline/.test(env)
    const rows = align && f.rows.length ? f.rows : [f.base]
    let h: number
    let d: number
    if (align) {
      // each row has amsmath's \strut@ (eqnarray's rows have none)
      const strut = env.startsWith('eqnarray') ? 0 : 1
      h = Math.max(rows[0] - (f.base - f.h), 0.7 * B * strut)
      d = Math.max(f.base + f.d - rows[rows.length - 1], 0.3 * B * strut)
    } else {
      h = f.h
      d = f.d
      if (tagged.get(el)?.length) {
        // "(1)" is hpacked with the formula: parentheses are .75em high and .25em deep
        h = Math.max(h, 0.75 * f.fs)
        d = Math.max(d, 0.25 * f.fs)
      }
    }
    const ecs = getComputedStyle(el)
    plans.set(el, { el, f, top: rows[0], bottom: rows[rows.length - 1], h, d, align, multline, short: false, mt: parseFloat(ecs.marginTop) || 0, mb: parseFloat(ecs.marginBottom) || 0 })
  }
  const mb = (e: Element | null) => (e instanceof HTMLElement ? parseFloat(getComputedStyle(e).marginBottom) || 0 : 0)
  const mt = (e: Element | null) => (e instanceof HTMLElement ? parseFloat(getComputedStyle(e).marginTop) || 0 : 0)
  const writes: [HTMLElement, number, number, boolean][] = []
  /** the margin-bottom each display ends up with (a display after it reads it) */
  const newMb = new Map<HTMLElement, number>()
  const g2Of = new Map<HTMLElement, number>()
  for (const el of displays) {
    const P = plans.get(el)
    if (!P) continue
    const prev = el.previousElementSibling as HTMLElement | null
    const next = el.nextElementSibling as HTMLElement | null
    let marginTop = P.mt
    let marginBottom = P.mb
    // above
    const prevP = prev?.tagName === 'P' ? prev : null
    const prevLine = prevP ? lineOf(prevP, true) : null
    const prevD = prev ? plans.get(prev) : undefined
    if (prevLine && prevP) {
      // §1146: pre_display_size is where the last line's text ends, plus two quads
      P.short = !P.align && !(leqno && P.el.classList.contains('numbered')) && P.f.left > prevLine.right + 2 * prevLine.fs
      const g1 = P.short ? aboveShort : above
      const want = g1 + (P.multline ? jot : 0) + Math.max(B, prevLine.d + P.h + lineskip)
      const now = P.top - prevLine.base
      const M = mb(prevP)
      marginTop = uncollapse(collapse(P.mt, M) + want - now, M)
    } else if (prevD) {
      // a display right after another: an empty paragraph between them, pre_display_size -\maxdimen
      P.short = !P.align && !(leqno && P.el.classList.contains('numbered'))
      const g1 = P.short ? aboveShort : above
      const want = (g2Of.get(prev!) ?? below) + g1 + (P.multline ? jot : 0) + Math.max(B, prevD.d + P.h + lineskip)
      const now = P.top - prevD.bottom
      const M = newMb.get(prev!) ?? 0
      marginTop = uncollapse(collapse(P.mt, prevD.mb) + want - now, M)
    } else if (prev) {
      // after a heading, list or environment: \abovedisplayskip from the formula's top
      const now = P.top - P.h - el.getBoundingClientRect().top
      marginTop = above - now
    }
    const g2 = P.short ? belowShort : below
    g2Of.set(el, g2)
    // below
    const nextLine = next?.tagName === 'P' ? lineOf(next, false) : null
    if (next && nextLine) {
      // a new paragraph (a blank line after the display) adds \parskip
      const parskip = next.hasAttribute('data-cont') ? 0 : prevP ? mb(prevP) : 0
      const want = g2 + parskip + Math.max(B, P.d + nextLine.h + lineskip)
      const now = nextLine.base - P.bottom
      const M = mt(next)
      marginBottom = uncollapse(collapse(P.mb, M) + want - now, M)
    } else if (next && plans.has(next)) {
      // the next display spaces itself from this one
      marginBottom = 0
    } else {
      const now = el.getBoundingClientRect().bottom - (P.bottom + P.d)
      marginBottom = g2 - now
    }
    newMb.set(el, marginBottom)
    writes.push([el, marginTop, marginBottom, P.short])
  }
  for (const [el, t, b, short] of writes) {
    el.style.marginTop = `${t.toFixed(2)}px`
    el.style.marginBottom = `${b.toFixed(2)}px`
    el.classList.toggle('short-above', short)
  }
  return true
}
