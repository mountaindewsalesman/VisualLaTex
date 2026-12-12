import { zipSync, strFromU8 } from 'fflate'
import './style.css'
import { Editor, Node, Extension, type JSONContent } from '@tiptap/core'
import { VerticalMotion } from './vertical'
import { zoomTarget, zoomLevel, setZoom } from './zoom'
import { EditorState, Selection, TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import { TextStyle, Color, FontSize } from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import { TableKit } from '@tiptap/extension-table'
import { LTable, LRow, LCell, LHeader, tableTarget, tableStyleOf, type TableStyle } from './tables'
import { Placeholder } from '@tiptap/extensions'

import { pdfFirstPageImage, renderPdfInto } from './pdf'
import { EnvBlock, RawBlock, RawInline } from './raw'
import { Vspace } from './vspace'
import { TextCaseMark } from './textcase'
import { Footnote, textLatexToHtml } from './footnote'
import { applyClassStyle, dateAsFootnote } from './classstyle'
import { DescLabel, labelText } from './lists'
import { marginsFromPreamble, type Margins } from './geometry'
import { setEnvNamesFromPreamble } from './envs'
import { SpellCheck, spellEnabled, setSpellEnabled, setDocumentDictionary } from './spell'
import { codeEditor, languageFor, lowlight } from './highlight'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { MathInline, MathDisplay, MathKeys, MathClipboard, setMathMacros, latexHooks } from './math'
import { showMenu } from './menu'
import { contextFor, applyContext, renderMathGroups, runMathTool } from './toolbar'
import { TexBreak } from './texbreak'
import { LayoutEngine, setScroller } from './layout'
import { PointerSelection } from './pointer'
import { AuthorCol } from './front'
import { PageBreak, PAPER, createPagination, paginationExtension, type PageGeometry, type Note } from './pages'
import { Figure, insertImageFiles, insertFigureFiles, assetHooks, assetEvents } from './figure'
import { Include, includeHooks } from './include'
import { SlashCommands } from './slash'
import { openPopover, caretRect, refocus } from './popover'
import { refHooks } from './refs'
import { dataUrlToBytes, SIZES, sizeCmdFromCss, DEFAULT_SETTINGS, type DocSettings } from './latex-export'
import { fromLatex, parseMacros } from './latex-import'
import { loadProject, loadAssets, saveProject, setLast, listProjects, lastProjectId, listFolders, folderChain, newId, deleteProject } from './storage'
import {
  newProject, projectText, projectToFiles, texFileSource, filesToProject, uniquePath, basename, dirname, extname,
  isImagePath, emptyDoc, MIME, type Project, type AssetData,
} from './project'
import { createFilePanel, projectResolvers } from './files'
import { createLibrary, singleProjectZip, projectToVlx, safeName } from './library'
import { WELCOME_FILES } from './welcome'
import { createCollab, parseJoin } from './collab'
import { mapCaret } from './collab/ydoc'

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T

/* ------------------------------------------------------------------ nodes */

const Title = Node.create({
  name: 'title',
  group: 'block',
  content: 'inline*',
  defining: true,
  parseHTML() {
    return [{ tag: 'div.doc-title', priority: 60 }]
  },
  renderHTML() {
    return ['div', { class: 'doc-title' }, 0]
  },
})

const AppKeys = Extension.create({
  name: 'appKeys',
  addKeyboardShortcuts() {
    return {
      'Mod->': () => stepSize(1),
      'Mod-<': () => stepSize(-1),
      'Mod-Shift-.': () => stepSize(1),
      'Mod-Shift-,': () => stepSize(-1),
      'Mod-Shift-l': () => this.editor.commands.setTextAlign('left'),
      'Mod-Shift-c': () => this.editor.commands.setTextAlign('center'),
      'Mod-Shift-r': () => this.editor.commands.setTextAlign('right'),
      'Mod-Shift-j': () => this.editor.commands.unsetTextAlign(),
      'Mod-k': () => (setLink(), true),
      // in a shared session undo is per person (only your own changes); otherwise the editor's history takes these first
      'Mod-z': () => collab.undo(),
      'Mod-y': () => collab.redo(),
      'Shift-Mod-z': () => collab.redo(),
      // Tab never leaves the editor: lists take it first (sink/lift); anywhere else it does nothing,
      // rather than letting the browser move focus to some math field elsewhere in the document
      Tab: () => true,
      'Shift-Tab': () => true,
    }
  },
})

/* ----------------------------------------------------------------- state */

let project: Project = newProject('pending', 'Untitled project', null)
let assets: AssetData = {}
let active = 'main.tex'
let settings: DocSettings = project.settings
const pagesEl = $('#pages')
let printing = false
/** page margins the document's preamble asks for (null: the app's 1in margins) */
let docMargins: Margins | null = null

function geometry(): PageGeometry {
  const p = PAPER[settings.paper]
  const m = docMargins
  if (!m) return { width: p.width, height: p.height, margin: 96, gap: printing ? 0 : 28 }
  return { width: p.width, height: p.height, margin: m.top, bottom: m.bottom, left: m.left, right: m.right, footskip: m.footskip, gap: printing ? 0 : 28 }
}

function applySettings() {
  const p = PAPER[settings.paper]
  pagesEl.style.setProperty('--page-w', `${p.width}px`)
  pagesEl.style.setProperty('--page-h', `${p.height}px`)
  docMargins = marginsFromPreamble(mainPreamble(), p, settings.fontSize)
  const g = geometry()
  pagesEl.style.setProperty('--margin', `${g.margin}px`)
  pagesEl.style.setProperty('--margin-l', `${g.left ?? g.margin}px`)
  pagesEl.style.setProperty('--margin-r', `${g.right ?? g.margin}px`)
  pagesEl.style.setProperty('--text-w', `${p.width - (g.left ?? g.margin) - (g.right ?? g.margin)}px`)
  pagesEl.style.setProperty('--text-h', `${p.height - g.margin - (g.bottom ?? g.margin)}px`)
  // TeX points (1/72.27in, not CSS's 1/72in); LaTeX's 11pt option sets \\normalsize at 10.95pt
  pagesEl.style.fontSize = `${((settings.fontSize === 11 ? 10.95 : settings.fontSize) * 96) / 72.27}px`
  pagesEl.classList.toggle('numbered-sections', settings.numberSections)
  let style = document.getElementById('page-size-style')
  if (!style) {
    style = document.createElement('style')
    style.id = 'page-size-style'
    document.head.append(style)
  }
  style.textContent = `@page { size: ${settings.paper === 'a4' ? 'A4' : 'letter'}; margin: 0 }`
  ;($('#set-paper') as HTMLSelectElement).value = settings.paper
  ;($('#set-font') as HTMLSelectElement).value = String(settings.fontSize)
  ;($('#set-class') as HTMLSelectElement).value = settings.docClass
  ;($('#set-number') as HTMLInputElement).checked = settings.numberSections
  const dict = settings.dictionary ?? []
  const dictEl = $<HTMLTextAreaElement>('#set-dict')
  if (document.activeElement !== dictEl) dictEl.value = dict.join(' ')
  setDocumentDictionary(dict, (words) => {
    settings = { ...settings, dictionary: words }
    applySettings()
    pushMeta()
    scheduleSave()
  })
  pagination?.relayout()
}

/* ------------------------------------------------------------------ editor */

const imageInput = document.createElement('input')
imageInput.type = 'file'
imageInput.accept = 'image/*'
imageInput.multiple = true
const pickImage = () => imageInput.click()

/** \\today as LaTeX prints it: "December 4, 2026" */
const todayString = () => new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const FN_SYMBOLS = ['∗', '†', '‡', '§', '¶', '‖', '∗∗', '††', '‡‡']
const fnSymbol = (n: number) => FN_SYMBOLS[n - 1] ?? String(n)
const pagination = createPagination({
  container: pagesEl,
  sheets: $('#sheets'),
  geometry,
  notes: (node, counter) => {
    const out: Note[] = []
    if (node.type.name === 'paragraph' && node.attrs.role === 'date' && dateAsFootnote()) {
      let text = ''
      node.descendants((n) => {
        if (n.isText) text += n.text
        else if (n.type.name === 'rawInline' && /^\\today\b/.test(n.attrs.latex)) text += todayString()
        return true
      })
      text = text.trim()
      if (text) out.push({ html: `<i>Date</i>: ${escapeHtml(text)}.`, num: null, h: 0 })
    }
    node.descendants((n) => {
      // \thanks (in \maketitle) counts on its own and is marked *, †, ‡ … (\@fnsymbol)
      if (n.type.name === 'footnote') out.push({ html: textLatexToHtml(n.attrs.latex), num: n.attrs.thanks ? fnSymbol((counter.s = (counter.s ?? 0) + 1)) : ++counter.n, h: 0 })
    })
    return out
  },
  heads: () => {
    const ed = (window as unknown as { editor?: Editor }).editor
    if (!dateAsFootnote() || !ed) return null
    let title = ''
    let author = ''
    ed.state.doc.forEach((n) => {
      if (!title && n.type.name === 'title') title = n.textContent
      if (!author && n.type.name === 'paragraph' && n.attrs.role === 'author') author = n.textContent
    })
    return { even: author.trim(), odd: title.trim() }
  },
})

function includeSubfile() {
  const { from } = editor.state.selection
  openPopover({
    anchor: caretRect(editor.view, from),
    title: 'Sub-file to include (created if it does not exist)',
    placeholder: 'sections/section.tex',
    value: uniquePath(project, 'sections/section.tex'),
    wide: true,
    suggestions: () => Object.keys(project.files).filter((f) => project.files[f].kind === 'tex' && f !== active).map((f) => ({ label: f, value: f })),
    onSubmit: (name) => {
      refocus(editor.view)
      if (!name) return
      let path = name.trim().replace(/^\/+/, '')
      if (!extname(path)) path += '.tex'
      if (!(path in project.files)) {
        project.files[path] = { kind: 'tex', content: emptyDoc() }
        commit()
      }
      insertInclude(path)
    },
    onCancel: () => refocus(editor.view),
  })
}

/** attributes that keep imported LaTeX details (\\label, \\chapter, \\section*) */
const LatexAttrs = Extension.create({
  name: 'latexAttrs',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph'],
        attributes: {
          role: { default: null, keepOnSplit: false, renderHTML: (a) => (a.role ? { 'data-role': a.role } : {}), parseHTML: (el) => el.getAttribute('data-role') },
          cont: { default: null, keepOnSplit: false, renderHTML: (a) => (a.cont ? { 'data-cont': '' } : {}), parseHTML: (el) => (el.hasAttribute('data-cont') ? true : null) },
        },
      },
      {
        types: ['bulletList'],
        attributes: {
          // \begin{description}: labels are bold runs, no bullets
          desc: { default: null, renderHTML: (a) => (a.desc ? { 'data-desc': '' } : {}), parseHTML: (el) => (el.hasAttribute('data-desc') ? true : null) },
        },
      },
      {
        types: ['bulletList', 'orderedList', 'blockquote'],
        attributes: {
          // the list began in a paragraph (horizontal mode): no \partopsep around it
          hm: { default: null, renderHTML: (a) => (a.hm ? { 'data-hm': '' } : {}), parseHTML: (el) => (el.hasAttribute('data-hm') ? true : null) },
        },
      },
      {
        types: ['listItem'],
        attributes: {
          // \item[label] of itemize / enumerate: the label as written
          lbl: { default: null, renderHTML: (a) => (a.lbl ? { 'data-lbl': labelText(String(a.lbl)), 'data-lbl-tex': a.lbl } : {}), parseHTML: (el) => el.getAttribute('data-lbl-tex') },
        },
      },
      {
        types: ['blockquote'],
        attributes: {
          // quote, quotation or verse
          kind: { default: null, renderHTML: (a) => (a.kind ? { 'data-kind': a.kind } : {}), parseHTML: (el) => el.getAttribute('data-kind') },
        },
      },
      {
        types: ['title'],
        attributes: {
          maketitle: { default: null, renderHTML: (a) => (a.maketitle ? { 'data-maketitle': '' } : {}), parseHTML: (el) => (el.hasAttribute('data-maketitle') ? true : null) },
          nodate: { default: null, renderHTML: (a) => (a.nodate ? { 'data-nodate': '' } : {}), parseHTML: (el) => (el.hasAttribute('data-nodate') ? true : null) },
          // the date shown is the class's default (\\today): the document never set one, so none is written
          autodate: { default: null, renderHTML: (a) => (a.autodate ? { 'data-autodate': '' } : {}), parseHTML: (el) => (el.hasAttribute('data-autodate') ? true : null) },
        },
      },
      {
        types: ['heading'],
        attributes: {
          label: { default: null, renderHTML: (a) => (a.label ? { 'data-label': a.label } : {}), parseHTML: (el) => el.getAttribute('data-label') },
          cmd: { default: null, renderHTML: (a) => (a.cmd ? { 'data-cmd': a.cmd } : {}), parseHTML: (el) => el.getAttribute('data-cmd') },
          star: { default: null, renderHTML: (a) => (a.star ? { 'data-star': '' } : {}), parseHTML: (el) => (el.hasAttribute('data-star') ? true : null) },
        },
      },
    ]
  },
})

