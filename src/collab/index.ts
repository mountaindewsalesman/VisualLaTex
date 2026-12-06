/*
 * Real-time collaboration: the app's side of a shared session.
 *
 * The creator of a session is its host: the project stays in the host's browser (IndexedDB) and the
 * host's tab is the hub every guest connects to. Guests keep nothing: their copy lives in memory and
 * is gone when they leave or the host goes away. See session.ts (network), protocol.ts (messages and
 * the host's rules) and ydoc.ts (the project as a Yjs document).
 */
import * as Y from 'yjs'
import { Awareness, removeAwarenessStates } from 'y-protocols/awareness'
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/core'
import { ySyncPlugin, yCursorPlugin, yUndoPlugin, ySyncPluginKey, undo as yUndo, redo as yRedo, yUndoPluginKey } from 'y-prosemirror'
type CursorUser = { name: string; color: string }
import { ProjectMirror, PUSH_ORIGIN, type PullResult } from './ydoc'
import { HostSession, GuestSession, sha256, type AssetBytes, type HostEvents, type GuestEvents } from './session'
import { joinLink, parseJoin, cleanName, type PeerInfo, type Role, type PolicyState } from './protocol'
import { SHARED_PREFIX, newId } from '../storage'
import { dataUrlToBytes } from '../latex-export'
import { singleProjectZip, safeName } from '../library'
import { bytesToDataUrl, type Project, type AssetData } from '../project'

export { parseJoin }

export interface CollabApp {
  editor: Editor
  project(): Project
  assets(): AssetData
  active(): string
  toast(msg: string): void
  download(name: string, data: BlobPart, type: string): void
  /** pending edits to this browser's storage (the host's) */
  flushSave(): Promise<void>
  /** the document changed (not by this browser): refresh what shows it */
  remoteChanged(r: PullResult): void
  /** a session's project (in memory) becomes the one shown */
  showShared(p: Project, assets: AssetData): void
  /** this browser now owns the project (it was handed the session): keep it as a local project */
  adopt(p: Project, assets: AssetData): Promise<void>
  /** an asset's bytes arrived */
  assetsChanged(): void
  /** the session is over for this browser: back to its own projects */
  backToLocal(was: 'host' | 'guest'): Promise<void>
  /** role, read-only state or participants changed */
  refresh(): void
  /** removes a project from this browser's storage (the old host's copy after handing the session over) */
  forgetLocal(id: string): Promise<void>
}

type Mode = 'off' | 'host' | 'guest'

const NAME_KEY = 'vlx:username'
const isHistory = (p: Plugin) => (p as unknown as { key: string }).key.startsWith('history$')
const readOnlyKey = new PluginKey('collabReadOnly')

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join('') || '?'

