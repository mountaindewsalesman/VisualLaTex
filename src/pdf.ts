import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { dataUrlToBytes } from './latex-export'

/* PDF rendering with pdf.js, loaded only when a PDF is shown. */

type PdfJs = typeof import('pdfjs-dist')
let lib: Promise<PdfJs> | null = null
function pdfjs(): Promise<PdfJs> {
  lib ??= import('pdfjs-dist').then((m) => {
    m.GlobalWorkerOptions.workerSrc = workerUrl
    return m
  })
  return lib
}

async function open(dataUrl: string) {
  const m = await pdfjs()
  return m.getDocument({ data: dataUrlToBytes(dataUrl) }).promise
}

const imageCache = new Map<string, Promise<string | null>>()

/** First page of a PDF as a PNG data URL (for figures that include a PDF graphic). */
export function pdfFirstPageImage(key: string, dataUrl: string): Promise<string | null> {
  const k = `${key}:${dataUrl.length}`
  if (!imageCache.has(k)) {
    imageCache.set(
      k,
      (async () => {
        try {
          const doc = await open(dataUrl)
          const page = await doc.getPage(1)
          const base = page.getViewport({ scale: 1 })
          const scale = Math.min(4, 1600 / Math.max(base.width, base.height))
          const vp = page.getViewport({ scale })
          const canvas = document.createElement('canvas')
          canvas.width = Math.ceil(vp.width)
          canvas.height = Math.ceil(vp.height)
          await page.render({ canvas, viewport: vp }).promise
          const url = canvas.toDataURL('image/png')
          return url
        } catch (e) {
          console.warn('PDF render failed', e)
          return null
        }
      })(),
    )
  }
  return imageCache.get(k)!
}

/** Renders every page of a PDF into `container`, fitted to its width. */
export async function renderPdfInto(container: HTMLElement, dataUrl: string, isCurrent: () => boolean) {
  container.innerHTML = '<p class="muted">Loading PDF…</p>'
  try {
    const doc = await open(dataUrl)
    if (!isCurrent()) return
    container.innerHTML = ''
    const width = Math.min(900, container.clientWidth - 48 || 800)
    for (let n = 1; n <= doc.numPages && n <= 200; n++) {
      const page = await doc.getPage(n)
      if (!isCurrent()) return
      const base = page.getViewport({ scale: 1 })
      const css = width / base.width
      const vp = page.getViewport({ scale: css * Math.min(2, window.devicePixelRatio || 1) })
      const canvas = document.createElement('canvas')
      canvas.className = 'pdf-page'
      canvas.width = Math.ceil(vp.width)
      canvas.height = Math.ceil(vp.height)
      canvas.style.width = `${Math.round(base.width * css)}px`
      container.append(canvas)
      await page.render({ canvas, viewport: vp }).promise
    }
  } catch (e) {
    container.innerHTML = `<p class="muted">Could not display this PDF (${(e as Error).message}).</p>`
  }
}
