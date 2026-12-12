import { Node, mergeAttributes, Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, Selection, TextSelection, NodeSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { Slice } from '@tiptap/pm/model'
import type { Node as PMNode } from '@tiptap/pm/model'
import { MathfieldElement } from 'mathlive'

MathfieldElement.fontsDirectory = new URL('fonts/', document.baseURI).href
MathfieldElement.soundsDirectory = null

import { MATH_ALIASES, normalizeMath, ROOT_TEMPLATES } from './aliases'
export { ROOT_TEMPLATES }
import { MED_SKIP, THICK_SKIP, mathAtoms, lineSkip } from './texbreak'
import { measure, requestScroll, observeSize } from './layout'

const MACROS: Record<string, string> = Object.fromEntries(
  Object.entries(MATH_ALIASES).map(([k, v]) => [k, v]),
)

/**
 * Math macros of common packages (physics, mathtools, bm, siunitx, braket…),
 * so equations from real projects render without per-package code.
 */
const m1 = (def: string) => ({ def, args: 1 })
const m2 = (def: string) => ({ def, args: 2 })
export const PACKAGE_MACROS: Record<string, string | { def: string; args: number }> = {
  // the rows of amsmath's alignments: their equation numbers are drawn beside the formula (display.ts)
  notag: '',
  nonumber: '',
  tag: m1(''),
  // amsmath dots (\dots picks its form from context; low dots are the common case)
  dots: '\\ldots',
  dotsc: '\\ldots',
  dotso: '\\ldots',
  dotsb: '\\cdots',
  dotsm: '\\cdots',
  dotsi: '\\cdots',
  // physics
  abs: m1('\\left\\lvert #1\\right\\rvert'),
  norm: m1('\\left\\lVert #1\\right\\rVert'),
  bra: m1('\\left\\langle #1\\right\\rvert'),
  ket: m1('\\left\\lvert #1\\right\\rangle'),
  braket: m2('\\left\\langle #1\\middle\\vert #2\\right\\rangle'),
  ketbra: m2('\\left\\lvert #1\\right\\rangle\\!\\left\\langle #2\\right\\rvert'),
  expval: m1('\\left\\langle #1\\right\\rangle'),
  dv: m2('\\frac{\\mathrm{d}#1}{\\mathrm{d}#2}'),
  pdv: m2('\\frac{\\partial #1}{\\partial #2}'),
  comm: m2('\\left[#1,#2\\right]'),
  order: m1('\\mathcal{O}\\left(#1\\right)'),
  vb: m1('\\mathbf{#1}'),
  va: m1('\\vec{#1}'),
  vu: m1('\\hat{\\mathbf{#1}}'),
  grad: '\\nabla',
  curl: '\\nabla\\times',
  divergence: '\\nabla\\cdot',
  laplacian: '\\nabla^2',
  Tr: '\\operatorname{Tr}',
  tr: '\\operatorname{tr}',
  rank: '\\operatorname{rank}',
  Res: '\\operatorname{Res}',
  qq: m1('\\quad\\text{#1}\\quad'),
  // bm, mathtools, bbm
  bm: m1('\\boldsymbol{#1}'),
  coloneqq: '\\mathrel{:=}',
  eqqcolon: '\\mathrel{=:}',
  Coloneqq: '\\mathrel{::=}',
  mathclap: m1('#1'),
  mathllap: m1('#1'),
  mathrlap: m1('#1'),
  mathbbm: m1('\\mathbb{#1}'),
  // siunitx
  SI: m2('#1\\,\\mathrm{#2}'),
  qty: m2('#1\\,\\mathrm{#2}'),
  si: m1('\\mathrm{#1}'),
  unit: m1('\\mathrm{#1}'),
  num: m1('#1'),
  ang: m1('#1^{\\circ}'),
  meter: 'm', metre: 'm', second: 's', kilogram: 'kg', gram: 'g', ampere: 'A', kelvin: 'K', mole: 'mol', newton: 'N',
  joule: 'J', watt: 'W', pascal: 'Pa', hertz: 'Hz', volt: 'V', ohm: '\\Omega', coulomb: 'C', tesla: 'T', liter: 'L', litre: 'L',
  electronvolt: 'eV', kilo: 'k', mega: 'M', giga: 'G', milli: 'm', micro: '\\mu{}', nano: 'n', per: '/', squared: '^2', cubed: '^3',
  celsius: '^{\\circ}C', degreeCelsius: '^{\\circ}C',
  // misc
  R: '\\mathbb{R}',
  N: '\\mathbb{N}',
  Z: '\\mathbb{Z}',
  Q: '\\mathbb{Q}',
  C: '\\mathbb{C}',
  ce: m1('\\mathrm{#1}'),
  E: '\\mathbb{E}',
}

/** Macros defined in the project's preamble (\\newcommand…), shown live in equations. */
let projectMacros: Record<string, any> = {}
export function setMathMacros(m: Record<string, any>) {
  projectMacros = m
}

/*
 * TeX's rules are 0.04em (the math font's rule thickness), but MathLive draws them at least 1px and
 * Chrome rounds borders and backgrounds to whole pixels (0.75pt in a PDF). Inset box-shadows keep
 * their exact width, so fraction, root and over/underline bars are drawn with them.
 */
/*
 * In a paragraph the \medmuskip and \thickmuskip glue of inline math (around binary operators and
 * relations, at the formula's top level) stretches and shrinks with the line, as in TeX. MathLive
 * draws that glue as empty inline-block spans 0.23em and 0.28em wide, children of .ML__base; the
 * line breaker (texbreak.ts) sets how much each one gains or loses in --tex-med and --tex-thick on
 * the equation's element, which the shadow tree inherits.
 */
const MATH_GLUE_CSS = `
  .ML__base > span[style="${MED_SKIP}"] { width: calc(0.23em + var(--tex-med, 0px)) !important; }
  .ML__base > span[style="${THICK_SKIP}"] { width: calc(0.28em + var(--tex-thick, 0px)) !important; }
`

/*
 * A rule's thickness on screen: TeX's 0.04em, but never less than one device pixel and always a whole
 * number of them. A rule thinner than a pixel (0.4pt is 0.53px at 100 %) is drawn as a faint grey line
 * or, at some zoom levels and positions, not at all; --dev-px (zoom.ts) is one device pixel in the
 * element's own CSS pixels (zoomed lengths included). Printing keeps the exact width.
 */
const RULE = 'round(max(0.04em, var(--dev-px, 1px)), var(--dev-px, 1px))'
let thinRules: CSSStyleSheet | null = null
function useThinRules(mf: MathfieldElement) {
  const root = mf.shadowRoot
  if (!root) return
  if (!thinRules) {
    thinRules = new CSSStyleSheet()
    thinRules.replaceSync(`
      :host { --vl-rule: 0.04em; --vl-rule: ${RULE}; }
      @media print { :host { --vl-rule: 0.04em; } }
      /*
       * MathLive tints the root sign, the root bar and the brackets around the caret (.ML__contains-caret)
       * and does not take the class off again when the field loses the focus, nor from the copies drawn
       * for a split formula. A formula's colours are only ever the author's \\textcolor.
       */
      :host(:not(:focus)) :is(.ML__contains-caret.ML__close, .ML__contains-caret.ML__open, .ML__contains-caret > .ML__close, .ML__contains-caret > .ML__open, .ML__contains-caret .ML__sqrt-sign, .ML__contains-caret .ML__sqrt-line) { color: inherit; }
      @media print { :is(.ML__contains-caret.ML__close, .ML__contains-caret.ML__open, .ML__contains-caret > .ML__close, .ML__contains-caret > .ML__open, .ML__contains-caret .ML__sqrt-sign, .ML__contains-caret .ML__sqrt-line) { color: inherit !important; } .ML__selection, .ML__contains-highlight { display: none; } }
      .ML__frac-line:after { background: none !important; min-height: 1px !important; box-shadow: inset 0 var(--vl-rule) 0 currentColor; }
      .ML__sqrt-line:before { background: none !important; min-height: 1px !important; box-shadow: inset 0 var(--vl-rule) 0 currentColor; }
      .ML__latex .overline .overline-line:before, .ML__latex .underline .underline-line:before { border-bottom-width: 0 !important; height: 1px; box-shadow: inset 0 calc(-1 * var(--vl-rule)) 0 currentColor; }
      .ML__latex .overline .overline-line:after, .ML__latex .underline .underline-line:after { border-bottom-width: 0 !important; }
      /* the zero-width space MathLive puts in each vertical list (a strut for its table layout) is not printed: a PDF's text has none */
      .ML__vlist-s { visibility: hidden; }
      ${MATH_GLUE_CSS}
    `)
  }
  if (!root.adoptedStyleSheets.includes(thinRules)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, thinRules]
}

function configureMathfield(mf: MathfieldElement) {
  useThinRules(mf)
  // the field shows its caret through the editor's scrolling, once the page is laid out
  mf.onScrollIntoView = () => requestScroll()
  mf.mathVirtualKeyboardPolicy = 'manual'
  mf.smartFence = true
  mf.smartSuperscript = true
  mf.popoverPolicy = 'auto'
  mf.macros = { ...mf.macros, ...PACKAGE_MACROS, ...MACROS, ...projectMacros }
  mf.inlineShortcuts = {
    ...mf.inlineShortcuts,
    infinity: '\\infty',
    inf: '\\infty',
    '<=': '\\le',
    '>=': '\\ge',
    '!=': '\\ne',
    '->': '\\to',
    '=>': '\\implies',
    '<=>': '\\iff',
    '+-': '\\pm',
    '...': '\\dots',
    // n-th roots: sqrt (MathLive's own) is the square root, cbrt the cube root, nroot asks for the index
    cbrt: '\\sqrt[3]{#?}',
    nroot: '\\sqrt[#?]{#?}',
    root: '\\sqrt[#?]{#?}',
    '3rt': '\\sqrt[3]{#?}',
    '4rt': '\\sqrt[4]{#?}',
  }
  // Ctrl+Alt+R: n-th root with the selection (or a slot) as radicand and the cursor in the index
  mf.keybindings = [
    ...mf.keybindings,
    { key: 'ctrl+alt+[KeyR]', command: ['insert', '\\sqrt[#?]{#@}', { selectionMode: 'placeholder' }] },
    { key: 'cmd+alt+[KeyR]', command: ['insert', '\\sqrt[#?]{#@}', { selectionMode: 'placeholder' }] },
  ]
}

/** Insert `latex` (a MathLive template: #@ selection, #? slot) at the caret of the formula being edited, starting a formula when the caret is in text. */
export function insertMathTemplate(editor: Editor, latex: string) {
  const into = (mf: MathfieldElement) => mf.executeCommand(['insert', latex, { selectionMode: 'placeholder', focus: true, feedback: false }])
  const active = () => {
    const a = document.activeElement
    return a?.tagName === 'MATH-FIELD' && a.closest('.ProseMirror') ? (a as MathfieldElement) : null
  }
  const mf = active()
  if (mf) return into(mf)
  editor.chain().focus().insertInlineMath().run()
  const wait = (n: number) => {
    const m = active()
    if (m) into(m)
    else if (n < 20) requestAnimationFrame(() => wait(n + 1))
  }
  wait(0)
}

/** a formula's element → opens it for editing with the caret nearest a point (clientX, clientY) */
export const mathEditors = new WeakMap<Element, (x: number, y: number) => void>()

/** Focus the math field rendered for the node at `pos`. */
export function focusMathAt(view: EditorView, pos: number, where: 'start' | 'end' = 'end') {
  const tryFocus = (attempt: number) => {
    const dom = view.nodeDOM(pos) as HTMLElement | null
    const mf = dom?.querySelector?.('math-field') as MathfieldElement | null
    if (!mf) {
      if (attempt < 5) requestAnimationFrame(() => tryFocus(attempt + 1))
      return
    }
    // Focusing MathLive's keyboard sink directly takes effect synchronously, so
    // keys typed right after `$` already land inside the equation.
    const sink = mf.shadowRoot?.querySelector('[part=keyboard-sink]') as HTMLElement | null
    sink?.focus({ preventScroll: true })
    mf.focus()
    mf.executeCommand(where === 'start' ? 'moveToMathfieldStart' : 'moveToMathfieldEnd')
    if (document.activeElement !== mf && attempt < 5) requestAnimationFrame(() => tryFocus(attempt + 1))
  }
  tryFocus(0)
}

/* ---------------------------------------------------- spatial arrow keys */

type Box = { i: number; b: DOMRect; depth: number }

function caretBox(mf: MathfieldElement, p: number): { x: number; ref: DOMRect } | null {
  const here = mf.getElementInfo(p)
  if (here?.bounds && here.bounds.width > 0 && p > 0) return { x: here.bounds.right, ref: here.bounds }
  const next = mf.getElementInfo(Math.min(p + 1, mf.lastOffset))
  if (next?.bounds) return { x: next.bounds.left, ref: next.bounds }
  return here?.bounds ? { x: here.bounds.right, ref: here.bounds } : null
}

/**
 * Up/Down inside an equation go to whatever is visually above/below the caret
 * (sum limits, fraction parts, exponents, matrix rows…), like a graphing calculator.
 * Returns false when nothing is there, so the caller can leave the equation.
 */
export function moveVertically(mf: MathfieldElement, dir: -1 | 1): boolean {
  const p = mf.position
  const cur = caretBox(mf, p)
  if (!cur) return false
  const { x, ref } = cur
  const cy = (ref.top + ref.bottom) / 2
  const curDepth = mf.getElementInfo(p)?.depth ?? 0
  const boxes: Box[] = []
  // atoms that own the branch the caret is in (the \\sum of its limits, the \\frac of its parts…)
  const owners = new Set<number>()
  let d = curDepth
  for (let i = 1; i <= mf.lastOffset; i++) {
    const info = mf.getElementInfo(i)
    const depth = info?.depth ?? 0
    if (i > p && depth < d) {
      owners.add(i)
      d = depth
    }
    if (i === p) continue
    const b = info?.bounds
    if (!b || b.width <= 0 || b.height <= 0) continue
    boxes.push({ i, b, depth })
  }
  const maxDx = Math.max(40, ref.height * 2.5)
  let best: Box | null = null
  let bestScore = Infinity
  for (const c of boxes) {
    if (owners.has(c.i)) continue
    const { b } = c
    const ccy = (b.top + b.bottom) / 2
    // must lie on the requested side of the caret's box
    if (dir < 0 ? !(ccy < cy - 2 && b.top < ref.top) : !(ccy > cy + 2 && b.bottom > ref.bottom)) continue
    const dy = Math.abs(ccy - cy)
    const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0
    if (dx > maxDx) continue
    const score = dy + 3 * dx + (c.depth < curDepth ? 40 : 0)
    if (score < bestScore) {
      bestScore = score
      best = c
    }
  }
  if (!best) return false
  const { b } = best
  const tx = Math.min(Math.max(x, b.left + 0.5), b.right - 0.5)
  let target = best.i
  try {
    const o = mf.getOffsetFromPoint(tx, (b.top + b.bottom) / 2)
    const ob = o !== p ? mf.getElementInfo(o)?.bounds : undefined
    if (ob && Math.abs((ob.top + ob.bottom) / 2 - (b.top + b.bottom) / 2) < Math.max(4, b.height / 2)) target = o
    else if (o !== p && o >= 0 && !ob) target = o
  } catch {
    /* keep best.i */
  }
  // landing left of the first atom of a branch: prefer the branch start
  if (x <= b.left + 0.5 && target === best.i) {
    const prev = mf.getElementInfo(best.i - 1)
    const pb = prev?.bounds
    if (!pb || Math.abs((pb.top + pb.bottom) / 2 - (b.top + b.bottom) / 2) > b.height / 2) target = best.i - 1
  }
  if (target === p) return false
  mf.position = target
  return true
}

/** opening command → closing command, auto-closed like the plain ( [ { | fences */
const AUTO_CLOSE: Record<string, string> = {
  '\\langle': '\\rangle',
  '\\lfloor': '\\rfloor',
  '\\lceil': '\\rceil',
  '\\lvert': '\\rvert',
  '\\lVert': '\\rVert',
  '\\Vert': '\\Vert',
  '\\|': '\\|',
  '\\lbrace': '\\rbrace',
  '\\{': '\\}',
}

/**
 * MathLive shows an auto-inserted closing bracket in grey until it is typed.
 * Once the caret has left the bracket pair (or the equation), treat it as
 * typed so it turns solid.
 */
function settleFences(mf: MathfieldElement, all: boolean) {
  const model = (mf as any)._mathfield?.model
  if (!model?.root) return
  const inside = new Set<unknown>()
  if (!all) {
    let a = model.at(model.position)?.parent
    while (a) {
      inside.add(a)
      a = a.parent
    }
  }
  let changed = false
  const walk = (atom: any) => {
    for (const c of atom.children ?? []) {
      if (c.type === 'leftright' && c.rightDelim === '?' && !inside.has(c)) {
        c.rightDelim = c.matchingRightDelim()
        c.isDirty = true
        changed = true
      }
      walk(c)
    }
  }
  walk(model.root)
  // re-render without reparsing (setting an option schedules a redraw)
  if (changed) mf.minFontScale = mf.minFontScale
}

function suggestionsOpen() {
  return !!document.getElementById('mathlive-suggestion-popover')?.classList.contains('is-visible')
}

function isMath(node: PMNode | null | undefined) {
  return !!node && (node.type.name === 'mathInline' || node.type.name === 'mathDisplay')
}

type ExitDir = 'forward' | 'backward' | 'upward' | 'downward'

/** what the line breaker (texbreak.ts) asks of an inline formula it breaks across lines */
interface Split {
  /** the children of .ML__base (top-level operators) the formula is broken after */
  cuts: number[]
  /** what each \\medmuskip and \\thickmuskip gains in each part (px); sk: the interline glue above the line the part starts, beyond \\baselineskip */
  parts: { med: number; thick: number; sk?: number; st?: number }[]
}

function splitOf(decorations: readonly Decoration[] | undefined): string | null {
  for (const d of decorations ?? []) if ((d as any).spec?.texSplit) return (d as any).spec.texSplit as string
  return null
}

/** a page break (pages.ts) before a part of the formula: the part and the gap to put before it */
interface PieceGap {
  piece: number
  key: string
  build: () => HTMLElement
}

function gapOf(decorations: readonly Decoration[] | undefined): PieceGap | null {
  for (const d of decorations ?? []) if ((d as any).spec?.pageGap) return (d as any).spec.pageGap as PieceGap
  return null
}

/**
 * An inline formula broken across lines, as TeX breaks one after a binary operator or a relation:
 * each part is a copy of the math field's rendering (its shadow tree, with MathLive's stylesheets)
 * clipped to the part's stretch of the formula, the parts separated by a line break. The math field
 * itself stays in the page, invisible and out of the flow (the line breaker measures it). It is also
 * edited that way: the field has the keyboard, the parts show what it draws, caret and selection
 * included, so editing a formula never changes how its paragraph is set.
 */
class SplitView {
  key = ''
  private els: HTMLElement[] = []
  private hosts: HTMLElement[] = []
  private split: Split | null = null
  private gap: PieceGap | null = null
  private gapEl: HTMLElement | null = null
  constructor(
    private dom: HTMLElement,
    private mf: MathfieldElement,
  ) {}

  /** a page break before a part: the page's gap goes before it (after the line break) */
  setGap(g: PieceGap | null) {
    if (g && this.gap && g.key === this.gap.key && g.piece === this.gap.piece && this.gapEl?.isConnected) return
    this.gapEl?.remove()
    this.gapEl = null
    this.gap = g
    const wrap = g ? this.hosts[g.piece]?.parentElement : null
    const before = wrap?.previousElementSibling?.classList.contains('tex-lsk') ? wrap.previousElementSibling : wrap
    if (!g || !before) return
    this.gapEl = g.build()
    before.before(this.gapEl)
  }

  clear() {
    this.gapEl?.remove()
    this.gapEl = null
    for (const e of this.els) e.remove()
    this.els = []
    this.hosts = []
    this.split = null
    this.key = ''
    this.dom.classList.remove('tex-split')
  }

  /** whether the math field's rendering has the operators the split is at */
  private valid(sp: Split) {
    const kids = mathAtoms(this.mf.shadowRoot?.querySelector('.ML__base'))
    return sp.cuts.every((c) => kids[c + 1]?.getAttribute('style')?.startsWith('display:inline-block;width:') && kids[c + 2])
  }

  /** shows the formula in the parts `key` (a JSON Split) asks for; false if its rendering is not there yet */
  show(key: string | null): boolean {
    return measure(() => this.showNow(key))
  }
  private showNow(key: string | null): boolean {
    if (!key) {
      if (this.key) this.clear()
      return true
    }
    const sp = JSON.parse(key) as Split
    const root = this.mf.shadowRoot
    const src = root?.querySelector('.ML__container')
    // not drawn yet (it draws a new value in the next frame): the parts shown stay until it is
    if (!root || !src || !this.valid(sp)) return false
    this.clear()
    const editing = this.mf.hasFocus()
    for (let j = 0; j < sp.parts.length; j++) {
      if (j) {
        const br = document.createElement('span')
        br.className = 'tex-br math-br'
        br.append(document.createElement('br'))
        this.dom.append(br)
        this.els.push(br)
      }
      const wrap = document.createElement('span')
      wrap.className = 'ml-piece'
      const host = document.createElement('span')
      host.className = 'ml-piece-in'
      host.style.setProperty('--tex-med', `${sp.parts[j].med}px`)
      host.style.setProperty('--tex-thick', `${sp.parts[j].thick}px`)
      const sr = host.attachShadow({ mode: 'open' })
      sr.adoptedStyleSheets = root.adoptedStyleSheets
      const copy = src.cloneNode(true) as HTMLElement
      copy.style.visibility = ''
      // the caret is drawn in the part it is in while the formula is edited
      for (const x of copy.querySelectorAll(editing ? '.ML__toggles, [part=keyboard-sink]' : '.ML__toggles, .ML__caret, [part=keyboard-sink]')) x.remove()
      // only the part's atoms are drawn (the others keep their place), so a printed page has its text once
      const kids = mathAtoms(copy.querySelector('.ML__base'))
      const from = j ? sp.cuts[j - 1] + 2 : 0
      const to = j < sp.cuts.length ? sp.cuts[j] : kids.length - 1
      for (let i = 0; i < kids.length; i++) if (i < from || i > to) (kids[i] as HTMLElement).style.visibility = 'hidden'
      sr.append(copy)
      wrap.append(host)
      // the interline glue above the part's line, at its start (after a page's gap: TeX drops glue at a page break)
      const sk = sp.parts[j].sk || sp.parts[j].st ? lineSkip(sp.parts[j].sk ?? 0, 0, sp.parts[j].st ?? 0) : null
      if (sk) {
        this.dom.append(sk)
        this.els.push(sk)
      }
      this.dom.append(wrap)
      this.els.push(wrap)
      this.hosts.push(host)
    }
    this.split = sp
    this.key = key
    this.dom.classList.add('tex-split')
    this.measure()
    this.setGap(this.gap)
    return true
  }

  /** clips each part to its stretch of the formula: from the start of the atom after the break to the end of the operator before the next */
  measure() {
    const sp = this.split
    if (!sp) return
    this.hosts.forEach((host, j) => {
      const sr = host.shadowRoot!
      const latex = sr.querySelector('.ML__latex')
      const kids = mathAtoms(sr.querySelector('.ML__base'))
      if (!latex || !kids.length) return
      const L = latex.getBoundingClientRect()
      const from = j ? kids[sp.cuts[j - 1] + 2].getBoundingClientRect().left - L.left : 0
      const to = j < sp.cuts.length ? kids[sp.cuts[j]].getBoundingClientRect().right - L.left : L.width
      const wrap = host.parentElement!
      wrap.style.width = `${Math.max(0, to - from)}px`
      host.style.marginLeft = `${-from}px`
      // the formula's own ends may overhang (an italic f); a cut is clipped exactly
      wrap.style.clipPath = `inset(-3em ${j < sp.cuts.length ? 0 : '-1em'} -3em ${j ? 0 : '-1em'})`
    })
  }

  /** where in the formula a point of a part is (clientX, clientY), from the formula's top left */
  formulaPoint(host: HTMLElement, x: number, y: number): { x: number; y: number } | null {
    const a = host.shadowRoot?.querySelector('.ML__latex')?.getBoundingClientRect()
    return a ? { x: x - a.left, y: y - a.top } : null
  }
}

/*
 * A remote change (a shared session) can make ProseMirror redraw the paragraph around a formula
 * someone is editing, which replaces its math field. The new field takes over the focus and caret.
 */
type LiveMath = { display: boolean; latex: () => string; pos: () => number; take: (caret: number, unsaved: string | null) => void }
const liveMath = new Set<LiveMath>()
/** the transaction being applied came from another user (y-prosemirror marks those with its y-sync meta) */
let remoteChange = false
function isRemote(tr: { getMeta(k: string): unknown }): boolean {
  const meta = (tr as unknown as { meta?: Record<string, unknown> }).meta ?? {}
  return Object.keys(meta).some((k) => k.startsWith('y-sync') && (meta[k] as { isChangeOrigin?: boolean } | null)?.isChangeOrigin === true)
}
function handOff(display: boolean, latex: string, unsaved: string | null, at: number, caret: number) {
  // A redraw of the same formula: the new field has the same LaTeX near the same place. Only a change
  // from someone else may also have changed the formula itself. A local change that removes or converts
  // a formula ($$ → display, Backspace on an empty one…) never hands the focus to another formula.
  const otherOk = remoteChange
  // the new view's DOM is in the document once ProseMirror's update has finished
  queueMicrotask(() => {
    const dist = (v: LiveMath) => Math.abs(v.pos() - at) + (v.latex() === latex ? 0 : otherOk ? 1000 : Infinity)
    let best: LiveMath | null = null
    for (const v of liveMath) {
      if (v.display !== display || v.pos() < 0) continue
      if (!best || dist(v) < dist(best)) best = v
    }
    if (best && dist(best) < 1000 + 64) best.take(caret, unsaved)
  })
}

function makeMathView(display: boolean) {
  return ({ node, editor, getPos, decorations }: { node: PMNode; editor: Editor; getPos: () => number | undefined; decorations?: readonly Decoration[] }) => {
    let current = node
    const dom = document.createElement(display ? 'div' : 'span')
    dom.className = display ? 'math-display' : 'math-inline'
    dom.contentEditable = 'false'

    const mf = new MathfieldElement()
    useThinRules(mf)
    if (!display) mf.setAttribute('default-mode', 'inline-math')
    mf.addEventListener('mount', () => configureMathfield(mf), { once: true })
    mf.value = node.attrs.latex
    if (!editor.isEditable) mf.readOnly = true
    dom.append(mf)

    // an inline formula the line breaker breaks across lines
    const split = display ? null : new SplitView(dom, mf)
    let wantSplit: string | null = null
    let splitRaf = 0
    const showSplit = (attempt = 0) => {
      cancelAnimationFrame(splitRaf)
      if (!split || split.show(wantSplit)) return
      // the math field has not drawn its new value yet
      if (attempt < 10) splitRaf = requestAnimationFrame(() => showSplit(attempt + 1))
    }
    // edited in its parts: they are copied again when the caret or the selection moves
    const refreshParts = () => {
      if (split?.key) requestAnimationFrame(() => split.key && split.show(split.key))
    }
    if (split) {
      wantSplit = splitOf(decorations)
      split.setGap(gapOf(decorations))
      if (wantSplit) requestAnimationFrame(() => showSplit())
    }

    // a click edits the formula with the caret where the click was (pointer.ts decides click or drag)
    mathEditors.set(dom, (x: number, y: number) => {
      const sink = mf.shadowRoot?.querySelector('[part=keyboard-sink]') as HTMLElement | null
      sink?.focus({ preventScroll: true })
      mf.focus()
      // in a formula broken across lines, the point in the part clicked is the same point of the whole formula
      const host = split?.key ? ([...dom.querySelectorAll<HTMLElement>('.ml-piece')].find((w) => {
        const r = w.getBoundingClientRect()
        return x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 4 && y <= r.bottom + 4
      })?.querySelector('.ml-piece-in') as HTMLElement | null) : null
      let px = x
      let py = y
      if (host && split) {
        const p = split.formulaPoint(host, x, y)
        const b = mf.shadowRoot?.querySelector('.ML__latex')?.getBoundingClientRect()
        if (!p || !b) return
        px = b.left + p.x
        py = b.top + p.y
      }
      try {
        mf.position = mf.getOffsetFromPoint(px, py)
      } catch {
        /* leave the caret where focusing put it */
      }
    })

    let numBtn: HTMLButtonElement | null = null
    if (display) {
      dom.classList.toggle('numbered', !!node.attrs.numbered)
      if (node.attrs.env) dom.dataset.env = node.attrs.env
      numBtn = document.createElement('button')
      numBtn.className = 'eq-num-toggle'
      numBtn.title = 'Toggle equation number'
      numBtn.textContent = '#'
      numBtn.addEventListener('mousedown', (e) => e.preventDefault())
      numBtn.addEventListener('click', () => {
        const pos = getPos()
        if (typeof pos !== 'number') return
        editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'numbered', !current.attrs.numbered))
      })
      dom.append(numBtn)

      const grip = document.createElement('span')
      grip.className = 'eq-grip'
      grip.title = 'Drag to move the equation'
      grip.textContent = '⠿'
      grip.addEventListener('mousedown', () => {
        const pos = getPos()
        if (typeof pos !== 'number') return
        dom.draggable = true
        editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)))
        const reset = () => {
          dom.draggable = false
          document.removeEventListener('mouseup', reset)
          dom.removeEventListener('dragend', reset)
        }
        document.addEventListener('mouseup', reset)
        dom.addEventListener('dragend', reset)
      })
      dom.append(grip)
    }

    const view = () => editor.view

    const exit = (dir: ExitDir) => {
      const pos = getPos()
      if (typeof pos !== 'number') return
      const v = view()
      const { doc } = v.state
      const after = pos + current.nodeSize
      let tr = v.state.tr
      let sel: Selection
      const back = dir === 'backward' || dir === 'upward'
      if (!display) {
        sel = TextSelection.create(doc, back ? pos : after)
      } else if (back) {
        const $p = doc.resolve(pos)
        const found = Selection.findFrom($p, -1, true)
        if (found) sel = found
        else {
          tr = tr.insert(pos, v.state.schema.nodes.paragraph.create())
          sel = TextSelection.create(tr.doc, pos + 1)
        }
      } else {
        const $a = doc.resolve(after)
        const found = Selection.findFrom($a, 1, true)
        if (found) sel = found
        else {
          tr = tr.insert(after, v.state.schema.nodes.paragraph.create())
          sel = TextSelection.create(tr.doc, after + 1)
        }
      }
      v.focus()
      v.dispatch(tr.setSelection(sel).scrollIntoView())
    }

    const remove = () => {
      const pos = getPos()
      if (typeof pos !== 'number') return
      const v = view()
      let tr = v.state.tr.delete(pos, pos + current.nodeSize)
      if (display) {
        // keep a paragraph where the equation was so the caret has a home
        const para = v.state.schema.nodes.paragraph.create()
        tr = tr.insert(pos, para)
        tr = tr.setSelection(TextSelection.create(tr.doc, pos + 1))
      } else {
        tr = tr.setSelection(TextSelection.create(tr.doc, pos))
      }
      v.focus()
      v.dispatch(tr)
    }

    const toDisplay = () => {
      const pos = getPos()
      if (typeof pos !== 'number') return
      const v = view()
      const $pos = v.state.doc.resolve(pos)
      const para = $pos.parent
      if (para.type.name !== 'paragraph' || para.childCount !== 1) return false
      const start = $pos.before()
      const tr = v.state.tr.replaceWith(start, start + para.nodeSize, v.state.schema.nodes.mathDisplay.create({ latex: '' }))
      v.dispatch(tr)
      focusMathAt(v, start, 'end')
      return true
    }

    mf.addEventListener('input', (ev: Event) => {
      // auto-close \\langle, \\lfloor, \\{ … typed as commands
      if ((ev as InputEvent).inputType !== 'insertFromPaste' && mf.mode === 'math') {
        const left = mf.getElementInfo(mf.position)?.latex?.trim()
        const close = left && AUTO_CLOSE[left]
        if (close) {
          mf.executeCommand('deleteBackward')
          mf.insert(`\\left${left}#0\\right${close}`, { format: 'latex', selectionMode: 'placeholder' })
        }
      }
      let v = mf.getValue()
      const norm = normalizeMath(v)
      if (norm !== v) {
        const p = mf.position
        mf.setValue(norm, { silenceNotifications: true })
        try { mf.position = Math.min(p + 1, mf.lastOffset) } catch { /* ignore */ }
        v = mf.getValue()
      }
      const pos = getPos()
      if (typeof pos !== 'number' || v === current.attrs.latex) return
      view().dispatch(view().state.tr.setNodeAttribute(pos, 'latex', v))
    })

    mf.addEventListener('move-out', (e: Event) => {
      e.preventDefault()
      exit((e as CustomEvent).detail.direction)
    })

    mf.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        const mod = e.metaKey || e.ctrlKey
        const empty = mf.getValue().trim() === ''
        let handled = true
        const busy = mf.mode === 'latex' || suggestionsOpen()
        if (busy && (e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) handled = false
        else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !mod && !e.altKey) {
          const dir = e.key === 'ArrowUp' ? -1 : 1
          if (!moveVertically(mf, dir)) exit(dir < 0 ? 'upward' : 'downward')
        } else if (e.key === 'Escape') exit('forward')
        else if (e.key === 'Enter' && mod) {
          exit('forward')
          editor.commands.insertPageBreak()
        } else if (e.key === 'Enter' && e.shiftKey && display) {
          // multi-line equation
          if (!/\\begin\{(aligned|gathered|split|cases)/.test(mf.getValue())) {
            const v = mf.getValue()
            mf.setValue(`\\begin{aligned}${v}\\\\ \\end{aligned}`)
            mf.executeCommand('moveToMathfieldEnd')
          } else {
            mf.executeCommand('addRowAfter')
          }
        } else if (e.key === 'Enter' && !e.shiftKey) exit('forward')
        else if (e.key === '$') {
          if (!(empty && !display && toDisplay())) exit('forward')
        } else if (e.key === 'Backspace' && empty) remove()
        else handled = false
        if (handled) {
          e.preventDefault()
          e.stopPropagation()
        }
      },
      { capture: true },
    )

    // Clipboard: copy as $…$ so it pastes as math anywhere; accept $…$ / \[…\] when pasting in.
    const copyOut = (e: ClipboardEvent, cut: boolean) => {
      const whole = mf.selectionIsCollapsed
      const latex = whole ? mf.getValue() : mf.getValue(mf.selection, 'latex')
      if (!latex || !e.clipboardData) return
      e.preventDefault()
      e.stopPropagation()
      e.clipboardData.setData('text/plain', display && whole ? `$$${latex}$$` : `$${latex}$`)
      e.clipboardData.setData(MATH_MIME, latex)
      if (cut && !whole) mf.executeCommand('deleteBackward')
    }
    mf.addEventListener('copy', (e) => copyOut(e, false), { capture: true })
    mf.addEventListener('cut', (e) => copyOut(e, true), { capture: true })
    mf.addEventListener(
      'paste',
      (e: ClipboardEvent) => {
        const cd = e.clipboardData
        if (!cd) return
        const raw = cd.getData(MATH_MIME) || cd.getData('text/plain')
        if (!raw) return
        e.preventDefault()
        e.stopPropagation()
        mf.insert(normalizeMath(stripMathDelimiters(raw)), { format: 'latex', selectionMode: 'after' })
      },
      { capture: true },
    )

    // check after the keystroke has finished (the caret moves into a new pair after it is created)
    let settleRaf = 0
    mf.addEventListener('selection-change', () => {
      cancelAnimationFrame(settleRaf)
      settleRaf = requestAnimationFrame(() => settleFences(mf, !mf.hasFocus()))
    })
    mf.addEventListener('focus', () => dom.classList.add('editing'))
    if (split) for (const ev of ['selection-change', 'focus', 'blur']) mf.addEventListener(ev, refreshParts)
    mf.addEventListener('blur', () => {
      settleFences(mf, true)
      dom.classList.remove('editing')
      // Throw away equations that were created and abandoned empty.
      setTimeout(() => {
        if (document.activeElement === mf) return
        const pos = getPos()
        if (typeof pos !== 'number') return
        const n = view().state.doc.nodeAt(pos)
        if (n === current && (current.attrs.latex ?? '').trim() === '') {
          view().dispatch(view().state.tr.delete(pos, pos + current.nodeSize))
        }
      }, 50)
    })

    let lastPos = getPos() ?? -1
    const live: LiveMath = {
      display,
      latex: () => mf.getValue(),
      pos: () => getPos() ?? -1,
      take: (caret, unsaved) => {
        if (!mf.isConnected) return
        // keys typed into the old field that did not reach the document yet
        if (unsaved != null && unsaved !== current.attrs.latex) {
          mf.setValue(unsaved, { silenceNotifications: true })
          const pos = getPos()
          if (typeof pos === 'number') view().dispatch(view().state.tr.setNodeAttribute(pos, 'latex', unsaved))
        }
        const sink = mf.shadowRoot?.querySelector('[part=keyboard-sink]') as HTMLElement | null
        sink?.focus({ preventScroll: true })
        mf.focus()
        try {
          mf.position = Math.min(caret, mf.lastOffset)
        } catch {
          /* ignore */
        }
      },
    }
    liveMath.add(live)
    // a formula that draws a new size is set again before that frame is painted
    const unobserve = observeSize(mf, editor.view)
    mf.addEventListener('focus', () => (lastPos = getPos() ?? lastPos))

    return {
      dom,
      update(n: PMNode, decos?: readonly Decoration[]) {
        if (n.type !== current.type) return false
        lastPos = getPos() ?? lastPos
        const changed = n.attrs.latex !== current.attrs.latex
        current = n
        if (mf.getValue() !== n.attrs.latex) {
          // someone else changed the formula (a shared session) while this one edits it: keep the caret
          if (mf.hasFocus()) {
            const at = mf.position
            mf.setValue(n.attrs.latex, { silenceNotifications: true })
            try {
              mf.position = Math.min(at, mf.lastOffset)
            } catch {
              /* the formula is shorter now */
            }
          } else mf.setValue(n.attrs.latex, { silenceNotifications: true })
        }
        if (mf.readOnly !== !editor.isEditable) mf.readOnly = !editor.isEditable
        if (split) {
          const want = splitOf(decos)
          // the parts are copies of what the math field draws: a new value is copied once it is drawn
          if (changed || want !== wantSplit || want !== split.key) {
            wantSplit = want
            showSplit()
          } else split.measure()
          split.setGap(gapOf(decos))
        }
        if (display) {
          dom.classList.toggle('numbered', !!n.attrs.numbered)
          if (n.attrs.env) dom.dataset.env = n.attrs.env
          else delete dom.dataset.env
        }
        return true
      },
      selectNode() {
        dom.classList.add('selected')
      },
      deselectNode() {
        dom.classList.remove('selected')
      },
      stopEvent(e: Event) {
        const t = e.target as globalThis.Node | null
        if (!t) return false
        return t === mf || mf.contains(t) || (numBtn != null && numBtn.contains(t)) || !!(t as Element).closest?.('.ml-piece')
      },
      ignoreMutation() {
        return true
      },
      destroy() {
        unobserve()
        liveMath.delete(live)
        if (mf.hasFocus()) {
          const v = mf.getValue()
          handOff(display, v, v !== current.attrs.latex ? v : null, lastPos, mf.position)
        }
      },
    }
  }
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    math: {
      insertInlineMath: (latex?: string) => ReturnType
      insertDisplayMath: (latex?: string, numbered?: boolean) => ReturnType
    }
  }
}

