import { expect, test } from '@playwright/test'
import { UPDATE_CHECK_INTERVAL_MS, UPDATE_CHECK_RETRY_MS, updateCheckDue } from '../../src/lib/updateCheckSchedule'

const base = { now: 10 * UPDATE_CHECK_INTERVAL_MS, visible: true, inFlight: false, lastSuccessAt: 0, lastAttemptAt: 0 }

test('checks on first open and waits the full interval after a success', () => {
  expect(updateCheckDue(base)).toBe(true)
  const lastSuccessAt = base.now - UPDATE_CHECK_INTERVAL_MS + 1
  expect(updateCheckDue({ ...base, lastSuccessAt, lastAttemptAt: lastSuccessAt })).toBe(false)
})

test('a failed check retries after a minute instead of half an hour', () => {
  expect(updateCheckDue({ ...base, lastAttemptAt: base.now - UPDATE_CHECK_RETRY_MS + 1 })).toBe(false)
  expect(updateCheckDue({ ...base, lastAttemptAt: base.now - UPDATE_CHECK_RETRY_MS })).toBe(true)
})

test('skips while hidden or already checking', () => {
  expect(updateCheckDue({ ...base, visible: false })).toBe(false)
  expect(updateCheckDue({ ...base, inFlight: true })).toBe(false)
})
