/* Zoom of the pages, like a word processor's zoom menu.

   The pages are drawn scaled with a CSS transform inside a box that has the scaled size (the scroll range).
   A transform does not change the layout: lines, page breaks and tables are the same at every zoom, and
   taking it off to measure (the layout code compares getBoundingClientRect sizes with lengths in CSS pixels)
   costs no relayout and leaves the scroll range, so the scroll position, alone. */

let target: HTMLElement | null = null
let box: HTMLElement | null = null
let level = 1
let depth = 0
let ro: ResizeObserver | null = null

/** `el` is drawn zoomed; it is wrapped in a box of its zoomed size */
export function zoomTarget(el: HTMLElement) {
  target = el
  box = document.createElement('div')
  box.id = 'zoom-box'
  el.before(box)
  box.append(el)
  ro = new ResizeObserver(size)
  ro.observe(el)
  apply()
}

export function zoomLevel() {
  return level
}

/** the box takes the zoomed size of the pages (with their margins) */
function size() {
  if (!target || !box) return
  const cs = getComputedStyle(target)
  const mt = parseFloat(cs.marginTop) || 0
  const mb = parseFloat(cs.marginBottom) || 0
  box.style.width = `${target.offsetWidth * level}px`
  box.style.height = `${target.offsetHeight * level + mt + mb}px`
}

/** --dev-px: one device pixel in the CSS pixels of the zoomed pages (math rules are never drawn thinner) */
function setDevPx() {
  document.documentElement.style.setProperty('--dev-px', `${1 / ((window.devicePixelRatio || 1) * level)}px`)
}
if (typeof window !== 'undefined') window.addEventListener('resize', setDevPx)

function apply() {
  setDevPx()
  if (!target) return
  target.style.transform = level === 1 ? '' : `scale(${level})`
  size()
}

export function setZoom(z: number) {
  level = Math.min(4, Math.max(0.25, z))
  apply()
}

/** runs `f` with the pages drawn at 100 %: for code that measures the layout */
export function unzoomed<T>(f: () => T): T {
  if (!target || level === 1) return f()
  if (depth++ === 0) target.style.transform = ''
  try {
    return f()
  } finally {
    if (--depth === 0) target.style.transform = `scale(${level})`
  }
}
