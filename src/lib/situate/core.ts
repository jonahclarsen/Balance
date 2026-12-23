/** Rules and passes. No planner records, notification contents, or telemetry. */
import type { SharedRules } from './sharing'
export type Platform = 'mac' | 'android' | 'windows'
export type Category = 'social' | 'entertainment' | 'ai' | 'custom'
/** minutes caps the pass when this question is asked. */
export type Question = { id: string; text: string; required: boolean | null; when?: { id: string; answer: boolean }; minutes?: number }
export type Target = { id: string; category: Category; kind: 'domain' | 'app' | 'discord'; value: string; codes?: boolean }
// Apps whose blocked notifications don't produce sign-in code notices unless
// turned on; Discord and Signal chats are full of numbers that read as codes.
// Keep in sync with `NO_CODES_BY_DEFAULT` in src-tauri/src/situate.rs.
const NO_CODES_BY_DEFAULT = ['com.discord', 'org.thoughtcrime.securesms']
/** Whether a blocked app's notifications still forward their sign-in codes. */
export const forwardsCodes = (t: Target) => t.codes ?? !NO_CODES_BY_DEFAULT.includes(t.value)
/** Clock minutes, or sunset + that day's offset if later. */
export type Reminder = { from: number; until: number; fromSunset?: number; untilSunset?: number }
export type Mode = {
  id: string; name: string; description: string; color: string; platforms: Platform[]; scheduled: boolean
  dayQuiz: Question[]; nightQuiz: Question[]; targets: Target[]
  /** A scheduled mode that turns on only at evening, not at morning. */
  eveningOnly?: boolean
  /** Notify this many minutes before the mode turns back on. */
  headsUp?: number[]
  /** A reminder mode blocks nothing and has no quiz: it is on daily between these times. */
  reminder?: Reminder
}
export type Settings = {
  wakeMinutes: number; eveningMinutes: number; sunsetOffset: number; lateOffset: number
  lateMinutes: number
  nightMinutes: number; lateNightMinutes: number
}
export type Epoch = { at: number; end: number; phase: 'day' | 'night'; late: number }
export type Window = { mode: string; at: number; end: number }
/** target is '' for the whole mode or an entertainment target's ID for access to that one site. */
export type Grant = { mode: string; target: string; epoch: number; until: number }
export type Document = {
  version: 1; revision: number; settings: Settings; modes: Mode[]; epochs: Epoch[]; windows: Window[]
  manual: Record<string, number>; grants: Grant[]; generatedAt: number
  /** One quiz for an entertainment site, passing every mode that blocks it. */
  accessQuiz: Question[]
  /** Preset revision, so new default targets reach existing rules once. */
  presets?: number
  /** The city, by its time zone, whose sunset every synced device uses; '' for none. */
  sunsetZone?: string
  /** This device's own time zone when last checked, to notice when it travels. Never synced. */
  deviceZone?: string
  /** The replicated rules this device last agreed with; see sharing.ts. */
  syncBase?: SharedRules
}
export type Answers = Record<string, boolean>
const minute = 60_000
const q = (id: string, text: string, required: boolean | null = true): Question => ({ id, text, required })
const entertainment: Question[] = [q('visual', 'Is this visual entertainment?', null), {
  ...q('care', 'Are you eating a meal, doing the dishes, taking a bath, or brushing your teeth?'), when: { id: 'visual', answer: true },
}]
export const MODE_COLORS = ['#d9643a', '#3f9d54', '#5865f2', '#c2418a', '#c9961c', '#2f8fb0', '#8a5cc7', '#6b7b85']
const PRESET_COLORS: Record<string, string> = { dolo: MODE_COLORS[0], 'touch-grass': MODE_COLORS[1], discord: MODE_COLORS[2] }
export const CATEGORIES: { id: Category; label: string; color: string }[] = [
  { id: 'social', label: 'Social', color: '#d0458b' },
  { id: 'entertainment', label: 'Entertainment', color: '#d08a12' },
  { id: 'ai', label: 'AI', color: '#7b5cd6' },
  { id: 'custom', label: 'Other', color: '#5f7d8c' },
]
const target = (category: Category, kind: Target['kind'], value: string): Target => ({ id: `${kind}:${value}`, category, kind, value })
const PRESETS = 18
export const ACTIVE_PROJECTS_MODE = 'active-projects'
const RETIRED_MODES = new Set(['no-active-project', 'high-friction-project'])
/** Lengths offered for an entertainment pass, chosen after its quiz. */
export const ACCESS_MINUTES = [5, 15, 60]
// Google Messages, WhatsApp, Messenger, Instagram, the Feurstagram clone and Signal on Android and Mac.
const messagingApps = ['com.google.android.apps.messaging', 'com.whatsapp', 'net.whatsapp.WhatsApp', 'com.facebook.orca', 'com.facebook.archon', 'com.facebook.archon.developerID', 'com.burbn.instagram', 'com.instagram.android.feurstagram', 'org.thoughtcrime.securesms', 'org.whispersystems.signal-desktop']
  .map(v => target('social', 'app', v))
