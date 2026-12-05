import { Node, mergeAttributes, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { texJustify } from './texbreak'

export function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

/** Hooks the app provides so figures can live as files in the project. */
export const assetHooks = {
  /** stores an image in the project and returns its path */
  addImage: async (_file: File): Promise<string | null> => null,
  /** data URL of a project file, if it can be shown */
  resolve: (_path: string): string | null => null,
  /** for files that need converting first (PDF graphics): a promise of an image URL */
  render: (_path: string): Promise<string | null> | null => null,
  /** moves an image that is not yet a project file (pasted, legacy) into the project */
  adopt: async (_src: string, _name: string): Promise<string | null> => null,
}

/* ------------------------------------------------------------ graphicx sizes */

const TPT = 96 / 72.27
const UNIT_PX: Record<string, number> = { pt: TPT, bp: 96 / 72, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pc: 12 * TPT, px: 96 / 72, dd: (1238 / 1157) * TPT, cc: 12 * (1238 / 1157) * TPT, sp: TPT / 65536 }

/** the page's lengths a size may refer to, in CSS px */
export interface PageLengths {
  textwidth: number
  textheight: number
  em: number
}

/** a TeX length (\\includegraphics's width=, height=) in CSS px; null when it cannot be read */
export function texLengthPx(s: string, L: PageLengths): number | null {
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)?)\s*(?:\\(linewidth|textwidth|columnwidth|hsize|textheight|vsize)\b|([a-z]{2})\b)/.exec(s)
  if (!m) return null
  const n = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : parseFloat(m[1])
  if (m[2]) return n * (/height|vsize/.test(m[2]) ? L.textheight : L.textwidth)
  if (m[3] === 'em') return n * L.em
  if (m[3] === 'ex') return n * L.em * 0.43
  return m[3] in UNIT_PX ? n * UNIT_PX[m[3]] : null
}

/**
 * The size graphicx gives an image (its keys width, height/totalheight, scale, keepaspectratio) from
 * its natural size (nw x nh px): width or height alone scales the other in proportion, both distort the
 * image unless keepaspectratio fits it inside them, scale multiplies the natural size.
 */
export function graphicSize(opts: string, nw: number, nh: number, L: PageLengths): { w: number; h: number } {
  const kv = new Map<string, string>()
  for (const part of opts.split(',')) {
    const i = part.indexOf('=')
    if (i < 0) kv.set(part.trim(), 'true')
    else kv.set(part.slice(0, i).trim(), part.slice(i + 1).trim())
  }
  const scale = kv.has('scale') ? parseFloat(kv.get('scale')!) || 1 : 1
  const W = kv.has('width') ? texLengthPx(kv.get('width')!, L) : null
  const H = kv.has('height') ? texLengthPx(kv.get('height')!, L) : kv.has('totalheight') ? texLengthPx(kv.get('totalheight')!, L) : null
  if (W !== null && H !== null) {
    if (kv.get('keepaspectratio') === 'true') {
      const r = Math.min(W / nw, H / nh)
      return { w: nw * r, h: nh * r }
    }
    return { w: W, h: H }
  }
  if (W !== null) return { w: W, h: (nh * W) / nw }
  if (H !== null) return { w: (nw * H) / nh, h: H }
  return { w: nw * scale, h: nh * scale }
}

const dpiCache = new Map<string, number | null>()
/**
 * The resolution pdfTeX sets an image at: a PNG's pHYs chunk (pixels per metre, rounded to whole dpi as
 * pdfTeX does), a JPEG's JFIF density; null when the file declares none (then \\pdfimageresolution, 72 dpi).
 */
