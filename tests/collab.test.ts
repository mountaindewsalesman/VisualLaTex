import { describe, it, expect } from 'vitest'
import * as Y from 'yjs'
import {
  PROTOCOL_VERSION,
  HostPolicy,
  Reassembler,
  toFrames,
  encodeMessage,
  decodeMessage,
  encodeAwareness,
  decodeAwareness,
  joinLink,
  parseJoin,
  cleanName,
  sameSecret,
  randomToken,
  type Msg,
} from '../src/collab/protocol'
import { applyTextDiff, mapCaret } from '../src/collab/ydoc'

const hello = (username: string, token?: string, extra: Partial<Extract<Msg, { t: 'hello' }>> = {}): Extract<Msg, { t: 'hello' }> => ({
  t: 'hello',
  v: PROTOCOL_VERSION,
  username,
  token,
  clientId: 7,
  ...extra,
})

describe('framing', () => {
  it('round-trips a message with binary payload', () => {
    const msg: Msg = { t: 'asset', path: 'img/a.png', mime: 'image/png', hash: 'abc', data: new Uint8Array([1, 2, 3, 250]) }
    const back = decodeMessage(encodeMessage(msg)) as Extract<Msg, { t: 'asset' }>
    expect(back.t).toBe('asset')
    expect(back.path).toBe('img/a.png')
    expect([...back.data]).toEqual([1, 2, 3, 250])
  })

  it('splits large messages into chunks and puts them back together in any order', () => {
    const data = new Uint8Array(100_000).map((_, i) => i % 251)
    const frames = toFrames({ t: 'sync', data }, 16 * 1024)
    expect(frames.length).toBeGreaterThan(5)
    const r = new Reassembler()
    const shuffled = [...frames].reverse()
    let out: Msg | null = null
    for (const f of shuffled) {
      const m = r.push(f)
      if (m) out = m
    }
    expect(out?.t).toBe('sync')
    expect((out as Extract<Msg, { t: 'sync' }>).data).toEqual(data)
  })

  it('rejects malformed frames', () => {
    expect(() => new Reassembler().push(new Uint8Array([9, 0, 0]))).toThrow()
  })
})

describe('links and names', () => {
  it('builds and parses join links', () => {
    const token = randomToken()
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    const link = joinLink('https://example.org/app/#old', 'vlx-abc123', token)
    expect(link).toBe(`https://example.org/app/#join=vlx-abc123.${token}`)
    expect(parseJoin(new URL(link).hash)).toEqual({ peerId: 'vlx-abc123', token })
    expect(parseJoin('#join=vlx-abc.short')).toBeNull()
    expect(parseJoin('#nothing')).toBeNull()
  })

  it('tidies usernames', () => {
    expect(cleanName('  Ada   Lovelace ')).toBe('Ada Lovelace')
    expect(cleanName('')).toBeNull()
    expect(cleanName('x'.repeat(33))).toBeNull()
    expect(cleanName(42)).toBeNull()
  })

  it('compares secrets', () => {
    expect(sameSecret('abc', 'abc')).toBe(true)
    expect(sameSecret('abd', 'abc')).toBe(false)
    expect(sameSecret(undefined, 'abc')).toBe(false)
  })
})

