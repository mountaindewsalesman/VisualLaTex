/*
 * A project as a Yjs document, and the two-way mirror between it and the app's Project object.
 *
 *   files: Y.Map  path -> Y.XmlFragment (a visually edited .tex file) | Y.Text (any other text file)
 *   meta:  Y.Map  name, main, settings, preamble, trailer, dirs, assets (path -> {mime, size, hash}),
 *                 texmeta (path -> {preamble, trailer} of sub-files)
 *
 * Asset bytes are not in the document: the host sends them over the data channel on request.
 * While a session runs, the Y.Doc is the truth; `pull` brings the Project up to date (incrementally:
 * only files that changed are converted) and `push` writes changes the app made to the Project
 * (new, renamed or deleted files, settings…) into the document.
 */
import * as Y from 'yjs'
import { Node as PMNode, type Schema } from '@tiptap/pm/model'
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror'
import type { JSONContent } from '@tiptap/core'
import { DEFAULT_SETTINGS, type DocSettings } from '../latex-export'
import type { Project, AssetMeta, ProjectFile } from '../project'

export const PUSH_ORIGIN = 'vlx-push'

export interface AssetInfo extends AssetMeta {
  hash?: string
}

export interface PullResult {
  meta: boolean
  structure: boolean
  /** files whose content changed */
  paths: Set<string>
}

const META_KEYS = ['name', 'main', 'settings', 'preamble', 'trailer', 'dirs', 'assets', 'texmeta'] as const

export function filesMap(ydoc: Y.Doc): Y.Map<Y.XmlFragment | Y.Text> {
  return ydoc.getMap('files')
}
export function metaMap(ydoc: Y.Doc): Y.Map<unknown> {
  return ydoc.getMap('meta')
}

/** Replaces the text of a Y.Text with `next` by its smallest edit (common prefix and suffix kept). */
export function applyTextDiff(yt: Y.Text, next: string) {
  const cur = yt.toString()
  if (cur === next) return
  let s = 0
  while (s < cur.length && s < next.length && cur[s] === next[s]) s++
  let e = 0
  while (e < cur.length - s && e < next.length - s && cur[cur.length - 1 - e] === next[next.length - 1 - e]) e++
  const del = cur.length - s - e
  if (del) yt.delete(s, del)
  const ins = next.slice(s, next.length - e)
  if (ins) yt.insert(s, ins)
}

/** Writes a document's JSON into a fragment with the smallest change. */
export function writeFragment(ydoc: Y.Doc, frag: Y.XmlFragment, content: JSONContent, schema: Schema) {
  const node = PMNode.fromJSON(schema, content)
  updateYFragment(ydoc, frag, node, { mapping: new Map(), isOMark: new Map() })
}

export function fragmentJSON(frag: Y.XmlFragment, schema: Schema): JSONContent {
  return yXmlFragmentToProseMirrorRootNode(frag, schema).toJSON() as JSONContent
}

function texmetaOf(p: Project): Record<string, { preamble?: string; trailer?: string }> {
  const out: Record<string, { preamble?: string; trailer?: string }> = {}
  for (const [path, f] of Object.entries(p.files)) {
    if (f.kind === 'tex' && (f.preamble || f.trailer)) out[path] = { ...(f.preamble ? { preamble: f.preamble } : {}), ...(f.trailer ? { trailer: f.trailer } : {}) }
  }
  return out
}

function metaOf(p: Project): Record<(typeof META_KEYS)[number], unknown> {
  return {
    name: p.name,
    main: p.main,
    settings: p.settings,
    preamble: p.preamble ?? null,
    trailer: p.trailer ?? null,
    dirs: p.dirs,
    assets: p.assets,
    texmeta: texmetaOf(p),
  }
}

/** JSON as stored: drops undefined so that comparisons are stable */
const norm = (v: unknown) => JSON.stringify(v ?? null)

export class ProjectMirror {
  private dirty = new Set<string>()
  private structure = true
  private meta = true
  /** each tex file's JSON (as a string) as last pulled or pushed */
  private lastJson = new Map<string, string>()
  /*
   * What the project held after the last pull or push (files, their kinds, plain texts, metadata): push
   * writes only what the app changed since, so a change from elsewhere that is not pulled yet is never
   * written back over.
   */
  private lastPaths = new Map<string, 'tex' | 'text'>()
  private lastText = new Map<string, string>()
  private lastMeta = new Map<string, string>()
  private listeners: ((r: PullResult, origin: unknown) => void)[] = []

