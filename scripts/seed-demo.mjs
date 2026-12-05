// Seeds Demo data on the live ME testnet, so the dashboard, series page and badges have real on-chain content for the video.
//
//   npm run seed-demo
//
// Every title starts with 【示範】 and uses no real club or venue name: this is script-made demo data, and the
// shared contract's event list is public. After running, add the new ids to DEMO.seededEvents / seededSeries in
// app/src/config.ts so the pages label them. Events cannot be deleted: rehearse against another contract first.
// Needs: DEPLOYER_MNEMONIC + VITE_CONTRACT in .env, and ~2 testnet MEC on the deployer.
// The official faucet (https://www.mec.me/zh-TW/faucet) gives 2 MEC per address per day, so amounts are small.
// Creates (organizer = deployer):
//   A. "期末黑客分享會": live now, free, 0.05 MEC attendance reward, pool 0.3 MEC; 6 demo attendees register, 5 check in
//   B. "區塊鏈讀書會 #3": tomorrow, 0.1 MEC ticket; 3 attendees buy
//   C. "ME ID 實名限定場": KYC 2+, used in the video to show a wallet without ME ID being blocked
//   Series "資訊社 期末系列": A + B, attend 2, bonus 0.1 MEC, pool 0.3 MEC
// Writes demo-seed.local.json (git-ignored): door key for A (import it in door mode), demo wallet indexes, tx hashes.
import 'dotenv/config'
import fs from 'node:fs'
import { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'
import { stringToPath } from '@cosmjs/crypto'
import { secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import { NET } from './net.mjs'

const MEC = (n) => String(Math.round(n * 1e8))
const coins = (n) => [{ denom: NET.denom, amount: MEC(n) }]
const N_ATTENDEES = Number(process.env.DEMO_ATTENDEES || 6)
const N_CHECKIN = Math.min(N_ATTENDEES, Number(process.env.DEMO_CHECKINS || 5))
const N_BUY_B = Math.min(N_ATTENDEES, 3)
const FUND_EACH = 0.2 // MEC per demo wallet: one 0.1 ticket + ~0.01 fees per tx (gas price 0.02umec)
const TICKET_B = 0.1
const REWARD_A = 0.05
const POOL_A = 0.3
const SERIES_BONUS = 0.1
const SERIES_POOL = 0.3

const contract = process.env.VITE_CONTRACT
const mnemonic = process.env.DEPLOYER_MNEMONIC
if (!contract || !mnemonic) throw new Error('Run `npm run keygen` and `npm run deploy` first')

const gasPrice = GasPrice.fromString(NET.gasPrice)
const path = (i) => stringToPath(`m/44'/118'/0'/0/${i}`)
const connect = async (i) => {
  const w = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: NET.prefix, hdPaths: [path(i)] })
  const [{ address }] = await w.getAccounts()
  return { address, client: await SigningCosmWasmClient.connectWithSigner(NET.rpc, w, { gasPrice }) }
}

const log = []
const record = (label, r) => {
  // signAndBroadcast returns failed txs instead of throwing; stop rather than record a failure as success.
  if (r.code) throw new Error(`${label} failed (code ${r.code}) ${r.transactionHash}: ${r.rawLog}`)
  log.push({ label, tx: r.transactionHash, height: r.height })
  console.log(`${label.padEnd(36)} ${r.transactionHash}`)
  return r
}
const attr = (r, key) => r.events.flatMap((e) => e.attributes).find((a) => a.key === key)?.value
const chainNow = async (c) => Math.floor(new Date((await c.getBlock()).header.time).getTime() / 1000)

const org = await connect(0)
const bal = await org.client.getBalance(org.address, NET.denom)
const need = N_ATTENDEES * FUND_EACH + POOL_A + SERIES_POOL + 0.05 // + organizer fees (min gas price 0.02umec, fees are tiny)
console.log(`organizer ${org.address}  balance ${(Number(bal.amount) / 1e8).toFixed(2)} MEC (need ~${need})`)
if (Number(bal.amount) < Number(MEC(need))) throw new Error('Not enough testnet MEC on the deployer')

// --- events ---
const doorPriv = secp256k1.utils.randomPrivateKey()
const doorPub = Buffer.from(secp256k1.getPublicKey(doorPriv, true)).toString('base64')
const otherPub = Buffer.from(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true)).toString('base64')
let now = await chainNow(org.client)