export const MathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { latex: { default: '' } }
  },
  parseHTML() {
    return [{ tag: 'span[data-math-inline]', getAttrs: (el) => ({ latex: (el as HTMLElement).getAttribute('data-latex') ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-math-inline': '', 'data-latex': node.attrs.latex }), `$${node.attrs.latex}$`]
  },
  renderText({ node }) {
    return `$${node.attrs.latex}$`
  },
  addNodeView() {
    return makeMathView(false) as any
  },
  addCommands() {
    return {
      insertInlineMath:
        (latex = '') =>
        ({ state, dispatch, view }) => {
          const { from } = state.selection
          if (dispatch) {
            dispatch(state.tr.replaceSelectionWith(this.type.create({ latex }), false))
            focusMathAt(view, from, 'end')
          }
          return true
        },
    }
  },
})

export const MathDisplay = Node.create({
  name: 'mathDisplay',
  group: 'block',
  atom: true,
  selectable: true,
  // not draggable as a whole: Chrome would start a drag instead of letting
  // clicks and drags place the caret / select inside the equation. The grip
  // handle on the left makes it draggable on demand.
  draggable: false,
  addAttributes() {
    // env: the amsmath environment it came from (align, gather, multline...), null for \\[ \\] and equation
    return { latex: { default: '' }, numbered: { default: false }, label: { default: null }, env: { default: null } }
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-math-display]',
        getAttrs: (el) => ({
          latex: (el as HTMLElement).getAttribute('data-latex') ?? '',
          numbered: (el as HTMLElement).hasAttribute('data-numbered'),
          env: (el as HTMLElement).getAttribute('data-env') || null,
        }),
      },
    ]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-math-display': '',
        'data-latex': node.attrs.latex,
        ...(node.attrs.numbered ? { 'data-numbered': '' } : {}),
        ...(node.attrs.env ? { 'data-env': node.attrs.env } : {}),
      }),
      `\\[${node.attrs.latex}\\]`,
    ]
  },
  renderText({ node }) {
    return `$$${node.attrs.latex}$$`
  },
  addNodeView() {
    return makeMathView(true) as any
  },
  addCommands() {
    return {
      insertDisplayMath:
        (latex = '', numbered = false) =>
        ({ state, dispatch, view }) => {
          const node = this.type.create({ latex, numbered })
          const { $from } = state.selection
          let tr = state.tr
          let pos: number
          // Replace an empty paragraph, otherwise insert after the current block.
          if ($from.parent.type.name === 'paragraph' && $from.parent.content.size === 0 && $from.depth >= 1) {
            pos = $from.before()
            tr = tr.replaceWith(pos, $from.after(), node)
          } else {
            pos = $from.depth >= 1 ? $from.after(1) : $from.pos
            tr = tr.insert(pos, node)
          }
          if (dispatch) {
            dispatch(tr)
            focusMathAt(view, pos, 'end')
          }
          return true
        },
    }
  },
})

