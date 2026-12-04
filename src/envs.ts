/* Names of theorem-like environments (amsthm and friends). */

/** display names for theorem-like environments, filled from \newtheorem in the preamble */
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

/** reads \newtheorem{thm}{Theorem}[section] and \newtheorem*{rem}{Remark} */
export function setEnvNamesFromPreamble(preamble: string) {
  for (const k of Object.keys(envNames)) delete envNames[k]
  for (const m of preamble.matchAll(/\\(?:new|declare)theorem\*?\s*\{([^}]+)\}\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) envNames[m[1].trim()] = m[2].trim()
}

export function envLabel(env: string): string {
  const base = env.replace(/\*$/, '')
  return envNames[base] ?? BUILTIN_NAMES[base] ?? base.charAt(0).toUpperCase() + base.slice(1)
}

export function isTheoremLike(env: string) {
  const base = env.replace(/\*$/, '')
  return base in envNames || base in BUILTIN_NAMES
}

