/**
 * On-site direct link between the door device and an attendee's phone.
 *
 * A WebRTC data channel set up by a two-way QR handshake, with no server involved.
 * No STUN/TURN servers are configured, so only host (LAN) candidates exist: if the two devices
 * are not on the same network the connection never forms. Once open, round-trip pings show
 * the phone is a few milliseconds away (a relayed connection is far slower).
 *
 * Real-device results (11/11): same hotspot connects, median RTT 7 ms; phone on mobile data never connects.
 */

export interface Compact {
  u: string // ice-ufrag
  p: string // ice-pwd
  f: string // dtls fingerprint (sha-256)
  s: string // setup role
  c: string[] // candidate lines (without "a=")
}

export const RTC_CONFIG: RTCConfiguration = { iceServers: [] }
export const OFFER_PREFIX = 'BPLINK:'
export const ANSWER_PREFIX = 'BPLINKA:'
/** Median RTT above this is treated as "not on site". Measured on site: 7 ms. */
export const MAX_MEDIAN_RTT_MS = 30

export function compact(sdp: string): Compact {
  const get = (re: RegExp) => (sdp.match(re) || [])[1] || ''
  return {
    u: get(/a=ice-ufrag:(.+)/).trim(),
    p: get(/a=ice-pwd:(.+)/).trim(),
    f: get(/a=fingerprint:sha-256 (.+)/).trim(),
    s: get(/a=setup:(.+)/).trim(),
    c: (sdp.match(/a=candidate:.+/g) || []).map((l) => l.slice(2).trim()).filter((l) => / udp /i.test(l)),
  }
}

export function expand(c: Compact, type: 'offer' | 'answer'): RTCSessionDescriptionInit {
  const lines = [
    'v=0',
    'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${c.u}`,
    `a=ice-pwd:${c.p}`,
    'a=ice-options:trickle',
    `a=fingerprint:sha-256 ${c.f}`,
    `a=setup:${c.s}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    ...c.c.map((l) => `a=${l}`),
    '',
  ]
  return { type, sdp: lines.join('\r\n') }
}

/** Wait until ICE gathering is complete so every LAN candidate is in the QR (there is no trickle channel). */
export function gathered(pc: RTCPeerConnection, ms = 4000) {
  return new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve()
    const t = setTimeout(resolve, ms)
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t)
        resolve()
      }
    })
  })
}

export function median(xs: number[]) {
  if (!xs.length) return Infinity
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

export function send(ch: RTCDataChannel, msg: object) {
  if (ch.readyState === 'open') ch.send(JSON.stringify(msg))
}

/** Resolves with the next message that `pick` accepts (non-undefined), or rejects after `ms`. */
export function nextMessage<T>(ch: RTCDataChannel, pick: (m: any) => T | undefined, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      ch.removeEventListener('message', on)
      reject(new Error('link timeout'))
    }, ms)
    const on = (ev: MessageEvent) => {
      let m: any
      try {
        m = JSON.parse(ev.data)
      } catch {
        return
      }
      const v = pick(m)
      if (v !== undefined) {
        clearTimeout(t)
        ch.removeEventListener('message', on)
        resolve(v)
      }
    }
    ch.addEventListener('message', on)
  })
}

export function opened(ch: RTCDataChannel, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ch.readyState === 'open') return resolve()
    const t = setTimeout(() => reject(new Error('link timeout')), ms)
    ch.addEventListener('open', () => {
      clearTimeout(t)
      resolve()
    })
  })
}

// ---------- door side ----------

export interface DoorOffer {
  id: string
  pc: RTCPeerConnection
  ch: RTCDataChannel
  payload: string
  createdAt: number
}

export async function makeOffer(eventId: number): Promise<DoorOffer> {
  const pc = new RTCPeerConnection(RTC_CONFIG)
  const ch = pc.createDataChannel('beacon', { ordered: true })
  await pc.setLocalDescription(await pc.createOffer())
  await gathered(pc)
  const id = Math.random().toString(36).slice(2, 8)
  const payload = OFFER_PREFIX + JSON.stringify({ v: 1, e: eventId, i: id, ...compact(pc.localDescription!.sdp) })
  return { id, pc, ch, payload, createdAt: Date.now() }
}

/** Door pings the phone `n` times and returns round-trip samples in ms. */
export async function measureRtt(ch: RTCDataChannel, n = 10): Promise<number[]> {
  const samples: number[] = []
  for (let k = 0; k < n; k++) {
    const t0 = performance.now()
    send(ch, { ping: k })
    await nextMessage(ch, (m) => (m.pong === k ? true : undefined), 3000)
    samples.push(performance.now() - t0)
  }
  return samples
}

// ---------- phone side ----------

export interface ParsedOffer extends Compact {
  e: number
  i: string
}

export function parseOffer(text: string): ParsedOffer | null {
  if (!text.startsWith(OFFER_PREFIX)) return null
  try {
    const o = JSON.parse(text.slice(OFFER_PREFIX.length))
    return o && typeof o.e === 'number' && o.i ? o : null
  } catch {
    return null
  }
}

export async function answerOffer(offer: ParsedOffer) {
  const pc = new RTCPeerConnection(RTC_CONFIG)
  const channel = new Promise<RTCDataChannel>((resolve) => {
    pc.ondatachannel = (ev) => resolve(ev.channel)
  })
  await pc.setRemoteDescription(expand(offer, 'offer'))
  await pc.setLocalDescription(await pc.createAnswer())
  await gathered(pc)
  const payload = ANSWER_PREFIX + JSON.stringify({ i: offer.i, ...compact(pc.localDescription!.sdp) })
  return { pc, channel, payload }
}

/** Phone answers every ping immediately so the door can measure the round trip. */
export function autoPong(ch: RTCDataChannel) {
  ch.addEventListener('message', (ev) => {
    try {
      const m = JSON.parse(ev.data)
      if (m.ping !== undefined) send(ch, { pong: m.ping })
    } catch {
      /* ignore */
    }
  })
}