export const MATH_MIME = 'application/x-vlx-math'

/** `$x$`, `$$x$$`, `\\(x\\)`, `\\[x\\]` -> `x` (other text is returned as is). */
export function stripMathDelimiters(t: string): string {
  const s = t.trim()
  const m =
    /^\$\$([\s\S]*)\$\$$/.exec(s) ?? /^\$([\s\S]*)\$$/.exec(s) ?? /^\\\[([\s\S]*)\\\]$/.exec(s) ?? /^\\\(([\s\S]*)\\\)$/.exec(s)
  return (m ? m[1] : s).trim()
}

/**
 * Copy & paste between the text and equations: a selection spanning text and
 * equations copies as LaTeX ($…$) for other apps, and pasted text containing
 * $…$ / \\[…\\] (or an equation copied from a math field) becomes live math.
 */
export const MathClipboard = Extension.create({
  name: 'mathClipboard',
  addProseMirrorPlugins() {
    const key = new PluginKey('mathClipboard')
    return [
      new Plugin({
        key,
        props: {
          handlePaste(view, event) {
            const cd = event.clipboardData
            if (!cd) return false
            const $from = view.state.selection.$from
            if ($from.parent.type.spec.code) return false
            const math = cd.getData(MATH_MIME)
            if (math) {
              view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.nodes.mathInline.create({ latex: math })))
              return true
            }
            if (cd.getData('text/html') || cd.files.length) return false
            const text = cd.getData('text/plain')
            if (!/\$[^$]+\$|\\\[[\s\S]+\\\]|\\\([\s\S]+\\\)|\\begin\{(equation|align)/.test(text)) return false
            const parsed = latexHooks.parse(text)
            if (!parsed) return false
            const doc = view.state.schema.nodeFromJSON(parsed)
            const slice = new Slice(doc.content, Math.min(1, Slice.maxOpen(doc.content).openStart), Math.min(1, Slice.maxOpen(doc.content).openEnd))
            view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView())
            return true
          },
          decorations(state) {
            const sel = state.selection
            if (sel.empty || sel instanceof NodeSelection) return null
            const decos: Decoration[] = []
            state.doc.nodesBetween(sel.from, sel.to, (node, pos) => {
              if ((node.type.name === 'mathInline' || node.type.name === 'mathDisplay') && pos >= sel.from && pos + node.nodeSize <= sel.to) {
                decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'in-selection' }))
              }
            })
            return decos.length ? DecorationSet.create(state.doc, decos) : null
          },
        },
      }),
    ]
  },
})

