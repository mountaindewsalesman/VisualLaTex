/* Zoom of the pages, like a word processor's zoom menu.

   It is CSS `zoom` on #pages. The layout code (line breaking, pagination, tables, split formulas) measures
   boxes with getBoundingClientRect, which reports zoomed sizes, against lengths in CSS pixels; so each
   layout pass runs with the zoom taken off for its duration. That is within one task, before any paint,
   so nothing flickers, and the layout is the same at every zoom. */

let target: HTMLElement | null = null
let level = 1
let depth = 0

export function zoomTarget(el: HTMLElement) {
  target = el
  apply()
}

export function zoomLevel() {
  return level
}

function apply() {
  if (target) target.style.zoom = level === 1 ? '' : String(level)
  setDevPx()
}

/** --dev-px: one device pixel in the CSS pixels of the zoomed pages (math rules are never drawn thinner) */
function setDevPx() {
  if (typeof document === 'undefined') return
  document.documentElement.style.setProperty('--dev-px', `${1 / ((window.devicePixelRatio || 1) * level)}px`)
}
// the browser's own zoom, or moving the window to another screen, changes the pixel ratio
if (typeof window !== 'undefined') window.addEventListener('resize', setDevPx)
setDevPx()

export function setZoom(z: number) {
  level = Math.min(4, Math.max(0.25, z))
  apply()
}

/** runs `f` with the pages at 100 %: for code that measures the layout */
export function unzoomed<T>(f: () => T): T {
  if (!target || level === 1) return f()
  if (depth++ === 0) target.style.zoom = ''
  try {
    return f()
  } finally {
    if (--depth === 0) apply()
  }
}
