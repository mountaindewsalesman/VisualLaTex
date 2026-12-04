import './style.css'
import { Editor, Node, Extension, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TextStyle, Color, FontSize } from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import { TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { EditorState } from '@tiptap/pm/state'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'

import { MathInline, MathDisplay, MathKeys } from './math'
import { PageBreak, PAPER, createPagination, paginationExtension, type PageGeometry } from './pages'
import { Figure, insertImageFiles } from './figure'
import { SlashCommands } from './slash'
import { toLatex, dataUrlToBytes, SIZES, sizeCmdFromCss, DEFAULT_SETTINGS, type DocSettings } from './latex-export'
import { fromLatex } from './latex-import'
import { listDocs, loadDoc, saveDoc, deleteDoc, lastDocId, newId, type StoredDoc } from './storage'
import { WELCOME_TEX } from './welcome'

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

const SizeKeys = Extension.create({
  name: 'sizeKeys',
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
      'Mod-s': () => (flushSave(), toast('Saved in this browser — use Download for .tex / .zip'), true),
    }
  },
})

/* --------------------------------------------------------------- settings */

let settings: DocSettings = { ...DEFAULT_SETTINGS }
const pagesEl = $('#pages')
let printing = false

function geometry(): PageGeometry {
  const p = PAPER[settings.paper]
  return { width: p.width, height: p.height, margin: 96, gap: printing ? 0 : 28 }
}

function applySettings() {
  const p = PAPER[settings.paper]
  pagesEl.style.setProperty('--page-w', `${p.width}px`)
  pagesEl.style.setProperty('--page-h', `${p.height}px`)
  pagesEl.style.fontSize = `${settings.fontSize}pt`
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
  pagination?.relayout()
}

/* ------------------------------------------------------------------ editor */

const imageInput = $<HTMLInputElement>('#image-input')
const pickImage = () => imageInput.click()

const pagination = createPagination({ container: pagesEl, sheets: $('#sheets'), geometry })

const editor = new Editor({
  element: $('#editor'),
  extensions: [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
      trailingNode: { node: 'paragraph' },
    }),
    Title,
    TextStyle,
    Color,
    FontSize,
    TextAlign.configure({ types: ['heading', 'paragraph', 'title'], alignments: ['left', 'center', 'right', 'justify'] }),
    TableKit.configure({ table: { resizable: false } }),
    Placeholder.configure({
      placeholder: ({ node, editor: ed }) => {
        if (node.type.name === 'title') return 'Title'
        if (node.type.name === 'heading') return 'Heading'
        return ed.state.doc.childCount <= 2 ? "Start typing…  '/' for blocks,  '$' for math" : "Type '/' for blocks, '$' for math"
      },
    }),
    MathInline,
    MathDisplay,
    MathKeys,
    PageBreak,
    Figure,
    SlashCommands(pickImage),
    SizeKeys,
    paginationExtension(pagination),
  ],
  editorProps: {
    attributes: { spellcheck: 'true' },
  },
})
;(window as any).editor = editor

function stepSize(dir: 1 | -1): boolean {
  const cur = sizeCmdFromCss(editor.getAttributes('textStyle').fontSize) ?? 'normalsize'
  const i = SIZES.findIndex((s) => s.cmd === cur)
  const next = SIZES[Math.max(0, Math.min(SIZES.length - 1, i + dir))]
  if (next.cmd === 'normalsize') editor.chain().focus().unsetFontSize().run()
  else editor.chain().focus().setFontSize(`${next.em}em`).run()
  return true
}

function setLink() {
  const prev = editor.getAttributes('link').href ?? ''
  const url = window.prompt('Link URL (leave empty to remove)', prev)
  if (url === null) return
  if (!url) editor.chain().focus().extendMarkRange('link').unsetLink().run()
  else editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
}

imageInput.addEventListener('change', async () => {
  const files = Array.from(imageInput.files ?? [])
  imageInput.value = ''
  if (files.length) await insertImageFiles(editor.view, files)
  editor.commands.focus()
})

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
  if (s.cmd === 'normalsize') editor.chain().focus().unsetFontSize().run()
  else editor.chain().focus().setFontSize(`${s.em}em`).run()
})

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
colorInput.addEventListener('input', () => {
  const v = colorInput.value
  if (v === '#000000') editor.chain().focus().unsetColor().run()
  else editor.chain().focus().setColor(v).run()
})