/** Set by the app: LaTeX text -> document JSON (keeps this module free of the parser). */
export const latexHooks = { parse: (_text: string): any => null }

/** `$` typed in text: open an inline equation (wrapping any selected text). */
function startMath(view: EditorView, from: number, to: number): boolean {
  const { state } = view
  const $from = state.doc.resolve(from)
  if ($from.parent.type.spec.code) return false
  if (!$from.parent.inlineContent) return false
  if ($from.marks().some((m) => m.type.name === 'code')) return false
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset, undefined, '\ufffc')
  if (before === '\\' && from === to) {
    // escaped dollar: \$ -> literal $
    view.dispatch(state.tr.insertText('$', from - 1, to))
    return true
  }
  const selected = state.doc.textBetween(from, to)
  const node = state.schema.nodes.mathInline.create({ latex: normalizeMath(selected) })
  view.dispatch(state.tr.replaceWith(from, to, node))
  focusMathAt(view, from, 'end')
  return true
}

/**
 * Keyboard glue between the text and the math fields: arrow keys walk into
 * equations, `$` opens inline math, Backspace steps into the previous equation.
 */
export const MathKeys = Extension.create({
  name: 'mathKeys',
  addKeyboardShortcuts() {
    return {
      'Mod-m': () => this.editor.commands.insertInlineMath(),
      'Mod-Shift-m': () => this.editor.commands.insertDisplayMath(),
      'Mod-Shift-e': () => this.editor.commands.insertDisplayMath('', true),
    }
  },
  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('mathKeys'),
        // node views are destroyed while a transaction is applied: note whether it is a remote one (handOff)
        // (transactions appended after a remote one are local: the flag holds until this task's updates are done)
        filterTransaction(tr) {
          if (isRemote(tr) && !remoteChange) {
            remoteChange = true
            queueMicrotask(() => (remoteChange = false))
          }
          return true
        },
        props: {
          handleTextInput(view, from, to, text) {
            return text === '$' && startMath(view, from, to)
          },
          handleKeyDown(view, event) {
            if (event.key === '$' && !event.metaKey && !event.ctrlKey && !event.altKey) {
              const { from, to } = view.state.selection
              if (startMath(view, from, to)) {
                event.preventDefault()
                return true
              }
              return false
            }
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
            const { state } = view
            const sel = state.selection
            if (sel instanceof NodeSelection && isMath(sel.node)) {
              if (event.key === 'Enter') {
                focusMathAt(view, sel.from, 'end')
                return true
              }
              return false
            }
            if (!sel.empty) return false
            const $c = sel.$from
            const key = event.key

            // Inline equations next to the caret.
            if ((key === 'ArrowRight' || key === 'Delete') && $c.nodeAfter?.type.name === 'mathInline') {
              focusMathAt(view, $c.pos, 'start')
              return true
            }
            if ((key === 'ArrowLeft' || key === 'Backspace') && $c.nodeBefore?.type.name === 'mathInline') {
              focusMathAt(view, $c.pos - $c.nodeBefore.nodeSize, 'end')
              return true
            }

            // Display equations next to the current text block.
            if ($c.depth < 1) return false
            const atEnd = $c.parentOffset === $c.parent.content.size
            const atStart = $c.parentOffset === 0
            const blockAfterPos = $c.after()
            const blockBeforePos = $c.before()
            const nodeAfterBlock = state.doc.resolve(blockAfterPos).nodeAfter
            const nodeBeforeBlock = state.doc.resolve(blockBeforePos).nodeBefore

            const goingDown = (key === 'ArrowRight' && atEnd) || (key === 'ArrowDown' && view.endOfTextblock('down'))
            const goingUp = (key === 'ArrowLeft' && atStart) || (key === 'ArrowUp' && view.endOfTextblock('up'))
            if (goingDown && nodeAfterBlock?.type.name === 'mathDisplay') {
              focusMathAt(view, blockAfterPos, 'start')
              return true
            }
            if (goingUp && nodeBeforeBlock?.type.name === 'mathDisplay') {
              focusMathAt(view, blockBeforePos - nodeBeforeBlock.nodeSize, 'end')
              return true
            }
            if (key === 'Backspace' && atStart && nodeBeforeBlock?.type.name === 'mathDisplay') {
              const eqPos = blockBeforePos - nodeBeforeBlock.nodeSize
              if ($c.parent.content.size === 0 && $c.parent.type.name === 'paragraph') {
                view.dispatch(state.tr.delete(blockBeforePos, blockAfterPos))
              }
              focusMathAt(view, eqPos, 'end')
              return true
            }
            return false
          },
        },
      }),
    ]
  },
})

