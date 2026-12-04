import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { showMenu, inlineRename, type MenuEntry } from './menu'
import {
  listProjects, listFolders, loadProject, loadAssets, loadAllProjects, saveProject, deleteProject, duplicateProject,
  updateProjectMeta, createFolder, updateFolder, deleteFolder, subtree, folderChain, ensureFolderPath, newId,
  type Folder, type ProjectMeta,
} from './storage'
import { projectToFiles, filesToProject, newProject, bytesToDataUrl, projectText, dirname, basename, type Project, type AssetData } from './project'
import { fromLatex } from './latex-import'

export const VLX_NAME = 'visual-latex.vlx'

export interface LibraryApp {
  currentId(): string
  open(id: string): Promise<void>
  /** called before reading projects so the open one is saved */
  flush(): Promise<void>
  toast(msg: string): void
  download(name: string, data: BlobPart, type: string): void
  /** the open project was deleted */
  currentDeleted(): Promise<void>
}

const FOLDER_SVG = '<svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"/></svg>'
const DOC_SVG = '<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/></svg>'

export const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim() || 'Untitled'

/* ---------------------------------------------------------- zip helpers */

/** Serialised project for a .vlx file; assets inline only when standalone. */
export function projectToVlx(p: Project, data?: AssetData): string {
  return JSON.stringify({ format: 'visual-latex-project', version: 2, project: p, ...(data ? { assets: data } : {}) })
}

/** Files for one or more projects, each in its own folder (plus a .vlx for lossless restore). */
async function libraryZip(projects: Project[], folders: Folder[], root: string | null): Promise<Uint8Array> {
  const out: Record<string, Uint8Array> = {}
  const used = new Set<string>()
  for (const p of projects) {
    const chain = folderChain(folders, p.folderId)
    const start = root ? chain.findIndex((f) => f.id === root) : -1
    const rel = chain.slice(start + 1).map((f) => safeName(f.name))
    let dir = [...rel, safeName(p.name)].join('/')
    for (let i = 2; used.has(dir); i++) dir = [...rel, `${safeName(p.name)} (${i})`].join('/')
    used.add(dir)
    Object.assign(out, projectToFiles(p, await loadAssets(p.id), dir))
    out[`${dir}/${VLX_NAME}`] = strToU8(projectToVlx(p))
  }
  return zipSync(out)
}

export function singleProjectZip(p: Project, data: AssetData): Uint8Array {
  return zipSync({ ...projectToFiles(p, data), [VLX_NAME]: strToU8(projectToVlx(p)) })
}

/**
 * Imports a file into the library: a .tex, a .vlx, a LaTeX project zip
 * (Overleaf-style), or a Visual LaTeX backup zip of many projects.
 * Returns the ids of the projects created.
 */
export async function importIntoLibrary(file: File, folderId: string | null): Promise<string[]> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const stem = file.name.replace(/\.[^.]+$/, '')
  if (ext === 'tex') {
    const r = fromLatex(await file.text())
    const p = newProject(newId(), r.title || stem, folderId, r.doc, r.settings)
    p.preamble = r.preamble
    p.trailer = r.trailer
    await saveProject(p, {})
    return [p.id]
  }
  if (ext === 'vlx' || ext === 'json') {
    const data = JSON.parse(await file.text())
    if (data.format === 'visual-latex-project') {
      const p: Project = { ...data.project, id: newId(), folderId, updated: Date.now() }
      await saveProject(p, data.assets ?? {})
      return [p.id]
    }
    if (data.content) {
      // first-version single document
      const p = newProject(newId(), data.name || stem, folderId, data.content, data.settings)
      await saveProject(p, {})
      return [p.id]
    }
    throw new Error('Not a Visual LaTeX file')
  }
  if (ext === 'zip') {
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()))
    const vlx = Object.keys(entries).filter((k) => basename(k) === VLX_NAME && !k.startsWith('__MACOSX'))
    if (vlx.length) {
      // Visual LaTeX download: restore each project losslessly, recreating folders
      const ids: string[] = []
      for (const k of vlx) {
        const dir = dirname(k)
        const data = JSON.parse(strFromU8(entries[k]))
        const p: Project = { ...data.project, id: newId(), updated: Date.now() }
        const parentDirs = dirname(dir).split('/').filter(Boolean)
        p.folderId = vlx.length > 1 ? await ensureFolderPath(parentDirs, folderId) : folderId
        const assets: AssetData = {}
        for (const [path, meta] of Object.entries(p.assets)) {
          const bytes = entries[dir ? `${dir}/${path}` : path]
          if (bytes) assets[path] = bytesToDataUrl(bytes, meta.mime)
        }
        await saveProject(p, assets)
        ids.push(p.id)
      }
      return ids
    }
    const { project, data } = filesToProject(entries, newId(), stem)
    project.folderId = folderId
    await saveProject(project, data)
    return [project.id]
  }
  throw new Error(`Can't open .${ext} files`)
}

