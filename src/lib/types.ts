import type { CompletionCelebrationId } from './celebrations'

export type Id = string

export type TemplateOption = {
  id: Id
  text: string
  html: string
  probability: number
}

export type TemplateItem = {
  id: Id
  startMinutes: number | null
  endMinutes: number | null
  timeHidden?: boolean | null
  options: TemplateOption[]
  children: TemplateItem[]
}

// Turns a template row into a question asked when a day or list is generated.
// The row's options (a list item's wordings) become the answers (plus "none"),
// replacing its probability roll. Keyed by the day or list template item's ID in
// a generic entity collection.
export type TemplateQuestion = {
  id: Id
  question: string
}

// Conditions on a template row, keyed by its ID like TemplateQuestion. A row
// without conditions has no record.
export type TemplateItemCondition = {
  id: Id
  // Left out of the day, with its children, when a project is active at noon.
  noActiveProject?: boolean
}

// Per-option choices live outside relational templates for older-client compatibility.
export type TemplateListExpansion = {
  id: Id
  listTemplateIds: Id[]
}

// A question whose only answer is blank takes a typed answer; it carries the
// whole generated row text, the question followed by what was typed.
export type TemplateQuizTypedAnswer = { text: string }
export type TemplateQuizAnswers = Record<Id, Id | null | TemplateQuizTypedAnswer>

export type PlanItem = {
  id: Id
  text: string
  html: string
  done: boolean
  // Set when an "n goals" day-template row expands into this item. Keeping the
  // source on the item lets checking it complete the intended goal even when
  // the goal name does not contain one of its matching terms.
  generatedGoalId?: Id
  // List instances only: when the row was checked off, in seconds after the
  // list's createdAt. Kept when the row is reopened to reread it, so it can be
  // present on an unchecked row. Kept compact because every checked list row
  // carries it.
  doneAt?: number
  startMinutes: number | null
  endMinutes: number | null
  timeHidden?: boolean | null
  children: PlanItem[]
}

export type NoteItemKind = 'paragraph' | 'heading' | 'quote' | 'bullet' | 'numbered' | 'checklist'

// Notes intentionally reuse the plan-item text/HTML/tree shape. That keeps
// rich-text editing, splitting, indentation, and tree movement on the same
// code paths as plans and templates while adding only a presentation kind.
export type NoteItem = PlanItem & {
  kind: NoteItemKind
  children: NoteItem[]
}

export type Note = {
  id: Id
  title: string
  items: NoteItem[]
  createdAt: string
  updatedAt: string
  deletedAt?: string | null
  // Versions of one note are separate notes that share the first version's ID
  // here; the first version leaves it unset. Older clients show them as notes.
  versionOf?: Id | null
  versionName?: string
}

// A note that comes back during day generation, keyed by the note's ID. last
// is the date it was set up or last resurfaced; next is last plus days with
// ±15% jitter, so it stays put when synced. reason is the reminder shown
// before the note when it comes back.
export type NoteResurfacing = {
  id: Id
  days: number
  last: string
  next: string
  reason?: string
}

export type NoteViewState = {
  scrollTop: number
  caret: {
    itemId: Id
    start: number
    end: number
  } | null
}

export type MovePlacement = 'before' | 'after' | 'inside'

export type MoveDirection = 'up' | 'down'

// Another wording a list-template item can take instead of its own text.
// probability is this wording's share (0-100) of the item's appearances.
export type ListTemplateItemAlternative = {
  id: Id
  text: string
  html: string
  probability: number
}

// A list-template item carries an appearance probability (5-100) = the chance
// it shows up in a generated list instance. Alternatives only decide which
// wording shows up: each takes its share of those appearances and the item's
// own text keeps the rest. The children follow whichever wording was picked.
// Optional so older clients' items and edits stay valid.
export type ListTemplateItem = {
  id: Id
  text: string
  html: string
  probability: number
  alternatives?: ListTemplateItemAlternative[]
  children: ListTemplateItem[]
}

export type ArchivedListTemplateItem = {
  id: Id
  item: ListTemplateItem
  parentId: Id | null
  position: number
  archivedAt: string
  // Keep the calendar day recorded on the deleting device. Deriving this from
  // archivedAt on another device could move the deletion to an adjacent day.
  archivedDate: string
}

export type ListTemplate = {
  id: Id
  name: string
  // Cap on the probability-weighted "expected word count" of the whole list,
  // including the conditional probability of every item's ancestors.
  // 0 means unlimited.
  maxExpectedWords: number
  // Preferred time to get through the list, from the first check-off to the
  // last. Absent or 0 means no target.
  idealMinutes?: number
  // Generate the items in a random order at every level. Absent means template order.
  shuffle?: boolean
  items: ListTemplateItem[]
  archivedItems: ArchivedListTemplateItem[]
  // Set when the list is archived: hidden from Lists, still shown in List History.
  archivedAt?: string
  createdAt: string
  updatedAt: string
}

