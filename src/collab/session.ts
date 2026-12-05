/*
 * The two ends of a session.
 *
 * HostSession: the hub. It holds the master Y.Doc, accepts guests (HostPolicy decides who and with which
 * role), applies the updates of editors, drops those of viewers, relays everyone's presence and serves
 * the project's files (images…) on request.
 *
 * GuestSession: one connection to the host. Its Y.Doc and awareness live in memory only.
 */
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import type { Peer } from 'peerjs'
import { HostPolicy, PROTOCOL_VERSION, type Msg, type PeerInfo, type PolicyState, type Role } from './protocol'
import { openPeer, connectTo, Link, newPeerId, SignalError } from './transport'

export const REMOTE = 'vlx-remote'

export interface AssetBytes {
  mime: string
  hash: string
  data: Uint8Array
}

export async function sha256(data: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource))
  return [...h].map((x) => x.toString(16).padStart(2, '0')).join('')
}

function syncMessage(write: (e: encoding.Encoder) => void): Uint8Array {
  const e = encoding.createEncoder()
  write(e)
  return encoding.toUint8Array(e)
}

/* ----------------------------------------------------------------- host */

export interface HostEvents {
  /** the participant list changed */
  peers(): void
  /** a guest uploaded a file (an editor inserting an image) */
  assetUploaded(path: string, a: AssetBytes): void
  /** bytes of a project file, to serve to guests */
  asset(path: string): AssetBytes | null | Promise<AssetBytes | null>
  /** every file's bytes, for a new host */
  allAssets(): Promise<Record<string, AssetBytes>>
  projectName(): string
}

export class HostSession {
  policy: HostPolicy
  peer: Peer | null = null
  peerId = ''
  private links = new Map<string, Link>()
  /** connections that passed the handshake */
  private joined = new Set<string>()
  /** updates from viewers (or anyone not allowed) the host refused: for tests and diagnostics */
  dropped = 0
  private stopped = false
  private offDoc: () => void
  private offAwareness: () => void

