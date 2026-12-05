/**
 * Read-only requests to the node: a time limit and one retry.
 *
 * A stalled node used to leave every page on "載入中…" forever (fetch has no timeout of its own).
 * Only for GET: a retry must never repeat something that changes state.
 * No imports, so this file can be unit-tested with plain Node.
 */
export interface FetchRetryOptions {
  /** Each attempt is aborted after this long. */
  timeoutMs?: number
  /** Extra attempts after the first one fails with a network error or a timeout. */
  retries?: number
  /** Injected in tests. */
  fetchImpl?: (input: string, init?: { signal?: AbortSignal }) => Promise<Response>
}

/** Thrown when every attempt failed without an HTTP answer (offline, DNS, timeout). */
export const NODE_UNREACHABLE = 'node unreachable'

export async function fetchRetry(url: string, opts: FetchRetryOptions = {}): Promise<Response> {
  const { timeoutMs = 10_000, retries = 1, fetchImpl = fetch } = opts
  for (let attempt = 0; ; attempt++) {
    try {
      // An HTTP error status is an answer, not a failure: the caller reads the body (the node
      // answers "DID not found" with a 500, for example), so it is returned as is.
      return await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
    } catch {
      if (attempt >= retries) throw new Error(NODE_UNREACHABLE)
    }
  }
}
