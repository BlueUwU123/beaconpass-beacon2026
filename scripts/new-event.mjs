// Create a live test event (starts now, lasts HOURS) with a fresh door key, organizer = deployer.
//
//   npm run new-event -- "活動名稱" [hours=6] [strict] [kyc1|kyc2]
//
// strict = 嚴格模式（區網直連）；kyc1 / kyc2 = 只有 ME ID 達該 KYC 等級的地址能報名。
// Prints the event id and the door key (bpdoor:...) to import on the door device,
// and appends them to test-events.local.json (git-ignored).
import 'dotenv/config'
import fs from 'node:fs'
import { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'
import { secp256k1 } from '@noble/curves/secp256k1'
import { bytesToHex } from '@noble/hashes/utils'
import { NET } from './net.mjs'

const title = process.argv[2] || 'BeaconPass 現場測試'
const hours = Number(process.argv[3] || 6)
const flags = process.argv.slice(4)
const strict = flags.includes('strict')
const kyc = Number((flags.find((f) => /^kyc[1-5]$/.test(f)) || 'kyc0').slice(3))
const REWARD = '1000000' // 0.01 MEC per attendee
const POOL = '5000000' // 0.05 MEC

// Read the key file BEFORE spending MEC, so a broken file can't lose the new door key afterwards.
const file = new URL('../test-events.local.json', import.meta.url)
let list = []
if (fs.existsSync(file)) {
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) {
    throw new Error(`test-events.local.json is not valid JSON; fix or move it first (${e.message})`)
  }
}

const contract = process.env.VITE_CONTRACT
const wallet = await DirectSecp256k1HdWallet.fromMnemonic(process.env.DEPLOYER_MNEMONIC, { prefix: NET.prefix })
const [{ address }] = await wallet.getAccounts()
const c = await SigningCosmWasmClient.connectWithSigner(NET.rpc, wallet, { gasPrice: GasPrice.fromString(NET.gasPrice) })
const now = Math.floor(new Date((await c.getBlock()).header.time).getTime() / 1000)

const priv = secp256k1.utils.randomPrivateKey()
const pub = Buffer.from(secp256k1.getPublicKey(priv, true)).toString('base64')
const r = await c.execute(address, contract, {
  create_event: {
    title, venue: '現場測試', starts_at: now - 60, ends_at: now + hours * 3600, capacity: 50,
    ticket_price: '0', checkin_pubkey: pub, reward_per_attendee: REWARD, min_kyc_level: kyc, require_link: strict,
  },
}, 'auto', '', [{ denom: NET.denom, amount: POOL }])
const id = Number(r.events.flatMap((e) => e.attributes).find((a) => a.key === 'event_id').value)
const doorKey = `bpdoor:${bytesToHex(priv)}`

list.push({ id, title, endsAt: new Date((now + hours * 3600) * 1000).toISOString(), doorKey, tx: r.transactionHash })
fs.writeFileSync(file, JSON.stringify(list, null, 2))

console.log(`event #${id} "${title}"${kyc ? ` (ME ID KYC ${kyc}+)` : ''} live until ${new Date((now + hours * 3600) * 1000).toLocaleString('zh-TW')}`)
console.log(`tx ${r.transactionHash}`)
console.log(`door key (import on the door page): ${doorKey}`)
