import { AUDIO_SELECTOR } from './audioMarkup'
import { formatClipDuration } from './voiceClips'
import type { AudioAsset } from './types'

const assets = new Map<string, AudioAsset>()
const sources = new Map<string, string>()
// Where each recording was left, in seconds, so switching between them keeps your place.
const positions = new Map<string, number>()
const failed = new Set<string>()
const BARS = 56
const WAVE_HEIGHT = 24
const SEEK_SECONDS = 5
const SPEEDS = [1, 1.5, 2]
const SPEED_KEY = 'balance.audio-speed'
let speed = 1
let player: HTMLAudioElement | null = null
let playingId: string | null = null
let scrub: { id: string; pointerId: number; wave: Element; seconds: number } | null = null
let frame = 0

const SVG = 'http://www.w3.org/2000/svg'
const PLAY = 'M8 5.6v12.8a.9.9 0 0 0 1.37.77l10.4-6.4a.9.9 0 0 0 0-1.54L9.37 4.83A.9.9 0 0 0 8 5.6z'
const PAUSE = 'M8 5h1.6a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm6.4 0H16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-1.6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z'

// One rounded stroke per bar, scaled to the clip's loudest moment so quiet
// recordings still show their shape.
function wavePath(peaks: number[], bars: number): string {
  const loudest = Math.max(1, ...peaks)
  let path = ''
  for (let index = 0; index < bars; index += 1) {
    const from = Math.floor((index * peaks.length) / bars)
    const to = Math.max(from + 1, Math.ceil(((index + 1) * peaks.length) / bars))
    const half = Math.max(0.1, (Math.max(0, ...peaks.slice(from, to)) / loudest) * (WAVE_HEIGHT / 2 - 1.5))
    path += `M${((index + 0.5) * BARS) / bars} ${(WAVE_HEIGHT / 2 - half).toFixed(2)}V${(WAVE_HEIGHT / 2 + half).toFixed(2)}`
  }
  return path
}

