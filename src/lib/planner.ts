import { balanceURLMatches, parseNavigationURL, navigationURL } from './navigationLinks'
import { IDEA_REVIEW_LABELS, ideasLinkFromURL, type IdeaReviewKind } from './ideaLinks'
import { sanitizeImage } from './imageMarkup'
import { sanitizeAudio } from './audioMarkup'
import { codeHTMLWithBackticks } from './inlineCode'
import { noteTimeHTML, parseNoteTime } from './noteTimeMarkup'
import { isUnboldedBold, textStyleTags } from './textStyleTags'
import type {
  AppState,
  DailyPlan,
  DailyTemplate,
  Id,
  ListInstance,
  ListTemplate,
  ListTemplateItem,
  ListTemplateItemAlternative,
  Metric,
  MetricEntry,
  MetricQuestion,
  MetricQuestionType,
  MoveDirection,
  MovePlacement,
  NoteItem,
  PlanItem,
  TemplateItem,
  TemplateOption,
  TemplateQuestion,
  TemplateListExpansion,
  TemplateQuizAnswers,
  TaskNotification,
} from './types'
import { createDefaultReplicatedPreferences } from './preferences'
import { expandTemplateTimes, templateTimeNotificationTimes } from './templateTimes'

export const DEFAULT_DAILY_REMINDER = "This shouldn't be aspirational"
export const DAY_ROLLOVER_HOUR = 5
export const SIRI_REMINDERS_HEADING = 'reminders from siri:'

export type BackspacePlanItemAtStartResult = {
  items: PlanItem[]
  operation:
    | { action: 'delete_previous'; previousId: Id }
    | {
        action: 'merge'
        previousId: Id
        patch: Partial<Omit<PlanItem, 'id' | 'children'>>
      }
  focusItemId: Id
  focusOffset: number
}

export type BackspaceTemplateOptionAtStartResult = {
  items: TemplateItem[]
  operation:
    | { action: 'delete_previous_item'; previousItemId: Id }
    | { action: 'delete_previous_option'; previousOptionId: Id }
    | {
        action: 'merge'
        previousItemId: Id
        previousOptionId: Id
        patch: Partial<TemplateOption>
      }
  focusOptionId: Id
  focusOffset: number
}

export type BackspaceListTemplateItemAtStartResult = {
  items: ListTemplateItem[]
  operation:
    | { action: 'delete_previous'; previousId: Id }
    | { action: 'merge'; previousId: Id; patch: Partial<ListTemplateItem> }
  focusItemId: Id
  focusOffset: number
}