const create = async (label, msg, funds = []) =>
  Number(attr(record(label, await org.client.execute(org.address, contract, { create_event: msg }, 'auto', '', funds)), 'event_id'))

const evA = await create('create event A (live, reward)', {
  title: '【示範】期末成果分享會', venue: '示範場地 A',
  starts_at: now - 300, ends_at: now + 3 * 3600, capacity: 40,
  ticket_price: '0', checkin_pubkey: doorPub, reward_per_attendee: MEC(REWARD_A), min_kyc_level: 0,
}, coins(POOL_A))
const evB = await create('create event B (paid, tomorrow)', {
  title: '【示範】讀書會 #3', venue: '示範場地 B',
  starts_at: now + 86400, ends_at: now + 86400 + 2 * 3600, capacity: 30,
  ticket_price: MEC(TICKET_B), checkin_pubkey: otherPub, reward_per_attendee: '0', min_kyc_level: 0,
})
const evC = await create('create event C (ME ID only)', {
  title: '【示範】ME ID 實名限定場', venue: '線上',
  starts_at: now + 2 * 86400, ends_at: now + 2 * 86400 + 3600, capacity: 100,
  ticket_price: '0', checkin_pubkey: otherPub, reward_per_attendee: '0', min_kyc_level: 2,
})
const series = Number(attr(record('create series (A+B)', await org.client.execute(org.address, contract, {
  create_series: { title: '【示範】期末系列', threshold: 2, bonus: MEC(SERIES_BONUS), closes_at: now + 30 * 86400, event_ids: [evA, evB] },
}, 'auto', '', coins(SERIES_POOL))), 'series_id'))

// --- fund demo attendees in one tx ---
const attendees = []
for (let i = 1; i <= N_ATTENDEES; i++) attendees.push(await connect(i))
record(`fund ${N_ATTENDEES} demo wallets`, await org.client.signAndBroadcast(org.address, attendees.map((a) => ({
  typeUrl: '/cosmos.bank.v1beta1.MsgSend',
  value: { fromAddress: org.address, toAddress: a.address, amount: coins(FUND_EACH) },
})), 'auto'))

// --- tickets ---
for (const [i, a] of attendees.entries()) {
  record(`#${i + 1} register A`, await a.client.execute(a.address, contract, { buy_ticket: { event_id: evA } }, 'auto'))
  if (i < N_BUY_B) record(`#${i + 1} buy B (${TICKET_B} MEC)`, await a.client.execute(a.address, contract, { buy_ticket: { event_id: evB } }, 'auto', '', coins(TICKET_B)))
}

// --- signed self check-in at the "door", spread over time for the histogram ---
for (const [i, a] of attendees.slice(0, N_CHECKIN).entries()) {
  now = await chainNow(a.client)
  const window = Math.floor(now / 30)
  const sig = secp256k1.sign(sha256(utf8ToBytes(`beaconpass:${contract}:${evA}:${window}`)), doorPriv, { lowS: true })
  record(`#${i + 1} check in A (+${REWARD_A} MEC)`, await a.client.execute(a.address, contract, {
    check_in: { event_id: evA, window, signature: Buffer.from(sig.toCompactRawBytes()).toString('base64') },
  }, 'auto'))
  await new Promise((r) => setTimeout(r, 4000))
}

// --- a wallet without ME ID is blocked from event C (expected failure, shown in the video) ---
try {
  await attendees[0].client.execute(attendees[0].address, contract, { buy_ticket: { event_id: evC } }, 'auto')
  console.log('WARNING: event C accepted a wallet without ME ID')
} catch (e) {
  const m = String(e.message).match(/ME ID verification required[^:]*/)
  if (!m) throw e // anything other than the expected KYC rejection is a real failure
  console.log(`event C blocked wallet without ME ID: ${m[0]}`)
}

const out = {
  network: NET.chainId, contract, organizer: org.address,
  events: { A: evA, B: evB, C: evC }, series,
  doorKeyForA: `bpdoor:${bytesToHex(doorPriv)}`,
  demoWallets: attendees.map((a, i) => ({ hdIndex: i + 1, address: a.address })),
  txs: log, seededAt: new Date().toISOString(),
}
fs.writeFileSync(new URL('../demo-seed.local.json', import.meta.url), JSON.stringify(out, null, 2))
console.log(`\nDone. Dashboard: #/dash/${evA}  Series: #/series/${series}`)
console.log('Saved demo-seed.local.json (contains the door key for event A; testnet only, git-ignored).')
console.log(`Explorer: ${NET.explorer}`)
