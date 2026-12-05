import { get, set, del, getMany } from 'idb-keyval'
import type { JSONContent } from '@tiptap/core'
import { DEFAULT_SETTINGS, type DocSettings } from './latex-export'
import { newProject, walkTex, uniquePath, MIME, type Project, type AssetData } from './project'

/**
 * Projects and folders live in this browser's IndexedDB; nothing is sent
 * anywhere. Asset bytes are stored apart from the project so that saving a
 * keystroke never rewrites images.
 */

export interface ProjectMeta {
  id: string
  name: string
  updated: number
  folderId: string | null
}

export interface Folder {
  id: string
  name: string
  parentId: string | null
}

const INDEX = 'vlx:index'
const FOLDERS = 'vlx:folders'
const LAST = 'vlx:last'
const projKey = (id: string) => `vlx:doc:${id}`
const assetKey = (id: string) => `vlx:assets:${id}`

/**
 * A guest's copy of a shared project lives in memory only: its id starts with this, and nothing under
 * such an id is ever written to this browser's storage (the host's browser holds the project).
 */
export const SHARED_PREFIX = 'shared-'
export const isSharedId = (id: string) => id.startsWith(SHARED_PREFIX)

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

/* --------------------------------------------------------------- migrate */

interface LegacyDoc {
  id: string
  name: string
  updated: number
  folderId?: string | null
  content: JSONContent
  settings: DocSettings
}

/** Documents from the first version were a single page with inline images. */
async function migrate(raw: Project | LegacyDoc): Promise<Project> {
  if ('files' in raw) return { ...raw, folderId: raw.folderId ?? null, dirs: raw.dirs ?? [] }
  const p = newProject(raw.id, raw.name, raw.folderId ?? null, raw.content, { ...DEFAULT_SETTINGS, ...raw.settings })
  p.updated = raw.updated
  const data: AssetData = {}
  walkTex(p, (n) => {
    if (n.type === 'figure' && n.attrs?.src && !n.attrs.file) {
      const src = n.attrs.src as string
      const existing = Object.entries(data).find(([, v]) => v === src)?.[0]
      let path = existing
      if (!path) {
        const mime = /^data:([^;,]+)/.exec(src)?.[1] ?? 'image/png'
        const ext = Object.entries(MIME).find(([, m]) => m === mime)?.[0] ?? 'png'
        const stem = String(n.attrs.name ?? 'image').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-') || 'image'
        path = uniquePath(p, `images/${stem}.${ext}`)
        p.assets[path] = { mime, size: Math.round((src.length * 3) / 4) }
        data[path] = src
      }
      n.attrs = { ...n.attrs, file: path, src: undefined }
    }
  })
  await set(assetKey(p.id), data)
  await set(projKey(p.id), p)
  return p
}

/* -------------------------------------------------------------- projects */

export async function listProjects(): Promise<ProjectMeta[]> {
  const idx = ((await get(INDEX)) as ProjectMeta[] | undefined) ?? []
  return idx.map((d) => ({ ...d, folderId: d.folderId ?? null })).sort((a, b) => b.updated - a.updated)
}

async function writeIndex(fn: (idx: ProjectMeta[]) => ProjectMeta[]) {
  const idx = ((await get(INDEX)) as ProjectMeta[] | undefined) ?? []
  await set(INDEX, fn(idx))
}

export async function loadProject(id: string): Promise<Project | undefined> {
  const raw = (await get(projKey(id))) as Project | LegacyDoc | undefined
  return raw && migrate(raw)
}

export async function loadAssets(id: string): Promise<AssetData> {
  return ((await get(assetKey(id))) as AssetData | undefined) ?? {}
}

/** Every project, without asset bytes (for search and bulk export). */
export async function loadAllProjects(): Promise<Project[]> {
  const idx = await listProjects()
  const raws = (await getMany(idx.map((d) => projKey(d.id)))) as (Project | LegacyDoc | undefined)[]
  const out: Project[] = []
  for (const r of raws) if (r) out.push(await migrate(r))
  return out
}

