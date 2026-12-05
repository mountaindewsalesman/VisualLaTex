/*
 * The wire protocol of a shared editing session, and the host's rules for it.
 *
 * A session is a star: every guest talks only to the host over a WebRTC data channel. Messages are
 * framed here (a JSON header and an optional binary payload, split into chunks that fit a data
 * channel) and the host decides what each guest may do (HostPolicy). Nothing in this file touches
 * the network or the DOM, so it is unit-tested on its own (tests/collab.test.ts).
 */
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'

/** bumped when messages change incompatibly; a guest of another version is turned away */
export const PROTOCOL_VERSION = 1

export type Role = 'edit' | 'view'

export interface PeerInfo {
  username: string
  role: Role
  color: string
  online: boolean
  host?: boolean
}

export type RejectReason = 'version' | 'token' | 'banned' | 'name-taken' | 'bad-name' | 'busy'

/** everything that crosses the data channel */
export type Msg =
  /** guest → host, first message: who I am and the secret from my link (or the ticket of an earlier session) */
  | { t: 'hello'; v: number; username: string; token?: string; ticket?: string; clientId: number }
  /** host → guest: you are in */
  | { t: 'welcome'; v: number; role: Role; color: string; username: string; ticket: string; hostName: string; projectName: string }
  | { t: 'reject'; reason: RejectReason; message: string; suggestion?: string }
  /** a y-protocols sync message (step 1, step 2 or update) */
  | { t: 'sync'; data: Uint8Array }
  /** a y-protocols awareness update */
  | { t: 'awareness'; data: Uint8Array }
  /** host → guests: the participants */
  | { t: 'peers'; peers: PeerInfo[] }
  /** host → guest: the host changed your role */
  | { t: 'role'; role: Role }
  /** host → guest: you are removed (and, when banned, cannot come back under that name) */
  | { t: 'kicked'; banned: boolean }
  /** guest → host: send me this file's bytes */
  | { t: 'asset-get'; path: string }
  /** an asset's bytes (host → guest on request, host → new host on transfer, editor guest → host on upload) */
  | { t: 'asset'; path: string; mime: string; hash: string; data: Uint8Array }
  | { t: 'asset-missing'; path: string }
  /** host → chosen guest: you are the host now; here is what the host keeps outside the document */
  | { t: 'transfer'; policy: PolicyState; folderName?: string }
  /** new host → old host: my peer id, tell the others */
  | { t: 'transfer-ready'; peerId: string }
  | { t: 'transfer-failed'; message: string }
  /** host → guests: the session moved to this peer; reconnect there with your ticket */
  | { t: 'host-moved'; peerId: string; hostName: string }
  /** host → guests: the session is over */
  | { t: 'end'; reason: string }
  | { t: 'ping' }
  | { t: 'pong' }

/* ------------------------------------------------------------- framing */

const FRAME_MSG = 1
const FRAME_CHUNK = 2
/** data channels carry 16 KiB messages everywhere (larger ones only between some browsers) */
export const CHUNK_SIZE = 16 * 1024
/** the largest message a peer accepts (a whole project's state, an image) */
export const MAX_MESSAGE = 64 * 1024 * 1024

const te = new TextEncoder()
const td = new TextDecoder()

/** One message as one frame: [1][u32 header length][JSON header][binary payload]. */
export function encodeMessage(msg: Msg): Uint8Array {
  const { data, ...rest } = msg as Msg & { data?: Uint8Array }
  const header = te.encode(JSON.stringify(data ? { ...rest, _d: 1 } : rest))
  const payload = data ?? new Uint8Array(0)
  const out = new Uint8Array(5 + header.length + payload.length)
  out[0] = FRAME_MSG
  new DataView(out.buffer).setUint32(1, header.length)
  out.set(header, 5)
  out.set(payload, 5 + header.length)
  return out
}

export function decodeMessage(frame: Uint8Array): Msg {
  if (frame[0] !== FRAME_MSG || frame.length < 5) throw new Error('not a message frame')
  const len = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1)
  if (5 + len > frame.length) throw new Error('truncated message')
  const header = JSON.parse(td.decode(frame.subarray(5, 5 + len)))
  if (!header || typeof header !== 'object' || typeof header.t !== 'string') throw new Error('bad header')
  if (header._d) {
    delete header._d
    header.data = frame.slice(5 + len)
  }
  return header as Msg
}

