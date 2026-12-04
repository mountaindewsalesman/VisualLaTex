import { Node, mergeAttributes, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    figure: { insertFigure: (attrs: { src: string; name?: string }, pos?: number) => ReturnType }
  }
}

export function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

export async function insertImageFiles(view: EditorView, files: File[], pos?: number) {
  const images = files.filter((f) => f.type.startsWith('image/'))
  let at = pos
  for (const f of images) {
    const src = await readFileAsDataURL(f)
    const node = view.state.schema.nodes.figure.create({ src, name: f.name })
    const { state } = view
    let insertAt = at ?? state.selection.from
    const $p = state.doc.resolve(Math.min(insertAt, state.doc.content.size))
    // figures are blocks: put them between top-level blocks
    if ($p.depth > 0) insertAt = $p.parentOffset === 0 && $p.depth === 1 ? $p.before(1) : $p.after(1)
    view.dispatch(state.tr.insert(insertAt, node))
    at = insertAt + node.nodeSize
  }
  return images.length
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

  const apply = (n: PMNode) => {
    if (img.getAttribute('src') !== n.attrs.src) img.src = n.attrs.src
    frame.style.width = `${(n.attrs.width * 100).toFixed(1)}%`
    dom.dataset.align = n.attrs.align
    if (document.activeElement !== capInput) capInput.value = n.attrs.caption ?? ''
    fitCaption()
    dom.classList.toggle('has-caption', !!n.attrs.caption)
    sizeLabel.textContent = `${Math.round(n.attrs.width * 100)}%`
    for (const [k, b] of Object.entries(alignBtns)) b.classList.toggle('active', k === n.attrs.align)
  }
  apply(node)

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
      src: { default: '' },
      name: { default: 'image.png' },
      width: { default: 0.6 },
      align: { default: 'center' },
      caption: { default: '' },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'figure[data-figure]',
        getAttrs: (el) => {
          const e = el as HTMLElement
          return {
            src: e.querySelector('img')?.getAttribute('src') ?? '',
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
      mergeAttributes(HTMLAttributes, { 'data-figure': '', 'data-width': node.attrs.width, 'data-align': node.attrs.align }),
      ['img', { src: node.attrs.src }],
      ['figcaption', node.attrs.caption],
    ]
  },
  addNodeView() {
    return makeFigureView as any
  },
  addCommands() {
    return {
      insertFigure:
        (attrs, pos) =>
        ({ state, dispatch }) => {
          const node = this.type.create(attrs)
          const at = pos ?? state.selection.$from.after(Math.max(1, Math.min(1, state.selection.$from.depth)))
          dispatch?.(state.tr.insert(at, node))
          return true
        },
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('figureFiles'),
        props: {
          handleDrop(view, event, _slice, moved) {
            if (moved) return false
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
