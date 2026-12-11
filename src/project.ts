import type { JSONContent } from '@tiptap/core'
import { strToU8, strFromU8 } from 'fflate'
import { toLatexBody, toLatexDocument, dataUrlToBytes, DEFAULT_SETTINGS, VLX_MARK, type DocSettings } from './latex-export'
import { fromLatex, graphicsPaths } from './latex-import'
import { setEnvNamesFromPreamble } from './envs'

/**
 * A project is what LaTeX users exchange as a zip (and what Overleaf calls a
 * project): a main .tex file, optional sub-files pulled in with \input, images,
 * and support files such as .bib or .sty, organised in folders.
 */

export interface TexFile {
  kind: 'tex'
  content: JSONContent
  /** a sub-file that is also a complete document (standalone / subfiles class) keeps its own preamble */
  preamble?: string
  /** text after \end{document}, kept verbatim */
  trailer?: string
}
export interface TextFile {
  kind: 'text'
  text: string
}
export type ProjectFile = TexFile | TextFile

export interface AssetMeta {
  mime: string
  size: number
}

export interface Project {
  id: string
  name: string
  updated: number
  folderId: string | null
  settings: DocSettings
  /** path of the main .tex file */
  main: string
  /** visually edited .tex files and plain-text files, by path */
  files: Record<string, ProjectFile>
  /** binary files (images, PDFs…), by path; data lives in AssetData */
  assets: Record<string, AssetMeta>
  /** folders, including empty ones */
  dirs: string[]
  /** imported preamble of the main file, kept verbatim */
  preamble?: string
  /** text after the main file's \end{document}, kept verbatim */
  trailer?: string
  /** plain text for search */
  text?: string
}

/** Asset contents as data URLs, by path. Stored apart from the project. */
export type AssetData = Record<string, string>

/* ----------------------------------------------------------------- paths */

export function normPath(p: string): string {
  const out: string[] = []
  for (const part of p.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}
export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
export const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1)
export const extname = (p: string) => (basename(p).includes('.') ? basename(p).split('.').pop()!.toLowerCase() : '')
export const joinPath = (dir: string, name: string) => normPath(dir ? `${dir}/${name}` : name)

export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp']
export const TEXT_EXTS = ['tex', 'bib', 'sty', 'cls', 'bst', 'txt', 'md', 'cfg', 'def', 'csv', 'dat', 'tikz', 'json', 'xml', 'yml', 'yaml', 'lua', 'py', 'clo', 'ltx', 'bbx', 'cbx', 'lbx', 'ist', 'gitignore', 'latexmkrc', 'dtx', 'ins', 'pgf', 'pgf-plot', 'gnuplot', 'gp', 'm', 'r', 'sh', 'html', 'css', 'js', 'ts', 'toml', 'ini', 'tsv', 'bibtex', 'tikzstyles', 'asy', 'mp', 'sage', 'jl', 'c', 'cpp', 'h', 'java', 'rs', 'go']
const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db)(\/|$)|\.(aux|log|out|toc|lof|lot|fls|fdb_latexmk|synctex\.gz|synctex|bbl|blg|bcf|run\.xml|nav|snm|vrb|xdv|dvi)$/i

export const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  pdf: 'application/pdf',
  eps: 'application/postscript',
  ps: 'application/postscript',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  zip: 'application/zip',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
}

/** files \\includegraphics can show (PDF graphics are rendered with pdf.js) */
export const isGraphicPath = (p: string) => IMAGE_EXTS.includes(extname(p)) || extname(p) === 'pdf'

export const isImagePath = (p: string) => IMAGE_EXTS.includes(extname(p))

/** All paths in the project (files, assets), sorted. */
export function allPaths(p: Project): string[] {
  return [...Object.keys(p.files), ...Object.keys(p.assets)].sort()
}

