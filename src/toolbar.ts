/*
 * The contextual toolbar: ONE source of truth for what shows when.
 *
 * The toolbar is a single row of groups (index.html, data-group=…). Which groups are visible depends on
 * where the caret is: in text, in a table, or in a formula. That mapping is GROUPS_BY_CONTEXT below, and
 * applyContext() is the only function that shows or hides a group. The math groups are generated from
 * MATH_TOOLS, so the buttons, their LaTeX, their titles and their shortcut hints live in one list.
 *
 * Everything above the DOM helpers is plain data and pure functions (tests/toolbar.test.ts).
 */
import { ROOT_TEMPLATES } from './aliases'
import { showMenu, closeMenu, type MenuEntry } from './menu'

export type Context = 'text' | 'table' | 'math' | 'display'

/** Groups that are always visible. */
const ALWAYS = ['history', 'zoom', 'insert']
const TEXT = ['para', 'size', 'fmt', 'color', 'link', 'align', 'lists']
const MATH = ['math-struct', 'math-ops', 'math-symbols', 'math-font', 'color']

export const GROUPS_BY_CONTEXT: Record<Context, readonly string[]> = {
  text: [...ALWAYS, ...TEXT],
  // a table cell holds text, but not headings or lists: the room goes to the table's own tools. The size
  // controls size the whole table when the caret is in a cell or the table is selected (tableTarget)
  table: [...ALWAYS, 'size', 'fmt', 'color', 'link', 'align', 'table'],
  math: [...ALWAYS, ...MATH],
  display: [...ALWAYS, ...MATH, 'math-num'],
}

export interface ContextInput {
  /** a formula (inline or display) has the focus */
  mathField: boolean
  /** ...and it is a display equation */
  display: boolean
  /** the text caret is inside a table */
  table: boolean
}

export function contextFor(i: ContextInput): Context {
  if (i.mathField) return i.display ? 'display' : 'math'
  return i.table ? 'table' : 'text'
}

/** Show exactly the groups of `ctx`. Setting `hidden` on every group in one pass: no intermediate state is painted. */
export function applyContext(toolbar: HTMLElement, ctx: Context) {
  const show = GROUPS_BY_CONTEXT[ctx]
  if (toolbar.dataset.ctx !== ctx) toolbar.dataset.ctx = ctx
  for (const g of toolbar.querySelectorAll<HTMLElement>('[data-group]')) {
    const on = show.includes(g.dataset.group!)
    if (g.hidden === on) g.hidden = !on
  }
}

/* ------------------------------------------------------------------ math tools */

/** What a button inserts. `#@` is the selection, `#?` an empty slot (MathLive templates). */
export interface MathInsert {
  tex: string
  /** with nothing selected: a MathLive command to run instead of inserting `tex` */
  emptyCmd?: string
}

export interface MathChoice extends MathInsert {
  label: string
  hint?: string
}

export interface MathTool {
  id: string
  group: string
  /** button face (HTML) */
  face: string
  title: string
  /** direct insert */
  insert?: MathInsert
  /** a menu of choices */
  menu?: MathChoice[]
  /** a palette of symbols (each is its own LaTeX) */
  palette?: { name: string; symbols: { tex: string; face: string; name: string }[] }[]
  /** a toggle (display equations): handled by the caller */
  toggle?: 'numbered'
  /** the text of the font tool: wraps in a font command */
  cls?: string
}

const sym = (tex: string, face: string, name = tex.replace('\\', '')) => ({ tex, face, name })

export const GREEK_LOWER = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi', 'rho', 'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega']
export const GREEK_UPPER = ['Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega']
const GREEK_CHAR: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
}

export const SYMBOL_SETS = [
  {
    name: 'Relations',
    symbols: [sym('\\le', '≤'), sym('\\ge', '≥'), sym('\\ne', '≠'), sym('\\approx', '≈'), sym('\\equiv', '≡'), sym('\\sim', '∼'), sym('\\propto', '∝'), sym('\\ll', '≪'), sym('\\gg', '≫'), sym('\\subset', '⊂'), sym('\\subseteq', '⊆'), sym('\\supset', '⊃'), sym('\\supseteq', '⊇'), sym('\\in', '∈'), sym('\\notin', '∉'), sym('\\ni', '∋')],
  },
  {
    name: 'Arrows',
    symbols: [sym('\\to', '→'), sym('\\leftarrow', '←'), sym('\\leftrightarrow', '↔'), sym('\\Rightarrow', '⇒'), sym('\\Leftarrow', '⇐'), sym('\\Leftrightarrow', '⇔'), sym('\\mapsto', '↦'), sym('\\uparrow', '↑'), sym('\\downarrow', '↓')],
  },
  {
    name: 'Operators and constants',
    symbols: [sym('\\infty', '∞'), sym('\\pm', '±'), sym('\\mp', '∓'), sym('\\times', '×'), sym('\\cdot', '·'), sym('\\div', '÷'), sym('\\partial', '∂'), sym('\\nabla', '∇'), sym('\\forall', '∀'), sym('\\exists', '∃'), sym('\\emptyset', '∅'), sym('\\cup', '∪'), sym('\\cap', '∩'), sym('\\land', '∧'), sym('\\lor', '∨'), sym('\\neg', '¬'), sym('\\ldots', '…'), sym('\\circ', '∘'), sym('\\prime', '′'), sym('\\hbar', 'ℏ')],
  },
]