export function createId(prefix = 'id'): Id {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`
  }

  return `${prefix}_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`
}

/**
 * The calendar day Balance considers "today". Match the widgets by keeping
 * midnight–5am attached to the previous day's plan.
 */
export function todayISO(now = new Date()): string {
  const day = new Date(now)
  if (day.getHours() < DAY_ROLLOVER_HOUR) day.setDate(day.getDate() - 1)
  return calendarDateISO(day)
}

export function shiftISODate(date: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return todayISO()
  return calendarDateISO(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days))
}

export function calendarDateISO(day = new Date()): string {
  const year = day.getFullYear()
  const month = String(day.getMonth() + 1).padStart(2, '0')
  const date = String(day.getDate()).padStart(2, '0')
  return `${year}-${month}-${date}`
}

export function shiftCalendarDateISO(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number)
  const shifted = new Date(year, month - 1, day)
  shifted.setDate(shifted.getDate() + days)
  return calendarDateISO(shifted)
}

export function nowISO(): string {
  return new Date().toISOString()
}

export function createDefaultTemplate(): DailyTemplate {
  const createdAt = nowISO()

  return {
    id: createId('template'),
    name: 'Default day',
    createdAt,
    updatedAt: createdAt,
    items: [
      createTemplateItem('Wake up'),
      // Names the default Daily reading list, so the row opens it.
      createTemplateItem(DEFAULT_READING_LIST_NAME),
      {
        ...createTemplateItem('Move'),
        options: [
          createTemplateOption('Swim', 50),
          createTemplateOption('Lift weights', 50),
        ],
      },
      {
        ...createTemplateItem('Work block'),
        children: [createTemplateItem('Pick the first useful task'), createTemplateItem('Write down next action')],
      },
    ],
  }
}

export const DEFAULT_READING_LIST_NAME = 'Daily reading'

export function createDefaultListTemplates(): ListTemplate[] {
  const entry = (text: string, probability = 100): ListTemplateItem => ({ ...createListTemplateItem(text), probability })
  return [{
    ...createListTemplate(DEFAULT_READING_LIST_NAME),
    items: [
      entry('Remember to be present today'),
      entry("Remember to be careful when driving, people can be stupid and you are risking people's lives: always follow your rules", 50),
      entry('Remember my rule: 1m+ meditation at the start of any motorized vehicular journey'),
      entry('2m+ read a book'),
    ],
  }]
}

export function createDailyTemplate(name = 'New day'): DailyTemplate {
  const createdAt = nowISO()

  return {
    id: createId('template'),
    name,
    createdAt,
    updatedAt: createdAt,
    items: [createTemplateItem()],
  }
}

export function createInitialState(): AppState {
  const template = createDefaultTemplate()
  return {
    schemaVersion: 1,
    deviceId: createId('device'),
    localSequence: 0,
    historyRevision: 0,
    activePlanDate: todayISO(),
    preferences: createDefaultReplicatedPreferences(),
    templates: [template],
    plans: [],
    uneditedPlanItems: [],
    todayTaskCollapses: [],
    templateQuestions: [],
    templateItemConditions: [],
    noteResurfacing: [],
    templateListExpansions: [],
    dayTemplateArchives: [],
    taskNotifications: [],
    situateRules: [],
    listTemplates: createDefaultListTemplates(),
    lists: [],
    metrics: [],
    metricEntries: [],
    projects: [],
    projectCheckIns: [],
    projectSortLayouts: [],
    projectHistoryNotes: [],
    dayGenerations: [],
    ideaBuckets: [],
    voiceClips: [],
    audio: [],
    notes: [],
    images: [],
    operations: [],
  }
}

export function createNoteItem(text = '', kind: import('./types').NoteItemKind = 'paragraph'): import('./types').NoteItem {
  return {
    ...createPlanItem(text),
    id: createId('note_item'),
    kind,
    children: [],
  }
}

export function formatDefaultNoteTitle(now = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  const hour = String(now.getHours() % 12 || 12).padStart(2, '0')
  const minute = String(now.getMinutes()).padStart(2, '0')
  const period = now.getHours() >= 12 ? 'PM' : 'AM'
  return `${year}/${month}/${day} ${hour}:${minute}${period}`
}

export function createNote(title = formatDefaultNoteTitle()): import('./types').Note {
  const createdAt = nowISO()
  return {
    id: createId('note'),
    title,
    items: [createNoteItem()],
    createdAt,
    updatedAt: createdAt,
  }
}

const DEFAULT_NOTE_TITLE = /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}[AP]M$/

// Nothing was written: no body text or images, and a blank or default title.
export function isUnwrittenNote(note: import('./types').Note): boolean {
  const title = note.title.trim()
  if (title && !DEFAULT_NOTE_TITLE.test(title)) return false
  const blank = (items: import('./types').NoteItem[]): boolean =>
    items.every((item) => !item.text.trim() && !item.html.includes('<img') && !item.html.includes('data-balance-audio=') && blank(item.children))
  return blank(note.items)
}

export function createTemplateOption(text = '', probability = 100): TemplateOption {
  return {
    id: createId('option'),
    text,
    html: escapeHTML(text),
    probability,
  }
}

export function createTemplateItem(text = ''): TemplateItem {
  return {
    id: createId('template_item'),
    startMinutes: null,
    endMinutes: null,
    options: [createTemplateOption(text, 100)],
    children: [],
  }
}

export function createPlanItem(text = ''): PlanItem {
  return {
    id: createId('plan_item'),
    text,
    html: escapeHTML(text),
    done: false,
    startMinutes: null,
    endMinutes: null,
    children: [],
  }
}

export type SiriReminderInsertion = {
  items: PlanItem[]
  item: PlanItem
  heading: PlanItem | null
  headingId: Id
  parentId: Id | null
  position: number
  reactivatedItemIds: Id[]
}

export function hasIncompletePlanItems(items: PlanItem[]): boolean {
  return items.some((item) => !item.done || hasIncompletePlanItems(item.children))
}

// Until 7 a.m. the previous calendar day is still being lived, so its open
// tasks don't need processing yet even though Balance has rolled over.
const PROCESS_UNCHECKED_TASKS_ROLLOVER_HOUR = 7
// Days older than this are treated as abandoned rather than awaiting processing.
const PROCESS_UNCHECKED_TASKS_LOOKBACK_DAYS = 30
const PROCESS_UNCHECKED_TASKS_HTML = /^Process unchecked tasks from <a href="balance:\/\/day\/(\d{4}-\d{2}-\d{2})">/

function hasOpenPlanTasks(items: PlanItem[]): boolean {
  return items.some((item) => (!item.done && !isPlanItemTextEmpty(item)) || hasOpenPlanTasks(item.children))
}

// One linked task per earlier day in the past 30 that still has open tasks,
// oldest first.
// Backfilling a past day adds none: follow-up belongs on the day being lived.
export function processUncheckedTasksItems(plans: DailyPlan[], date: string, now = new Date()): PlanItem[] {
  const currentDay = new Date(now)
  if (currentDay.getHours() < PROCESS_UNCHECKED_TASKS_ROLLOVER_HOUR) currentDay.setDate(currentDay.getDate() - 1)
  const current = calendarDateISO(currentDay)
  if (date < current) return []
  const earliestDay = new Date(currentDay)
  earliestDay.setDate(earliestDay.getDate() - PROCESS_UNCHECKED_TASKS_LOOKBACK_DAYS)
  const earliest = calendarDateISO(earliestDay)
  return plans
    .filter((plan) => plan.date >= earliest && plan.date < current && hasOpenPlanTasks(plan.items))
    .map((plan) => plan.date)
    .sort()
    .map((planDate) => {
      const label = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric' }).format(new Date(`${planDate}T12:00:00`))
      return {
        ...createPlanItem(`Process unchecked tasks from ${label}`),
        html: `Process unchecked tasks from <a href="${navigationURL('day', planDate)}">${label}</a>`,
      }
    })
}

export function processUncheckedTasksDate(item: PlanItem): string | null {
  return PROCESS_UNCHECKED_TASKS_HTML.exec(item.html)?.[1] ?? null
}

export function insertSiriReminder(items: PlanItem[], text: string): SiriReminderInsertion {
  const item = createPlanItem(text)
  const existingHeadingPath = findPlanItemPath(items, SIRI_REMINDERS_HEADING)

  if (existingHeadingPath) {
    const reactivatedItemIds: Id[] = []
    const nextItems = appendToExistingSiriHeading(items, existingHeadingPath, item, reactivatedItemIds)
    return {
      items: nextItems,
      item,
      heading: null,
      headingId: existingHeadingPath.at(-1)!,
      parentId: existingHeadingPath.at(-2) ?? null,
      position: -1,
      reactivatedItemIds,
    }
  }

  const heading = {
    ...createPlanItem(SIRI_REMINDERS_HEADING),
    children: [item],
  }
  const insertion = insertBeforeDeepestFirstIncomplete(items, heading)
  return {
    items: insertion.items,
    item,
    heading,
    headingId: heading.id,
    parentId: insertion.parentId,
    position: insertion.position,
    reactivatedItemIds: [],
  }
}

// Quick-add places a plain task where Siri would place its heading: before
// the deepest first incomplete task. The Siri action carries it unchanged.
export function insertQuickTask(items: PlanItem[], text: string): SiriReminderInsertion {
  const item = createPlanItem(text)
  const insertion = insertBeforeDeepestFirstIncomplete(items, item)
  return {
    items: insertion.items,
    item,
    heading: item,
    headingId: item.id,
    parentId: insertion.parentId,
    position: insertion.position,
    reactivatedItemIds: [],
  }
}

function findPlanItemPath(items: PlanItem[], text: string, ancestors: Id[] = []): Id[] | null {
  for (const item of items) {
    const path = [...ancestors, item.id]
    if (item.text === text) return path
    const childPath = findPlanItemPath(item.children, text, path)
    if (childPath) return childPath
  }
  return null
}

function appendToExistingSiriHeading(
  items: PlanItem[],
  path: Id[],
  item: PlanItem,
  reactivatedItemIds: Id[],
): PlanItem[] {
  const [nextId, ...remainingPath] = path
  return items.map((candidate) => {
    if (candidate.id !== nextId) return candidate

    if (candidate.done) reactivatedItemIds.push(candidate.id)
    if (remainingPath.length === 0) {
      return { ...candidate, done: false, children: [...candidate.children, item] }
    }
    return {
      ...candidate,
      done: false,
      children: appendToExistingSiriHeading(candidate.children, remainingPath, item, reactivatedItemIds),
    }
  })
}

function insertBeforeDeepestFirstIncomplete(
  items: PlanItem[],
  heading: PlanItem,
  parentId: Id | null = null,
): { items: PlanItem[]; parentId: Id | null; position: number } {
  const firstIncompleteIndex = items.findIndex((item) => !item.done)
  if (firstIncompleteIndex < 0) {
    return { items: [...items, heading], parentId, position: items.length }
  }

  const firstIncomplete = items[firstIncompleteIndex]
  if (!firstIncomplete.children.some((child) => !child.done)) {
    return {
      items: [...items.slice(0, firstIncompleteIndex), heading, ...items.slice(firstIncompleteIndex)],
      parentId,
      position: firstIncompleteIndex,
    }
  }

  const childInsertion = insertBeforeDeepestFirstIncomplete(firstIncomplete.children, heading, firstIncomplete.id)
  const nextItems = [...items]
  nextItems[firstIncompleteIndex] = { ...firstIncomplete, children: childInsertion.items }
  return { items: nextItems, parentId: childInsertion.parentId, position: childInsertion.position }
}

export function generatePlanFromTemplate(
  template: DailyTemplate,
  date: string,
  dailyReminder = DEFAULT_DAILY_REMINDER,
  quizAnswers: TemplateQuizAnswers = {},
  listTemplates: ListTemplate[] = [],
  listExpansions: TemplateListExpansion[] = [],
  notifications: TaskNotification[] = [],
): DailyPlan {
  const id = createId('plan')
  const items = generatePlanItems(template.items, date, quizAnswers, listTemplates, listExpansions, id, notifications)
  return {
    id,
    date,
    title: formatPlanTitle(date),
    dailyReminder,
    generatedFromTemplateId: template.id,
    createdAt: nowISO(),
    items,
  }
}

export type TemplateQuizStep = {
  itemId: Id
  question: string
  options: TemplateOption[]
  // Questions nested under another question row are asked only when an
  // answer to every such ancestor keeps the row in the day.
  questionAncestorIds: Id[]
  // The question rows that place this question's list in the day or list being
  // generated: answering one with an option that doesn't place it skips this.
  placedBy: { itemId: Id; optionIds: Id[] }[]
  // Set when the row's only answer is blank: the typed answer is appended to
  // this, the question plus a space unless the question already ends in one.
  typedAnswerPrefix: string | null
}

export function isTemplateQuizStepAsked(step: TemplateQuizStep, answers: TemplateQuizAnswers): boolean {
  if (!step.questionAncestorIds.every((id) => answers[id] !== null)) return false
  return step.placedBy.every(({ itemId, optionIds }) => {
    if (!(itemId in answers)) return true
    const answer = answers[itemId]
    return typeof answer === 'string' && optionIds.includes(answer)
  })
}

function questionsByItem(questions: TemplateQuestion[]): Map<Id, string> {
  return new Map(questions.filter(({ question }) => question.trim() !== '').map(({ id, question }) => [id, question]))
}

function templateQuizStep(
  itemId: Id,
  question: string,
  options: TemplateOption[],
  questionAncestorIds: Id[],
  placedBy: TemplateQuizStep['placedBy'],
): TemplateQuizStep {
  const typed = options.length === 1 && isTemplateOptionTextEmpty(options[0])
  const prefix = question.trimStart()
  return {
    itemId,
    question: question.trim(),
    options,
    questionAncestorIds,
    placedBy,
    typedAnswerPrefix: typed ? (/\s$/.test(prefix) ? prefix : `${prefix} `) : null,
  }
}

// Lists that a day row places are asked about right after the row, once each.
export function templateQuizSteps(
  template: DailyTemplate,
  questions: TemplateQuestion[],
  listTemplates: ListTemplate[] = [],
  listExpansions: TemplateListExpansion[] = [],
): TemplateQuizStep[] {
  const context: ListQuizContext = { byItem: questionsByItem(questions), listTemplates, listExpansions, askedListIds: new Set() }
  const { byItem } = context
  const steps: TemplateQuizStep[] = []
  function visit(items: TemplateItem[], ancestors: Id[]) {
    for (const item of items) {
      const question = byItem.get(item.id)
      if (question !== undefined) steps.push(templateQuizStep(item.id, question, item.options, ancestors, []))
      const childAncestors = question === undefined ? ancestors : [...ancestors, item.id]
      steps.push(...placedListQuizSteps(item.id, item.options, question !== undefined, context, childAncestors, []))
      visit(item.children, childAncestors)
    }
  }
  visit(template.items, [])
  return steps
}

type ListQuizContext = {
  byItem: Map<Id, string>
  listTemplates: ListTemplate[]
  listExpansions: TemplateListExpansion[]
  askedListIds: Set<Id>
}

// Questions of the lists a row's wordings expand into.
function placedListQuizSteps(
  itemId: Id,
  wordings: { id: Id; text: string }[],
  asked: boolean,
  context: ListQuizContext,
  questionAncestorIds: Id[],
  placedBy: TemplateQuizStep['placedBy'],
): TemplateQuizStep[] {
  const placing = new Map<ListTemplate, Id[]>()
  for (const wording of wordings) {
    for (const list of expandedTemplateLists(wording, context.listTemplates, context.listExpansions)) {
      placing.set(list, [...(placing.get(list) ?? []), wording.id])
    }
  }
  return [...placing].flatMap(([list, optionIds]) => context.askedListIds.has(list.id)
    ? []
    : listQuizSteps(list, context, questionAncestorIds, asked ? [...placedBy, { itemId, optionIds }] : placedBy))
}

// A list question's answers are the item's wordings; picking one places it
// regardless of its odds.
export function listTemplateQuizSteps(
  template: ListTemplate,
  questions: TemplateQuestion[],
  listTemplates: ListTemplate[] = [],
  listExpansions: TemplateListExpansion[] = [],
): TemplateQuizStep[] {
  return listQuizSteps(template, { byItem: questionsByItem(questions), listTemplates, listExpansions, askedListIds: new Set() }, [], [])
}

function listQuizSteps(
  template: ListTemplate,
  context: ListQuizContext,
  questionAncestorIds: Id[],
  placedBy: TemplateQuizStep['placedBy'],
): TemplateQuizStep[] {
  context.askedListIds.add(template.id)
  const steps: TemplateQuizStep[] = []
  function visit(items: ListTemplateItem[], ancestors: Id[]) {
    for (const item of items) {
      const question = context.byItem.get(item.id)
      if (question !== undefined) {
        const options = listItemVariants(item).map(({ chance, ...variant }) => ({ ...variant, probability: Math.round(chance * 100) }))
        steps.push(templateQuizStep(item.id, question, options, ancestors, placedBy))
      }
      const childAncestors = question === undefined ? ancestors : [...ancestors, item.id]
      steps.push(...placedListQuizSteps(item.id, [item, ...(item.alternatives ?? [])], question !== undefined, context, childAncestors, placedBy))
      visit(item.children, childAncestors)
    }
  }
  visit(template.items, questionAncestorIds)
  return steps
}

function generatePlanItems(
  items: TemplateItem[],
  date: string,
  quizAnswers: TemplateQuizAnswers,
  listTemplates: ListTemplate[],
  listExpansions: TemplateListExpansion[],
  planId: Id,
  notifications: TaskNotification[],
): PlanItem[] {
  return items.flatMap((item) => {
    // An answered question decides the option; an unanswered one keeps its odds.
    const answer = quizAnswers[item.id]
    const option = answer && typeof answer === 'object'
      ? (item.options[0] ? { ...item.options[0], text: answer.text, html: escapeHTML(answer.text) } : null)
      : item.id in quizAnswers
        ? item.options.find(({ id }) => id === answer) ?? null
        : pickOption(item.options)
    const text = option?.text.trim() ?? ''
    if (!option || (text === '' && !option.html.includes('data-balance-image=')) || text.toLowerCase() === '(skip)') {
      return []
    }

    const linkedLists = expandedTemplateLists(option, listTemplates, listExpansions)
    if (linkedLists.length > 0) {
      // Fresh planner IDs keep repeated references independent of list instances.
      const expanded = linkedLists.flatMap((list) => {
        const listNotifications: TaskNotification[] = []
        const generatedList = generateListFromTemplate(list, date, listNotifications, quizAnswers, listTemplates, listExpansions)
        const ids = new Map<Id, Id>()
        const copy = (items: PlanItem[]): PlanItem[] => items.map((entry) => {
          const id = createId('item')
          ids.set(entry.id, id)
          return { ...entry, id, children: copy(entry.children) }
        })
        const copied = copy(generatedList.items)
        for (const record of listNotifications) {
          const itemId = ids.get(record.itemId)!
          notifications.push({ ...record, id: `${itemId}:${record.id.split(':').at(-1)}`, sourceKind: 'plan', sourceId: planId, itemId })
        }
        return copied
      })
      // Template children follow the expanded block once, rather than being duplicated.
      return [...expanded, ...generatePlanItems(item.children, date, quizAnswers, listTemplates, listExpansions, planId, notifications)]
    }

    const expanded = expandTemplateTimes(option.text, option.html || escapeHTML(option.text), date)
    const generatedItem = createPlanItem(expanded.text)
    captureTaskNotifications(option.text, expanded.text, date, 'plan', planId, generatedItem.id, notifications)
    return [
      {
        ...generatedItem,
        html: expanded.html,
        startMinutes: item.startMinutes,
        endMinutes: item.endMinutes,
        timeHidden: item.timeHidden,
        children: generatePlanItems(item.children, date, quizAnswers, listTemplates, listExpansions, planId, notifications),
      },
    ]
  })
}

function pickOption(options: TemplateOption[]): TemplateOption | null {
  if (options.length === 0) return null

  // A lone option below 100% implicitly competes with an empty "skip" of the
  // remaining probability: it appears that often and is simply omitted the rest
  // of the time. (At 100% it always appears, matching the previous behaviour.)
  if (options.length === 1) {
    const probability = Math.max(0, Math.min(100, options[0].probability || 0))
    if (probability >= 100) return options[0]
    return Math.random() * 100 < probability ? options[0] : null
  }

  const total = options.reduce((sum, option) => sum + Math.max(0, option.probability || 0), 0)
  if (total <= 0) return options[0]

  const roll = Math.random() * total
  let cursor = 0

  for (const option of options) {
    cursor += Math.max(0, option.probability || 0)
    if (roll <= cursor) return option
  }

  return options.at(-1) ?? null
}

export function updatePlanItem(items: PlanItem[], itemId: Id, updater: (item: PlanItem) => PlanItem): PlanItem[] {
  return updateTreeNode(items, itemId, updater)
}

// Apply the explicit selection before computing automatic completions. An
// explicitly selected child must not appear in completedDescendantIds.
export function setSelectedPlanItemsDone(items: PlanItem[], itemIds: Id[], done: boolean): PlanItem[] {
  const selected = new Set(itemIds)

  function visit(nodes: PlanItem[]): PlanItem[] {
    let changed = false
    const next = nodes.map((item) => {
      // Like updatePlanItem, stop looking for this ID below its first match.
      const matched = selected.delete(item.id)
      const children = selected.size && item.children.length ? visit(item.children) : item.children
      if (matched) selected.add(item.id)
      if (children === item.children && (!matched || item.done === done)) return item
      changed = true
      return matched ? { ...item, children, done } : { ...item, children }
    })
    return changed ? next : nodes
  }

  return visit(items)
}

export function completePlanItemAncestors(
  items: PlanItem[],
  changedItemIds: Iterable<Id>,
): { items: PlanItem[]; completedParentIds: Id[] } {
  return completePlanItemBranches(items, changedItemIds, false)
}

export function completePlanItemAncestorsAfterRemoval(
  previousItems: PlanItem[],
  items: PlanItem[],
  removedItemIds: Iterable<Id>,
): { items: PlanItem[]; completedParentIds: Id[] } {
  const removedIds = new Set(removedItemIds)
  const affectedParentIds = new Set<Id>()

  function collectAffectedParents(nodes: PlanItem[], ancestors: Id[]): void {
    for (const item of nodes) {
      if (removedIds.has(item.id)) {
        const survivingParentId = ancestors.findLast((ancestorId) => !removedIds.has(ancestorId))
        if (survivingParentId) affectedParentIds.add(survivingParentId)
        continue
      }
      if (item.children.length) collectAffectedParents(item.children, [...ancestors, item.id])
    }
  }

  collectAffectedParents(previousItems, [])
  return completePlanItemBranches(items, affectedParentIds, true)
}

function completePlanItemBranches(
  items: PlanItem[],
  changedItemIds: Iterable<Id>,
  includeChangedItems: boolean,
): { items: PlanItem[]; completedParentIds: Id[] } {
  const changedIds = new Set(changedItemIds)
  const completedParentIds: Id[] = []

  function completeAncestors(nodes: PlanItem[]): { nodes: PlanItem[]; containsChange: boolean } {
    let changed = false
    let containsChange = false
    const nextNodes = nodes.map((item) => {
      if (!item.children.length) {
        containsChange ||= changedIds.has(item.id)
        return item
      }
      const childResult = completeAncestors(item.children)
      const itemContainsChange = changedIds.has(item.id) || childResult.containsChange
      containsChange ||= itemContainsChange

      let nextItem = childResult.nodes === item.children ? item : { ...item, children: childResult.nodes }
      if (
        (childResult.containsChange || (includeChangedItems && changedIds.has(item.id))) &&
        !nextItem.done &&
        nextItem.children.length > 0 &&
        nextItem.children.every((child) => child.done)
      ) {
        nextItem = { ...nextItem, done: true }
        completedParentIds.push(nextItem.id)
      }

      if (nextItem !== item) changed = true
      return nextItem
    })

    return { nodes: changed ? nextNodes : nodes, containsChange }
  }

  const result = completeAncestors(items)
  return { items: result.nodes, completedParentIds }
}

export function completePlanItemDescendants(
  items: PlanItem[],
  changedItemIds: Iterable<Id>,
): { items: PlanItem[]; completedDescendantIds: Id[] } {
  const changedIds = new Set(changedItemIds)
  const completedDescendantIds: Id[] = []

  function completeDescendants(nodes: PlanItem[], belowChangedItem: boolean): PlanItem[] {
    let changed = false
    const nextNodes = nodes.map((item) => {
      const itemIsChanged = changedIds.has(item.id)
      const children = item.children.length ? completeDescendants(item.children, belowChangedItem || itemIsChanged) : item.children
      let nextItem = children === item.children ? item : { ...item, children }

      if (belowChangedItem && !itemIsChanged && !nextItem.done) {
        nextItem = { ...nextItem, done: true }
        completedDescendantIds.push(nextItem.id)
      }

      if (nextItem !== item) changed = true
      return nextItem
    })

    return changed ? nextNodes : nodes
  }

  return {
    items: completeDescendants(items, false),
    completedDescendantIds,
  }
}

export function reconcileNoteChecklistItems(items: NoteItem[]): NoteItem[] {
  return updateNoteChecklistItems(items, new Set(), false)
}

export function patchNoteChecklistItemsDone(items: NoteItem[], itemIds: Id[], done: boolean): NoteItem[] {
  return updateNoteChecklistItems(items, new Set(itemIds), done)
}

function updateNoteChecklistItems(items: NoteItem[], selectedIds: Set<Id>, done: boolean): NoteItem[] {
  type ChecklistResult = { items: NoteItem[]; checklistFrontier: NoteItem[] }

  function update(nodes: NoteItem[], cascade: boolean): ChecklistResult {
    let changed = false
    const checklistFrontier: NoteItem[] = []
    const nextItems = nodes.map((item) => {
      const nextCascade = cascade || (item.kind === 'checklist' && selectedIds.has(item.id))
      const childResult = update(item.children, nextCascade)
      let nextDone = item.done

      if (item.kind === 'checklist') {
        if (nextCascade) {
          nextDone = done
        } else if (childResult.checklistFrontier.length > 0) {
          nextDone = childResult.checklistFrontier.every((child) => child.done)
        }
      }

      const nextItem = childResult.items === item.children && nextDone === item.done
        ? item
        : { ...item, done: nextDone, children: childResult.items }
      if (nextItem !== item) changed = true

      if (item.kind === 'checklist') checklistFrontier.push(nextItem)
      else checklistFrontier.push(...childResult.checklistFrontier)
      return nextItem
    })

    return { items: changed ? nextItems : nodes, checklistFrontier }
  }

  return update(items, false).items
}

export function addPlanItem(items: PlanItem[], parentId: Id | null, item = createPlanItem()): PlanItem[] {
  if (!parentId) return [...items, item]

  return updatePlanItem(items, parentId, (parent) => ({
    ...parent,
    children: [...parent.children, item],
  }))
}

export function splitPlanItem(
  items: PlanItem[],
  itemId: Id,
  patch: Partial<Omit<PlanItem, 'id' | 'children'>>,
  newItem: PlanItem,
  placement: 'before' | 'after' | 'firstChild' = 'after',
  moveChildrenToNewItem = false,
): PlanItem[] {
  let changed = false

  const nextItems = items.flatMap((item) => {
    if (item.id === itemId) {
      changed = true
      if (placement === 'firstChild') {
        return [{ ...item, ...patch, children: [newItem, ...item.children] }]
      }

      const patchedItem = { ...item, ...patch, children: moveChildrenToNewItem ? [] : item.children }
      const insertedItem = moveChildrenToNewItem ? { ...newItem, children: item.children } : newItem
      return placement === 'before' ? [insertedItem, patchedItem] : [patchedItem, insertedItem]
    }

    if (!item.children.length) return item
    const children = splitPlanItem(item.children, itemId, patch, newItem, placement, moveChildrenToNewItem)
    if (children === item.children) return item

    changed = true
    return { ...item, children }
  })

  return changed ? nextItems : items
}

export function deletePlanItem(items: PlanItem[], itemId: Id): PlanItem[] {
  return deletePlanItems(items, [itemId])
}

export function deletePlanItemPreservingChildren(items: PlanItem[], itemId: Id): PlanItem[] {
  return deleteTreeNodePreservingChildren(items, itemId)
}

// Merging an item into the row above hands over its children. When that row is
// its parent they take the item's own place, ahead of its later siblings.
function childrenAfterMerge<T extends TreeNode<T>>(previous: T, current: T): T[] {
  return previous.children.includes(current)
    ? previous.children.flatMap((child) => child === current ? current.children : [child])
    : [...previous.children, ...current.children]
}

// The stored merge always appends, so these children first move out in front of
// the merged item. Empty when appending already puts them in the right place.
export function childrenMovedBeforeMerge<T extends TreeNode<T>>(items: T[], previousId: Id, itemId: Id): Id[] {
  const siblings = findTreeNode(items, previousId)?.children ?? []
  const index = siblings.findIndex(({ id }) => id === itemId)
  return index < 0 || index === siblings.length - 1 ? [] : siblings[index].children.map(({ id }) => id)
}

export function backspacePlanItemAtStart(items: PlanItem[], itemId: Id): BackspacePlanItemAtStartResult | null {
  const flattened = flattenPlanItems(items)
  const currentIndex = flattened.findIndex((item) => item.id === itemId)
  if (currentIndex <= 0) return null

  const current = flattened[currentIndex]
  const previous = flattened[currentIndex - 1]

  if (
    isPlanItemTextEmpty(previous) && previous.children.length === 0 &&
    previous.startMinutes === null && previous.endMinutes === null
  ) {
    return {
      items: deletePlanItem(items, previous.id),
      operation: { action: 'delete_previous', previousId: previous.id },
      focusItemId: current.id,
      focusOffset: 0,
    }
  }

  const previousHTML = previous.html || escapeHTML(previous.text)
  const currentHTML = current.html || escapeHTML(current.text)
  const patch = {
    text: `${previous.text}${current.text}`,
    html: sanitizeInlineHTML(`${previousHTML}${currentHTML}`),
  }
  const withMergedPrevious = updatePlanItem(items, previous.id, (item) => ({
    ...item,
    ...patch,
    children: childrenAfterMerge(item, current),
  }))

  return {
    items: deletePlanItem(withMergedPrevious, current.id),
    operation: {
      action: 'merge',
      previousId: previous.id,
      patch,
    },
    focusItemId: previous.id,
    focusOffset: previous.text.length,
  }
}

export function copyPlanItems(items: PlanItem[], itemIds: Id[]): PlanItem[] {
  return copyTreeNodes(items, new Set(itemIds))
}

export function deletePlanItems(items: PlanItem[], itemIds: Id[]): PlanItem[] {
  return deleteTreeNodes(items, new Set(itemIds))
}

export function clonePlanItemsForPaste(items: PlanItem[]): PlanItem[] {
  return items.map(clonePlanItemForPaste)
}

export function pastePlanItems(
  items: PlanItem[],
  itemsToPaste: PlanItem[],
  targetId: Id | null,
  placement: MovePlacement | 'replace',
): PlanItem[] {
  return pasteTreeNodes(items, itemsToPaste, targetId, placement)
}

export function movePlanItem(
  items: PlanItem[],
  sourceId: Id,
  targetId: Id,
  placement: MovePlacement,
): PlanItem[] {
  return moveTreeNode(items, sourceId, targetId, placement)
}

export function movePlanItemWithinLevel(items: PlanItem[], itemId: Id, direction: MoveDirection): PlanItem[] {
  const index = items.findIndex((item) => item.id === itemId)

  if (index !== -1) {
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= items.length) return items

    const nextItems = [...items]
    const [item] = nextItems.splice(index, 1)
    nextItems.splice(targetIndex, 0, item)
    return nextItems
  }

  let changed = false
  const nextItems = items.map((item) => {
    const children = movePlanItemWithinLevel(item.children, itemId, direction)
    if (children === item.children) return item
    changed = true
    return { ...item, children }
  })

  return changed ? nextItems : items
}

export function movePlanItemsWithinLevel(items: PlanItem[], itemIds: Id[], direction: MoveDirection): PlanItem[] {
  return moveTreeNodesWithinLevel(items, new Set(itemIds), direction)
}

export function outdentPlanItem(items: PlanItem[], itemId: Id): PlanItem[] {
  return outdentItem(items, itemId)
}

export function indentPlanItems(items: PlanItem[], itemIds: Id[]): PlanItem[] {
  const selectedIds = new Set(itemIds)
  if (selectedIds.size === 0) return items

  return indentSelectedItems(items, selectedIds)
}

export function outdentPlanItems(items: PlanItem[], itemIds: Id[]): PlanItem[] {
  return outdentTreeNodes(items, new Set(itemIds))
}

export function defaultPlanItemTimeRange(
  items: PlanItem[],
  itemId: Id,
  planDate = '',
  now = new Date(),
): { startMinutes: number; endMinutes: number } {
  let fallbackStartMinutes = DEFAULT_TIME_START_MINUTES
  if (planDate === todayISO(now) && !containsActiveTimeRange(items)) {
    // Before the 5 a.m. rollover, today's plan represents the previous calendar day.
    const elapsedMinutes = now.getHours() * 60 + now.getMinutes()
      + (planDate === calendarDateISO(now) ? 0 : 24 * 60)
    fallbackStartMinutes = Math.max(fallbackStartMinutes, Math.floor(elapsedMinutes / 15) * 15)
  }
  return defaultTimeRangeFromNearbyTimedItem(items, itemId, fallbackStartMinutes)
}

export function findPlanItem(items: PlanItem[], itemId: Id): PlanItem | null {
  for (const item of items) {
    if (item.id === itemId) return item
    if (!item.children.length) continue
    const child = findPlanItem(item.children, itemId)
    if (child) return child
  }

  return null
}

export function flattenPlanItems(items: PlanItem[]): PlanItem[] {
  return flattenTreeNodes(items)
}

function containsActiveTimeRange(items: PlanItem[]): boolean {
  return items.some((item) => hasActiveTimeRange(item) || containsActiveTimeRange(item.children))
}

export function isPlanItemTextEmpty(item: PlanItem): boolean {
  return !item.html.includes('data-balance-image=') && item.text.trim() === '' && htmlToPlainText(item.html).trim() === ''
}

function clonePlanItemForPaste(item: PlanItem): PlanItem {
  return {
    ...item,
    id: createId('plan_item'),
    children: item.children.map(clonePlanItemForPaste),
  }
}

function moveSelectedItemsAtLevel<T extends { id: Id }>(items: T[], selectedIds: Set<Id>, direction: MoveDirection): T[] {
  if (!items.some((item) => selectedIds.has(item.id))) return items

  const nextItems = [...items]
  let changed = false

  if (direction === 'up') {
    for (let index = 1; index < nextItems.length; index += 1) {
      if (selectedIds.has(nextItems[index].id) && !selectedIds.has(nextItems[index - 1].id)) {
        ;[nextItems[index - 1], nextItems[index]] = [nextItems[index], nextItems[index - 1]]
        changed = true
      }
    }
  } else {
    for (let index = nextItems.length - 2; index >= 0; index -= 1) {
      if (selectedIds.has(nextItems[index].id) && !selectedIds.has(nextItems[index + 1].id)) {
        ;[nextItems[index], nextItems[index + 1]] = [nextItems[index + 1], nextItems[index]]
        changed = true
      }
    }
  }

  return changed ? nextItems : items
}

export function updateTemplateItem(
  items: TemplateItem[],
  itemId: Id,
  updater: (item: TemplateItem) => TemplateItem,
): TemplateItem[] {
  let changed = false
  const nextItems = items.map((item) => {
    if (item.id === itemId) {
      const nextItem = updater(item)
      if (nextItem !== item) changed = true
      return nextItem
    }

    const children = updateTemplateItem(item.children, itemId, updater)
    if (children === item.children) return item

    changed = true
    return { ...item, children }
  })

  return changed ? nextItems : items
}

export function addTemplateItem(items: TemplateItem[], parentId: Id | null, item = createTemplateItem()): TemplateItem[] {
  if (!parentId) return [...items, item]

  return updateTemplateItem(items, parentId, (parent) => ({
    ...parent,
    children: [...parent.children, item],
  }))
}

export function splitTemplateItem(
  items: TemplateItem[],
  itemId: Id,
  optionId: Id,
  patch: Partial<TemplateOption>,
  newItem: TemplateItem,
  placement: 'before' | 'after' | 'firstChild' = 'after',
): TemplateItem[] {
  let changed = false

  const nextItems = items.flatMap((item) => {
    if (item.id === itemId) {
      let optionChanged = false
      const options = item.options.map((option) => {
        if (option.id !== optionId) return option
        optionChanged = true
        return { ...option, ...patch }
      })

      if (!optionChanged) return [item]

      changed = true
      const patchedItem = { ...item, options }
      return placement === 'before' ? [newItem, patchedItem] : [patchedItem, newItem]
    }

    const children = splitTemplateItem(item.children, itemId, optionId, patch, newItem, placement)
    if (children === item.children) return [item]

    changed = true
    return [{ ...item, children }]
  })

  return changed ? nextItems : items
}

export function deleteTemplateItem(items: TemplateItem[], itemId: Id): TemplateItem[] {
  return items
    .filter((item) => item.id !== itemId)
    .map((item) => ({
      ...item,
      children: deleteTemplateItem(item.children, itemId),
    }))
}

export function backspaceTemplateOptionAtStart(
  items: TemplateItem[],
  itemId: Id,
  optionId: Id,
): BackspaceTemplateOptionAtStartResult | null {
  const flattened = flattenTemplateOptions(items)
  const currentIndex = flattened.findIndex((entry) => entry.item.id === itemId && entry.option.id === optionId)
  if (currentIndex <= 0) return null

  const current = flattened[currentIndex]
  const previous = flattened[currentIndex - 1]

  if (isTemplateOptionTextEmpty(previous.option)) {
    if (previous.item.options.length > 1) {
      return {
        items: updateTemplateItem(items, previous.item.id, (item) => ({
          ...item,
          options: item.options.filter((option) => option.id !== previous.option.id),
        })),
        operation: { action: 'delete_previous_option', previousOptionId: previous.option.id },
        focusOptionId: current.option.id,
        focusOffset: 0,
      }
    }

    if (previous.item.children.length === 0) {
      return {
        items: deleteTemplateItem(items, previous.item.id),
        operation: { action: 'delete_previous_item', previousItemId: previous.item.id },
        focusOptionId: current.option.id,
        focusOffset: 0,
      }
    }
  }

  // Merging would silently discard the current item's other alternatives.
  if (previous.item.id !== current.item.id && current.item.options.length > 1) return null

  const previousHTML = previous.option.html || escapeHTML(previous.option.text)
  const currentHTML = current.option.html || escapeHTML(current.option.text)
  const patch = {
    text: `${previous.option.text}${current.option.text}`,
    html: sanitizeInlineHTML(`${previousHTML}${currentHTML}`),
  }
  let nextItems = updateTemplateItem(items, previous.item.id, (item) => ({
    ...item,
    options: item.options.map((option) => (option.id === previous.option.id ? { ...option, ...patch } : option)),
    children: previous.item.id === current.item.id ? item.children : childrenAfterMerge(item, current.item),
  }))

  if (previous.item.id === current.item.id) {
    nextItems = updateTemplateItem(nextItems, current.item.id, (item) => ({
      ...item,
      options: item.options.filter((option) => option.id !== current.option.id),
    }))
  } else {
    nextItems = deleteTemplateItem(nextItems, current.item.id)
  }

  return {
    items: nextItems,
    operation: {
      action: 'merge',
      previousItemId: previous.item.id,
      previousOptionId: previous.option.id,
      patch,
    },
    focusOptionId: previous.option.id,
    focusOffset: previous.option.text.length,
  }
}

function flattenTemplateOptions(items: TemplateItem[]): Array<{ item: TemplateItem; option: TemplateOption }> {
  const flattened: Array<{ item: TemplateItem; option: TemplateOption }> = []
  const visit = (nodes: TemplateItem[]) => {
    for (const item of nodes) {
      for (const option of item.options) flattened.push({ item, option })
      visit(item.children)
    }
  }
  visit(items)
  return flattened
}

function isTemplateOptionTextEmpty(option: TemplateOption): boolean {
  return !option.html.includes('data-balance-image=') && option.text.trim() === '' && htmlToPlainText(option.html).trim() === ''
}

export function copyTemplateItems(items: TemplateItem[], itemIds: Id[]): TemplateItem[] {
  return copyTreeNodes(items, new Set(itemIds))
}

export function deleteTemplateItems(items: TemplateItem[], itemIds: Id[]): TemplateItem[] {
  return deleteTreeNodes(items, new Set(itemIds))
}

export function deleteTemplateItemPreservingChildren(items: TemplateItem[], itemId: Id): TemplateItem[] {
  return deleteTreeNodePreservingChildren(items, itemId)
}

export function cloneTemplateItemsForPaste(items: TemplateItem[]): TemplateItem[] {
  return items.map(cloneTemplateItemForPaste)
}

function cloneTemplateItemForPaste(item: TemplateItem): TemplateItem {
  return {
    ...item,
    id: createId('template_item'),
    options: item.options.map((option) => ({ ...option, id: createId('option') })),
    children: item.children.map(cloneTemplateItemForPaste),
  }
}

export function pasteTemplateItems(
  items: TemplateItem[],
  itemsToPaste: TemplateItem[],
  targetId: Id | null,
  placement: MovePlacement | 'replace',
): TemplateItem[] {
  return pasteTreeNodes(items, itemsToPaste, targetId, placement)
}

export function moveTemplateItemsWithinLevel(items: TemplateItem[], itemIds: Id[], direction: MoveDirection): TemplateItem[] {
  return moveTreeNodesWithinLevel(items, new Set(itemIds), direction)
}

export function indentTemplateItems(items: TemplateItem[], itemIds: Id[]): TemplateItem[] {
  return indentSelectedItems(items, new Set(itemIds))
}

export function outdentTemplateItems(items: TemplateItem[], itemIds: Id[]): TemplateItem[] {
  return outdentTreeNodes(items, new Set(itemIds))
}

export function moveTemplateItem(
  items: TemplateItem[],
  sourceId: Id,
  targetId: Id,
  placement: MovePlacement,
): TemplateItem[] {
  if (sourceId === targetId || containsTemplateItem(findTemplateItem(items, sourceId)?.children ?? [], targetId)) {
    return items
  }

  const extracted = extractTemplateItem(items, sourceId)
  if (!extracted.item) return items

  const inserted = insertTemplateItem(extracted.items, extracted.item, targetId, placement)
  return inserted ?? items
}

export function moveTemplateItemWithinLevel(items: TemplateItem[], itemId: Id, direction: MoveDirection): TemplateItem[] {
  const index = items.findIndex((item) => item.id === itemId)

  if (index !== -1) {
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= items.length) return items

    const nextItems = [...items]
    const [item] = nextItems.splice(index, 1)
    nextItems.splice(targetIndex, 0, item)
    return nextItems
  }

  let changed = false
  const nextItems = items.map((item) => {
    const children = moveTemplateItemWithinLevel(item.children, itemId, direction)
    if (children === item.children) return item
    changed = true
    return { ...item, children }
  })

  return changed ? nextItems : items
}

export function outdentTemplateItem(items: TemplateItem[], itemId: Id): TemplateItem[] {
  return outdentItem(items, itemId)
}

export function defaultTemplateItemTimeRange(items: TemplateItem[], itemId: Id): { startMinutes: number; endMinutes: number } {
  return defaultTimeRangeFromNearbyTimedItem(items, itemId)
}

export function findTemplateItem(items: TemplateItem[], itemId: Id): TemplateItem | null {
  for (const item of items) {
    if (item.id === itemId) return item
    const child = findTemplateItem(item.children, itemId)
    if (child) return child
  }

  return null
}

function containsTemplateItem(items: TemplateItem[], itemId: Id): boolean {
  return Boolean(findTemplateItem(items, itemId))
}

function extractTemplateItem(items: TemplateItem[], itemId: Id): { items: TemplateItem[]; item: TemplateItem | null } {
  let found: TemplateItem | null = null

  const nextItems = items.flatMap((item) => {
    if (item.id === itemId) {
      found = item
      return []
    }

    const childResult = extractTemplateItem(item.children, itemId)
    if (childResult.item) {
      found = childResult.item
      return [{ ...item, children: childResult.items }]
    }

    return [item]
  })

  return { items: nextItems, item: found }
}

function insertTemplateItem(
  items: TemplateItem[],
  itemToInsert: TemplateItem,
  targetId: Id,
  placement: MovePlacement,
): TemplateItem[] | null {
  let inserted = false

  const nextItems = items.flatMap((item) => {
    if (item.id === targetId) {
      inserted = true

      if (placement === 'before') return [itemToInsert, item]
      if (placement === 'after') return [item, itemToInsert]

      return [{ ...item, children: [...item.children, itemToInsert] }]
    }

    const childResult = insertTemplateItem(item.children, itemToInsert, targetId, placement)
    if (childResult) {
      inserted = true
      return [{ ...item, children: childResult }]
    }

    return [item]
  })

  return inserted ? nextItems : null
}

function indentSelectedItems<T extends { id: Id; children: T[] }>(items: T[], selectedIds: Set<Id>): T[] {
  let changed = false

  const recursed = items.map((item) => {
    const children = indentSelectedItems(item.children, selectedIds)
    if (children === item.children) return item

    changed = true
    return { ...item, children }
  })

  const result: T[] = []
  for (let index = 0; index < recursed.length; index += 1) {
    const item = recursed[index]
    const previous = result[result.length - 1]

    if (selectedIds.has(item.id) && previous && !selectedIds.has(previous.id)) {
      // A consecutive selection moves into the same parent. Copy its children
      // once, rather than copying the growing array for every selected sibling.
      const children = [...previous.children, item]
      while (index + 1 < recursed.length && selectedIds.has(recursed[index + 1].id)) {
        children.push(recursed[++index])
      }
      result[result.length - 1] = { ...previous, children }
      changed = true
    } else {
      result.push(item)
    }
  }

  return changed ? result : items
}

function outdentItem<T extends { id: Id; children: T[] }>(items: T[], itemId: Id): T[] {
  for (let parentIndex = 0; parentIndex < items.length; parentIndex += 1) {
    const parent = items[parentIndex]
    const childIndex = parent.children.findIndex((child) => child.id === itemId)

    if (childIndex !== -1) {
      const beforeChildren = parent.children.slice(0, childIndex)
      const itemToPromote = parent.children[childIndex]
      const followingSiblings = parent.children.slice(childIndex + 1)
      const promoted =
        followingSiblings.length > 0
          ? { ...itemToPromote, children: [...itemToPromote.children, ...followingSiblings] }
          : itemToPromote

      return [
        ...items.slice(0, parentIndex),
        { ...parent, children: beforeChildren },
        promoted,
        ...items.slice(parentIndex + 1),
      ]
    }

    const children = outdentItem(parent.children, itemId)
    if (children !== parent.children) {
      return [
        ...items.slice(0, parentIndex),
        { ...parent, children },
        ...items.slice(parentIndex + 1),
      ]
    }
  }

  return items
}

const DEFAULT_TIME_START_MINUTES = 9 * 60
const DEFAULT_TIME_DURATION_MINUTES = 60

function defaultTimeRangeFromNearbyTimedItem<T extends {
  id: Id
  startMinutes: number | null
  endMinutes: number | null
  timeHidden?: boolean | null
  children: T[]
}>(items: T[], itemId: Id, fallbackStartMinutes = DEFAULT_TIME_START_MINUTES): { startMinutes: number; endMinutes: number } {
  const previousResult = previousTimedItem(items, itemId)
  const previous = previousResult.found ? previousResult.previous : null
  if (previousResult.found && !previous) {
    const next = nextTimedItem(items, itemId)
    if (next) {
      // Shorten the range near midnight; at midnight itself, use the first hour.
      const endMinutes = next.startMinutes || DEFAULT_TIME_DURATION_MINUTES
      return { startMinutes: Math.max(0, endMinutes - DEFAULT_TIME_DURATION_MINUTES), endMinutes }
    }
  }
  const startMinutes = previous
    ? previousResult.depth > previous.depth
      ? previous.startMinutes
      : previous.endMinutes
    : fallbackStartMinutes
  const endMinutes = Math.min(startMinutes + DEFAULT_TIME_DURATION_MINUTES, MAX_TIMELINE_MINUTES)

  if (endMinutes > startMinutes) return { startMinutes, endMinutes }

  return {
    startMinutes: Math.max(0, MAX_TIMELINE_MINUTES - DEFAULT_TIME_DURATION_MINUTES),
    endMinutes: MAX_TIMELINE_MINUTES,
  }
}

function nextTimedItem<T extends {
  id: Id
  startMinutes: number | null
  endMinutes: number | null
  timeHidden?: boolean | null
  children: T[]
}>(items: T[], itemId: Id): (T & { startMinutes: number; endMinutes: number }) | null {
  let found = false
  const visit = (siblings: T[]): (T & { startMinutes: number; endMinutes: number }) | null => {
    for (const item of siblings) {
      if (item.id === itemId) {
        found = true
        // A parent's time should not be placed before its own children.
        continue
      }
      if (found && hasActiveTimeRange(item)) return item
      const next = visit(item.children)
      if (next) return next
    }
    return null
  }
  return visit(items)
}

type TimedItemPosition = {
  startMinutes: number
  endMinutes: number
  depth: number
}

function previousTimedItem<T extends {
  id: Id
  startMinutes: number | null
  endMinutes: number | null
  timeHidden?: boolean | null
  children: T[]
}>(
  items: T[],
  itemId: Id,
  previous: TimedItemPosition | null = null,
  depth = 0,
): { found: boolean; previous: TimedItemPosition | null; depth: number } {
  let lastTimedItem = previous

  for (const item of items) {
    if (item.id === itemId) return { found: true, previous: lastTimedItem, depth }

    const itemHasTimeRange = hasActiveTimeRange(item)
    if (itemHasTimeRange) {
      lastTimedItem = {
        startMinutes: item.startMinutes,
        endMinutes: item.endMinutes,
        depth,
      }
    }

    const childResult = previousTimedItem(item.children, itemId, lastTimedItem, depth + 1)
    if (childResult.found) return childResult

    // A timed item contains its descendants' ranges, so it remains the time
    // boundary for the next sibling after its subtree has been traversed.
    // Descendant time only propagates outward when the subtree root is untimed.
    if (!itemHasTimeRange) lastTimedItem = childResult.previous
  }

  return { found: false, previous: lastTimedItem, depth }
}

export type ItemTimeWarning = {
  overlapsPrevious: boolean
  overlapsNext: boolean
  precedesAncestor: boolean
  exceedsAncestor: boolean
}

type MutableItemTimeWarning = ItemTimeWarning
const itemTimeWarningsCache = new WeakMap<object, ReadonlyMap<Id, ItemTimeWarning>>()

// Build every time warning in one tree walk. Only adjacent timed items at the
// same indentation level are compared, so a nested child doesn't make a later
// top-level item look like a conflict. The latest ancestor start and earliest
// ancestor end carry down through recursion.
export function buildItemTimeWarnings<T extends {
  id: Id
  startMinutes: number | null
  endMinutes: number | null
  timeHidden?: boolean | null
  children: T[]
}>(items: T[]): ReadonlyMap<Id, ItemTimeWarning> {
  const cached = itemTimeWarningsCache.get(items)
  if (cached) return cached

  const warnings = new Map<Id, MutableItemTimeWarning>()

  const warningFor = (itemId: Id): MutableItemTimeWarning => {
    let warning = warnings.get(itemId)
    if (!warning) {
      warning = { overlapsPrevious: false, overlapsNext: false, precedesAncestor: false, exceedsAncestor: false }
      warnings.set(itemId, warning)
    }
    return warning
  }

  const visit = (
    siblings: T[],
    ancestorStartMinutes: number | null,
    ancestorEndMinutes: number | null,
  ) => {
    let previousTimedItem: T | null = null

    for (const item of siblings) {
      const isTimed = hasActiveTimeRange(item)

      if (isTimed) {
        const warning = warningFor(item.id)

        if (previousTimedItem && item.startMinutes! < previousTimedItem.endMinutes!) {
          warning.overlapsPrevious = true
          warningFor(previousTimedItem.id).overlapsNext = true
        }

        if (ancestorStartMinutes !== null && item.startMinutes! < ancestorStartMinutes) {
          warning.precedesAncestor = true
        }

        if (ancestorEndMinutes !== null && item.endMinutes! > ancestorEndMinutes) {
          warning.exceedsAncestor = true
        }

        previousTimedItem = item
      }

      if (!item.children.length) continue
      const childAncestorStartMinutes =
        !isTimed
          ? ancestorStartMinutes
          : ancestorStartMinutes === null
            ? item.startMinutes
            : Math.max(ancestorStartMinutes, item.startMinutes)
      const childAncestorEndMinutes =
        !isTimed
          ? ancestorEndMinutes
          : ancestorEndMinutes === null
            ? item.endMinutes
            : Math.min(ancestorEndMinutes, item.endMinutes)
      visit(item.children, childAncestorStartMinutes, childAncestorEndMinutes)
    }
  }

  visit(items, null, null)
  itemTimeWarningsCache.set(items, warnings)
  return warnings
}

export function hasActiveTimeRange(item: {
  startMinutes: number | null
  endMinutes: number | null
  timeHidden?: boolean | null
}): item is { startMinutes: number; endMinutes: number; timeHidden?: boolean | null } {
  return item.timeHidden !== true && item.startMinutes !== null && item.endMinutes !== null
}

export function formatMinutes(minutes: number): string {
  const normalized = ((minutes % 1440) + 1440) % 1440
  const hours = Math.floor(normalized / 60)
  const mins = normalized % 60
  const suffix = hours >= 12 ? 'pm' : 'am'
  const hour12 = hours % 12 || 12
  return mins === 0 ? `${hour12}${suffix}` : `${hour12}:${String(mins).padStart(2, '0')}${suffix}`
}

// Include noon the following day so the upper boundary stays on the time grid.
export const MAX_TIMELINE_MINUTES = 36 * 60

export function clampMinutes(minutes: number): number {
  return Math.max(0, Math.min(MAX_TIMELINE_MINUTES, minutes))
}

// A day whose items were all deleted shows and generates as if it never was.
// Its record stays, so undo, sync and its other fields keep working.
export function generatedPlanForDate(plans: DailyPlan[], date: string): DailyPlan | undefined {
  return plans.find((plan) => plan.date === date && plan.items.length > 0)
}

export function formatPlanTitle(date: string): string {
  const parsed = new Date(`${date}T12:00:00`)
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(parsed)
}

export function escapeHTML(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

// Plain text without markup, entities, or parser-normalized characters
// already has the same representation as the sanitized DOM and its text.
export function isPlainInlineText(value: string): boolean {
  return !/[<>&"'\r\n\u0000]/.test(value)
}

export function sanitizeInlineHTML(value: string): string {
  if (isPlainInlineText(value)) return value
  if (!globalThis.document) return escapeHTML(value)

  const template = document.createElement('template')
  template.innerHTML = value
  const sanitized = Array.from(template.content.childNodes).map(sanitizeNode).join('')
  return cleanTrailingLineBreaks(sanitized)
}

// Any "scheme://" link, plus the two opaque schemes unlikely to be ordinary
// text. isURL then rejects blocked schemes such as balance:// and javascript://.
const BARE_URL = /[a-z][a-z0-9+.-]+:\/\/[^\s<>"']+|\b(?:mailto|tel):[^\s<>"']+/gi

// Converts bare URLs in pasted content to anchors while preserving its allowed
// inline formatting. Existing anchors are left alone.
export function linkifyExternalURLs(value: string): string {
  const sanitized = sanitizeInlineHTML(value)
  if (!globalThis.document) return sanitized

  const template = document.createElement('template')
  template.innerHTML = sanitized
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  const textNodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('a')) continue
    textNodes.push(node as Text)
  }

  for (const textNode of textNodes) {
    const text = textNode.textContent ?? ''
    const matches = Array.from(text.matchAll(BARE_URL))
    if (matches.length === 0) continue

    const fragment = document.createDocumentFragment()
    let cursor = 0
    for (const match of matches) {
      const start = match.index ?? 0
      let url = match[0]
      let trailing = ''
      while (/[.,!?;:)\]]$/.test(url)) {
        trailing = url.at(-1) + trailing
        url = url.slice(0, -1)
      }
      if (!isURL(url)) continue

      fragment.append(text.slice(cursor, start))
      const anchor = document.createElement('a')
      anchor.setAttribute('href', url)
      anchor.setAttribute('target', '_blank')
      anchor.setAttribute('rel', 'noreferrer')
      anchor.textContent = url
      fragment.append(anchor, trailing)
      cursor = start + match[0].length
    }
    if (cursor === 0) continue
    fragment.append(text.slice(cursor))
    textNode.replaceWith(fragment)
  }

  return Array.from(template.content.childNodes).map(sanitizeNode).join('')
}

// Keeps intentional trailing <br> elements on non-empty text while still
// removing raw trailing newlines from pretty-printed HTML. If the whole value
// is only caret-placeholder breaks (possibly inside formatting wrappers), all
// of them are removed so backspacing formatted text cannot persist a phantom
// newline-only item.
function cleanTrailingLineBreaks(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html
  const removeBreaks = !template.content.querySelector('img[data-balance-image], [data-balance-audio]') && (template.content.textContent ?? '').trim() === ''
  if (!pruneTrailingLineBreaks(template.content, removeBreaks)) return html
  return Array.from(template.content.childNodes).map(sanitizeNode).join('')
}

function pruneTrailingLineBreaks(parent: ParentNode, removeBreaks: boolean): boolean {
  let pruned = false

  for (let last = parent.lastChild; last; last = parent.lastChild) {
    if (last.nodeType === Node.TEXT_NODE) {
      const text = last.textContent ?? ''
      const stripped = text.replace(/\n+$/, '')
      if (stripped === '') {
        if (stripped !== text) pruned = true
        last.remove()
        continue
      }
      if (stripped === text) return pruned
      last.textContent = stripped
      return true
    }

    if (last.nodeName === 'IMG' || (last instanceof Element && last.hasAttribute('data-balance-audio'))) return pruned

    if (last.nodeName === 'BR') {
      if (!removeBreaks) return pruned
      last.remove()
      pruned = true
      continue
    }

    if (last.nodeType === Node.ELEMENT_NODE) {
      const childPruned = pruneTrailingLineBreaks(last as unknown as ParentNode, removeBreaks)
      if (!last.hasChildNodes()) {
        last.remove()
        pruned = true
        continue
      }
      if (!childPruned) return pruned
      return true
    }

    last.remove()
    pruned = true
  }

  return pruned
}

export function htmlToPlainText(value: string): string {
  if (!globalThis.document) return value.replace(/<[^>]+>/g, '')
  if (isPlainInlineText(value)) return value

  const div = document.createElement('div')
  div.innerHTML = sanitizeInlineHTML(value)
  return div.textContent ?? ''
}

// An item's text with its line breaks. `text` leaves them out, which runs the
// words on either side together wherever it is read, counted or searched.
const brokenTexts = new WeakMap<object, string>()
export function textWithLineBreaks(item: { text: string; html?: string }): string {
  if (!item.html?.includes('<br')) return item.text
  let text = brokenTexts.get(item)
  if (text === undefined) brokenTexts.set(item, text = htmlToPlainTextWithBreaks(item.html))
  return text
}

// Like htmlToPlainText, but keeps line breaks: <br> becomes a newline instead of
// being dropped. Used for read-only rendering (e.g. locked list items) where the
// text is shown with white-space: pre-wrap, so the breaks need to survive.
export function htmlToPlainTextWithBreaks(value: string): string {
  if (isPlainInlineText(value)) return value
  const withBreaks = sanitizeInlineHTML(value).replace(/<br>/g, '\n')
  if (!globalThis.document) return withBreaks.replace(/<[^>]+>/g, '')

  const div = document.createElement('div')
  div.innerHTML = withBreaks
  return div.textContent ?? ''
}

// Plain text for the clipboard: line breaks survive and inline code keeps its
// Markdown backticks.
export function htmlToClipboardText(value: string): string {
  return htmlToPlainTextWithBreaks(codeHTMLWithBackticks(sanitizeInlineHTML(value)))
}

// Schemes that are opaque (no "//") but still commonly used as links.
const OPAQUE_LINK_SCHEMES = new Set(['mailto', 'tel', 'sms', 'facetime', 'facetime-audio', 'message', 'magnet', 'maps', 'geo'])
// Schemes that run code or embed content, plus Balance's own internal links.
const BLOCKED_LINK_SCHEMES = new Set(['javascript', 'vbscript', 'data', 'blob', 'about', 'balance'])

// External links: any app or web URL (https:, file:, slack://, obsidian://,
// mailto:, …). Keep in sync with validate_external_url in src-tauri/src/lib.rs.
export function isURL(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false

  const match = /^([a-z][a-z0-9+.-]*):(.+)$/i.exec(trimmed)
  if (!match) return false
  const scheme = match[1].toLowerCase()
  const rest = match[2]
  if (BLOCKED_LINK_SCHEMES.has(scheme)) return false
  if (rest.startsWith('//')) return rest.length > 2
  return OPAQUE_LINK_SCHEMES.has(scheme)
}

// A template review walks every row of a day or list template, forcing a quick
// discard or a deliberate (cooldown-gated) keep for each one.
export type TemplateReviewKind = 'day' | 'list'
export type TemplateReviewTarget = { kind: TemplateReviewKind; templateId: Id }

export function templateReviewURL(kind: TemplateReviewKind, templateId: Id): string {
  return `balance://review/${kind}/${templateId}`
}

