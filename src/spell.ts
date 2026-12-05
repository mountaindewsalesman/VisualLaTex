import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { showMenu, type MenuEntry } from './menu'

/* Spell checking with a Hunspell English dictionary (nspell) in a worker:
   works the same in every browser and skips equations, code and LaTeX. */

const PERSONAL_KEY = 'vlx:dictionary'
const ENABLED_KEY = 'vlx:spellcheck'

const personal = new Set<string>(JSON.parse(localStorage.getItem(PERSONAL_KEY) ?? '[]'))
const known = new Map<string, boolean>() // word → correct?
/** the open document's own dictionary */
let docWords = new Set<string>()
let onDocWordsChange: ((words: string[]) => void) | null = null
let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, (data: any) => void>()
const listeners = new Set<() => void>()

export function spellEnabled() {
  return localStorage.getItem(ENABLED_KEY) !== '0'
}
/** the open document's dictionary; `onChange` is called when a word is added from the menu */
export function setDocumentDictionary(words: string[], onChange: (words: string[]) => void) {
  docWords = new Set(words)
  onDocWordsChange = onChange
  listeners.forEach((f) => f())
}
export function setSpellEnabled(on: boolean) {
  localStorage.setItem(ENABLED_KEY, on ? '1' : '0')
  listeners.forEach((f) => f())
}

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./spell-worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e) => {
    const d = e.data
    if (d.ready) return
    pending.get(d.id)?.(d)
    pending.delete(d.id)
  }
  const base = document.baseURI
  worker.postMessage({ type: 'init', aff: new URL('dict/en.aff', base).href, dic: new URL('dict/en.dic', base).href, personal: [...personal] })
  return worker
}

function ask<T>(msg: Record<string, unknown>): Promise<T> {
  const id = nextId++
  return new Promise((resolve) => {
    pending.set(id, resolve)
    getWorker().postMessage({ ...msg, id })
  })
}

const WORD = /[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-zÀ-ÖØ-öø-ÿ]+)*/g

const BUILTIN = new Set(['Ctrl', 'Cmd', 'Alt', 'Shift', 'Esc', 'Enter', 'Backspace', 'LaTeX', 'TeX', 'Overleaf', 'MathLive', 'BibTeX', 'pdf', 'zip', 'tex', 'png', 'jpg', 'svg', 'subfile', 'subsubsection', 'subsection', 'preamble'])

function skipWord(w: string) {
  return w.length < 2 || BUILTIN.has(w) || /^[A-Z]+s?$/.test(w) || /[a-z][A-Z]/.test(w) || personal.has(w) || personal.has(w.toLowerCase()) || docWords.has(w) || docWords.has(w.toLowerCase())
}

/** words of the document's text blocks, with document positions. A block's text is read whole, so a
 *  word whose letters carry different marks (two colours, part bold…) is still checked as one word. */
function* wordsIn(doc: PMNode): Generator<{ from: number; to: number; word: string }> {
  const out: { from: number; to: number; word: string }[] = []
  doc.descendants((block, bpos) => {
    if (block.type.spec.code || block.type.name === 'mathDisplay') return false
    if (!block.isTextblock) return true
    // the block's text, with code, links and inline nodes (math…) as separators; pos[i] is text[i]'s position
    let text = ''
    const at: number[] = []
    block.forEach((node, off) => {
      const p = bpos + 1 + off
      const skip = !node.isText || node.marks.some((m) => m.type.name === 'code' || m.type.name === 'link')
      const t = skip ? '\u0000' : node.text!
      for (let i = 0; i < t.length; i++) at.push(skip ? p : p + i)
      text += t
    })
    for (const m of text.matchAll(WORD)) {
      const i = m.index!
      const before = text[i - 1]
      const after = text[i + m[0].length]
      // skip LaTeX commands, file names, e-mail addresses and words glued to digits
      if (before === '\\' || before === '@' || before === '.' || before === '/' || after === '/' || after === '@' || (after === '.' && /\w/.test(text[i + m[0].length + 1] ?? '')) || /\d/.test(before ?? '') || /\d/.test(after ?? '')) continue
      const word = m[0].replace(/’/g, "'")
      if (!skipWord(word)) out.push({ from: at[i], to: at[i + m[0].length - 1] + 1, word })
    }
    return false
  })
  yield* out
}