let nextChunkId = 1

/** The frames to send for a message: one, or chunks of at most CHUNK_SIZE bytes. */
export function toFrames(msg: Msg, chunk = CHUNK_SIZE): Uint8Array[] {
  const whole = encodeMessage(msg)
  if (whole.length <= chunk) return [whole]
  const id = nextChunkId++ >>> 0
  const body = chunk - 13
  const count = Math.ceil(whole.length / body)
  const out: Uint8Array[] = []
  for (let i = 0; i < count; i++) {
    const part = whole.subarray(i * body, (i + 1) * body)
    const f = new Uint8Array(13 + part.length)
    const dv = new DataView(f.buffer)
    f[0] = FRAME_CHUNK
    dv.setUint32(1, id)
    dv.setUint32(5, i)
    dv.setUint32(9, count)
    f.set(part, 13)
    out.push(f)
  }
  return out
}

/** Puts chunked messages back together (per connection). Returns a message when one is complete. */
export class Reassembler {
  private parts = new Map<number, { got: number; count: number; size: number; chunks: Uint8Array[] }>()

  push(frame: Uint8Array): Msg | null {
    if (frame[0] === FRAME_MSG) return decodeMessage(frame)
    if (frame[0] !== FRAME_CHUNK || frame.length < 13) throw new Error('unknown frame')
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
    const id = dv.getUint32(1)
    const i = dv.getUint32(5)
    const count = dv.getUint32(9)
    if (count === 0 || i >= count || count > MAX_MESSAGE / 1024) throw new Error('bad chunk')
    let p = this.parts.get(id)
    if (!p) {
      if (this.parts.size > 64) throw new Error('too many partial messages')
      p = { got: 0, count, size: 0, chunks: new Array(count) }
      this.parts.set(id, p)
    }
    if (p.count !== count) throw new Error('bad chunk count')
    if (!p.chunks[i]) {
      p.chunks[i] = frame.slice(13)
      p.got++
      p.size += frame.length - 13
      if (p.size > MAX_MESSAGE) {
        this.parts.delete(id)
        throw new Error('message too large')
      }
    }
    if (p.got < p.count) return null
    this.parts.delete(id)
    const whole = new Uint8Array(p.size)
    let at = 0
    for (const c of p.chunks) {
      whole.set(c, at)
      at += c.length
    }
    return decodeMessage(whole)
  }
}

/* ------------------------------------------------------------ awareness */

export interface AwarenessEntry {
  clientId: number
  clock: number
  /** null: the client left */
  state: Record<string, unknown> | null
}

/** y-protocols' awareness update format: count, then (client id, clock, JSON state) per client */
export function decodeAwareness(update: Uint8Array): AwarenessEntry[] {
  const d = decoding.createDecoder(update)
  const n = decoding.readVarUint(d)
  const out: AwarenessEntry[] = []
  for (let i = 0; i < n; i++) {
    const clientId = decoding.readVarUint(d)
    const clock = decoding.readVarUint(d)
    const state = JSON.parse(decoding.readVarString(d))
    out.push({ clientId, clock, state })
  }
  return out
}

export function encodeAwareness(entries: AwarenessEntry[]): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, entries.length)
  for (const x of entries) {
    encoding.writeVarUint(e, x.clientId)
    encoding.writeVarUint(e, x.clock)
    encoding.writeVarString(e, JSON.stringify(x.state))
  }
  return encoding.toUint8Array(e)
}

/* --------------------------------------------------------------- policy */

/** distinct, readable on white and on the dark theme */
export const COLORS = ['#e0457b', '#2f7de1', '#2e9e5b', '#c06a00', '#8a4fd8', '#d2412f', '#0f9a9e', '#b5487d', '#5b6ee1', '#7a8c00', '#c2410c', '#0b7fab']

export interface Participant {
  connId: string
  username: string
  role: Role
  color: string
  clientId: number
  ticket: string
}

interface Known {
  username: string
  color: string
  role: Role
  ticket: string
  /** the host made this name a viewer: a later join under it is a viewer whatever its link */
  demoted: boolean
}

/** what moves to the new host when the host hands the session over */
export interface PolicyState {
  editToken: string
  viewToken: string
  bans: string[]
  known: Known[]
  hostName: string
}