export function templateReviewFromURL(value: string): TemplateReviewTarget | null {
  const match = /^balance:\/\/review\/(day|list)\/([a-zA-Z0-9_-]+)$/.exec(value.trim())
  return match ? { kind: match[1] as TemplateReviewKind, templateId: match[2] } : null
}

export function templateReviewLabel(kind: TemplateReviewKind): string {
  return kind === 'day' ? 'Recommit to day plan' : 'Recommit to list'
}

// An empty id targets the project overview; null means this is not a project link.
export function projectIdFromURL(value: string): Id | null {
  const match = /^balance:\/\/projects(?:\/([a-zA-Z0-9_-]+))?$/.exec(value.trim())
  return match ? match[1] ?? '' : null
}

export function noteIdFromURL(value: string): Id | null {
  const match = value.trim().match(/^balance:\/\/note\/([a-zA-Z0-9_-]+)$/)
  return match?.[1] ?? null
}

function sanitizeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeHTML(node.textContent ?? '')
  if (node.nodeType !== Node.ELEMENT_NODE) return ''

  const element = node as HTMLElement
  let children = Array.from(element.childNodes).map(sanitizeNode).join('')
  const tag = element.tagName.toLowerCase()

  if (['script', 'style', 'iframe', 'object'].includes(tag)) return ''
  const ownMark = tag === 'b' ? 'strong' : tag === 'i' ? 'em' : tag === 'strike' || tag === 'del' ? 's' : tag
  if (children) {
    for (const mark of textStyleTags(element).reverse()) {
      if (mark !== ownMark) children = `<${mark}>${children}</${mark}>`
    }
  }

  if (tag === 'img') return sanitizeImage(element)
  if (tag === 'span' && element.hasAttribute('data-balance-audio')) return sanitizeAudio(element)
  if (tag === 'time') {
    const time = parseNoteTime(element)
    return time ? noteTimeHTML(time.startMinutes, time.endMinutes) : children
  }
  if (tag === 'br') return '<br>'
  if (tag === 'b' || tag === 'strong') return isUnboldedBold(element) ? children : `<strong>${children}</strong>`
  if (tag === 'i' || tag === 'em') return `<em>${children}</em>`
  if (tag === 'u') return `<u>${children}</u>`
  if (tag === 's' || tag === 'strike' || tag === 'del') return children ? `<s>${children}</s>` : ''
  if (tag === 'code') return children ? `<code>${children}</code>` : ''
  if (tag === 'p' || tag === 'div') return children ? `${children}<br>` : ''

  if (tag === 'a') {
    // An empty anchor is invisible but would still be the first link Alt+G opens.
    if (!children) return ''
    const href = element.getAttribute('href') ?? ''
    if (itemLinkFromURL(href)) return `<a href="${escapeHTML(href.trim())}">${children}</a>`
    if (!isURL(href)) return children
    return `<a href="${escapeHTML(href.trim())}" target="_blank" rel="noreferrer">${children}</a>`
  }

  return children
}

