import { get, set, del } from 'idb-keyval'
import type { JSONContent } from '@tiptap/core'
import type { DocSettings } from './latex-export'

/** Documents live in this browser's IndexedDB; nothing is sent anywhere. */

export interface DocMeta {
  id: string
  name: string
  updated: number
}

export interface StoredDoc extends DocMeta {
  content: JSONContent
  settings: DocSettings
}

const INDEX = 'vlx:index'
const LAST = 'vlx:last'
const docKey = (id: string) => `vlx:doc:${id}`

export async function listDocs(): Promise<DocMeta[]> {
  const idx = ((await get(INDEX)) as DocMeta[] | undefined) ?? []
  return idx.sort((a, b) => b.updated - a.updated)
}

export async function loadDoc(id: string): Promise<StoredDoc | undefined> {
  return (await get(docKey(id))) as StoredDoc | undefined
}

export async function saveDoc(doc: StoredDoc): Promise<void> {
  await set(docKey(doc.id), doc)
  const idx = ((await get(INDEX)) as DocMeta[] | undefined) ?? []
  const meta = { id: doc.id, name: doc.name, updated: doc.updated }
  const i = idx.findIndex((d) => d.id === doc.id)
  if (i >= 0) idx[i] = meta
  else idx.push(meta)
  await set(INDEX, idx)
  await set(LAST, doc.id)
}

export async function deleteDoc(id: string): Promise<void> {
  await del(docKey(id))
  const idx = ((await get(INDEX)) as DocMeta[] | undefined) ?? []
  await set(INDEX, idx.filter((d) => d.id !== id))
}

export async function lastDocId(): Promise<string | undefined> {
  return (await get(LAST)) as string | undefined
}

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}