export function allDirs(p: Project): string[] {
  const dirs = new Set(p.dirs.map(normPath).filter(Boolean))
  for (const path of allPaths(p)) {
    let d = dirname(path)
    while (d) {
      dirs.add(d)
      d = dirname(d)
    }
  }
  return [...dirs].sort()
}

export function exists(p: Project, path: string) {
  return path in p.files || path in p.assets || allDirs(p).includes(path)
}

/** `figures/plot.png` -> `figures/plot-2.png` if taken. */
export function uniquePath(p: Project, path: string): string {
  if (!exists(p, path)) return path
  const dir = dirname(path)
  const base = basename(path)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  for (let i = 2; ; i++) {
    const cand = joinPath(dir, `${stem}-${i}${ext}`)
    if (!exists(p, cand)) return cand
  }
}

export function emptyDoc(): JSONContent {
  return { type: 'doc', content: [{ type: 'paragraph' }] }
}

export function newProject(id: string, name: string, folderId: string | null, content: JSONContent = emptyDoc(), settings: Partial<DocSettings> = {}): Project {
  return {
    id,
    name,
    updated: Date.now(),
    folderId,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    main: 'main.tex',
    files: { 'main.tex': { kind: 'tex', content } },
    assets: {},
    dirs: [],
  }
}

/* ------------------------------------------------------- content walking */

/** Applies `fn` to every node of every .tex file (in place). */
export function walkTex(p: Project, fn: (node: JSONContent) => void) {
  const visit = (n: JSONContent) => {
    fn(n)
    n.content?.forEach(visit)
  }
  for (const f of Object.values(p.files)) if (f.kind === 'tex') visit(f.content)
}

/** Rewrites figure/include references after a file or folder moved. */
export function rewriteRefs(p: Project, from: string, to: string) {
  walkTex(p, (n) => {
    if ((n.type === 'figure' || n.type === 'include') && typeof n.attrs?.file === 'string') {
      const f = n.attrs.file as string
      if (f === from) n.attrs.file = to
      else if (f.startsWith(from + '/')) n.attrs.file = to + f.slice(from.length)
      else if (n.type === 'include' && f === from.replace(/\.tex$/, '')) n.attrs.file = to
    }
  })
}

/** Renames/moves a file or folder, updating references. Returns the new path. */
export function movePath(p: Project, from: string, to: string, data?: AssetData): string {
  to = normPath(to)
  if (!to || to === from) return from
  const prefix = from + '/'
  const moveKey = <T,>(rec: Record<string, T>) => {
    for (const k of Object.keys(rec)) {
      if (k === from || k.startsWith(prefix)) {
        const nk = to + k.slice(from.length)
        rec[nk] = rec[k]
        delete rec[k]
      }
    }
  }
  moveKey(p.files)
  moveKey(p.assets)
  if (data) moveKey(data)
  p.dirs = p.dirs.map((d) => (d === from || d.startsWith(prefix) ? to + d.slice(from.length) : d))
  if (p.main === from || p.main.startsWith(prefix)) p.main = to + p.main.slice(from.length)
  rewriteRefs(p, from, to)
  return to
}

export function deletePath(p: Project, path: string, data?: AssetData) {
  const prefix = path + '/'
  for (const rec of [p.files, p.assets, ...(data ? [data] : [])] as Record<string, unknown>[]) {
    for (const k of Object.keys(rec)) if (k === path || k.startsWith(prefix)) delete rec[k]
  }
  p.dirs = p.dirs.filter((d) => d !== path && !d.startsWith(prefix))
}

/** Plain text of a document, for search. */
export function plainText(node: JSONContent | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'mathInline' || node.type === 'mathDisplay') return ` ${node.attrs?.latex ?? ''} `
  if (node.type === 'figure') return ` ${node.attrs?.caption ?? ''} `
  const inner = (node.content ?? []).map(plainText).join('')
  return ['paragraph', 'heading', 'title', 'listItem', 'codeBlock'].includes(node.type ?? '') ? inner + '\n' : inner
}

