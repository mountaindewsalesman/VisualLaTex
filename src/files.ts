import { unzipSync, strFromU8 } from 'fflate'
import { showMenu, inlineRename, type MenuEntry } from './menu'
import { fromLatex } from './latex-import'
import { dataUrlToBytes } from './latex-export'
import {
  allDirs, allPaths, basename, dirname, extname, joinPath, normPath, uniquePath, movePath, deletePath,
  emptyDoc, texFileSource, isImagePath, isGraphicPath, bytesToDataUrl, MIME, TEXT_EXTS, IMAGE_EXTS,
  type Project, type AssetData,
} from './project'

export interface FilesApp {
  project(): Project | null
  assets(): AssetData
  active(): string
  open(path: string): void
  /** persist the project (and assets when they changed) and refresh views */
  commit(opts?: { assets?: boolean }): void
  insertFigure(path: string): void
  insertInclude(path: string): void
  toast(msg: string): void
  download(name: string, data: BlobPart, type: string): void
  /** a viewer of a shared project: files can be opened, not changed */
  readOnly?(): boolean
}

const FOLDER_SVG = '<svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"/></svg>'

function badge(path: string): string {
  const e = extname(path)
  if (e === 'tex') return 'TEX'
  if (IMAGE_EXTS.includes(e)) return 'IMG'
  if (e === 'pdf') return 'PDF'
  if (e === 'bib') return 'BIB'
  return (e || 'FILE').slice(0, 4).toUpperCase()
}

/** Resolvers for parsing a .tex file that joins this project. */
export function projectResolvers(p: Project, fromDir = '') {
  const assets = Object.keys(p.assets)
  return {
    resolveImage: (name: string) => {
      for (const base of [joinPath(fromDir, name), normPath(name)]) {
        if (base in p.assets) return base
        for (const e of [...IMAGE_EXTS, 'pdf', 'eps']) if (`${base}.${e}` in p.assets) return `${base}.${e}`
      }
      const b = basename(name).replace(/\.[^.]+$/, '').toLowerCase()
      return assets.find((a) => basename(a).replace(/\.[^.]+$/, '').toLowerCase() === b) ?? null
    },
    resolveInput: (name: string) => {
      const n = normPath(name)
      return n in p.files || /\.[a-z]+$/i.test(n) ? n : `${n}.tex`
    },
  }
}

/** Adds raw files (from an upload, a drop or a zip) into folder `dir` of the project. */
export function addRawFiles(p: Project, data: AssetData, dir: string, files: Record<string, Uint8Array>): string[] {
  const added: string[] = []
  const entries = Object.entries(files).filter(([n]) => !n.endsWith('/') && !/(^|\/)(__MACOSX|\.DS_Store)/.test(n))
  // assets first so .tex files can resolve their images
  entries.sort(([a], [b]) => Number(extname(a) === 'tex') - Number(extname(b) === 'tex'))
  for (const [name, bytes] of entries) {
    const path = uniquePath(p, joinPath(dir, name))
    const e = extname(path)
    if (e === 'tex') {
      const r = fromLatex(strFromU8(bytes), projectResolvers(p, dirname(path)))
      p.files[path] = { kind: 'tex', content: r.doc }
    } else if (TEXT_EXTS.includes(e)) {
      p.files[path] = { kind: 'text', text: strFromU8(bytes) }
    } else {
      const mime = MIME[e] ?? 'application/octet-stream'
      p.assets[path] = { mime, size: bytes.length }
      data[path] = bytesToDataUrl(bytes, mime)
    }
    added.push(path)
  }
  return added
}

export async function readDroppedFiles(list: File[]): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {}
  for (const f of list) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    if (extname(f.name) === 'zip') {
      // a zip dropped into a project is unpacked into a folder of the same name
      const stem = f.name.replace(/\.zip$/i, '')
      for (const [k, v] of Object.entries(unzipSync(bytes))) out[`${stem}/${k}`] = v
    } else out[(f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name] = bytes
  }
  return out
}

