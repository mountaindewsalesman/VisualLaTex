import { mathColorsToLatex } from './texcolor'
/** Friendly aliases people naturally type that are not real LaTeX commands. */
export const MATH_ALIASES: Record<string, string> = {
  infinity: '\\infty',
  union: '\\cup',
  intersection: '\\cap',
  intersect: '\\cap',
  integral: '\\int',
  degree: '^{\\circ}',
  deg: '^{\\circ}',
  reals: '\\mathbb{R}',
  naturals: '\\mathbb{N}',
  integers: '\\mathbb{Z}',
  rationals: '\\mathbb{Q}',
  complexes: '\\mathbb{C}',
  RR: '\\mathbb{R}',
  NN: '\\mathbb{N}',
  ZZ: '\\mathbb{Z}',
  QQ: '\\mathbb{Q}',
  CC: '\\mathbb{C}',
  grad: '\\nabla',
  del: '\\partial',
  inv: '^{-1}',
  eps: '\\varepsilon',
}

const ALIAS_RE = new RegExp(`\\\\(${Object.keys(MATH_ALIASES).join('|')})(?![a-zA-Z])`, 'g')

export function normalizeMath(latex: string): string {
  return latex.replace(ALIAS_RE, (_, name) => MATH_ALIASES[name])
}

/**
 * MathLive writes a colour chosen in the toolbar as `\textcolor{#c0392b}{…}`, which xcolor rejects (a `#`
 * is not part of a colour name). The same colour as a document needs it: `\textcolor[HTML]{C0392B}{…}`.
 * Named colours (`red`, `blue!50`) and colours already given with a model are left alone.
 */
export function mathColorsToXcolor(latex: string): string {
  return mathColorsToLatex(latex)
}

/**
 * Roots, in the order of the toolbar menu. `#@` is the selected part of the formula (or an empty slot),
 * `#?` an empty slot; the formula's LaTeX is the plain \\sqrt[3]{x}.
 */
export const ROOT_TEMPLATES = [
  { label: 'Square root', hint: 'sqrt', latex: '\\sqrt{#@}' },
  { label: 'Cube root', hint: 'cbrt', latex: '\\sqrt[3]{#@}' },
  { label: 'nth root', hint: 'nroot', latex: '\\sqrt[#?]{#@}' },
] as const