export function imageDpi(url: string): number | null {
  if (!url.startsWith('data:')) return null
  const key = url.length + url.slice(0, 300)
  if (dpiCache.has(key)) return dpiCache.get(key)!
  let dpi: number | null = null
  try {
    const comma = url.indexOf(',')
    const b64 = url.slice(comma + 1, comma + 1 + 4 * 30000)
    const bin = atob(b64.slice(0, b64.length - (b64.length % 4)))
    const u8 = (i: number) => bin.charCodeAt(i)
    const u32 = (i: number) => ((u8(i) << 24) | (u8(i + 1) << 16) | (u8(i + 2) << 8) | u8(i + 3)) >>> 0
    if (bin.startsWith('\x89PNG')) {
      let i = 8
      while (i + 8 <= bin.length) {
        const len = u32(i)
        const type = bin.slice(i + 4, i + 8)
        if (type === 'pHYs' && i + 17 <= bin.length) {
          if (u8(i + 16) === 1) dpi = Math.floor(u32(i + 8) * 0.0254 + 0.5)
          break
        }
        if (type === 'IDAT' || type === 'IEND') break
        i += 12 + len
      }
    } else if (u8(0) === 0xff && u8(1) === 0xd8 && bin.slice(6, 10) === 'JFIF') {
      const units = u8(13)
      const x = (u8(14) << 8) | u8(15)
      if (x > 0 && units === 1) dpi = x
      else if (x > 0 && units === 2) dpi = x * 2.54
    }
  } catch {
    dpi = null
  }
  dpiCache.set(key, dpi && dpi > 0 ? dpi : null)
  return dpiCache.get(key)!
}

/** the page lengths, from the variables the app sets on #pages */
function pageLengths(el: HTMLElement): PageLengths {
  const host = el.closest('#pages') ?? document.getElementById('pages') ?? document.body
  const cs = getComputedStyle(host)
  return {
    textwidth: parseFloat(cs.getPropertyValue('--text-w')) || 624,
    textheight: parseFloat(cs.getPropertyValue('--text-h')) || 864,
    em: parseFloat(getComputedStyle(host).fontSize) || 13.3,
  }
}

/* ------------------------------------------------------------- float specs */

/**
 * A float's placement specifier as \\@xfloat reads it: h, t, b, p (any other letter counts as p), "!"
 * lifts \\topfraction, \\textfraction and the counts. An empty specifier or a lone "!" gets the class's
 * default (\\fps@figure, \\fps@table: tbp). H (the float package) is no float: a box set where it is.
 */
export interface FloatSpec {
  h: boolean
  t: boolean
  b: boolean
  p: boolean
  bang: boolean
}
export function floatSpec(spec: string | null | undefined): FloatSpec | null {
  if (spec === null || spec === undefined) return null
  let s = spec.trim()
  if (s.startsWith('H')) return null
  if (s === '' || s === '!') s += 'tbp'
  const f: FloatSpec = { h: false, t: false, b: false, p: false, bang: false }
  for (const c of s) {
    if (c === 'h') f.h = true
    else if (c === 't') f.t = true
    else if (c === 'b') f.b = true
    else if (c === '!') f.bang = true
    else f.p = true
  }
  return f
}

/** Figures re-read their image when project files change. */
export const assetEvents = new EventTarget()

const missingCache = new Map<string, string>()
function missingImage(name: string): string {
  if (!missingCache.has(name)) {
    const label = (name || 'image').replace(/[<&>"]/g, '')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="100%" height="100%" fill="#eef0f4" stroke="#b8bfcc" stroke-dasharray="6 4"/><text x="50%" y="47%" font-family="sans-serif" font-size="16" fill="#68718a" text-anchor="middle">${label}</text><text x="50%" y="57%" font-family="sans-serif" font-size="13" fill="#8b93a7" text-anchor="middle">not in project (or not viewable)</text></svg>`
    missingCache.set(name, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
  }
  return missingCache.get(name)!
}

export function figureSrc(attrs: Record<string, any>): string {
  if (attrs.file) return assetHooks.resolve(attrs.file) ?? missingImage(attrs.file)
  return attrs.src || missingImage(attrs.name)
}

function blockInsertPos(view: EditorView, pos: number): number {
  const { doc } = view.state
  const $p = doc.resolve(Math.min(pos, doc.content.size))
  if ($p.depth === 0) return $p.pos
  return $p.parentOffset === 0 && $p.depth === 1 ? $p.before(1) : $p.after(1)
}

export function insertFigureFiles(view: EditorView, paths: string[], pos?: number) {
  let at = blockInsertPos(view, pos ?? view.state.selection.from)
  let tr = view.state.tr
  for (const file of paths) {
    const node = view.state.schema.nodes.figure.create({ file, name: file.split('/').pop() })
    tr = tr.insert(at, node)
    at += node.nodeSize
  }
  view.dispatch(tr)
}

export async function insertImageFiles(view: EditorView, files: File[], pos?: number) {
  const images = files.filter((f) => f.type.startsWith('image/'))
  const paths: string[] = []
  for (const f of images) {
    const path = await assetHooks.addImage(f)
    if (path) paths.push(path)
  }
  if (paths.length) insertFigureFiles(view, paths, pos)
  return paths.length
}

/** a figure's DOM: the node view's hook that sets its caption for the figure's number */
export type FigureDom = HTMLElement & { _figSync?: (num: number | null) => void }

/**
 * Numbers the captions as LaTeX does (\\caption steps the figure counter in the order of the source, wherever
 * the float ends up) and sets them, broken into lines as TeX breaks them.
 */
export function syncFigures(view: EditorView) {
  let n = 0
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'figure') return
    const num = node.attrs.caption ? ++n : null
    const dom = view.nodeDOM(pos) as FigureDom | null
    dom?._figSync?.(num)
    return false
  })
}

