/*
 * A small anchored popover with one text input and an optional suggestion list.
 * Replaces window.prompt: it is not modal, sits next to what it edits, and the
 * caller gives focus back to the editor (without scrolling) when it closes.
 */

export interface Suggestion<T = unknown> {
  label: string
  detail?: string
  value: string
  data?: T
}

export interface PopoverOptions {
  anchor: DOMRect | HTMLElement
  value?: string
  placeholder?: string
  /** all candidates; the popover filters them by what is typed */
  suggestions?: () => Suggestion[]
  /** comma-separated values: suggestions apply to the last segment */
  list?: boolean
  /** monospace, wider input (raw LaTeX) */
  wide?: boolean
  /** a short caption above the input */
  title?: string
  /** `picked` is the suggestion the value came from, when it did */
  onSubmit: (value: string, picked?: Suggestion) => void
  onCancel?: () => void
}

let current: { close: (cancel: boolean) => void } | null = null

export function closePopover() {
  current?.close(true)
}

/** fuzzy-ish: every word must occur as a substring; prefix matches rank first. -1: no match */
export function matchScore(text: string, query: string): number {
  const t = text.toLowerCase()
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  let score = 0
  for (const w of words) {
    const i = t.indexOf(w)
    if (i < 0) return -1
    score += i === 0 ? 0 : 1 + i / 100
  }
  return score
}

