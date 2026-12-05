export interface Network {
  name: string
  chainId: string
  rpc: string
  rest: string
  explorer: string
  prefix: string
  denom: string
  decimals: number
  gasPrice: string
}

// Endpoints verified live on 2026-11-09 (CORS: *). Mainnet values come from meta-earth-js-sdk config.
export const NETWORKS: Record<string, Network> = {
  testnet: {
    name: 'ME Hub Testnet',
    chainId: 'mechain_400-1',
    rpc: 'https://beta-hub-26657.explorer-testnet.me',
    rest: 'https://beta-hub-1317.explorer-testnet.me',
    explorer: 'https://www.explorer-testnet.me',
    prefix: 'me',
    denom: 'umec',
    decimals: 8, // chain denom metadata: 1 MEC = 10^8 umec
    gasPrice: '0.1umec', // node min is 0.02umec, but ME Hub also enforces a 10000umec minimum fee per tx
  },
  mainnet: {
    name: 'ME Hub',
    chainId: 'me-chain',
    rpc: 'http://118.175.0.247:16657',
    rest: 'http://118.175.0.247:11317',
    explorer: 'https://explorer.mec.me',
    prefix: 'me',
    denom: 'umec',
    decimals: 8, // chain denom metadata: 1 MEC = 10^8 umec
    gasPrice: '0.1umec', // node min is 0.02umec, but ME Hub also enforces a 10000umec minimum fee per tx
  },
}

export const NET: Network = NETWORKS[import.meta.env.VITE_NETWORK || 'testnet']
/** Deployed BeaconPass v0.3 on ME Hub testnet (docs/deployment.json); override with VITE_CONTRACT. */
export const DEFAULT_TESTNET_CONTRACT = 'me18yn206ypuxay79gjqv6msvd9t2y49w4fz8q7fyenx5aggj0ua37qxe68vv'
export const CONTRACT: string =
  import.meta.env.VITE_CONTRACT || (NET.chainId === 'mechain_400-1' ? DEFAULT_TESTNET_CONTRACT : '')

/**
 * Demo content on the default testnet contract. The home page uses it to show real on-chain
 * results before a first visitor owns any MEC, and to list the team's demo events ahead of the
 * events other visitors create (anyone can create events on this shared contract).
 * Update the ids after `npm run seed-demo`. With another contract (VITE_CONTRACT) this is off.
 */
export const DEMO =
  CONTRACT === DEFAULT_TESTNET_CONTRACT
    ? {
        /** Listed first on the home page for as long as they are open. */
        featuredEvents: [28, 10],
        /** An event with registrations and check-ins, for the dashboard link. */
        dashboardEvent: 2,
        /** An event limited to ME ID holders: a wallet without one is refused by the contract. */
        meIdEvent: 28,
        /** A phone that scanned a door QR and was paid 0.01 MEC in the same transaction. */
        checkInTx: '112A818DD87B2CE71C4854419B3CE22B0CA2E9A4419E892774884C9A3ED21A95',
        /** The address of that check-in, for the public proof-of-attendance page. */
        proof: { event: 10, address: 'me17valmqvpy36ly3rz35cd58d7gl2xrk45nlpl22' },
        /**
         * Events and series produced by `npm run seed-demo` with the team's own test wallets.
         * Their registrations and check-ins are real transactions but not real attendance, and
         * every page that shows their numbers says so.
         */
        seededEvents: [2, 3, 4],
        seededSeries: [1],
      }
    : null

/** True for the demo events and series the team seeded with its own test wallets. */
export const isSeededEvent = (id: number) => !!DEMO?.seededEvents.includes(id)
export const isSeededSeries = (id: number) => !!DEMO?.seededSeries.includes(id)

declare const __BUILD__: string | undefined
/**
 * Which commit this page was built from ("a1b2c3d", or "a1b2c3d+" with uncommitted changes),
 * so the online demo can be matched to the submitted code version. Set by vite.config.ts.
 */
export const BUILD: string = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev'

/** Door QR rotation period; must match WINDOW_SECONDS in the contract. */
export const WINDOW_SECONDS = 30

/** Exact integer formatting (no float rounding): 123456789 umec -> "1.23456789". */
export function toMec(umec: string | number | bigint): string {
  const v = BigInt(umec)
  const neg = v < 0n
  const abs = neg ? -v : v
  const base = 10n ** BigInt(NET.decimals)
  const int = (abs / base).toLocaleString('en-US')
  const frac = (abs % base).toString().padStart(NET.decimals, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${int}${frac ? '.' + frac : ''}`
}

/** "1.5" -> "150000000". Rejects negatives, junk, and more decimals than the chain supports. */
export function toUmec(mec: string): string {
  const t = mec.trim() || '0'
  if (!new RegExp(`^\\d+(\\.\\d{0,${NET.decimals}})?$`).test(t)) {
    throw new Error(`金額格式不正確：請輸入 0 以上、最多 ${NET.decimals} 位小數的數字`)
  }
  const [i, f = ''] = t.split('.')
  const frac = (f + '0'.repeat(NET.decimals)).slice(0, NET.decimals)
  return (BigInt(i) * 10n ** BigInt(NET.decimals) + BigInt(frac)).toString()
}
