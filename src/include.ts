import { Node, mergeAttributes } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'

/** Hooks the app provides: open a project file, and check that one exists. */
export const includeHooks = {
  open: (_path: string) => {},
  exists: (_path: string) => true,
  outline: (_path: string): string[] => [],
}

/**
 * `\input{file}`: a sub-file of the project, shown as a block you can open.
 * Like LaTeX, the file's content is typeset in place when the project compiles.
 */
export const Include = Node.create({
  name: 'include',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return { file: { default: '' }, cmd: { default: 'input' } }
  },
  parseHTML() {
    return [{ tag: 'div[data-include]', getAttrs: (el) => ({ file: (el as HTMLElement).dataset.file ?? '' }) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-include': '', 'data-file': node.attrs.file }), `\\input{${node.attrs.file}}`]
  },
  addNodeView() {
    return ({ node }) => {
      let current: PMNode = node
      const dom = document.createElement('div')
      dom.className = 'include-block'
      dom.contentEditable = 'false'
      const head = document.createElement('div')
      head.className = 'include-head'
      const cmd = document.createElement('code')
      const open = document.createElement('button')
      open.textContent = 'Open file →'
      open.addEventListener('mousedown', (e) => e.preventDefault())
      open.addEventListener('click', () => includeHooks.open(current.attrs.file))
      head.append(cmd, open)
      const outline = document.createElement('div')
      outline.className = 'include-outline'
      dom.append(head, outline)
      dom.addEventListener('dblclick', () => includeHooks.open(current.attrs.file))
      const render = () => {
        const file = current.attrs.file as string
        cmd.textContent = `\\input{${file.replace(/\.tex$/, '')}}`
        const ok = includeHooks.exists(file)
        dom.classList.toggle('missing', !ok)
        open.textContent = ok ? 'Open file →' : 'Create file →'
        const heads = ok ? includeHooks.outline(file) : []
        outline.textContent = ok ? (heads.length ? heads.join('  ·  ') : 'Sub-file: its content appears here in the compiled document.') : `${file} is not in the project yet.`
      }
      render()
      return {
        dom,
        update(n: PMNode) {
          if (n.type !== current.type) return false
          current = n
          render()
          return true
        },
        selectNode: () => dom.classList.add('selected'),
        deselectNode: () => dom.classList.remove('selected'),
        stopEvent: (e: Event) => open.contains(e.target as globalThis.Node),
        ignoreMutation: () => true,
      }
    }
  },
})
