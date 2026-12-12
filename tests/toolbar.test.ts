import { describe, it, expect } from 'vitest'
import { GROUPS_BY_CONTEXT, contextFor, MATH_TOOLS, templateFor, insertIntoField } from '../src/toolbar'

describe('toolbar contexts', () => {
  it('picks the context from where the caret is', () => {
    expect(contextFor({ mathField: false, display: false, table: false })).toBe('text')
    expect(contextFor({ mathField: false, display: false, table: true })).toBe('table')
    expect(contextFor({ mathField: true, display: false, table: true })).toBe('math')
    expect(contextFor({ mathField: true, display: true, table: false })).toBe('display')
  })
  it('keeps history, zoom and insert in every context', () => {
    for (const g of Object.values(GROUPS_BY_CONTEXT)) for (const a of ['history', 'zoom', 'insert']) expect(g).toContain(a)
  })
  it('shows text tools only outside formulas, and equation numbering only in display math', () => {
    expect(GROUPS_BY_CONTEXT.math).not.toContain('fmt')
    expect(GROUPS_BY_CONTEXT.math).toContain('math-struct')
    expect(GROUPS_BY_CONTEXT.text).not.toContain('math-struct')
    expect(GROUPS_BY_CONTEXT.math).not.toContain('math-num')
    expect(GROUPS_BY_CONTEXT.display).toContain('math-num')
    expect(GROUPS_BY_CONTEXT.table).toContain('table')
    expect(GROUPS_BY_CONTEXT.text).not.toContain('table')
  })
  it('only names groups that math tools can fill', () => {
    const groups = new Set(MATH_TOOLS.map((t) => t.group))
    for (const g of groups) expect(Object.values(GROUPS_BY_CONTEXT).some((c) => c.includes(g))).toBe(true)
  })
})

describe('math tool templates', () => {
  it('wraps a selection and falls back to an empty slot', () => {
    expect(templateFor({ tex: '\\frac{#@}{#?}' }, false)).toEqual({ tex: '\\frac{#@}{#?}' })
    expect(templateFor({ tex: '\\frac{#@}{#?}' }, true)).toEqual({ tex: '\\frac{#?}{#?}' })
    expect(templateFor({ tex: '#@^{#?}', emptyCmd: 'moveToSuperscript' }, true)).toEqual({ cmd: 'moveToSuperscript' })
  })
  it('sends the template to the field with the placeholder selection mode', () => {
    const calls: unknown[] = []
    insertIntoField({ selectionIsCollapsed: false, executeCommand: (c) => (calls.push(c), true), focus() {} }, { tex: '\\mathbf{#@}' })
    expect(calls[0]).toEqual(['insert', '\\mathbf{#@}', { selectionMode: 'placeholder', focus: true, feedback: false }])
  })
  it('has unique ids and a title with its shortcut where one exists', () => {
    const ids = MATH_TOOLS.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(MATH_TOOLS.find((t) => t.id === 'frac')!.title).toContain('/')
  })
})
