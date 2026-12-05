// Is the on-chain ME ID gate live yet? (ME Hub needs the version with openmetaearth/me-hub #1491.)
//
//   npm run check-kyc                 # uses a known testnet address that has an ME ID
//   npm run check-kyc -- me1abc...    # check specific addresses
//
// Prints the node version, then for each address: what the contract sees from x/did (did_debug)
// and the KYC level the contract will enforce (kyc_level). Read-only: sends no transactions.
import 'dotenv/config'
import { readFileSync } from 'node:fs'
import { NET } from './net.mjs'

// Same default as the app: without VITE_CONTRACT, read the contract deployed on testnet.
const deployed = JSON.parse(readFileSync(new URL('../docs/deployment.json', import.meta.url), 'utf8'))
const contract = process.env.VITE_CONTRACT || (NET.chainId === deployed.network ? deployed.contract : '')
if (!contract) throw new Error('VITE_CONTRACT is not set; run `npm run deploy` first')

// Has KYC_LEVEL_TWO on testnet (seen 2026-11-09 via /metaearth/did/did).
const KNOWN_ME_ID = 'me1wdywsn9emstjgz4tqe2vnmea82mjtalsxx42ns'
const addresses = process.argv.slice(2).length ? process.argv.slice(2) : [KNOWN_ME_ID]

const get = async (path) => {
  const r = await fetch(`${NET.rest}${path}`)
  const body = await r.json().catch(() => ({}))
  // x/did answers 404/500 for "no ME ID"; anything else non-OK is a real error.
  if (!r.ok && !/did|not found/i.test(body?.message || '')) throw new Error(`${path}: HTTP ${r.status} ${body?.message || ''}`)
  return body
}
const smart = (msg) =>
  get(`/cosmwasm/wasm/v1/contract/${contract}/smart/${Buffer.from(JSON.stringify(msg)).toString('base64')}`)

const node = await get('/cosmos/base/tendermint/v1beta1/node_info')
const v = node.application_version || {}
console.log(`network ${NET.chainId}  node ${v.name} ${v.version} (${(v.git_commit || '').slice(0, 10)})`)
console.log(`contract ${contract}\n`)

let live = false
for (const address of addresses) {
  const rest = await get(`/metaearth/did/did?address=${address}`)
  const debug = (await smart({ did_debug: { address } })).data
  const level = (await smart({ kyc_level: { address } })).data
  const restLevel = rest?.info?.kycLevel ?? 'no ME ID'
  console.log(address)
  console.log(`  REST x/did      : ${restLevel}${rest?.info?.status ? ` (${rest.info.status})` : ''}`)
  console.log(`  contract sees   : ${String(debug).slice(0, 160)}`)
  console.log(`  contract level  : ${level}\n`)
  // Live = the chain lets the contract query x/did: either data came back, or x/did itself answered with
  // an error (no ME ID → "codespace: did, code: 111"). Other errors (disabled / unsupported path) = not usable.
  if (typeof debug === 'string' && (debug.startsWith('ok ') || /^err .*(codespace: did|not found)/i.test(debug))) live = true
}

console.log(
  live
    ? '✅ On-chain ME ID gate is LIVE: the contract can read x/did. Events with min_kyc_level now enforce it.'
    : '⏳ Not live yet: the chain still rejects the contract query (waiting for the ME Hub upgrade with #1491).',
)
