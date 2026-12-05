import type { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { CONTRACT, NET } from './config'
import { getUserInfo, inMePass, sendExecuteContract } from './bridge'
import { AddressProof, signProof } from './door'
import { fetchRetry } from './http'
import { readMeId } from './status'

// ---------- contract types (mirror contracts/beacon-pass/src/state.rs) ----------

export interface BeaconEvent {
  id: number
  organizer: string
  title: string
  venue: string
  starts_at: number
  ends_at: number
  capacity: number
  ticket_price: string
  checkin_pubkey: string
  reward_per_attendee: string
  reward_pool: string
  sold: number
  attended: number
  escrow: string
  status: 'open' | 'cancelled' | 'settled'
  min_kyc_level?: number
  require_link?: boolean
}

export interface Ticket {
  paid: string
  bought_at: number
  checked_in_at: number | null
  reward_paid: string
}

export interface Badge {
  event_id: number
  title: string
  checked_in_at: number
}

// ---------- queries ----------

/** Read-only queries do not need the CosmJS signing/protobuf stack. */
async function rest<T>(path: string): Promise<T> {
  // 10 s per attempt, one retry: a stalled node becomes an error page with a retry button.
  const response = await fetchRetry(`${NET.rest}${path}`)
  const body = await response.json()
  if (!response.ok) throw new Error(body.message || `${response.status} ${response.statusText}`)
  return body as T
}

async function q<T>(msg: object): Promise<T> {
  if (!CONTRACT) throw new Error('VITE_CONTRACT 未設定，請先部署合約')
  // Encode UTF-8 before base64 so queries also support Chinese and other Unicode text.
  const bytes = new TextEncoder().encode(JSON.stringify(msg))
  const query = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  const result = await rest<{ data: T }>(
    `/cosmwasm/wasm/v1/contract/${encodeURIComponent(CONTRACT)}/smart/${encodeURIComponent(query)}`,
  )
  return result.data
}

/** Pages through a list query (the contract caps each page at 50). */
async function all<T>(key: string, field: string, extra: object, idOf: (x: T) => unknown): Promise<T[]> {
  const out: T[] = []
  let start_after: unknown
  for (;;) {
    const page = (await q<Record<string, T[]>>({ [key]: { ...extra, start_after, limit: 50 } }))[field]
    out.push(...page)
    if (page.length < 50) return out
    start_after = idOf(page[page.length - 1])
  }
}

export const listEvents = async () => (await all<BeaconEvent>('events', 'events', {}, (e) => e.id)).reverse()
export const getEvent = (id: number) => q<BeaconEvent>({ event: { event_id: id } })
export const getTicket = async (id: number, attendee: string) =>
  (await q<{ ticket: Ticket | null }>({ ticket: { event_id: id, attendee } })).ticket
export const getBadges = (owner: string) => all<Badge>('badges', 'badges', { owner }, (b) => b.event_id)

export interface Attendee {
  address: string
  ticket: Ticket
}

/** All ticket holders of an event (pages through the contract, 200 per call). */
export async function getAttendees(id: number): Promise<Attendee[]> {
  const all: Attendee[] = []
  let start_after: string | undefined
  for (;;) {
    const page = (await q<{ attendees: Attendee[] }>({ attendees: { event_id: id, start_after, limit: 200 } })).attendees
    all.push(...page)
    if (page.length < 200) return all
    start_after = page[page.length - 1].address
  }
}

export interface CheckInRecord {
  /** Sent by the attendee (`self`, or `linked` in strict mode) or by the organizer's device (`staff`). */
  method: 'self' | 'linked' | 'staff'
  /** Hash of the check-in transaction, for the block explorer. */
  hash: string
  /** MEC (umec) paid by that check-in. A refund after a cancellation deletes the ticket, not this. */
  reward: string
}

/**
 * How, and in which transaction, each attendee of `eventId` was checked in (or only `attendee`).
 * The ticket only stores the time, but every check-in tx emits `wasm.method = self | linked | staff`,
 * so this reads the node's tx index. null = index unreachable.
 */
export async function checkInRecords(eventId: number, attendee?: string): Promise<Map<string, CheckInRecord> | null> {
  const found = new Map<string, CheckInRecord>()
  // The address goes into the query string: accept bech32 characters only.
  if (attendee && !/^[a-z0-9]{10,90}$/.test(attendee)) return found
  const who = attendee ? ` AND wasm.attendee='${attendee}'` : ''
  const query = `"wasm._contract_address='${CONTRACT}' AND wasm.action='check_in' AND wasm.event_id='${eventId}'${who}"`
  try {
    for (let page = 1; page <= 20; page++) {
      const r = await fetch(`${NET.rpc}/tx_search?query=${encodeURIComponent(query)}&per_page=100&page=${page}`, {
        signal: AbortSignal.timeout(10_000),
      })
      const result = (await r.json())?.result
      if (!result) return null
      for (const tx of result.txs ?? []) {
        for (const ev of tx.tx_result?.events ?? []) {
          if (ev.type !== 'wasm') continue
          const a: Record<string, string> = Object.fromEntries((ev.attributes ?? []).map((x: any) => [x.key, x.value]))
          if (a._contract_address !== CONTRACT || a.action !== 'check_in' || a.event_id !== String(eventId) || !a.attendee) continue
          if (typeof tx.hash !== 'string') continue
          found.set(a.attendee, {
            method: a.method === 'staff' || a.method === 'linked' ? a.method : 'self',
            hash: tx.hash,
            reward: /^\d+$/.test(a.reward ?? '') ? a.reward : '0',
          })
        }
      }
      if (page * 100 >= Number(result.total_count ?? 0)) break
    }
    return found
  } catch {
    return null
  }
}

export interface Series {
  id: number
  organizer: string
  title: string
  event_ids: number[]
  threshold: number
  bonus: string
  pool: string
  closes_at: number
  claimed: number
}

export const listSeries = async () => (await all<Series>('series_list', 'series', {}, (s) => s.id)).reverse()
export const getSeries = (id: number) => q<Series>({ series: { series_id: id } })
export const getSeriesProgress = (id: number, address: string) =>
  q<{ attended: number; threshold: number; claimed: boolean }>({ series_progress: { series_id: id, address } })

export async function getBalance(address: string): Promise<string> {
  const result = await rest<{ balance: { amount: string } }>(
    `/cosmos/bank/v1beta1/balances/${encodeURIComponent(address)}/by_denom?denom=${encodeURIComponent(NET.denom)}`,
  )
  return result.balance.amount
}

/** Chain clock minus this device's clock, in seconds; updated by every successful chainTimeSeconds(). */
let clockOffset = 0
let clockKnown = false

/** Chain time, used to compute the check-in window (device clocks drift). */
export async function chainTimeSeconds(): Promise<number> {
  try {
    const result = await rest<{ block: { header: { time: string } } }>(
      '/cosmos/base/tendermint/v1beta1/blocks/latest',
    )
    const time = new Date(result.block.header.time).getTime()
    if (!Number.isFinite(time)) throw new Error('Invalid block time')
    clockOffset = (time - Date.now()) / 1000
    clockKnown = true
    return Math.floor(time / 1000)
  } catch {
    return Math.floor(Date.now() / 1000)
  }
}

/**
 * A clock that follows the chain, for "has this event started / ended" on pages that render many
 * times: one block request until the node has answered once, then the cached offset. Falls back
 * to this device's clock while the node does not answer.
 */
export async function chainClock(): Promise<() => number> {
  if (!clockKnown) await chainTimeSeconds()
  return () => Date.now() / 1000 + clockOffset
}

export const KYC_LEVELS: Record<string, number> = {
  KYC_LEVEL_NONE: 0, KYC_LEVEL_ONE: 1, KYC_LEVEL_TWO: 2, KYC_LEVEL_THREE: 3, KYC_LEVEL_FOUR: 4, KYC_LEVEL_FIVE: 5,
}

export interface MeIdStatus {
  hasMeId: boolean
  /** The node gave no usable answer, so "no ME ID" would be a guess: say so instead. */
  unknown?: boolean
  level?: number
  did?: string
  kycLevel?: string
  regionId?: string
}

/** Same endpoint the official meta-earth-js-sdk uses: GET /metaearth/did/did?address= */
export async function getMeId(address: string): Promise<MeIdStatus> {
  try {
    const r = await fetchRetry(`${NET.rest}/metaearth/did/did?address=${encodeURIComponent(address)}`)
    const a = readMeId(r.status, await r.json().catch(() => null))
    if (a.state === 'unknown') return { hasMeId: false, unknown: true }
    if (a.state === 'none') return { hasMeId: false }
    return { hasMeId: true, did: a.did, kycLevel: a.kycLevel, level: KYC_LEVELS[a.kycLevel] ?? 0, regionId: a.regionId }
  } catch {
    // Network error or timeout: the contract still decides, the screen just must not claim "no ME ID".
    return { hasMeId: false, unknown: true }
  }
}

// ---------- wallets ----------

export interface Wallet {
  kind: 'mepass' | 'dev'
  address: string
  /** Returns a tx hash (when the wallet exposes it) after the tx is included. */
  execute(msg: object, funds?: { denom: string; amount: string }[]): Promise<string>
  /**
   * Signs `text` with this address's key, proving to a door device that we own the address.
   * Missing on ME Pass, whose JSBridge only signs transactions.
   */
  prove?(text: string): Promise<AddressProof>
}

class MePassWallet implements Wallet {
  kind = 'mepass' as const
  constructor(public address: string) {}
  async execute(msg: object, funds: { denom: string; amount: string }[] = []) {
    const r = await sendExecuteContract(CONTRACT, msg as Record<string, any>, funds)
    const ok = r.authSignResult === 'SUCCESS' || r.result === true
    if (!ok) throw new Error(r.message || `簽名未完成 (${r.code ?? r.authSignResult ?? 'FAIL'})`)
    return r.txnData || ''
  }
}

const DEV_KEY = 'beaconpass.devMnemonic'

/** Testnet-only browser wallet so judges / devs can try the flow outside the ME Pass app. */
class DevWallet implements Wallet {
  kind = 'dev' as const
  private priv: Promise<Uint8Array> | null = null
  private constructor(public address: string, private client: SigningCosmWasmClient, private secret: string) {}
  async prove(text: string) {
    this.priv ??= privateKeyOf(this.secret)
    return signProof(await this.priv, text)
  }
  static async load(): Promise<DevWallet> {
    // Only reached by getWallet() outside ME Pass, after the mainnet guard.
    const [{ SigningCosmWasmClient }, { DirectSecp256k1HdWallet }, { GasPrice }] = await Promise.all([
      import('@cosmjs/cosmwasm-stargate'),
      import('@cosmjs/proto-signing'),
      import('@cosmjs/stargate'),
    ])
    let secret = localStorage.getItem(DEV_KEY)
    if (!secret) {
      secret = (await DirectSecp256k1HdWallet.generate(12, { prefix: NET.prefix })).mnemonic
      localStorage.setItem(DEV_KEY, secret)
    }
    const w = await signerOf(secret)
    const [acc] = await w.getAccounts()
    rememberDevWallet(acc.address, secret)
    const client = await SigningCosmWasmClient.connectWithSigner(NET.rpc, w, {
      gasPrice: GasPrice.fromString(NET.gasPrice),
    })
    return new DevWallet(acc.address, client, secret)
  }
  async execute(msg: object, funds: { denom: string; amount: string }[] = []) {
    // Simulate first: a tx the contract would reject (no ME ID, expired code…) fails here,
    // before the user is asked to sign and before any fee is spent.
    const encoded = {
      typeUrl: '/cosmwasm.wasm.v1.MsgExecuteContract',
      value: { sender: this.address, contract: CONTRACT, msg: new TextEncoder().encode(JSON.stringify(msg)), funds },
    }
    const simulate = () => this.client.simulate(this.address, [encoded], 'BeaconPass')
    const gas = Math.ceil((await simulate()) * 1.4)
    const price = Number.parseFloat(NET.gasPrice)
    // ME Hub also enforces a minimum fee of 10000umec per tx.
    const feeAmount = String(Math.max(10_000, Math.ceil(gas * price)))
    const asked = Date.now()
    if (confirmSign && !(await confirmSign({ msg: msg as Record<string, unknown>, funds, fee: feeAmount, from: this.address }))) {
      throw new Error(SIGN_CANCELLED)
    }
    // The prompt may have sat open long enough for things to change (a door code expiring, the
    // event ending): check again so a doomed tx fails here instead of burning the fee on chain.
    if (Date.now() - asked > 10_000) await simulate()
    const fee = { amount: [{ denom: NET.denom, amount: feeAmount }], gas: String(gas) }
    const r = await this.client.execute(this.address, CONTRACT, msg, fee, 'BeaconPass', funds)
    return r.transactionHash
  }
}

/** What the test wallet is about to sign (shown in the confirm sheet, like ME Pass's own prompt). */
export interface SignRequest {
  msg: Record<string, unknown>
  funds: { denom: string; amount: string }[]
  fee: string
  from: string
}
export const SIGN_CANCELLED = 'sign cancelled by user'
let confirmSign: ((r: SignRequest) => Promise<boolean>) | null = null
/** The UI registers this; the test wallet awaits it before broadcasting. */
export function setSignConfirm(fn: (r: SignRequest) => Promise<boolean>) {
  confirmSign = fn
}

let walletPromise: Promise<Wallet> | null = null

export function getWallet(): Promise<Wallet> {
  if (!walletPromise) {
    walletPromise = (async () => {
      if (inMePass()) {
        const info = await getUserInfo()
        if (!info.address) throw new Error('無法取得 ME Pass 地址')
        return new MePassWallet(info.address)
      }
      if (NET.chainId === 'me-chain') throw new Error('主網請在 ME Pass App 內開啟')
      return DevWallet.load()
    })()
    walletPromise.catch(() => (walletPromise = null))
  }
  return walletPromise
}

/** The current test wallet's secret: a mnemonic, or a hex private key if one was imported. */
export function exportDevMnemonic(): string | null {
  return localStorage.getItem(DEV_KEY)
}

// A test wallet's secret is either a BIP-39 mnemonic or a raw secp256k1 private key (64 hex chars).
const HEX_KEY = /^(0x)?[0-9a-f]{64}$/i
export const isPrivateKey = (secret: string) => HEX_KEY.test(secret.trim())

function normalizeSecret(secret: string): string {
  const t = secret.trim()
  return HEX_KEY.test(t) ? t.replace(/^0x/i, '').toLowerCase() : t.toLowerCase().split(/\s+/).join(' ')
}

async function signerOf(secret: string) {
  const { DirectSecp256k1HdWallet, DirectSecp256k1Wallet } = await import('@cosmjs/proto-signing')
  if (!HEX_KEY.test(secret)) return DirectSecp256k1HdWallet.fromMnemonic(secret, { prefix: NET.prefix })
  const key = Uint8Array.from(secret.match(/../g)!.map((h) => Number.parseInt(h, 16)))
  return DirectSecp256k1Wallet.fromKey(key, NET.prefix)
}

/** The raw key behind a test wallet: the same one DirectSecp256k1HdWallet derives (m/44'/118'/0'/0/0). */
async function privateKeyOf(secret: string): Promise<Uint8Array> {
  if (HEX_KEY.test(secret)) return Uint8Array.from(secret.match(/../g)!.map((h) => Number.parseInt(h, 16)))
  const { Bip39, EnglishMnemonic, Slip10, Slip10Curve, stringToPath } = await import('@cosmjs/crypto')
  const seed = await Bip39.mnemonicToSeed(new EnglishMnemonic(secret))
  return Slip10.derivePath(Slip10Curve.Secp256k1, seed, stringToPath("m/44'/118'/0'/0/0")).privkey
}

/** Validates a mnemonic or private key without saving it; returns the address it would load. */
export async function devAddressOf(secret: string): Promise<string> {
  try {
    const w = await signerOf(normalizeSecret(secret))
    return (await w.getAccounts())[0].address
  } catch {
    throw new Error('格式不正確：請貼 12／24 個英文單字的助記詞，或 64 位十六進位的私鑰')
  }
}

/** Replaces this browser's test wallet (testnet only). The page must reload afterwards. */
export async function importDevSecret(secret: string): Promise<string> {
  if (NET.chainId === 'me-chain') throw new Error('主網不支援測試錢包')
  const address = await devAddressOf(secret)
  const normalized = normalizeSecret(secret)
  localStorage.setItem(DEV_KEY, normalized)
  rememberDevWallet(address, normalized)
  walletPromise = null
  return address
}

export interface MainnetFootprint {
  /** false when mainnet couldn't be reached (only the dev server proxies it; see vite.config.ts). */
  checked: boolean
  /** The address has an account on mainnet, i.e. it has received MEC there at some point. */
  used: boolean
  balance?: string
  meId?: boolean
}

/**
 * A key works on both networks, so "is this a testnet wallet?" can only be answered by looking
 * at mainnet: an address with an account, a balance or a ME ID there is someone's real wallet.
 * Mainnet REST is plain HTTP without CORS, so the browser goes through the dev server's proxy.
 */
export async function mainnetFootprint(address: string): Promise<MainnetFootprint> {
  const base = '/mainnet-rest'
  const get = async (path: string) => {
    const r = await fetch(base + path, { signal: AbortSignal.timeout(8000) })
    if (!r.headers.get('content-type')?.includes('json')) throw new Error('no mainnet proxy')
    return { status: r.status, body: await r.json() }
  }
  const a = encodeURIComponent(address)
  try {
    const [acc, bal, did] = await Promise.all([
      get(`/cosmos/auth/v1beta1/accounts/${a}`),
      get(`/cosmos/bank/v1beta1/balances/${a}/by_denom?denom=${encodeURIComponent(NET.denom)}`),
      get(`/metaearth/did/did?address=${a}`).catch(() => null),
    ])
    if (acc.status >= 500 || bal.status >= 500) throw new Error('mainnet unavailable')
    const balance: string = bal.body?.balance?.amount ?? '0'
    const meId = !!did?.body?.info?.did
    const used = acc.status === 200 && !!acc.body?.account
    return { checked: true, used: used || BigInt(balance) > 0n || meId, balance, meId }
  } catch {
    return { checked: false, used: false }
  }
}

// Every test wallet this browser has used, so switching never loses one (testnet only;
// lives in the same per-origin localStorage as the current wallet).
const DEV_LIST = 'beaconpass.devWallets'

export interface SavedWallet {
  address: string
  /** Mnemonic, or hex private key for an imported key (field name kept for stored data). */
  mnemonic: string
}

export function listDevWallets(): SavedWallet[] {
  try {
    const v = JSON.parse(localStorage.getItem(DEV_LIST) || '[]')
    return Array.isArray(v) ? v.filter((w) => typeof w?.address === 'string' && typeof w?.mnemonic === 'string') : []
  } catch {
    return []
  }
}

function rememberDevWallet(address: string, mnemonic: string) {
  const list = listDevWallets()
  if (list.some((w) => w.address === address)) return
  list.push({ address, mnemonic })
  localStorage.setItem(DEV_LIST, JSON.stringify(list))
}

/** Drops a saved wallet from this browser's list. The wallet in use can't be removed. */
export function forgetDevWallet(address: string) {
  const current = localStorage.getItem(DEV_KEY)
  const list = listDevWallets()
  if (list.some((w) => w.address === address && w.mnemonic === current)) throw new Error('不能移除正在使用的錢包')
  localStorage.setItem(DEV_LIST, JSON.stringify(list.filter((w) => w.address !== address)))
}

/** Switches to a saved wallet, or to a brand-new one when `mnemonic` is null. Reload afterwards. */
export async function switchDevWallet(mnemonic: string | null): Promise<string> {
  if (mnemonic) return importDevSecret(mnemonic)
  if (NET.chainId === 'me-chain') throw new Error('主網不支援測試錢包')
  const { DirectSecp256k1HdWallet } = await import('@cosmjs/proto-signing')
  const w = await DirectSecp256k1HdWallet.generate(12, { prefix: NET.prefix })
  const [acc] = await w.getAccounts()
  localStorage.setItem(DEV_KEY, w.mnemonic)
  rememberDevWallet(acc.address, w.mnemonic)
  walletPromise = null
  return acc.address
}