// ---------------------------------------------------------------------------
// Generic tree helpers — shared structural operations over any node with an
// `id` and a `children` array. Used by the list-template editor so it doesn't
// re-implement the tree plumbing the plan/template editors already rely on.
// ---------------------------------------------------------------------------

type TreeNode<T> = { id: Id; children: T[] }

function flattenTreeNodes<T extends TreeNode<T>>(items: T[]): T[] {
  const flattened: T[] = []
  const visit = (nodes: T[]) => {
    for (const item of nodes) {
      flattened.push(item)
      if (item.children.length) visit(item.children)
    }
  }
  visit(items)
  return flattened
}

function copyTreeNodes<T extends TreeNode<T>>(items: T[], selectedIds: Set<Id>): T[] {
  if (selectedIds.size === 0) return []

  const copied: T[] = []
  const visit = (nodes: T[]) => {
    for (const item of nodes) {
      if (selectedIds.has(item.id)) {
        copied.push(item)
      } else {
        visit(item.children)
      }
    }
  }
  visit(items)
  return copied
}

function deleteTreeNodes<T extends TreeNode<T>>(items: T[], selectedIds: Set<Id>): T[] {
  if (selectedIds.size === 0) return items

  let changed = false
  const nextItems = items.flatMap((item) => {
    if (selectedIds.has(item.id)) {
      changed = true
      return []
    }
    if (!item.children.length) return item
    const children = deleteTreeNodes(item.children, selectedIds)
    if (children === item.children) return item
    changed = true
    return { ...item, children }
  })
  return changed ? nextItems : items
}

