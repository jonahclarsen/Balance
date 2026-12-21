import { expect, test } from '@playwright/test'
import { advanceSyncProgress, formatSyncProgress, type SyncDownloadProgress } from '../../src/lib/syncProgress'

const fold = (reports: SyncDownloadProgress[]) => reports.reduce(
  (state, report) => advanceSyncProgress(state, report),
  null as ReturnType<typeof advanceSyncProgress> | null,
)

test('only a large download shows a percent', () => {
  expect(formatSyncProgress(null)).toBe('')
  expect(formatSyncProgress(fold([{ receivedBytes: 200_000, expectedBytes: 900_000 }]))).toBe('')
  expect(formatSyncProgress(fold([{ receivedBytes: 0, expectedBytes: 1_000_000 }]))).toBe('0%')
  expect(formatSyncProgress(fold([{ receivedBytes: 3_240_000, expectedBytes: 15_400_000 }]))).toBe('21%')
})

test('the percent never moves back as the total grows, and waits for the pass to reach 100', () => {
  const state = fold([
    { receivedBytes: 6_000_000, expectedBytes: 10_000_000 },
    { receivedBytes: 7_000_000, expectedBytes: 20_000_000 },
  ])
  expect(formatSyncProgress(state)).toBe('60%')
  expect(formatSyncProgress(advanceSyncProgress(state, { receivedBytes: 16_000_000, expectedBytes: 20_000_000 }))).toBe('80%')
  expect(formatSyncProgress(advanceSyncProgress(state, { receivedBytes: 20_000_000, expectedBytes: 20_000_000 }))).toBe('99%')
})
