import { describe, it, expect } from 'vitest'
import { parseBib, parseRefCommand, isCiteCmd, isRefCmd } from '../src/refs'
import { matchScore } from '../src/popover'

describe('refs', () => {
  it('parses .bib entries', () => {
    const s = parseBib(`@article{knuth84,\n  author = {Knuth, Donald E.},\n  title = {Literate {P}rogramming},\n  year = 1984\n}\n@comment{x,}\n@book{lamport94, author = "Leslie Lamport and Someone Else", title = "LaTeX", year = {1994}}`)
    expect(s.map((x) => x.value)).toEqual(['knuth84', 'lamport94'])
    expect(s[0].detail).toBe('Knuth (1984): Literate Programming')
    expect(s[1].detail).toContain('Lamport')
  })
  it('parses inline commands', () => {
    expect(parseRefCommand('\\cite[p. 3]{a,b}')).toEqual({ cmd: 'cite', opts: '[p. 3]', keys: 'a,b' })
    expect(isCiteCmd('citep')).toBe(true)
    expect(isRefCmd('eqref')).toBe(true)
    expect(parseRefCommand('\\SI{1}{m}')).toBeNull()
  })
  it('matches substrings', () => {
    expect(matchScore('knuth84', 'nut')).toBeGreaterThan(0)
    expect(matchScore('knuth84', 'xyz')).toBe(-1)
    expect(matchScore('knuth84', 'kn')).toBe(0)
  })
})