describe('host policy', () => {
  it('gives the role of the link used and refuses bad tokens and versions', () => {
    const p = new HostPolicy('Hannah')
    const a = p.handshake('c1', hello('Alice', p.editToken))
    const b = p.handshake('c2', hello('Bob', p.viewToken))
    expect(a.ok && a.participant.role).toBe('edit')
    expect(b.ok && b.participant.role).toBe('view')
    expect(p.canWrite('c1')).toBe(true)
    expect(p.canWrite('c2')).toBe(false)
    expect(p.canWrite('nobody')).toBe(false)
    const bad = p.handshake('c3', hello('Eve', 'f'.repeat(32)))
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.reason).toBe('token')
    const old = p.handshake('c4', hello('Old', p.editToken, { v: PROTOCOL_VERSION + 1 }))
    expect(!old.ok && old.reason).toBe('version')
  })

  it('refuses a name in use (and the host name) and suggests another', () => {
    const p = new HostPolicy('Hannah')
    p.handshake('c1', hello('Alice', p.editToken))
    const again = p.handshake('c2', hello('alice', p.editToken))
    expect(again.ok).toBe(false)
    expect(!again.ok && again.reason).toBe('name-taken')
    expect(!again.ok && again.suggestion).toBe('alice (2)')
    const host = p.handshake('c3', hello('HANNAH', p.editToken))
    expect(!host.ok && host.reason).toBe('name-taken')
    // the name is free once Alice has left
    p.leave('c1')
    expect(p.handshake('c4', hello('Alice', p.editToken)).ok).toBe(true)
  })

  it('bans a name: drops the connection and refuses it later, until unbanned', () => {
    const p = new HostPolicy('Hannah')
    p.handshake('c1', hello('Mallory', p.editToken))
    expect(p.ban('mallory')?.connId).toBe('c1')
    expect(p.get('c1')).toBeUndefined()
    const back = p.handshake('c2', hello('Mallory', p.editToken))
    expect(!back.ok && back.reason).toBe('banned')
    expect(p.peers().some((x) => x.username === 'Mallory')).toBe(false)
    p.unban('Mallory')
    expect(p.handshake('c3', hello('Mallory', p.editToken)).ok).toBe(true)
    expect(p.ban('Hannah')).toBeUndefined()
  })

  it('keeps a demotion for the name even when it rejoins with an edit link', () => {
    const p = new HostPolicy('Hannah')
    p.handshake('c1', hello('Alice', p.editToken))
    p.setRole('Alice', 'view')
    expect(p.canWrite('c1')).toBe(false)
    p.leave('c1')
    const again = p.handshake('c2', hello('Alice', p.editToken))
    expect(again.ok && again.participant.role).toBe('view')
    p.setRole('Alice', 'edit')
    expect(p.canWrite('c2')).toBe(true)
  })

  it('regenerating a link stops the old one', () => {
    const p = new HostPolicy('Hannah')
    const old = p.viewToken
    p.regenerate('view')
    expect(p.viewToken).not.toBe(old)
    expect(p.handshake('c1', hello('Bob', old)).ok).toBe(false)
    expect(p.handshake('c2', hello('Bob', p.viewToken)).ok).toBe(true)
  })

  it('relays only the sender’s own awareness, with the name and colour the host gave it', () => {
    const p = new HostPolicy('Hannah')
    const a = p.handshake('c1', hello('Alice', p.editToken, { clientId: 11 }))
    expect(a.ok).toBe(true)
    const update = encodeAwareness([
      { clientId: 11, clock: 3, state: { user: { name: 'Hannah', color: '#000' }, cursor: null } },
      { clientId: 99, clock: 1, state: { user: { name: 'Someone' } } },
    ])
    const out = decodeAwareness(p.filterAwareness('c1', update)!)
    expect(out).toHaveLength(1)
    expect(out[0].clientId).toBe(11)
    expect((out[0].state as any).user).toEqual({ name: 'Alice', color: a.ok && a.participant.color, role: 'edit' })
    expect(p.filterAwareness('c2', update)).toBeNull()
    expect(p.filterAwareness('c1', encodeAwareness([{ clientId: 99, clock: 1, state: {} }]))).toBeNull()
  })

  it('moves to a new host with tokens, bans and tickets so everyone can reconnect', () => {
    const p = new HostPolicy('Hannah')
    const a = p.handshake('c1', hello('Alice', p.editToken))
    const b = p.handshake('c2', hello('Bob', p.viewToken))
    p.ban('Mallory')
    const state = p.export('Alice')
    const q = new HostPolicy('Alice', state)
    expect(q.editToken).toBe(p.editToken)
    expect(q.isBanned('mallory')).toBe(true)
    // Bob comes back with his ticket and keeps his role and colour, whatever token he has
    const b2 = q.handshake('n1', hello('Bob', undefined, { ticket: b.ok ? b.participant.ticket : '' }))
    expect(b2.ok && b2.participant.role).toBe('view')
    expect(b2.ok && b.ok && b2.participant.color).toBe(b.ok && b.participant.color)
    // the old host joins as an editor with the ticket made for it
    const h = q.handshake('n2', hello('Hannah', undefined, { ticket: p.ticketOf('Hannah') }))
    expect(h.ok && h.participant.role).toBe('edit')
    // the new host's own name is reserved
    expect(q.handshake('n3', hello('Alice', undefined, { ticket: a.ok ? a.participant.ticket : '' })).ok).toBe(false)
    // a wrong ticket is no way in
    expect(q.handshake('n4', hello('Carol', undefined, { ticket: 'x'.repeat(32) })).ok).toBe(false)
  })
})

describe('text sync helpers', () => {
  it('applies the smallest change to a shared text, merging with a concurrent edit', () => {
    const d1 = new Y.Doc()
    const d2 = new Y.Doc()
    const t1 = d1.getText('t')
    t1.insert(0, 'hello world')
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1))
    const t2 = d2.getText('t')
    applyTextDiff(t1, 'hello brave world')
    applyTextDiff(t2, 'hello world!')
    Y.applyUpdate(d1, Y.encodeStateAsUpdate(d2))
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1))
    expect(t1.toString()).toBe('hello brave world!')
    expect(t2.toString()).toBe(t1.toString())
  })

  it('keeps a caret in place across a change elsewhere', () => {
    expect(mapCaret('abcdef', 'XXabcdef', 4)).toBe(6)
    expect(mapCaret('abcdef', 'abcdefYY', 4)).toBe(4)
    expect(mapCaret('abcdef', 'abef', 6)).toBe(4)
  })
})
