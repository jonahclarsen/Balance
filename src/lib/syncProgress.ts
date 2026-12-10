import { writable } from 'svelte/store'

export const SYNC_PROGRESS_EVENT = 'balance-sync-progress'
// Smaller downloads finish before a count could be read.
const SHOWN_FROM_BYTES = 1_000_000

export type SyncDownloadProgress = {
  receivedBytes: number
  expectedBytes: number
}

/** The running relay pass's download, while there is one. */
export const syncDownloadProgress = writable<SyncDownloadProgress | null>(null)

export function isLargeDownload(progress: SyncDownloadProgress | null): progress is SyncDownloadProgress {
  return Boolean(progress && progress.expectedBytes >= SHOWN_FROM_BYTES)
}

/** "3.2/15 MB" for a large download, otherwise empty. */
export function formatSyncProgress(progress: SyncDownloadProgress | null): string {
  if (!isLargeDownload(progress)) return ''
  const megabytes = (bytes: number) => {
    const value = bytes / 1_000_000
    return value < 10 ? value.toFixed(1) : Math.round(value).toString()
  }
  const received = Math.min(progress.receivedBytes, progress.expectedBytes)
  return `${megabytes(received)}/${megabytes(progress.expectedBytes)} MB`
}