const commands: Record<string, () => void> = {
  undo: () => editor.chain().focus().undo().run(),
  redo: () => editor.chain().focus().redo().run(),
  bold: () => editor.chain().focus().toggleBold().run(),
  italic: () => editor.chain().focus().toggleItalic().run(),
  underline: () => editor.chain().focus().toggleUnderline().run(),
  strike: () => editor.chain().focus().toggleStrike().run(),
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

$('#toolbar').addEventListener('mousedown', (e) => {
  // keep the caret in the document while clicking buttons
  if ((e.target as HTMLElement).closest('button')) e.preventDefault()
})
$('#toolbar').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-cmd]') as HTMLElement | null
  if (btn) commands[btn.dataset.cmd!]?.()
})

function updateToolbar() {
  const set = (cmd: string, on: boolean) => document.querySelector(`[data-cmd="${cmd}"]`)?.classList.toggle('active', on)
  set('bold', editor.isActive('bold'))
  set('italic', editor.isActive('italic'))
  set('underline', editor.isActive('underline'))
  set('strike', editor.isActive('strike'))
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
  fontSel.value = sizeCmdFromCss(ts.fontSize) ?? 'normalsize'
  $('#color-swatch').style.background = ts.color || '#000'
  $('#table-tools').classList.toggle('visible', editor.isActive('table'))
  ;($('[data-cmd="undo"]') as HTMLButtonElement).disabled = !editor.can().undo()
  ;($('[data-cmd="redo"]') as HTMLButtonElement).disabled = !editor.can().redo()
}
editor.on('transaction', updateToolbar)

/* --------------------------------------------------------------- documents */

let currentId = ''
const nameInput = $<HTMLInputElement>('#doc-name')
const status = $('#save-status')
let saveTimer: number | undefined
let dirty = false

function docName() {
  return nameInput.value.trim() || 'Untitled document'
}

async function flushSave() {
  if (!currentId) return
  window.clearTimeout(saveTimer)
  dirty = false
  const doc: StoredDoc = { id: currentId, name: docName(), updated: Date.now(), content: editor.getJSON(), settings }
  try {
    await saveDoc(doc)
    status.textContent = 'Saved'
  } catch (err) {
    console.error(err)
    status.textContent = 'Not saved!'
  }
}

function scheduleSave() {
  dirty = true
  status.textContent = 'Saving…'
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(flushSave, 600)
}
editor.on('update', scheduleSave)
nameInput.addEventListener('input', scheduleSave)
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') editor.commands.focus('start')
})
window.addEventListener('beforeunload', () => {
  if (dirty) flushSave()
})

async function openDoc(doc: StoredDoc) {
  if (dirty) await flushSave()
  currentId = doc.id
  nameInput.value = doc.name
  settings = { ...DEFAULT_SETTINGS, ...doc.settings }
  applySettings()
  editor.commands.setContent(doc.content, { emitUpdate: false })
  // fresh history per document
  const { state } = editor.view
  editor.view.updateState(EditorState.create({ doc: state.doc, plugins: state.plugins }))
  status.textContent = 'Saved'
  updateToolbar()
  renderDocList()
  document.title = `${doc.name} — Visual LaTeX`
}

async function createDoc(name: string, content: JSONContent, s: Partial<DocSettings> = {}) {
  const doc: StoredDoc = { id: newId(), name, updated: Date.now(), content, settings: { ...DEFAULT_SETTINGS, ...s } }
  await saveDoc(doc)
  await openDoc(doc)
  return doc
}

async function renderDocList() {
  const list = $('#doc-list')
  const docs = await listDocs()
  list.innerHTML = ''
  for (const d of docs) {
    const li = document.createElement('li')
    li.className = d.id === currentId ? 'current' : ''
    const open = document.createElement('button')
    open.className = 'doc-open'
    open.innerHTML = '<span class="doc-name"></span><span class="doc-date muted small"></span>'
    open.querySelector('.doc-name')!.textContent = d.id === currentId ? docName() : d.name
    open.querySelector('.doc-date')!.textContent = relTime(d.updated)
    open.addEventListener('click', async () => {
      const full = await loadDoc(d.id)
      if (full) await openDoc(full)
      closeDrawer()
      editor.commands.focus('start')
    })
    const del = document.createElement('button')
    del.className = 'doc-del'
    del.title = 'Delete document'
    del.textContent = '✕'
    del.addEventListener('click', async () => {
      if (!confirm(`Delete “${d.name}”? This cannot be undone.`)) return
      await deleteDoc(d.id)
      if (d.id === currentId) {
        const rest = await listDocs()
        const next = rest[0] && (await loadDoc(rest[0].id))
        if (next) await openDoc(next)
        else await createDoc('Untitled document', { type: 'doc', content: [{ type: 'paragraph' }] })
      }
      renderDocList()
    })
    li.append(open, del)
    list.append(li)
  }
}