/* ------------------------------------------------------------------- UI */

export function createLibrary(root: HTMLElement, app: LibraryApp) {
  const tree = root.querySelector('#lib-tree') as HTMLElement
  const search = root.querySelector('#lib-search') as HTMLInputElement
  const fileInput = root.querySelector('#lib-file') as HTMLInputElement
  const collapsed = new Set<string>(JSON.parse(localStorage.getItem('vlx:collapsed') ?? '[]'))
  let selectedFolder: string | null = null
  let searchCache: Project[] | null = null

  const saveCollapsed = () => localStorage.setItem('vlx:collapsed', JSON.stringify([...collapsed]))

  async function newProjectIn(folderId: string | null) {
    await app.flush()
    const p = newProject(newId(), 'Untitled project', folderId)
    await saveProject(p, {})
    if (folderId) collapsed.delete(folderId)
    await app.open(p.id)
    await render()
    renameProject(p.id)
  }

  async function newFolderIn(parentId: string | null) {
    const f = await createFolder('New folder', parentId)
    if (parentId) collapsed.delete(parentId)
    selectedFolder = f.id
    await render()
    renameFolder(f.id)
  }

  function renameProject(id: string) {
    const label = tree.querySelector(`[data-project="${id}"] .tree-name`) as HTMLElement | null
    if (!label) return
    inlineRename(label, label.textContent ?? '', false).then(async (name) => {
      if (!name) return
      await app.flush()
      await updateProjectMeta(id, { name })
      if (id === app.currentId()) await app.open(id)
      render()
    })
  }

  function renameFolder(id: string) {
    const label = tree.querySelector(`[data-folder="${id}"] .tree-name`) as HTMLElement | null
    if (!label) return
    inlineRename(label, label.textContent ?? '', false).then(async (name) => {
      if (name) await updateFolder(id, { name })
      render()
    })
  }

  async function moveProject(id: string, folderId: string | null) {
    await app.flush()
    await updateProjectMeta(id, { folderId })
    if (folderId) collapsed.delete(folderId)
    if (id === app.currentId()) await app.open(id)
    render()
  }

  async function moveFolder(id: string, parentId: string | null) {
    const folders = await listFolders()
    if (parentId && subtree(folders, id).has(parentId)) return app.toast('A folder cannot go inside itself')
    await updateFolder(id, { parentId })
    render()
  }

  async function moveTargets(exclude?: string): Promise<{ id: string | null; label: string }[]> {
    const folders = await listFolders()
    const banned = exclude ? subtree(folders, exclude) : new Set<string>()
    const out: { id: string | null; label: string }[] = [{ id: null, label: 'Top level' }]
    const walk = (parent: string | null, depth: number) => {
      for (const f of folders.filter((x) => x.parentId === parent).sort((a, b) => a.name.localeCompare(b.name))) {
        if (banned.has(f.id)) continue
        out.push({ id: f.id, label: `${'   '.repeat(depth)}${f.name}` })
        walk(f.id, depth + 1)
      }
    }
    walk(null, 1)
    return out
  }

  async function downloadProject(id: string) {
    await app.flush()
    const p = await loadProject(id)
    if (!p) return
    app.download(`${safeName(p.name)}.zip`, singleProjectZip(p, await loadAssets(id)) as BlobPart, 'application/zip')
  }

  async function downloadAll(folderId: string | null = null) {
    await app.flush()
    const folders = await listFolders()
    let projects = await loadAllProjects()
    if (folderId) {
      const ids = subtree(folders, folderId)
      projects = projects.filter((p) => p.folderId && ids.has(p.folderId))
    }
    if (!projects.length) return app.toast('Nothing to download yet')
    const name = folderId ? safeName(folders.find((f) => f.id === folderId)?.name ?? 'folder') : `Visual LaTeX library ${new Date().toLocaleDateString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-')}`
    app.download(`${name}.zip`, (await libraryZip(projects, folders, folderId)) as BlobPart, 'application/zip')
    app.toast(`Downloaded ${projects.length} project${projects.length === 1 ? '' : 's'}`)
  }

  async function duplicate(id: string) {
    await app.flush()
    const copy = await duplicateProject(id)
    if (!copy) return
    await app.open(copy.id)
    await render()
    app.toast(`Duplicated as “${copy.name}”`)
  }

  async function removeProject(id: string, name: string) {
    if (!confirm(`Delete “${name}”? This cannot be undone.`)) return
    await deleteProject(id)
    if (id === app.currentId()) await app.currentDeleted()
    render()
  }

  async function removeFolder(f: Folder) {
    const folders = await listFolders()
    const ids = subtree(folders, f.id)
    const n = (await listProjects()).filter((p) => p.folderId && ids.has(p.folderId)).length
    if ((n || ids.size > 1) && !confirm(`Delete folder “${f.name}”${n ? ` and the ${n} project(s) inside it` : ''}? This cannot be undone.`)) return
    const currentInside = (await listProjects()).some((p) => p.id === app.currentId() && p.folderId && ids.has(p.folderId))
    await deleteFolder(f.id)
    if (selectedFolder && ids.has(selectedFolder)) selectedFolder = null
    if (currentInside) await app.currentDeleted()
    render()
  }

  const projectMenu = (m: ProjectMeta): MenuEntry[] => [
    { label: 'Open', action: () => app.open(m.id).then(render) },
    { label: 'Rename', action: () => renameProject(m.id) },
    { label: 'Duplicate', action: () => duplicate(m.id) },
    { label: 'Move to', submenu: () => [] },
    { label: 'Download as .zip', action: () => downloadProject(m.id) },
    'sep',
    { label: 'Delete', danger: true, action: () => removeProject(m.id, m.name) },
  ]
  const folderMenu = (f: Folder): MenuEntry[] => [
    { label: 'New project here', action: () => newProjectIn(f.id) },
    { label: 'New folder here', action: () => newFolderIn(f.id) },
    { label: 'Rename', action: () => renameFolder(f.id) },
    { label: 'Move to', submenu: () => [] },
    { label: 'Download folder as .zip', action: () => downloadAll(f.id) },
    'sep',
    { label: 'Delete', danger: true, action: () => removeFolder(f) },
  ]

  async function openMenu(anchor: HTMLElement | { x: number; y: number }, kind: 'project' | 'folder', item: ProjectMeta | Folder) {
    const entries = kind === 'project' ? projectMenu(item as ProjectMeta) : folderMenu(item as Folder)
    const targets = await moveTargets(kind === 'folder' ? item.id : undefined)
    const cur = kind === 'project' ? (item as ProjectMeta).folderId : (item as Folder).parentId
    for (const e of entries) {
      if (e !== 'sep' && e.label === 'Move to') {
        e.submenu = () =>
          targets.map((t) => ({
            label: t.label + (t.id === cur ? '  ✓' : ''),
            disabled: t.id === cur,
            action: () => (kind === 'project' ? moveProject(item.id, t.id) : moveFolder(item.id, t.id)),
          }))
      }
    }
    showMenu(anchor, entries)
  }

  function dropTarget(el: HTMLElement, folderId: string | null) {
    el.addEventListener('dragover', (e) => {
      const t = e.dataTransfer?.types ?? []
      if (!t.includes('application/x-vlx-project') && !t.includes('application/x-vlx-folder') && !t.includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      el.classList.add('drop')
    })
    el.addEventListener('dragleave', () => el.classList.remove('drop'))
    el.addEventListener('drop', async (e) => {
      el.classList.remove('drop')
      const proj = e.dataTransfer?.getData('application/x-vlx-project')
      const fold = e.dataTransfer?.getData('application/x-vlx-folder')
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (!proj && !fold && !files.length) return
      e.preventDefault()
      e.stopPropagation()
      if (proj) await moveProject(proj, folderId)
      else if (fold && fold !== folderId) await moveFolder(fold, folderId)
      else for (const f of files) await importFile(f, folderId)
    })
  }
  dropTarget(tree, null)

  async function importFile(file: File, folderId: string | null = selectedFolder) {
    try {
      await app.flush()
      const ids = await importIntoLibrary(file, folderId)
      searchCache = null
      if (ids.length) await app.open(ids[0])
      await render()
      if (ids.length === 1) root.dispatchEvent(new Event('opened'))
      app.toast(ids.length > 1 ? `Restored ${ids.length} projects from “${file.name}”` : `Opened “${file.name}”`)
    } catch (err) {
      console.error(err)
      app.toast(`Could not open ${file.name}: ${(err as Error).message}`)
    }
  }

  const rel = (t: number) => {
    const s = (Date.now() - t) / 1000
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)} min ago`
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`
    return new Date(t).toLocaleDateString()
  }

  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

  async function renderSearch(q: string) {
    await app.flush()
    searchCache ??= await loadAllProjects()
    const folders = await listFolders()
    const terms = fold(q).split(/\s+/).filter(Boolean)
    const hits = searchCache
      .map((p) => {
        const text = p.text ?? projectText(p)
        const name = fold(p.name)
        const hay = name + '\n' + fold(text)
        if (!terms.every((t) => hay.includes(t))) return null
        const score = terms.reduce((a, t) => a + (name.includes(t) ? 10 : 0), 0)
        const ft = fold(text)
        const i = ft.indexOf(terms.find((t) => ft.includes(t)) ?? '\u0000')
        const snippet = i >= 0 ? text.slice(Math.max(0, i - 40), i + 80).replace(/\s+/g, ' ').trim() : ''
        return { p, score, snippet }
      })
      .filter((x): x is { p: Project; score: number; snippet: string } => !!x)
      .sort((a, b) => b.score - a.score || b.p.updated - a.p.updated)
    tree.innerHTML = ''
    if (!hits.length) {
      tree.innerHTML = '<p class="lib-empty">No matching projects.</p>'
      return
    }
    for (const { p, snippet } of hits) {
      const el = document.createElement('button')
      el.className = 'search-hit' + (p.id === app.currentId() ? ' active' : '')
      const title = document.createElement('span')
      title.className = 'hit-name'
      title.textContent = p.name
      const path = document.createElement('span')
      path.className = 'hit-path'
      path.textContent = folderChain(folders, p.folderId).map((f) => f.name).join(' / ') || 'Top level'
      el.append(title, path)
      if (snippet) {
        const sn = document.createElement('span')
        sn.className = 'hit-snippet'
        sn.textContent = `…${snippet}…`
        el.append(sn)
      }
      el.addEventListener('click', async () => {
        await app.open(p.id)
        root.dispatchEvent(new Event('opened'))
      })
      tree.append(el)
    }
  }

  async function render() {
    const q = search.value.trim()
    if (q) return renderSearch(q)
    const [projects, folders] = await Promise.all([listProjects(), listFolders()])
    tree.innerHTML = ''
    const counts = new Map<string, number>()
    for (const f of folders) {
      const ids = subtree(folders, f.id)
      counts.set(f.id, projects.filter((p) => p.folderId && ids.has(p.folderId)).length)
    }
    const known = new Set(folders.map((f) => f.id))

    const folderRow = (f: Folder, depth: number) => {
      const el = document.createElement('div')
      el.className = 'tree-row dir' + (selectedFolder === f.id ? ' selected' : '')
      el.dataset.folder = f.id
      el.style.setProperty('--depth', String(depth))
      el.draggable = true
      el.innerHTML = `<span class="tree-chev">${collapsed.has(f.id) ? '▸' : '▾'}</span><span class="tree-icon">${FOLDER_SVG}</span><span class="tree-name"></span><span class="tree-count"></span><button class="tree-more" title="More actions">⋯</button>`
      el.querySelector('.tree-name')!.textContent = f.name
      el.querySelector('.tree-count')!.textContent = String(counts.get(f.id) ?? 0)
      el.addEventListener('click', () => {
        if (selectedFolder === f.id && !collapsed.has(f.id)) collapsed.add(f.id)
        else collapsed.delete(f.id)
        selectedFolder = f.id
        saveCollapsed()
        render()
      })
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        renameFolder(f.id)
      })
      const more = el.querySelector('.tree-more') as HTMLElement
      more.addEventListener('click', (e) => {
        e.stopPropagation()
        openMenu(more, 'folder', f)
      })
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        openMenu({ x: e.clientX, y: e.clientY }, 'folder', f)
      })
      el.addEventListener('dragstart', (e) => e.dataTransfer!.setData('application/x-vlx-folder', f.id))
      dropTarget(el, f.id)
      tree.append(el)
    }

    const projectRow = (m: ProjectMeta, depth: number) => {
      const el = document.createElement('div')
      el.className = 'tree-row doc' + (m.id === app.currentId() ? ' active' : '')
      el.dataset.project = m.id
      el.style.setProperty('--depth', String(depth))
      el.draggable = true
      el.innerHTML = `<span class="tree-chev"></span><span class="tree-icon">${DOC_SVG}</span><span class="tree-name"></span><span class="tree-date"></span><button class="tree-more" title="More actions">⋯</button>`
      el.querySelector('.tree-name')!.textContent = m.name
      el.querySelector('.tree-date')!.textContent = rel(m.updated)
      el.addEventListener('click', async () => {
        await app.open(m.id)
        render()
        root.dispatchEvent(new Event('opened'))
      })
      const more = el.querySelector('.tree-more') as HTMLElement
      more.addEventListener('click', (e) => {
        e.stopPropagation()
        openMenu(more, 'project', m)
      })
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        openMenu({ x: e.clientX, y: e.clientY }, 'project', m)
      })
      el.addEventListener('dragstart', (e) => e.dataTransfer!.setData('application/x-vlx-project', m.id))
      tree.append(el)
    }

    const walk = (parent: string | null, depth: number) => {
      for (const f of folders.filter((x) => x.parentId === parent).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        folderRow(f, depth)
        if (!collapsed.has(f.id)) walk(f.id, depth + 1)
      }
      const inHere = projects.filter((p) => (parent ? p.folderId === parent : !p.folderId || !known.has(p.folderId)))
      inHere.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      for (const p of inHere) projectRow(p, depth)
    }
    walk(null, 0)
  }

  let searchTimer: number | undefined
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer)
    searchTimer = window.setTimeout(render, 120)
  })
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) {
      e.stopPropagation()
      search.value = ''
      render()
    }
    if (e.key === 'Enter') (tree.querySelector('.search-hit') as HTMLElement | null)?.click()
  })
  root.querySelector('#lib-new-project')!.addEventListener('click', () => newProjectIn(selectedFolder))
  root.querySelector('#lib-new-folder')!.addEventListener('click', () => newFolderIn(selectedFolder))
  root.querySelector('#lib-open')!.addEventListener('click', () => fileInput.click())
  root.querySelector('#lib-download-all')!.addEventListener('click', () => downloadAll(null))
  root.querySelector('#lib-top')!.addEventListener('click', () => {
    selectedFolder = null
    render()
  })
  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files ?? [])
    fileInput.value = ''
    for (const f of files) await importFile(f)
  })

  return {
    render,
    importFile,
    invalidate: () => (searchCache = null),
    focusSearch: () => {
      search.focus()
      search.select()
    },
  }
}
