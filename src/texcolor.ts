/**
 * Colours between LaTeX (xcolor) and the editor, in one place.
 *
 * The editor keeps a colour as CSS: `#RRGGBB` for anything it can show exactly, or the LaTeX colour expression itself
 * (a name from \definecolor, `red!50`, dvipsnames…) when only LaTeX knows what it is. xcolor's base colours are stored
 * as their hex value (xcolor's `green` is #00FF00, CSS's is #008000) and written back by name, so a document's
 * `\textcolor{red}` stays `\textcolor{red}` and a colour picked in the editor reads like hand-written LaTeX.
 *
 * Formulas use MathLive's dialect while they are edited: it reads `\textcolor{#1a73e8}{…}` but not the
 * `\textcolor[HTML]{1A73E8}{…}` LaTeX needs (MathLive drops the [model] argument and garbles the formula), so
 * math is converted at the two boundaries: {@link mathColorsToEditor} on import, {@link mathColorsToLatex} on export.
 */

/** xcolor's base colours (always available, no package options needed) */
const XCOLOR_BASE: Record<string, string> = {
  red: 'FF0000',
  green: '00FF00',
  blue: '0000FF',
  cyan: '00FFFF',
  magenta: 'FF00FF',
  yellow: 'FFFF00',
  black: '000000',
  white: 'FFFFFF',
  gray: '808080',
  darkgray: '404040',
  lightgray: 'BFBFBF',
  brown: 'BF8040',
  lime: 'BFFF00',
  olive: '808000',
  orange: 'FF8000',
  pink: 'FFBFBF',
  purple: 'BF0040',
  teal: '008080',
  violet: '800080',
}
const BASE_BY_HEX = new Map(Object.entries(XCOLOR_BASE).map(([k, v]) => [v, k]))

const hex2 = (x: number) =>
  Math.round(Math.max(0, Math.min(255, x)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase()

/** `#RRGGBB` (upper case, no #) of a CSS colour in hex or rgb() notation; null for anything else */
export function cssHex(color: string): string | null {
  const c = color.trim()
  let m = /^#([0-9a-f]{3})$/i.exec(c)
  if (m) return m[1].split('').map((x) => x + x).join('').toUpperCase()
  m = /^#([0-9a-f]{6})$/i.exec(c)
  if (m) return m[1].toUpperCase()
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c)
  if (m) return hex2(+m[1]) + hex2(+m[2]) + hex2(+m[3])
  return null
}

/**
 * The editor's colour for xcolor's `[model]{spec}`: hex when it can be computed, else the expression as written.
 * Returns null for an empty spec.
 */
export function colorFromLatex(model: string | null | undefined, spec: string): string | null {
  const s = spec.trim()
  if (!s) return null
  const nums = () => s.split(',').map((x) => parseFloat(x))
  switch ((model ?? '').trim()) {
    case 'HTML':
      return /^[0-9a-f]{6}$/i.test(s) ? `#${s.toUpperCase()}` : null
    case 'rgb': {
      const [r, g, b] = nums()
      return [r, g, b].every((x) => isFinite(x)) ? `#${hex2(r * 255)}${hex2(g * 255)}${hex2(b * 255)}` : null
    }
    case 'RGB': {
      const [r, g, b] = nums()
      return [r, g, b].every((x) => isFinite(x)) ? `#${hex2(r)}${hex2(g)}${hex2(b)}` : null
    }
    case 'gray': {
      const [g] = nums()
      return isFinite(g) ? `#${hex2(g * 255).repeat(3)}` : null
    }
    case 'cmyk': {
      const [c, m, y, k] = nums()
      if (![c, m, y, k].every((x) => isFinite(x))) return null
      return `#${hex2(255 * (1 - c) * (1 - k))}${hex2(255 * (1 - m) * (1 - k))}${hex2(255 * (1 - y) * (1 - k))}`
    }
    case '':
      return s in XCOLOR_BASE ? `#${XCOLOR_BASE[s]}` : s
    default:
      return null
  }
}

/** `[model]{spec}` (or `{name}`) for xcolor, from the editor's colour; null when there is none */
export function colorToLatex(color: string | null | undefined): string | null {
  if (!color) return null
  const hex = cssHex(color)
  if (hex) {
    const name = BASE_BY_HEX.get(hex)
    return name ? `{${name}}` : `[HTML]{${hex}}`
  }
  // a colour LaTeX knows by name or expression (\definecolor, red!50!black…): as written
  return /^[A-Za-z][\w!.:-]*$/.test(color.trim()) ? `{${color.trim()}}` : null
}

/** colour commands as MathLive and LaTeX write them: the command, its [model] and its colour (two for \fcolorbox) */
const MATH_COLOR_CMD = /\\(textcolor|mathcolor|color|colorbox|fcolorbox)(?![a-zA-Z])\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}(?:\s*\{([^{}]*)\})?/g

/** LaTeX colour commands in a formula as MathLive reads them (`\textcolor{#1A73E8}`) */
export function mathColorsToEditor(latex: string): string {
  if (!latex.includes('color')) return latex
  return latex.replace(MATH_COLOR_CMD, (all, cmd: string, model: string | undefined, spec: string, spec2: string | undefined) => {
    if (model === undefined) return all
    const two = cmd === 'fcolorbox' && spec2 !== undefined
    const a = colorFromLatex(model, spec)
    const b = two ? colorFromLatex(model, spec2!) : null
    if (!a || (two && !b)) return all
    return `\\${cmd}{${a}}${two ? `{${b}}` : spec2 !== undefined ? `{${spec2}}` : ''}`
  })
}

/** MathLive's colour commands (`\textcolor{#1a73e8}{…}`) as LaTeX writes them (`\textcolor[HTML]{1A73E8}{…}`) */
export function mathColorsToLatex(latex: string): string {
  if (!latex.includes('color')) return latex
  return latex.replace(MATH_COLOR_CMD, (all, cmd: string, model: string | undefined, spec: string, spec2: string | undefined) => {
    if (model !== undefined) return all
    const two = cmd === 'fcolorbox' && spec2 !== undefined
    const specs = two ? [spec, spec2!] : [spec]
    const out = specs.map((x) => colorToLatex(colorFromLatex(null, x)))
    if (out.some((x) => !x)) return all
    // \fcolorbox's model applies to both colours
    if (two && out.some((x) => x!.startsWith('[HTML]'))) {
      const hex = specs.map((x) => cssHex(colorFromLatex(null, x) ?? ''))
      if (hex.every(Boolean)) return `\\${cmd}[HTML]{${hex[0]}}{${hex[1]}}`
      return all
    }
    const tail = !two && spec2 !== undefined ? `{${spec2}}` : ''
    // MathLive's \\mathcolor is xcolor's \\textcolor
    return `\\${cmd === 'mathcolor' ? 'textcolor' : cmd}${out.join('')}${tail}`
  })
}
