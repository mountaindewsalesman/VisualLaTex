/* The rules between the rows of a tabular, as the editor keeps them (tables.ts draws them, latex-export.ts writes them). */

/*
 * RULES: the material between two rows (a row's `rules`, the table's `end` below the last), space separated,
 * in the order it is written:
 *   h            \hline                        c            \cline (over the cells marked ct)
 *   top[:w]      \toprule[w]                   mid[:w]      \midrule[w]            bot[:w]   \bottomrule[w]
 *   cm:a-b[:t[:w]]  \cmidrule[w](t){a-b}       add[:len]    \addlinespace[len]
 */
export interface RuleTok {
  k: 'h' | 'c' | 'top' | 'mid' | 'bot' | 'cm' | 'add'
  /** a rule's width or \addlinespace's length, as written */
  w?: string
  /** \cmidrule: its columns (1-based) and trim, as written ("lr", "l{.5em}") */
  a?: number
  b?: number
  trim?: string
}

export function parseRules(s: string | null | undefined): RuleTok[] {
  const out: RuleTok[] = []
  for (const t of String(s ?? '').split(/\s+/)) {
    if (!t) continue
    const [k, ...rest] = t.split(':')
    if (k === 'h' || k === 'c') out.push({ k })
    else if (k === 'top' || k === 'mid' || k === 'bot' || k === 'add') out.push({ k, ...(rest[0] ? { w: rest[0] } : {}) })
    else if (k === 'cm') {
      const [a, b] = (rest[0] ?? '').split('-').map((x) => parseInt(x))
      if (!(a > 0)) continue
      out.push({ k, a, b: b > 0 ? b : a, ...(rest[1] ? { trim: rest[1] } : {}), ...(rest[2] ? { w: rest[2] } : {}) })
    }
  }
  return out
}

export function writeRules(toks: RuleTok[]): string {
  return toks
    .map((t) => (t.k === 'cm' ? `cm:${t.a}-${t.b}${t.trim || t.w ? `:${t.trim ?? ''}` : ''}${t.w ? `:${t.w}` : ''}` : t.w ? `${t.k}:${t.w}` : t.k))
    .join(' ')
}

/** booktabs' rules (the others are LaTeX's \hline and \cline) */
export const isBooktabs = (t: RuleTok) => t.k !== 'h' && t.k !== 'c'

/** the LaTeX of a rule token (\cline is written from the cells) */
export function ruleLatex(t: RuleTok): string {
  switch (t.k) {
    case 'h':
      return '\\hline'
    case 'c':
      return ''
    case 'top':
      return `\\toprule${t.w ? `[${t.w}]` : ''}`
    case 'mid':
      return `\\midrule${t.w ? `[${t.w}]` : ''}`
    case 'bot':
      return `\\bottomrule${t.w ? `[${t.w}]` : ''}`
    case 'add':
      return `\\addlinespace${t.w ? `[${t.w}]` : ''}`
    case 'cm':
      return `\\cmidrule${t.w ? `[${t.w}]` : ''}${t.trim ? `(${t.trim})` : ''}{${t.a}-${t.b}}`
  }
}