function drawing(viewBox: string, ...paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

function chipButton(className: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  return button
}

// Fills an audio placeholder with its player. The player is not editable
// text; rich text stores only the empty placeholder.
export function renderAudioChip(element: HTMLElement) {
  const id = element.dataset.balanceAudio ?? ''
  const asset = assets.get(id)
  const state = asset ? id : `missing:${id}`
  if (element.dataset.audioReady === state) return
  element.dataset.audioReady = state
  element.contentEditable = 'false'
  element.classList.add('audio-chip')
  const play = chipButton('audio-chip-play')
  play.disabled = !asset
  play.append(drawing('0 0 24 24', PLAY))
  const wave = document.createElement('span')
  wave.className = 'audio-chip-wave'
  // CSS shows the second, sparser drawing where the player is narrow.
  const peaks = asset?.peaks ?? []
  const bars = drawing(`0 0 ${BARS} ${WAVE_HEIGHT}`, wavePath(peaks, BARS), wavePath(peaks, BARS / 2))
  bars.setAttribute('preserveAspectRatio', 'none')
  wave.append(bars)
  const time = document.createElement('span')
  time.className = 'audio-chip-time'
  element.replaceChildren(play, wave, time)
  if (asset) {
    wave.tabIndex = 0
    wave.setAttribute('role', 'slider')
    wave.setAttribute('aria-label', 'Position')
    wave.setAttribute('aria-valuemin', '0')
    wave.setAttribute('aria-valuemax', String(Math.round(asset.durationMs / 1000)))
    element.append(chipButton('audio-chip-speed'))
  }
  paint(element)
}

function hydrate(root: ParentNode) {
  if (root instanceof HTMLElement && root.matches(AUDIO_SELECTOR)) renderAudioChip(root)
  for (const element of root.querySelectorAll<HTMLElement>(AUDIO_SELECTOR)) renderAudioChip(element)
}

function chips(id: string) {
  return document.querySelectorAll<HTMLElement>(`[data-balance-audio="${CSS.escape(id)}"]`)
}

// The stored duration, because WebViews can report Infinity for Ogg.
function durationOf(id: string): number {
  return (assets.get(id)?.durationMs ?? 0) / 1000
}

function positionOf(id: string): number {
  if (scrub?.id === id) return scrub.seconds
  // Until metadata loads, the player has not reached the remembered position.
  return playingId === id && player && player.readyState > 0 ? player.currentTime : positions.get(id) ?? 0
}

function setText(element: Element | null, text: string) {
  if (element && element.textContent !== text) element.textContent = text
}

function setAttribute(element: Element | null, name: string, value: string) {
  if (element && element.getAttribute(name) !== value) element.setAttribute(name, value)
}

function paint(chip: HTMLElement) {
  const id = chip.dataset.balanceAudio ?? ''
  const play = chip.querySelector('.audio-chip-play')
  const time = chip.querySelector('.audio-chip-time')
  const asset = assets.get(id)
  if (!asset) {
    setAttribute(play, 'aria-label', 'Recording unavailable')
    setText(time, '–:––')
    return
  }
  const duration = durationOf(id)
  const position = Math.min(duration, positionOf(id))
  const playing = playingId === id && Boolean(player && !player.paused)
  const total = formatClipDuration(asset.durationMs)
  const elapsed = formatClipDuration(Math.floor(position) * 1000)
  const wave = chip.querySelector('.audio-chip-wave')
  chip.classList.toggle('playing', playing)
  chip.style.setProperty('--audio-progress', String(duration > 0 ? position / duration : 0))
  setAttribute(play, 'aria-label', playing ? 'Pause recording' : `Play recording, ${total}`)
  setAttribute(play?.querySelector('path') ?? null, 'd', playing ? PAUSE : PLAY)
  setAttribute(wave, 'aria-valuenow', String(Math.floor(position)))
  setAttribute(wave, 'aria-valuetext', `${elapsed} of ${total}`)
  setText(time, failed.has(id) ? 'Can’t play' : playing || position > 0 ? elapsed : total)
  const speedButton = chip.querySelector('.audio-chip-speed')
  setText(speedButton, `${speed}×`)
  setAttribute(speedButton, 'aria-label', `Speed ${speed}×`)
}

function repaint(id: string) {
  for (const chip of chips(id)) paint(chip)
}

function follow() {
  cancelAnimationFrame(frame)
  if (!player || !playingId) return
  // Leaving the note takes the controls away, so playback stops with them.
  if (!player.paused && chips(playingId).length === 0) player.pause()
  repaint(playingId)
  if (!player.paused) frame = requestAnimationFrame(follow)
}

async function source(asset: AudioAsset): Promise<string> {
  let url = sources.get(asset.id)
  if (!url) {
    url = URL.createObjectURL(await (await fetch(asset.dataURL)).blob())
    sources.set(asset.id, url)
  }
  return url
}

async function play(id: string) {
  const asset = assets.get(id)
  if (!asset) return
  if (playingId !== id || !player || failed.has(id)) {
    stop()
    failed.delete(id)
    const audio = new Audio()
    player = audio
    playingId = id
    audio.addEventListener('loadedmetadata', () => { audio.currentTime = positions.get(id) ?? 0 })
    audio.addEventListener('ended', () => {
      if (player !== audio) return
      audio.currentTime = 0
      positions.delete(id)
      follow()
    })
    for (const type of ['play', 'pause', 'seeked']) audio.addEventListener(type, () => { if (player === audio) follow() })
    try {
      audio.src = await source(asset)
    } catch {
      if (player === audio) fail(id)
      return
    }
    // Another recording took over, or this one was removed, while loading.
    if (player !== audio) return
  }
  const audio = player
  audio.defaultPlaybackRate = speed
  audio.playbackRate = speed
  try {
    await audio.play()
  } catch (error) {
    // Pausing before playback starts also rejects; that is not a failure.
    if (player === audio && !(error instanceof DOMException && error.name === 'AbortError')) fail(id)
  }
}

function fail(id: string) {
  stop()
  failed.add(id)
  repaint(id)
}

function toggle(id: string) {
  if (playingId === id && player && !player.paused) player.pause()
  else void play(id)
}

function seek(id: string, seconds: number) {
  const position = Math.max(0, Math.min(durationOf(id), seconds))
  positions.set(id, position)
  if (playingId === id && player && player.readyState > 0) player.currentTime = position
  repaint(id)
}

function cycleSpeed() {
  speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!
  try { localStorage.setItem(SPEED_KEY, String(speed)) } catch { /* Storage can be blocked. */ }
  if (player) player.playbackRate = speed
  for (const chip of document.querySelectorAll<HTMLElement>(AUDIO_SELECTOR)) paint(chip)
}

function stop() {
  if (!player || !playingId) return
  const id = playingId
  const position = positionOf(id)
  if (position > 0) positions.set(id, position)
  cancelAnimationFrame(frame)
  player.pause()
  player = null
  playingId = null
  repaint(id)
}

// Keeps chips current with the store and plays them from any surface.
export function installAudioChips(subscribe: (run: (audio: AudioAsset[]) => void) => () => void): () => void {
  let previous: AudioAsset[] | null = null
  try {
    const saved = Number(localStorage.getItem(SPEED_KEY))
    if (SPEEDS.includes(saved)) speed = saved
  } catch { /* Storage can be blocked. */ }
  const unsubscribe = subscribe((audio) => {
    if (audio === previous) return
    previous = audio
    assets.clear()
    for (const asset of audio) assets.set(asset.id, asset)
    for (const [id, url] of sources) if (!assets.has(id)) { URL.revokeObjectURL(url); sources.delete(id) }
    if (playingId && !assets.has(playingId)) stop()
    hydrate(document)
  })
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) if (node instanceof Element) hydrate(node)
  })
  observer.observe(document.body, { subtree: true, childList: true })
  const target = (event: Event) => event.target instanceof Element ? event.target.closest<HTMLElement>(AUDIO_SELECTOR) : null
  // The chip sits in editable text; pressing it must not move the caret.
  const press = (event: Event) => { if (target(event)) event.preventDefault() }
  const click = (event: MouseEvent) => {
    const chip = target(event)
    if (!chip || !(event.target instanceof Element)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.target.closest('.audio-chip-speed')) cycleSpeed()
    else if (event.target.closest('.audio-chip-play')) toggle(chip.dataset.balanceAudio ?? '')
  }
  const scrubTo = (clientX: number) => {
    if (!scrub) return
    const rect = scrub.wave.getBoundingClientRect()
    const fraction = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0
    scrub.seconds = fraction * durationOf(scrub.id)
    repaint(scrub.id)
  }
  const pointerdown = (event: PointerEvent) => {
    const id = target(event)?.dataset.balanceAudio ?? ''
    const wave = event.target instanceof Element ? event.target.closest('.audio-chip-wave') : null
    if (!wave || !assets.has(id) || event.button !== 0 || !event.isPrimary) return
    scrub = { id, pointerId: event.pointerId, wave, seconds: 0 }
    wave.setPointerCapture(event.pointerId)
    scrubTo(event.clientX)
  }
  const pointermove = (event: PointerEvent) => { if (scrub?.pointerId === event.pointerId) scrubTo(event.clientX) }
  // Letting go plays from there; a cancelled drag (the page scrolled) changes nothing.
  const pointerup = (event: PointerEvent) => {
    if (scrub?.pointerId !== event.pointerId) return
    scrubTo(event.clientX)
    const { id, seconds } = scrub
    scrub = null
    seek(id, seconds)
    void play(id)
  }
  const pointercancel = (event: PointerEvent) => {
    if (scrub?.pointerId !== event.pointerId) return
    const { id } = scrub
    scrub = null
    repaint(id)
  }
  // Keys on a focused control belong to the player, not the text around it.
  const keydown = (event: KeyboardEvent) => {
    const id = target(event)?.dataset.balanceAudio ?? ''
    if (!assets.has(id) || !(event.target instanceof Element) || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === ' ' || event.key === 'Enter') {
      event.stopPropagation()
      // Buttons turn these keys into a click themselves.
      if (!event.target.matches('.audio-chip-wave')) return
      event.preventDefault()
      if (!event.repeat) toggle(id)
      return
    }
    if (!event.target.matches('.audio-chip-wave')) return
    const position = positionOf(id)
    const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? position - SEEK_SECONDS
      : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? position + SEEK_SECONDS
        : event.key === 'Home' ? 0
          : event.key === 'End' ? durationOf(id)
            : null
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    seek(id, next)
  }
  const listeners = { mousedown: press, click, pointerdown, pointermove, pointerup, pointercancel, keydown }
  for (const [type, listener] of Object.entries(listeners)) document.addEventListener(type, listener as EventListener, true)
  return () => {
    unsubscribe()
    observer.disconnect()
    for (const [type, listener] of Object.entries(listeners)) document.removeEventListener(type, listener as EventListener, true)
    scrub = null
    stop()
    for (const url of sources.values()) URL.revokeObjectURL(url)
    sources.clear()
    assets.clear()
    positions.clear()
    failed.clear()
  }
}