function deleteTreeNodePreservingChildren<T extends TreeNode<T>>(items: T[], itemId: Id): T[] {
  const index = items.findIndex((item) => item.id === itemId)

  if (index >= 0) {
    const item = items[index]

    // Keep the children's visible indentation whenever the deleted item has a
    // preceding sibling they can belong to. If there is no such sibling, they
    // replace the item at its current level, which is the shallowest valid
    // indentation beneath the item above.
    if (index > 0) {
      const previous = items[index - 1]
      return [
        ...items.slice(0, index - 1),
        { ...previous, children: [...previous.children, ...item.children] },
        ...items.slice(index + 1),
      ]
    }

    return [...item.children, ...items.slice(1)]
  }

  for (let childIndex = 0; childIndex < items.length; childIndex += 1) {
    const item = items[childIndex]
    const children = deleteTreeNodePreservingChildren(item.children, itemId)
    if (children === item.children) continue

    return [
      ...items.slice(0, childIndex),
      { ...item, children },
      ...items.slice(childIndex + 1),
    ]
  }

  return items
}

function pasteTreeNodes<T extends TreeNode<T>>(
  items: T[],
  itemsToPaste: T[],
  targetId: Id | null,
  placement: MovePlacement | 'replace',
): T[] {
  if (itemsToPaste.length === 0) return items
  if (!targetId) return [...items, ...itemsToPaste]

  let inserted = false
  const nextItems = items.flatMap((item) => {
    if (item.id === targetId) {
      inserted = true
      if (placement === 'before') return [...itemsToPaste, item]
      if (placement === 'after') return [item, ...itemsToPaste]
      if (placement === 'replace') return itemsToPaste
      return [{ ...item, children: [...item.children, ...itemsToPaste] }]
    }
    if (!item.children.length) return item
    const children = pasteTreeNodes(item.children, itemsToPaste, targetId, placement)
    if (children === item.children) return item
    inserted = true
    return { ...item, children }
  })
  return inserted ? nextItems : items
}

