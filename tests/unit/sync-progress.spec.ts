import { expect, test } from '@playwright/test'
import { formatSyncProgress } from '../../src/lib/syncProgress'

test('only a large download shows a count', () => {
  expect(formatSyncProgress(null)).toBe('')
  expect(formatSyncProgress({ receivedBytes: 200_000, expectedBytes: 900_000 })).toBe('')
  expect(formatSyncProgress({ receivedBytes: 0, expectedBytes: 1_000_000 })).toBe('0.0/1.0 MB')
})

test('counts read in megabytes, with a decimal below ten', () => {
  expect(formatSyncProgress({ receivedBytes: 3_240_000, expectedBytes: 15_400_000 })).toBe('3.2/15 MB')
  expect(formatSyncProgress({ receivedBytes: 12_600_000, expectedBytes: 15_400_000 })).toBe('13/15 MB')
  // Received never reads past the total.
  expect(formatSyncProgress({ receivedBytes: 16_000_000, expectedBytes: 15_400_000 })).toBe('15/15 MB')
})