const editor = new Editor({
  element: $('#editor'),
  extensions: [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      trailingNode: { node: 'paragraph' },
      codeBlock: false,
    }),
    CodeBlockLowlight.configure({ lowlight, defaultLanguage: null }),
    Title,
    TextStyle,
    Color,
    FontSize,
    TextAlign.configure({ types: ['heading', 'paragraph', 'title'], alignments: ['left', 'center', 'right', 'justify'] }),
    TableKit.configure({ table: false, tableRow: false, tableCell: false, tableHeader: false }),
    LTable.configure({ resizable: false }),
    LRow,
    LCell,
    LHeader,
    Placeholder.configure({
      placeholder: ({ node, editor: ed }) => {
        if (node.type.name === 'title') return 'Title'
        if (node.type.name === 'heading') return 'Heading'
        return ed.state.doc.childCount <= 2 ? "Start typing…  '\\' for blocks,  '$' for math" : "Type '\\' for blocks, '$' for math"
      },
    }),
    MathInline,
    MathDisplay,
    MathKeys,
    MathClipboard,
    VerticalMotion,
    PageBreak,
    Figure,
    Include,
    SlashCommands(pickImage, includeSubfile),
    AppKeys,
    LayoutEngine,
    PointerSelection,
    TexBreak,
    paginationExtension(pagination),
    SpellCheck,
    LatexAttrs,
    EnvBlock,
    RawBlock,
    Vspace,
    TextCaseMark,
    AuthorCol,
    DescLabel,
    Footnote,
    RawInline,
  ],
  editorProps: { attributes: { spellcheck: 'false' } },
})
;(window as any).editor = editor

