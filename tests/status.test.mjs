// Run with `npm test` (Node 22.18+ / 24: imports the TypeScript source directly).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attendanceRate, isTxStillPending, pendingTxHash, readMeId, seriesReachable, staffShare } from '../app/src/status.ts'
import { fetchRetry, NODE_UNREACHABLE } from '../app/src/http.ts'

test('an active ME ID is read with its level', () => {
  const a = readMeId(200, { info: { did: 'did:me:abc', status: 'DID_STATUS_ACTIVE', kycLevel: 'KYC_LEVEL_TWO', regionId: 'TW' } })
  assert.deepEqual(a, { state: 'active', did: 'did:me:abc', kycLevel: 'KYC_LEVEL_TWO', regionId: 'TW' })
})

test('a deactivated ME ID does not count, like in the contract', () => {
  assert.deepEqual(readMeId(200, { info: { did: 'did:me:abc', status: 'DID_STATUS_DEACTIVATED', kycLevel: 'KYC_LEVEL_TWO' } }), { state: 'none' })
})

test('the node says "no ME ID" with HTTP 500 and "DID not found"', () => {
  // Shape recorded from the testnet node on 2026-12-04.
  assert.deepEqual(readMeId(500, { code: 2, message: 'codespace did code 111: DID not found', details: [] }), { state: 'none' })
})

test('a node error is not reported as "no ME ID"', () => {
  assert.deepEqual(readMeId(502, null), { state: 'unknown' })
  assert.deepEqual(readMeId(500, { message: 'internal error' }), { state: 'unknown' })
  assert.deepEqual(readMeId(429, 'too many requests'), { state: 'unknown' })
})

test('the CosmJS broadcast timeout is recognised and its hash recovered', () => {
  const hash = 'A'.repeat(64)
  const m = `Transaction with ID ${hash} was submitted but was not yet found on the chain. You might want to check later. There was a wait of 60 seconds.`
  assert.equal(isTxStillPending(m), true)
  assert.equal(pendingTxHash(m), hash)
  assert.equal(isTxStillPending('failed to execute message; message index: 0: already checked in'), false)
  assert.equal(pendingTxHash('no hash here'), null)
})

test('attendance rate is not computed from numbers that cannot be compared', () => {
  assert.equal(attendanceRate(6, 5), 83)
  assert.equal(attendanceRate(0, 0), null)
  // Event 17 on testnet: cancelled, refunded after a check-in -> sold 0, attended 1.
  assert.equal(attendanceRate(0, 1), null)
  assert.equal(attendanceRate(2, 3), null)
})

test('staff share is a whole percentage of check-ins', () => {
  assert.equal(staffShare(5, 0), 0)
  assert.equal(staffShare(23, 3), 13)
  assert.equal(staffShare(0, 0), 0)
  assert.equal(staffShare(2, 5), 100)
})

test('a series is reachable only if enough events can still be attended', () => {
  // Series 1 on testnet: threshold 2, both events ended, a new visitor attended none.
  assert.equal(seriesReachable(2, 0, 0), false)
  assert.equal(seriesReachable(2, 1, 1), true)
  assert.equal(seriesReachable(2, 2, 0), true)
})

test('a read is retried once, then reported as unreachable', async () => {
  let calls = 0
  const flaky = async () => {
    if (++calls === 1) throw new TypeError('network down')
    return new Response('{"ok":true}', { status: 200 })
  }
  const r = await fetchRetry('https://node.example/x', { fetchImpl: flaky })
  assert.equal(r.status, 200)
  assert.equal(calls, 2)

  calls = 0
  const dead = async () => {
    calls++
    throw new TypeError('network down')
  }
  await assert.rejects(fetchRetry('https://node.example/x', { fetchImpl: dead }), new Error(NODE_UNREACHABLE))
  assert.equal(calls, 2)
})

test('a request that never answers is cut off by the timeout', async () => {
  const hang = (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
  const started = Date.now()
  await assert.rejects(fetchRetry('https://node.example/x', { fetchImpl: hang, timeoutMs: 50, retries: 1 }), new Error(NODE_UNREACHABLE))
  assert.ok(Date.now() - started < 2000)
})

test('an HTTP error status is returned to the caller, not retried', async () => {
  let calls = 0
  const r = await fetchRetry('https://node.example/x', {
    fetchImpl: async () => {
      calls++
      return new Response('{"message":"codespace did code 111: DID not found"}', { status: 500 })
    },
  })
  assert.equal(r.status, 500)
  assert.equal(calls, 1)
})
