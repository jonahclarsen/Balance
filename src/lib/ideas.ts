import { parseNoteBlocksFromClipboard, type ParsedNoteClipboardItem } from './noteClipboard'
import { copiedCodeHTML, htmlLines } from './copiedCode'
import { createPlanItem, escapeHTML, htmlToPlainText, linkifyExternalURLs, sanitizeInlineHTML, todayISO, shiftISODate, wordCount } from './planner'
import { parsePlainTaskClipboard, parseTaskClipboardAsNoteBlocks } from './taskClipboard'
import type { Id, IdeaGroup, IdeaGroupKind, IdeaItem, NoteItem, PlanItem } from './types'

export type IdeaGroupMeta = { kind: IdeaGroupKind; id: Id; label: string; key: string }

// Display order. `key` is the plain letter that moves a selected idea here.
export const IDEA_GROUPS: readonly IdeaGroupMeta[] = [
  { kind: 'backlog', id: 'bucket_backlog', label: 'Backlog', key: 'b' },
  { kind: 'proposition', id: 'bucket_proposition', label: 'Proposition Party', key: 'u' },
  { kind: 'genuine', id: 'bucket_genuine', label: 'Genuinely Worth Doing', key: 'g' },
  { kind: 'possible', id: 'bucket_possible', label: 'Possibly Worth Doing', key: 'p' },
  { kind: 'afterlife', id: 'bucket_afterlife', label: 'Idea Afterlife', key: 'a' },
  { kind: 'trash', id: 'bucket_trash', label: 'Trash', key: 't' },
] as const

export const IDEA_GROUP_KINDS = IDEA_GROUPS.map((group) => group.kind)

export function ideaGroupMeta(kind: IdeaGroupKind): IdeaGroupMeta {
  return IDEA_GROUPS.find((group) => group.kind === kind)!
}

export function ideaGroupId(kind: IdeaGroupKind): Id {
  return ideaGroupMeta(kind).id
}

export function ideaGroupKindForKey(key: string): IdeaGroupKind | null {
  return IDEA_GROUPS.find((group) => group.key === key.toLowerCase())?.kind ?? null
}

const ACTIVE_IDEA_GROUP_KEY = 'balance.activeIdeaGroup.v1'

// Which group the Ideas page shows is per device, like the selected day template.
export function readActiveIdeaGroup(): IdeaGroupKind {
  try {
    const stored = localStorage.getItem(ACTIVE_IDEA_GROUP_KEY)
    return IDEA_GROUPS.find((group) => group.kind === stored)?.kind ?? 'proposition'
  } catch {
    return 'proposition'
  }
}

export function saveActiveIdeaGroup(kind: IdeaGroupKind) {
  try {
    localStorage.setItem(ACTIVE_IDEA_GROUP_KEY, kind)
  } catch {
    // The choice just won't outlast this session.
  }
}

const IDEAS_SEEN_AT_KEY = 'balance.ideasSeenAt.v1'
// Coming back to Ideas after this long starts again at Proposition Party.
export const IDEAS_RETURN_TO_PROPOSITIONS_MS = 30 * 60_000

export function noteIdeasSeen(now = Date.now()) {
  try {
    localStorage.setItem(IDEAS_SEEN_AT_KEY, String(now))
  } catch {
    // Ideas then reopens at Proposition Party.
  }
}

export function ideasSeenRecently(now = Date.now()): boolean {
  try {
    const seenAt = Number(localStorage.getItem(IDEAS_SEEN_AT_KEY))
    return seenAt > 0 && now - seenAt < IDEAS_RETURN_TO_PROPOSITIONS_MS
  } catch {
    return false
  }
}

// Committing an idea takes progressively longer the higher it lands, so the
// buttons unlock on a delay instead of being explained. The Ideas page applies
// it only to unsorted ideas, in Backlog or Proposition Party; the sorter applies it after every answer.
export const IDEA_UNLOCK_MS: Record<IdeaGroupKind, number> = {
  backlog: 0,
  proposition: 0,
  trash: 0,
  afterlife: 1000,
  possible: 2000,
  genuine: 3000,
}

export function ideaUnlockDelay(from: IdeaGroupKind | null, to: IdeaGroupKind): number {
  return from === 'proposition' || from === 'backlog' ? IDEA_UNLOCK_MS[to] : 0
}

export const IDEA_TRASH_RETENTION_DAYS = 30
export const IDEA_TRASH_RETENTION_MS = IDEA_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000

export function ideaTrashExpiresAt(item: IdeaItem): number | null {
  if (!item.bucketedAt) return null
  const bucketedAt = Date.parse(item.bucketedAt)
  return Number.isFinite(bucketedAt) ? bucketedAt + IDEA_TRASH_RETENTION_MS : null
}

