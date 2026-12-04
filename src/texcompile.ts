/*
 * Compiling with real LaTeX (pdflatex on texlive.net) instead of our own renderer.
 * The service takes text files only, with flat names, the main one called document.tex,
 * and at most 1 MB in all; images are replaced by TeX Live's placeholder image.
 */

export const TEXLIVE_URL = 'https://texlive.net/cgi-bin/latexcgi'
const LIMIT = 1_000_000

export interface CompileForm {
  fields: [string, string][]
  /** images that will show as placeholders */
  placeholders: string[]
  tooLarge: boolean
}

const isText = (b: Uint8Array) => !b.subarray(0, 4096).includes(0)
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const noExt = (p: string) => p.replace(/\.[^./]+$/, '')

export function buildCompileForm(files: Record<string, Uint8Array>, main: string): CompileForm {
  const dec = new TextDecoder()
  const texts: Record<string, string> = {}
  const binaries: string[] = []
  for (const [path, bytes] of Object.entries(files)) {
    if (path.endsWith('/')) continue
    if (isText(bytes)) texts[path] = dec.decode(bytes)
    else binaries.push(path)
  }
  // flat names: a/b.tex -> a-b.tex, the main file -> document.tex
  const rename: Record<string, string> = {}
  const used = new Set(['document.tex'])
  for (const path of Object.keys(texts)) {
    if (path === main) { rename[path] = 'document.tex'; continue }
    let n = path.replace(/[\/\s]/g, '-').replace(/^[.]+/, '_')
    while (used.has(n)) n = '_' + n
    used.add(n)
    rename[path] = n
  }
  const fix = (src: string) => {
    for (const [from, to] of Object.entries(rename)) {
      if (from === to || from === main) continue
      // \input{a/b}, \include{a/b.tex}, \bibliography{refs/x} ...
      src = src.replace(new RegExp(`\\{(\\s*)${reEsc(from)}(\\s*)\\}`, 'g'), `{$1${to}$2}`)
      if (/\.(tex|bib)$/.test(from)) src = src.replace(new RegExp(`\\{(\\s*)${reEsc(noExt(from))}(\\s*)\\}`, 'g'), `{$1${noExt(to)}$2}`)
    }
    // images cannot be sent: show TeX Live's example-image (same size options)
    for (const im of binaries) {
      if (!/\.(png|jpe?g|pdf|eps|gif|svg)$/i.test(im)) continue
      src = src.replace(
        new RegExp(`(\\\\includegraphics\\*?\\s*(?:\\[[^\\]]*\\])?\\s*)\\{\\s*(?:\\./)?(?:${reEsc(im)}|${reEsc(noExt(im))})\\s*\\}`, 'g'),
        '$1{example-image}',
      )
    }
    return src
  }
  const fields: [string, string][] = []
  let size = 0
  for (const [path, text] of Object.entries(texts)) {
    const body = fix(text)
    size += body.length + rename[path].length + 200
    fields.push(['filename[]', rename[path]], ['filecontents[]', body])
  }
  const all = Object.values(texts).join('\n')
  fields.push(['engine', /\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*\b(fontspec|unicode-math)\b/.test(all) ? 'lualatex' : 'pdflatex'])
  fields.push(['return', 'pdfjs'])
  const placeholders = binaries.filter((p) => /\.(png|jpe?g|pdf|eps|gif|svg)$/i.test(p))
  return { fields, placeholders, tooLarge: size > LIMIT }
}

/** posts the project to texlive.net, showing the result in the window or iframe called `target` */
export function submitCompile(form: CompileForm, target: string, ret: 'pdfjs' | 'pdf' = 'pdfjs') {
  const f = document.createElement('form')
  f.method = 'POST'
  f.action = TEXLIVE_URL
  f.enctype = 'multipart/form-data'
  f.target = target
  f.acceptCharset = 'UTF-8'
  for (const [name, value] of form.fields) {
    const t = document.createElement('textarea')
    t.name = name
    t.value = name === 'return' ? ret : value
    f.append(t)
  }
  f.hidden = true
  document.body.append(f)
  f.submit()
  f.remove()
}
