/**
 * Door device key: signs a rotating check-in code every WINDOW_SECONDS.
 * Payload format must match `checkin_payload` in the contract:
 *   "beaconpass:{contract}:{event_id}:{window}" -> sha256 -> secp256k1 (compact 64 bytes, low-S)
 */
import { toBech32 } from '@cosmjs/encoding'
import { secp256k1 } from '@noble/curves/secp256k1'
import { ripemd160 } from '@noble/hashes/ripemd160'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils'
import { CONTRACT, NET, WINDOW_SECONDS } from './config'

const STORE = 'beaconpass.doorKeys' // { [pubkeyBase64]: privHex }

function loadKeys(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '{}')
  } catch {
    return {}
  }
}

export function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}
export function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromB64url(s: string): string {
  const t = s.replace(/-/g, '+').replace(/_/g, '/')
  return t + '='.repeat((4 - (t.length % 4)) % 4)
}

/** Create a new door key and remember it on this device. Returns the base64 compressed pubkey. */
export function newDoorKey(): string {
  const priv = secp256k1.utils.randomPrivateKey()
  const pub = b64(secp256k1.getPublicKey(priv, true))
  const keys = loadKeys()
  keys[pub] = bytesToHex(priv)
  localStorage.setItem(STORE, JSON.stringify(keys))
  return pub
}

export function hasDoorKey(pubB64: string): boolean {
  return !!loadKeys()[pubB64]
}

/** Backup string to move the door role to another phone / laptop. */
export function exportDoorKey(pubB64: string): string | null {
  const k = loadKeys()[pubB64]
  return k ? `bpdoor:${k}` : null
}

export function importDoorKey(backup: string): string {
  const hex = backup.trim().replace(/^bpdoor:/, '')
  const priv = hexToBytes(hex)
  const pub = b64(secp256k1.getPublicKey(priv, true))
  const keys = loadKeys()
  keys[pub] = hex
  localStorage.setItem(STORE, JSON.stringify(keys))
  return pub
}

export function currentWindow(nowSeconds = Date.now() / 1000): number {
  return Math.floor(nowSeconds / WINDOW_SECONDS)
}

export function signWindow(pubB64: string, eventId: number, window: number): string {
  const priv = loadKeys()[pubB64]
  if (!priv) throw new Error('這台裝置沒有此活動的門口金鑰')
  const hash = sha256(utf8ToBytes(`beaconpass:${CONTRACT}:${eventId}:${window}`))
  const sig = secp256k1.sign(hash, hexToBytes(priv), { lowS: true })
  return b64url(sig.toCompactRawBytes())
}

/**
 * Check a normal-mode door code locally before spending any fee (e.g. a walk-in registration):
 * same payload, hash and curve as `check_in` in the contract.
 */
export function verifyWindowCode(pubB64: string, eventId: number, window: number, sigB64url: string): boolean {
  try {
    const pub = Uint8Array.from(atob(pubB64), (c) => c.charCodeAt(0))
    const sig = Uint8Array.from(atob(fromB64url(sigB64url)), (c) => c.charCodeAt(0))
    const hash = sha256(utf8ToBytes(`beaconpass:${CONTRACT}:${eventId}:${window}`))
    return secp256k1.verify(sig, hash, pub)
  } catch {
    return false
  }
}

/** Strict mode: a code only `attendee` can use. Must match `linked_payload` in the contract. */
export function signLinked(pubB64: string, eventId: number, window: number, attendee: string): string {
  const priv = loadKeys()[pubB64]
  if (!priv) throw new Error('這台裝置沒有此活動的門口金鑰')
  const hash = sha256(utf8ToBytes(`beaconpass-link:${CONTRACT}:${eventId}:${window}:${attendee}`))
  return b64(secp256k1.sign(hash, hexToBytes(priv), { lowS: true }).toCompactRawBytes())
}

// ---------- address proofs ----------
// The door must not take an attendee's word for their address: otherwise someone on site could
// send a friend's address and get a code only that (absent) friend can use. The attendee's wallet
// signs a text with the address's own key; the door checks the signature and that the public key
// hashes to that address (standard Cosmos: bech32(ripemd160(sha256(compressed pubkey)))).

/** Strict-mode hello: binds the door's one-time challenge to this address. */
export const helloText = (eventId: number, challenge: string, address: string) =>
  `beaconpass-hello:${CONTRACT}:${eventId}:${challenge}:${address}`
/** Ticket QR for staff check-in: valid for the current 30-second window only. */
export const ticketText = (eventId: number, window: number, address: string) =>
  `beaconpass-ticket:${CONTRACT}:${eventId}:${window}:${address}`

export interface AddressProof {
  /** Compressed secp256k1 public key, base64. */
  pub: string
  /** Compact 64-byte signature over sha256(text), base64. */
  sig: string
}

export function signProof(priv: Uint8Array, text: string): AddressProof {
  return {
    pub: b64(secp256k1.getPublicKey(priv, true)),
    sig: b64(secp256k1.sign(sha256(utf8ToBytes(text)), priv, { lowS: true }).toCompactRawBytes()),
  }
}

export function addressOfPubkey(pub: Uint8Array): string {
  return toBech32(NET.prefix, ripemd160(sha256(pub)))
}

/** True when `proof` was made by the key that owns `address`, over exactly `text`. */
export function verifyProof(address: string, text: string, proof: AddressProof | undefined): boolean {
  try {
    if (!proof || typeof proof.pub !== 'string' || typeof proof.sig !== 'string') return false
    const pub = Uint8Array.from(atob(proof.pub), (c) => c.charCodeAt(0))
    const sig = Uint8Array.from(atob(proof.sig), (c) => c.charCodeAt(0))
    return addressOfPubkey(pub) === address && secp256k1.verify(sig, sha256(utf8ToBytes(text)), pub)
  } catch {
    return false
  }
}

/** Random one-time challenge for a strict-mode link. */
export function newChallenge(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(16)))
}

/** The URL encoded in the door QR. Opening it (in ME Pass or any browser) performs self check-in. */
export function checkinUrl(eventId: number, window: number, sig: string): string {
  const base = location.href.split('#')[0]
  return `${base}#/checkin?e=${eventId}&w=${window}&s=${sig}`
}
