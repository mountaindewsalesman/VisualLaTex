import { parseLength } from './vspace'

/*
 * The page layout a LaTeX preamble asks for: the geometry package, fullpage, or
 * the class defaults (standard classes centre a 345–390pt text block). Lengths
 * in CSS px at 96 dpi; `footskip` is from the bottom of the text to the
 * baseline of the page number.
 */
export interface Margins {
  top: number
  bottom: number
  left: number
  right: number
  footskip: number
}

const PT = 96 / 72.27
const IN = 96

const stripComments = (s: string) => s.replace(/(^|[^\\])%.*$/gm, '$1')

function options(src: string): Record<string, string> {
  const out: Record<string, string> = {}
  const add = (list: string) => {
    for (const part of list.split(',')) {
      const [k, ...v] = part.split('=')
      if (k.trim()) out[k.trim()] = v.join('=').trim().replace(/^\{|\}$/g, '')
    }
  }
  for (const m of src.matchAll(/\\usepackage\s*\[([^\]]*)\]\s*\{[^}]*\bgeometry\b[^}]*\}/g)) add(m[1])
  for (const m of src.matchAll(/\\(?:geometry|newgeometry)\s*\{([^}]*)\}/g)) add(m[1])
  return out
}

export function marginsFromPreamble(preamble: string, paper: { width: number; height: number }, fontSize: number): Margins | null {
  const src = stripComments(preamble)
  const cls = /\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/.exec(src)
  if (!cls) return null
  const fontPx = fontSize * PT
  const len = (v: string) => parseLength(v, fontPx, paper.height).px
  const footskip = 30 * PT

  const usesGeometry = /\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*\bgeometry\b[^}]*\}/.test(src) || /\\(new)?geometry\s*\{/.test(src)
  if (usesGeometry) {
    const o = options(src)
    const pair = (v: string | undefined) => (v ? v.replace(/[{}]/g, '').split(',').map((x) => x.trim()) : [])
    // geometry's default: the text takes 70% of the paper
    let left = paper.width * 0.15
    let right = left
    let top = paper.height * 0.15
    let bottom = top
    const scale = o.scale ? Number(o.scale) : null
    if (scale) {
      left = right = (paper.width * (1 - scale)) / 2
      top = bottom = (paper.height * (1 - scale)) / 2
    }
    if (o.margin) {
      const [a, b] = pair(o.margin)
      left = right = top = bottom = len(a)
      if (b) top = bottom = len(b)
    }
    if (o.hmargin) {
      const [a, b] = pair(o.hmargin)
      left = len(a)
      right = len(b ?? a)
    }
    if (o.vmargin) {
      const [a, b] = pair(o.vmargin)
      top = len(a)
      bottom = len(b ?? a)
    }
    const width = o.textwidth ?? o.width
    if (width) left = right = (paper.width - len(width)) / 2
    const height = o.textheight ?? o.height
    if (height) top = bottom = (paper.height - len(height)) / 2
    if (o.left ?? o.lmargin ?? o.inner) left = len(o.left ?? o.lmargin ?? o.inner)
    if (o.right ?? o.rmargin ?? o.outer) right = len(o.right ?? o.rmargin ?? o.outer)
    if (o.top ?? o.tmargin) top = len(o.top ?? o.tmargin)
    if (o.bottom ?? o.bmargin) bottom = len(o.bottom ?? o.bmargin)
    if ((o.left || o.lmargin) && !(o.right || o.rmargin) && !o.margin && !o.hmargin && !width) right = left
    if ((o.top || o.tmargin) && !(o.bottom || o.bmargin) && !o.margin && !o.vmargin && !height) bottom = top
    const fs = o.footskip ? len(o.footskip) : footskip
    // includefoot: the page number sits inside the bottom margin's text area
    if ('includefoot' in o || 'includeheadfoot' in o) bottom += fs
    return { top, bottom, left, right, footskip: fs }
  }

  const full = /\\usepackage\s*(\[([^\]]*)\])?\s*\{[^}]*\bfullpage\b[^}]*\}/.exec(src)
  if (full) {
    // fullpage: 1in margins (1.5cm with [cm]); the page number fits inside the bottom margin
    // (measured against pdflatex: the text ends 12pt above the bottom margin, the number sits on it)
    const m = /\bcm\b/.test(full[2] ?? '') ? 1.5 * (96 / 2.54) : IN
    const fs = 12 * PT
    return { top: m, bottom: m + fs, left: m, right: m, footskip: fs }
  }

  // class defaults (size10/11/12.clo and amsart), centred on the paper
  const size = fontSize >= 12 ? 12 : fontSize === 11 ? 11 : 10
  const ams = /^ams(art|proc|book)$/.test(cls[2].trim())
  if (ams) {
    // amsart.cls: \\textwidth 30pc, \\textheight 50.5pc (54.5pc on A4) less \\headheight 8pt and
    // \\headsep 14pt, the whole block centred vertically (\\calclayout)
    const a4 = paper.height > 1060
    const block = (a4 ? 54.5 : 50.5) * 12 * PT
    const tm = Math.max(36 * PT, (paper.height - block) / 2)
    const top = tm + 22 * PT
    const left = Math.max(0.5 * IN, (paper.width - 30 * 12 * PT) / 2)
    return { top, bottom: paper.height - top - (block - 22 * PT), left, right: left, footskip: 12 * PT }
  }
  const textWidth = (ams ? (size === 12 ? 390 : 360) : size === 12 ? 390 : size === 11 ? 360 : 345) * PT
  const baselineskip = { 10: 12, 11: 13.6, 12: 14.5 }[size]
  const topskip = size
  const lines = ams ? Math.floor((50 * 12) / baselineskip) : Math.floor((paper.height / PT - 3.5 * 72.27) / baselineskip)
  const textHeight = (lines * baselineskip + topskip) * PT
  const head = (12 + 25) * PT
  const topMargin = (paper.height - 2 * IN - head - textHeight - footskip) / 2
  const top = IN + topMargin + head
  const left = (paper.width - textWidth) / 2
  return { top, bottom: paper.height - top - textHeight, left, right: left, footskip }
}