function stepSize(dir: 1 | -1): boolean {
  // a table (selected, all of its cells, or the caret in it) is set in a size as a whole, as LaTeX does ({\\small\\begin{tabular}…})
  if (editor.chain().focus().stepTableSize(dir).run()) return true
  const cur = sizeCmdFromCss(editor.getAttributes('textStyle').fontSize) ?? 'normalsize'
  const i = SIZES.findIndex((s) => s.cmd === cur)
  const next = SIZES[Math.max(0, Math.min(SIZES.length - 1, i + dir))]
  if (next.cmd === 'normalsize') editor.chain().focus().unsetFontSize().run()
  else editor.chain().focus().setFontSize(`${next.em}em`).run()
  return true
}

function setLink() {
  const prev = editor.getAttributes('link').href ?? ''
  const { from, to } = editor.state.selection
  openPopover({
    anchor: caretRect(editor.view, to > from ? to : from),
    title: 'Link URL (leave empty to remove)',
    placeholder: 'https://…',
    value: prev,
    wide: true,
    onSubmit: (url) => {
      refocus(editor.view)
      if (!url) editor.chain().focus().extendMarkRange('link').unsetLink().run()
      else editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    },
    onCancel: () => refocus(editor.view),
  })
}

imageInput.addEventListener('change', async () => {
  const files = Array.from(imageInput.files ?? [])
  imageInput.value = ''
  if (files.length) await insertImageFiles(editor.view, files)
  editor.commands.focus()
})

/* ------------------------------------------------------ project <-> hooks */

assetHooks.resolve = (path) => {
  const meta = project.assets[path]
  if (!meta || !meta.mime.startsWith('image/')) return null
  // a guest of a shared project asks the host for the file's bytes
  if (!assets[path]) void collab.fetchAsset(path)
  return assets[path] ?? null
}
assetHooks.render = (path) => {
  const meta = project.assets[path]
  if (meta?.mime === 'application/pdf' && !assets[path]) void collab.fetchAsset(path)
  if (meta?.mime === 'application/pdf' && assets[path]) return pdfFirstPageImage(`${project.id}:${path}`, assets[path])
  return null
}
assetHooks.adopt = async (src, name) => {
  try {
    const res = await fetch(src)
    if (!res.ok) return null
    const blob = await res.blob()
    if (!blob.type.startsWith('image/')) return null
    const clean = (name.split(/[/?#]/).filter(Boolean).pop() || 'image').replace(/\.[^.]*$/, '')
    return await assetHooks.addImage(new File([blob], `${clean}.${MIME_EXT[blob.type] ?? 'png'}`, { type: blob.type }))
  } catch {
    return null // e.g. a web image that does not allow copying
  }
}
const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/webp': 'webp' }
assetHooks.addImage = async (file) => {
  const ext = extname(file.name) || Object.entries(MIME).find(([, m]) => m === file.type)?.[0] || 'png'
  const stem = (file.name.replace(/\.[^.]+$/, '') || 'image').replace(/[^\w-]+/g, '-')
  const dir = Object.keys(project.assets).some((a) => a.startsWith('figures/')) ? 'figures' : 'images'
  const path = uniquePath(project, `${dir}/${stem}.${ext}`)
  const bytes = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  const mime = file.type || MIME[ext] || 'image/png'
  assets[path] = `data:${mime};base64,${btoa(bin)}`
  project.assets[path] = { mime, size: bytes.length }
  commit({ assets: true })
  return path
}

refHooks.docs = () => Object.entries(project.files).flatMap(([path, f]) => (f.kind !== 'tex' ? [] : path === active ? [editor.getJSON()] : [f.content]))
refHooks.texts = () => Object.fromEntries(Object.entries(project.files).flatMap(([path, f]) => (f.kind === 'text' ? [[path, f.text]] : [])))

includeHooks.exists = (path) => path in project.files
includeHooks.open = (path) => {
  if (!(path in project.files)) {
    project.files[path] = { kind: 'tex', content: emptyDoc() }
    commit()
  }
  openPath(path)
}
includeHooks.outline = (path) => {
  const f = project.files[path]
  if (f?.kind === 'text') return [...f.text.matchAll(/\\(?:chapter|section|subsection)\*?\{([^}]*)\}/g)].slice(0, 6).map((m) => m[1])
  if (!f || f.kind !== 'tex') return []
  return (f.content.content ?? [])
    .filter((n) => n.type === 'heading' || n.type === 'title')
    .slice(0, 6)
    .map((n) => (n.content ?? []).map((c) => c.text ?? '').join(''))
}

function insertInclude(path: string) {
  openPath(active)
  const { state } = editor
  const $from = state.selection.$from
  const pos = $from.depth >= 1 ? $from.after(1) : $from.pos
  editor.view.dispatch(state.tr.insert(pos, state.schema.nodes.include.create({ file: path })))
  editor.commands.focus()
}

latexHooks.parse = (text) => fromLatex(text, projectResolvers(project, dirname(active))).doc

/* ------------------------------------------------------------ open/save */

const nameInput = $<HTMLInputElement>('#doc-name')
const status = $('#save-status')
let saveTimer: number | undefined
let dirty = false
let assetsDirty = false

/** Writes the editor's content into the project model. */
function syncActive() {
  // in a shared session the shared document holds every file: bring the project up to date from it
  if (collab.active) return void collab.pull()
  const f = project.files[active]
  if (f?.kind === 'tex' && !views.pages.hidden) f.content = editor.getJSON()
}

async function flushSave() {
  window.clearTimeout(saveTimer)
  // a guest keeps nothing of a shared project on this device
  if (collab.isGuest) {
    dirty = assetsDirty = false
    return
  }
  if (!dirty && !assetsDirty) return
  syncActive()
  project.name = nameInput.value.trim() || 'Untitled project'
  project.settings = settings
  project.updated = Date.now()
  project.text = projectText(project)
  const withAssets = assetsDirty
  dirty = assetsDirty = false
  try {
    await saveProject(project, withAssets ? assets : undefined)
    status.textContent = 'Saved'
    library.invalidate()
  } catch (err) {
    console.error(err)
    status.textContent = 'Not saved!'
  }
}

function scheduleSave() {
  if (collab.isGuest) return
  dirty = true
  status.textContent = 'Saving…'
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(flushSave, 600)
}

/** Something in the project changed outside the editor: save and refresh views. */
function commit(opts: { assets?: boolean } = {}) {
  if (collab.active) {
    // the shared document takes the change (new, renamed, deleted files…)
    project.settings = settings
    project.name = nameInput.value.trim() || 'Untitled project'
    if (opts.assets) void collab.prepareAssets().then(() => collab.push(true))
    else collab.push(true)
  }
  if (opts.assets) {
    assetsDirty = true
    assetEvents.dispatchEvent(new Event('change'))
  }
  scheduleSave()
  filePanel.render()
  updateChrome()
  refreshIncludes()
}

/** \input blocks show the state of their files; nudge them to re-render. */
function refreshIncludes() {
  const { state } = editor
  let tr = state.tr
  state.doc.descendants((n, pos) => {
    if (n.type.name === 'include') tr = tr.setNodeAttribute(pos, 'file', n.attrs.file)
  })
  if (tr.docChanged) editor.view.dispatch(tr.setMeta('addToHistory', false))
}

editor.on('update', scheduleSave)

/** settings or the name changed here: the others see it (in a shared session) */
function pushMeta() {
  if (!collab.active) return
  collab.pull()
  project.settings = settings
  project.name = nameInput.value.trim() || 'Untitled project'
  collab.push(false)
}
nameInput.addEventListener('input', () => {
  pushMeta()
  scheduleSave()
  document.title = `${nameInput.value || 'Untitled project'} — Visual LaTeX`
})
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') editor.commands.focus('start')
})
window.addEventListener('beforeunload', () => {
  if (dirty || assetsDirty) flushSave()
})
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave()
})

const textCode = codeEditor($<HTMLTextAreaElement>('#text-editor'))
const views = { pages: $('#scroller'), text: $('#text-view'), asset: $('#asset-view') }