export function isIdeaTrashExpired(item: IdeaItem, now = Date.now()): boolean {
  const expiresAt = ideaTrashExpiresAt(item)
  return expiresAt !== null && expiresAt <= now
}

export function ideaGroupItems(groups: IdeaGroup[], kind: IdeaGroupKind): IdeaItem[] {
  return groups.find((group) => group.kind === kind)?.items ?? []
}

export function findIdea(groups: IdeaGroup[], itemId: Id): { group: IdeaGroup; item: IdeaItem; index: number } | null {
  for (const group of groups) {
    const index = group.items.findIndex((item) => item.id === itemId)
    if (index !== -1) return { group, item: group.items[index]!, index }
  }
  return null
}

export const IDEA_SORT_QUESTION = 'Is this worth the time and attention it would cost, compared to other uses of that time?'

// ---- Scheduled reviews ---------------------------------------------------

export type ScheduledIdeaReviewKind = 'genuine' | 'possible'
export const IDEA_REVIEW_SCHEDULE: readonly { kind: ScheduledIdeaReviewKind; days: number }[] = [
  { kind: 'genuine', days: 10 },
  { kind: 'possible', days: 45 },
]
export const IDEA_REVIEW_MAX_DAYS = 365

export function scheduledIdeaReviewDefault(kind: IdeaGroupKind): number | null {
  return IDEA_REVIEW_SCHEDULE.find((schedule) => schedule.kind === kind)?.days ?? null
}

// Whole days from 1 to a year, or null for anything else.
export function parseIdeaReviewDays(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= IDEA_REVIEW_MAX_DAYS ? value : null
}

export function ideaReviewDays(groups: IdeaGroup[], kind: ScheduledIdeaReviewKind): number {
  const stored = groups.find((group) => group.kind === kind)?.reviewDays
  return parseIdeaReviewDays(stored) ?? scheduledIdeaReviewDefault(kind)!
}

export type DueIdeaReview = { kind: ScheduledIdeaReviewKind; days: number; items: IdeaItem[] }

function bucketedDay(item: IdeaItem): string {
  const time = item.bucketedAt ? Date.parse(item.bucketedAt) : NaN
  return Number.isFinite(time) ? todayISO(new Date(time)) : ''
}

// Every sort decision restamps bucketedAt, so a group's oldest stamp marks its
// last review. A review is due that many days later and covers every idea
// placed before today, so finishing it pushes the next one a full cadence out;
// ideas sorted in today wait for the next one.
export function dueIdeaReviews(groups: IdeaGroup[], today = todayISO()): DueIdeaReview[] {
  return IDEA_REVIEW_SCHEDULE.flatMap(({ kind }) => {
    const days = ideaReviewDays(groups, kind)
    const items = ideaGroupItems(groups, kind)
    if (items.length === 0) return []
    const stampDays = items.map(bucketedDay)
    const oldest = [...stampDays].sort()[0]!
    const dueDay = oldest ? shiftISODate(oldest, days) : today
    if (today < dueDay) return []
    return [{ kind, days, items: items.filter((_, index) => stampDays[index]! < today) }]
  })
}

// ---- Backlog ---------------------------------------------------------------

export const BACKLOG_PER_DAY_DEFAULT = 5
export const BACKLOG_PER_DAY_MAX = 100

// Whole numbers from 1 to the maximum, or null for anything else.
export function parseBacklogPerDay(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= BACKLOG_PER_DAY_MAX ? value : null
}

export function backlogPerDay(groups: IdeaGroup[]): number {
  return parseBacklogPerDay(groups.find((group) => group.kind === 'backlog')?.perDay) ?? BACKLOG_PER_DAY_DEFAULT
}

// The Backlog ideas still to sort before a date generates, next first. Ideas
// shown for that date that have since left Backlog, or were reserved for the
// day, count toward its number.
export function dueBacklogIdeas(groups: IdeaGroup[], date: string): { sorted: number; items: IdeaItem[] } {
  const group = groups.find((candidate) => candidate.kind === 'backlog')
  if (!group) return { sorted: 0, items: [] }
  const waiting = group.items.filter((item) => item.dayAssignmentDate !== date)
  const waitingIds = new Set(waiting.map((item) => item.id))
  const shown = group.daySort?.date === date ? group.daySort.shownIdeaIds : []
  const sorted = shown.filter((id) => !waitingIds.has(id)).length
  return { sorted, items: waiting.slice(0, Math.max(0, backlogPerDay(groups) - sorted)) }
}

// ---- Import ----------------------------------------------------------------