// VLC V2.0, a custom Mac build with its own bundle ID.
const vlcV2 = target('entertainment', 'app', 'org.jonah.vlc-race')
// Discord's Mac app.
const discordMac = target('custom', 'app', 'com.hnc.Discord')
const DISCORD_PHONE_ONLY = 'Discord on your phone.'
const reminder = (id: string, name: string, description: string, color: string, hours: Reminder): Mode =>
  ({ id, name, description, color, platforms: ['mac', 'android'], scheduled: false, dayQuiz: [], nightQuiz: [], targets: [], reminder: hours })
export function defaults(now = Date.now()): Document {
  const targets: Target[] = [
    ...['instagram.com', 'facebook.com', 'tiktok.com', 'reddit.com', 'x.com', 'twitter.com', 'threads.net', 'bsky.app', 'snapchat.com'].map(v => target('social', 'domain', v)),
    ...['com.instagram.android', 'com.facebook.katana', 'com.zhiliaoapp.musically', 'com.reddit.frontpage', 'com.twitter.android', 'com.snapchat.android', 'xyz.blueskyweb.app'].map(v => target('social', 'app', v)),
    ...messagingApps,
    ...['youtube.com', 'youtu.be', 'netflix.com', 'twitch.tv', 'disneyplus.com'].map(v => target('entertainment', 'domain', v)),
    ...['org.videolan.vlc', 'com.google.android.youtube', 'com.netflix.mediaclient'].map(v => target('entertainment', 'app', v)),
    vlcV2,
    ...['chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'perplexity.ai', 'copilot.microsoft.com', 'grok.com'].map(v => target('ai', 'domain', v)),
    ...['com.openai.codex', 'com.openai.chat', 'com.openai.chatgpt', 'com.anthropic.claudefordesktop', 'com.anthropic.claude', 'com.google.android.apps.bard'].map(v => target('ai', 'app', v)),
  ]
  const thrust = [q('thrust', 'Did you do one thrust? Get up and thrust your chosen object in and out of your bag.')]
  const doc: Document = {
    version: 1, revision: 0, presets: PRESETS, generatedAt: now, manual: {}, grants: [], epochs: [], windows: [], accessQuiz: entertainment,
    settings: { wakeMinutes: 420, eveningMinutes: 1290, sunsetOffset: 240, lateOffset: 480, lateMinutes: 150, nightMinutes: 50, lateNightMinutes: 25 },
    modes: [
      { id: 'dolo', name: 'Dolo', description: 'Social and messaging apps, plus entertainment.', color: PRESET_COLORS.dolo, platforms: ['mac', 'android'], scheduled: true, dayQuiz: thrust, nightQuiz: thrust, targets: targets.filter(t => t.category !== 'ai') },
      { id: 'touch-grass', name: 'Touch grass', description: 'AI chats and entertainment.', color: PRESET_COLORS['touch-grass'], platforms: ['mac', 'android'], scheduled: true, eveningOnly: true, headsUp: [15, 5], dayQuiz: [], nightQuiz: [q('peed', 'Have you just peed?'), q('bed', 'Have you spent one minute in bed with the lights off and Herdr muted?')], targets: targets.filter(t => t.category !== 'social') },
      reminder(ACTIVE_PROJECTS_MODE, 'Active Projects', 'Time for your active projects.', MODE_COLORS[5], { from: 420, until: 1170, untilSunset: 120 }),
      { id: 'discord', name: 'Discord', description: 'The Discord app and website.', color: PRESET_COLORS.discord, platforms: ['mac', 'android'], scheduled: false, dayQuiz: [q('intentional', 'Do you have a specific reason to open Discord now?')], nightQuiz: [q('intentional', 'Do you have a specific reason to open Discord now?')], targets: [target('custom', 'app', 'com.discord'), discordMac, target('custom', 'domain', 'discord.com')] },
    ],
  }
  return regenerate(doc, now)
}
type Legacy = { categories?: unknown; enabled?: unknown; latitude?: unknown; longitude?: unknown; accessMinutes?: unknown; accessQuiz?: Question[] }
/** Drops retired modes, including ones an older device still syncs. */
export function withoutRetiredModes<T extends Pick<Document, 'modes' | 'manual' | 'grants'>>(rules: T): T {
  const manualIds = Object.keys(rules.manual)
  if (!rules.modes.some(({ id }) => RETIRED_MODES.has(id)) &&
      !manualIds.some(id => RETIRED_MODES.has(id)) && !rules.grants.some(({ mode }) => RETIRED_MODES.has(mode))) return rules
  return {
    ...rules,
    modes: rules.modes.filter(({ id }) => !RETIRED_MODES.has(id)),
    manual: Object.fromEntries(Object.entries(rules.manual).filter(([id]) => !RETIRED_MODES.has(id))),
    grants: rules.grants.filter(({ mode }) => !RETIRED_MODES.has(mode)),
  }
}

export function upgradePresets(saved: Document): Document {
  const doc = withoutRetiredModes(saved)
  const windows = doc.windows?.some(({ mode }) => RETIRED_MODES.has(mode))
    ? doc.windows.filter(({ mode }) => !RETIRED_MODES.has(mode))
    : doc.windows
  const version = doc.presets ?? 1
  if (version >= PRESETS) return windows === doc.windows ? doc : { ...doc, windows }
  // v2 added messaging apps to Dolo and v3 mode colors. v3 briefly dropped entertainment
  // access, which v4 restores, and the global switch gave way to per-mode control. v5 takes
  // the sunset location from the time zone instead of entered coordinates; v6 adds descriptions
  // and v7 the reminder modes. v9 turns Touch grass on only at evening, with 15- and 5-minute heads-ups; v10 replaces
  // each mode's entertainment quiz with one shared quiz, keeping Dolo's; v11 asks each
  // entertainment pass for its length instead of a fixed one; v12 shortens untouched night
  // passes from 60 and 30 minutes to 50 and 25; v13 moves untouched Active Projects
  // hours; v14 adds VLC V2.0; v15 added a reminder that v18 retires; v16 retires a reminder;
  // v17 extends Discord to desktop, adding its Mac app.
  const preset = defaults(doc.generatedAt).modes
  const legacy = doc.modes as (Mode & Legacy)[]
  const accessQuiz = doc.accessQuiz ?? [legacy.find(m => m.id === 'dolo'), ...legacy].find(m => m?.accessQuiz?.length)?.accessQuiz ?? entertainment
  const modes = doc.modes.map((m: Partial<Mode> & Mode & Legacy, i) => {
    const { categories: _categories, accessQuiz: _accessQuiz, ...mode } = m
    const messaging = version < 2 && m.id === 'dolo' ? [...m.targets, ...messagingApps.filter(t => !m.targets.some(x => x.id === t.id))] : m.targets
    const vlc = version < 14 && messaging.some(t => t.category === 'entertainment') && !messaging.some(t => t.id === vlcV2.id) ? [...messaging, vlcV2] : messaging
    const desktopDiscord = version < 17 && m.id === 'discord'
    const targets = desktopDiscord && !vlc.some(t => t.id === discordMac.id) ? [...vlc, discordMac] : vlc
    const fallback = preset.find(p => p.id === m.id)
    const evening = version < 9 && m.id === 'touch-grass' && m.scheduled ? { eveningOnly: true, headsUp: m.headsUp ?? [15, 5] } : {}
    const hours = version < 13 && m.id === ACTIVE_PROJECTS_MODE && m.reminder?.until === 1200
      ? { reminder: { ...m.reminder, until: 1170, untilSunset: 120 } }
      : {}
    const desktop = desktopDiscord ? { platforms: m.platforms.includes('mac') ? m.platforms : [...m.platforms, 'mac' as const] } : {}
    const description = desktopDiscord && m.description === DISCORD_PHONE_ONLY ? fallback?.description : m.description
    return { ...mode, ...evening, ...hours, ...desktop, color: m.color ?? PRESET_COLORS[m.id] ?? MODE_COLORS[i % MODE_COLORS.length], description: description ?? fallback?.description ?? '', targets }
  })
  const { enabled: _enabled, ...rest } = doc as Document & Legacy
  const { latitude: _latitude, longitude: _longitude, accessMinutes: _accessMinutes, ...kept } = doc.settings as Settings & Legacy
  const settings = version < 12 && kept.nightMinutes === 60 && kept.lateNightMinutes === 30 ? { ...kept, nightMinutes: 50, lateNightMinutes: 25 } : kept
  const grants = doc.grants.map(g => ({ ...g, target: g.target ?? '' }))
  const reminders = version < 7 ? preset.filter(p => p.id === ACTIVE_PROJECTS_MODE && !modes.some(m => m.id === p.id)) : []
  return { ...rest, presets: PRESETS, accessQuiz, settings, modes: [...modes, ...reminders], grants, windows: windows ?? [] }
}
// NOAA solar geometry. Calculate locally; coordinates never leave this device.
export function sunset(date: Date, latitude: number, longitude: number): number | null {
  const rad = Math.PI / 180
  const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12).getTime()
  const days = (noon - Date.UTC(2000, 0, 1, 12)) / 86_400_000
  const n = Math.round(days - 0.0009 + longitude / 360)
  const j = 0.0009 - longitude / 360 + n
  const m = (357.5291 + 0.98560028 * j) * rad
  const c = 1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m)
  const l = (m / rad + c + 180 + 102.9372) * rad
  const transit = 2451545 + j + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * l)
  const dec = Math.asin(Math.sin(l) * Math.sin(23.44 * rad))
  const cosine = (Math.sin(-0.833 * rad) - Math.sin(latitude * rad) * Math.sin(dec)) / (Math.cos(latitude * rad) * Math.cos(dec))
  if (cosine < -1 || cosine > 1) return null
  return (transit + Math.acos(cosine) / (2 * Math.PI) - 2440587.5) * 86_400_000
}
/** Sunset plus an offset, on the nearest quarter hour of the local clock. */
function afterSunset(sun: number, offset: number): number {
  const at = new Date(sun + offset * minute)
  at.setMinutes(Math.round(at.getMinutes() / 15) * 15, 0, 0)
  return at.getTime()
}
function clock(day: Date, minutes: number): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes).getTime()
}
export type Location = { name: string; zone: string; latitude: number; longitude: number }
// The largest Canadian city in each Canadian time zone.
const CITIES: Location[] = [
  { name: 'Vancouver', zone: 'America/Vancouver', latitude: 49.28, longitude: -123.12 },
  { name: 'Whitehorse', zone: 'America/Whitehorse', latitude: 60.72, longitude: -135.06 },
  { name: 'Calgary', zone: 'America/Edmonton', latitude: 51.05, longitude: -114.07 },
  { name: 'Saskatoon', zone: 'America/Regina', latitude: 52.13, longitude: -106.67 },
  { name: 'Winnipeg', zone: 'America/Winnipeg', latitude: 49.9, longitude: -97.14 },
  { name: 'Toronto', zone: 'America/Toronto', latitude: 43.65, longitude: -79.38 },
  { name: 'Halifax', zone: 'America/Halifax', latitude: 44.65, longitude: -63.57 },
  { name: "St. John's", zone: 'America/St_Johns', latitude: 47.56, longitude: -52.71 },
]
function utcOffset(zone: string, at: number): number | null {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(at).find(p => p.type === 'timeZoneName')?.value ?? ''
    const m = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(name)
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) : null
  } catch { return null }
}
/** Sunset comes from the largest Canadian city sharing this time zone's offsets, or none outside them. */
export function timeZoneLocation(zone = Intl.DateTimeFormat().resolvedOptions().timeZone, year = new Date().getFullYear()): Location | null {
  const exact = CITIES.find(c => c.zone === zone)
  if (exact) return exact
  const offsets = (z: string) => [utcOffset(z, Date.UTC(year, 0, 15)), utcOffset(z, Date.UTC(year, 6, 15))]
  const [winter, summer] = offsets(zone)
  if (winter === null) return null
  const matches = CITIES.filter(c => offsets(c.zone)[0] === winter)
  return matches.find(c => offsets(c.zone)[1] === summer) ?? matches[0] ?? null
}
/** The shared sunset city, or this device's own until one is shared. */
export function sunsetLocation(doc: Document): Location | null {
  if (doc.sunsetZone === '') return null
  return CITIES.find(c => c.zone === doc.sunsetZone) ?? timeZoneLocation()
}
/**
 * Devices side by side can report different time zones with the same clock, which
 * would give each its own sunset. So one city is shared: a computer picks it first,
 * then whichever device last moved to another time zone.
 */