/* ------------------------------------------------------------------ zoom */

const ZOOM_KEY = 'vlx:zoom'
const zoomSel = $<HTMLSelectElement>('#zoom')
zoomTarget($('#pages'))
setScroller(views.pages)
/** the zoom at which a page and a little room around it fill the window's width */
function fitZoom(): number {
  const sheet = document.querySelector('#sheets .sheet') as HTMLElement | null
  const w = sheet?.offsetWidth || 816
  return Math.max(0.25, Math.min(4, (views.pages.clientWidth - 48) / w))
}
/** sets the zoom, keeping the point at the middle of the window where it is */
function applyZoom(choice: string) {
  const sc = views.pages
  const before = zoomLevel()
  const z = choice === 'fit' ? fitZoom() : Number(choice) || 1
  const mid = (sc.scrollTop + sc.clientHeight / 2) / before
  setZoom(z)
  sc.scrollTop = mid * zoomLevel() - sc.clientHeight / 2
  // a page wider than the window: show its middle
  sc.scrollLeft = Math.max(0, (sc.scrollWidth - sc.clientWidth) / 2)
  localStorage.setItem(ZOOM_KEY, choice)
  if (![...zoomSel.options].some((o) => o.value === choice)) {
    const o = document.createElement('option')
    o.value = choice
    zoomSel.append(o)
  }
  zoomSel.value = choice
  // the menu shows the percentage, also for Fit and for steps between the listed ones
  for (const o of zoomSel.options) o.textContent = o.value === 'fit' ? (choice === 'fit' ? `Fit (${Math.round(z * 100)}%)` : 'Fit') : `${Math.round(Number(o.value) * 100)}%`
}
zoomSel.addEventListener('change', () => {
  const choice = zoomSel.value
  // back to the text first: focusing can scroll, the zoom then sets the scroll position
  editor.view.focus()
  applyZoom(choice)
})
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
function stepZoom(dir: number) {
  const z = zoomLevel()
  const next = dir > 0 ? ZOOM_STEPS.find((s) => s > z + 0.001) : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001)
  if (next) applyZoom(String(next))
}
window.addEventListener('keydown', (e) => {
  // Ctrl+Alt (Cmd+Option) with = − 0, leaving the browser's own Ctrl+= zoom alone
  if (!(e.ctrlKey || e.metaKey) || !e.altKey) return
  if (e.code === 'Equal' || e.code === 'NumpadAdd') stepZoom(1)
  else if (e.code === 'Minus' || e.code === 'NumpadSubtract') stepZoom(-1)
  else if (e.code === 'Digit0' || e.code === 'Numpad0') applyZoom('1')
  else return
  e.preventDefault()
})
// Ctrl+wheel over the pages zooms them, as in a word processor
views.pages.addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey) return
    e.preventDefault()
    const z = zoomLevel() * Math.exp(-e.deltaY * 0.002)
    applyZoom(String(Math.round(Math.min(4, Math.max(0.25, z)) * 100) / 100))
  },
  { passive: false },
)
new ResizeObserver(() => {
  if (zoomSel.value === 'fit') applyZoom('fit')
}).observe(views.pages)
requestAnimationFrame(() => applyZoom(localStorage.getItem(ZOOM_KEY) ?? '1'))
function loadIntoEditor(content: JSONContent) {
  editor.commands.setContent(content, { emitUpdate: false })
  const { state } = editor.view
  editor.view.updateState(EditorState.create({ doc: state.doc, plugins: state.plugins, selection: Selection.atStart(state.doc) }))
  views.pages.scrollTop = 0
}

function showView(v: keyof typeof views) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== v
  $('#toolbar').classList.toggle('disabled', v !== 'pages')
  if (v === 'pages') pagination.relayout()
}

function openPath(path: string) {
  syncActive()
  const f = project.files[path]
  if (f?.kind === 'tex') {
    if (path !== active || views.pages.hidden) {
      const changed = path !== active
      active = path
      // in a shared session the editor is bound to the file's shared document
      if (collab.active) collab.open(path)
      else if (changed) loadIntoEditor(f.content)
    }
    showView('pages')
  } else if (f?.kind === 'text') {
    active = path
    collab.open(path)
    $('#text-path').textContent = path
    $<HTMLTextAreaElement>('#text-editor').value = f.text
    $<HTMLTextAreaElement>('#text-editor').readOnly = collab.readOnly
    textCode.setLanguage(languageFor(path))
    showView('text')
  } else if (project.assets[path]) {
    showAsset(path)
    filePanel.render()
    return
  } else return
  updateChrome()
  filePanel.render()
}

let previewPath = ''
function showAsset(path: string) {
  previewPath = path
  const meta = project.assets[path]
  $('#asset-path').textContent = path
  $('#asset-info').textContent = `${meta.mime} · ${(meta.size / 1024).toFixed(meta.size > 102400 ? 0 : 1)} KB`
  const img = $<HTMLImageElement>('#asset-img')
  const pdfBox = $('#asset-pdf')
  const video = $<HTMLVideoElement>('#asset-video')
  const audio = $<HTMLAudioElement>('#asset-audio')
  const data = assets[path]
  const kind = !data ? 'none' : meta.mime.startsWith('image/') ? 'image' : meta.mime === 'application/pdf' ? 'pdf' : meta.mime.startsWith('video/') ? 'video' : meta.mime.startsWith('audio/') ? 'audio' : 'none'
  img.hidden = kind !== 'image'
  pdfBox.hidden = kind !== 'pdf'
  video.hidden = kind !== 'video'
  audio.hidden = kind !== 'audio'
  $('#asset-none').hidden = kind !== 'none'
  $('#asset-stage-wrap')?.classList.toggle('pdf', kind === 'pdf')
  if (kind === 'image') img.src = data
  if (kind === 'video') video.src = data
  else video.removeAttribute('src')
  if (kind === 'audio') audio.src = data
  else audio.removeAttribute('src')
  if (kind === 'pdf') renderPdfInto(pdfBox, data, () => previewPath === path && !views.asset.hidden)
  else pdfBox.innerHTML = ''
  const target = project.files[active]?.kind === 'tex' ? active : project.main
  const ins = $<HTMLButtonElement>('#asset-insert')
  ins.disabled = !isImagePath(path) && extname(path) !== 'pdf'
  ins.textContent = `Insert into ${basename(target)}`
  showView('asset')
}
$('#asset-insert').addEventListener('click', () => {
  openPath(project.files[active]?.kind === 'tex' ? active : project.main)
  insertFigureFiles(editor.view, [previewPath])
})
$('#asset-download').addEventListener('click', () => {
  if (assets[previewPath]) download(basename(previewPath), dataUrlToBytes(assets[previewPath]) as BlobPart, project.assets[previewPath].mime)
})
$<HTMLTextAreaElement>('#text-editor').addEventListener('input', (e) => {
  const f = project.files[active]
  if (f?.kind === 'text') {
    f.text = (e.target as HTMLTextAreaElement).value
    if (collab.active) collab.setText(active, f.text)
  }
  scheduleSave()
})

/** the main file's preamble, whether it is edited visually or as source */
function mainPreamble(p: Project = project): string {
  const f = p.files[p.main]
  if (f?.kind === 'text') {
    const i = f.text.indexOf('\\begin{document}')
    return i >= 0 ? f.text.slice(0, i) : ''
  }
  return p.preamble ?? ''
}

