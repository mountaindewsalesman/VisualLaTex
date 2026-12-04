/* Theorem-like environments (amsthm and friends): names, numbering and style. */

export type TheoremStyle = 'plain' | 'definition' | 'remark'

export interface TheoremInfo {
  /** printed name, e.g. "Theorem"; may be empty (\newtheorem{problem}{}) */
  name: string
  numbered: boolean
  style: TheoremStyle
  /** counter it shares (\newtheorem{lemma}[theorem]{Lemma} counts with theorem) */
  counter: string
  /** numbered within a section: "1.2" */
  within?: string
}

/** filled from \newtheorem in the preamble */
export const theorems: Record<string, TheoremInfo> = {}
/** kept for callers that only need the printed names */
export const envNames: Record<string, string> = {}

const BUILTIN_NAMES: Record<string, string> = {
  theorem: 'Theorem', thm: 'Theorem', lemma: 'Lemma', lem: 'Lemma', proposition: 'Proposition', prop: 'Proposition',
  corollary: 'Corollary', cor: 'Corollary', definition: 'Definition', defn: 'Definition', def: 'Definition',
  remark: 'Remark', rem: 'Remark', example: 'Example', ex: 'Example', proof: 'Proof', claim: 'Claim',
  conjecture: 'Conjecture', exercise: 'Exercise', solution: 'Solution', note: 'Note', notation: 'Notation',
  problem: 'Problem', question: 'Question', answer: 'Answer', fact: 'Fact', observation: 'Observation', assumption: 'Assumption',
  hypothesis: 'Hypothesis', axiom: 'Axiom', case: 'Case', abstract: 'Abstract',
}
export const UPRIGHT = new Set(['definition', 'defn', 'def', 'remark', 'rem', 'example', 'ex', 'note', 'notation', 'proof', 'solution', 'exercise', 'problem', 'question', 'answer'])
const REMARK = new Set(['remark', 'rem', 'note', 'notation', 'case'])

const stripComments = (s: string) => s.replace(/(^|[^\\])%.*$/gm, '$1')

/** reads \theoremstyle and \newtheorem{thm}{Theorem}[section], \newtheorem{lem}[thm]{Lemma}, \newtheorem*{rem}{Remark} in order */
export function parseTheorems(preamble: string): Record<string, TheoremInfo> {
  const out: Record<string, TheoremInfo> = {}
  let style: TheoremStyle = 'plain'
  const re = /\\theoremstyle\s*\{(\w+)\}|\\(?:new|declare)theorem(\*?)\s*\{([^}]+)\}\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}\s*(?:\[([^\]]*)\])?/g
  for (const m of stripComments(preamble).matchAll(re)) {
    if (m[1]) {
      style = m[1] === 'definition' ? 'definition' : m[1] === 'remark' ? 'remark' : 'plain'
      continue
    }
    const env = m[3].trim()
    const shared = m[4]?.trim()
    out[env] = {
      name: m[5].trim(),
      numbered: m[2] !== '*',
      style,
      counter: shared && out[shared] ? out[shared].counter : env,
      within: m[6]?.trim() || (shared && out[shared] ? out[shared].within : undefined),
    }
  }
  return out
}

export function setEnvNamesFromPreamble(preamble: string) {
  for (const k of Object.keys(theorems)) delete theorems[k]
  for (const k of Object.keys(envNames)) delete envNames[k]
  Object.assign(theorems, parseTheorems(preamble))
  for (const [k, v] of Object.entries(theorems)) envNames[k] = v.name
}

export function theoremInfo(env: string): TheoremInfo | null {
  const star = env.endsWith('*')
  const base = env.replace(/\*$/, '')
  const t = theorems[base]
  if (t) return star ? { ...t, numbered: false } : t
  if (!(base in BUILTIN_NAMES) || base === 'proof' || base === 'abstract') return null
  return {
    name: BUILTIN_NAMES[base],
    numbered: !star,
    style: REMARK.has(base) ? 'remark' : UPRIGHT.has(base) ? 'definition' : 'plain',
    counter: base,
  }
}

export function envLabel(env: string): string {
  const base = env.replace(/\*$/, '')
  return theorems[base]?.name ?? BUILTIN_NAMES[base] ?? base.charAt(0).toUpperCase() + base.slice(1)
}

export function isTheoremLike(env: string) {
  const base = env.replace(/\*$/, '')
  return base in theorems || base in BUILTIN_NAMES
}

/** CSS counter name for a theorem counter */
export const counterName = (c: string) => `thm-${c.replace(/[^A-Za-z0-9_-]/g, '_')}`

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * The run-in head of a theorem as amsthm prints it: "Theorem 1.", "Solution (kavi).", "1."
 * The number comes from a CSS counter so it follows the document order.
 */
export function theoremHeadHtml(env: string, note?: string | null): string {
  const base = env.replace(/\*$/, '')
  if (base === 'proof') return `<span class="thm-head proof-head"><i>${note ? esc(note) : 'Proof'}.</i></span>`
  const t = theoremInfo(env)
  const name = t ? t.name : envLabel(env)
  const num = t?.numbered ? `<span class="thm-num" data-c="${counterName(t.counter)}"></span>` : ''
  const label = [esc(name), num].filter(Boolean).join(name && num ? ' ' : '')
  const style = t?.style ?? 'definition'
  const tag = style === 'remark' ? 'i' : 'b'
  const n = note ? ` (${esc(note)})` : ''
  return `<span class="thm-head thm-${style}"><${tag}>${label}</${tag}>${n}<${tag}>.</${tag}></span>`
}

/** CSS for the theorem counters of this preamble (reset at the start, and per section when numbered within) */
export function theoremCounterCss(preamble: string): string {
  const ts = { ...parseTheorems(preamble) }
  for (const k of Object.keys(BUILTIN_NAMES)) if (!(k in ts)) { const t = theoremInfo(k); if (t) ts[k] = t }
  const counters = new Map<string, string | undefined>()
  for (const t of Object.values(ts)) if (!counters.has(t.counter)) counters.set(t.counter, t.within)
  const S = '#pages .ProseMirror'
  const names = [...counters.keys()].map(counterName)
  const rules = [`${S} { counter-reset: sec subsec subsubsec eq fig fn ${names.join(' ')}; }`]
  const bySection = [...counters].filter(([, w]) => w === 'section').map(([c]) => counterName(c))
  if (bySection.length) rules.push(`#pages .ProseMirror h1:not([data-star]) { counter-set: subsec 0 subsubsec 0 ${bySection.map((c) => `${c} 0`).join(' ')}; }`)
  for (const [c, w] of counters) {
    const n = counterName(c)
    rules.push(`${S} .thm-num[data-c="${n}"] { counter-increment: ${n}; }`)
    rules.push(`${S} .thm-num[data-c="${n}"]::before { content: ${w === 'section' ? `counter(sec) "." ` : ''}counter(${n}); }`)
  }
  return rules.join('\n')
}