export function createCollab(app: CollabApp) {
  const editor = app.editor
  const historyPlugin = editor.state.plugins.find(isHistory)
  let mode: Mode = 'off'
  let ydoc: Y.Doc | null = null
  let awareness: Awareness | null = null
  let mirror: ProjectMirror | null = null
  let host: HostSession | null = null
  let guest: GuestSession | null = null
  let role: Role = 'edit'
  let ended = false
  let myName = ''
  let myColor = ''
  let peers: PeerInfo[] = []
  let bound: Plugin[] = []
  let boundPath = ''
  let boundFrag: Y.XmlFragment | null = null
  const fetching = new Map<string, Promise<void>>()
  const missing = new Map<string, { hash: string; at: number }>()

  /* -------------------------------------------------------------- binding */

  const readOnlyGuard = new Plugin({
    key: readOnlyKey,
    // a viewer (or a guest whose host left) changes nothing; the host's updates still come in
    filterTransaction: (tr) => !isReadOnly() || !tr.docChanged || tr.getMeta(ySyncPluginKey) !== undefined,
  })

  const cursorBuilder = (user: CursorUser) => {
    const el = document.createElement('span')
    el.className = 'collab-caret'
    el.style.setProperty('--c', user.color)
    el.dataset.name = user.name
    return el
  }
  const selectionBuilder = (user: CursorUser) => ({ class: 'collab-sel', style: `background-color: ${user.color}2e` })

  /** True when a relative position (JSON from awareness) points inside `frag`. */
  function inside(rel: unknown, frag: Y.XmlFragment): boolean {
    if (!rel || !mirror) return false
    try {
      const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(rel), mirror.ydoc)
      let t: Y.AbstractType<any> | null = abs ? abs.type : null
      while (t) {
        if (t === frag) return true
        t = (t._item?.parent as Y.AbstractType<any> | undefined) ?? null
      }
    } catch { /* malformed */ }
    return false
  }
  /** Remote cursors are shown only when they are in the file this editor shows. */
  const cursorFilter = (self: number, id: number, aw: any) => {
    if (self === id || !boundFrag || !aw?.cursor) return false
    return inside(aw.cursor.anchor, boundFrag) && inside(aw.cursor.head, boundFrag)
  }

  function unbind() {
    if (!bound.length && editor.state.plugins.some(isHistory)) return
    const ours = new Set(bound)
    editor.registerPlugin(readOnlyGuard, (_p, ps) => {
      const rest = ps.filter((x) => !ours.has(x) && x !== readOnlyGuard)
      return historyPlugin && !rest.some(isHistory) ? [...rest, historyPlugin] : rest
    })
    bound = []
    boundPath = ''
    boundFrag = null
  }

  /** Shows a .tex file of the session in the editor, bound to its shared fragment. */
  function bindFile(path: string): boolean {
    if (!mirror || !awareness) return false
    const frag = mirror.fragment(path)
    if (!frag) return false
    if (boundPath === path && boundFrag === frag && bound.length) return true
    const old = new Set(bound)
    awareness.setLocalStateField('cursor', null)
    awareness.setLocalStateField('file', path)
    boundFrag = frag
    bound = [ySyncPlugin(frag), yCursorPlugin(awareness, { cursorBuilder, selectionBuilder, awarenessStateFilter: cursorFilter }), yUndoPlugin(), readOnlyGuard]
    editor.registerPlugin(bound[0], (_p, ps) => [...ps.filter((x) => !old.has(x) && !isHistory(x) && x !== readOnlyGuard), ...bound])
    boundPath = path
    boundFrag = frag
    const { state } = editor.view
    editor.view.dispatch(state.tr.setSelection(Selection.atStart(state.doc)).setMeta('addToHistory', false))
    return true
  }

  /** The active file is not a .tex file shown visually: no binding (presence says where we are). */
  function unbindFile(path: string) {
    if (bound.length) {
      const old = new Set(bound)
      bound = [readOnlyGuard]
      editor.registerPlugin(readOnlyGuard, (_p, ps) => [...ps.filter((x) => !old.has(x) && !isHistory(x) && x !== readOnlyGuard), readOnlyGuard])
      boundPath = ''
      boundFrag = null
    }
    awareness?.setLocalStateField('cursor', null)
    awareness?.setLocalStateField('file', path)
  }

  /* ---------------------------------------------------------- read-only */

  function isReadOnly() {
    return mode === 'guest' && (ended || role === 'view')
  }

  function applyReadOnly() {
    const ro = isReadOnly()
    if (editor.isEditable === ro) editor.setEditable(!ro)
    document.body.classList.toggle('collab-readonly', ro)
    document.querySelectorAll<HTMLElement & { readOnly: boolean }>('#editor math-field').forEach((mf) => (mf.readOnly = ro))
    app.refresh()
  }

  /* ---------------------------------------------------------- document */

  let pending: PullResult | null = null
  let pendingTimer = 0
  function watch(m: ProjectMirror) {
    m.onChange((r, origin) => {
      // this browser's own edits: the editor already shows them (and saves them, on the host)
      if (origin === PUSH_ORIGIN || origin === ySyncPluginKey || origin instanceof Y.UndoManager) return
      if (!pending) pending = { meta: false, structure: false, paths: new Set() }
      pending.meta ||= r.meta
      pending.structure ||= r.structure
      r.paths.forEach((p) => pending!.paths.add(p))
      clearTimeout(pendingTimer)
      pendingTimer = window.setTimeout(flushRemote, 30)
    })
  }
  function flushRemote() {
    const r = pending
    pending = null
    if (!r || !mirror) return
    const got = mirror.pull(app.project())
    got.paths.forEach((p) => r.paths.add(p))
    r.meta ||= got.meta
    r.structure ||= got.structure
    app.remoteChanged(r)
  }

  /* ------------------------------------------------------------ assets */

  async function assetBytes(path: string): Promise<AssetBytes | null> {
    const url = app.assets()[path]
    const meta = app.project().assets[path] as { mime: string; hash?: string } | undefined
    if (!url || !meta) return null
    const data = dataUrlToBytes(url)
    return { mime: meta.mime, hash: meta.hash ?? (await sha256(data)), data }
  }

  async function ensureHashes(p: Project, data: AssetData) {
    for (const [path, meta] of Object.entries(p.assets) as [string, { mime: string; size: number; hash?: string }][]) {
      if (!meta.hash && data[path]) meta.hash = await sha256(dataUrlToBytes(data[path]))
    }
  }

  function storeAsset(path: string, a: AssetBytes) {
    const meta = app.project().assets[path] as { hash?: string } | undefined
    if (meta?.hash && meta.hash !== a.hash) return
    app.assets()[path] = bytesToDataUrl(a.data, a.mime)
    app.assetsChanged()
  }

  const hostEvents: HostEvents = {
    peers: () => render(),
    assetUploaded: (path, a) => {
      app.assets()[path] = bytesToDataUrl(a.data, a.mime)
      app.assetsChanged()
    },
    asset: (path) => (path in app.project().assets ? assetBytes(path) : null),
    allAssets: async () => {
      const out: Record<string, AssetBytes> = {}
      for (const path of Object.keys(app.project().assets)) {
        const a = await assetBytes(path)
        if (a) out[path] = a
      }
      return out
    },
    projectName: () => app.project().name,
  }

  /* ------------------------------------------------------------- start */

  function newDoc() {
    ydoc = new Y.Doc()
    awareness = new Awareness(ydoc)
    awareness.on('change', () => renderAvatars())
    mirror = new ProjectMirror(ydoc, editor.schema)
    watch(mirror)
  }

  async function startHosting() {
    const name = await askName({ title: 'Share this project', intro: 'Others join from a link and edit with you, live. The project stays in this browser; guests keep no copy. Your name, as the others will see it:', action: 'Start sharing' })
    if (!name) return
    await app.flushSave()
    const p = app.project()
    await ensureHashes(p, app.assets())
    newDoc()
    ProjectMirror.fill(ydoc!, p, editor.schema)
    mirror!.pull(p)
    host = new HostSession(ydoc!, awareness!, name, hostEvents)
    try {
      await host.start()
    } catch (e) {
      host.stop(null)
      teardown()
      app.toast((e as Error).message)
      return
    }
    myName = name
    myColor = host.policy.hostColor
    mode = 'host'
    role = 'edit'
    ended = false
    bindActive()
    applyReadOnly()
    render()
    openPanel()
  }

  /** the guests connected now, who could take over the session */
  function heirs(): string[] {
    if (mode !== 'host' || !host) return []
    return host.peers().filter((pe) => pe.online && !pe.host && pe.username !== myName).map((pe) => pe.username)
  }

  async function stopHosting() {
    if (mode !== 'host' || !host) return
    const others = heirs()
    if (!others.length) {
      const c = await choose({
        title: 'Stop sharing?',
        html: '<p>The links stop working. The project stays in your library.</p>',
        buttons: [{ label: 'Cancel', value: '' }, { label: 'Stop sharing', value: 'stop', kind: 'primary' }],
      })
      if (c !== 'stop' || !host) return
      host.stop()
      finish('host')
      return
    }
    const opts = others.map((n) => `<option>${esc(n)}</option>`).join('')
    const c = await choose({
      title: 'End the session?',
      html: `<p><strong>Ending the session disconnects everyone else</strong> (${others.length === 1 ? esc(others[0]) : `${others.length} people`}); the project stays in your library.</p>
        <p>Or keep it going for them: make someone else the host. <label class="choose-row">New host <select data-heir>${opts}</select></label></p>
        <p class="choose-warn">Handing over moves the project to their computer and <strong>removes it from this device</strong>: you stay in the session as an editor, but you will not have a copy unless you download one.</p>`,
      buttons: [
        { label: 'Cancel', value: '' },
        { label: 'Download a copy', value: 'zip', keepOpen: true },
        { label: 'Make host…', value: 'heir' },
        { label: 'End for everyone', value: 'stop', kind: 'danger' },
      ],
      onButton: (v) => {
        if (v === 'zip') void downloadCopy()
      },
    })
    if (c === 'stop' && host) {
      host.stop()
      finish('host')
    } else if (c?.startsWith('heir:')) await makeHost(c.slice(5), true)
  }

  /** Back to working alone. */
  function teardown() {
    clearTimeout(pendingTimer)
    pending = null
    unbind()
    awareness?.destroy()
    ydoc?.destroy()
    ydoc = null
    awareness = null
    mirror = null
    host = null
    guest = null
    mode = 'off'
    role = 'edit'
    ended = false
    peers = []
    fetching.clear()
    closePanel()
    hideBanner()
    applyReadOnly()
    render()
  }

  async function finish(was: 'host' | 'guest') {
    if (was === 'host' && mirror) {
      mirror.pull(app.project())
      await app.flushSave()
    }
    guest?.leave()
    teardown()
    await app.backToLocal(was)
  }

  /* -------------------------------------------------------------- guest */

  const guestEvents = (onReject: (m: { message: string; suggestion?: string }) => void): GuestEvents => ({
    welcome: (w) => {
      role = w.role
      myName = w.username
      myColor = w.color
      awareness?.setLocalStateField('user', { name: w.username, color: w.color, role: w.role })
      if (dialog) dialog.status(`Connected to ${w.hostName}. Loading “${w.projectName}”…`)
    },
    synced: () => {
      if (mode === 'guest' && !ended) {
        // after the session moved: the same document, now from the new host
        applyReadOnly()
        render()
        return
      }
      const p = mirror!.toProject(SHARED_PREFIX + guest!.hostPeerId)
      mode = 'guest'
      ended = false
      closeDialog()
      app.showShared(p, {})
      bindActive()
      applyReadOnly()
      render()
      app.toast(role === 'view' ? `You are viewing “${p.name}”` : `You are editing “${p.name}” with others`)
    },
    peers: (ps) => {
      peers = ps
      render()
    },
    role: (r) => {
      role = r
      awareness?.setLocalStateField('user', { name: myName, color: myColor, role: r })
      applyReadOnly()
      render()
      app.toast(r === 'view' ? 'The host made you a viewer: you can no longer edit.' : 'The host made you an editor.')
    },
    ended: (why, kind, reject) => {
      if (kind === 'rejected' && reject && mode !== 'guest') return onReject(reject)
      if (mode !== 'guest') return onReject({ message: why })
      ended = true
      // the others' cursors go with the host
      if (awareness) removeAwarenessStates(awareness, [...awareness.getStates().keys()].filter((c) => c !== ydoc?.clientID), 'local')
      applyReadOnly()
      render()
      showBanner(why)
    },
    transfer: (policy) => becomeHost(policy),
    moving: (hostName) => {
      hideBanner()
      app.toast(`The session moved to ${hostName}’s computer. Reconnecting…`)
    },
    asset: (path, a) => storeAsset(path, a),
  })

  /** Opens the join dialog for a link, connects and shows the shared project. */
  async function join(info: { peerId: string; token: string }): Promise<boolean> {
    let suggestion: string | undefined
    let message = ''
    for (;;) {
      const name = await askName({
        title: 'Join a shared project',
        intro: 'You were invited to a project being edited live. Nothing of it is stored on this device: it is gone when you leave or when the host closes it. Your name, as the others will see it:',
        action: 'Join',
        value: suggestion,
        error: message,
        keepOpen: true,
      })
      if (!name) {
        closeDialog()
        return false
      }
      dialog?.status('Connecting to the host…')
      const result = await new Promise<{ ok: true } | { ok: false; message: string; suggestion?: string }>((resolve) => {
        newDoc()
        const done = (r: { ok: true } | { ok: false; message: string; suggestion?: string }) => resolve(r)
        guest = new GuestSession(ydoc!, awareness!, info.peerId, info.token, name, guestEvents((m) => done({ ok: false, message: m.message, suggestion: m.suggestion })))
        awareness!.setLocalStateField('user', { name, color: '#888888', role: 'view' })
        guest.connect().catch((e: Error) => done({ ok: false, message: e.message }))
        const check = setInterval(() => {
          if (mode === 'guest') {
            clearInterval(check)
            done({ ok: true })
          }
        }, 100)
      })
      if (result.ok) return true
      guest?.leave()
      guest = null
      awareness?.destroy()
      ydoc?.destroy()
      ydoc = null
      awareness = null
      mirror = null
      message = result.message
      suggestion = result.suggestion
    }
  }

  function leave() {
    if (mode !== 'guest') return
    if (!ended && !confirm('Leave the session? Your view of the project is not kept on this device.')) return
    finish('guest')
  }

  /* ----------------------------------------------------------- transfer */

  /** The host handed the session to this browser: keep the project, open a peer, tell the old host. */
  async function becomeHost(policy: PolicyState): Promise<string> {
    if (!ydoc || !awareness || !mirror) throw new Error('No session')
    const p = mirror.toProject(newId())
    const data: AssetData = { ...app.assets() }
    await app.adopt(p, data)
    const g = guest
    host = new HostSession(ydoc, awareness, policy.hostName, hostEvents, policy)
    const id = await host.start()
    myName = policy.hostName
    myColor = host.policy.hostColor
    mode = 'host'
    role = 'edit'
    ended = false
    guest = null
    void g
    hideBanner()
    applyReadOnly()
    render()
    app.toast(`You are the host now. “${p.name}” is saved in your library.`)
    return id
  }

  /** Hands the session to a connected guest; this browser joins it as an editor. */
  async function makeHost(username: string, confirmed = false) {
    if (mode !== 'host' || !host || !ydoc || !awareness || !mirror) return
    if (!confirmed) {
      const c = await choose({
        title: `Make ${username} the host?`,
        html: `<p>${esc(username)} gets the whole project and keeps it on their computer; everyone reconnects to them.</p>
          <p class="choose-warn"><strong>The project is removed from this device.</strong> You stay in the session as an editor, but if ${esc(username)} closes the project, the session ends and you will not have a copy. Download one first if you want to keep it.</p>`,
        buttons: [
          { label: 'Cancel', value: '' },
          { label: 'Download a copy', value: 'zip', keepOpen: true },
          { label: `Make ${username} the host`, value: 'go', kind: 'danger' },
        ],
        onButton: (v) => {
          if (v === 'zip') void downloadCopy()
        },
      })
      if (c !== 'go') return
    }
    await app.flushSave()
    const localName = app.project().name
    const localId = app.project().id
    app.toast(`Handing the session to ${username}…`)
    let r: { peerId: string; ticket: string; hostName: string }
    try {
      r = await host.transferTo(username)
    } catch (e) {
      app.toast((e as Error).message)
      return
    }
    host = null
    const assets = { ...app.assets() }
    const p = mirror.toProject(SHARED_PREFIX + r.peerId)
    guest = new GuestSession(ydoc, awareness, r.peerId, '', myName, guestEvents((m) => showBanner(m.message)), r.ticket)
    mode = 'guest'
    role = 'edit'
    ended = false
    app.showShared(p, assets)
    bindActive()
    applyReadOnly()
    render()
    // the new host has stored the project (transfer-ready): this device keeps no copy, as for any guest
    await app.forgetLocal(localId)
    app.toast(`${r.hostName} is the host now. “${localName}” lives on their computer and was removed from this device.`)
    let lastErr: Error | null = null
    for (let i = 0; i < 6; i++) {
      try {
        await guest.connect()
        return
      } catch (e) {
        lastErr = e as Error
        await new Promise((res) => setTimeout(res, 1500))
      }
    }
    ended = true
    applyReadOnly()
    showBanner(lastErr?.message ?? 'Could not reach the new host.')
  }

  /* ------------------------------------------------------------ public */

  function bindActive() {
    const path = app.active()
    if (!bindFile(path)) unbindFile(path)
  }

  async function fetchAsset(path: string) {
    if (mode !== 'guest' || !guest || ended || app.assets()[path]) return
    const hash = (app.project().assets[path] as { hash?: string } | undefined)?.hash ?? ''
    // a file the host did not have: ask again only once its content is announced (or after a while)
    const miss = missing.get(path)
    if (miss && miss.hash === hash && Date.now() - miss.at < 10_000) return
    if (!fetching.has(path))
      fetching.set(
        path,
        guest.requestAsset(path).then((a) => {
          fetching.delete(path)
          if (!a) missing.set(path, { hash, at: Date.now() })
          else missing.delete(path)
        }),
      )
    return fetching.get(path)
  }

  /* ----------------------------------------------------------------- UI */

  const shareBtn = document.getElementById('share-btn') as HTMLButtonElement
  const avatarsEl = document.getElementById('collab-avatars') as HTMLElement
  const panel = document.createElement('div')
  panel.className = 'menu share-panel'
  panel.id = 'share-panel'
  shareBtn.parentElement!.append(panel)
  shareBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (mode === 'off') void startHosting()
    else if (panel.classList.contains('open')) closePanel()
    else openPanel()
  })
  document.addEventListener('mousedown', (e) => {
    if (!panel.contains(e.target as Node) && e.target !== shareBtn && !shareBtn.contains(e.target as Node)) closePanel()
  })

  function openPanel() {
    document.querySelectorAll('.menu.open').forEach((m) => m.classList.remove('open'))
    panel.classList.add('open')
    render()
  }
  function closePanel() {
    panel.classList.remove('open')
  }

  function link(kind: Role) {
    if (!host) return ''
    return joinLink(location.href, host.peerId, kind === 'edit' ? host.policy.editToken : host.policy.viewToken)
  }

  function render() {
    shareBtn.classList.toggle('primary', mode !== 'off')
    shareBtn.textContent = mode === 'off' ? 'Share' : mode === 'host' ? 'Sharing' : ended ? 'Disconnected' : role === 'view' ? 'Viewing' : 'Shared'
    shareBtn.title = mode === 'off' ? 'Edit this project with others, live' : 'Session: links and participants'
    renderAvatars()
    if (panel.classList.contains('open')) renderPanel()
    app.refresh()
  }

  function renderAvatars() {
    avatarsEl.innerHTML = ''
    if (mode === 'off' || !awareness) return
    const seen = new Set<string>()
    const states = [...awareness.getStates().entries()].sort(([a], [b]) => (a === ydoc?.clientID ? -1 : b === ydoc?.clientID ? 1 : 0))
    for (const [client, st] of states) {
      const u = st.user as { name?: string; color?: string; role?: Role; host?: boolean } | undefined
      if (!u?.name || seen.has(u.name)) continue
      seen.add(u.name)
      const me = client === ydoc?.clientID
      const el = document.createElement('span')
      el.className = 'collab-avatar' + (me ? ' me' : '') + (st.file && st.file !== app.active() ? ' elsewhere' : '')
      el.style.setProperty('--c', u.color ?? '#888')
      el.textContent = initials(u.name)
      el.title = `${u.name}${me ? ' (you)' : ''}${u.host ? ' · host' : ''}${u.role === 'view' ? ' · viewing' : ''}${st.file ? ` · ${st.file}` : ''}`
      avatarsEl.append(el)
    }
  }

  function renderPanel() {
    panel.innerHTML = ''
    const head = (t: string) => {
      const h = document.createElement('div')
      h.className = 'menu-head'
      h.textContent = t
      panel.append(h)
    }
    if (mode === 'host' && host) {
      head('Links')
      for (const kind of ['edit', 'view'] as Role[]) {
        const row = document.createElement('div')
        row.className = 'share-link'
        row.innerHTML = `<label>${kind === 'edit' ? 'Can edit' : 'Can view'}</label><input readonly spellcheck="false" data-link="${kind}" value="${esc(link(kind))}" /><button class="text-btn" data-copy="${kind}">Copy</button><button class="icon-btn" data-regen="${kind}" title="New link: the old one stops working (people already here stay)">↻</button>`
        panel.append(row)
      }
      const note = document.createElement('p')
      note.className = 'share-note'
      note.textContent = 'Anyone with a link can join while this tab is open. The project stays in this browser; guests keep no copy.'
      panel.append(note)
    } else if (mode === 'guest') {
      const p = document.createElement('p')
      p.className = 'share-note'
      p.textContent = ended
        ? 'Disconnected. Nothing of this project is stored on this device.'
        : `You ${role === 'view' ? 'can view' : 'can edit'} this project live. Nothing of it is stored on this device.`
      panel.append(p)
    }
    head('People')
    const list = document.createElement('div')
    list.className = 'share-people'
    const people = mode === 'host' && host ? host.peers() : peers
    for (const pe of people) {
      const row = document.createElement('div')
      row.className = 'share-person' + (pe.online ? '' : ' offline')
      const me = pe.username === myName
      row.innerHTML = `<span class="collab-avatar" style="--c:${esc(pe.color)}">${esc(initials(pe.username))}</span><span class="share-name">${esc(pe.username)}${me ? ' <small>(you)</small>' : ''}${pe.host ? ' <small>host</small>' : ''}${pe.online ? '' : ' <small>left</small>'}</span>`
      if (mode === 'host' && !pe.host) {
        const sel = document.createElement('select')
        sel.dataset.role = pe.username
        sel.innerHTML = '<option value="edit">can edit</option><option value="view">can view</option>'
        sel.value = pe.role
        row.append(sel)
        if (pe.online) {
          const mk = document.createElement('button')
          mk.className = 'text-btn'
          mk.dataset.makeHost = pe.username
          mk.textContent = 'Make host'
          row.append(mk)
        }
        const ban = document.createElement('button')
        ban.className = 'text-btn danger'
        ban.dataset.ban = pe.username
        ban.textContent = 'Ban'
        ban.title = 'Disconnect and refuse this name for the rest of the session'
        row.append(ban)
      } else {
        const r = document.createElement('span')
        r.className = 'muted small'
        r.textContent = pe.host ? 'can edit' : pe.role === 'edit' ? 'can edit' : 'can view'
        row.append(r)
      }
      list.append(row)
    }
    panel.append(list)
    if (mode === 'host' && host && host.policy.banned().length) {
      head('Banned names')
      for (const b of host.policy.banned()) {
        const row = document.createElement('div')
        row.className = 'share-person'
        row.innerHTML = `<span class="share-name">${esc(b)}</span><button class="text-btn" data-unban="${esc(b)}">Unban</button>`
        panel.append(row)
      }
    }
    const foot = document.createElement('div')
    foot.className = 'share-foot'
    if (mode === 'host') foot.innerHTML = '<button class="text-btn" data-stop>End session…</button>'
    else if (mode === 'guest') foot.innerHTML = `<button class="text-btn" data-zip>Download a copy (.zip)</button><button class="text-btn" data-leave>${ended ? 'Close' : 'Leave session'}</button>`
    panel.append(foot)
  }

  panel.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null
    if (!t) return
    const d = t.dataset
    if (d.copy) {
      const v = link(d.copy as Role)
      navigator.clipboard?.writeText(v).then(
        () => app.toast('Link copied'),
        () => app.toast('Copy the link from the box'),
      )
      ;(panel.querySelector(`input[data-link="${d.copy}"]`) as HTMLInputElement | null)?.select()
    } else if (d.regen && host) {
      host.regenerate(d.regen as Role)
      render()
      app.toast(`New ${d.regen === 'edit' ? 'edit' : 'view'} link: the old one no longer works`)
    } else if (d.makeHost) void makeHost(d.makeHost)
    else if (d.ban && host) {
      if (confirm(`Ban ${d.ban}? They are disconnected and cannot join again under this name.`)) host.ban(d.ban)
    } else if (d.unban && host) host.unban(d.unban)
    else if ('stop' in d) void stopHosting()
    else if ('leave' in d) leave()
    else if ('zip' in d) void downloadCopy()
  })
  panel.addEventListener('change', (e) => {
    const s = e.target as HTMLSelectElement
    if (s.dataset.role && host) host.setRole(s.dataset.role, s.value as Role)
  })

  async function downloadCopy() {
    if (mode === 'guest' && guest && !ended) {
      for (const path of Object.keys(app.project().assets)) await fetchAsset(path)
    }
    app.project().name ||= 'Shared project'
    app.download(`${safeName(app.project().name)}.zip`, singleProjectZip(app.project(), app.assets()) as BlobPart, 'application/zip')
  }

  /* --------------------------------------------------------- banner */

  const banner = document.createElement('div')
  banner.className = 'collab-banner'
  banner.hidden = true
  document.body.append(banner)
  function showBanner(msg: string) {
    banner.innerHTML = `<span>${esc(msg)} Nothing of this project was stored on this device.</span><span class="spacer"></span><button class="text-btn" data-zip>Download a copy (.zip)</button><button class="text-btn" data-leave>Close</button>`
    banner.hidden = false
  }
  function hideBanner() {
    banner.hidden = true
  }
  banner.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null
    if (!t) return
    if ('zip' in t.dataset) void downloadCopy()
    else if ('leave' in t.dataset) finish('guest')
  })

  /* --------------------------------------------------------- choice dialog */

  type ChoiceButton = { label: string; value: string; kind?: 'primary' | 'danger'; keepOpen?: boolean }
  /** A small modal with buttons; resolves the chosen value ('' or null: cancelled). A [data-heir] select in
   *  the text turns the 'heir' button's value into 'heir:<name>'. */
  function choose(o: { title: string; html: string; buttons: ChoiceButton[]; onButton?: (v: string) => void }): Promise<string | null> {
    return new Promise((resolve) => {
      const m = document.createElement('div')
      m.className = 'modal'
      m.id = 'choose-modal'
      m.innerHTML = `<div class="modal-card name-card" role="dialog" aria-modal="true"><div class="modal-head"><strong>${esc(o.title)}</strong></div>
        <div class="name-body">${o.html}</div><div class="name-foot"></div></div>`
      const foot = m.querySelector('.name-foot') as HTMLElement
      const done = (v: string | null) => {
        m.remove()
        resolve(v)
      }
      for (const b of o.buttons) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'text-btn' + (b.kind ? ` ${b.kind}` : '')
        el.textContent = b.label
        el.addEventListener('click', () => {
          o.onButton?.(b.value)
          if (b.keepOpen) return
          const heir = m.querySelector('[data-heir]') as HTMLSelectElement | null
          done(b.value === 'heir' && heir ? `heir:${heir.value}` : b.value)
        })
        foot.append(el)
      }
      m.addEventListener('keydown', (e) => {
        e.stopPropagation()
        if (e.key === 'Escape') done(null)
      })
      m.addEventListener('mousedown', (e) => {
        if (e.target === m) done(null)
      })
      document.body.append(m)
      ;(foot.querySelector('.primary, .danger') as HTMLElement | null ?? foot.lastElementChild as HTMLElement | null)?.focus()
    })
  }

  /* --------------------------------------------------------- name dialog */

  let dialog: { status(s: string): void; close(): void } | null = null
  function closeDialog() {
    dialog?.close()
    dialog = null
  }

  /** Asks for a name (remembered for next time). Resolves null when cancelled. */
  function askName(o: { title: string; intro: string; action: string; value?: string; error?: string; keepOpen?: boolean }): Promise<string | null> {
    closeDialog()
    return new Promise((resolve) => {
      const m = document.createElement('div')
      m.className = 'modal'
      m.id = 'name-modal'
      m.innerHTML = `<form class="modal-card name-card"><div class="modal-head"><strong>${esc(o.title)}</strong></div>
        <div class="name-body"><p>${esc(o.intro)}</p>
        <input name="username" maxlength="32" autocomplete="nickname" spellcheck="false" placeholder="Your name" />
        <p class="name-error"></p><p class="name-status muted"></p></div>
        <div class="name-foot"><button type="button" class="text-btn" data-cancel>Cancel</button><button type="submit" class="text-btn primary">${esc(o.action)}</button></div></form>`
      document.body.append(m)
      const input = m.querySelector('input')!
      const err = m.querySelector('.name-error') as HTMLElement
      const status = m.querySelector('.name-status') as HTMLElement
      const submit = m.querySelector('[type=submit]') as HTMLButtonElement
      input.value = o.value ?? localStorage.getItem(NAME_KEY) ?? ''
      err.textContent = o.error ?? ''
      setTimeout(() => {
        input.focus()
        input.select()
      })
      let settled = false
      const close = () => m.remove()
      dialog = {
        status: (s) => {
          status.textContent = s
          err.textContent = ''
        },
        close,
      }
      m.querySelector('form')!.addEventListener('submit', (e) => {
        e.preventDefault()
        const name = cleanName(input.value)
        if (!name) {
          err.textContent = 'Type a name (up to 32 characters).'
          return
        }
        localStorage.setItem(NAME_KEY, name)
        settled = true
        if (o.keepOpen) {
          submit.disabled = true
          input.disabled = true
        } else closeDialog()
        resolve(name)
      })
      m.querySelector('[data-cancel]')!.addEventListener('click', () => {
        if (settled) return
        closeDialog()
        resolve(null)
      })
      m.addEventListener('keydown', (e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && !settled) {
          closeDialog()
          resolve(null)
        }
      })
    })
  }

  // closing or reloading the tab while others are connected ends their session: ask first. Browsers show
  // their own "Leave site?" wording; the Share panel's Stop sharing explains and offers a new host.
  window.addEventListener('beforeunload', (e) => {
    if (mode === 'host' && heirs().length) {
      e.preventDefault()
      e.returnValue = ''
    }
  })
  // the host tells its guests when it goes (a closed tab also drops the connections)
  window.addEventListener('pagehide', () => {
    if (mode === 'host') host?.stop('The host closed the project.')
  })

  const api = {
    get mode() {
      return mode
    },
    get role() {
      return role
    },
    get ended() {
      return ended
    },
    /** a session runs (as host or guest) */
    get active() {
      return mode !== 'off'
    },
    get readOnly() {
      return isReadOnly()
    },
    get isGuest() {
      return mode === 'guest'
    },
    join,
    leave,
    /** the editor should show this file (or nothing, for other files) */
    open(path: string) {
      if (mode === 'off') return false
      if (bindFile(path)) return true
      unbindFile(path)
      return false
    },
    /** the app changed the project (files, settings…): write it to the document */
    push(full = false) {
      if (!mirror || isReadOnly()) return
      if (full) mirror.pull(app.project())
      mirror.push(app.project(), full)
    },
    /** brings the project object up to date before the app reads it */
    pull() {
      if (mirror) {
        const r = mirror.pull(app.project())
        if (r.structure || r.meta || r.paths.size) return r
      }
      return null
    },
    setText(path: string, text: string) {
      if (!isReadOnly()) mirror?.setText(path, text)
    },
    undo() {
      return mode !== 'off' && !!yUndoPluginKey.getState(editor.state) && !!yUndo(editor.state)
    },
    redo() {
      return mode !== 'off' && !!yUndoPluginKey.getState(editor.state) && !!yRedo(editor.state)
    },
    canUndo() {
      const um = yUndoPluginKey.getState(editor.state)?.undoManager
      return !!um && um.undoStack.length > 0
    },
    canRedo() {
      const um = yUndoPluginKey.getState(editor.state)?.undoManager
      return !!um && um.redoStack.length > 0
    },
    fetchAsset,
    /** hashes files added to the project (an editor guest also sends them to the host); call before push */
    async prepareAssets() {
      if (mode === 'off' || isReadOnly()) return
      const p = app.project()
      for (const [path, meta] of Object.entries(p.assets) as [string, { mime: string; hash?: string }][]) {
        const url = app.assets()[path]
        if (meta.hash || !url) continue
        const data = dataUrlToBytes(url)
        meta.hash = await sha256(data)
        if (mode === 'guest' && guest) guest.uploadAsset(path, { mime: meta.mime, hash: meta.hash, data })
      }
    },
    /** a new file of this project: hash it (and, from an editor guest, send it to the host) */
    async addAsset(path: string, mime: string, bytes: Uint8Array): Promise<string> {
      const hash = await sha256(bytes)
      if (mode === 'guest' && guest) guest.uploadAsset(path, { mime, hash, data: bytes })
      return hash
    },
    /** leave the session before opening another project; false when the user keeps it */
    async release(): Promise<boolean> {
      if (mode === 'off') return true
      if (mode === 'host') {
        if (!confirm('Opening another project stops sharing this one: everyone else is disconnected. Continue?')) return false
        host?.stop()
        mirror?.pull(app.project())
        await app.flushSave()
        teardown()
        return true
      }
      if (!ended && !confirm('Leave the shared session? Nothing of it is kept on this device.')) return false
      guest?.leave()
      teardown()
      return true
    },
    /** for tests and diagnostics */
    debug: {
      get ydoc() {
        return ydoc
      },
      get host() {
        return host
      },
      get guest() {
        return guest
      },
      get awareness() {
        return awareness
      },
      link,
    },
  }
  return api
}

export type Collab = ReturnType<typeof createCollab>