/** switch a .tex file between the visual editor and LaTeX source */
function setTexMode(path: string, mode: 'visual' | 'source') {
  syncActive()
  const f = project.files[path]
  if (!f) return
  if (mode === 'source' && f.kind === 'tex') {
    project.files[path] = { kind: 'text', text: texFileSource(project, path).tex }
  } else if (mode === 'visual' && f.kind === 'text') {
    const isMain = path === project.main
    const r = fromLatex(f.text, { ...projectResolvers(project, dirname(project.main)), mainPreamble: isMain ? undefined : mainPreamble() })
    project.files[path] = { kind: 'tex', content: r.doc, ...(!isMain && r.preamble ? { preamble: r.preamble } : {}), ...(!isMain && r.trailer ? { trailer: r.trailer } : {}) }
    if (isMain) {
      project.preamble = r.preamble
      project.trailer = r.trailer
      settings = { ...settings, ...r.settings }
      applySettings()
    }
  } else return
  if (path === project.main) {
    setMathMacros(parseMacros(mainPreamble()))
    setEnvNamesFromPreamble(mainPreamble())
    applyClassStyle(mainPreamble())
  }
  commit()
  active = ''
  openPath(path)
  refreshIncludes()
}
$('#mode-toggle').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button')
  if (b?.dataset.mode && !collab.readOnly) setTexMode(active, b.dataset.mode as 'visual' | 'source')
})

async function updateChrome() {
  const chip = $('#file-chip')
  const single = Object.keys(project.files).length === 1 && active === 'main.tex'
  chip.textContent = active
  chip.hidden = single
  chip.classList.toggle('is-main', active === project.main)
  chip.title = active === project.main ? 'Main file' : 'Sub-file'
  const isTex = extname(active) === 'tex' && !!project.files[active]
  const modeEl = $('#mode-toggle')
  modeEl.hidden = !isTex
  const mode = project.files[active]?.kind === 'text' ? 'source' : 'visual'
  modeEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode))
  const chain = folderChain(await listFolders(), project.folderId)
  $('#doc-path').textContent = chain.map((f) => f.name + ' /').join(' ')
}

async function openProject(id: string) {
  if (collab.active) {
    // the shared project itself (renamed or moved in the library): keep sharing it
    if (collab.mode === 'host' && id === project.id) {
      const p = await loadProject(id)
      if (p) {
        project.folderId = p.folderId
        nameInput.value = p.name
        pushMeta()
        updateChrome()
      }
      return
    }
    if (!(await collab.release())) return
  }
  await flushSave()
  const p = await loadProject(id)
  if (!p) return
  project = p
  assets = await loadAssets(id)
  settings = { ...DEFAULT_SETTINGS, ...p.settings }
  setMathMacros(parseMacros(mainPreamble(p)))
  nameInput.value = p.name
  document.title = `${p.name} — Visual LaTeX`
  applySettings()
  setEnvNamesFromPreamble(mainPreamble(p))
  applyClassStyle(mainPreamble(p))
  active = p.main in p.files ? p.main : (Object.keys(p.files).find((k) => p.files[k].kind === 'tex') ?? 'main.tex')
  if (!(active in p.files)) p.files[active] = { kind: 'tex', content: emptyDoc() }
  showView('pages')
  loadIntoEditor((p.files[active] as { content: JSONContent }).content)
  assetEvents.dispatchEvent(new Event('change'))
  status.textContent = 'Saved'
  dirty = assetsDirty = false
  await setLast(id)
  filePanel.render()
  updateChrome()
  updateToolbar()
}

async function createAndOpen(p: Project, data: AssetData = {}) {
  await saveProject(p, data)
  await openProject(p.id)
}

/* ----------------------------------------------------------------- panels */

const filePanel = createFilePanel($('#files-panel'), {
  project: () => (collab.active && collab.pull(), project),
  readOnly: () => collab.readOnly,
  assets: () => assets,
  active: () => active,
  open: openPath,
  commit,
  insertFigure: (path) => {
    openPath(project.files[active]?.kind === 'tex' ? active : project.main)
    insertFigureFiles(editor.view, [path])
  },
  insertInclude,
  toast,
  download,
})

const filesBtn = $('#files-btn')
const setFilesOpen = (open: boolean) => {
  document.body.classList.toggle('files-open', open)
  filesBtn.classList.toggle('active', open)
  localStorage.setItem('vlx:files-open', open ? '1' : '0')
  pagination.relayout()
}
setFilesOpen((localStorage.getItem('vlx:files-open') ?? (window.innerWidth > 1100 ? '1' : '0')) === '1')
filesBtn.addEventListener('click', () => setFilesOpen(!document.body.classList.contains('files-open')))

const drawer = $('#drawer')
const scrim = $('#scrim')
function closeDrawer() {
  drawer.classList.remove('open')
  scrim.classList.remove('open')
}
function openDrawer(focusSearch = false) {
  library.render()
  drawer.classList.add('open')
  scrim.classList.add('open')
  if (focusSearch) library.focusSearch()
}

const library = createLibrary(drawer, {
  currentId: () => project.id,
  open: openProject,
  flush: async () => {
    if (dirty || assetsDirty) await flushSave()
  },
  toast,
  download,
  currentDeleted: async () => {
    dirty = assetsDirty = false
    const rest = await listProjects()
    if (rest[0]) await openProject(rest[0].id)
    else await createAndOpen(newProject(newId(), 'Untitled project', null))
  },
})
drawer.addEventListener('opened', closeDrawer)
$('#docs-btn').addEventListener('click', () => (drawer.classList.contains('open') ? closeDrawer() : openDrawer()))
scrim.addEventListener('click', closeDrawer)
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    openDrawer(true)
  }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
    e.preventDefault()
    if (collab.isGuest) return toast('A shared project is kept by its host, not on this device — use Save to disk for a copy')
    dirty = true
    flushSave().then(() => toast('Saved in this browser — use Save to disk for .tex / .zip'))
  }
})

/* ------------------------------------------------------------ shared editing */