function makeFigureView({ node, editor, getPos }: { node: PMNode; editor: Editor; getPos: () => number | undefined }) {
  let current = node
  const dom = document.createElement('figure')
  dom.className = 'figure'
  dom.contentEditable = 'false'

  const frame = document.createElement('div')
  frame.className = 'figure-frame'
  const img = document.createElement('img')
  img.draggable = true
  img.alt = node.attrs.caption || node.attrs.name || ''
  frame.append(img)

  const handles = (['nw', 'ne', 'sw', 'se'] as const).map((corner) => {
    const h = document.createElement('div')
    h.className = `resize-handle ${corner}`
    frame.append(h)
    return h
  })

  const tools = document.createElement('div')
  tools.className = 'figure-tools'
  const mkBtn = (label: string, title: string, fn: () => void) => {
    const b = document.createElement('button')
    b.textContent = label
    b.title = title
    b.addEventListener('mousedown', (e) => e.preventDefault())
    b.addEventListener('click', fn)
    tools.append(b)
    return b
  }
  const setAttr = (name: string, value: unknown) => {
    const pos = getPos()
    if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, name, value))
  }
  const alignBtns = {
    left: mkBtn('⇤', 'Align left', () => setAttr('align', 'left')),
    center: mkBtn('↔', 'Center', () => setAttr('align', 'center')),
    right: mkBtn('⇥', 'Align right', () => setAttr('align', 'right')),
  }
  const sizeLabel = document.createElement('span')
  sizeLabel.className = 'size-label'
  tools.append(sizeLabel)
  mkBtn('✕', 'Delete image', () => {
    const pos = getPos()
    if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.delete(pos, pos + current.nodeSize))
  })
  frame.append(tools)

  // The caption as article's \@makecaption sets it: "Figure 1: text" \normalsize, the full text width
  // (\hsize), centred when it fits on a line, else a justified paragraph (no indent); the input edits it.
  const caption = document.createElement('figcaption')
  const capText = document.createElement('div')
  capText.className = 'fig-caption'
  const capInput = document.createElement('input')
  capInput.className = 'cap-input'
  capInput.placeholder = 'Add a caption…'
  capInput.spellcheck = true
  caption.append(capText, capInput)
  capText.addEventListener('mousedown', (e) => {
    e.preventDefault()
    dom.classList.add('editing')
    capInput.focus()
  })
  capInput.addEventListener('blur', () => dom.classList.remove('editing'))
  capInput.addEventListener('input', () => setAttr('caption', capInput.value))
  capInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape' || e.key === 'ArrowDown') {
      e.preventDefault()
      const pos = getPos()
      if (typeof pos !== 'number') return
      editor.chain().focus().setTextSelection(pos + current.nodeSize).run()
      // make sure there is a text block after the figure
      const after = editor.state.doc.resolve(pos + current.nodeSize).nodeAfter
      if (!after || !after.isTextblock) {
        editor.chain().insertContentAt(pos + current.nodeSize, { type: 'paragraph' }).setTextSelection(pos + current.nodeSize + 1).run()
      } else editor.commands.setTextSelection(pos + current.nodeSize + 1)
    }
  })

  dom.append(frame, caption)

  /** the caption's text and number as last set by TeX's line breaking */
  let capKey = ''
  let capNum: number | null = null
  const syncCaption = (num: number | null) => {
    capNum = num
    const text = String(current.attrs.caption ?? '')
    const width = capText.clientWidth
    const key = `${num}|${text}|${width}|${getComputedStyle(capText).fontSize}`
    if (key === capKey) return
    capText.classList.remove('tex-par', 'one-line')
    capText.textContent = text ? `Figure ${num ?? '?'}: ${text}` : ''
    if (!text || !width) {
      capKey = key
      return
    }
    // not kept while fonts are loading: the breaks are found again at the next layout
    if (texJustify(capText)) {
      capKey = key
      capText.classList.toggle('one-line', !capText.querySelector('.tex-br'))
    }
  }
  ;(dom as FigureDom)._figSync = syncCaption

  /** the image's size: a fraction of \linewidth, or graphicx's keys applied to its natural size */
  const sizeImage = () => {
    const opts = current.attrs.opts as string | null
    if (opts === null || opts === undefined) {
      frame.style.width = `${(current.attrs.width * 100).toFixed(1)}%`
      img.style.height = ''
      sizeLabel.textContent = `${Math.round(current.attrs.width * 100)}%`
      return
    }
    if (!img.naturalWidth || !img.naturalHeight) return
    // pdfTeX sets a bitmap at the resolution it declares, else at \pdfimageresolution (72 dpi)
    const px = 96 / (imageDpi(img.src) ?? 72)
    const L = pageLengths(dom)
    const { w, h } = graphicSize(opts, img.naturalWidth * px, img.naturalHeight * px, L)
    frame.style.width = `${w}px`
    img.style.height = `${h}px`
    sizeLabel.textContent = `${Math.round((w / (L.textwidth || 1)) * 100)}%`
  }
  img.addEventListener('load', sizeImage)

  let rendered: { file: string; url: string } | null = null
  const apply = (n: PMNode) => {
    const file = n.attrs.file as string
    let src = figureSrc(n.attrs)
    if (file && !assetHooks.resolve(file)) {
      if (rendered?.file === file) src = rendered.url
      else {
        const pending = assetHooks.render(file)
        if (pending) {
          dom.classList.add('rendering')
          pending.then((url) => {
            dom.classList.remove('rendering')
            if (!url || current.attrs.file !== file) return
            rendered = { file, url }
            img.src = url
          })
        }
      }
    }
    if (img.getAttribute('src') !== src) img.src = src
    dom.title = n.attrs.file ?? ''
    sizeImage()
    dom.dataset.align = n.attrs.align
    dom.classList.toggle('is-float', !!floatSpec(n.attrs.float))
    const cap = n.attrs.caption ?? ''
    if (capInput.value !== cap) {
      // a change from elsewhere (a shared session) while this caption is edited keeps the caret
      if (document.activeElement === capInput) {
        const at = capInput.selectionStart ?? cap.length
        capInput.value = cap
        capInput.setSelectionRange(Math.min(at, cap.length), Math.min(at, cap.length))
      } else capInput.value = cap
    }
    dom.classList.toggle('has-caption', !!n.attrs.caption)
    syncCaption(capNum)
    for (const [k, b] of Object.entries(alignBtns)) b.classList.toggle('active', k === n.attrs.align)
  }
  apply(node)
  const onAssets = () => apply(current)
  assetEvents.addEventListener('change', onAssets)

  // Corner resize: width is stored as a fraction of the text width (\linewidth).
  handles.forEach((h) => {
    h.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      h.setPointerCapture(e.pointerId)
      const startX = e.clientX
      const startW = frame.getBoundingClientRect().width
      const full = dom.getBoundingClientRect().width
      const dir = h.classList.contains('nw') || h.classList.contains('sw') ? -1 : 1
      const centered = current.attrs.align === 'center' ? 2 : 1
      let frac = Math.max(0.05, Math.min(1, startW / full))
      dom.classList.add('resizing')
      const move = (ev: PointerEvent) => {
        const w = startW + (ev.clientX - startX) * dir * centered
        frac = Math.max(0.05, Math.min(1, w / full))
        frame.style.width = `${(frac * 100).toFixed(1)}%`
        img.style.height = ''
        sizeLabel.textContent = `${Math.round(frac * 100)}%`
      }
      const up = () => {
        h.removeEventListener('pointermove', move)
        h.removeEventListener('pointerup', up)
        dom.classList.remove('resizing')
        // a resized image is written back as width=<fraction>\linewidth
        const pos = getPos()
        if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, width: Math.round(frac * 100) / 100, opts: null }))
      }
      h.addEventListener('pointermove', move)
      h.addEventListener('pointerup', up)
    })
  })

  return {
    dom,
    update(n: PMNode) {
      if (n.type !== current.type) return false
      current = n
      apply(n)
      return true
    },
    selectNode() {
      dom.classList.add('selected')
    },
    deselectNode() {
      dom.classList.remove('selected')
    },
    stopEvent(e: Event) {
      const t = e.target as globalThis.Node
      if (e.type === 'dragstart' && t === img) return false
      return caption.contains(t) || tools.contains(t) || handles.some((h) => h === t)
    },
    ignoreMutation() {
      return true
    },
    destroy() {
      assetEvents.removeEventListener('change', onAssets)
    },
  }
}