function moveTreeNodesWithinLevel<T extends TreeNode<T>>(items: T[], selectedIds: Set<Id>, direction: MoveDirection): T[] {
  if (selectedIds.size === 0) return items
  const movedItems = moveSelectedItemsAtLevel(items, selectedIds, direction)
  let changed = movedItems !== items
  const nextItems = movedItems.map((item) => {
    if (selectedIds.has(item.id)) return item
    const children = moveTreeNodesWithinLevel(item.children, selectedIds, direction)
    if (children === item.children) return item
    changed = true
    return { ...item, children }
  })
  return changed ? nextItems : items
}

function outdentTreeNodes<T extends TreeNode<T>>(items: T[], selectedIds: Set<Id>): T[] {
  const rootIds = copyTreeNodes(items, selectedIds).map((item) => item.id)
  let nextItems = items
  for (let index = rootIds.length - 1; index >= 0; index -= 1) {
    nextItems = outdentItem(nextItems, rootIds[index])
  }
  return nextItems
}

function findTreeNode<T extends TreeNode<T>>(items: T[], itemId: Id): T | null {
  for (const item of items) {
    if (item.id === itemId) return item
    const child = findTreeNode(item.children, itemId)
    if (child) return child
  }
  return null
}

function updateTreeNode<T extends TreeNode<T>>(items: T[], itemId: Id, updater: (item: T) => T): T[] {
  let changed = false
  const nextItems = items.map((item) => {
    if (item.id === itemId) {
      const nextItem = updater(item)
      if (nextItem !== item) changed = true
      return nextItem
    }
    if (!item.children.length) return item
    const children = updateTreeNode(item.children, itemId, updater)
    if (children === item.children) return item
    changed = true
    return { ...item, children }
  })
  return changed ? nextItems : items
}

function addTreeNode<T extends TreeNode<T>>(items: T[], parentId: Id | null, item: T): T[] {
  if (!parentId) return [...items, item]
  return updateTreeNode(items, parentId, (parent) => ({ ...parent, children: [...parent.children, item] }))
}

function deleteTreeNode<T extends TreeNode<T>>(items: T[], itemId: Id): T[] {
  return items
    .filter((item) => item.id !== itemId)
    .map((item) => ({ ...item, children: deleteTreeNode(item.children, itemId) }))
}

function extractTreeNode<T extends TreeNode<T>>(items: T[], itemId: Id): { items: T[]; item: T | null } {
  let found: T | null = null
  const nextItems = items.flatMap((item) => {
    if (item.id === itemId) {
      found = item
      return []
    }
    if (!item.children.length) return item
    const childResult = extractTreeNode(item.children, itemId)
    if (childResult.item) {
      found = childResult.item
      return { ...item, children: childResult.items }
    }
    return item
  })
  return { items: nextItems, item: found }
}

function insertTreeNode<T extends TreeNode<T>>(
  items: T[],
  itemToInsert: T,
  targetId: Id,
  placement: MovePlacement,
): T[] | null {
  let inserted = false
  const nextItems = items.flatMap((item) => {
    if (item.id === targetId) {
      inserted = true
      if (placement === 'before') return [itemToInsert, item]
      if (placement === 'after') return [item, itemToInsert]
      return [{ ...item, children: [...item.children, itemToInsert] }]
    }
    if (!item.children.length) return item
    const childResult = insertTreeNode(item.children, itemToInsert, targetId, placement)
    if (childResult) {
      inserted = true
      return { ...item, children: childResult }
    }
    return item
  })
  return inserted ? nextItems : null
}

function moveTreeNode<T extends TreeNode<T>>(items: T[], sourceId: Id, targetId: Id, placement: MovePlacement): T[] {
  if (sourceId === targetId || findTreeNode(findTreeNode(items, sourceId)?.children ?? [], targetId)) {
    return items
  }
  const extracted = extractTreeNode(items, sourceId)
  if (!extracted.item) return items
  return insertTreeNode(extracted.items, extracted.item, targetId, placement) ?? items
}

function moveTreeNodeWithinLevel<T extends TreeNode<T>>(items: T[], itemId: Id, direction: MoveDirection): T[] {
  const index = items.findIndex((item) => item.id === itemId)
  if (index !== -1) {
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= items.length) return items
    const nextItems = [...items]
    const [item] = nextItems.splice(index, 1)
    nextItems.splice(targetIndex, 0, item)
    return nextItems
  }
  let changed = false
  const nextItems = items.map((item) => {
    const children = moveTreeNodeWithinLevel(item.children, itemId, direction)
    if (children === item.children) return item
    changed = true
    return { ...item, children }
  })
  return changed ? nextItems : items
}

// ---------------------------------------------------------------------------
// List templates
// ---------------------------------------------------------------------------

export const MIN_LIST_ITEM_PROBABILITY = 5

export function clampListItemProbability(probability: number): number {
  if (!Number.isFinite(probability)) return MIN_LIST_ITEM_PROBABILITY
  return Math.max(MIN_LIST_ITEM_PROBABILITY, Math.min(100, Math.round(probability)))
}

export function createListTemplateItem(text = ''): ListTemplateItem {
  return {
    id: createId('list_item'),
    text,
    html: escapeHTML(text),
    probability: 100,
    children: [],
  }
}

export function createListTemplate(name = 'New list'): ListTemplate {
  const createdAt = nowISO()
  return {
    id: createId('list_template'),
    name,
    maxExpectedWords: 0,
    items: [createListTemplateItem()],
    archivedItems: [],
    createdAt,
    updatedAt: createdAt,
  }
}

export function findListTemplateItem(items: ListTemplateItem[], itemId: Id): ListTemplateItem | null {
  return findTreeNode(items, itemId)
}

export function updateListTemplateItem(
  items: ListTemplateItem[],
  itemId: Id,
  updater: (item: ListTemplateItem) => ListTemplateItem,
): ListTemplateItem[] {
  return updateTreeNode(items, itemId, updater)
}

export function addListTemplateItem(
  items: ListTemplateItem[],
  parentId: Id | null,
  item = createListTemplateItem(),
): ListTemplateItem[] {
  return addTreeNode(items, parentId, item)
}

export function deleteListTemplateItem(items: ListTemplateItem[], itemId: Id): ListTemplateItem[] {
  return deleteTreeNode(items, itemId)
}

export function deleteListTemplateItemPreservingChildren(
  items: ListTemplateItem[],
  itemId: Id,
): ListTemplateItem[] {
  return deleteTreeNodePreservingChildren(items, itemId)
}

export function backspaceListTemplateItemAtStart(
  items: ListTemplateItem[],
  itemId: Id,
): BackspaceListTemplateItemAtStartResult | null {
  const flattened = flattenTreeNodes(items)
  const currentIndex = flattened.findIndex((item) => item.id === itemId)
  if (currentIndex <= 0) return null

  const current = flattened[currentIndex]
  const previous = flattened[currentIndex - 1]

  const hasAlternatives = (item: ListTemplateItem) => (item.alternatives?.length ?? 0) > 0
  if (isListTemplateItemTextEmpty(previous) && previous.children.length === 0 && !hasAlternatives(previous)) {
    return {
      items: deleteListTemplateItem(items, previous.id),
      operation: { action: 'delete_previous', previousId: previous.id },
      focusItemId: current.id,
      focusOffset: 0,
    }
  }

  // Merging would silently discard the current item's alternatives.
  if (hasAlternatives(current)) return null

  const previousHTML = previous.html || escapeHTML(previous.text)
  const currentHTML = current.html || escapeHTML(current.text)
  const patch = {
    text: `${previous.text}${current.text}`,
    html: sanitizeInlineHTML(`${previousHTML}${currentHTML}`),
  }
  const withMergedPrevious = updateListTemplateItem(items, previous.id, (item) => ({
    ...item,
    ...patch,
    children: childrenAfterMerge(item, current),
  }))

  return {
    items: deleteListTemplateItem(withMergedPrevious, current.id),
    operation: { action: 'merge', previousId: previous.id, patch },
    focusItemId: previous.id,
    focusOffset: previous.text.length,
  }
}

