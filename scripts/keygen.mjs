// Creates a TESTNET-ONLY deployer key and stores it in .env (never use it for real funds).
import fs from 'node:fs'
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing'
import { NET } from './net.mjs'

const envPath = new URL('../.env', import.meta.url)
let env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
if (/^DEPLOYER_MNEMONIC=.+$/m.test(env)) {
  console.log('.env already has DEPLOYER_MNEMONIC; not overwriting.')
} else {
  const w = await DirectSecp256k1HdWallet.generate(24, { prefix: NET.prefix })
  env = env.replace(/^DEPLOYER_MNEMONIC=.*$/m, `DEPLOYER_MNEMONIC=${w.mnemonic}`)
  fs.writeFileSync(envPath, env)
}
const { DEPLOYER_MNEMONIC } = Object.fromEntries(env.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const [acc] = await (await DirectSecp256k1HdWallet.fromMnemonic(DEPLOYER_MNEMONIC, { prefix: NET.prefix })).getAccounts()
console.log(`Deployer address (${NET.chainId}): ${acc.address}`)
console.log('Ask the organizers (TG @Taiwan_Meta_Earth_Hackathon2026 / Discord) for testnet MEC to this address.')