const key = new PluginKey<DecorationSet>('spell')

export const SpellCheck = Extension.create({
  name: 'spellCheck',
  addProseMirrorPlugins() {
    let timer: number | undefined
    let viewRef: EditorView | null = null

    const run = async () => {
      const view = viewRef
      if (!view) return
      if (!spellEnabled()) {
        view.dispatch(view.state.tr.setMeta(key, DecorationSet.empty))
        return
      }
      const doc = view.state.doc
      const words = [...wordsIn(doc)]
      const unknown = [...new Set(words.map((w) => w.word).filter((w) => !known.has(w)))]
      if (unknown.length) {
        const { bad } = await ask<{ bad: string[] }>({ type: 'check', words: unknown })
        const badSet = new Set(bad)
        for (const w of unknown) known.set(w, !badSet.has(w))
      }
      if (view.state.doc !== doc) return schedule(150) // changed meanwhile
      const { head } = view.state.selection
      const decos = words
        .filter((w) => known.get(w.word) === false && !(view.hasFocus() && head >= w.from && head <= w.to))
        .map((w) => Decoration.inline(w.from, w.to, { class: 'spell-error', 'data-word': w.word }))
      view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(doc, decos)))
    }
    const schedule = (ms = 400) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(run, ms)
    }
    listeners.add(() => schedule(0))

    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            const next = tr.getMeta(key) as DecorationSet | undefined
            if (next) return next
            return tr.docChanged ? set.map(tr.mapping, tr.doc) : set
          },
        },
        view(view) {
          viewRef = view
          schedule(300)
          return {
            update(v, prev) {
              viewRef = v
              if (v.state.doc !== prev.doc) schedule()
              else if (!v.state.selection.eq(prev.selection)) schedule(600) // re-flag the word the caret left
            },
            destroy() {
              viewRef = null
            },
          }
        },
        props: {
          decorations: (state) => key.getState(state),
          handleDOMEvents: {
            contextmenu(view, event) {
              const el = (event.target as HTMLElement).closest?.('.spell-error') as HTMLElement | null
              if (!el) return false
              event.preventDefault()
              const word = el.dataset.word ?? el.textContent ?? ''
              const pos = view.posAtDOM(el, 0)
              const deco = key.getState(view.state)?.find(pos, pos + 1)[0]
              const from = deco?.from ?? pos
              const to = deco?.to ?? pos + word.length
              const point = { x: event.clientX, y: event.clientY }
              ask<{ suggestions: string[] }>({ type: 'suggest', word }).then(({ suggestions }) => {
                const entries: MenuEntry[] = suggestions.length
                  ? suggestions.map((s) => ({ label: s, action: () => view.dispatch(view.state.tr.insertText(s, from, to)) }))
                  : [{ label: 'No suggestions', disabled: true }]
                entries.push('sep', {
                  label: `Add “${word}” to this document’s dictionary`,
                  action: () => {
                    docWords.add(word)
                    onDocWordsChange?.([...docWords])
                    schedule(0)
                  },
                })
                entries.push({
                  label: `Add “${word}” to my dictionary (all documents)`,
                  action: () => {
                    personal.add(word)
                    localStorage.setItem(PERSONAL_KEY, JSON.stringify([...personal]))
                    getWorker().postMessage({ type: 'add', word })
                    known.set(word, true)
                    schedule(0)
                  },
                })
                showMenu(point, entries)
              })
              return true
            },
          },
        },
      }),
    ]
  },
})