  constructor(
    readonly ydoc: Y.Doc,
    readonly awareness: awarenessProtocol.Awareness,
    hostName: string,
    readonly events: HostEvents,
    policy?: PolicyState,
  ) {
    this.policy = new HostPolicy(hostName, policy)
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      const msg: Msg = { t: 'sync', data: syncMessage((e) => syncProtocol.writeUpdate(e, update)) }
      for (const id of this.joined) if (this.links.get(id) !== origin) this.links.get(id)?.send(msg)
    }
    ydoc.on('update', onUpdate)
    this.offDoc = () => ydoc.off('update', onUpdate)
    const onAwareness = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changed = [...added, ...updated, ...removed]
      if (!changed.length) return
      const msg: Msg = { t: 'awareness', data: awarenessProtocol.encodeAwarenessUpdate(awareness, changed) }
      for (const id of this.joined) if (this.links.get(id) !== origin) this.links.get(id)?.send(msg)
    }
    awareness.on('update', onAwareness)
    this.offAwareness = () => awareness.off('update', onAwareness)
    this.setLocalUser()
  }

  setLocalUser() {
    this.awareness.setLocalStateField('user', { name: this.policy.hostName, color: this.policy.hostColor, role: 'edit', host: true })
  }

  async start(peerId = newPeerId()): Promise<string> {
    this.peer = await openPeer(peerId)
    this.peerId = this.peer.id
    this.peer.on('connection', (conn) => {
      if (this.stopped) return conn.close()
      // a guest has a few seconds to say hello once the channel is open
      conn.on('open', () => {
        const link = new Link(conn)
        this.links.set(link.id, link)
        const t = setTimeout(() => {
          if (!this.joined.has(link.id)) link.close()
        }, 10_000)
        link.onMessage((m) => this.receive(link, m))
        link.onClose(() => {
          clearTimeout(t)
          this.drop(link.id)
        })
      })
    })
    // keep accepting guests if the signalling connection drops
    this.peer.on('disconnected', () => {
      if (!this.stopped) setTimeout(() => !this.stopped && this.peer && !this.peer.destroyed && this.peer.reconnect(), 2000)
    })
    this.peer.on('error', (e) => console.warn('collab host:', (e as { type?: string }).type ?? e))
    return this.peerId
  }

  private receive(link: Link, m: Msg) {
    if (m.t === 'hello') return this.hello(link, m)
    if (!this.joined.has(link.id)) return
    switch (m.t) {
      case 'sync':
        return this.sync(link, m.data)
      case 'awareness': {
        const clean = this.policy.filterAwareness(link.id, m.data)
        if (clean) awarenessProtocol.applyAwarenessUpdate(this.awareness, clean, link)
        return
      }
      case 'asset-get':
        return void this.serveAsset(link, m.path)
      case 'asset':
        return void this.receiveUpload(link, m)
      default:
        // control messages (roles, bans, transfer) only ever come from the host itself
        return
    }
  }

  private hello(link: Link, m: Extract<Msg, { t: 'hello' }>) {
    if (this.joined.has(link.id)) return
    const r = this.policy.handshake(link.id, m)
    if (!r.ok) {
      link.send({ t: 'reject', reason: r.reason, message: r.message, suggestion: r.suggestion })
      link.close(500)
      return
    }
    if (r.replaced) {
      this.joined.delete(r.replaced)
      this.links.get(r.replaced)?.close()
    }
    const p = r.participant
    this.joined.add(link.id)
    link.send({ t: 'welcome', v: PROTOCOL_VERSION, role: p.role, color: p.color, username: p.username, ticket: p.ticket, hostName: this.policy.hostName, projectName: this.events.projectName() })
    // the host's state vector: the guest answers with what the host lacks, and asks for what it lacks
    link.send({ t: 'sync', data: syncMessage((e) => syncProtocol.writeSyncStep1(e, this.ydoc)) })
    const states = [...this.awareness.getStates().keys()]
    if (states.length) link.send({ t: 'awareness', data: awarenessProtocol.encodeAwarenessUpdate(this.awareness, states) })
    this.announce()
  }

  private sync(link: Link, data: Uint8Array) {
    const d = decoding.createDecoder(data)
    const type = decoding.readVarUint(d)
    if (type === syncProtocol.messageYjsSyncStep1) {
      const sv = decoding.readVarUint8Array(d)
      link.send({ t: 'sync', data: syncMessage((e) => syncProtocol.writeSyncStep2(e, this.ydoc, sv)) })
      return
    }
    if (type !== syncProtocol.messageYjsSyncStep2 && type !== syncProtocol.messageYjsUpdate) return
    const update = decoding.readVarUint8Array(d)
    if (!this.policy.canWrite(link.id)) {
      // a viewer's change (its UI does not make any; this is a modified or misbehaving client)
      if (!isEmptyUpdate(update)) this.dropped++
      return
    }
    try {
      Y.applyUpdate(this.ydoc, update, link)
    } catch (e) {
      this.dropped++
      console.warn('collab host: refused a malformed update', e)
    }
  }

  private async serveAsset(link: Link, path: string) {
    const a = typeof path === 'string' ? await this.events.asset(path) : null
    if (a) link.send({ t: 'asset', path, mime: a.mime, hash: a.hash, data: a.data })
    else link.send({ t: 'asset-missing', path })
  }

  private async receiveUpload(link: Link, m: Extract<Msg, { t: 'asset' }>) {
    if (!this.policy.canWrite(link.id)) return void this.dropped++
    if (typeof m.path !== 'string' || !m.path || m.path.includes('..') || typeof m.mime !== 'string') return
    if ((await sha256(m.data)) !== m.hash) return
    this.events.assetUploaded(m.path, { mime: m.mime, hash: m.hash, data: m.data })
  }

  private drop(id: string) {
    this.links.delete(id)
    const was = this.joined.delete(id)
    const p = this.policy.leave(id)
    if (p) awarenessProtocol.removeAwarenessStates(this.awareness, [p.clientId], 'host')
    if (was) this.announce()
  }

  /** tells everyone who is here */
  announce() {
    const peers = this.policy.peers()
    for (const id of this.joined) this.links.get(id)?.send({ t: 'peers', peers })
    this.events.peers()
  }

  peers(): PeerInfo[] {
    return this.policy.peers()
  }

  setRole(username: string, role: Role) {
    const p = this.policy.setRole(username, role)
    if (p) this.links.get(p.connId)?.send({ t: 'role', role })
    this.announce()
  }

  ban(username: string) {
    const p = this.policy.ban(username)
    if (p) {
      const link = this.links.get(p.connId)
      this.joined.delete(p.connId)
      awarenessProtocol.removeAwarenessStates(this.awareness, [p.clientId], 'host')
      link?.send({ t: 'kicked', banned: true })
      link?.close(300)
    }
    this.announce()
  }

  unban(username: string) {
    this.policy.unban(username)
    this.announce()
  }

  regenerate(kind: Role) {
    this.policy.regenerate(kind)
    this.events.peers()
  }

  /**
   * Hands the session to a connected guest: it gets every file and the session's rules, opens its own
   * peer and reports its id; then everyone (this browser included) is sent there.
   * Resolves with the new host's peer id and the ticket this browser rejoins with.
   */
  async transferTo(username: string): Promise<{ peerId: string; ticket: string; hostName: string }> {
    const p = this.policy.byName(username)
    const link = p && this.links.get(p.connId)
    if (!p || !link) throw new Error(`${username} is not connected.`)
    const files = await this.events.allAssets()
    for (const [path, a] of Object.entries(files)) link.send({ t: 'asset', path, mime: a.mime, hash: a.hash, data: a.data })
    const state = this.policy.export(p.username)
    link.send({ t: 'transfer', policy: state })
    const peerId = await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${p.username} did not take over in time.`)), 60_000)
      link.onMessage((m) => {
        if (m.t === 'transfer-ready' && typeof m.peerId === 'string') {
          clearTimeout(t)
          resolve(m.peerId)
        } else if (m.t === 'transfer-failed') {
          clearTimeout(t)
          reject(new Error(m.message))
        }
      })
      link.onClose(() => {
        clearTimeout(t)
        reject(new Error(`${p.username} left during the handover.`))
      })
    })
    for (const id of this.joined) if (id !== link.id) this.links.get(id)?.send({ t: 'host-moved', peerId, hostName: p.username })
    const ticket = this.policy.ticketOf(this.policy.hostName) ?? ''
    this.stop(null)
    return { peerId, ticket, hostName: p.username }
  }

  /** Ends the session; `reason` is told to the guests (null: they were already sent elsewhere). */
  stop(reason: string | null = 'The host ended the session.') {
    if (this.stopped) return
    this.stopped = true
    for (const id of this.joined) {
      const l = this.links.get(id)
      if (reason) l?.send({ t: 'end', reason })
      l?.close(800)
    }
    for (const [id, l] of this.links) if (!this.joined.has(id)) l.close()
    this.offDoc()
    this.offAwareness()
    // remote presence stays in the awareness until it times out; drop it now
    const others = [...this.awareness.getStates().keys()].filter((c) => c !== this.ydoc.clientID)
    awarenessProtocol.removeAwarenessStates(this.awareness, others, 'host')
    const peer = this.peer
    setTimeout(() => peer?.destroy(), 1000)
  }
}

/** an update that carries nothing (what a client with no local changes sends as its sync step 2) */
function isEmptyUpdate(u: Uint8Array): boolean {
  try {
    const d = Y.decodeUpdate(u)
    return d.structs.length === 0 && d.ds.clients.size === 0
  } catch {
    return false
  }
}

/* ---------------------------------------------------------------- guest */

export interface GuestEvents {
  welcome(w: Extract<Msg, { t: 'welcome' }>): void
  /** the first full state has arrived */
  synced(): void
  peers(peers: PeerInfo[]): void
  role(role: Role): void
  /** connection lost or ended; `why` is for the user */
  ended(why: string, kind: 'ended' | 'kicked' | 'banned' | 'lost' | 'rejected', reject?: Extract<Msg, { t: 'reject' }>): void
  /** the host handed the session to this browser */
  transfer(policy: PolicyState): Promise<string>
  /** reconnecting to a new host */
  moving(hostName: string): void
  asset(path: string, a: AssetBytes): void
}

export class GuestSession {
  peer: Peer | null = null
  link: Link | null = null
  role: Role = 'view'
  ticket = ''
  username: string
  private synced = false
  private moving = false
  private closed = false
  private waiting = new Map<string, ((a: AssetBytes | null) => void)[]>()
  private offDoc: () => void
  private offAwareness: () => void

  constructor(
    readonly ydoc: Y.Doc,
    readonly awareness: awarenessProtocol.Awareness,
    public hostPeerId: string,
    readonly token: string,
    username: string,
    readonly events: GuestEvents,
    ticket = '',
  ) {
    this.username = username
    this.ticket = ticket
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || this.role !== 'edit') return
      this.link?.send({ t: 'sync', data: syncMessage((e) => syncProtocol.writeUpdate(e, update)) })
    }
    ydoc.on('update', onUpdate)
    this.offDoc = () => ydoc.off('update', onUpdate)
    const onAwareness = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === REMOTE) return
      const mine = [...added, ...updated, ...removed].filter((c) => c === ydoc.clientID)
      if (mine.length) this.link?.send({ t: 'awareness', data: awarenessProtocol.encodeAwarenessUpdate(awareness, mine) })
    }
    awareness.on('update', onAwareness)
    this.offAwareness = () => awareness.off('update', onAwareness)
  }

  /** Connects and says hello. Rejects with a readable message. */
  async connect(): Promise<void> {
    this.peer ??= await openPeer()
    const link = await connectTo(this.peer, this.hostPeerId)
    if (this.closed) return link.close()
    this.link = link
    link.onMessage((m) => this.receive(link, m))
    link.onClose(() => {
      if (this.link !== link) return
      this.link = null
      if (this.moving || this.closed) return
      this.closed = true
      this.events.ended('The connection to the host was lost: the host closed the session or its computer went offline.', 'lost')
    })
    link.send({ t: 'hello', v: PROTOCOL_VERSION, username: this.username, token: this.token, ticket: this.ticket || undefined, clientId: this.ydoc.clientID })
  }

  private receive(link: Link, m: Msg) {
    switch (m.t) {
      case 'welcome':
        this.role = m.role
        this.ticket = m.ticket
        this.username = m.username
        this.events.welcome(m)
        link.send({ t: 'sync', data: syncMessage((e) => syncProtocol.writeSyncStep1(e, this.ydoc)) })
        this.sendAwareness()
        return
      case 'reject':
        this.closed = true
        link.close(200)
        return this.events.ended(m.message, 'rejected', m)
      case 'sync': {
        const d = decoding.createDecoder(m.data)
        const e = encoding.createEncoder()
        const type = syncProtocol.readSyncMessage(d, e, this.ydoc, REMOTE)
        // our answer to the host's step 1 (what we have that it lacks): only an editor's counts
        if (encoding.length(e) > 1) link.send({ t: 'sync', data: encoding.toUint8Array(e) })
        if (type === syncProtocol.messageYjsSyncStep2 && !this.synced) {
          this.synced = true
          this.events.synced()
        }
        return
      }
      case 'awareness':
        awarenessProtocol.applyAwarenessUpdate(this.awareness, m.data, REMOTE)
        return
      case 'peers':
        return this.events.peers(m.peers)
      case 'role':
        this.role = m.role
        return this.events.role(m.role)
      case 'kicked':
        this.closed = true
        link.close(100)
        return this.events.ended(m.banned ? 'The host removed you from the session.' : 'The host disconnected you.', m.banned ? 'banned' : 'kicked')
      case 'end':
        this.closed = true
        link.close(100)
        return this.events.ended(m.reason || 'The host ended the session.', 'ended')
      case 'asset':
        return void this.receiveAsset(m)
      case 'asset-missing': {
        const w = this.waiting.get(m.path)
        this.waiting.delete(m.path)
        w?.forEach((f) => f(null))
        return
      }
      case 'transfer':
        return void this.takeOver(link, m.policy)
      case 'host-moved':
        return void this.follow(m.peerId, m.hostName)
    }
  }

  private sendAwareness() {
    if (this.awareness.getLocalState() !== null) this.link?.send({ t: 'awareness', data: awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.ydoc.clientID]) })
  }

  private async receiveAsset(m: Extract<Msg, { t: 'asset' }>) {
    if ((await sha256(m.data)) !== m.hash) return
    const a = { mime: m.mime, hash: m.hash, data: m.data }
    this.events.asset(m.path, a)
    const w = this.waiting.get(m.path)
    this.waiting.delete(m.path)
    w?.forEach((f) => f(a))
  }

  /** Asks the host for a file's bytes. */
  requestAsset(path: string): Promise<AssetBytes | null> {
    return new Promise((resolve) => {
      const w = this.waiting.get(path)
      if (w) return void w.push(resolve)
      if (!this.link) return resolve(null)
      this.waiting.set(path, [resolve])
      this.link.send({ t: 'asset-get', path })
      setTimeout(() => {
        const left = this.waiting.get(path)
        if (left?.includes(resolve)) {
          this.waiting.delete(path)
          left.forEach((f) => f(null))
        }
      }, 60_000)
    })
  }

  /** An editor's new file goes to the host, which keeps it. */
  uploadAsset(path: string, a: AssetBytes) {
    this.link?.send({ t: 'asset', path, mime: a.mime, hash: a.hash, data: a.data })
  }

  /** For tests: sends an update as if this guest had made it, whatever its role (the host must refuse a viewer's). */
  forceSend(update: Uint8Array) {
    this.link?.send({ t: 'sync', data: syncMessage((e) => syncProtocol.writeUpdate(e, update)) })
  }

  private async takeOver(link: Link, policy: PolicyState) {
    this.moving = true
    try {
      const peerId = await this.events.transfer(policy)
      link.send({ t: 'transfer-ready', peerId })
    } catch (e) {
      this.moving = false
      link.send({ t: 'transfer-failed', message: (e as Error).message })
      return
    }
    this.closed = true
    this.offDoc()
    this.offAwareness()
    link.close(1500)
    setTimeout(() => this.peer?.destroy(), 2000)
  }

  /** The session moved: reconnect to the new host with this session's ticket. */
  private async follow(peerId: string, hostName: string) {
    this.moving = true
    this.events.moving(hostName)
    const old = this.link
    this.link = null
    old?.close()
    this.hostPeerId = peerId
    this.synced = false
    let last: unknown
    for (let i = 0; i < 6 && !this.closed; i++) {
      try {
        await this.connect()
        this.moving = false
        return
      } catch (e) {
        last = e
        await new Promise((r) => setTimeout(r, 1500))
      }
    }
    this.moving = false
    this.closed = true
    this.events.ended(last instanceof SignalError ? last.message : 'Could not reach the new host.', 'lost')
  }

  /** Leaves the session (nothing is kept). */
  leave() {
    this.closed = true
    this.offDoc()
    this.offAwareness()
    this.link?.close()
    this.link = null
    const peer = this.peer
    setTimeout(() => peer?.destroy(), 300)
  }
}