// Imports share the notes paste parser (Balance task blocks, Apple Notes,
// Notesnook, checklists, plain lines) so improvements there carry over.
function ideasFromNoteBlocks(blocks: ParsedNoteClipboardItem[]): PlanItem[] {
  return blocks.flatMap((block) => {
    const children = ideasFromNoteBlocks(block.children)
    // A paragraph with hard line breaks is several ideas; list items keep theirs.
    const lines = block.kind === 'bullet' || block.kind === 'numbered' || block.kind === 'checklist'
      ? [block.html]
      : block.html.split(/<br\s*\/?>/i)
    const ideas = lines.flatMap((line) => {
      const html = sanitizeInlineHTML(line).replace(/^(?:<br>|\s)+|(?:<br>|\s)+$/g, '')
      const text = htmlToPlainText(html).trim()
      return text ? [{ ...createPlanItem(text), html, done: block.done }] : []
    })
    if (ideas.length === 0) return children
    const [first, ...rest] = ideas
    return [{ ...first!, children }, ...rest]
  })
}

const BULLET_LINE = /^([ \t]*)(?:(?:[-*+•◦▪‣]|\d+[.)]|[☐☑✓✔])[ \t]+)?(.*)$/

// Text copied in Balance with code arrives formatted; anything else is plain.
function importLines(text: string): { lines: string[]; isHTML: boolean } {
  const copied = copiedCodeHTML(text)
  return copied ? { lines: htmlLines(copied), isHTML: true } : { lines: text.replace(/\r\n?/g, '\n').split('\n'), isHTML: false }
}

function importedIdea(content: string, isHTML: boolean): PlanItem {
  const html = linkifyExternalURLs(isHTML ? content : escapeHTML(content))
  return { ...createPlanItem(isHTML ? htmlToPlainText(html) : content), ...(isHTML || html.includes('<a ') ? { html } : {}) }
}

// Typed or plain-text lists: markers are stripped and indentation nests.
// Balance task blocks keep their rows, links and nesting.
export function parseIdeaImportText(text: string): PlanItem[] {
  const tasks = parsePlainTaskClipboard(text)
  if (tasks) return tasks
  const roots: PlanItem[] = []
  const ancestors: { indent: number; item: PlanItem }[] = []
  const { lines, isHTML } = importLines(text)
  for (const raw of lines) {
    const match = BULLET_LINE.exec(raw)!
    const content = match[2]!.trim()
    if (!content) continue
    const indent = match[1]!.replace(/\t/g, '  ').length
    const item = importedIdea(content, isHTML)
    while (ancestors.length && ancestors.at(-1)!.indent >= indent) ancestors.pop()
    const parent = ancestors.at(-1)?.item
    ;(parent ? parent.children : roots).push(item)
    ancestors.push({ indent, item })
  }
  return roots
}

// One idea from any text: its lines join into one, without list markers.
export function parseSingleIdea(text: string): PlanItem[] {
  const { lines, isHTML } = importLines(text)
  const content = lines
    .map((line) => BULLET_LINE.exec(line)![2]!.trim())
    .filter(Boolean)
    .join(' ')
  return content ? [importedIdea(content, isHTML)] : []
}

// Balance task blocks and rich HTML go through the shared notes parser; bare
// text keeps the bullet-aware line parser.
export function parseIdeaImport(html: string, text: string): PlanItem[] {
  const fromTasks = parseTaskClipboardAsNoteBlocks(text)
  if (fromTasks) return ideasFromNoteBlocks(fromTasks)
  if (html.trim()) {
    const fromNotes = ideasFromNoteBlocks(parseNoteBlocksFromClipboard(text, html))
    if (fromNotes.length > 0) return fromNotes
  }
  return parseIdeaImportText(text)
}

// Parsed ideas as a nested checklist, for pasting into the import list.
export function ideaListHTML(items: PlanItem[]): string {
  const rows = items.map((item) =>
    `<li${item.done ? ' class="checked"' : ''}>${item.html || escapeHTML(item.text)}${item.children.length ? ideaListHTML(item.children) : ''}</li>`)
  return `<ul class="checklist">${rows.join('')}</ul>`
}

// The import list's rows as ideas. Blank rows go, leaving their sub-items.
export function ideasFromNoteItems(items: NoteItem[]): PlanItem[] {
  return items.flatMap((item) => {
    const children = ideasFromNoteItems(item.children)
    if (!item.text.trim() && !item.html.includes('<img')) return children
    return [{ ...createPlanItem(item.text), html: item.html, done: item.done, children }]
  })
}

export function countIdeas(items: PlanItem[]): number {
  return items.reduce((total, item) => total + 1 + countIdeas(item.children), 0)
}

export function countIdeaWords(items: PlanItem[]): number {
  return items.reduce((total, item) => total + wordCount(item.text) + countIdeaWords(item.children), 0)
}