function relTime(t: number) {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(t).toLocaleDateString()
}

const drawer = $('#drawer')
const scrim = $('#scrim')
function closeDrawer() {
  drawer.classList.remove('open')
  scrim.classList.remove('open')
}
$('#docs-btn').addEventListener('click', () => {
  renderDocList()
  drawer.classList.toggle('open')
  scrim.classList.toggle('open', drawer.classList.contains('open'))
})
scrim.addEventListener('click', closeDrawer)
$('#new-doc').addEventListener('click', async () => {
  await createDoc('Untitled document', { type: 'doc', content: [{ type: 'paragraph' }] })
  closeDrawer()
  nameInput.focus()
  nameInput.select()
})

/* ---------------------------------------------------------- import/export */

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

const fileBase = () => docName().replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'document'

function exportLatex() {
  return toLatex(editor.getJSON(), settings, docName())
}

function downloadTex() {
  const { tex, images } = exportLatex()
  if (images.length) toast(`Tip: this document has ${images.length} image(s) — the .zip download includes them.`)
  download(`${fileBase()}.tex`, tex, 'application/x-tex')
}

function downloadZip() {
  const { tex, images } = exportLatex()
  const files: Record<string, Uint8Array> = { 'main.tex': strToU8(tex) }
  for (const im of images) files[im.name] = dataUrlToBytes(im.src)
  download(`${fileBase()}.zip`, zipSync(files), 'application/zip')
}

function downloadVlx() {
  const data = { format: 'visual-latex', version: 1, name: docName(), settings, content: editor.getJSON() }
  download(`${fileBase()}.vlx`, JSON.stringify(data), 'application/json')
}

function openInOverleaf() {
  const { tex, images } = exportLatex()
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = 'https://www.overleaf.com/docs'
  form.target = '_blank'
  const add = (name: string, value: string) => {
    const i = document.createElement('input')
    i.type = 'hidden'
    i.name = name
    i.value = value
    form.append(i)
  }
  const texUrl = 'data:application/x-tex;base64,' + btoa(unescape(encodeURIComponent(tex)))
  add('snip_uri[]', texUrl)
  add('snip_name[]', 'main.tex')
  for (const im of images) {
    add('snip_uri[]', im.src)
    add('snip_name[]', im.name)
  }
  add('engine', 'pdflatex')
  document.body.append(form)
  form.submit()
  form.remove()
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', pdf: 'application/pdf' }

function bytesToDataUrl(bytes: Uint8Array, mime: string) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${mime};base64,${btoa(bin)}`
}

async function openFile(file: File) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const base = file.name.replace(/\.[^.]+$/, '')
  try {
    if (ext === 'vlx' || ext === 'json') {
      const data = JSON.parse(await file.text())
      if (!data.content) throw new Error('Not a Visual LaTeX document')
      await createDoc(data.name || base, data.content, data.settings)
    } else if (ext === 'tex') {
      const r = fromLatex(await file.text())
      await createDoc(r.title || base, r.doc, r.settings)
    } else if (ext === 'zip') {
      const entries = unzipSync(new Uint8Array(await file.arrayBuffer()))
      const texFiles = Object.keys(entries).filter((n) => n.endsWith('.tex') && !n.startsWith('__MACOSX'))
      const main =
        texFiles.find((n) => strFromU8(entries[n]).includes('\\begin{document}')) ?? texFiles[0]
      if (!main) throw new Error('No .tex file in the archive')
      const root = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : ''
      const images: Record<string, string> = {}
      for (const [n, bytes] of Object.entries(entries)) {
        const e = n.split('.').pop()!.toLowerCase()
        if (MIME[e] && e !== 'pdf') images[n.startsWith(root) ? n.slice(root.length) : n] = bytesToDataUrl(bytes, MIME[e])
      }
      const r = fromLatex(strFromU8(entries[main]), images)
      await createDoc(r.title || base, r.doc, r.settings)
    } else {
      throw new Error(`Can't open .${ext} files`)
    }
    toast(`Opened “${file.name}”`)
    closeDrawer()
  } catch (err) {
    console.error(err)
    toast(`Could not open ${file.name}: ${(err as Error).message}`)
  }
}

