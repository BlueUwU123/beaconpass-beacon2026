// Shared by scripts. Keep in sync with app/src/config.ts
export const NETWORKS = {
  testnet: {
    chainId: 'mechain_400-1',
    rpc: 'https://beta-hub-26657.explorer-testnet.me',
    rest: 'https://beta-hub-1317.explorer-testnet.me',
    explorer: 'https://www.explorer-testnet.me',
    prefix: 'me',
    denom: 'umec',
    gasPrice: '0.1umec', // node min is 0.02umec, but ME Hub also enforces a 10000umec minimum fee per tx
  },
}
export const NET = NETWORKS[process.env.VITE_NETWORK || 'testnet']