export function followTimeZone(doc: Document, platform: Platform, zone = Intl.DateTimeFormat().resolvedOptions().timeZone): Document {
  const shared = doc.sunsetZone ?? doc.syncBase?.sunsetZone
  const moved = doc.deviceZone !== undefined && doc.deviceZone !== zone
  const picks = moved || (shared === undefined && platform !== 'android')
  const sunsetZone = picks ? timeZoneLocation(zone)?.zone ?? '' : shared
  return { ...doc, deviceZone: zone, ...(sunsetZone === undefined ? {} : { sunsetZone }) }
}
function reminderTime(day: Date, minutes: number, offset: number | undefined, sunDay: Date, location: Location | null): number {
  const at = clock(day, minutes)
  if (offset === undefined || !location) return at
  const sun = sunset(sunDay, location.latitude, location.longitude)
  return sun === null ? at : Math.max(at, afterSunset(sun, offset))
}
/** The reminder's hours starting on this day. It has none when its start passes its end. */
export function reminderWindow(reminder: Reminder, day: Date, location: Location | null): { at: number; end: number } {
  const { from, until, fromSunset, untilSunset } = reminder
  const endDay = new Date(day); if (until <= from) endDay.setDate(endDay.getDate() + 1)
  // A time after midnight belongs to the night following the previous day's sunset.
  const night = (minutes: number) => { const d = new Date(day); if (minutes < 300) d.setDate(d.getDate() - 1); return d }
  // An end on the next day measures from the sunset of the day it started.
  return { at: reminderTime(day, from, fromSunset, night(from), location), end: reminderTime(endDay, until, untilSunset, until <= from ? day : night(until), location) }
}
export function regenerate(doc: Document, now = Date.now(), location = sunsetLocation(doc)): Document {
  const { settings: s } = doc
  const epochs: Epoch[] = []
  // Dates, rather than 24-hour additions, preserve local wall clocks across DST.
  for (let i = -2; i < 400; i++) {
    const day = new Date(now); day.setDate(day.getDate() + i)
    const wake = clock(day, s.wakeMinutes)
    const nextDay = new Date(day); nextDay.setDate(nextDay.getDate() + 1)
    const end = clock(nextDay, s.wakeMinutes)
    const sun = location ? sunset(day, location.latitude, location.longitude) : null
    const evening = Math.min(end - minute, Math.max(wake + minute, clock(day, s.eveningMinutes), sun === null ? 0 : afterSunset(sun, s.sunsetOffset)))
    // Late clock belongs to the night following this day's sunset.
    const lateDay = s.lateMinutes < s.eveningMinutes ? nextDay : day
    const rawLate = sun === null ? clock(lateDay, s.lateMinutes) : afterSunset(sun, s.lateOffset)
    const late = Math.max(evening, Math.min(end, rawLate))
    epochs.push({ at: wake, end: evening, phase: 'day', late }, { at: evening, end, phase: 'night', late })
  }
  const windows: Window[] = []
  for (const mode of doc.modes) {
    if (!mode.reminder) continue
    for (let i = -2; i < 400; i++) {
      const day = new Date(now); day.setDate(day.getDate() + i)
      const { at, end } = reminderWindow(mode.reminder, day, location)
      if (at < end) windows.push({ mode: mode.id, at, end })
    }
  }
  return { ...doc, generatedAt: now, epochs, windows, grants: doc.grants.filter(g => g.until > now) }
}
export function epoch(doc: Document, now: number): Epoch | undefined { return doc.epochs.find(e => e.at <= now && now < e.end) }
/** The extra hour uses the same replicated manual start time as other modes. */
export function activeProjectsOverride(doc: Document, mode: Mode): { at: number; end: number } | null {
  const at = doc.manual[mode.id]
  return mode.id === ACTIVE_PROJECTS_MODE && mode.reminder && at > 0
    ? { at, end: at + 60 * minute }
    : null
}