const collab = createCollab({
  editor,
  project: () => project,
  assets: () => assets,
  active: () => active,
  toast,
  download,
  forgetLocal: (id) => deleteProject(id),
  flushSave: async () => {
    if (collab.mode !== 'guest') {
      dirty = true
      await flushSave()
    }
  },
  remoteChanged(r) {
    const p = project
    if (r.meta || r.structure) {
      if (JSON.stringify(settings) !== JSON.stringify(p.settings)) settings = { ...DEFAULT_SETTINGS, ...p.settings }
      if (document.activeElement !== nameInput && nameInput.value !== p.name) {
        nameInput.value = p.name
        document.title = `${p.name || 'Untitled project'} — Visual LaTeX`
      }
      setMathMacros(parseMacros(mainPreamble()))
      setEnvNamesFromPreamble(mainPreamble())
      applyClassStyle(mainPreamble())
      applySettings()
      assetEvents.dispatchEvent(new Event('change'))
    }
    const f = p.files[active]
    if (!f && !p.assets[active]) {
      // the file this person had open was deleted (or renamed) by someone else
      toast(`“${active}” was removed or renamed by someone else`)
      const next = p.main in p.files ? p.main : Object.keys(p.files).find((k) => p.files[k].kind === 'tex')
      if (next) {
        active = ''
        openPath(next)
      }
    } else if (f && r.paths.has(active)) {
      const shownAsText = !views.text.hidden
      if ((f.kind === 'text') !== shownAsText && (shownAsText || !views.pages.hidden)) {
        // switched between visual and source editing by someone else
        const path = active
        active = ''
        openPath(path)
      } else if (f.kind === 'text') {
        const ta = $<HTMLTextAreaElement>('#text-editor')
        if (ta.value !== f.text) {
          const a = mapCaret(ta.value, f.text, ta.selectionStart)
          const b = mapCaret(ta.value, f.text, ta.selectionEnd)
          const top = ta.scrollTop
          ta.value = f.text
          if (document.activeElement === ta) ta.setSelectionRange(a, b)
          ta.scrollTop = top
          textCode.refresh()
        }
      } else if (r.structure) collab.open(active)
    }
    if ([...r.paths].some((x) => x !== active)) refreshIncludes()
    if (r.structure || r.meta) {
      filePanel.render()
      updateChrome()
    }
    scheduleSave()
  },
  showShared(p, data) {
    project = p
    assets = data
    settings = { ...DEFAULT_SETTINGS, ...p.settings }
    setMathMacros(parseMacros(mainPreamble(p)))
    nameInput.value = p.name
    document.title = `${p.name} — Visual LaTeX`
    applySettings()
    setEnvNamesFromPreamble(mainPreamble(p))
    applyClassStyle(mainPreamble(p))
    if (!(active in p.files) || p.files[active].kind !== 'tex') active = p.main in p.files ? p.main : (Object.keys(p.files).find((k) => p.files[k].kind === 'tex') ?? p.main)
    showView('pages')
    views.pages.scrollTop = 0
    dirty = assetsDirty = false
    assetEvents.dispatchEvent(new Event('change'))
    filePanel.render()
    updateChrome()
    updateToolbar()
  },
  async adopt(p, data) {
    project = p
    assets = data
    dirty = assetsDirty = false
    await saveProject(p, data)
    await setLast(p.id)
    status.textContent = 'Saved'
    library.invalidate()
    updateChrome()
    filePanel.render()
  },
  assetsChanged() {
    if (collab.mode === 'host') {
      assetsDirty = true
      scheduleSave()
    }
    assetEvents.dispatchEvent(new Event('change'))
    if (!views.asset.hidden && previewPath) showAsset(previewPath)
  },
  async backToLocal(was) {
    history.replaceState(null, '', location.pathname + location.search)
    if (was === 'host') {
      // carry on alone with the project as it is now
      const path = active
      active = ''
      const f = project.files[path]
      if (f?.kind === 'tex') {
        active = path
        loadIntoEditor(f.content)
        showView('pages')
        updateChrome()
        filePanel.render()
      } else openPath(project.main)
    } else await openLocal()
    refreshSession()
  },
  refresh: () => refreshSession(),
})
;(window as unknown as { collab: typeof collab }).collab = collab

/** what depends on the session: read-only controls for viewers, the save status for guests */
function refreshSession() {
  const ro = collab.readOnly
  $('#toolbar').classList.toggle('readonly', ro)
  nameInput.readOnly = ro
  for (const sel of ['#set-paper', '#set-font', '#set-class', '#set-number', '#set-dict']) $<HTMLInputElement>(sel).disabled = ro
  $('#mode-toggle').classList.toggle('disabled', ro)
  $<HTMLTextAreaElement>('#text-editor').readOnly = ro
  if (collab.isGuest) status.textContent = collab.ended ? 'Disconnected' : ro ? 'View only · not stored on this device' : 'Live · not stored on this device'
  else if (collab.mode === 'host' && !dirty) status.textContent = 'Saved · shared'
  filePanel.render()
  updateToolbar()
}

/* ----------------------------------------------------------------- toolbar */

const fontSel = $<HTMLSelectElement>('#font-size')
for (const s of SIZES) {
  const o = document.createElement('option')
  o.value = s.cmd
  o.textContent = s.label
  fontSel.append(o)
}
fontSel.addEventListener('change', () => {
  const s = SIZES.find((x) => x.cmd === fontSel.value)!
  if (editor.chain().focus().setTableSize(s.cmd).run()) return
  if (s.cmd === 'normalsize') editor.chain().focus().unsetFontSize().run()
  else editor.chain().focus().setFontSize(`${s.em}em`).run()
})

const tableStyleSel = $<HTMLSelectElement>('#table-style')
tableStyleSel.addEventListener('change', () => editor.chain().focus().setTableStyle(tableStyleSel.value as TableStyle).run())

const blockSel = $<HTMLSelectElement>('#block-style')
blockSel.addEventListener('change', () => {
  const v = blockSel.value
  const c = editor.chain().focus()
  if (v === 'paragraph') c.setParagraph().run()
  else if (v === 'title') c.setNode('title').run()
  else if (v === 'code') c.setCodeBlock().run()
  else c.setNode('heading', { level: Number(v.slice(1)) }).run()
})

const colorInput = $<HTMLInputElement>('#text-color')
/** the formula being edited, kept while the colour picker has the focus */
let mathFocus: (HTMLElement & { position: number; selectionIsCollapsed: boolean; getElementInfo(o: number): { style?: { color?: string } } | undefined; applyStyle(s: { color?: string }, o?: { operation?: 'set' | 'toggle' }): void; getValue(): string; executeCommand(c: string): boolean }) | null = null
document.addEventListener('focusin', (e) => {
  const t = e.target as HTMLElement
  if (t.tagName === 'MATH-FIELD' && t.closest('.ProseMirror')) mathFocus = t as typeof mathFocus
  else if (t.closest('.ProseMirror')) mathFocus = null
  updateToolbar()
})
// the caret moving inside a formula
document.addEventListener('selection-change', (e) => { if (e.target === mathFocus) updateToolbar() }, true)
/** colour at the caret of the formula being edited: its own \color, else the colour of the text it sits in */
function mathColor(mf: NonNullable<typeof mathFocus>): string | null {
  try {
    const at = (o: number) => mf.getElementInfo(o)?.style?.color
    const c = at(mf.position) || at(mf.position + 1)
    if (c && c !== 'none') return c
  } catch { /* no element there */ }
  return null
}
colorInput.addEventListener('input', () => {
  const v = colorInput.value
  const mf = mathFocus?.isConnected ? mathFocus : null
  if (mf) {
    // colour the selected part of the formula (or what is typed next), as MathLive's \textcolor
    if (mf.selectionIsCollapsed && mf.getValue()) mf.executeCommand('selectAll')
    mf.applyStyle({ color: v === '#000000' ? 'none' : v }, { operation: 'set' })
    mf.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }))
    updateToolbar()
    return
  }
  if (v === '#000000') editor.chain().focus().unsetColor().run()
  else editor.chain().focus().setColor(v).run()
})
colorInput.addEventListener('change', () => { if (mathFocus?.isConnected) mathFocus.focus() })

