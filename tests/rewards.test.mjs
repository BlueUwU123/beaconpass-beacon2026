// Run with `npm test` (Node 22.18+ / 24: imports the TypeScript source directly).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rewardsLeft } from '../app/src/rewards.ts'

test('an event without a reward has nothing to count', () => {
  assert.equal(rewardsLeft('5000000', '0'), null)
  assert.equal(rewardsLeft('0', '0'), null)
})

test('the create form defaults used to cover 5 of 50 people', () => {
  // 0.05 MEC pool, 0.01 MEC each (8 decimals): what the form shipped with.
  assert.equal(rewardsLeft('5000000', '1000000'), 5)
  // 0.5 MEC pool covers all 50.
  assert.equal(rewardsLeft('50000000', '1000000'), 50)
})

test('a pool smaller than one reward pays nobody, like the contract', () => {
  // contract.rs do_check_in: reward is paid only while reward_pool >= reward_per_attendee.
  assert.equal(rewardsLeft('999999', '1000000'), 0)
  assert.equal(rewardsLeft('0', '1000000'), 0)
  assert.equal(rewardsLeft('1000000', '1000000'), 1)
})

test('partial rewards are never counted', () => {
  assert.equal(rewardsLeft('2999999', '1000000'), 2)
})

test('accepts bigint and stays exact beyond float precision', () => {
  assert.equal(rewardsLeft(10n ** 30n, 10n ** 29n), 10)
  assert.equal(rewardsLeft(10n ** 40n, 1n), Number.MAX_SAFE_INTEGER)
})