export function createFilePanel(root: HTMLElement, app: FilesApp) {
  const tree = root.querySelector('.file-tree') as HTMLElement
  const upload = root.querySelector('input[type=file]') as HTMLInputElement
  const collapsed = new Set<string>()
  let uploadDir = ''

  const commit = (opts?: { assets?: boolean }) => {
    app.commit(opts)
    render()
  }
  const ro = () => !!app.readOnly?.()

  const newTex = (dir: string) => {
    if (ro()) return
    const p = app.project()!
    const path = uniquePath(p, joinPath(dir, 'untitled.tex'))
    p.files[path] = { kind: 'tex', content: emptyDoc() }
    collapsed.delete(dir)
    commit()
    app.open(path)
    rename(path)
  }
  const newFolder = (dir: string) => {
    if (ro()) return
    const p = app.project()!
    const path = uniquePath(p, joinPath(dir, 'folder'))
    p.dirs.push(path)
    collapsed.delete(dir)
    commit()
    rename(path)
  }
  const pickUpload = (dir: string) => {
    if (ro()) return
    uploadDir = dir
    upload.click()
  }
  upload.addEventListener('change', async () => {
    const files = Array.from(upload.files ?? [])
    upload.value = ''
    if (files.length) await addFiles(uploadDir, files)
  })

  async function addFiles(dir: string, files: File[]) {
    const p = app.project()
    if (!p || ro()) return
    const added = addRawFiles(p, app.assets(), dir, await readDroppedFiles(files))
    collapsed.delete(dir)
    commit({ assets: true })
    app.toast(`Added ${added.length} file${added.length === 1 ? '' : 's'}${dir ? ` to ${dir}` : ''}`)
  }

  const rename = (path: string) => {
    if (ro()) return
    requestAnimationFrame(() => {
      const label = tree.querySelector(`[data-path="${CSS.escape(path)}"] .tree-name`) as HTMLElement | null
      if (!label) return
      inlineRename(label, basename(path)).then((name) => {
        if (!name) return
        name = name.replace(/(\.[a-z0-9]+)\1$/i, '$1') // "a.tex" typed over the stem
        if (name.includes('/')) return app.toast('Use a name without “/” (drag the file to move it)')
        move(path, joinPath(dirname(path), name))
      })
    })
  }

  const move = (from: string, to: string) => {
    if (ro()) return
    const p = app.project()!
    if (to === from) return
    if (to.startsWith(from + '/')) return app.toast('A folder cannot go inside itself')
    if (allPaths(p).includes(to) || allDirs(p).includes(to)) return app.toast(`“${to}” already exists`)
    const wasActive = app.active() === from || app.active().startsWith(from + '/')
    const newActive = wasActive ? to + app.active().slice(from.length) : null
    movePath(p, from, to, app.assets())
    commit({ assets: true })
    if (newActive) app.open(newActive)
  }

  const duplicate = (path: string) => {
    if (ro()) return
    const p = app.project()!
    const copy = uniquePath(p, path)
    if (path in p.files) p.files[copy] = structuredClone(p.files[path])
    else {
      p.assets[copy] = { ...p.assets[path] }
      app.assets()[copy] = app.assets()[path]
    }
    commit({ assets: true })
    rename(copy)
  }

  const remove = (path: string, isDir: boolean) => {
    if (ro()) return
    const p = app.project()!
    if (path === p.main || (isDir && p.main.startsWith(path + '/'))) return app.toast('That holds the main file. Set another main file first.')
    const inside = isDir ? allPaths(p).filter((x) => x.startsWith(path + '/')).length : 0
    if (!confirm(isDir ? `Delete folder “${path}”${inside ? ` and its ${inside} file(s)` : ''}?` : `Delete “${path}”?`)) return
    const activeGone = app.active() === path || app.active().startsWith(path + '/')
    deletePath(p, path, app.assets())
    commit({ assets: true })
    if (activeGone) app.open(p.main)
  }

  const downloadFile = (path: string) => {
    const p = app.project()!
    const f = p.files[path]
    if (f?.kind === 'tex') app.download(basename(path), texFileSource(p, path).tex, 'application/x-tex')
    else if (f?.kind === 'text') app.download(basename(path), f.text, 'text/plain')
    else if (app.assets()[path]) app.download(basename(path), dataUrlToBytes(app.assets()[path]) as BlobPart, p.assets[path].mime)
  }

  const menuFor = (path: string, kind: 'dir' | 'tex' | 'text' | 'asset'): MenuEntry[] => {
    const p = app.project()!
    if (ro()) return kind === 'dir' ? [] : [{ label: kind === 'asset' ? 'Preview' : 'Open', action: () => app.open(path) }, { label: 'Download', action: () => downloadFile(path) }]
    if (kind === 'dir')
      return [
        { label: 'New .tex file here', action: () => newTex(path) },
        { label: 'New folder here', action: () => newFolder(path) },
        { label: 'Upload files here…', action: () => pickUpload(path) },
        'sep',
        { label: 'Rename', action: () => rename(path) },
        { label: 'Delete', danger: true, action: () => remove(path, true) },
      ]
    const common: MenuEntry[] = [
      { label: 'Rename', action: () => rename(path) },
      { label: 'Duplicate', action: () => duplicate(path) },
      { label: 'Download', action: () => downloadFile(path) },
      'sep',
      { label: 'Delete', danger: true, disabled: path === p.main, action: () => remove(path, false) },
    ]
    if (kind === 'tex')
      return [
        { label: 'Open', action: () => app.open(path) },
        { label: 'Set as main file', disabled: path === p.main, action: () => ((p.main = path), commit()) },
        { label: `Insert \\input into ${basename(app.active())}`, disabled: path === app.active() || path === p.main || !(app.active() in p.files) || p.files[app.active()].kind !== 'tex', action: () => app.insertInclude(path) },
        'sep',
        ...common,
      ]
    if (kind === 'asset')
      return [
        { label: 'Preview', action: () => app.open(path) },
        { label: `Insert into ${basename(app.active())}`, disabled: !isGraphicPath(path) || p.files[app.active()]?.kind !== 'tex', action: () => app.insertFigure(path) },
        'sep',
        ...common,
      ]
    return [{ label: 'Open', action: () => app.open(path) }, 'sep', ...common]
  }

  function render() {
    const p = app.project()
    tree.innerHTML = ''
    if (!p) return
    const dirs = allDirs(p)
    const paths = allPaths(p)
    const childrenOf = (dir: string) => ({
      dirs: dirs.filter((d) => dirname(d) === dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      files: paths.filter((f) => dirname(f) === dir).sort((a, b) => (a === p.main ? -1 : b === p.main ? 1 : a.localeCompare(b, undefined, { numeric: true }))),
    })

    const row = (path: string, depth: number, kind: 'dir' | 'tex' | 'text' | 'asset') => {
      const el = document.createElement('div')
      el.className = `tree-row ${kind}`
      el.dataset.path = path
      el.style.setProperty('--depth', String(depth))
      el.draggable = true
      if (path === app.active()) el.classList.add('active')
      const chev = document.createElement('span')
      chev.className = 'tree-chev'
      if (kind === 'dir') chev.textContent = collapsed.has(path) ? '▸' : '▾'
      const icon = document.createElement('span')
      icon.className = 'tree-icon'
      if (kind === 'dir') icon.innerHTML = FOLDER_SVG
      else {
        icon.textContent = badge(path)
        icon.classList.add('badge', `b-${badge(path).toLowerCase()}`)
      }
      const name = document.createElement('span')
      name.className = 'tree-name'
      name.textContent = basename(path)
      el.append(chev, icon, name)
      if (path === p.main) {
        const m = document.createElement('span')
        m.className = 'tree-tag'
        m.textContent = 'main'
        el.append(m)
      }
      const more = document.createElement('button')
      more.className = 'tree-more'
      more.title = 'More actions'
      more.textContent = '⋯'
      more.addEventListener('click', (e) => {
        e.stopPropagation()
        showMenu(more, menuFor(path, kind))
      })
      el.append(more)
      el.addEventListener('click', () => {
        if (kind === 'dir') {
          if (collapsed.has(path)) collapsed.delete(path)
          else collapsed.add(path)
          render()
        } else app.open(path)
      })
      el.addEventListener('dblclick', (e) => {
        if (kind !== 'dir') return
        e.stopPropagation()
        rename(path)
      })
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        showMenu({ x: e.clientX, y: e.clientY }, menuFor(path, kind))
      })
      el.addEventListener('dragstart', (e) => {
        e.dataTransfer!.setData('application/x-vlx-path', path)
        if (kind === 'asset' && isGraphicPath(path)) e.dataTransfer!.setData('application/x-vlx-asset', path)
        e.dataTransfer!.effectAllowed = 'copyMove'
      })
      if (kind === 'dir') dropTarget(el, path)
      tree.append(el)
    }

    const walk = (dir: string, depth: number) => {
      const c = childrenOf(dir)
      for (const d of c.dirs) {
        row(d, depth, 'dir')
        if (!collapsed.has(d)) walk(d, depth + 1)
      }
      for (const f of c.files) row(f, depth, f in p.files ? p.files[f].kind : 'asset')
    }
    walk('', 0)
  }

  function dropTarget(el: HTMLElement, dir: string) {
    el.addEventListener('dragover', (e) => {
      const t = e.dataTransfer?.types ?? []
      if (!t.includes('application/x-vlx-path') && !t.includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      el.classList.add('drop')
    })
    el.addEventListener('dragleave', () => el.classList.remove('drop'))
    el.addEventListener('drop', async (e) => {
      el.classList.remove('drop')
      const from = e.dataTransfer?.getData('application/x-vlx-path')
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (!from && !files.length) return
      e.preventDefault()
      e.stopPropagation()
      if (from) move(from, joinPath(dir, basename(from)))
      else await addFiles(dir, files)
    })
  }
  dropTarget(tree, '')

  root.querySelector('[data-act=new-tex]')!.addEventListener('click', () => newTex(''))
  root.querySelector('[data-act=new-folder]')!.addEventListener('click', () => newFolder(''))
  root.querySelector('[data-act=upload]')!.addEventListener('click', () => pickUpload(''))

  return { render, addFiles, newTexFile: (path: string) => {
    const p = app.project()!
    if (!(path in p.files)) p.files[path] = { kind: 'tex', content: emptyDoc() }
    commit()
  } }
}