function isListTemplateItemTextEmpty(item: ListTemplateItem): boolean {
  return !item.html.includes('data-balance-image=') && item.text.trim() === '' && htmlToPlainText(item.html).trim() === ''
}

export function copyListTemplateItems(items: ListTemplateItem[], itemIds: Id[]): ListTemplateItem[] {
  return copyTreeNodes(items, new Set(itemIds))
}

export function deleteListTemplateItems(items: ListTemplateItem[], itemIds: Id[]): ListTemplateItem[] {
  return deleteTreeNodes(items, new Set(itemIds))
}

export function cloneListTemplateItemsForPaste(items: ListTemplateItem[]): ListTemplateItem[] {
  const clone = (item: ListTemplateItem): ListTemplateItem => ({
    ...item,
    id: createId('list_item'),
    ...(item.alternatives ? { alternatives: cloneListTemplateItemAlternatives(item.alternatives) } : {}),
    children: item.children.map(clone),
  })
  return items.map(clone)
}

export function pasteListTemplateItems(
  items: ListTemplateItem[],
  itemsToPaste: ListTemplateItem[],
  targetId: Id | null,
  placement: MovePlacement | 'replace',
): ListTemplateItem[] {
  return pasteTreeNodes(items, itemsToPaste, targetId, placement)
}

export function moveListTemplateItemsWithinLevel(items: ListTemplateItem[], itemIds: Id[], direction: MoveDirection): ListTemplateItem[] {
  return moveTreeNodesWithinLevel(items, new Set(itemIds), direction)
}

export function indentListTemplateItems(items: ListTemplateItem[], itemIds: Id[]): ListTemplateItem[] {
  return indentSelectedItems(items, new Set(itemIds))
}

export function outdentListTemplateItems(items: ListTemplateItem[], itemIds: Id[]): ListTemplateItem[] {
  return outdentTreeNodes(items, new Set(itemIds))
}

export function moveListTemplateItem(
  items: ListTemplateItem[],
  sourceId: Id,
  targetId: Id,
  placement: MovePlacement,
): ListTemplateItem[] {
  return moveTreeNode(items, sourceId, targetId, placement)
}

export function moveListTemplateItemWithinLevel(
  items: ListTemplateItem[],
  itemId: Id,
  direction: MoveDirection,
): ListTemplateItem[] {
  return moveTreeNodeWithinLevel(items, itemId, direction)
}

export function outdentListTemplateItem(items: ListTemplateItem[], itemId: Id): ListTemplateItem[] {
  return outdentItem(items, itemId)
}

// Splits a list-template item's text into two siblings (Enter behaviour),
// mirroring splitPlanItem but for the option-less list item shape.
export function splitListTemplateItem(
  items: ListTemplateItem[],
  itemId: Id,
  patch: Partial<Pick<ListTemplateItem, 'text' | 'html'>>,
  newItem: ListTemplateItem,
  placement: 'before' | 'after' = 'after',
): ListTemplateItem[] {
  let changed = false
  const nextItems = items.flatMap((item) => {
    if (item.id === itemId) {
      changed = true
      const patchedItem = { ...item, ...patch }
      return placement === 'before' ? [newItem, patchedItem] : [patchedItem, newItem]
    }
    const children = splitListTemplateItem(item.children, itemId, patch, newItem, placement)
    if (children === item.children) return [item]
    changed = true
    return [{ ...item, children }]
  })
  return changed ? nextItems : items
}

// ---------------------------------------------------------------------------
// List instances (generated checklists; reuse PlanItem)
// ---------------------------------------------------------------------------

export function generateListFromTemplate(
  template: ListTemplate,
  date: string,
  notifications: TaskNotification[] = [],
  quizAnswers: TemplateQuizAnswers = {},
  listTemplates: ListTemplate[] = [],
  listExpansions: TemplateListExpansion[] = [],
): ListInstance {
  const id = createId('list')
  return {
    id,
    date,
    listTemplateId: template.id,
    createdAt: nowISO(),
    items: generateListItems(template, [], { date, listId: id, notifications, quizAnswers, listTemplates, listExpansions }),
  }
}

function shuffled<T>(items: T[]): T[] {
  const result = [...items]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1))
    ;[result[index], result[swap]] = [result[swap], result[index]]
  }
  return result
}

// Generated row ids are the template item id plus a per-list suffix, so a row's
// source is recoverable for task timing without storing an extra field.
const LIST_ROW_SOURCE_SEPARATOR = '.'

export function listRowSourceItemId(rowId: Id): Id | null {
  const separator = rowId.lastIndexOf(LIST_ROW_SOURCE_SEPARATOR)
  return separator > 0 ? rowId.slice(0, separator) : null
}

