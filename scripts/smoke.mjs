// End-to-end check on the live chain: create event -> buy -> signed self check-in -> reward -> badge.
import 'dotenv/config'
import { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'
import { secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import { utf8ToBytes } from '@noble/hashes/utils'
import { NET } from './net.mjs'

const contract = process.env.VITE_CONTRACT
const wallet = await DirectSecp256k1HdWallet.fromMnemonic(process.env.DEPLOYER_MNEMONIC, { prefix: NET.prefix })
const [{ address }] = await wallet.getAccounts()
const c = await SigningCosmWasmClient.connectWithSigner(NET.rpc, wallet, { gasPrice: GasPrice.fromString(NET.gasPrice) })

const doorPriv = secp256k1.utils.randomPrivateKey()
const pub = Buffer.from(secp256k1.getPublicKey(doorPriv, true)).toString('base64')
const now = Math.floor(new Date((await c.getBlock()).header.time).getTime() / 1000)

const created = await c.execute(address, contract, {
  create_event: { title: 'BeaconPass smoke test', venue: 'testnet', starts_at: now, ends_at: now + 3600, capacity: 10,
    ticket_price: '0', checkin_pubkey: pub, reward_per_attendee: '1000' },
}, 'auto', '', [{ denom: NET.denom, amount: '5000' }])
const id = Number(created.events.flatMap((e) => e.attributes).find((a) => a.key === 'event_id').value)
console.log(`event ${id} created  tx=${created.transactionHash}`)

const bought = await c.execute(address, contract, { buy_ticket: { event_id: id } }, 'auto')
console.log(`ticket  tx=${bought.transactionHash}`)

const t2 = Math.floor(new Date((await c.getBlock()).header.time).getTime() / 1000)
const window = Math.floor(t2 / 30)
const sig = secp256k1.sign(sha256(utf8ToBytes(`beaconpass:${contract}:${id}:${window}`)), doorPriv, { lowS: true })
const checked = await c.execute(address, contract, {
  check_in: { event_id: id, window, signature: Buffer.from(sig.toCompactRawBytes()).toString('base64') },
}, 'auto')
console.log(`check-in tx=${checked.transactionHash}`)

console.log(JSON.stringify(await c.queryContractSmart(contract, { badges: { owner: address } }), null, 2))
console.log(`Explorer: ${NET.explorer}`)