export async function saveProject(p: Project, data?: AssetData): Promise<void> {
  if (isSharedId(p.id)) return
  await set(projKey(p.id), p)
  if (data) await set(assetKey(p.id), data)
  const meta: ProjectMeta = { id: p.id, name: p.name, updated: p.updated, folderId: p.folderId ?? null }
  await writeIndex((idx) => {
    const i = idx.findIndex((d) => d.id === p.id)
    if (i >= 0) idx[i] = meta
    else idx.push(meta)
    return idx
  })
}

export async function saveAssets(id: string, data: AssetData) {
  if (isSharedId(id)) return
  await set(assetKey(id), data)
}

export async function setLast(id: string) {
  if (isSharedId(id)) return
  await set(LAST, id)
}

/** Changes a project's name and/or folder without touching its content. */
export async function updateProjectMeta(id: string, patch: Partial<Pick<ProjectMeta, 'name' | 'folderId'>>) {
  if (isSharedId(id)) return
  const p = await loadProject(id)
  if (!p) return
  await set(projKey(id), { ...p, ...patch })
  await writeIndex((idx) => idx.map((d) => (d.id === id ? { ...d, ...patch } : d)))
}

export async function deleteProject(id: string): Promise<void> {
  await del(projKey(id))
  await del(assetKey(id))
  await writeIndex((idx) => idx.filter((d) => d.id !== id))
}

export async function duplicateProject(id: string, name?: string): Promise<Project | undefined> {
  const p = await loadProject(id)
  if (!p) return
  const copy: Project = structuredClone({ ...p, id: newId(), name: name ?? `${p.name} (copy)`, updated: Date.now() })
  await saveProject(copy, await loadAssets(id))
  return copy
}

export async function lastProjectId(): Promise<string | undefined> {
  return (await get(LAST)) as string | undefined
}

/* --------------------------------------------------------------- folders */

export async function listFolders(): Promise<Folder[]> {
  return ((await get(FOLDERS)) as Folder[] | undefined) ?? []
}

async function writeFolders(fn: (f: Folder[]) => Folder[]) {
  await set(FOLDERS, fn(await listFolders()))
}

export async function createFolder(name: string, parentId: string | null): Promise<Folder> {
  const f: Folder = { id: newId(), name, parentId }
  await writeFolders((all) => [...all, f])
  return f
}

export async function updateFolder(id: string, patch: Partial<Pick<Folder, 'name' | 'parentId'>>) {
  await writeFolders((all) => all.map((f) => (f.id === id ? { ...f, ...patch } : f)))
}

/** All folder ids in the subtree rooted at `id` (inclusive). */
export function subtree(folders: Folder[], id: string): Set<string> {
  const out = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) {
      if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id)
        grew = true
      }
    }
  }
  return out
}

/** Deletes a folder together with every subfolder and project inside it. */
export async function deleteFolder(id: string): Promise<void> {
  const folders = await listFolders()
  const ids = subtree(folders, id)
  const inside = (await listProjects()).filter((d) => d.folderId && ids.has(d.folderId))
  for (const d of inside) {
    await del(projKey(d.id))
    await del(assetKey(d.id))
  }
  await writeIndex((idx) => idx.filter((d) => !(d.folderId && ids.has(d.folderId))))
  await writeFolders((all) => all.filter((f) => !ids.has(f.id)))
}

export function folderChain(folders: Folder[], id: string | null): Folder[] {
  const out: Folder[] = []
  const seen = new Set<string>()
  let cur = id ? folders.find((f) => f.id === id) : undefined
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    out.unshift(cur)
    cur = cur.parentId ? folders.find((f) => f.id === cur!.parentId) : undefined
  }
  return out
}

/** Finds (or creates) the library folder at a path of names. */
export async function ensureFolderPath(path: string[], parentId: string | null = null): Promise<string | null> {
  let parent = parentId
  for (const name of path) {
    if (!name) continue
    const folders = await listFolders()
    const hit = folders.find((f) => f.parentId === parent && f.name === name)
    parent = hit ? hit.id : (await createFolder(name, parent)).id
  }
  return parent
}