export function isActive(doc: Document, mode: Mode, platform: Platform, now = Date.now(), targetId = ''): boolean {
  if (!mode.platforms.includes(platform)) return false
  if (mode.reminder) {
    const extra = activeProjectsOverride(doc, mode)
    return Boolean(extra && extra.at <= now && now < extra.end) ||
      doc.windows.some(w => w.mode === mode.id && w.at <= now && now < w.end)
  }
  const activation = activatedAt(doc, mode, now)
  if (!activation) return false
  return !doc.grants.some(g => g.mode === mode.id && (g.target === '' || g.target === targetId) && g.epoch >= activation && g.until > now)
}
const eveningOnly = (mode: Mode) => mode.scheduled && !!mode.eveningOnly
/** When the mode's current on-period began; 0 if it isn't on. */
export function activatedAt(doc: Document, mode: Mode, now: number): number {
  const e = epoch(doc, now)
  const at = e?.at ?? doc.generatedAt
  const scheduled = mode.scheduled && !(eveningOnly(mode) && e?.phase !== 'night')
  // An evening-only mode turned on by hand stays on only until the next morning.
  const manual = doc.manual[mode.id] ?? 0
  return Math.max(scheduled ? at : 0, eveningOnly(mode) && manual < at ? 0 : manual)
}

