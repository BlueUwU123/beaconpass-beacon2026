import { NET } from './config'

const TX_HASH = /^[0-9A-Fa-f]{64}$/

/** Block-explorer page of a transaction. Path checked on the testnet explorer; mainnet is assumed to match. */
export const txUrl = (hash: string) => `${NET.explorer}/zh-TW/transactions/${hash.toUpperCase()}`

/**
 * A "see this transaction" link, so "written to ME Network" can be checked by anyone.
 * Returns '' when there is no usable hash (ME Pass may not hand one back), so callers can append it blindly.
 * `label` is trusted HTML written by the caller, never user input.
 */
export function txLink(hash: string | null | undefined, label = '在區塊瀏覽器查看這筆交易'): string {
  if (!hash || !TX_HASH.test(hash)) return ''
  return `<a class="txlink" href="${txUrl(hash)}" target="_blank" rel="noopener">${label} ↗</a>`
}