export const Figure = Node.create({
  name: 'figure',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      file: { default: '' },
      src: { default: '' },
      name: { default: 'image.png' },
      width: { default: 0.6 },
      align: { default: 'center' },
      caption: { default: '' },
      label: { default: null },
      /** \\includegraphics's options when they are not width=<fraction>\\linewidth ('' for the natural size) */
      opts: { default: null },
      /** the figure environment's placement specifier ('' when it has none), null when not a float */
      float: { default: null },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'figure[data-figure]',
        getAttrs: (el) => {
          const e = el as HTMLElement
          return {
            file: e.dataset.file ?? '',
            src: e.dataset.file ? '' : e.querySelector('img')?.getAttribute('src') ?? '',
            width: parseFloat(e.dataset.width ?? '0.6'),
            align: e.dataset.align ?? 'center',
            caption: e.querySelector('figcaption')?.textContent ?? '',
            float: e.dataset.float ?? null,
            opts: e.dataset.opts ?? null,
          }
        },
      },
      { tag: 'img[src]', getAttrs: (el) => ({ src: (el as HTMLElement).getAttribute('src') }) },
    ]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'figure',
      mergeAttributes(HTMLAttributes, { 'data-figure': '', 'data-file': node.attrs.file, 'data-width': node.attrs.width, 'data-align': node.attrs.align, 'data-float': node.attrs.float, 'data-opts': node.attrs.opts }),
      ['img', { src: figureSrc(node.attrs) }],
      ['figcaption', node.attrs.caption],
    ]
  },
  addNodeView() {
    return makeFigureView as any
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('figureFiles'),
        view: () => {
          const busy = new Set<string>()
          return {
            update(view) {
              // images that are not project files yet (pasted from a web page, old documents) move into the project
              view.state.doc.descendants((node) => {
                if (node.type.name !== 'figure' || node.attrs.file || !node.attrs.src || busy.has(node.attrs.src)) return
                const src = node.attrs.src as string
                busy.add(src)
                assetHooks.adopt(src, node.attrs.name || 'image').then((path) => {
                  if (!path) return
                  let tr = view.state.tr
                  view.state.doc.descendants((n, pos) => {
                    if (n.type.name === 'figure' && n.attrs.src === src && !n.attrs.file) tr = tr.setNodeMarkup(pos, undefined, { ...n.attrs, file: path, src: '', name: path.split('/').pop() })
                  })
                  if (tr.docChanged) view.dispatch(tr.setMeta('addToHistory', false))
                })
              })
            },
          }
        },
        props: {
          handleDrop(view, event, _slice, moved) {
            if (moved) return false
            const assetPath = event.dataTransfer?.getData('application/x-vlx-asset')
            if (assetPath) {
              event.preventDefault()
              const coords = view.posAtCoords({ left: event.clientX, top: event.clientY })
              insertFigureFiles(view, [assetPath], coords?.pos)
              return true
            }
            const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'))
            if (!files.length) return false
            event.preventDefault()
            const coords = view.posAtCoords({ left: event.clientX, top: event.clientY })
            insertImageFiles(view, files, coords?.pos)
            return true
          },
          handlePaste(view, event) {
            const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
            if (!files.length) return false
            event.preventDefault()
            insertImageFiles(view, files)
            return true
          },
        },
      }),
    ]
  },
})