  constructor(
    readonly ydoc: Y.Doc,
    readonly schema: Schema,
  ) {
    for (const k of filesMap(ydoc).keys()) this.dirty.add(k)
    filesMap(ydoc).observeDeep((events, tr) => {
      const r: PullResult = { meta: false, structure: false, paths: new Set() }
      for (const ev of events) {
        if (ev.target === filesMap(ydoc)) {
          for (const k of (ev as Y.YMapEvent<unknown>).keysChanged) {
            r.structure = true
            r.paths.add(k)
          }
        } else if (typeof ev.path[0] === 'string') r.paths.add(ev.path[0])
      }
      if (tr.origin !== PUSH_ORIGIN) {
        for (const p of r.paths) this.dirty.add(p)
        if (r.structure) this.structure = true
      }
      this.emit(r, tr.origin)
    })
    metaMap(ydoc).observe((_ev, tr) => {
      if (tr.origin !== PUSH_ORIGIN) this.meta = true
      this.emit({ meta: true, structure: false, paths: new Set() }, tr.origin)
    })
  }

  private emit(r: PullResult, origin: unknown) {
    for (const l of this.listeners) l(r, origin)
  }

  /** Called after every change to the document (with the transaction's origin). */
  onChange(fn: (r: PullResult, origin: unknown) => void) {
    this.listeners.push(fn)
  }

  /** Fills an empty document from a project (the host, when it starts sharing). */
  static fill(ydoc: Y.Doc, p: Project, schema: Schema) {
    ydoc.transact(() => {
      const files = filesMap(ydoc)
      for (const [path, f] of Object.entries(p.files)) setFile(ydoc, files, path, f, schema)
      const meta = metaMap(ydoc)
      for (const [k, v] of Object.entries(metaOf(p))) meta.set(k, JSON.parse(norm(v)))
    }, PUSH_ORIGIN)
  }

  /** A project built from the document alone (a guest's, which lives only in memory). */
  toProject(id: string): Project {
    const p: Project = {
      id,
      name: 'Shared project',
      updated: Date.now(),
      folderId: null,
      settings: { ...DEFAULT_SETTINGS },
      main: 'main.tex',
      files: {},
      assets: {},
      dirs: [],
    }
    this.structure = this.meta = true
    for (const k of filesMap(this.ydoc).keys()) this.dirty.add(k)
    this.pull(p)
    return p
  }

  /** Brings `p` up to date with the document. */
  pull(p: Project): PullResult {
    const files = filesMap(this.ydoc)
    const r: PullResult = { meta: this.meta, structure: this.structure, paths: new Set(this.dirty) }
    if (this.structure) {
      for (const k of Object.keys(p.files)) {
        if (!files.has(k)) {
          delete p.files[k]
          this.lastJson.delete(k)
          this.lastText.delete(k)
          this.lastPaths.delete(k)
        }
      }
      for (const k of files.keys()) if (!(k in p.files) || !this.lastPaths.has(k)) this.dirty.add(k), r.paths.add(k)
    }
    for (const path of this.dirty) {
      const t = files.get(path)
      if (!t) continue
      if (t instanceof Y.XmlFragment) {
        let content: JSONContent
        try {
          content = fragmentJSON(t, this.schema)
        } catch (e) {
          console.warn('collab: could not read', path, e)
          continue
        }
        const prev = p.files[path]
        p.files[path] = { kind: 'tex', content, ...(prev?.kind === 'tex' && prev.preamble ? { preamble: prev.preamble } : {}), ...(prev?.kind === 'tex' && prev.trailer ? { trailer: prev.trailer } : {}) }
        this.lastJson.set(path, JSON.stringify(content))
        this.lastText.delete(path)
        this.lastPaths.set(path, 'tex')
      } else {
        const text = t.toString()
        p.files[path] = { kind: 'text', text }
        this.lastJson.delete(path)
        this.lastText.set(path, text)
        this.lastPaths.set(path, 'text')
      }
    }
    if (this.meta || this.structure) {
      const meta = metaMap(this.ydoc)
      const get = <T,>(k: string, d: T): T => (meta.has(k) ? (meta.get(k) as T) : d)
      p.name = get('name', p.name)
      p.main = get('main', p.main)
      p.settings = { ...DEFAULT_SETTINGS, ...get<Partial<DocSettings>>('settings', {}) }
      p.preamble = get<string | null>('preamble', null) ?? undefined
      p.trailer = get<string | null>('trailer', null) ?? undefined
      p.dirs = [...get<string[]>('dirs', [])]
      p.assets = structuredClone(get<Record<string, AssetInfo>>('assets', {}))
      const tm = get<Record<string, { preamble?: string; trailer?: string }>>('texmeta', {})
      for (const [path, f] of Object.entries(p.files)) {
        if (f.kind !== 'tex') continue
        if (tm[path]?.preamble) f.preamble = tm[path].preamble
        else delete f.preamble
        if (tm[path]?.trailer) f.trailer = tm[path].trailer
        else delete f.trailer
      }
      for (const [k, v] of Object.entries(metaOf(p))) this.lastMeta.set(k, norm(v))
    }
    this.dirty.clear()
    this.structure = this.meta = false
    return r
  }