// A per-day generated checklist. Reuses PlanItem so it renders through the same
// PlanItemEditor and planner tree functions as daily plans.
export type ListInstance = {
  id: Id
  date: string
  listTemplateId: Id
  createdAt: string
  items: PlanItem[]
}

export type MetricQuestionType = 'text' | 'number' | 'boolean'

export type MetricQuestion = {
  id: Id
  prompt: string
  html: string
  type: MetricQuestionType
}

export type Metric = {
  id: Id
  name: string
  questions: MetricQuestion[]
  // Set when the quiz is archived: hidden from the Quizzes rail, still openable
  // from its Archived section and through existing quiz links.
  archivedAt?: string
  createdAt: string
  updatedAt: string
}

export type MetricAnswer = {
  questionId: Id
  // Booleans are stored as 'y' | 'n'; text and number answers are stored verbatim.
  value: string
}

// One filled-out instance of a metric, stored relative to the day it was taken.
export type MetricEntry = {
  id: Id
  metricId: Id
  date: string
  answers: MetricAnswer[]
  createdAt: string
  updatedAt: string
}

// Presence alone marks a generated task as untouched; delete the record on edit.
export type UneditedPlanItem = { id: Id }

// A snapshot of generated text and its absolute notification time. Generic
// entities preserve this metadata through older clients, undo and checkpoints.
export type TaskNotification = {
  id: Id
  sourceKind: 'plan' | 'list'
  sourceId: Id
  itemId: Id
  at: number
  text: string
}

export type DailyPlan = {
  id: Id
  date: string
  title: string
  dailyReminder: string
  generatedFromTemplateId: Id | null
  // Goal IDs presented by an "n goals" expansion. This plan-level snapshot
  // survives item edits/deletion and is used to count skipped presentation days.
  generatedGoalIds?: Id[]
  createdAt: string
  items: PlanItem[]
}

export type DailyTemplate = {
  id: Id
  name: string
  items: TemplateItem[]
  createdAt: string
  updatedAt: string
}

export type GoalActivityPeriod = {
  startDate: string
  endDate: string | null
}

export type GoalCadencePeriod = {
  startDate: string
  cadenceDays: number
}

export type Goal = {
  id: Id
  name: string
  nameHtml: string
  cadenceDays: number
  matchTerms: string[]
  matchTermsHtml: string
  hue: number
  // 0–100 lightness control; 50 is the neutral baseline (no shift from the
  // designed colors). Renders as a ±25pp shift applied to every goal color.
  lightness: number
  activityPeriods: GoalActivityPeriod[]
  // Optional so states written before cadence history remain valid. Normalized
  // and newly created goals always populate it.
  cadenceHistory?: GoalCadencePeriod[]
  // Missing on pre-feature goals. The first template generation gives legacy
  // overdue goals one review, then future reviews use tracked presentations.
  presentationTrackingStartedAt?: string
  createdAt: string
  updatedAt: string
}

export type GoalCompletion = {
  goalId: Id
  date: string
  itemIds: Id[]
  matchedTerms: string[]
  computedAt: string
}

export type Operation = {
  id: Id
  deviceId: Id
  sequence: number
  type: string
  timestamp: string
  payload: unknown
}

export type ReplicatedPreferences = {
  // Legacy appearance fields stay in the replicated envelope so older app
  // versions can replay checkpoints. Current builds migrate them once and then
  // use DeviceAppearancePreferences instead.
  themeId: string
  randomThemeId: string
  randomThemeDate: string
  randomThemeStartDate: string
  completionCelebrationId: CompletionCelebrationId
  doneTintColor: string
  checkboxColor: string
  databaseLoadingMessages: string[]
}

export type DeviceAppearancePreferences = {
  version: 1
  colorScheme: ColorSchemePreference
  // When set, the device returns to the system color scheme on this day.
  systemColorSchemeStartDate: string
  themeId: string
  randomThemeStartDate: string
  doneTintColor: string
  checkboxColor: string
}

export type ColorSchemePreference = 'system' | 'light' | 'dark'

export type ImageAsset = {
  id: string
  dataURL: string
  width: number
  height: number
  bytes: number
}

// Audio placed in rich text, such as a voice idea added to a note. Kept while
// some text references it with data-balance-audio.
export type AudioAsset = {
  id: string
  // data:audio/ogg;codecs=opus;base64,… (voice notes are 64 kbps mono).
  dataURL: string
  durationMs: number
  // 0–255 loudness for every PEAKS_PER_SECOND slice.
  peaks: number[]
  bytes: number
}

