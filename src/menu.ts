export interface MenuItem {
  label: string
  action?: () => void
  danger?: boolean
  disabled?: boolean
  /** shows another menu in place of this one */
  submenu?: () => MenuItem[]
}
export type MenuEntry = MenuItem | 'sep'

let open: HTMLElement | null = null

export function closeMenu() {
  open?.remove()
  open = null
}

/** A floating context menu next to `anchor` (an element or a point). */
export function showMenu(anchor: HTMLElement | { x: number; y: number }, entries: MenuEntry[]) {
  closeMenu()
  const el = document.createElement('div')
  el.className = 'ctx-menu'
  for (const e of entries) {
    if (e === 'sep') {
      el.append(document.createElement('hr'))
      continue
    }
    const b = document.createElement('button')
    b.textContent = e.label + (e.submenu ? '  ›' : '')
    if (e.danger) b.classList.add('danger')
    b.disabled = !!e.disabled
    b.addEventListener('mousedown', (ev) => ev.preventDefault())
    b.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (e.submenu) {
        const r = el.getBoundingClientRect()
        showMenu({ x: r.left, y: r.top }, e.submenu())
      } else {
        closeMenu()
        e.action?.()
      }
    })
    el.append(b)
  }
  document.body.append(el)
  open = el
  const r = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y }
  const w = el.offsetWidth
  const h = el.offsetHeight
  const left = Math.min(Math.max(8, anchor instanceof HTMLElement ? r.right - w : r.left), window.innerWidth - w - 8)
  const top = r.bottom + 4 + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4
  el.style.left = `${left}px`
  el.style.top = `${top}px`
}

if (typeof document !== 'undefined') {
  document.addEventListener('mousedown', (e) => {
    if (open && !open.contains(e.target as Node)) closeMenu()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu()
  })
  window.addEventListener('blur', closeMenu)
}

/** Turns a tree label into an inline text field; resolves with the new value (or null). */
export function inlineRename(label: HTMLElement, value: string, selectStem = true): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.className = 'inline-rename'
    input.value = value
    label.replaceWith(input)
    input.focus()
    const dot = value.lastIndexOf('.')
    input.setSelectionRange(0, selectStem && dot > 0 ? dot : value.length)
    let done = false
    const finish = (v: string | null) => {
      if (done) return
      done = true
      input.replaceWith(label)
      resolve(v && v.trim() && v.trim() !== value ? v.trim() : null)
    }
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') finish(input.value)
      if (e.key === 'Escape') finish(null)
    })
    input.addEventListener('blur', () => finish(input.value))
    input.addEventListener('mousedown', (e) => e.stopPropagation())
    input.addEventListener('click', (e) => e.stopPropagation())
  })
}