const BRACKETS: MathChoice[] = [
  { label: '( )   parentheses', tex: '\\left(#@\\right)' },
  { label: '[ ]   brackets', tex: '\\left[#@\\right]' },
  { label: '{ }   braces', tex: '\\left\\{#@\\right\\}' },
  { label: '| |   absolute value', tex: '\\left|#@\\right|' },
  { label: '‖ ‖   norm', tex: '\\left\\|#@\\right\\|' },
  { label: '⟨ ⟩   angle brackets', tex: '\\left\\langle #@\\right\\rangle' },
  { label: '⌊ ⌋   floor', tex: '\\left\\lfloor #@\\right\\rfloor' },
  { label: '⌈ ⌉   ceiling', tex: '\\left\\lceil #@\\right\\rceil' },
]

const grid = (env: string, rows: number, cols: number) => `\\begin{${env}}${Array.from({ length: rows }, () => Array.from({ length: cols }, () => '#?').join('&')).join('\\\\')}\\end{${env}}`

const MATRICES: MathChoice[] = [
  { label: '( )   2×2 matrix', hint: 'pmatrix', tex: grid('pmatrix', 2, 2) },
  { label: '[ ]   2×2 matrix', hint: 'bmatrix', tex: grid('bmatrix', 2, 2) },
  { label: '| |   2×2 determinant', hint: 'vmatrix', tex: grid('vmatrix', 2, 2) },
  { label: '( )   3×3 matrix', hint: 'pmatrix', tex: grid('pmatrix', 3, 3) },
  { label: '{   cases', hint: 'cases', tex: grid('cases', 2, 2) },
]

const FONTS: [string, string, string, string][] = [
  ['bf', '<b>B</b>', 'Bold \\mathbf', '\\mathbf{#@}'],
  ['rm', 'rm', 'Upright \\mathrm', '\\mathrm{#@}'],
  ['bb', '𝔹', 'Blackboard bold \\mathbb', '\\mathbb{#@}'],
  ['cal', '𝒞', 'Calligraphic \\mathcal', '\\mathcal{#@}'],
]

export const MATH_TOOLS: MathTool[] = [
  { id: 'frac', group: 'math-struct', face: '<span class="frac"><i>a</i><i>b</i></span>', title: 'Fraction (type /)', insert: { tex: '\\frac{#@}{#?}' } },
  { id: 'root', group: 'math-struct', face: '&radic;', title: 'Roots: square, cube and n-th root (type sqrt, cbrt, nroot or Ctrl+Alt+R)', menu: ROOT_TEMPLATES.map((r) => ({ label: r.label, hint: r.hint, tex: r.latex })) },
  { id: 'sup', group: 'math-struct', face: '<i>x</i><sup>□</sup>', title: 'Superscript (type ^)', insert: { tex: '#@^{#?}', emptyCmd: 'moveToSuperscript' } },
  { id: 'sub', group: 'math-struct', face: '<i>x</i><sub>□</sub>', title: 'Subscript (type _)', insert: { tex: '#@_{#?}', emptyCmd: 'moveToSubscript' } },
  { id: 'brackets', group: 'math-struct', face: '( ) ▾', title: 'Brackets that grow with their content (\\left … \\right)', menu: BRACKETS },
  { id: 'matrix', group: 'math-struct', face: '▦ ▾', title: 'Matrix and cases (type matrix, cases)', menu: MATRICES },
  { id: 'sum', group: 'math-ops', face: '∑', title: 'Sum with limits (type sum)', insert: { tex: '\\sum_{#?}^{#?}#?' } },
  { id: 'prod', group: 'math-ops', face: '∏', title: 'Product with limits (type prod)', insert: { tex: '\\prod_{#?}^{#?}#?' } },
  { id: 'int', group: 'math-ops', face: '∫', title: 'Integral with limits (type int)', insert: { tex: '\\int_{#?}^{#?}#?\\,\\mathrm{d}#?' } },
  { id: 'lim', group: 'math-ops', face: 'lim', title: 'Limit (type lim)', insert: { tex: '\\lim_{#?\\to #?}#?' } },
  {
    id: 'greek',
    group: 'math-symbols',
    face: 'αβ ▾',
    title: 'Greek letters (type \\alpha, \\beta …)',
    palette: [
      { name: 'Lowercase', symbols: GREEK_LOWER.map((n) => sym(`\\${n}`, GREEK_CHAR[n], n)) },
      { name: 'Uppercase', symbols: GREEK_UPPER.map((n) => sym(`\\${n}`, GREEK_CHAR[n], n)) },
    ],
  },
  { id: 'symbols', group: 'math-symbols', face: '≤ → ∞', title: 'Relations, arrows, operators (type <=, ->, =>, infinity, +-)', palette: SYMBOL_SETS },
  { id: 'text', group: 'math-symbols', face: '<span class="tx">Tx</span>', title: 'Text inside the formula (\\text{…})', insert: { tex: '\\text{#@}' } },
  ...FONTS.map(([id, face, title, tex]): MathTool => ({ id, group: 'math-font', face, title, insert: { tex }, cls: id })),
  { id: 'numbered', group: 'math-num', face: '(1)', title: 'Number this equation (\\tag, shown as (n))', toggle: 'numbered' },
]

