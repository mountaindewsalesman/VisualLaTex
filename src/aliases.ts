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
