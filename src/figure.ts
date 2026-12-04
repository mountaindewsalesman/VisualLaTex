import { Node, mergeAttributes, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'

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

  const caption = document.createElement('figcaption')
  const capLabel = document.createElement('span')
  capLabel.className = 'cap-label'
  const capInput = document.createElement('input')
  capInput.placeholder = 'Add a caption…'
  capInput.spellcheck = true
  caption.append(capLabel, capInput)
  const fitCaption = () => (capInput.size = Math.max(capInput.value ? 4 : 14, capInput.value.length + 2))
  capInput.addEventListener('input', () => {
    fitCaption()
    setAttr('caption', capInput.value)
  })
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
    frame.style.width = `${(n.attrs.width * 100).toFixed(1)}%`
    dom.dataset.align = n.attrs.align
    if (document.activeElement !== capInput) capInput.value = n.attrs.caption ?? ''
    fitCaption()
    dom.classList.toggle('has-caption', !!n.attrs.caption)
    sizeLabel.textContent = `${Math.round(n.attrs.width * 100)}%`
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
      let frac = current.attrs.width
      dom.classList.add('resizing')
      const move = (ev: PointerEvent) => {
        const w = startW + (ev.clientX - startX) * dir * centered
        frac = Math.max(0.05, Math.min(1, w / full))
        frame.style.width = `${(frac * 100).toFixed(1)}%`
        sizeLabel.textContent = `${Math.round(frac * 100)}%`
      }
      const up = () => {
        h.removeEventListener('pointermove', move)
        h.removeEventListener('pointerup', up)
        dom.classList.remove('resizing')
        setAttr('width', Math.round(frac * 100) / 100)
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
          }
        },
      },
      { tag: 'img[src]', getAttrs: (el) => ({ src: (el as HTMLElement).getAttribute('src') }) },
    ]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'figure',
      mergeAttributes(HTMLAttributes, { 'data-figure': '', 'data-file': node.attrs.file, 'data-width': node.attrs.width, 'data-align': node.attrs.align }),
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
