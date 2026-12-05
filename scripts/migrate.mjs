// Upgrade the deployed contract in place: upload artifacts/beacon_pass.wasm, then migrate
// VITE_CONTRACT to the new code (same address, all events/tickets/badges kept).
//
//   npm run migrate
import 'dotenv/config'
import fs from 'node:fs'
import { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'
import { NET } from './net.mjs'

const contract = process.env.VITE_CONTRACT
const wallet = await DirectSecp256k1HdWallet.fromMnemonic(process.env.DEPLOYER_MNEMONIC, { prefix: NET.prefix })
const [{ address }] = await wallet.getAccounts()
const c = await SigningCosmWasmClient.connectWithSigner(NET.rpc, wallet, { gasPrice: GasPrice.fromString(NET.gasPrice) })

const before = await c.getContract(contract)
console.log(`contract ${contract}  code ${before.codeId}  admin ${before.admin}`)
if (before.admin !== address) throw new Error('deployer is not the contract admin')

const wasm = fs.readFileSync(new URL('../artifacts/beacon_pass.wasm', import.meta.url))
const up = await c.upload(address, wasm, 'auto', 'BeaconPass upgrade')
console.log(`stored code_id=${up.codeId} tx=${up.transactionHash}`)
const mig = await c.migrate(address, contract, up.codeId, {}, 'auto')
console.log(`migrated to code ${up.codeId} tx=${mig.transactionHash}`)

const file = new URL('../docs/deployment.json', import.meta.url)
const rec = JSON.parse(fs.readFileSync(file, 'utf8'))
rec.upgrades = [...(rec.upgrades || []), { codeId: up.codeId, storeTx: up.transactionHash, migrateTx: mig.transactionHash, at: new Date().toISOString() }]
rec.initialCodeId ??= rec.codeId // storeTx / instantiateTx belong to the first code
rec.codeId = up.codeId // the code the contract runs now
fs.writeFileSync(file, JSON.stringify(rec, null, 2))
console.log('docs/deployment.json updated')