const fileInput = $<HTMLInputElement>('#file-input')
$('#open-file').addEventListener('click', () => fileInput.click())
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0]
  fileInput.value = ''
  if (f) openFile(f)
})

// Dropping .tex / .zip / .vlx anywhere opens it as a new document.
window.addEventListener(
  'drop',
  (e) => {
    const files = Array.from(e.dataTransfer?.files ?? [])
    const doc = files.find((f) => /\.(tex|zip|vlx)$/i.test(f.name))
    if (doc) {
      e.preventDefault()
      e.stopPropagation()
      openFile(doc)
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
setupMenu('#export-btn', '#export-menu')
setupMenu('#settings-btn', '#settings-menu')
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.menu')) document.querySelectorAll('.menu.open').forEach((m) => m.classList.remove('open'))
})

$('#export-menu').addEventListener('click', (e) => {
  const a = ((e.target as HTMLElement).closest('button') as HTMLElement | null)?.dataset.action
  if (a === 'download-tex') downloadTex()
  else if (a === 'download-zip') downloadZip()
  else if (a === 'download-vlx') downloadVlx()
  else if (a === 'print') window.print()
  else if (a === 'overleaf') openInOverleaf()
})

const onSetting = (sel: string, fn: (el: HTMLInputElement & HTMLSelectElement) => void) =>
  $(sel).addEventListener('change', (e) => {
    fn(e.target as HTMLInputElement & HTMLSelectElement)
    applySettings()
    scheduleSave()
  })
onSetting('#set-paper', (el) => (settings.paper = el.value as DocSettings['paper']))
onSetting('#set-font', (el) => (settings.fontSize = Number(el.value) as DocSettings['fontSize']))
onSetting('#set-class', (el) => (settings.docClass = el.value as DocSettings['docClass']))
onSetting('#set-number', (el) => (settings.numberSections = el.checked))

function openModal(id: string) {
  $(id).hidden = false
}
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target === m || (e.target as HTMLElement).closest('[data-close]')) (m as HTMLElement).hidden = true
  })
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelectorAll<HTMLElement>('.modal').forEach((m) => (m.hidden = true))
})

$('#help-btn').addEventListener('click', () => openModal('#help-modal'))

const sourceText = $<HTMLTextAreaElement>('#source-text')
let sourceImages: { name: string; src: string }[] = []
$('#source-btn').addEventListener('click', () => {
  const { tex, images } = exportLatex()
  sourceImages = images
  sourceText.value = tex
  openModal('#source-modal')
  sourceText.focus()
  sourceText.setSelectionRange(0, 0)
  sourceText.scrollTop = 0
})
$('#source-copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(sourceText.value)
  toast('LaTeX copied to clipboard')
})
$('#source-apply').addEventListener('click', () => {
  const images = Object.fromEntries(sourceImages.map((i) => [i.name, i.src]))
  const r = fromLatex(sourceText.value, images)
  editor.chain().setContent(r.doc, { emitUpdate: true }).run()
  settings = { ...settings, ...r.settings }
  applySettings()
  scheduleSave()
  $('#source-modal').hidden = true
  toast('Document rebuilt from LaTeX (Ctrl+Z to undo)')
})

let toastTimer: number | undefined
function toast(msg: string) {
  const t = $('#toast')
  t.textContent = msg
  t.classList.add('show')
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 3200)
}

/* ------------------------------------------------------------------ print */

window.addEventListener('beforeprint', () => {
  printing = true
  pagesEl.classList.add('printing')
  pagination.relayout()
})
window.addEventListener('afterprint', () => {
  printing = false
  pagesEl.classList.remove('printing')
  pagination.relayout()
})

/* ------------------------------------------------------------------- boot */

async function boot() {
  applySettings()
  const last = await lastDocId()
  const doc = last ? await loadDoc(last) : undefined
  if (doc) await openDoc(doc)
  else {
    const docs = await listDocs()
    const first = docs[0] && (await loadDoc(docs[0].id))
    if (first) await openDoc(first)
    else {
      const r = fromLatex(WELCOME_TEX)
      await createDoc('Welcome to Visual LaTeX', r.doc, r.settings)
    }
  }
  editor.commands.focus('end')
}
boot()