export function projectText(p: Project): string {
  return Object.entries(p.files)
    .map(([path, f]) => `${path}\n${f.kind === 'tex' ? plainText(f.content) : f.text}`)
    .join('\n')
    .slice(0, 200_000)
}

/* ----------------------------------------------------------------- export */

/** LaTeX for one .tex file: the main file is a full document, the others are bodies for \input. */
export function texFileSource(p: Project, path: string): { tex: string; images: { name: string; src: string }[] } {
  const f = p.files[path]
  if (f?.kind === 'text') return { tex: f.text, images: [] }
  if (!f || f.kind !== 'tex') return { tex: '', images: [] }
  if (path !== p.main) {
    // a sub-file that is a document of its own keeps its preamble; the others are bodies for \input
    if (f.preamble) return toLatexDocument(f.content, p.settings, { preamble: f.preamble, trailer: f.trailer, baseDir: dirname(p.main), sub: true })
    const { tex: body, images } = toLatexBody(f.content, p.settings, dirname(p.main))
    return { tex: `% ${basename(path)} — part of ${p.name}\n\n${body}\n`, images }
  }
  // packages needed by any file of the project
  const others = Object.entries(p.files)
    .filter(([k, x]) => k !== path && x.kind === 'tex')
    .map(([, x]) => toLatexBody((x as TexFile).content, p.settings).tex)
    .join('\n')
  return toLatexDocument(f.content, p.settings, { title: p.name, preamble: p.preamble, trailer: p.trailer, baseDir: dirname(p.main), others })
}

/** The project as files, ready to zip (the usual LaTeX project layout). */
export function projectToFiles(p: Project, data: AssetData, prefix = ''): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {}
  const at = (path: string) => (prefix ? `${prefix}/${path}` : path)
  for (const [path, f] of Object.entries(p.files)) {
    if (f.kind === 'tex') {
      const { tex, images } = texFileSource(p, path)
      out[at(path)] = strToU8(tex)
      for (const im of images) if (!(at(im.name) in out)) out[at(im.name)] = dataUrlToBytes(im.src)
    } else out[at(path)] = strToU8(f.text)
  }
  for (const path of Object.keys(p.assets)) if (data[path]) out[at(path)] = dataUrlToBytes(data[path])
  for (const d of allDirs(p)) if (!Object.keys(out).some((k) => k.startsWith(at(d) + '/'))) out[at(d) + '/'] = new Uint8Array()
  return out
}

/* ----------------------------------------------------------------- import */

