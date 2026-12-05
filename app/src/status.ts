/**
 * Small decisions about what the chain's answers mean for the screen.
 * No imports, so this file can be unit-tested with plain Node.
 */

/** What we know about an address's ME ID after asking the node. */
export type MeIdAnswer =
  | { state: 'active'; did: string; kycLevel: string; regionId?: string }
  /** The node answered, and there is no usable ME ID (none at all, or deactivated). */
  | { state: 'none' }
  /** The node did not give a usable answer: showing "you have no ME ID" here would be a guess. */
  | { state: 'unknown' }

/**
 * Reads the answer of GET /metaearth/did/did. The node says "no ME ID" with HTTP 500 and the
 * message "DID not found" (the official SDK tells the cases apart the same way), so the status
 * code alone cannot be trusted.
 */
export function readMeId(httpStatus: number, body: unknown): MeIdAnswer {
  const b = (body ?? {}) as { info?: { did?: string; status?: string; kycLevel?: string; regionId?: string }; message?: string }
  if (b.info?.did) {
    // Same rule as the contract: a deactivated DID keeps its level but does not count.
    return b.info.status === 'DID_STATUS_ACTIVE'
      ? { state: 'active', did: b.info.did, kycLevel: b.info.kycLevel ?? '', regionId: b.info.regionId }
      : { state: 'none' }
  }
  if (typeof b.message === 'string' && /did not found/i.test(b.message)) return { state: 'none' }
  // A clean 200 without a DID is also a definite "none"; anything else is not an answer.
  return httpStatus === 200 ? { state: 'none' } : { state: 'unknown' }
}

/**
 * CosmJS gives up waiting 60 seconds after broadcasting. The transaction may still land, so this
 * is not a failure and the user must not simply send it again (creating an event or topping up a
 * pool twice would both succeed).
 */
export function isTxStillPending(message: string): boolean {
  return /was submitted but was not yet found on the chain/i.test(message)
}

/** The transaction hash CosmJS puts in its "not yet found" error, when there is one. */
export function pendingTxHash(message: string): string | null {
  return message.match(/Transaction with ID ([0-9A-Fa-f]{64})/)?.[1]?.toUpperCase() ?? null
}

/**
 * Attendance as a percentage of registrations, or null when the two numbers cannot be compared.
 * After an event is cancelled, a refund removes the registration but the earlier check-in stays
 * counted (contract.rs `refund_ticket`), so "attended" can exceed "sold".
 */
export function attendanceRate(sold: number, attended: number): number | null {
  if (sold <= 0 || attended > sold) return null
  return Math.round((attended / sold) * 100)
}

/** Share of check-ins entered by the organizer's device, as a whole percentage. */
export function staffShare(checkedIn: number, byStaff: number): number {
  if (checkedIn <= 0) return 0
  return Math.round((Math.min(byStaff, checkedIn) / checkedIn) * 100)
}

/**
 * Can this person still reach a series threshold?
 * `stillOpen` = events of the series they have not attended and can still check in to.
 */
export function seriesReachable(threshold: number, attended: number, stillOpen: number): boolean {
  return attended + stillOpen >= threshold
}