const commands: Record<string, () => void> = {
  undo: () => (collab.undo() ? editor.commands.focus() : editor.chain().focus().undo().run()),
  redo: () => (collab.redo() ? editor.commands.focus() : editor.chain().focus().redo().run()),
  bold: () => editor.chain().focus().toggleBold().run(),
  italic: () => editor.chain().focus().toggleItalic().run(),
  underline: () => editor.chain().focus().toggleUnderline().run(),
  strike: () => editor.chain().focus().toggleStrike().run(),
  smallcaps: () => editor.chain().focus().toggleTextCase('sc').run(),
  uppercase: () => editor.chain().focus().toggleTextCase('upper').run(),
  code: () => editor.chain().focus().toggleCode().run(),
  link: setLink,
  'size-up': () => stepSize(1),
  'size-down': () => stepSize(-1),
  'align-left': () => editor.chain().focus().setTextAlign('left').run(),
  'align-center': () => editor.chain().focus().setTextAlign('center').run(),
  'align-right': () => editor.chain().focus().setTextAlign('right').run(),
  'align-justify': () => editor.chain().focus().unsetTextAlign().run(),
  bullet: () => editor.chain().focus().toggleBulletList().run(),
  ordered: () => editor.chain().focus().toggleOrderedList().run(),
  quote: () => editor.chain().focus().toggleBlockquote().run(),
  'math-inline': () => editor.chain().focus().insertInlineMath().run(),
  'math-display': () => editor.chain().focus().insertDisplayMath().run(),
  'fold-more': () => {
    const items: { label: string; action: () => void }[] = []
    for (const g of $('#toolbar').querySelectorAll<HTMLElement>('[data-foldable]:not([hidden])'))
      for (const b of g.querySelectorAll<HTMLElement>('button[data-cmd]')) items.push({ label: (b.title || b.dataset.cmd!).replace(/\s*\(.*$/, ''), action: () => commands[b.dataset.cmd!]?.() })
    showMenu($('[data-cmd="fold-more"]'), items)
  },
  'insert-more': () => showMenu($('[data-cmd="insert-more"]'), [
    { label: 'Image…', action: pickImage },
    { label: 'Table', action: () => commands.table() },
    { label: 'Horizontal rule', action: () => commands.hr() },
    { label: 'New page', action: () => commands.pagebreak() },
  ]),
  image: pickImage,
  table: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  hr: () => editor.chain().focus().setHorizontalRule().run(),
  pagebreak: () => editor.chain().focus().insertPageBreak().run(),
  'row-add': () => editor.chain().focus().addRowAfter().run(),
  'col-add': () => editor.chain().focus().addColumnAfter().run(),
  'row-del': () => editor.chain().focus().deleteRow().run(),
  'col-del': () => editor.chain().focus().deleteColumn().run(),
  'table-del': () => editor.chain().focus().deleteTable().run(),
}

// A click on the grey around the pages, a page margin or the gap between pages would leave the
// focus on the page body, where Space, Tab and the arrow keys scroll the view instead of editing.
// Put the caret at the nearest text position instead, as a word processor does.
$('#scroller').addEventListener('mousedown', (e) => {
  const t = e.target as HTMLElement
  if (e.button !== 0 || t.closest('.ProseMirror, input, textarea, button, select, a, [contenteditable="true"]')) return
  const view = editor.view
  const r = view.dom.getBoundingClientRect()
  const x = Math.min(Math.max(e.clientX, r.left + 1), r.right - 1)
  const y = Math.min(Math.max(e.clientY, r.top + 1), r.bottom - 1)
  const hit = view.posAtCoords({ left: x, top: y })
  e.preventDefault()
  if (hit) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))))
  view.focus()
})

$('#toolbar').addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault()
})
$('#toolbar').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-cmd]') as HTMLElement | null
  if (btn) return commands[btn.dataset.cmd!]?.()
  const tool = (e.target as HTMLElement).closest('button[data-mtool]') as HTMLElement | null
  if (tool && mathFocus?.isConnected) runMathTool(tool, mathFocus, toggleEquationNumber)
})

renderMathGroups($('#toolbar'))

/** the display equation that holds the focused formula */
function toggleEquationNumber() {
  const dom = mathFocus?.closest('.math-display')
  if (!dom) return
  let hit = -1
  editor.state.doc.descendants((n, pos) => {
    if (hit < 0 && n.type.name === 'mathDisplay' && editor.view.nodeDOM(pos) === dom) hit = pos
    return hit < 0
  })
  if (hit < 0) return
  editor.view.dispatch(editor.state.tr.setNodeAttribute(hit, 'numbered', !editor.state.doc.nodeAt(hit)!.attrs.numbered))
  updateToolbar()
}

/** The toolbar is one row of constant height. When a context's groups do not fit: first the spacing and the insert group tighten (compact), then link, alignment and lists fold into a ⋯ menu (tight). */
let fitKey = ''
function fitToolbar(force = false) {
  const tb = $('#toolbar')
  const key = `${tb.dataset.ctx}|${tb.clientWidth}`
  if (!force && key === fitKey) return
  fitKey = key
  tb.classList.remove('compact', 'tight')
  for (const level of ['compact', 'tight']) {
    if (tb.scrollWidth <= tb.clientWidth) break
    tb.classList.add(level)
  }
}
window.addEventListener('resize', () => fitToolbar())

function updateToolbar() {
  const set = (cmd: string, on: boolean) => document.querySelector(`[data-cmd="${cmd}"]`)?.classList.toggle('active', on)
  set('bold', editor.isActive('bold'))
  set('italic', editor.isActive('italic'))
  set('underline', editor.isActive('underline'))
  set('strike', editor.isActive('strike'))
  set('smallcaps', editor.isActive('textCase', { case: 'sc' }))
  set('uppercase', editor.isActive('textCase', { case: 'upper' }))
  set('code', editor.isActive('code'))
  set('link', editor.isActive('link'))
  set('bullet', editor.isActive('bulletList'))
  set('ordered', editor.isActive('orderedList'))
  set('quote', editor.isActive('blockquote'))
  const align = editor.isActive({ textAlign: 'left' })
    ? 'left'
    : editor.isActive({ textAlign: 'center' })
      ? 'center'
      : editor.isActive({ textAlign: 'right' })
        ? 'right'
        : 'justify'
  for (const a of ['left', 'center', 'right', 'justify']) set(`align-${a}`, a === align)
  blockSel.value = editor.isActive('title')
    ? 'title'
    : editor.isActive('codeBlock')
      ? 'code'
      : editor.isActive('heading', { level: 1 })
        ? 'h1'
        : editor.isActive('heading', { level: 2 })
          ? 'h2'
          : editor.isActive('heading', { level: 3 })
            ? 'h3'
            : 'paragraph'
  const ts = editor.getAttributes('textStyle')
  const tbl = tableTarget(editor.state)
  fontSel.title = tbl ? 'Table size: a size command for the whole table, before its tabular' : 'Text size (LaTeX size command)'
  fontSel.value = tbl ? (tbl.node.attrs.size ?? 'normalsize') : (sizeCmdFromCss(ts.fontSize) ?? 'normalsize')
  $('#color-swatch').style.background = (mathFocus?.isConnected && mathColor(mathFocus)) || ts.color || '#000'
  const mf = mathFocus?.isConnected ? mathFocus : null
  applyContext($('#toolbar'), contextFor({ mathField: !!mf, display: !!mf?.closest('.math-display'), table: editor.isActive('table') }))
  if (mf) {
    const dom = mf.closest('.math-display')
    $('.mtool-numbered')?.classList.toggle('active', !!dom?.classList.contains('numbered'))
  }
  const $t = editor.state.selection.$from
  for (let d = $t.depth; d > 0; d--) if ($t.node(d).type.name === 'table') tableStyleSel.value = tableStyleOf($t.node(d))
  fitToolbar()
  ;($('[data-cmd="undo"]') as HTMLButtonElement).disabled = collab.active ? !collab.canUndo() : !editor.can().undo()
  ;($('[data-cmd="redo"]') as HTMLButtonElement).disabled = collab.active ? !collab.canRedo() : !editor.can().redo()
}
editor.on('transaction', updateToolbar)

/* ---------------------------------------------------------- import/export */

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function exportReady() {
  syncActive()
  project.settings = settings
  project.name = nameInput.value.trim() || 'Untitled project'
}

const onMenuAction = (e: Event) => {
  const a = ((e.target as HTMLElement).closest('button') as HTMLElement | null)?.dataset.action
  exportReady()
  if (a === 'download-tex') {
    const path = project.files[active]?.kind === 'tex' ? active : project.main
    download(basename(path), texFileSource(project, path).tex, 'application/x-tex')
  } else if (a === 'download-zip') download(`${safeName(project.name)}.zip`, singleProjectZip(project, assets) as BlobPart, 'application/zip')
  else if (a === 'download-vlx') download(`${safeName(project.name)}.vlx`, projectToVlx(project, assets), 'application/json')
  else if (a === 'pdf') {
    if (views.pages.hidden) openPath(project.main)
    toast('Choose “Save as PDF” as the printer')
    setTimeout(() => window.print(), 600)
  } else if (a === 'overleaf') openInOverleaf()
}
$('#save-menu').addEventListener('click', onMenuAction)
$('#export-menu').addEventListener('click', onMenuAction)