/** The day (wake to evening) that the current moment belongs to, plus the next wake. */
export function scheduleToday(doc: Document, now: number): { wake: number; evening: number; late: number; nextWake: number } | undefined {
  const i = doc.epochs.findIndex(e => e.at <= now && now < e.end)
  const day = doc.epochs[doc.epochs[i]?.phase === 'night' ? i - 1 : i]
  const night = doc.epochs[doc.epochs.indexOf(day!) + 1]
  return day && night && { wake: day.at, evening: day.end, late: day.late, nextWake: night.end }
}
/** When an off mode comes back on, or null if it stays off until turned on. */
export function backOn(doc: Document, mode: Mode, now: number): number | null {
  if (mode.reminder) return null
  const end = epoch(doc, now)?.end ?? Infinity
  const pass = doc.grants.find(g => g.mode === mode.id && !g.target && g.epoch >= activatedAt(doc, mode, now) && g.until > now)
  if (pass && pass.until < Number.MAX_SAFE_INTEGER && (pass.until < end || !mode.scheduled)) return pass.until
  return nextScheduled(doc, mode, now)
}
/** When the schedule next turns a mode on, after now. */
export function nextScheduled(doc: Document, mode: Mode, now: number): number | null {
  if (!mode.scheduled) return null
  return doc.epochs.find(e => e.at > now && (!eveningOnly(mode) || e.phase === 'night'))?.at ?? null
}
/** When a mode next turns on or off within the next `within` milliseconds, or null. */
export function nextChange(doc: Document, mode: Mode, platform: Platform, now: number, within = 60 * minute): number | null {
  if (!mode.platforms.includes(platform)) return null
  const on = isActive(doc, mode, platform, now)
  // Runs every second for each mode, over more than a year of epochs.
  const soon: number[] = []
  const consider = (t: number) => { if (t > now && t <= now + within) soon.push(t) }
  for (const e of doc.epochs) { consider(e.at); consider(e.end) }
  for (const w of doc.windows) if (w.mode === mode.id) { consider(w.at); consider(w.end) }
  for (const g of doc.grants) if (g.mode === mode.id) consider(g.until)
  const extra = activeProjectsOverride(doc, mode)
  if (extra) { consider(extra.at); consider(extra.end) }
  soon.sort((a, b) => a - b)
  return soon.find(t => isActive(doc, mode, platform, t) !== on) ?? null
}
/** Site passes in force on this platform that end within the next `within` milliseconds, soonest first. */
export function sitePasses(doc: Document, platform: Platform, now: number, within = 60 * minute): { target: Target; until: number }[] {
  const passes = new Map<string, { target: Target; until: number }>()
  for (const g of doc.grants) {
    const mode = doc.modes.find(m => m.id === g.mode)
    const target = mode?.targets.find(t => t.id === g.target)
    if (!mode || !target || g.until > now + within || !isActive(doc, mode, platform, now) || isActive(doc, mode, platform, now, g.target)) continue
    const seen = passes.get(target.id)
    if (!seen || g.until < seen.until) passes.set(target.id, { target, until: g.until })
  }
  return [...passes.values()].sort((a, b) => a.until - b.until)
}
/** The heads-up, in minutes, whose time before an off mode comes back on has been reached. */
export function headsUp(doc: Document, mode: Mode, platform: Platform, now: number): number | null {
  if (!mode.headsUp?.length || isActive(doc, mode, platform, now)) return null
  const on = backOn(doc, mode, now)
  const reached = on === null ? [] : mode.headsUp.filter(m => now >= on - m * minute)
  return reached.length ? Math.min(...reached) : null
}
export function questions(doc: Document, mode: Mode, now: number, targetId = ''): Question[] {
  if (targetId) {
    const t = mode.targets.find(t => t.id === targetId)
    if (!t || t.category !== 'entertainment') throw new Error('This target requires the mode quiz.')
    return doc.accessQuiz
  }
  if (epoch(doc, now)?.phase === 'night') return mode.nightQuiz
  // An evening-only mode is on by day only when turned on by hand, so it turns off without questions.
  return eveningOnly(mode) ? [] : mode.dayQuiz
}
const asked = (question: Question, answers: Answers) => !question.when || answers[question.when.id] === question.when.answer
export function quizProgress(quiz: Question[], answers: Answers): { next?: Question; denied: boolean } {
  for (const [i, question] of quiz.entries()) {
    if (!asked(question, answers)) continue
    if (typeof answers[question.id] !== 'boolean') return { next: question, denied: false }
    // A later question asked on this answer decides instead.
    const followUp = quiz.slice(i + 1).some(q => q.when?.id === question.id && q.when.answer === answers[question.id])
    if (question.required !== null && answers[question.id] !== question.required && !followUp) return { denied: true }
  }
  return { denied: false }
}
/** A Touch grass night pass shrinks to the late-night length when the late-night boundary passes. */
export function nightPassEnd(s: Settings, e: Epoch, now: number): number {
  return Math.min(now + (now >= e.late ? s.lateNightMinutes : s.nightMinutes) * minute, Math.max(now, e.late) + s.lateNightMinutes * minute)
}
/** How many minutes the answers cap a pass at, or Infinity when they set no length. */
function answerLimit(quiz: Question[], answers: Answers): number {
  return Math.min(...quiz.filter(q => asked(q, answers)).map(q => q.minutes ?? Infinity))
}
const nightPass = (mode: Mode, e: Epoch | undefined, targetId: string) => !targetId && mode.id === 'touch-grass' && e?.phase === 'night'
/** Whether a passed quiz asks how long: always for a site, and for a mode when nothing else sets the length. */
export function choosesLength(doc: Document, mode: Mode, answers: Answers, now: number, targetId = ''): boolean {
  return !nightPass(mode, epoch(doc, now), targetId) && answerLimit(questions(doc, mode, now, targetId), answers) === Infinity
}
/** A pass lasts the chosen ACCESS_MINUTES, which a site (targetId) requires; a mode pass without one lasts until the mode next turns on. */
export function grant(doc: Document, modeId: string, answers: Answers, startedAt: number, now = Date.now(), targetId = '', chosen?: number): Document {
  const mode = doc.modes.find(m => m.id === modeId)
  const e = epoch(doc, now)
  if (!mode || !e || epoch(doc, startedAt)?.at !== e.at || startedAt < (doc.manual[modeId] ?? 0)) throw new Error('The rules changed. Please start the quiz again.')
  const quiz = questions(doc, mode, now, targetId)
  const progress = quizProgress(quiz, answers)
  if (progress.denied || progress.next) throw new Error('Complete the quiz before continuing.')
  if ((targetId || chosen !== undefined) && !ACCESS_MINUTES.includes(chosen!)) throw new Error('Choose how long you need.')
  const minutes = Math.min(answerLimit(quiz, answers), chosen ?? Infinity)
  const night = nightPass(mode, e, targetId) ? nightPassEnd(doc.settings, e, now) : Infinity
  // A mode turned on only by hand ignores the schedule, so its pass can outlast the period.
  const until = Math.min(mode.scheduled || targetId ? e.end : Infinity, night, now + minutes * minute)
  // An entertainment pass covers the site in every mode that blocks it.
  const passed = targetId ? doc.modes.filter(m => m.targets.some(t => t.id === targetId && t.category === 'entertainment') && startedAt >= (doc.manual[m.id] ?? 0)).map(m => m.id) : [modeId]
  const entries: Grant[] = passed.map(id => ({ mode: id, target: targetId, epoch: Math.max(e.at, doc.manual[id] ?? 0), until: Math.min(until, Number.MAX_SAFE_INTEGER) }))
  return { ...doc, revision: doc.revision + 1, grants: [...doc.grants.filter(g => !(passed.includes(g.mode) && g.target === targetId)), ...entries] }
}
/** Blocks a site or app again, ending its pass in every mode. */
export function endPass(doc: Document, targetId: string): Document {
  return { ...doc, revision: doc.revision + 1, grants: doc.grants.filter(g => g.target !== targetId) }
}
export function enableMode(doc: Document, mode: string, now = Date.now()): Document {
  const found = doc.modes.find(m => m.id === mode)
  if (!found) throw new Error('Unknown mode')
  if (found.reminder && mode !== ACTIVE_PROJECTS_MODE) throw new Error('Reminder modes follow their hours')
  return { ...doc, revision: doc.revision + 1, manual: { ...doc.manual, [mode]: now }, grants: doc.grants.filter(g => g.mode !== mode) }
}
// Work tools on a blocked site's subdomains stay open unless a target names them.
const WORK_SUBDOMAINS: Record<string, string[]> = { 'facebook.com': ['business', 'adsmanager', 'developers'], 'youtube.com': ['studio'] }
export function matches(target: Target, kind: Target['kind'], value: string): boolean {
  if (kind !== target.kind) return false
  if (kind !== 'domain') return target.value === value
  const host = value.toLowerCase().replace(/\.$/, '')
  const domain = target.value.toLowerCase().replace(/\.$/, '')
  if (host !== domain && !host.endsWith(`.${domain}`)) return false
  return !(WORK_SUBDOMAINS[domain] ?? []).some(s => host === `${s}.${domain}` || host.endsWith(`.${s}.${domain}`))
}
export function validate(doc: Document): void {
  if (doc.version !== 1 || !Array.isArray(doc.modes) || doc.modes.length > 30 || !Array.isArray(doc.accessQuiz)) throw new Error('Unsupported Situate rules')
  validateQuiz(doc.accessQuiz)
  const s = doc.settings
  for (const k of ['wakeMinutes', 'eveningMinutes', 'lateMinutes'] as const) if (!Number.isInteger(s[k]) || s[k] < 0 || s[k] >= 1440) throw new Error('Choose a valid clock time')
  for (const k of ['nightMinutes', 'lateNightMinutes'] as const) if (!Number.isFinite(s[k]) || s[k] < 1 || s[k] > 240) throw new Error('Allow between 1 and 240 minutes')
  for (const k of ['sunsetOffset', 'lateOffset'] as const) if (!Number.isFinite(s[k]) || s[k] < -1440 || s[k] > 1440) throw new Error('Sunset offsets must be within 24 hours')
  const ids = new Set<string>()
  for (const m of doc.modes) {
    if (!/^[a-z0-9-]{1,64}$/.test(m.id) || ids.has(m.id) || !m.name.trim() || m.name.length > 100) throw new Error('Modes need unique IDs and a name')
    ids.add(m.id)
    if (!/^#[0-9a-f]{6}$/i.test(m.color)) throw new Error('Choose a mode color')
    if (typeof m.description !== 'string' || m.description.length > 450) throw new Error('Keep descriptions under 450 characters')
    if (!m.platforms.length || m.platforms.some(p => !['mac', 'android', 'windows'].includes(p))) throw new Error('Choose at least one device')
    validateQuiz(m.dayQuiz); validateQuiz(m.nightQuiz)
    if (m.headsUp && (m.headsUp.length > 5 || m.headsUp.some(t => !Number.isInteger(t) || t < 1 || t > 240))) throw new Error('Heads-ups must be between 1 and 240 minutes')
    if (m.reminder && (![m.reminder.from, m.reminder.until].every(t => Number.isInteger(t) && t >= 0 && t < 1440) || m.reminder.from === m.reminder.until || m.targets.length)) throw new Error('Reminder modes need different start and end times')
    if ([m.reminder?.fromSunset, m.reminder?.untilSunset].some(o => o !== undefined && !(o >= -1440 && o <= 1440))) throw new Error('Sunset offsets must be within 24 hours')
    if (m.targets.length > 300) throw new Error('Use at most 300 targets per mode')
    for (const t of m.targets) {
      if (!t.value || t.value.length > 255 || /[\s/\\]/.test(t.value) || !['domain', 'app', 'discord'].includes(t.kind)) throw new Error('Targets use a domain, bundle/package ID, or Discord channel ID')
    }
  }
}
function validateQuiz(quiz: Question[]): void {
  const seen = new Set<string>()
  if (quiz.length > 50) throw new Error('Use at most 50 questions')
  for (const q of quiz) {
    if (!q.id || seen.has(q.id) || !q.text.trim() || q.text.length > 2000 || ![true, false, null].includes(q.required) || (q.when && !seen.has(q.when.id))) throw new Error('Conditions must refer to an earlier question')
    if (q.minutes !== undefined && !(Number.isFinite(q.minutes) && q.minutes >= 1 && q.minutes <= 240)) throw new Error('Allow between 1 and 240 minutes')
    seen.add(q.id)
  }
}
