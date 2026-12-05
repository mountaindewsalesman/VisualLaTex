/*
 * Peer-to-peer links over WebRTC data channels, set up through a PeerJS signalling server.
 *
 * The signalling server only introduces the two browsers (peer ids, connection offers); once the data
 * channel is open, everything (including the link's secret) travels over it, DTLS-encrypted, browser
 * to browser.
 */
import { Peer, type DataConnection } from 'peerjs'
import { Reassembler, toFrames, type Msg } from './protocol'

export interface SignalServer {
  host: string
  port: number
  path: string
  secure: boolean
}

/** PeerJS's free public server. One constant to switch to another (e.g. a self-hosted `peerjs` server). */
export const DEFAULT_SIGNAL_SERVER: SignalServer = { host: '0.peerjs.com', port: 443, path: '/', secure: true }

/**
 * The signalling server in use. A build can point elsewhere with VITE_PEER_SERVER (the tests run a
 * local server this way); it is not taken from the page's URL, so a link cannot redirect it.
 */
export const SIGNAL_SERVER: SignalServer = (() => {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_PEER_SERVER
  if (!env) return DEFAULT_SIGNAL_SERVER
  try {
    const u = new URL(env)
    const secure = u.protocol === 'https:'
    return { host: u.hostname, port: Number(u.port) || (secure ? 443 : 80), path: u.pathname || '/', secure }
  } catch {
    return DEFAULT_SIGNAL_SERVER
  }
})()

/** public STUN servers, to find a direct route between the browsers (no relay) */
export const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
]

/** how long to wait for a direct connection before telling the user it is blocked */
export const CONNECT_TIMEOUT = 15_000
const PING_EVERY = 4_000
/** no message for this long: the other side is gone (its computer slept, crashed, lost the network) */
const DEAD_AFTER = 16_000

export function newPeerId(): string {
  const b = new Uint8Array(10)
  crypto.getRandomValues(b)
  return 'vlx-' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export class SignalError extends Error {
  constructor(
    message: string,
    public kind: string,
  ) {
    super(message)
  }
}

/** Registers with the signalling server under `id` (or a fresh one). */
export function openPeer(id: string = newPeerId()): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const peer = new Peer(id, { ...SIGNAL_SERVER, config: { iceServers: ICE_SERVERS }, debug: 0 })
    const timer = setTimeout(() => {
      peer.destroy()
      reject(new SignalError('The sharing server did not answer. Check your connection and try again.', 'timeout'))
    }, CONNECT_TIMEOUT)
    peer.once('open', () => {
      clearTimeout(timer)
      resolve(peer)
    })
    peer.once('error', (err: Error & { type?: string }) => {
      clearTimeout(timer)
      peer.destroy()
      reject(new SignalError(signalMessage(err.type), err.type ?? 'error'))
    })
  })
}

export function signalMessage(type?: string): string {
  if (type === 'peer-unavailable') return 'The host is not online any more (the session ended, or the link is old).'
  if (type === 'unavailable-id') return 'That session id is in use. Try again.'
  if (type === 'browser-incompatible') return 'This browser cannot make peer-to-peer connections.'
  return 'Could not reach the sharing server. Check your connection and try again.'
}

/**
 * One data channel to one peer: framed messages (chunked when large), keep-alive pings and one
 * close notification, whichever way it ends.
 */
export class Link {
  readonly id: string
  private rx = new Reassembler()
  private handlers: ((m: Msg) => void)[] = []
  private closers: ((why: string) => void)[] = []
  private closed = false
  private lastSeen = Date.now()
  private ping = 0

  constructor(readonly conn: DataConnection) {
    this.id = conn.connectionId
    conn.on('data', (d) => this.receive(d))
    conn.on('close', () => this.end('closed'))
    conn.on('error', () => this.end('error'))
    const pc = conn.peerConnection
    pc?.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.end('failed')
    })
    this.ping = window.setInterval(() => {
      if (Date.now() - this.lastSeen > DEAD_AFTER) this.end('timeout')
      else this.send({ t: 'ping' })
    }, PING_EVERY)
  }

  get open() {
    return !this.closed && this.conn.open
  }

  private receive(d: unknown) {
    this.lastSeen = Date.now()
    let bytes: Uint8Array
    if (d instanceof ArrayBuffer) bytes = new Uint8Array(d)
    else if (ArrayBuffer.isView(d)) bytes = new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
    else return
    let msg: Msg | null
    try {
      msg = this.rx.push(bytes)
    } catch (e) {
      console.warn('collab: dropped a bad frame', e)
      return
    }
    if (!msg) return
    if (msg.t === 'ping') return this.send({ t: 'pong' })
    if (msg.t === 'pong') return
    for (const h of this.handlers) {
      try {
        h(msg)
      } catch (e) {
        console.error('collab: message handler failed', e)
      }
    }
  }

  onMessage(h: (m: Msg) => void) {
    this.handlers.push(h)
  }

  onClose(h: (why: string) => void) {
    this.closers.push(h)
  }

  send(msg: Msg) {
    if (!this.open) return
    for (const f of toFrames(msg)) this.conn.send(f.buffer.byteLength === f.length ? f.buffer : f.slice().buffer)
  }

  /** Closes after what is queued has gone out (best effort). */
  close(delay = 0) {
    if (this.closed) return
    setTimeout(() => {
      try {
        this.conn.close()
      } catch {
        /* already closed */
      }
      this.end('local')
    }, delay)
  }

  private end(why: string) {
    if (this.closed) return
    this.closed = true
    clearInterval(this.ping)
    try {
      this.conn.close()
    } catch {
      /* already closed */
    }
    for (const c of this.closers) c(why)
  }
}

/** Opens a data channel to `peerId`; rejects with a readable message if no direct route is found in time. */
export function connectTo(peer: Peer, peerId: string): Promise<Link> {
  return new Promise((resolve, reject) => {
    let done = false
    const conn = peer.connect(peerId, { reliable: true, serialization: 'raw' })
    const fail = (msg: string, kind: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      peer.off('error', onPeerError)
      try {
        conn.close()
      } catch {
        /* never opened */
      }
      reject(new SignalError(msg, kind))
    }
    const timer = setTimeout(() => fail("Couldn't connect directly to the host (your network may block peer-to-peer connections).", 'timeout'), CONNECT_TIMEOUT)
    const onPeerError = (err: Error & { type?: string }) => {
      if (err.type === 'peer-unavailable') fail(signalMessage(err.type), err.type)
    }
    peer.on('error', onPeerError)
    conn.once('open', () => {
      if (done) return
      done = true
      clearTimeout(timer)
      peer.off('error', onPeerError)
      resolve(new Link(conn))
    })
    conn.once('error', () => fail("Couldn't connect directly to the host (your network may block peer-to-peer connections).", 'error'))
  })
}