export function bytesToDataUrl(bytes: Uint8Array, mime: string) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${mime};base64,${btoa(bin)}`
}

function looksBinary(bytes: Uint8Array) {
  const n = Math.min(bytes.length, 4096)
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true
  return false
}

/** Builds a project from the files of a LaTeX project (e.g. an unzipped Overleaf download). */
export function filesToProject(entries: Record<string, Uint8Array>, id: string, fallbackName: string): { project: Project; data: AssetData } {
  // normalise names, drop junk/build output and directory entries
  let files = Object.entries(entries)
    .map(([k, v]) => [normPath(k), v, k.endsWith('/')] as const)
    .filter(([k, , isDir]) => k && !JUNK.test(k) && !isDir)
  const dirsOnly = Object.keys(entries).filter((k) => k.endsWith('/')).map(normPath).filter((k) => k && !JUNK.test(k + '/'))
  // a zip of a folder: strip the single common top-level directory
  const tops = new Set(files.map(([k]) => k.split('/')[0]))
  let strip = ''
  if (tops.size === 1 && files.every(([k]) => k.includes('/'))) strip = [...tops][0] + '/'
  files = files.map(([k, v, d]) => [strip ? k.slice(strip.length) : k, v, d] as const)

  const texSources: Record<string, string> = {}
  const project = newProject(id, fallbackName, null)
  project.files = {}
  project.dirs = dirsOnly.map((d) => (strip && d.startsWith(strip) ? d.slice(strip.length) : d)).filter(Boolean)
  const data: AssetData = {}
  const texNames = new Set(files.filter(([k]) => extname(k) === 'tex').map(([k]) => k.replace(/\.tex$/, '')))
  for (const [path, bytes] of files) {
    const ext = extname(path)
    if (ext === 'pdf' && texNames.has(path.replace(/\.pdf$/, ''))) continue // compiled output
    if (ext === 'tex') texSources[path] = strFromU8(bytes)
    else if (TEXT_EXTS.includes(ext) || (!MIME[ext] && !looksBinary(bytes))) project.files[path] = { kind: 'text', text: strFromU8(bytes) }
    else {
      const mime = MIME[ext] ?? 'application/octet-stream'
      project.assets[path] = { mime, size: bytes.length }
      data[path] = bytesToDataUrl(bytes, mime)
    }
  }

  const texPaths = Object.keys(texSources)
  // `% !TEX root = ../main.tex` names the main file explicitly
  const rootOf = (p: string) => /^\s*%\s*!TEX\s+root\s*=\s*(.+?)\s*$/im.exec(texSources[p])?.[1]
  const pointed = texPaths.map((p) => (rootOf(p) ? joinPath(dirname(p), rootOf(p)!) : null)).find((r) => r && r in texSources)
  const isSubfile = (p: string) => /\\documentclass(\[[^\]]*\])?\{(subfiles|standalone)\}/.test(texSources[p]) || (!!rootOf(p) && joinPath(dirname(p), rootOf(p)!) !== p)
  const mains = pointed ? [pointed] : texPaths.filter((p) => /\\documentclass/.test(texSources[p]) && /\\begin\{document\}/.test(texSources[p]) && !isSubfile(p))
  const main =
    mains.find((p) => basename(p) === 'main.tex') ?? mains.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0] ?? texPaths[0]
  if (!main) {
    // no LaTeX at all: start an empty main file next to the files
    project.files['main.tex'] = { kind: 'tex', content: emptyDoc() }
    return { project, data }
  }
  project.main = main
  const root = dirname(main)
  const mainSrc = texSources[main]
  const gpaths = graphicsPaths(mainSrc.slice(0, mainSrc.indexOf('\\begin{document}')))
  const assetPaths = Object.keys(project.assets)
  const resolveImage = (name: string) => {
    const bases = ['', ...gpaths].map((g) => joinPath(root, joinPath(g, name)))
    for (const b of bases) {
      if (b in project.assets) return b
      for (const e of [...IMAGE_EXTS, 'pdf', 'eps']) if (`${b}.${e}` in project.assets) return `${b}.${e}`
    }
    const lower = basename(name).toLowerCase()
    return assetPaths.find((a) => basename(a).toLowerCase().replace(/\.[^.]+$/, '') === lower.replace(/\.[^.]+$/, '')) ?? null
  }
  const resolveInput = (name: string) => {
    const p = joinPath(root, name)
    if (p in texSources) return p
    if (`${p}.tex` in texSources) return `${p}.tex`
    return /\.[a-z]+$/i.test(p) ? p : `${p}.tex`
  }

  const mainHead = mainSrc.slice(0, Math.max(0, mainSrc.indexOf('\\begin{document}')))
  setEnvNamesFromPreamble(mainHead)
  for (const path of [main, ...texPaths.filter((p) => p !== main)]) {
    const r = fromLatex(texSources[path], { resolveImage, resolveInput, mainPreamble: path === main ? undefined : mainHead })
    project.files[path] = { kind: 'tex', content: r.doc, ...(path !== main && r.preamble ? { preamble: r.preamble } : {}), ...(path !== main && r.trailer ? { trailer: r.trailer } : {}) }
    if (path === main) {
      project.settings = { ...project.settings, ...r.settings }
      project.preamble = r.preamble
      project.trailer = r.trailer
      if (r.title && texSources[path].includes(VLX_MARK)) project.name = r.title
    }
  }
  return { project, data }
}
