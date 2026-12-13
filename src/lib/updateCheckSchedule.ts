// Android keeps Balance alive in the background for days, and its minute timer
// keeps firing there while Android blocks the network. Only a successful check
// starts the long wait; a failed one retries soon, and hidden checks wait for
// the app to be opened again.
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000
export const UPDATE_CHECK_RETRY_MS = 60 * 1000

export type UpdateCheckTimes = {
  now: number
  visible: boolean
  inFlight: boolean
  lastSuccessAt: number
  lastAttemptAt: number
}

export function updateCheckDue({ now, visible, inFlight, lastSuccessAt, lastAttemptAt }: UpdateCheckTimes): boolean {
  return visible
    && !inFlight
    && now - lastSuccessAt >= UPDATE_CHECK_INTERVAL_MS
    && now - lastAttemptAt >= UPDATE_CHECK_RETRY_MS
}