export type Project = {
  id: Id
  name: string
  // Formatted name with inline links; absent on projects created before it existed.
  nameHtml?: string
  // The tasks under the name; absent until a project from before tasks is edited.
  items?: PlanItem[]
  // Text from before projects had tasks, or from an older version of the app.
  // Read it through projectTasks, which turns it into tasks.
  description: string
  descriptionHtml?: string
  color: string
  archived: boolean
  // When it was archived; absent on projects archived before it existed.
  archivedAt?: string
  completedAt?: string
  // Active until this instant, unless completed or archived first.
  activeUntil?: string
  // Every active stretch, oldest first; the current one ends at activeUntil.
  activePeriods?: ProjectActivePeriod[]
  createdAt: string
  updatedAt: string
}

export type ProjectActivePeriod = {
  id: Id
  start: string
  end: string
}

// Writing on Projects > History: one per stretch start day, plus the backstory.
// IDs come from projectHistoryNoteId, so devices agree on them.
export type ProjectHistoryNote = {
  id: Id
  items: NoteItem[]
  createdAt: string
  updatedAt: string
}

// Retired progress tracker; emptied once on load by retireProjectCheckIns.
export type ProjectCheckIn = {
  id: Id
  projectId: Id
  progress: number
  heart: number
  createdAt: string
}

export type IdeaGroupKind = 'proposition' | 'genuine' | 'possible' | 'afterlife' | 'trash'

// Ideas reuse the plan-item tree so the Today row editor renders them.
export type IdeaItem = PlanItem & {
  // When the idea entered its current group; Trash items expire 30 days after. Stored under its original name.
  bucketedAt?: string
  // Reserved while generation is unfinished; only this date skips sorting it.
  dayAssignmentDate?: string
}

export type VoiceWord = { text: string; start: number; end: number }

// A recorded idea's audio. It lives only while its idea waits in Proposition
// Party; any change that moves or deletes the idea deletes the clip with it.
export type VoiceClip = {
  id: Id
  ideaId: Id
  // data:audio/webm;codecs=opus;base64,… recorded at 128 kbps.
  dataURL: string
  durationMs: number
  // 0–255 loudness for every PEAKS_PER_SECOND slice, drawn without decoding.
  peaks: number[]
  createdAt: string
  // Word times are seconds from the start of the clip.
  transcript?: { text: string; words: VoiceWord[]; model: string; transcribedAt: string }
}

// Where an idea sat before a sort decision moved it.
export type IdeaSnapshot = { kind: IdeaGroupKind; index: number; item: IdeaItem }

export type IdeaGroup = {
  id: Id
  kind: IdeaGroupKind
  items: IdeaItem[]
  // Days between scheduled reviews; absent uses the group's default.
  reviewDays?: number
}

// A day's generation, keyed by its date: the template chosen for it and how
// far its dialogs got, so another launch or device can carry on.
export type DayGeneration = {
  id: string
  templateId: Id
  // Its dialogs were open when last seen; opening Balance resumes them.
  open: boolean
  // Every idea its "Sort new ideas" passes have shown, so progress keeps
  // counting sorted ideas when sorting resumes.
  shownIdeaIds: Id[]
  // The calendar check's answer (add the calendar task or not), so resuming
  // doesn't ask again.
  calendarAnswer?: boolean
}

export type AppState = {
  images: ImageAsset[]
  schemaVersion: 1
  deviceId: Id
  localSequence: number
  historyRevision: number
  // Device-local navigation; the legacy persisted/wire field is ignored.
  activePlanDate: string
  preferences: ReplicatedPreferences
  templates: DailyTemplate[]
  templateQuestions: TemplateQuestion[]
  templateItemConditions: TemplateItemCondition[]
  templateListExpansions: TemplateListExpansion[]
  taskNotifications: TaskNotification[]
  /** Situate's one replicated record; see situate/sharing.ts. */
  situateRules: { id: string }[]
  plans: DailyPlan[]
  uneditedPlanItems: UneditedPlanItem[]
  listTemplates: ListTemplate[]
  lists: ListInstance[]
  metrics: Metric[]
  metricEntries: MetricEntry[]
  projects: Project[]
  projectCheckIns: ProjectCheckIn[]
  projectSortLayouts: import('./projectSort').ProjectSort[]
  projectSorts?: import('./legacyProjectSort').LegacyProjectSort[]
  projectHistoryNotes: ProjectHistoryNote[]
  dayGenerations: DayGeneration[]
  // Stored as the ideaBuckets collection, with bucket_<kind> record IDs.
  ideaBuckets: IdeaGroup[]
  voiceClips: VoiceClip[]
  audio: AudioAsset[]
  notes: Note[]
  noteResurfacing: NoteResurfacing[]
  goals: Goal[]
  goalCompletions: GoalCompletion[]
  operations: Operation[]
}