function captureTaskNotifications(source: string, text: string, date: string, sourceKind: 'plan' | 'list', sourceId: Id, itemId: Id, notifications: TaskNotification[]) {
  if (!/[[{]/.test(source)) return
  for (const [index, at] of templateTimeNotificationTimes(source, date).entries()) {
    notifications.push({ id: `${itemId}:${index}`, sourceKind, sourceId, itemId, at, text })
  }
}

type ListItemVariant = Pick<ListTemplateItemAlternative, 'id' | 'text' | 'html'> & { chance: number }

export function clampListItemAlternativeShare(share: number): number {
  return Number.isFinite(share) ? Math.max(0, Math.min(100, Math.round(share))) : 0
}

// The item's own wording takes whatever share of its appearances the
// alternatives leave, so the shares always add up to 100%.
export function listItemPrimaryShare(item: ListTemplateItem): number {
  const alternativeTotal = (item.alternatives ?? [])
    .reduce((sum, alternative) => sum + clampListItemAlternativeShare(alternative.probability), 0)
  return Math.max(0, 100 - alternativeTotal)
}

// The item's probability is the chance it appears at all; alternatives only
// decide which wording appears. Each variant's chance (0-1) is therefore the
// appearance chance times that wording's share. Alternative shares over 100%
// are scaled down rather than letting later alternatives starve.
export function listItemVariants(item: ListTemplateItem): ListItemVariant[] {
  const appearance = clampListItemProbability(item.probability) / 100
  const alternatives = item.alternatives ?? []
  const shares = alternatives.map((alternative) => clampListItemAlternativeShare(alternative.probability))
  const scale = Math.max(100, shares.reduce((sum, share) => sum + share, 0))
  return [
    { id: item.id, text: item.text, html: item.html, chance: appearance * listItemPrimaryShare(item) / 100 },
    ...alternatives.map((alternative, index) => ({
      id: alternative.id,
      text: alternative.text,
      html: alternative.html,
      chance: appearance * shares[index] / scale,
    })),
  ]
}

function isListItemVariantEmpty(variant: Pick<ListTemplateItemAlternative, 'text' | 'html'>): boolean {
  return variant.text.trim() === '' && !variant.html.includes('data-balance-image=')
}

// The chance any non-empty wording appears, which is also the chance that the
// item's children are generated. A picked empty alternative generates nothing.
export function listItemAppearanceChance(item: ListTemplateItem): number {
  const variants = listItemVariants(item)
  if (variants.length === 1) return variants[0].chance
  return variants.reduce((sum, variant) => sum + (isListItemVariantEmpty(variant) ? 0 : variant.chance), 0)
}

function pickListItemVariant(item: ListTemplateItem): ListItemVariant | null {
  const variants = listItemVariants(item)
  const roll = Math.random()
  let cursor = 0
  for (const variant of variants) {
    cursor += variant.chance
    if (roll < cursor) return variants.length > 1 && isListItemVariantEmpty(variant) ? null : variant
  }
  return null
}

export function cloneListTemplateItemAlternatives(alternatives: ListTemplateItemAlternative[]): ListTemplateItemAlternative[] {
  return alternatives.map((alternative) => ({ ...alternative, id: createId('list_alt') }))
}

export function createListTemplateItemAlternative(text = '', probability = 50): ListTemplateItemAlternative {
  return { id: createId('list_alt'), text, html: escapeHTML(text), probability }
}

// An answered question decides the wording; an unanswered one keeps its odds.
function answeredListItemVariant(item: ListTemplateItem, answer: TemplateQuizAnswers[Id]): ListItemVariant | null {
  if (answer === null) return null
  if (typeof answer === 'object') return { id: item.id, text: answer.text, html: escapeHTML(answer.text), chance: 1 }
  const variant = listItemVariants(item).find(({ id }) => id === answer)
  return variant && !isListItemVariantEmpty(variant) ? variant : null
}

type ListGeneration = {
  date: string
  listId: Id
  notifications: TaskNotification[]
  quizAnswers: TemplateQuizAnswers
  listTemplates: ListTemplate[]
  listExpansions: TemplateListExpansion[]
}

function generateListItems(template: ListTemplate, ancestorListIds: Id[], generation: ListGeneration): PlanItem[] {
  const { date, listId, notifications, quizAnswers, listTemplates, listExpansions } = generation
  // Each expansion gets its own suffix, so a list placed twice has distinct rows.
  const suffix = Math.random().toString(36).slice(2, 10)
  const openListIds = [...ancestorListIds, template.id]
  // Random order applies at every level: siblings are shuffled, each staying
  // with its own children. An expanded list moves as one block in its own order.
  const generateRows = (items: ListTemplateItem[]): PlanItem[] => {
    const blocks = items.map(generateBlock)
    return (template.shuffle ? shuffled(blocks) : blocks).flat()
  }
  const generateBlock = (item: ListTemplateItem): PlanItem[] => {
    const variant = item.id in quizAnswers ? answeredListItemVariant(item, quizAnswers[item.id]) : pickListItemVariant(item)
    if (!variant) return []
    const linkedLists = expandedTemplateLists(variant, listTemplates, listExpansions, openListIds)
    if (linkedLists.length > 0) {
      return [...linkedLists.flatMap((list) => generateListItems(list, openListIds, generation)), ...generateRows(item.children)]
    }
    const expanded = expandTemplateTimes(variant.text, variant.html || escapeHTML(variant.text), date)
    // Rows keep the picked wording's id so task timing stays separate per wording.
    const id = `${variant.id}${LIST_ROW_SOURCE_SEPARATOR}${suffix}`
    captureTaskNotifications(variant.text, expanded.text, date, 'list', listId, id, notifications)
    return [
      {
        ...createPlanItem(expanded.text),
        id,
        html: expanded.html,
        children: generateRows(item.children),
      },
    ]
  }
  return generateRows(template.items)
}

// ---------------------------------------------------------------------------
// Word counting (list-template "expected word count" cap)
// ---------------------------------------------------------------------------

export function wordCount(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

// Word counts rerun over the whole template on every keystroke, so memoize the
// DOM-based HTML parsing by source string.
const plainTextCache = new Map<string, string>()
const PLAIN_TEXT_CACHE_LIMIT = 5000

function cachedPlainText(html: string): string {
  if (!html) return ''
  let text = plainTextCache.get(html)
  if (text === undefined) {
    text = htmlToPlainText(html)
    if (plainTextCache.size >= PLAIN_TEXT_CACHE_LIMIT) plainTextCache.clear()
    plainTextCache.set(html, text)
  }
  return text
}

// Include all of each linked quiz's text once per item, just as metric links
// are resolved by name: its title, every question, and the yes/no choices.
const BOOLEAN_CHOICE_WORDS = 2

function quizWordCount(metric: Metric): number {
  return wordCount(metric.name) + metric.questions.reduce((words, question) =>
    words + (wordCount(cachedPlainText(question.html)) || wordCount(question.prompt)) +
      (question.type === 'boolean' ? BOOLEAN_CHOICE_WORDS : 0), 0)
}

export function listItemWordCount(text: string, metrics: Metric[] = []): number {
  const lower = text.toLowerCase()
  return wordCount(text) + metrics.reduce((sum, metric) => {
    const name = metric.name.trim().toLowerCase()
    if (!name || !lower.includes(name)) return sum
    return sum + quizWordCount(metric)
  }, 0)
}

// The words a wording shows itself and the lists whose words it adds. Linked
// lists count like linked quizzes, on top of the wording's own words, unless the
// wording expands: its tasks then replace it. Lists already being counted stay
// plain words, so loops end.
function wordingWordSources(
  wording: Pick<ListTemplateItemAlternative, 'id' | 'text' | 'html'>,
  metrics: Metric[],
  listTemplates: ListTemplate[],
  listExpansions: TemplateListExpansion[],
  openListIds: Id[],
): { ownWords: number; lists: ListTemplate[] } {
  const expanded = expandedTemplateLists(wording, listTemplates, listExpansions, openListIds)
  if (expanded.length > 0) return { ownWords: 0, lists: expanded }
  const text = cachedPlainText(wording.html) || wording.text
  return {
    ownWords: listItemWordCount(text, metrics),
    lists: detectedTemplateLists(text, listTemplates, metrics).filter(({ id }) => !openListIds.includes(id)),
  }
}

export function listWordingWordCount(
  wording: Pick<ListTemplateItemAlternative, 'id' | 'text' | 'html'>,
  metrics: Metric[] = [],
  listTemplates: ListTemplate[] = [],
  listExpansions: TemplateListExpansion[] = [],
  openListIds: Id[] = [],
): number {
  const { ownWords, lists } = wordingWordSources(wording, metrics, listTemplates, listExpansions, openListIds)
  return lists.reduce((sum, list) =>
    sum + expectedWordCount(list.items, 1, metrics, listTemplates, listExpansions, [...openListIds, list.id]), ownWords)
}

// A child only appears when every ancestor appears. Linked quiz and list words
// follow the same effective probability as the item that links to them.
export function expectedWordCount(
  items: ListTemplateItem[],
  ancestorProbability = 1,
  metrics: Metric[] = [],
  listTemplates: ListTemplate[] = [],
  listExpansions: TemplateListExpansion[] = [],
  openListIds: Id[] = [],
): number {
  return items.reduce((sum, item) => {
    const itemWords = listItemVariants(item).reduce((words, variant) =>
      words + listWordingWordCount(variant, metrics, listTemplates, listExpansions, openListIds) * variant.chance, 0) *
      ancestorProbability
    const childProbability = ancestorProbability * listItemAppearanceChance(item)
    return sum + itemWords + expectedWordCount(item.children, childProbability, metrics, listTemplates, listExpansions, openListIds)
  }, 0)
}

// Unweighted word count of every item, alternative, linked quiz and linked list.
export function totalWordCount(
  items: ListTemplateItem[],
  metrics: Metric[] = [],
  listTemplates: ListTemplate[] = [],
  listExpansions: TemplateListExpansion[] = [],
  openListIds: Id[] = [],
): number {
  return items.reduce((sum, item) => {
    const itemWords = [item, ...(item.alternatives ?? [])].reduce((words, variant) => {
      const { ownWords, lists } = wordingWordSources(variant, metrics, listTemplates, listExpansions, openListIds)
      return lists.reduce((nested, list) =>
        nested + totalWordCount(list.items, metrics, listTemplates, listExpansions, [...openListIds, list.id]), words + ownWords)
    }, 0)
    return sum + itemWords + totalWordCount(item.children, metrics, listTemplates, listExpansions, openListIds)
  }, 0)
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export function createMetricQuestion(prompt = '', type: MetricQuestionType = 'text'): MetricQuestion {
  return { id: createId('metric_question'), prompt, html: escapeHTML(prompt), type }
}

export function createMetric(name = 'New quiz'): Metric {
  const createdAt = nowISO()
  return {
    id: createId('metric'),
    name,
    questions: [createMetricQuestion('')],
    createdAt,
    updatedAt: createdAt,
  }
}

export function createMetricEntry(metricId: Id, date: string): MetricEntry {
  const createdAt = nowISO()
  return {
    id: createId('metric_entry'),
    metricId,
    date,
    answers: [],
    createdAt,
    updatedAt: createdAt,
  }
}

// ---------------------------------------------------------------------------
// Internal links — a plan/list item whose text contains a list template name
// or a metric name (case-insensitive substring) becomes a clickable opener.
// Matching is a cheap lowercase-substring scan: we only ever walk the handful
// of list templates / metrics, never the full text repeatedly, so this stays fast even on long item text.
// ---------------------------------------------------------------------------

export type ItemLink =
  | { kind: 'navigation'; url: string; label: string }
  | { kind: 'list'; listTemplateId: Id; label: string }
  | { kind: 'metric'; metricId: Id; label: string }
  | { kind: 'note'; noteId: Id; label: string }
  | { kind: 'projects'; projectId: Id; label: string }
  | { kind: 'ideas'; review: IdeaReviewKind | null; label: string }
  | { kind: 'templateReview'; templateKind: TemplateReviewKind; templateId: Id; label: string }

export function itemLinkFromURL(value: string, notes: import('./types').Note[] = []): ItemLink | null {
  const url = value.trim()
  const noteId = noteIdFromURL(url)
  if (noteId) return { kind: 'note', noteId, label: notes.find(note => note.id === noteId)?.title.trim() || 'Note' }
  const projectId = projectIdFromURL(url)
  if (projectId !== null) return { kind: 'projects', projectId, label: 'Project vibes' }
  const ideas = ideasLinkFromURL(url)
  if (ideas) return { kind: 'ideas', review: ideas === 'page' ? null : ideas, label: ideas === 'page' ? 'Ideas' : IDEA_REVIEW_LABELS[ideas] }
  const review = templateReviewFromURL(url)
  if (review) return { kind: 'templateReview', templateKind: review.kind, templateId: review.templateId, label: templateReviewLabel(review.kind) }
  const target = parseNavigationURL(url)
  return target ? { kind: 'navigation', url, label: target.kind === 'page' ? target.view : target.kind } : null
}

export function resolveItemLinks(text: string, listTemplates: ListTemplate[], metrics: Metric[], notes: import('./types').Note[] = []): ItemLink[] {
  const trimmed = text.trim()
  if (!trimmed) return []

  const lower = trimmed.toLowerCase()
  const links: ItemLink[] = []

  for (const template of listTemplates) {
    const name = template.name.trim()
    if (name && lower.includes(name.toLowerCase())) {
      links.push({ kind: 'list', listTemplateId: template.id, label: name })
    }
  }

  for (const metric of metrics) {
    const name = metric.name.trim()
    if (name && lower.includes(name.toLowerCase())) {
      links.push({ kind: 'metric', metricId: metric.id, label: name })
    }
  }

  for (const match of balanceURLMatches(trimmed)) {
    const link = itemLinkFromURL(match.url, notes)
    if (link) links.push(link)
  }
  return links
}

// The metric an item links to, if any. List/plan items that reference a metric
// can only be completed by finishing that metric's survey, so callers use this
// to gate direct done-toggles and route clicks to the survey instead.
export function itemMetricLink(
  text: string,
  listTemplates: ListTemplate[],
  metrics: Metric[],
): Extract<ItemLink, { kind: 'metric' }> | null {
  for (const link of resolveItemLinks(text, listTemplates, metrics)) {
    if (link.kind === 'metric') return link
  }
  return null
}

export type ItemTextSegment = { text: string; link: ItemLink | null }

// Splits an item's text into segments, marking each list-name or metric-name
// occurrence (case-insensitive substring) as a link and leaving everything else
// as plain text. Each name is scanned with indexOf over the lowercased text, so
// cost is bounded by the small number of templates/metrics, not the text length.
export function linkifyItemText(text: string, listTemplates: ListTemplate[], metrics: Metric[], notes: import('./types').Note[] = []): ItemTextSegment[] {
  if (text === '') return [{ text, link: null }]

  const haystack = text.toLowerCase()
  const matches: { start: number; end: number; link: ItemLink }[] = []
  const collect = (name: string, link: ItemLink) => {
    const needle = name.toLowerCase()
    let index = haystack.indexOf(needle)
    while (index !== -1) {
      matches.push({ start: index, end: index + name.length, link })
      index = haystack.indexOf(needle, index + name.length)
    }
  }

  for (const template of listTemplates) {
    const name = template.name.trim()
    if (!name) continue
    collect(name, { kind: 'list', listTemplateId: template.id, label: name })
  }
  for (const metric of metrics) {
    const name = metric.name.trim()
    if (!name) continue
    collect(name, { kind: 'metric', metricId: metric.id, label: name })
  }
  for (const match of balanceURLMatches(text)) {
    const link = itemLinkFromURL(match.url, notes)
    if (link) matches.push({ start: match.start, end: match.end, link })
  }
  if (matches.length === 0) return [{ text, link: null }]

  // Earliest start first, longest match wins on ties; skip overlaps.
  matches.sort((a, b) => a.start - b.start || b.end - a.end)
  const segments: ItemTextSegment[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.start < cursor) continue
    if (match.start > cursor) segments.push({ text: text.slice(cursor, match.start), link: null })
    segments.push({ text: text.slice(match.start, match.end), link: match.link })
    cursor = match.end
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), link: null })
  return segments
}

// Use the same non-overlapping matches as the underlined editor links.
export function detectedTemplateLists(text: string, listTemplates: ListTemplate[], metrics: Metric[] = [], notes: import('./types').Note[] = []): ListTemplate[] {
  return linkedTemplateLists(linkifyItemText(text, listTemplates, metrics, notes), listTemplates)
}

export function linkedTemplateLists(segments: ItemTextSegment[], listTemplates: ListTemplate[]): ListTemplate[] {
  const ids = new Set(segments.flatMap(({ link }) => link?.kind === 'list' ? [link.listTemplateId] : []))
  return [...ids].flatMap((id) => listTemplates.filter((list) => list.id === id))
}

// The linked lists a day option or list wording is set to expand into.
// Lists already being expanded stay ordinary links, so loops end.
export function expandedTemplateLists(
  wording: { id: Id; text: string },
  listTemplates: ListTemplate[],
  listExpansions: TemplateListExpansion[],
  openListIds: Id[] = [],
): ListTemplate[] {
  const expansion = listExpansions.find(({ id }) => id === wording.id)
  if (!expansion || expansion.listTemplateIds.length === 0) return []
  return detectedTemplateLists(wording.text, listTemplates)
    .filter((list) => expansion.listTemplateIds.includes(list.id) && !openListIds.includes(list.id))
}

export function internalLinkId(link: ItemLink): string {
  if (link.kind === 'navigation') return link.url
  if (link.kind === 'ideas') return link.review ? `review/${link.review}` : 'page'
  if (link.kind === 'templateReview') return `${link.templateKind}:${link.templateId}`
  if (link.kind === 'projects') return link.projectId || 'all'
  if (link.kind === 'list') return link.listTemplateId
  if (link.kind === 'metric') return link.metricId
  return link.noteId
}

// Renders saved rich text while re-inserting clickable internal-link anchors.
// Links are mapped by plain-text offset into the already-sanitized DOM, so a
// note URL remains clickable even when it sits inside bold/italic/underlined
// text. Both editable and locked rows go through this renderer.
export function renderItemDisplayHTML(sourceHTML: string, sourceText: string, segments: ItemTextSegment[]): string {
  const fallbackHTML = sanitizeInlineHTML(sourceHTML || escapeHTML(sourceText))
  if (!segments.some((segment) => segment.link) || !globalThis.document) return fallbackHTML

  const ranges: { start: number; end: number; link: ItemLink }[] = []
  let segmentOffset = 0
  for (const segment of segments) {
    if (segment.link) ranges.push({ start: segmentOffset, end: segmentOffset + segment.text.length, link: segment.link })
    segmentOffset += segment.text.length
  }

  const template = document.createElement('template')
  template.innerHTML = fallbackHTML
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  const textNodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node as Text)

  let textOffset = 0
  for (const textNode of textNodes) {
    const value = textNode.textContent ?? ''
    const nodeStart = textOffset
    const nodeEnd = nodeStart + value.length
    const overlaps = ranges.filter((range) => range.start < nodeEnd && range.end > nodeStart)
    textOffset = nodeEnd
    if (textNode.parentElement?.closest('a')) continue
    if (overlaps.length === 0) continue

    const fragment = document.createDocumentFragment()
    let cursor = 0
    for (const range of overlaps) {
      const start = Math.max(0, range.start - nodeStart)
      const end = Math.min(value.length, range.end - nodeStart)
      if (start > cursor) fragment.append(value.slice(cursor, start))
      const anchor = document.createElement('a')
      anchor.href = '#'
      anchor.dataset.internalLinkKind = range.link.kind
      anchor.dataset.internalLinkId = internalLinkId(range.link)
      anchor.dataset.internalLinkLabel = range.link.label
      anchor.title = `Open ${range.link.label}`
      anchor.textContent = value.slice(start, end)
      fragment.append(anchor)
      cursor = end
    }
    if (cursor < value.length) fragment.append(value.slice(cursor))
    textNode.replaceWith(fragment)
  }

  return template.innerHTML
}

export function itemLinkFromAnchor(anchor: HTMLElement): ItemLink | null {
  const kind = anchor.dataset.internalLinkKind
  const id = anchor.dataset.internalLinkId
  const label = anchor.dataset.internalLinkLabel ?? anchor.textContent ?? ''

  if (kind === 'navigation' && id) return itemLinkFromURL(id)
  const direct = itemLinkFromURL(anchor.getAttribute('href') ?? '')
  if (direct) return { ...direct, label: label || direct.label }
  if (kind === 'projects') return { kind, projectId: id === 'all' ? '' : id ?? '', label }
  if (kind === 'ideas' && id) {
    const link = itemLinkFromURL(id === 'page' ? 'balance://ideas' : `balance://ideas/${id}`)
    return link ? { ...link, label } : null
  }
  if (kind === 'list' && id) return { kind, listTemplateId: id, label }
  if (kind === 'metric' && id) return { kind, metricId: id, label }
  if (kind === 'note' && id) return { kind, noteId: id, label }
  const review = kind === 'templateReview' && id
    ? templateReviewFromURL(`balance://review/${id.replace(':', '/')}`)
    : null
  if (review) return { kind: 'templateReview', templateKind: review.kind, templateId: review.templateId, label }
  return null
}