export type Handshake = { ok: true; participant: Participant; replaced?: string } | { ok: false; reason: RejectReason; message: string; suggestion?: string }

/** 128 random bits as 32 hex digits */
export function randomToken(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

/** A username as typed, tidied; null when it cannot be one. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()
  if (!s || s.length > 32) return null
  return s
}

const key = (name: string) => name.toLocaleLowerCase()

/** Constant-time comparison of two secrets. */
export function sameSecret(a: unknown, b: string): boolean {
  if (typeof a !== 'string' || a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

/**
 * The host's rules: who may join (link token, banned names, names in use), with which role, and what
 * each connection may send. Guests' messages are checked here before the host applies them.
 */
export class HostPolicy {
  editToken: string
  viewToken: string
  hostName: string
  hostColor: string
  private bans = new Set<string>()
  private known = new Map<string, Known>()
  private online = new Map<string, Participant>()

  constructor(hostName: string, state?: PolicyState) {
    this.hostName = hostName
    this.editToken = state?.editToken ?? randomToken()
    this.viewToken = state?.viewToken ?? randomToken()
    for (const b of state?.bans ?? []) this.bans.add(key(b))
    for (const k of state?.known ?? []) this.known.set(key(k.username), { ...k })
    // the host's own name is reserved; it keeps its colour when the session moves
    const me = this.known.get(key(hostName))
    this.hostColor = me?.color ?? COLORS[0]
    this.known.set(key(hostName), { username: hostName, color: this.hostColor, role: 'edit', ticket: me?.ticket ?? '', demoted: false })
  }

  /** Checks a guest's hello. On success the participant is online under `connId`. */
  handshake(connId: string, hello: Extract<Msg, { t: 'hello' }>): Handshake {
    if (hello.v !== PROTOCOL_VERSION) return { ok: false, reason: 'version', message: 'This link is for another version of Visual LaTeX. Reload the page and try again.' }
    const username = cleanName(hello.username)
    if (!username) return { ok: false, reason: 'bad-name', message: 'Choose a name of 1 to 32 characters.' }
    if (!Number.isInteger(hello.clientId) || hello.clientId < 0) return { ok: false, reason: 'bad-name', message: 'Bad client.' }
    const k = key(username)
    if (this.bans.has(k)) return { ok: false, reason: 'banned', message: 'The host removed this name from the session.' }
    const prev = this.known.get(k)
    // a ticket from this session (or the one it moved from) brings back the same person and role
    const byTicket = !!(hello.ticket && prev && prev.ticket && sameSecret(hello.ticket, prev.ticket) && k !== key(this.hostName))
    let role: Role
    if (byTicket) role = prev!.role
    else if (sameSecret(hello.token, this.editToken)) role = prev?.demoted ? 'view' : 'edit'
    else if (sameSecret(hello.token, this.viewToken)) role = 'view'
    else return { ok: false, reason: 'token', message: 'This link is not valid any more. Ask the host for a new one.' }
    let replaced: string | undefined
    const taken = k === key(this.hostName) || [...this.online.values()].some((p) => key(p.username) === k)
    if (taken) {
      const same = byTicket ? [...this.online.values()].find((p) => key(p.username) === k) : undefined
      if (!same) return { ok: false, reason: 'name-taken', message: `“${username}” is already in this session.`, suggestion: this.suggestName(username) }
      // the same person reconnecting while the old connection has not timed out yet
      replaced = same.connId
      this.online.delete(same.connId)
    }
    const color = prev?.color ?? this.freeColor()
    const ticket = byTicket ? prev!.ticket : randomToken()
    this.known.set(k, { username, color, role, ticket, demoted: prev?.demoted ?? false })
    const participant: Participant = { connId, username, role, color, clientId: hello.clientId, ticket }
    this.online.set(connId, participant)
    return { ok: true, participant, replaced }
  }

  suggestName(name: string): string {
    const base = name.replace(/\s*\(\d+\)$/, '').slice(0, 27)
    for (let i = 2; ; i++) {
      const cand = `${base} (${i})`
      const k = key(cand)
      if (k !== key(this.hostName) && !this.bans.has(k) && ![...this.online.values()].some((p) => key(p.username) === k)) return cand
    }
  }

  private freeColor(): string {
    const used = new Set([this.hostColor, ...[...this.known.values()].map((k) => k.color)])
    return COLORS.find((c) => !used.has(c)) ?? COLORS[this.known.size % COLORS.length]
  }

  leave(connId: string): Participant | undefined {
    const p = this.online.get(connId)
    this.online.delete(connId)
    return p
  }

  get(connId: string): Participant | undefined {
    return this.online.get(connId)
  }

  byName(username: string): Participant | undefined {
    return [...this.online.values()].find((p) => key(p.username) === key(username))
  }

  connections(): Participant[] {
    return [...this.online.values()]
  }

  /** may this connection change the document (or upload files)? */
  canWrite(connId: string): boolean {
    return this.online.get(connId)?.role === 'edit'
  }

  setRole(username: string, role: Role): Participant | undefined {
    const k = key(username)
    if (k === key(this.hostName)) return undefined
    const kn = this.known.get(k)
    if (kn) {
      kn.role = role
      kn.demoted = role === 'view'
    }
    const p = this.byName(username)
    if (p) p.role = role
    return p
  }

  /** Bans a name; returns the connection to drop, if it is online. */
  ban(username: string): Participant | undefined {
    const k = key(username)
    if (k === key(this.hostName)) return undefined
    this.bans.add(k)
    const p = this.byName(username)
    if (p) this.online.delete(p.connId)
    return p
  }

  unban(username: string) {
    this.bans.delete(key(username))
  }

  banned(): string[] {
    return [...this.bans]
  }

  isBanned(username: string): boolean {
    return this.bans.has(key(username))
  }

  /** New secret for a link: the old link stops working (people already in stay). */
  regenerate(kind: Role) {
    if (kind === 'edit') this.editToken = randomToken()
    else this.viewToken = randomToken()
  }

  /** Everyone, for the participant list: the host, who is online, then who has left. */
  peers(): PeerInfo[] {
    const out: PeerInfo[] = [{ username: this.hostName, role: 'edit', color: this.hostColor, online: true, host: true }]
    const on = new Set<string>()
    for (const p of this.online.values()) {
      on.add(key(p.username))
      out.push({ username: p.username, role: p.role, color: p.color, online: true })
    }
    for (const [k, kn] of this.known) {
      if (on.has(k) || k === key(this.hostName) || this.bans.has(k)) continue
      out.push({ username: kn.username, role: kn.role, color: kn.color, online: false })
    }
    return out
  }

  /**
   * A guest's awareness update as the host relays it: only the guest's own client, with the name and
   * colour the host gave it (a guest cannot speak for someone else or pose as them).
   */
  filterAwareness(connId: string, update: Uint8Array): Uint8Array | null {
    const p = this.online.get(connId)
    if (!p) return null
    let entries: AwarenessEntry[]
    try {
      entries = decodeAwareness(update)
    } catch {
      return null
    }
    const mine = entries.filter((e) => e.clientId === p.clientId)
    if (!mine.length) return null
    for (const e of mine) {
      if (e.state && typeof e.state === 'object') e.state = { ...e.state, user: { name: p.username, color: p.color, role: p.role } }
      else e.state = null
    }
    return encodeAwareness(mine)
  }

  /** What the new host needs to keep the session's rules (the old host joins as an editor). */
  export(newHostName: string): PolicyState {
    const me = this.known.get(key(this.hostName))
    if (me) {
      me.ticket = randomToken()
      me.role = 'edit'
    }
    const known = [...this.known.values()].map((k) => ({ ...k }))
    return { editToken: this.editToken, viewToken: this.viewToken, bans: [...this.bans], known, hostName: newHostName }
  }

  /** the ticket the old host uses to join the new one (set by export) */
  ticketOf(username: string): string | undefined {
    return this.known.get(key(username))?.ticket
  }
}

/* ----------------------------------------------------------------- links */

/** `#join=<peer id>.<token>` */
export function joinLink(base: string, peerId: string, token: string): string {
  return `${base.replace(/#.*$/, '')}#join=${peerId}.${token}`
}

export function parseJoin(hash: string): { peerId: string; token: string } | null {
  const m = /(?:^#|&)join=([A-Za-z0-9_-]+)\.([0-9a-f]{32})(?:&|$)/.exec(hash)
  return m ? { peerId: m[1], token: m[2] } : null
}
