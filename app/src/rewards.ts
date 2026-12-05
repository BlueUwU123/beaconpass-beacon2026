/**
 * How many more attendees a reward pool can pay, or null when the event pays no reward.
 *
 * Mirrors `do_check_in` in the contract: a check-in is paid `perAttendee` only while the pool
 * still holds at least that much; after that people are checked in with a reward of 0.
 * Amounts are in umec. No imports, so this file can be unit-tested with plain Node.
 */
export function rewardsLeft(pool: string | bigint, perAttendee: string | bigint): number | null {
  const each = BigInt(perAttendee)
  if (each <= 0n) return null
  const n = BigInt(pool) / each
  return n > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(n)
}