/** the largest zip posted to Overleaf (tested: 1.08 MB arrives, 3.97 MB is refused) */
const OVERLEAF_MAX = 1_200_000

function openInOverleaf() {
  const files = projectToFiles(project, assets)
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = 'https://www.overleaf.com/docs'
  form.target = '_blank'
  form.acceptCharset = 'UTF-8'
  const add = (name: string, value: string) => {
    const i = document.createElement('input')
    i.type = 'hidden'
    i.name = name
    i.value = value
    form.append(i)
  }
  const paths = Object.keys(files).filter((p) => !p.endsWith('/'))
  if (paths.length === 1) {
    // one .tex file: Overleaf takes its text as the snippet
    add('snip', strFromU8(files[paths[0]]))
  } else {
    // a project of several files goes as one zip, which Overleaf unpacks (it finds the main file itself)
    const zip = zipSync(Object.fromEntries(paths.map((p) => [p, files[p]])))
    // Overleaf refuses a posted project much over 1 MB (a 1 MB image arrives, a 4 MB one does not):
    // a bigger one is downloaded, to upload in Overleaf
    if (zip.length > OVERLEAF_MAX) {
      const mb = (zip.length / 1e6).toFixed(1)
      const ok = window.confirm(
        `This project is ${mb} MB, too large to send to Overleaf directly (it takes about 1 MB).\n\n` +
          'Download it as a .zip and open Overleaf? There, choose New project → Upload project and pick the .zip.',
      )
      if (ok) {
        download(`${safeName(project.name) || 'project'}.zip`, zip as BlobPart, 'application/zip')
        window.open('https://www.overleaf.com/project', '_blank', 'noopener')
      }
      return
    }
    let bin = ''
    for (let i = 0; i < zip.length; i += 0x8000) bin += String.fromCharCode(...zip.subarray(i, i + 0x8000))
    add('snip_uri', `data:application/zip;base64,${btoa(bin)}`)
    add('snip_name', `${safeName(project.name) || 'project'}.zip`)
  }
  add('engine', 'pdflatex')
  document.body.append(form)
  form.submit()
  setTimeout(() => form.remove(), 1000)
}

// Dropping .tex / .zip / .vlx on the page (outside the file panel) opens it as a new project.
window.addEventListener(
  'drop',
  (e) => {
    if ((e.target as HTMLElement).closest?.('#files-panel, #drawer')) return
    const files = Array.from(e.dataTransfer?.files ?? [])
    const doc = files.find((f) => /\.(tex|zip|vlx)$/i.test(f.name))
    if (doc) {
      e.preventDefault()
      e.stopPropagation()
      library.importFile(doc, project.folderId)
    }
  },
  true,
)
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
})

/* -------------------------------------------------------------- menus etc */

function setupMenu(btnSel: string, menuSel: string) {
  const btn = $(btnSel)
  const menu = $(menuSel)
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    document.querySelectorAll('.menu.open').forEach((m) => m !== menu && m.classList.remove('open'))
    menu.classList.toggle('open')
  })
  menu.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) menu.classList.remove('open')
  })
}
setupMenu('#save-btn', '#save-menu')
setupMenu('#export-btn', '#export-menu')
setupMenu('#settings-btn', '#settings-menu')
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.menu')) document.querySelectorAll('.menu.open').forEach((m) => m.classList.remove('open'))
})

const onSetting = (sel: string, fn: (el: HTMLInputElement & HTMLSelectElement) => void) =>
  $(sel).addEventListener('change', (e) => {
    fn(e.target as HTMLInputElement & HTMLSelectElement)
    applySettings()
    pushMeta()
    scheduleSave()
  })
onSetting('#set-paper', (el) => (settings.paper = el.value as DocSettings['paper']))
onSetting('#set-font', (el) => (settings.fontSize = Number(el.value) as DocSettings['fontSize']))
onSetting('#set-class', (el) => (settings.docClass = el.value as DocSettings['docClass']))
onSetting('#set-number', (el) => (settings.numberSections = el.checked))
onSetting('#set-dict', (el) => {
  const words = [...new Set(el.value.split(/[\s,]+/).filter(Boolean))]
  settings = { ...settings, dictionary: words.length ? words : undefined }
})

/* app preferences (not part of the document) */
const themeSel = $<HTMLSelectElement>('#set-theme')
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
function applyTheme() {
  const t = localStorage.getItem('vlx:theme') ?? 'system'
  themeSel.value = t
  document.documentElement.dataset.theme = t === 'dark' || (t === 'system' && darkQuery.matches) ? 'dark' : 'light'
}
themeSel.addEventListener('change', () => {
  localStorage.setItem('vlx:theme', themeSel.value)
  applyTheme()
})
// Printing makes browsers report a light colour scheme; don't flip the UI for it.
darkQuery.addEventListener('change', () => {
  if (printing || window.matchMedia('print').matches) return
  setTimeout(() => {
    if (!printing && !window.matchMedia('print').matches) applyTheme()
  }, 250)
})
window.addEventListener('afterprint', () => setTimeout(applyTheme, 300))
applyTheme()
const spellBox = $<HTMLInputElement>('#set-spell')
spellBox.checked = spellEnabled()
spellBox.addEventListener('change', () => setSpellEnabled(spellBox.checked))

function openModal(id: string) {
  $(id).hidden = false
}
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target === m || (e.target as HTMLElement).closest('[data-close]')) (m as HTMLElement).hidden = true
  })
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll<HTMLElement>('.modal').forEach((m) => (m.hidden = true))
    closeDrawer()
  }
})

$('#help-btn').addEventListener('click', () => openModal('#help-modal'))

let toastTimer: number | undefined
function toast(msg: string) {
  const t = $('#toast')
  t.textContent = msg
  t.classList.add('show')
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 3200)
}

/* ------------------------------------------------------------------ print */

let screenTitle = ''
window.addEventListener('beforeprint', () => {
  // the PDF takes the page title as its name and title: just the project's
  screenTitle = document.title
  document.title = nameInput.value.trim() || 'Untitled project'
  printing = true
  pagesEl.classList.add('printing')
  pagination.relayout()
})
window.addEventListener('afterprint', () => {
  if (screenTitle) document.title = screenTitle
  printing = false
  pagesEl.classList.remove('printing')
  pagination.relayout()
})

/* ------------------------------------------------------------------- boot */

/** this browser's last project (or the welcome project the first time) */
async function openLocal() {
  const last = await lastProjectId()
  const all = await listProjects()
  const id = last && all.some((p) => p.id === last) ? last : all[0]?.id
  if (id) await openProject(id)
  else {
    const files: Record<string, Uint8Array> = {}
    for (const [k, v] of Object.entries(WELCOME_FILES)) files[k] = new TextEncoder().encode(v)
    const { project: p, data } = filesToProject(files, newId(), 'Welcome to Visual LaTeX')
    p.name = 'Welcome to Visual LaTeX'
    p.preamble = undefined
    await createAndOpen(p, data)
  }
}

async function boot() {
  applySettings()
  // a link to a shared session: #join=<host peer id>.<secret>
  const invite = parseJoin(location.hash)
  if (invite) {
    if (await collab.join(invite)) return
    history.replaceState(null, '', location.pathname + location.search)
  }
  await openLocal()
  editor.commands.focus('start')
}
boot()
