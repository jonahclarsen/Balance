import { writable } from 'svelte/store'

export const SYNC_PROGRESS_EVENT = 'balance-sync-progress'
// Smaller downloads finish before a count could be read.
const SHOWN_FROM_BYTES = 1_000_000

export type SyncDownloadProgress = {
  receivedBytes: number
  expectedBytes: number
}

/** The running relay pass's download, with the percent it has shown so far. */
export type SyncDownloadState = SyncDownloadProgress & { percent: number }

/** The running relay pass's download, while there is one. */
export const syncDownloadProgress = writable<SyncDownloadState | null>(null)

export function isLargeDownload(progress: SyncDownloadProgress | null): progress is SyncDownloadProgress {
  return Boolean(progress && progress.expectedBytes >= SHOWN_FROM_BYTES)
}

/**
 * Fold a native report into the pass's progress. The total grows as the pass
 * finds more to fetch and shrinks as short last chunks settle it, so the
 * percent only moves forward, and stays below 100 until the pass ends.
 */
export function advanceSyncProgress(
  previous: SyncDownloadState | null,
  report: SyncDownloadProgress,
): SyncDownloadState {
  const ratio = report.expectedBytes > 0 ? report.receivedBytes / report.expectedBytes : 0
  const percent = Math.min(99, Math.max(previous?.percent ?? 0, Math.floor(ratio * 100)))
  return { ...report, percent }
}

/** "42%" for a large download, otherwise empty. */
export function formatSyncProgress(progress: SyncDownloadState | null): string {
  return isLargeDownload(progress) ? `${progress.percent}%` : ''
}