export function openPopover(opts: PopoverOptions): void {
  current?.close(true)
  const scroller = document.getElementById('scroller')
  const anchorRect = opts.anchor instanceof HTMLElement ? opts.anchor.getBoundingClientRect() : opts.anchor
  const scroll0 = { top: scroller?.scrollTop ?? 0, left: scroller?.scrollLeft ?? 0 }

  const box = document.createElement('div')
  box.className = 'popover' + (opts.wide ? ' wide' : '')
  box.setAttribute('role', 'dialog')
  if (opts.title) {
    const t = document.createElement('div')
    t.className = 'popover-title'
    t.textContent = opts.title
    box.append(t)
  }
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'popover-input'
  input.spellcheck = false
  input.autocomplete = 'off'
  input.value = opts.value ?? ''
  input.placeholder = opts.placeholder ?? ''
  const listEl = document.createElement('div')
  listEl.className = 'popover-list'
  box.append(input, listEl)
  document.body.append(box)

  let all: Suggestion[] | null = null
  let shown: Suggestion[] = []
  let index = 0
  let navigated = false
  let picked: Suggestion | undefined
  let done = false

  const segStart = () => (opts.list ? input.value.lastIndexOf(',') + 1 : 0)
  const query = () => input.value.slice(segStart()).trim()

  const reposition = () => {
    if (done) return
    const dx = (scroller?.scrollLeft ?? 0) - scroll0.left
    const dy = (scroller?.scrollTop ?? 0) - scroll0.top
    const top = anchorRect.top - dy
    const bottom = anchorRect.bottom - dy
    const left = anchorRect.left - dx
    const w = box.offsetWidth
    const h = box.offsetHeight
    const vw = window.innerWidth
    const vh = window.innerHeight
    const spaceBelow = vh - bottom - 8
    const above = h > spaceBelow && top - 8 > spaceBelow
    let y = above ? top - h - 4 : bottom + 4
    y = Math.max(8, Math.min(y, vh - h - 8))
    box.style.left = `${Math.max(8, Math.min(left, vw - w - 8))}px`
    box.style.top = `${y}px`
  }

  const draw = () => {
    listEl.innerHTML = ''
    if (!opts.suggestions) return
    all ??= opts.suggestions()
    const q = query()
    const scored: { s: Suggestion; k: number }[] = []
    for (const s of all) {
      const ks = [matchScore(s.value, q), matchScore(`${s.label} ${s.detail ?? ''}`, q)].filter((x) => x >= 0)
      if (ks.length) scored.push({ s, k: Math.min(...ks) })
    }
    shown = scored.sort((a, b) => a.k - b.k).map((x) => x.s).slice(0, 60)
    if (index >= shown.length) index = 0
    if (!shown.length) {
      const e = document.createElement('div')
      e.className = 'popover-empty'
      e.textContent = all.length === 0 ? 'Nothing to suggest yet; type a name' : 'No match: Enter uses what you typed'
      listEl.append(e)
    }
    shown.forEach((s, i) => {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'popover-item' + (i === index ? ' active' : '')
      const l = document.createElement('span')
      l.className = 'popover-label'
      l.textContent = s.label
      row.append(l)
      if (s.detail) {
        const d = document.createElement('span')
        d.className = 'popover-detail'
        d.textContent = s.detail
        row.append(d)
      }
      row.addEventListener('mousedown', (e) => {
        e.preventDefault()
        pick(s, false)
      })
      listEl.append(row)
    })
    listEl.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
    reposition()
  }

  const setSegment = (s: Suggestion, more: boolean) => {
    const head = opts.list ? input.value.slice(0, segStart()).trim() : ''
    input.value = (head ? head + ' ' : '') + s.value + (more ? ', ' : '')
  }

  /** `submit`: finish with the suggestion (Enter); otherwise (click, Tab) lists continue after a comma */
  const pick = (s: Suggestion, submit: boolean) => {
    picked = s
    if (submit || !opts.list) {
      setSegment(s, false)
      finish()
    } else {
      setSegment(s, true)
      index = 0
      navigated = false
      draw()
      input.focus({ preventScroll: true })
    }
  }

  const finish = () => {
    if (done) return
    const value = input.value.trim().replace(/\s*,\s*$/, '')
    const p = opts.list ? undefined : picked
    close(false)
    opts.onSubmit(value, p && p.value === value ? p : undefined)
  }

  function close(cancel: boolean) {
    if (done) return
    done = true
    if (current === handle) current = null
    document.removeEventListener('mousedown', onDown, true)
    scroller?.removeEventListener('scroll', reposition)
    window.removeEventListener('resize', reposition)
    box.remove()
    if (cancel) opts.onCancel?.()
  }
  const handle = { close }
  current = handle

  const onDown = (e: MouseEvent) => {
    if (!box.contains(e.target as Node)) close(true)
  }
  document.addEventListener('mousedown', onDown, true)
  scroller?.addEventListener('scroll', reposition, { passive: true })
  window.addEventListener('resize', reposition)

  input.addEventListener('input', () => {
    picked = undefined
    index = 0
    navigated = false
    draw()
  })
  input.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      close(true)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!shown.length) return
      e.preventDefault()
      navigated = true
      index = (index + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length
      draw()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const q = query()
      const exact = shown.some((s) => s.value === q)
      // a suggestion wins unless the typed text already is one (or nothing was typed or chosen)
      if (shown.length && (navigated || (q && !exact))) pick(shown[index], true)
      else finish()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      if (shown.length && (navigated || query())) pick(shown[index], false)
    }
  })

  draw()
  reposition()
  input.focus({ preventScroll: true })
  input.select()
}

/** gives the editor focus back without scrolling the page or the view */
export function refocus(view: { focus: () => void }) {
  const sc = document.getElementById('scroller')
  const top = sc?.scrollTop ?? 0
  const left = sc?.scrollLeft ?? 0
  view.focus()
  if (sc && (sc.scrollTop !== top || sc.scrollLeft !== left)) {
    sc.scrollTop = top
    sc.scrollLeft = left
  }
}

/** the caret's rectangle, for anchoring a popover at a document position */
export function caretRect(view: { coordsAtPos: (pos: number) => { left: number; right: number; top: number; bottom: number } }, pos: number): DOMRect {
  return rectOf(view.coordsAtPos(pos))
}

/** a DOMRect for a point range, e.g. the caret from view.coordsAtPos */
export function rectOf(c: { left: number; right: number; top: number; bottom: number }): DOMRect {
  return new DOMRect(c.left, c.top, Math.max(1, c.right - c.left), c.bottom - c.top)
}