/** The LaTeX to insert for `ins` given whether anything is selected (a pure choice, tested). */
export function templateFor(ins: MathInsert, collapsed: boolean): { tex?: string; cmd?: string } {
  if (!collapsed) return { tex: ins.tex }
  if (ins.emptyCmd) return { cmd: ins.emptyCmd }
  return { tex: ins.tex.replaceAll('#@', '#?') }
}

/* ------------------------------------------------------------------ DOM */

export interface FieldLike {
  selectionIsCollapsed: boolean
  executeCommand(c: string | [string, ...unknown[]]): boolean
  focus(o?: FocusOptions): void
}

/** Insert into the focused formula at the caret, wrapping the selection where the template says so; the field keeps the focus. */
export function insertIntoField(mf: FieldLike, ins: MathInsert) {
  const t = templateFor(ins, mf.selectionIsCollapsed)
  if (t.cmd) mf.executeCommand(t.cmd)
  else mf.executeCommand(['insert', t.tex!, { selectionMode: 'placeholder', focus: true, feedback: false }])
}

export function renderMathGroups(toolbar: HTMLElement) {
  for (const t of MATH_TOOLS) {
    const host = toolbar.querySelector<HTMLElement>(`[data-group="${t.group}"]`)
    if (!host) continue
    const b = document.createElement('button')
    b.dataset.mtool = t.id
    b.className = `math-btn mtool mtool-${t.id}`
    b.title = t.title
    b.innerHTML = t.face
    host.append(b)
  }
}

let palette: HTMLElement | null = null
export function closePalette() {
  palette?.remove()
  palette = null
}

function showPalette(anchor: HTMLElement, tool: MathTool, pick: (tex: string) => void) {
  closeMenu()
  closePalette()
  const el = document.createElement('div')
  el.className = 'sym-palette'
  for (const set of tool.palette!) {
    const h = document.createElement('div')
    h.className = 'sym-head'
    h.textContent = set.name
    el.append(h)
    const g = document.createElement('div')
    g.className = 'sym-grid'
    for (const s of set.symbols) {
      const b = document.createElement('button')
      b.textContent = s.face
      b.title = `${s.name}   ${s.tex}`
      b.addEventListener('click', () => {
        pick(s.tex)
        closePalette()
      })
      g.append(b)
    }
    el.append(g)
  }
  el.addEventListener('mousedown', (e) => e.preventDefault())
  document.body.append(el)
  palette = el
  const r = anchor.getBoundingClientRect()
  el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`
  el.style.top = `${r.bottom + 4}px`
}
if (typeof document !== 'undefined') {
  document.addEventListener('mousedown', (e) => {
    if (palette && !palette.contains(e.target as Node)) closePalette()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePalette()
  })
  window.addEventListener('blur', closePalette)
}

/** Handle a click on a math tool button: inserts into `mf`, or opens its menu / palette. */
export function runMathTool(btn: HTMLElement, mf: FieldLike, toggleNumbered: () => void) {
  const tool = MATH_TOOLS.find((t) => t.id === btn.dataset.mtool)
  if (!tool) return
  if (tool.toggle) return toggleNumbered()
  if (tool.insert) {
    closePalette()
    return insertIntoField(mf, tool.insert)
  }
  if (tool.menu) {
    closePalette()
    const entries: MenuEntry[] = tool.menu.map((c) => ({ label: c.hint ? `${c.label}   ${c.hint}` : c.label, action: () => insertIntoField(mf, c) }))
    return showMenu(btn, entries)
  }
  if (tool.palette) showPalette(btn, tool, (tex) => insertIntoField(mf, { tex }))
}
