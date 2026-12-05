// Upload + instantiate the BeaconPass contract on ME Hub, then write VITE_CONTRACT into .env.
import 'dotenv/config'
import fs from 'node:fs'
import { SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { GasPrice } from '@cosmjs/stargate'
import { NET } from './net.mjs'

const mnemonic = process.env.DEPLOYER_MNEMONIC
if (!mnemonic) throw new Error('Run `npm run keygen` first')
const wasmPath = new URL('../artifacts/beacon_pass.wasm', import.meta.url)
const wasm = fs.readFileSync(wasmPath)

const wallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: NET.prefix })
const [{ address }] = await wallet.getAccounts()
const client = await SigningCosmWasmClient.connectWithSigner(NET.rpc, wallet, { gasPrice: GasPrice.fromString(NET.gasPrice) })
const bal = await client.getBalance(address, NET.denom)
console.log(`deployer ${address}  balance ${bal.amount}${bal.denom}`)

// Reuse an already-uploaded code (CODE_ID + STORE_TX) instead of uploading the wasm again.
const up = process.env.CODE_ID
  ? { codeId: Number(process.env.CODE_ID), transactionHash: process.env.STORE_TX || '' }
  : await client.upload(address, wasm, 'auto', 'BeaconPass v0.1.0')
console.log(`code_id=${up.codeId} store_tx=${up.transactionHash}`)
const inst = await client.instantiate(address, up.codeId, { denom: NET.denom }, 'BeaconPass', 'auto', { admin: address })
console.log(`contract=${inst.contractAddress} tx=${inst.transactionHash}`)

const envPath = new URL('../.env', import.meta.url)
const env = fs.readFileSync(envPath, 'utf8').replace(/^VITE_CONTRACT=.*$/m, `VITE_CONTRACT=${inst.contractAddress}`)
fs.writeFileSync(envPath, env)
const record = { network: NET.chainId, codeId: up.codeId, contract: inst.contractAddress, storeTx: up.transactionHash, instantiateTx: inst.transactionHash, deployedAt: new Date().toISOString() }
fs.writeFileSync(new URL('../docs/deployment.json', import.meta.url), JSON.stringify(record, null, 2))
console.log('Saved to .env and docs/deployment.json (use these as the "ME 使用證據").')