  /**
   * Writes what the app changed in `p` since the last pull into the document. `full` (after file
   * operations) also adds, removes and compares files, .tex contents included (a move rewrites
   * references); otherwise only the project's metadata (name, settings, folders, file list) is
   * compared, which is cheap.
   */
  push(p: Project, full = false) {
    const files = filesMap(this.ydoc)
    const meta = metaMap(this.ydoc)
    this.ydoc.transact(() => {
      for (const [k, v] of Object.entries(metaOf(p))) {
        const s = norm(v)
        if (s !== this.lastMeta.get(k)) {
          meta.set(k, JSON.parse(s))
          this.lastMeta.set(k, s)
        }
      }
      if (!full) return
      for (const k of [...this.lastPaths.keys()]) {
        if (k in p.files) continue
        files.delete(k)
        this.lastPaths.delete(k)
        this.lastJson.delete(k)
        this.lastText.delete(k)
      }
      for (const [path, f] of Object.entries(p.files)) {
        const t = files.get(path)
        if (this.lastPaths.get(path) !== f.kind) {
          // a new file, or one switched between visual and source editing
          setFile(this.ydoc, files, path, f, this.schema)
          this.lastPaths.set(path, f.kind)
          if (f.kind === 'tex') this.lastJson.set(path, JSON.stringify(f.content))
          else this.lastText.set(path, f.text)
          continue
        }
        // deleted elsewhere meanwhile: the next pull drops it here too
        if (!t) continue
        if (f.kind === 'text') {
          if (f.text !== this.lastText.get(path) && t instanceof Y.Text) {
            applyTextDiff(t, f.text)
            this.lastText.set(path, f.text)
          }
        } else {
          const s = JSON.stringify(f.content)
          if (s !== this.lastJson.get(path) && t instanceof Y.XmlFragment) {
            writeFragment(this.ydoc, t, f.content, this.schema)
            this.lastJson.set(path, s)
          }
        }
      }
    }, PUSH_ORIGIN)
  }

  /** Edits one plain-text file (the text view, as the user types). */
  setText(path: string, text: string) {
    const t = filesMap(this.ydoc).get(path)
    if (!(t instanceof Y.Text)) return
    this.ydoc.transact(() => applyTextDiff(t, text), PUSH_ORIGIN)
    this.lastText.set(path, text)
  }

  fragment(path: string): Y.XmlFragment | null {
    const t = filesMap(this.ydoc).get(path)
    return t instanceof Y.XmlFragment ? t : null
  }

  text(path: string): Y.Text | null {
    const t = filesMap(this.ydoc).get(path)
    return t instanceof Y.Text ? t : null
  }
}

/** Puts a file into the document as the right shared type (a fragment is written once it is in the document). */
function setFile(ydoc: Y.Doc, files: Y.Map<Y.XmlFragment | Y.Text>, path: string, f: ProjectFile, schema: Schema) {
  if (f.kind === 'text') {
    files.set(path, new Y.Text(f.text))
    return
  }
  const frag = new Y.XmlFragment()
  files.set(path, frag)
  writeFragment(ydoc, frag, f.content, schema)
}

/** Where a caret at `pos` in `old` goes when the text becomes `next` (someone else's edit). */
export function mapCaret(old: string, next: string, pos: number): number {
  let s = 0
  while (s < old.length && s < next.length && old[s] === next[s]) s++
  let e = 0
  while (e < old.length - s && e < next.length - s && old[old.length - 1 - e] === next[next.length - 1 - e]) e++
  if (pos <= s) return pos
  if (pos >= old.length - e) return pos + next.length - old.length
  return next.length - e
}
