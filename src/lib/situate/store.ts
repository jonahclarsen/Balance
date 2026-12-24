import { writable, get } from 'svelte/store'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { defaults, followTimeZone, regenerate, upgradePresets, validate, enableMode, endPass, grant, activatedAt, isActive, type Document, type Answers, type Platform } from './core'
export const situate = writable<Document>(defaults())
export const situateError = writable('')
export const situateReady = writable(false)
export const situateNow = writable(Date.now())
/** from names the app or site whose opening asked for the quiz. */
export const quizRequest = writable<{ mode: string; target: string; startedAt: number; from?: string } | null>(null)
/** A reminder mode whose description is showing. */
export const reminderRequest = writable<string | null>(null)
/** A mode just passed on Android: offer what it silenced since it turned on. */
export const missedRequest = writable<{ mode: string; since: number } | null>(null)
export const situatePlatform: Platform = /Android/i.test(navigator.userAgent) ? 'android' : /Win/i.test(navigator.userAgent) ? 'windows' : 'mac'
let queue = Promise.resolve()
export function mutateSituate(change: (current: Document) => Document): Promise<void> {
  const operation = queue.then(async () => {
    const current = get(situate)
    const next = change(structuredClone(current))
    validate(next)
    next.revision = current.revision + 1
    if (isTauri()) await invoke('situate_save', { document: next, expectedRevision: current.revision })
    else localStorage.setItem('balance-situate-v1', JSON.stringify(next))
    situate.set(next); situateNow.set(Date.now()); situateError.set('')
  })
  queue = operation.catch(error => { situateError.set(String(error)) })
  return operation
}
export async function startSituate(): Promise<() => void> {
  try {
    const saved = isTauri() ? await invoke<Document | null>('situate_load') : JSON.parse(localStorage.getItem('balance-situate-v1') ?? 'null')
    // Upgrade before validating: older rules lack fields that validation now requires.
    if (saved) { const upgraded = upgradePresets(saved); validate(upgraded); situate.set(upgraded) }
    situateReady.set(true)
    await mutateSituate(current => regenerate(followTimeZone(upgradePresets(current), situatePlatform)))
  } catch (error) { situateError.set(String(error)); return () => {} }
  const stopListening = isTauri() ? await listen<number>('situate-rules-changed', ({ payload }) => {
    void queue.then(async () => {
      if (payload <= get(situate).revision) return
      const current = await invoke<Document | null>('situate_load')
      if(current) { const upgraded = upgradePresets(current); validate(upgraded); situate.set(upgraded) }
    }).catch(error => situateError.set(String(error)))
  }) : () => {}
  // Quitting the blocked app (or a blocked site's browser) closes the quiz it asked for.
  const stopQuit = isTauri() ? await listen('situate-app-quit', () => quizRequest.update(open => open?.from ? null : open)) : () => {}
  const clockKey = () => `${new Date().toDateString()}:${new Date().getTimezoneOffset()}:${Intl.DateTimeFormat().resolvedOptions().timeZone}`
  let day = clockKey()
  const timer = window.setInterval(() => {
    situateNow.set(Date.now())
    if (clockKey() !== day) { day = clockKey(); void mutateSituate(current => regenerate(followTimeZone(current, situatePlatform))).catch(() => {}) }
  }, 1000)
  return () => { window.clearInterval(timer); stopListening(); stopQuit() }
}
export function requestQuiz(mode: string, target = '', from = '') {
  if (get(situate).modes.find(m => m.id === mode)?.reminder) { reminderRequest.set(mode); return }
  // Reopening the blocked app while its quiz is open keeps the answers so far.
  const open = get(quizRequest)
  const startedAt = open?.mode === mode && open.target === target ? open.startedAt : Date.now()
  quizRequest.set({ mode, target, startedAt, from: from.trim().slice(0, 80) || undefined })
}
export function activateMode(mode: string) { return mutateSituate(current => enableMode(current, mode)) }
export function blockAgain(target: string) { return mutateSituate(current => endPass(current, target)) }
/** Installed app names by bundle ID, looked up once each (macOS only). */
export const appNames = writable<Record<string, string>>({})
const lookedUp = new Set<string>()
export function lookUpAppNames(ids: string[]) {
  const fresh = ids.filter(id => !lookedUp.has(id))
  if (!fresh.length || !isTauri() || situatePlatform !== 'mac') return
  fresh.forEach(id => lookedUp.add(id))
  invoke<Record<string, string>>('situate_app_names', { ids: fresh }).then(names => appNames.update(n => ({ ...n, ...names }))).catch(() => {})
}
export function answerQuiz(answers: Answers, minutes?: number) {
  const request = get(quizRequest)
  if (!request) return Promise.resolve()
  // Saves elsewhere (sync, other windows) bump the revision constantly; grant rejects only
  // what actually voids the quiz: a new schedule period or the mode turned back on.
  let since = 0
  return mutateSituate(current => {
    const mode = current.modes.find(m => m.id === request.mode)
    if (mode && !request.target) since = activatedAt(current, mode, Date.now())
    return grant(current, request.mode, answers, request.startedAt, Date.now(), request.target, minutes)
  }).then(() => {
    quizRequest.set(null)
    if (since && situatePlatform === 'android') missedRequest.set({ mode: request.mode, since })
  })
}
export function situateDeepLink(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'balance:' || url.hostname !== 'situate') return false
    const doc = get(situate), mode = doc.modes.find(m => m.id === url.searchParams.get('mode'))
    const target = url.searchParams.get('target') ?? ''
    // A widget's off mode turns on, as in the sidebar. Mirrors `link_turns_on` in src-tauri/src/situate.rs.
    if (mode && url.searchParams.get('widget') === '1' && !target && !mode.reminder && !isActive(doc, mode, situatePlatform, Date.now())) void activateMode(mode.id).catch(() => {})
    else if (mode) requestQuiz(mode.id, target, url.searchParams.get('from') ?? '')
    return true
  } catch { return false }
}
