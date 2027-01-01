import { getProjectSortLayouts } from './legacyProjectSort'
import type { ProjectSort } from './projectSort'
import { navigationURL } from './navigationLinks'
import { projectHistoryNoteId } from './projects'
import { entityPatch, jsonEqual, type EntityPatch } from './entityPatch'
import { parseBrowserState, serializeBrowserState } from './browserState'
import { generatedItemMarkers, preservedPlanItems, reconcileUneditedPlanItems } from './planGeneration'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { noteItemsEqual } from './noteEditor/noteItems'
import { pickerColorToHex } from './colors'
import { projectRootTask, projectTasks, withProjectTasks } from './projectTasks'
import { endProjectSelection, migrateProjectSelection, needsProjectSelectionMigration, startProjectSelection, templateForGeneration } from './projects'
import { derived, get, writable, type Writable } from 'svelte/store'
import { loadCollapsedIds } from './collapsedPlanItems'
import {
  hasNoRecordChanges,
  mergeNativeChanges,
  sameFingerprints,
  scalarSignature,
  type NativeFingerprints,
  type NativeStateResponse,
} from './nativeStateChanges'
import {
  addPlanItem,
  addTemplateItem,
  createId,
  createInitialState,
  createDailyTemplate,
  createPlanItem,
  createTemplateItem,
  createTemplateOption,
  findTemplateItem,
  DEFAULT_DAILY_REMINDER,
  childrenMovedBeforeMerge,
  backspacePlanItemAtStart as backspacePlanItemAtStartInTree,
  backspaceTemplateOptionAtStart as backspaceTemplateOptionAtStartInTree,
  calendarDateISO,
  deletePlanItem,
  deletePlanItemPreservingChildren,
  isPlanItemTextEmpty,
  deletePlanItems,
  deleteTemplateItem,
  deleteTemplateItemPreservingChildren,
  copyTemplateItems as copyTemplateItemsFromTree,
  deleteTemplateItems,
  cloneTemplateItemsForPaste,
  pasteTemplateItems as pasteTemplateItemsIntoTree,
  moveTemplateItemsWithinLevel as moveTemplateItemsWithinLevelInTree,
  indentTemplateItems as indentTemplateItemsInTree,
  outdentTemplateItems as outdentTemplateItemsInTree,
  escapeHTML,
  findPlanItem,
  formatPlanTitle,
  formatMinutes,
  generatePlanFromTemplate,
  processUncheckedTasksDate,
  processUncheckedTasksItems,
  htmlToPlainText,
  movePlanItem,
  movePlanItemWithinLevel,
  movePlanItemsWithinLevel,
  moveTemplateItem,
  moveTemplateItemWithinLevel,
  nowISO,
  outdentPlanItem as outdentPlanItemInTree,
  indentPlanItems as indentPlanItemsInTree,
  outdentPlanItems as outdentPlanItemsInTree,
  outdentTemplateItem as outdentTemplateItemInTree,
  clonePlanItemsForPaste,
  completePlanItemAncestors,
  completePlanItemAncestorsAfterRemoval,
  completePlanItemDescendants,
  setSelectedPlanItemsDone,
  patchNoteChecklistItemsDone,
  reconcileNoteChecklistItems,
  copyPlanItems as copyPlanItemsFromTree,
  pastePlanItems as pastePlanItemsIntoTree,
  sanitizeInlineHTML,
  splitPlanItem,
  splitTemplateItem,
  todayISO,
  updatePlanItem,
  updateTemplateItem,
  addListTemplateItem,
  updateListTemplateItem,
  deleteListTemplateItem,
  deleteListTemplateItemPreservingChildren,
  copyListTemplateItems as copyListTemplateItemsFromTree,
  deleteListTemplateItems,
  cloneListTemplateItemsForPaste,
  pasteListTemplateItems as pasteListTemplateItemsIntoTree,
  moveListTemplateItemsWithinLevel as moveListTemplateItemsWithinLevelInTree,
  indentListTemplateItems as indentListTemplateItemsInTree,
  outdentListTemplateItems as outdentListTemplateItemsInTree,
  moveListTemplateItem,
  moveListTemplateItemWithinLevel,
  outdentListTemplateItem as outdentListTemplateItemInTree,
  splitListTemplateItem,
  backspaceListTemplateItemAtStart as backspaceListTemplateItemAtStartInTree,
  createListTemplate,
  createListTemplateItem,
  createListTemplateItemAlternative,
  cloneListTemplateItemAlternatives,
  clampListItemProbability,
  clampListItemAlternativeShare,
  generateListFromTemplate,
  hasIncompletePlanItems,
  insertQuickTask,
  insertSiriReminder,
  createMetric,
  createMetricQuestion,
  createMetricEntry,
  createNote,
  formatDefaultNoteTitle,
  createNoteItem,
  shiftCalendarDateISO,
  generatedPlanForDate,
} from './planner'
import type { SiriReminderInsertion } from './planner'
import type {
  AppState,
  ArchivedListTemplateItem,
  DailyPlan,
  DailyTemplate,
  Id,
  IdeaGroup,
  IdeaGroupKind,
  IdeaItem,
  VoiceClip,
  AudioAsset,
  IdeaSnapshot,
  ListInstance,
  ListTemplate,
  ListTemplateItem,
  ListTemplateItemAlternative,
  Metric,
  Project,
  ProjectCheckIn,
  ProjectHistoryNote,
  MetricEntry,
  MetricQuestion,
  MetricQuestionType,
  Note,
  NoteItem,
  NoteItemKind,
  Operation,
  MoveDirection,
  MovePlacement,
  PlanItem,
  ReplicatedPreferences,
  TemplateItem,
  TemplateOption,
  TemplateListExpansion,
  TemplateItemCondition,
  TemplateQuestion,
  TemplateQuizAnswers,
  TaskNotification,
} from './types'
import { dayThemePreferenceKey, normalizeReplicatedPreferences } from './preferences'
import { isNoteTrashExpired } from './noteTrash'
import { copyNoteItemsWithNewIds, noteVersionGroupId } from './noteVersions'
import { scheduleResurfacing } from './noteResurfacing'
import { findIdea, ideaGroupId, IDEA_GROUP_KINDS, isIdeaTrashExpired, parseIdeaCount, parseIdeaReviewDays, type AfterlifeSample, type ScheduledIdeaReviewKind } from './ideas'
import { reconcileTaskNotifications, taskItemIds } from './taskNotifications'
import { reconcileVoiceClips } from './voiceClips'
import { hasTextOrImage } from './imageMarkup'
import { audioHTML, audioReferences, reconcileAudio, rememberAudio } from './audioMarkup'
import { withListCompletionTime } from './listTiming'

const STORAGE_KEY = 'balance.appState.v1'
const ACTIVE_PLAN_DATE_KEY = 'balance:activePlanDate'

function localActivePlanDate(): string {
  const date = localStorage.getItem(ACTIVE_PLAN_DATE_KEY)
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayISO()
}
const TEXT_MERGE_WINDOW_MS = 1200
const MAX_HISTORY_ENTRIES = 200
const PERSIST_DEBOUNCE_MS = 500
const pendingImages = new Map<string, import('./types').ImageAsset>()
const imageReferenceCache = new WeakMap<object, ReadonlySet<string>>()
const EMPTY_IMAGE_REFERENCES: ReadonlySet<string> = new Set()
function imageReferences(value: unknown): ReadonlySet<string> {
  if (typeof value === 'string') {
    // Most strings, including historical theme IDs, cannot contain an image.
    // Avoid a regex iterator and an empty Set allocation for every one.
    if (!value.includes('data-balance-image="')) return EMPTY_IMAGE_REFERENCES
    return new Set(Array.from(value.matchAll(/data-balance-image="([a-f0-9]{64})"/g), (match) => match[1]))
  }
  if (!value || typeof value !== 'object' || (Array.isArray(value) && value.length === 0)) return EMPTY_IMAGE_REFERENCES
  const cached = imageReferenceCache.get(value)
  if (cached) return cached
  // Nearly every record holds no image, so only one that does gets its own Set.
  let ids: Set<string> | null = null
  const add = (child: unknown) => {
    const references = imageReferences(child)
    if (references.size === 0) return
    for (const id of references) (ids ??= new Set()).add(id)
  }
  if (Array.isArray(value)) {
    for (const child of value) add(child)
  } else {
    // Walk fields directly instead of allocating entry pairs and two more
    // arrays for large objects such as the historical theme preferences.
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record)) {
      if (key === 'images' || key === 'operations') continue
      add(record[key])
    }
  }
  const references = ids ?? EMPTY_IMAGE_REFERENCES
  imageReferenceCache.set(value, references)
  return references
}

// An edit looks for the images, audio and reminders its result refers to. The
// answers are cached per record, so without this the first edit after launch
// would walk years of plans and notes at once. Short slices leave time for input.
async function warmReferenceCaches(state: AppState): Promise<void> {
  const images = state.images.length > 0
  const audio = state.audio.length > 0
  let sliceStarted = performance.now()
  const pause = async () => {
    if (performance.now() - sliceStarted < 4) return
    await new Promise((resolve) => window.setTimeout(resolve, 16))
    sliceStarted = performance.now()
  }
  if (images || audio) {
    for (const [key, collection] of Object.entries(state)) {
      if (!Array.isArray(collection) || ['images', 'audio', 'voiceClips', 'operations'].includes(key)) continue
      for (const record of collection) {
        if (images) imageReferences(record)
        if (audio) audioReferences(record)
        await pause()
      }
      if (images) imageReferences(collection)
      if (audio) audioReferences(collection)
    }
  }
  if (state.taskNotifications.length > 0) {
    for (const { items } of [...state.plans, ...state.lists]) {
      taskItemIds(items)
      await pause()
    }
  }
}

function withoutResurfacingOfMissingNotes(state: AppState): AppState {
  const noteResurfacing = state.noteResurfacing.filter(({ id }) => state.notes.some((note) => note.id === id))
  return noteResurfacing.length === state.noteResurfacing.length ? state : { ...state, noteResurfacing }
}

const ENTITY_COLLECTIONS = [
  'images',
  'listTemplates',
  'lists',
  'metrics',
  'metricEntries',
  'notes',
  'noteResurfacing',
  'projects',
  'projectCheckIns',
  'projectSortLayouts',
  'projectHistoryNotes',
  'dayGenerations',
  'ideaBuckets',
  'voiceClips',
  'audio',
  'uneditedPlanItems',
  'todayTaskCollapses',
  'templateQuestions',
  'templateItemConditions',
  'templateListExpansions',
  'dayTemplateArchives',
  'taskNotifications',
  'situateRules',
] as const
type EntityCollection = (typeof ENTITY_COLLECTIONS)[number]
type EntityUpsert = { collection: EntityCollection; key: string; position: number | null; value: unknown; patches: EntityPatch[] }
type EntityDelete = { collection: EntityCollection; key: string }
type EntityChanges = { version: 2; upserts: EntityUpsert[]; deletes: EntityDelete[] }
type SplitPlacement = 'before' | 'after' | 'firstChild'

type Mutator = (state: AppState) => AppState
type CommitOptions = {
  entityOnly?: boolean
  undoable?: boolean
  mergeKey?: string
  mergeWindowMs?: number
}
type TextChangeOptions = {
  mergeHistory?: boolean
  mergeKey?: string
  mergeWindowMs?: number
}

// One edit to several rows of a tree. The caller's merge key names the gesture;
// every step of it must patch the same rows and fields, since the last step
// replaces the stored ones before it.
type ItemPatch<T> = { itemId: Id; patch: Partial<T> }

function multiItemMergeOptions(ids: Id[], options: TextChangeOptions): CommitOptions {
  return options.mergeKey
    ? { mergeKey: `${options.mergeKey}:${ids.join(',')}`, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
    : {}
}

// A merge whose children move first is a batch of existing primitives, so older
// clients replay it unchanged.
function backspaceOperation(type: string, payload: object, moves: { type: string; payload: object }[]): [string, object] {
  return moves.length === 0 ? [type, payload] : ['batch', { action: type, operations: [...moves, { type, payload }] }]
}

type HistoryEntry = {
  operationId: string
  operationType: string
  historyGroup: string
  before: AppState
  after: AppState
  mergeKey: string | null
  updatedAt: number
}

type BackendHistoryResult = {
  operationId: string
  localSequence: number
  state: AppState | null
  canRedo: boolean
  operationType?: string
  previousRevision?: number
  revision?: number
}

type PersistResult = { accepted: boolean; previousRevision: number; revision: number }

export type RecoveryKeyStatus = {
  confirmed: boolean
  recoveryKey: string | null
  databasePath: string
}

export type RecoveryKeyRotationResult = {
  recoveryKeyStatus: RecoveryKeyStatus
  archivedKeyAccount: string
}

export type DatabaseLoadProgress = {
  percent: number
  stage: string
}

export type RecoveryEntry = {
  historyId: string
  operationId: string
  operationType: string | null
  sequence: number
  undone: boolean
  createdAtMs: number
  timestamp: string | null
  restoredItemCount: number
  preview: string
  undoJson: string
}

export type RecoverySearchMatch = {
  historyId: string
  operationType: string | null
  createdAtMs: number
  timestamp: string | null
  preview: string
}

export type DatabaseOperationEntry = {
  id: string
  deviceId: string
  sequence: number
  type: string
  timestamp: string
  payloadJson: string
}

export type DatabaseHistoryEntry = {
  id: string
  operationId: string
  sequence: number
  undone: boolean
  createdAtMs: number
  updatedAtMs: number
  undoJson: string
  redoJson: string
  operationType: string | null
  timestamp: string | null
}

export type DatabaseInspection = {
  operations: DatabaseOperationEntry[]
  historyEntries: DatabaseHistoryEntry[]
  plans: DailyPlan[]
}

export type DatabaseCompactionResult = {
  beforeBytes: number
  afterBytes: number
  reclaimedBytes: number
  operationsRemoved: number
  historyEntriesRemoved: number
  backupPath: string | null
  checkpointCreated: boolean
}

export type DatabaseMaintenanceStatus = {
  due: boolean
  lastCompletedAt: string | null
  checkpointCoordinator: boolean
  databaseBytes: number
  reclaimableBytes: number
  reclaimablePercent: number
  operationCount: number
  operationBytes: number
  checkpointRecommended: boolean
}

let undoStack: HistoryEntry[] = []
let redoStack: HistoryEntry[] = []
// Counts recorded undo entries (merged typing included) so a text field can
// tell whether its own typing reached the history.
let recordedHistoryChanges = 0
const redoAvailableState = writable(false)
const noteItemKinds = new Set<NoteItemKind>(['paragraph', 'heading', 'quote', 'bullet', 'numbered', 'checklist'])
// Only the latest normalized snapshot's HTML is retained. Resume can reread
// years of unchanged history; rebuilding DOM for each field blocks the WebView.
let storedHTMLCache = new Map<string, string>()
let storedHTMLCacheBytes = 0
let persistenceTarget: 'tauri' | 'localStorage' | null = null
// Fingerprints of the native snapshot the store was last loaded from. Rereads
// send them and receive only what changed; null forces a complete read.
let nativeFingerprints: NativeFingerprints | null = null
let nativeScalars: string | null = null
// The database revision whose changes the store fully holds, or null when
// another writer may have changed the database since the last full read.
// Refreshes skip rereading the workspace while it is current.
let knownNativeRevision: number | null = null
let persistenceReady = false
let pendingOperations = new Map<string, Operation>()
let operationFlushActive = false
let operationFlushPromise: Promise<void> | null = null
let operationFlushTimer: number | null = null
let lastOperationMergeKey: string | null = null
let lastOperationMergeUpdatedAt = 0
let localMutationRevision = 0
const persistedOperationListeners = new Set<() => void>()

export const persistenceError = writable('')
export const databaseLoadError = writable('')
export const databaseLoadPending = writable(isTauri())
export const redoAvailable = { subscribe: redoAvailableState.subscribe }
export const recordedHistoryChangeCount = () => recordedHistoryChanges
export const databaseLoadProgress = writable<DatabaseLoadProgress>({
  percent: 0,
  stage: 'Starting Balance',
})

export function onPersistedOperation(listener: () => void): () => void {
  persistedOperationListeners.add(listener)
  return () => persistedOperationListeners.delete(listener)
}

// A write advances the known revision only if nothing else wrote before it.
function advanceKnownNativeRevision(previousRevision: unknown, revision: unknown): void {
  knownNativeRevision = typeof revision === 'number' && previousRevision === knownNativeRevision ? revision : null
}

function notifyPersistedOperation(): void {
  for (const listener of persistedOperationListeners) listener()
}

// Compare normalized JSON values without allocating full-workspace strings or
// depending on object-key order. Missing optional fields match undefined fields.
function sameStoredValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => sameStoredValue(value, right[index]))
  }
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a).filter((key) => a[key] !== undefined)
  return keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameStoredValue(a[key], b[key]))
}

function parseStoredState(raw: string | null): AppState | null {
  if (!raw) return null
  try {
    const stored = (isTauri() ? JSON.parse(raw) : parseBrowserState(raw)) as AppState & { canRedo?: unknown }
    if (stored.schemaVersion !== 1) return null
    redoAvailableState.set(stored.canRedo === true)
    const { canRedo: _canRedo, ...parsed } = stored
    return normalizeState({
      ...parsed,
      historyRevision: parsed.historyRevision || 0,
      // Browser snapshots are local. Native snapshots can come from any device.
      activePlanDate: isTauri() ? localActivePlanDate() : parsed.activePlanDate || localActivePlanDate(),
      operations: parsed.operations || [],
    })
  } catch {
    return null
  }
}

type NativeSnapshot = {
  state: AppState
  canRedo: boolean
  fingerprints: NativeFingerprints | null
  scalars: string
  revision: number | null
}

async function runInSlices<T>(steps: Generator<void, T, void>): Promise<T> {
  let sliceStarted = performance.now()
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() - sliceStarted >= 8) {
      // A resolved Promise only queues another microtask and still starves
      // input. Return to the WebView event loop between history records.
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      sliceStarted = performance.now()
    }
  }
}

// CI-only checks that incremental reads agree with a complete read of the
// same native snapshot. Snapshots that changed in between prove nothing.
function reportIncrementalRead(held: AppState, full: AppState): void {
  // The operation list holds this store's own unread operations.
  const differences = (Object.keys(full) as (keyof AppState)[]).filter((key) =>
    key !== 'activePlanDate' && key !== 'historyRevision' && key !== 'operations' && !sameStoredValue(held[key], full[key]))
  if (differences.length > 0) {
    console.error(`Incremental workspace read diverged from a complete read: ${differences.join(', ')}`)
  } else {
    // A warning so Android's WebView forwards it to logcat in CI verify builds.
    console.warn('Incremental workspace read matched a complete read')
  }
}

async function verifyIncrementalRead(merged: NativeSnapshot): Promise<void> {
  if (!merged.fingerprints) return
  const full = await normalizeNativeState(await readNativeState(null, null), merged.state, null)
  if (!full || full === 'reread' || !full.fingerprints || full.scalars !== merged.scalars ||
    !sameFingerprints(full.fingerprints, merged.fingerprints)) return
  reportIncrementalRead(merged.state, full.state)
}

// A 'current' answer claims the store already holds the whole database.
async function verifyCurrentRead(held: () => AppState, mutationRevision: number): Promise<void> {
  const full = await normalizeNativeState(await readNativeState(null, null), held(), null)
  if (!full || full === 'reread' || full.revision === null || full.revision !== knownNativeRevision ||
    mutationRevision !== localMutationRevision || pendingOperations.size > 0) return
  reportIncrementalRead(held(), full.state)
}

function readNativeState(known: NativeFingerprints | null, knownRevision: number | null): Promise<NativeStateResponse> {
  return invoke<NativeStateResponse>('read_app_state_changes', { known, knownRevision })
}

/**
 * Normalizes a native read. A changes response is merged into `held`, the
 * state that `known` describes. Null means there is no workspace; 'reread'
 * means `held` cannot take these changes and a complete read is needed.
 */
async function normalizeNativeState(
  response: NativeStateResponse,
  held: AppState,
  known: NativeFingerprints | null,
): Promise<NativeSnapshot | null | 'reread'> {
  if (!response || 'current' in response) return null
  if ('state' in response) {
    const stored = response.state as AppState & { canRedo?: unknown }
    if (stored.schemaVersion !== 1) return null
    const { canRedo, ...parsed } = stored
    const state = await runInSlices(normalizeStateSteps({ ...parsed, historyRevision: parsed.historyRevision || 0,
      activePlanDate: localActivePlanDate(), operations: parsed.operations || [] }))
    return { state, canRedo: canRedo === true, fingerprints: response.fingerprints ?? null,
      scalars: scalarSignature(response.state), revision: response.revision ?? null }
  }
  if (!known) return 'reread'
  const normalizers = recordNormalizers(normalizeCachedHTML)
  const merged = await runInSlices(mergeNativeChanges(held, known, response.changes, {
    value: (key, value) => {
      if (key === 'preferences') return normalizeReplicatedPreferences(value as AppState['preferences'])
      const normalize = Object.hasOwn(normalizers, key) ? normalizers[key as keyof typeof normalizers] : null
      return normalize && Array.isArray(value) ? value.map((record) => normalize(record as never)) : value
    },
    record: (key, record) => Object.hasOwn(normalizers, key)
      ? normalizers[key as keyof typeof normalizers](record as never)
      : record,
  }))
  if (!merged) return 'reread'
  const { canRedo, ...state } = merged.state as AppState & { canRedo?: unknown }
  if (state.schemaVersion !== 1) return null
  return { state: { ...state, historyRevision: held.historyRevision }, canRedo: canRedo === true,
    fingerprints: merged.fingerprints, scalars: scalarSignature(response.changes.values), revision: response.revision ?? null }
}

function readLocalState(): AppState {
  return parseStoredState(localStorage.getItem(STORAGE_KEY)) ?? createInitialState()
}

function readInitialState(): AppState {
  return isTauri() ? { ...createInitialState(), activePlanDate: localActivePlanDate() } : readLocalState()
}

async function hydratePersistence(store: Writable<AppState>): Promise<void> {
  try {
    // Keep startup on one command/response path. Emitting progress events from
    // the blocking native database task can stall Android error delivery while
    // its WebView is starting, leaving recovery failures stuck at 0%.
    databaseLoadProgress.set({ percent: 15, stage: 'Opening encrypted database' })
    const response = await readNativeState(null, null)
    databaseLoadProgress.set({ percent: 95, stage: 'Restoring workspace' })
    const normalized = await normalizeNativeState(response, get(store), null)
    const snapshot = normalized === 'reread' ? null : normalized
    const parsed = snapshot?.state
    if (snapshot) redoAvailableState.set(snapshot.canRedo)
    persistenceTarget = 'tauri'

    if (parsed) {
      store.set(parsed)
      nativeFingerprints = snapshot.fingerprints
      nativeScalars = snapshot.scalars
      knownNativeRevision = snapshot.revision
    } else {
      await invoke('initialize_app_state', { stateJson: JSON.stringify({ ...get(store), activePlanDate: '' }) })
    }
    databaseLoadProgress.set({ percent: 100, stage: 'Ready' })
    databaseLoadError.set('')
  } catch (error) {
    if (isTauri()) {
      const message = error instanceof Error ? error.message : String(error)
      databaseLoadError.set(message)
      console.error('Could not load encrypted Balance app state', error)
    } else {
      persistenceTarget = 'localStorage'
    }
  } finally {
    if (persistenceTarget) {
      persistenceReady = true
      if (persistenceTarget === 'localStorage') {
        pendingOperations.clear()
        persistLocalState(get(store))
      }
      if (persistenceTarget === 'tauri' && pendingOperations.size > 0) scheduleOperationFlush()
    }
    databaseLoadPending.set(false)
  }
}

function persistLocalState(state: AppState): void {
  // Browser-only storage is device-local too; native persistence uses operations.
  localStorage.setItem(STORAGE_KEY, serializeBrowserState(state))
}

function splitPlacementForBeforeText(before: { html?: string; text?: string }): SplitPlacement {
  return (before.html ?? '') === '' && (before.text ?? '') === '' ? 'before' : 'after'
}

// Patches the entry being split and puts the new one on the given side of it.
function insertBeside<T extends { id: Id }>(entries: T[], id: Id, patch: Partial<T>, added: T, placement: SplitPlacement): T[] {
  return entries.flatMap((entry) => {
    if (entry.id !== id) return [entry]
    const patched = { ...entry, ...patch }
    return placement === 'before' ? [added, patched] : [patched, added]
  })
}

// Splits the item's appearances evenly between its wordings, which is the usual
// reason to add one (e.g. alternating between two durations). The item's own
// text keeps the remainder; how often it appears is unchanged.
function withEvenShares(alternatives: ListTemplateItemAlternative[]): ListTemplateItemAlternative[] {
  const probability = Math.floor(100 / (alternatives.length + 1) / 5) * 5
  return alternatives.map((alternative) => alternative.probability === probability ? alternative : { ...alternative, probability })
}

function shouldMoveChildrenToSplitItem(before: { text?: string }, after: { text?: string }): boolean {
  return (before.text ?? '') !== ''
}

function completeParentsAfterPlanItemRemoval(
  previousItems: PlanItem[],
  items: PlanItem[],
  removedItemIds: Iterable<Id>,
  completedParentIds: Id[],
): PlanItem[] {
  const completed = completePlanItemAncestorsAfterRemoval(previousItems, items, removedItemIds)
  completedParentIds.push(...completed.completedParentIds)
  return completed.items
}

function queueOperationPersistence(operation: Operation): void {
  localMutationRevision += 1
  if (persistenceTarget === 'localStorage') return

  pendingOperations.set(operation.id, operation)
  if (!persistenceReady || persistenceTarget !== 'tauri') return

  scheduleOperationFlush()
}

function entityKey(value: unknown, index: number): string {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return String(record.id ?? `missing-id-${index}`)
}

function entityChangesBetween(before: AppState, after: AppState): EntityChanges | null {
  const upserts: EntityUpsert[] = []
  const deletes: EntityDelete[] = []

  for (const collection of ENTITY_COLLECTIONS) {
    const beforeValues = before[collection] as unknown[]
    const afterValues = after[collection] as unknown[]
    if (beforeValues === afterValues) continue

    // A first edit can remove one marker among years of generated tasks.
    // Index positions directly, without allocating a wrapper for each record.
    const beforeKeys = beforeValues.map(entityKey)
    const beforePositions = new Map<string, number>()
    beforeKeys.forEach((key, index) => beforePositions.set(key, index))
    const afterKeySet = new Set<string>()
    // These records have no user-visible order.
    const unordered = collection === 'uneditedPlanItems' || collection === 'todayTaskCollapses'

    afterValues.forEach((value, position) => {
      const key = entityKey(value, position)
      afterKeySet.add(key)
      const previousPosition = beforePositions.get(key)
      const previous = previousPosition === undefined ? undefined : beforeValues[previousPosition]
      const moved = !unordered && previousPosition !== position
      if (
        previousPosition === undefined ||
        moved ||
        (previous !== value && !jsonEqual(previous, value))
      ) {
        const storedPosition = unordered ? (previousPosition === undefined ? 0 : null) : (moved ? position : null)
        // Merge the fields of a first-seen collapse record, too. A legacy import
        // only adds the ID, so it cannot override an explicit edit on a peer.
        const beforeValue = previous ?? (collection === 'todayTaskCollapses' ? {} : undefined)
        upserts.push({ collection, key, position: storedPosition, value, patches: [entityPatch(beforeValue, value)] })
      }
    })
    beforeKeys.forEach((key) => {
      if (!afterKeySet.has(key)) deletes.push({ collection, key })
    })
  }

  return upserts.length > 0 || deletes.length > 0 ? { version: 2, upserts, deletes } : null
}

function operationEntityChanges(operation: Operation | undefined): EntityChanges | null {
  if (!operation?.payload || typeof operation.payload !== 'object') return null
  const changes = (operation.payload as Record<string, unknown>).entityChanges
  if (!changes || typeof changes !== 'object') return null
  const candidate = changes as Partial<EntityChanges>
  return candidate.version === 2 && Array.isArray(candidate.upserts) && Array.isArray(candidate.deletes)
    ? candidate as EntityChanges
    : null
}

function composeEntityChanges(previous: EntityChanges | null, latest: EntityChanges | null): EntityChanges | null {
  if (!previous) return latest
  if (!latest) return previous

  const actions = new Map<string, { upsert?: EntityUpsert; deletion?: EntityDelete }>()
  const actionKey = (collection: EntityCollection, key: string) => `${collection}\u0000${key}`
  for (const upsert of previous.upserts) actions.set(actionKey(upsert.collection, upsert.key), { upsert })
  for (const deletion of previous.deletes) actions.set(actionKey(deletion.collection, deletion.key), { deletion })
  for (const upsert of latest.upserts) {
    const key = actionKey(upsert.collection, upsert.key)
    const prior = actions.get(key)?.upsert
    actions.set(key, { upsert: prior ? { ...upsert, position: upsert.position ?? prior.position, patches: [...prior.patches, ...upsert.patches] } : upsert })
  }
  for (const deletion of latest.deletes) actions.set(actionKey(deletion.collection, deletion.key), { deletion })

  const upserts: EntityUpsert[] = []
  const deletes: EntityDelete[] = []
  for (const action of actions.values()) {
    if (action.upsert) upserts.push(action.upsert)
    if (action.deletion) deletes.push(action.deletion)
  }
  return { version: 2, upserts, deletes }
}

function scheduleOperationFlush(): void {
  if (operationFlushTimer !== null) window.clearTimeout(operationFlushTimer)
  operationFlushTimer = window.setTimeout(() => {
    operationFlushTimer = null
    if (!operationFlushActive) void flushOperations()
  }, PERSIST_DEBOUNCE_MS)
}

async function flushOperations(): Promise<void> {
  if (operationFlushPromise) return operationFlushPromise

  operationFlushPromise = flushOperationsNow().finally(() => {
    operationFlushPromise = null
  })
  return operationFlushPromise
}

async function flushOperationsNow(): Promise<void> {
  operationFlushActive = true

  try {
    while (pendingOperations.size > 0) {
      const operations = [...pendingOperations.values()].sort((a, b) => a.sequence - b.sequence)
      pendingOperations.clear()
      // A failed acknowledgement may still follow a committed native write.
      // Retried IDs must retain the exact payload submitted on this attempt.
      lastOperationMergeKey = null

      for (let index = 0; index < operations.length; index += 1) {
        const operation = operations[index]
        try {
          const result = await invoke<PersistResult | boolean | null | undefined>('persist_operation', { operationJson: JSON.stringify(operation) })
          const accepted = typeof result === 'boolean' ? result : result?.accepted
          advanceKnownNativeRevision(typeof result === 'object' ? result?.previousRevision : null, typeof result === 'object' ? result?.revision : null)
          // A second frontend can race the preflight check. Native persistence
          // rejects it atomically; reconcile the optimistic state after flushing.
          if (accepted === false) {
            nativeFingerprints = null
            knownNativeRevision = null
          }
          if (accepted === false) void plannerStore.reloadFromBackend().catch((error) => {
            console.error('Could not reload after duplicate Siri delivery', error)
          })
          persistenceError.set('')
          // Once an id has reached the database it is immutable for sync. Text
          // coalescing may continue only while an operation is still pending.
          lastOperationMergeKey = null
          notifyPersistedOperation()
        } catch (error) {
          for (const operationToRetry of operations.slice(index)) {
            pendingOperations.set(operationToRetry.id, operationToRetry)
          }
          throw error
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    persistenceError.set(`Could not persist Balance operation: ${message}`)
    console.error('Could not persist Balance operation', error)
    throw error
  } finally {
    operationFlushActive = false
    if (pendingOperations.size > 0 && operationFlushTimer === null) scheduleOperationFlush()
  }
}

function moveById<T extends { id: Id }>(
  items: T[],
  sourceId: Id,
  targetId: Id,
  placement: 'before' | 'after',
): T[] {
  const sourceIndex = items.findIndex((item) => item.id === sourceId)
  const targetIndex = items.findIndex((item) => item.id === targetId)
  if (sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex) return items

  const moved = [...items]
  const [source] = moved.splice(sourceIndex, 1)
  const remainingTargetIndex = moved.findIndex((item) => item.id === targetId)
  moved.splice(remainingTargetIndex + (placement === 'after' ? 1 : 0), 0, source)

  return moved.every((item, index) => item === items[index]) ? items : moved
}

function createPlannerStore() {
  const store = writable<AppState>(readInitialState())
  let backendReloadPromise: Promise<void> | null = null
  let backendReloadRequestRevision = 0
  let nativeHistoryPromise: Promise<unknown> | null = null
  let deferredHistoryCommits: (() => void)[] | null = null

  // Actions that precompute a tree replacement must read the restored tree,
  // rather than retain an old replacement while native history is in flight.
  function deferHistoryAction(action: () => void): boolean {
    if (!deferredHistoryCommits) return false
    deferredHistoryCommits.push(action)
    return true
  }

  function withNativeHistory<T>(action: () => Promise<T>): Promise<T> {
    const run = async () => {
      // Native history allocates an operation ID. Edits must wait until its
      // acknowledgement installs the new sequence and history snapshot.
      deferredHistoryCommits = []
      localMutationRevision += 1
      try {
        return await action()
      } finally {
        const deferred = deferredHistoryCommits
        deferredHistoryCommits = null
        localMutationRevision += 1
        for (const commit of deferred) commit()
      }
    }
    const result = nativeHistoryPromise ? nativeHistoryPromise.then(run, run) : run()
    const settled = result.finally(() => {
      if (nativeHistoryPromise === settled) nativeHistoryPromise = null
    })
    nativeHistoryPromise = settled
    return settled
  }

  async function waitForNativeHistory(): Promise<void> {
    while (nativeHistoryPromise) await nativeHistoryPromise
  }
  let savedActivePlanDate: string | null = null
  store.subscribe((state) => {
    if (state.activePlanDate !== savedActivePlanDate) {
      savedActivePlanDate = state.activePlanDate
      localStorage.setItem(ACTIVE_PLAN_DATE_KEY, state.activePlanDate)
    }
    if (persistenceReady && persistenceTarget === 'localStorage') persistLocalState(state)
  })
  const ready = hydratePersistence(store).then(importLocalTodayCollapses)
  void ready.then(() => warmReferenceCaches(get(store)))

  async function importLocalTodayCollapses() {
    const migrationKey = 'balance.todayTaskCollapsesImported'
    if (!persistenceReady || localStorage.getItem(migrationKey)) return
    const legacyIds = loadCollapsedIds()
    if (!legacyIds.size) return

    commitEntities('import_today_task_collapses', {}, (state) => {
      const known = new Set(state.todayTaskCollapses.map(({ id }) => id))
      const imported: AppState['todayTaskCollapses'] = []
      function visit(items: PlanItem[]) {
        for (const { id, children } of items) {
          if (legacyIds.has(id) && !known.has(id)) {
            known.add(id)
            imported.push({ id })
          }
          visit(children)
        }
      }
      for (const plan of state.plans) visit(plan.items)
      return imported.length ? { ...state, todayTaskCollapses: [...state.todayTaskCollapses, ...imported] } : state
    }, { undoable: false })

    try {
      await flushOperations()
      localStorage.setItem(migrationKey, '1')
    } catch (error) {
      console.error('Could not finish importing Today task collapse state', error)
    }
  }

  async function waitForLocalMutationQuietPeriod(): Promise<void> {
    let observedRevision = localMutationRevision
    while (true) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, PERSIST_DEBOUNCE_MS))
      if (observedRevision === localMutationRevision) return
      observedRevision = localMutationRevision
    }
  }

  async function reloadFromBackendWhenStable(): Promise<void> {
    let waitForQuiet = false

    while (true) {
      if (waitForQuiet) await waitForLocalMutationQuietPeriod()
      await waitForNativeHistory()
      await flushOperations()

      const mutationRevisionBeforeRead = localMutationRevision
      const requestRevisionBeforeRead = backendReloadRequestRevision
      const known = nativeFingerprints
      const knownScalars = nativeScalars
      const knownRevisionBeforeRead = knownNativeRevision
      const response = await readNativeState(known, knownRevisionBeforeRead)
      const mutationChanged = mutationRevisionBeforeRead !== localMutationRevision

      // Every change in the database is already in the store, typically
      // because the only writes since the last read were this store's own.
      if (response && 'current' in response) {
        if (import.meta.env.VITE_BALANCE_VERIFY_NATIVE_READS === '1' && !mutationChanged) {
          void verifyCurrentRead(() => get(store), localMutationRevision)
            .catch((error) => console.error('Could not verify an incremental workspace read', error))
        }
        if (requestRevisionBeforeRead === backendReloadRequestRevision) return
        continue
      }

      // Nothing was persisted since the store was loaded, so edits made during
      // the read are still newer than it.
      if (response && 'changes' in response && hasNoRecordChanges(response.changes) &&
        knownScalars !== null && scalarSignature(response.changes.values) === knownScalars &&
        requestRevisionBeforeRead === backendReloadRequestRevision) return

      if (mutationChanged || requestRevisionBeforeRead !== backendReloadRequestRevision) {
        // The backend result predates an edit or a newer refresh request. Never
        // replace the live workspace with it. A quiet period prevents a slow
        // mobile database from being reread after every keystroke.
        waitForQuiet = mutationChanged
        continue
      }

      const snapshot = await normalizeNativeState(response, get(store), known)
      // Normalization yields to input. A save, undo, or newer refresh during
      // those slices makes this snapshot stale just like an edit during IPC.
      const changedWhileNormalizing = mutationRevisionBeforeRead !== localMutationRevision
      if (changedWhileNormalizing || requestRevisionBeforeRead !== backendReloadRequestRevision) {
        waitForQuiet = changedWhileNormalizing
        continue
      }
      // A rejected operation clears the fingerprints so its optimistic edit
      // cannot survive as an unchanged record. Reread everything after one.
      if (snapshot === 'reread' || nativeFingerprints !== known) {
        nativeFingerprints = null
        waitForQuiet = false
        continue
      }
      if (!snapshot) return
      // Day navigation is local and does not advance the persisted mutation
      // revision. Read it again after yielding so a refresh cannot move it back.
      const parsed = { ...snapshot.state, activePlanDate: get(store).activePlanDate }
      redoAvailableState.set(snapshot.canRedo)

      lastOperationMergeKey = null
      nativeFingerprints = snapshot.fingerprints
      nativeScalars = snapshot.scalars
      knownNativeRevision = snapshot.revision
      if (import.meta.env.VITE_BALANCE_VERIFY_NATIVE_READS === '1' && response && 'changes' in response) {
        void verifyIncrementalRead(snapshot).catch((error) => console.error('Could not verify an incremental workspace read', error))
      }
      store.update((current) => {
        // Focus/resume can refresh an unchanged database. Keep the validated
        // history snapshots and their shared collection references in that case;
        // throwing them away makes the next undo reload the entire workspace.
        // The history revision stays put too: bumping it would make every
        // editor and form on screen re-apply content that did not change.
        const keys = ['preferences', 'plans', 'templates', ...ENTITY_COLLECTIONS] as const
        const unchanged = current.deviceId === parsed.deviceId &&
          current.localSequence === parsed.localSequence &&
          keys.every((key) => sameStoredValue(current[key], parsed[key]))
        if (!unchanged) {
          undoStack = []
          redoStack = []
          return { ...parsed, historyRevision: current.historyRevision + 1 }
        }
        if (sameStoredValue(current.operations, parsed.operations) && current.activePlanDate === parsed.activePlanDate) return current
        return { ...current, operations: parsed.operations, activePlanDate: parsed.activePlanDate }
      })
      plannerStore.migrateProjectSelections()
      return
    }
  }

  function requestStableBackendReload(): Promise<void> {
    backendReloadRequestRevision += 1
    if (!backendReloadPromise) {
      backendReloadPromise = reloadFromBackendWhenStable().finally(() => {
        backendReloadPromise = null
      })
    }
    return backendReloadPromise
  }

  // New feature actions that only change entity collections use this stable
  // storage operation; their human action name never selects a native handler.
  function commitEntities(action: string, payload: unknown, mutate: Mutator, options: CommitOptions = {}): void {
    const data = payload && typeof payload === 'object' ? payload : { value: payload }
    const metadata = { ...data, action: 'action' in data && typeof data.action === 'string' ? data.action : action }
    commit(action, metadata, (state) => {
      const next = mutate(state)
      if (state.plans !== next.plans || state.templates !== next.templates || state.preferences !== next.preferences || state.activePlanDate !== next.activePlanDate) {
        throw new Error('Entity actions must not mutate relational planner state or preferences')
      }
      return next
    }, { ...options, entityOnly: true })
  }

  // Today's task actions for a tree under one fixed top-level task: a project's
  // name or an idea. That task can be edited and checked but not moved, removed
  // or joined by another, so anything put beside it becomes its first child.
  function rootedTaskActions(kind: 'project' | 'idea', tree: RootedTree) {
    const idKey = `${kind}Id`
    const currentRoot = (rootId: Id) => tree.root(get(store), rootId)
    const edit = (action: string, rootId: Id, payload: object, update: (items: PlanItem[]) => PlanItem[], options?: CommitOptions) =>
      commitEntities(action, { [idKey]: rootId, ...payload }, (state) => tree.editChildren(state, rootId, update), options)

    const actions = {
      patchPlanItem(rootId: Id, itemId: Id, patch: Partial<Omit<PlanItem, 'id' | 'children'>>, options: TextChangeOptions = {}) {
        const isTextPatch = 'text' in patch || 'html' in patch
        const mergeOptions =
          options.mergeKey && options.mergeHistory !== false
            ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
            : isTextPatch && options.mergeHistory !== false
              ? { mergeKey: `${kind}-task-text:${rootId}:${itemId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
              : {}
        commitEntities(`patch_${kind}_task`, { [idKey]: rootId, itemId, patch }, (state) =>
          itemId === rootId ? tree.patchRoot(state, rootId, patch) : tree.editChildren(state, rootId, (children) => {
            const items = updatePlanItem(children, itemId, (item) => applyPatch(item, patch))
            return patch.done ? completeTasks(items, [itemId]) : items
          }), mergeOptions)
      },

      patchPlanItems(rootId: Id, patches: ItemPatch<Omit<PlanItem, 'id' | 'children' | 'done'>>[], options: TextChangeOptions = {}) {
        const ids = patches.map(({ itemId }) => itemId)
        edit(`patch_${kind}_tasks`, rootId, { itemIds: ids }, (items) => patches.reduce((current, { itemId, patch }) =>
          updatePlanItem(current, itemId, (item) => applyPatch(item, patch)), items), multiItemMergeOptions(ids, options))
      },

      patchPlanItemsDone(rootId: Id, itemIds: Id[], done: boolean) {
        if (itemIds.length === 0) return
        commitEntities(`patch_${kind}_tasks_done`, { [idKey]: rootId, itemIds, done }, (state) => {
          const next = tree.editChildren(state, rootId, (children) => {
            const items = itemIds.reduce((current, itemId) => updatePlanItem(current, itemId, (item) => applyPatch(item, { done })), children)
            return done ? completeTasks(items, itemIds) : items
          })
          return itemIds.includes(rootId) ? tree.patchRoot(next, rootId, { done }) : next
        })
      },

      splitPlanItem(
        rootId: Id,
        itemId: Id,
        before: Partial<Omit<PlanItem, 'id' | 'children'>>,
        after: { html: string; text: string },
        preserveChildren = false,
      ) {
        const emptyItem = !(before.text ?? '').trim() && !after.text.trim()
        const placement = emptyItem ? 'after' : splitPlacementForBeforeText(before)
        const patch = placement === 'before' ? after : before
        const inserted = placement === 'before' ? before : after
        const newItem = { ...createPlanItem(inserted.text ?? ''), html: inserted.html ?? '' }
        commitEntities(`split_${kind}_task`, { [idKey]: rootId, itemId, newItem }, (state) => {
          if (itemId === rootId) return tree.editChildren(tree.patchRoot(state, rootId, patch), rootId, (items) => [newItem, ...items])
          const moveChildren = !preserveChildren && shouldMoveChildrenToSplitItem(before, after)
          return tree.editChildren(state, rootId, (items) => splitPlanItem(items, itemId, patch, newItem, placement, moveChildren))
        })
        return newItem.id
      },

      addRootPlanItem(rootId: Id) {
        const item = createPlanItem()
        edit(`add_${kind}_task`, rootId, { item }, (items) => [...items, item])
        return item.id
      },

      deletePlanItem(rootId: Id, itemId: Id) {
        actions.deletePlanItems(rootId, [itemId])
      },

      deletePlanItemPreservingChildren(rootId: Id, itemId: Id) {
        if (itemId === rootId) return
        edit(`delete_${kind}_task_preserving_children`, rootId, { itemId }, (items) =>
          completeParentsAfterPlanItemRemoval(items, deletePlanItemPreservingChildren(items, itemId), [itemId], []))
      },

      backspacePlanItemAtStart(rootId: Id, itemId: Id): { focusItemId: Id; focusOffset: number } | null {
        if (deferHistoryAction(() => actions.backspacePlanItemAtStart(rootId, itemId))) return null
        const current = currentRoot(rootId)
        if (!current || itemId === rootId) return null
        const result = backspacePlanItemAtStartInTree([current], itemId)
        const root = result?.items[0]
        if (!result || root?.id !== rootId) return null
        const removedId = result.operation.action === 'delete_previous' ? result.operation.previousId : itemId
        commitEntities(`backspace_${kind}_task`, { [idKey]: rootId, itemId }, (state) => {
          const renamed = root.text === current.text && root.html === current.html
            ? state : tree.patchRoot(state, rootId, { text: root.text, html: root.html })
          return tree.editChildren(renamed, rootId, () => completeParentsAfterPlanItemRemoval(current.children, root.children, [removedId], []))
        })
        return { focusItemId: result.focusItemId, focusOffset: result.focusOffset }
      },

      copyPlanItems(rootId: Id, itemIds: Id[]) {
        const root = currentRoot(rootId)
        return root ? copyPlanItemsFromTree([root], itemIds) : []
      },

      cutPlanItems(rootId: Id, itemIds: Id[]) {
        const copied = actions.copyPlanItems(rootId, itemIds.filter((id) => id !== rootId))
        actions.deletePlanItems(rootId, copied.map(({ id }) => id))
        return copied
      },

      deletePlanItems(rootId: Id, itemIds: Id[]) {
        const ids = actions.copyPlanItems(rootId, itemIds.filter((id) => id !== rootId)).map(({ id }) => id)
        if (ids.length === 0) return []
        edit(`delete_${kind}_tasks`, rootId, { itemIds: ids }, (items) =>
          completeParentsAfterPlanItemRemoval(items, deletePlanItems(items, ids), ids, []))
        return ids
      },

      pastePlanItems(rootId: Id, itemsToPaste: PlanItem[], targetId: Id | null, placement: MovePlacement | 'replace') {
        if (itemsToPaste.length === 0) return []
        const pasted = clonePlanItemsForPaste(itemsToPaste)
        edit(`paste_${kind}_tasks`, rootId, { targetId, placement, itemIds: pasted.map(({ id }) => id) }, (items) =>
          targetId === rootId ? [...pasted, ...items] : pastePlanItemsIntoTree(items, pasted, targetId, placement))
        return pasted.map(({ id }) => id)
      },

      movePlanItem(rootId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) {
        actions.movePlanItems(rootId, [sourceId], targetId, placement)
      },

      movePlanItems(rootId: Id, sourceIds: Id[], targetId: Id, placement: MovePlacement) {
        if (sourceIds.length === 0 || sourceIds.includes(targetId) || sourceIds.includes(rootId)) return
        edit(`move_${kind}_tasks`, rootId, { sourceIds, targetId, placement }, (children) => {
          let items = children
          sourceIds.forEach((sourceId, index) => {
            if (index > 0) items = movePlanItem(items, sourceId, sourceIds[index - 1]!, 'after')
            else if (targetId !== rootId) items = movePlanItem(items, sourceId, targetId, placement)
            else if (placement === 'inside') items = movePlanItem([{ ...createPlanItem(), id: rootId, children: items }], sourceId, rootId, 'inside')[0]!.children
            else if (items[0] && items[0].id !== sourceId) items = movePlanItem(items, sourceId, items[0].id, 'before')
          })
          return items
        })
      },

      movePlanItemWithinLevel(rootId: Id, itemId: Id, direction: MoveDirection) {
        edit(`move_${kind}_task_within_level`, rootId, { itemId, direction }, (items) => movePlanItemWithinLevel(items, itemId, direction))
      },

      movePlanItemsWithinLevel(rootId: Id, itemIds: Id[], direction: MoveDirection) {
        edit(`move_${kind}_tasks_within_level`, rootId, { itemIds, direction }, (items) => movePlanItemsWithinLevel(items, itemIds, direction))
      },

      outdentPlanItem(rootId: Id, itemId: Id) {
        edit(`outdent_${kind}_task`, rootId, { itemId }, (items) => outdentPlanItemInTree(items, itemId))
      },

      indentPlanItems(rootId: Id, itemIds: Id[]) {
        edit(`indent_${kind}_tasks`, rootId, { itemIds }, (items) => indentPlanItemsInTree(items, itemIds))
      },

      outdentPlanItems(rootId: Id, itemIds: Id[]) {
        edit(`outdent_${kind}_tasks`, rootId, { itemIds }, (items) => outdentPlanItemsInTree(items, itemIds))
      },
    }
    return actions
  }

  let imageMoveEdits: { type: string; payload: unknown; mutate: Mutator }[] | null = null
  function commit(type: string, payload: unknown, mutate: Mutator, options: CommitOptions = {}): void {
    if (imageMoveEdits) { imageMoveEdits.push({ type: options.entityOnly ? 'apply_entity_changes' : type, payload, mutate }); return }
    if (deferredHistoryCommits) {
      deferredHistoryCommits.push(() => commit(type, payload, mutate, options))
      return
    }
    let operationToPersist: Operation | null = null

    store.update((state) => {
      let next = mutate(state)
      if (next === state) return state
      next = reconcileUneditedPlanItems(state, next)
      next = reconcileTaskNotifications(state, next)
      next = reconcileVoiceClips(state, next)
      next = reconcileAudio(next)
      // Persist the bytes and their first reference in the same operation. A
      // checkpoint can never observe a half-finished image insertion.
      const nextImageIds = pendingImages.size || next.images.length
        ? imageReferences(next)
        : EMPTY_IMAGE_REFERENCES
      for (const [id, asset] of pendingImages) {
        if (!nextImageIds.has(id)) continue
        if (!next.images.some((image) => image.id === id)) next = { ...next, images: [...next.images, asset] }
        pendingImages.delete(id)
      }

      const now = Date.now()
      const timestamp = nowISO()
      const lastOperation = state.operations.at(-1)
      const canMergeOperation =
        Boolean(options.mergeKey) &&
        lastOperationMergeKey === options.mergeKey &&
        lastOperation !== undefined &&
        // Native persistence can commit before its IPC acknowledgement returns.
        // Once flush removes an operation from the pending map, its ID/payload
        // is immutable, even while that native call is still in flight.
        (persistenceTarget === 'localStorage' || pendingOperations.has(lastOperation.id)) &&
        now - lastOperationMergeUpdatedAt <= (options.mergeWindowMs ?? 0)
      const lastHistory = undoStack.at(-1)
      const canMergeHistory = Boolean(options.mergeKey) && lastHistory &&
        lastHistory.mergeKey === options.mergeKey && lastHistory.operationId === lastOperation?.id &&
        now - lastHistory.updatedAt <= (options.mergeWindowMs ?? 0)
      const sequence = canMergeOperation ? lastOperation.sequence : state.localSequence + 1
      let entityChanges = composeEntityChanges(
        canMergeOperation ? operationEntityChanges(lastOperation) : null,
        entityChangesBetween(state, next),
      )
      // Native checkpoint collection can outlive the frontend's cached asset
      // list. Every newly live id carries its bytes atomically, even if those
      // bytes were already present in a stale frontend cache.
      const previousImageIds = nextImageIds.size ? imageReferences(state) : EMPTY_IMAGE_REFERENCES
      for (const id of nextImageIds) {
        if (previousImageIds.has(id)) continue
        const asset = next.images.find((image) => image.id === id)
        if (!asset || entityChanges?.upserts.some((upsert) => upsert.collection === 'images' && upsert.key === id)) continue
        entityChanges ??= { version: 2, upserts: [], deletes: [] }
        entityChanges.upserts.push({ collection: 'images', key: id, position: next.images.indexOf(asset), value: asset, patches: [] })
      }
      // Persist calendar context with every relational target; the frontend
      // may still be editing a day ID replaced by an older offline client.
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        payload = { ...payload }
        for (const [field, dateField] of [['planId', 'planDate'], ['sourcePlanId', 'sourcePlanDate'], ['targetPlanId', 'targetPlanDate']]) {
          const id = (payload as Record<string, unknown>)[field]
          const plan = state.plans.find((candidate) => candidate.id === id)
          if (plan) (payload as Record<string, unknown>)[dateField] = plan.date
        }
      }
      let operationPayload = entityChanges
        ? {
            ...(payload && typeof payload === 'object' ? payload : { value: payload }),
            entityChanges,
          }
        : payload
      // Native history records every local operation unless told not to.
      if (options.undoable === false && operationPayload && typeof operationPayload === 'object' && !Array.isArray(operationPayload)) {
        operationPayload = { ...operationPayload, undoable: false }
      }
      const operation: Operation = canMergeOperation
        ? { ...lastOperation, timestamp, payload: operationPayload }
        : {
            id: `op_${state.deviceId}_${sequence}`,
            deviceId: state.deviceId,
            sequence,
            type: options.entityOnly ? 'apply_entity_changes' : type,
            timestamp,
            payload: operationPayload,
          }

      // History grouping outlives a persistence flush; operation IDs do not.
      const historyGroup = canMergeHistory ? lastHistory.historyGroup : operation.id
      if (options.mergeKey && options.undoable !== false) {
        operation.payload = { ...(operation.payload as Record<string, unknown>), historyGroup }
      }

      const committed = {
        ...next,
        localSequence: sequence,
        operations: canMergeOperation ? [...next.operations.slice(0, -1), operation] : [...next.operations, operation],
      }
      operationToPersist = operation
      lastOperationMergeKey = options.mergeKey ?? null
      lastOperationMergeUpdatedAt = now

      if (options.undoable !== false) {
        recordHistory(state, committed, operation.id, type, options, historyGroup, now)
      } else if (isTauri() && changesNativeHistoryContent(state, next)) {
        // The cached snapshots predate this change, so native undo and redo
        // return the database's state instead of restoring one of them.
        undoStack = []
        redoStack = []
      }

      return committed
    })

    if (operationToPersist) queueOperationPersistence(operationToPersist)
  }

  async function addTaskLikeSiri(
    text: string,
    requestId: string,
    date: string,
    insert: (items: PlanItem[], text: string) => SiriReminderInsertion,
    rollCompletedDay = true,
  ): Promise<boolean> {
    if (!text.trim() || !requestId) return false
    await ready
    if (get(databaseLoadError)) throw new Error(get(databaseLoadError))
    if (isTauri()) {
      await flushOperations()
      if (await invoke<boolean>('has_processed_siri_request', { requestId })) return false
    }

    await waitForNativeHistory()
    const current = get(store)
    const currentPlan = current.plans.find((plan) => plan.date === date)
    const targetDate = !rollCompletedDay || (currentPlan && hasIncompletePlanItems(currentPlan.items))
      ? date
      : shiftCalendarDateISO(date, 1)
    const existingPlan = current.plans.find((plan) => plan.date === targetDate)
    const insertion = insert(existingPlan?.items ?? [], text)
    const createdPlan: DailyPlan | null = existingPlan
      ? null
      : {
          id: createId('plan'),
          date: targetDate,
          title: formatPlanTitle(targetDate),
          dailyReminder: DEFAULT_DAILY_REMINDER,
          generatedFromTemplateId: null,
          createdAt: nowISO(),
          items: insertion.items,
        }
    let added = false
    commit('add_plan_item_from_siri', {
      date: targetDate,
      requestId,
      createdPlan,
      item: insertion.item,
      heading: insertion.heading,
      headingId: insertion.headingId,
      parentId: insertion.parentId,
      position: insertion.position,
      reactivatedItemIds: insertion.reactivatedItemIds,
    }, (state) => {
      const alreadyAdded = state.operations.some((operation) => {
        if (operation.type !== 'add_plan_item_from_siri' || !operation.payload || typeof operation.payload !== 'object') {
          return false
        }
        return (operation.payload as Record<string, unknown>).requestId === requestId
      })
      if (alreadyAdded) return state

      added = true
      const targetPlan = state.plans.find((plan) => plan.date === targetDate)
      if (targetPlan) {
        return updatePlan(
          { ...state, activePlanDate: targetDate },
          targetPlan.id,
          (plan) => ({ ...plan, items: insertion.items }),
        )
      }

      if (!createdPlan) return state
      return {
        ...state,
        activePlanDate: targetDate,
        plans: [...state.plans, createdPlan].sort((a, b) => b.date.localeCompare(a.date)),
      }
    })
    if (added && isTauri()) {
      await flushOperations()
      if (backendReloadPromise) await backendReloadPromise
      // Native rejection reconciles the optimistic insertion. Report whether
      // this particular item survived, so a replay cannot navigate the UI.
      return get(store).plans.some((plan) => Boolean(findPlanItem(plan.items, insertion.item.id)))
    }
    return added
  }

  // Item edits from the Notes editor, shared by notes and Projects > History.
  function patchDocumentItem(collection: NoteDocumentCollection, noteId: Id, itemId: Id, patch: Partial<NoteItem>, options: TextChangeOptions) {
    const prefix = NOTE_DOCUMENT_ACTIONS[collection]
    const isTextPatch = 'text' in patch || 'html' in patch
    const mergeOptions =
      options.mergeKey && options.mergeHistory !== false
        ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
        : isTextPatch && options.mergeHistory !== false
          ? { mergeKey: `${prefix}-item-text:${noteId}:${itemId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
          : {}
    commitEntities(`patch_${prefix}_item`, { noteId, itemId, patch }, (state) =>
      updateNoteDocument(state, collection, noteId, (note) => {
        let items = updatePlanItem(note.items, itemId, (item) => applyPatch(item, patch)) as NoteItem[]
        if ('kind' in patch || 'done' in patch) items = reconcileNoteChecklistItems(items)
        return items === note.items ? note : { ...note, updatedAt: nowISO(), items }
      }), mergeOptions)
  }

  function patchDocumentItemsDone(collection: NoteDocumentCollection, noteId: Id, itemIds: Id[], done: boolean) {
    if (itemIds.length === 0) return
    commitEntities(`patch_${NOTE_DOCUMENT_ACTIONS[collection]}_items_done`, { noteId, itemIds, done }, (state) =>
      updateNoteDocument(state, collection, noteId, (note) => {
        const items = patchNoteChecklistItemsDone(note.items, itemIds, done)
        return items === note.items ? note : { ...note, updatedAt: nowISO(), items }
      }),
    )
  }

  function replaceDocumentItems(collection: NoteDocumentCollection, noteId: Id, items: NoteItem[], summary: string, options: TextChangeOptions) {
    const mergeOptions = options.mergeKey
      ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
      : {}
    commitEntities(`replace_${NOTE_DOCUMENT_ACTIONS[collection]}_items`, { noteId, summary }, (state) =>
      updateNoteDocument(state, collection, noteId, (note) => {
        const next = reconcileNoteChecklistItems(items)
        return noteItemsEqual(next, note.items) ? note : { ...note, updatedAt: nowISO(), items: next }
      }), mergeOptions)
  }

  return {
    subscribe: store.subscribe,
    moveImage(edit: () => void) {
      imageMoveEdits = []
      let edits: NonNullable<typeof imageMoveEdits>
      try { edit(); edits = imageMoveEdits } finally { imageMoveEdits = null }
      if (!edits.length) return
      commit('move_image', { operations: edits.map(({ type, payload }) => ({ type, payload })) },
        (state) => edits.reduce((next, operation) => operation.mutate(next), state))
    },
    stageImage(asset: import('./types').ImageAsset) { pendingImages.set(asset.id, asset) },
    ready,

    setActivePlanDate(date: string) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return
      store.update((state) => state.activePlanDate === date ? state : { ...state, activePlanDate: date })
    },

    // Collapsing is normally left out of undo. Option+F's fold is one undo entry.
    setTodayTaskCollapses(changes: Iterable<readonly [Id, boolean]>, { undoable = false } = {}) {
      const requested = new Map(changes)
      commitEntities('set_today_task_collapses', {}, (state) => {
        const records = new Map(state.todayTaskCollapses.map(record => [record.id, record]))
        let changed = false
        for (const [id, collapsed] of requested) {
          const record = records.get(id)
          const wasCollapsed = record !== undefined && record.collapsed !== false
          if (collapsed === wasCollapsed) continue
          records.set(id, { ...record, id, collapsed })
          changed = true
        }
        return changed ? { ...state, todayTaskCollapses: [...records.values()] } : state
      }, { undoable })
    },

    patchPreferences(patch: Partial<ReplicatedPreferences>) {
      commit('patch_preferences', { patch }, (state) => {
        const preferences = normalizeReplicatedPreferences({ ...state.preferences, ...patch })
        return JSON.stringify(preferences) === JSON.stringify(state.preferences)
          ? state
          : { ...state, preferences }
      }, { undoable: false })
    },

    publishSituateRules(rules: { id: string }) {
      commitEntities('sync_situate_rules', {}, (state) => ({ ...state, situateRules: [rules] }), { undoable: false })
    },

    recordDayTheme(date: string, themeId: string): boolean {
      const key = dayThemePreferenceKey(date)
      const current = get(store)
      if ((current.preferences as unknown as Record<string, unknown>)[key] === themeId) return false
      commit('patch_preferences', { patch: { [key]: themeId } }, (state) => {
        const previousTheme = (state.preferences as unknown as Record<string, unknown>)[key]
        if (previousTheme === themeId) return state
        const preferences = { ...state.preferences, [key]: themeId }
        // A concrete theme changes no image references. Preserve references in
        // unknown preference fields without rescanning every historical day.
        if (imageReferences(previousTheme).size === 0 && imageReferences(themeId).size === 0) {
          imageReferenceCache.set(preferences, imageReferences(state.preferences))
        }
        return {
          ...state,
          // The date and concrete theme are generated internally, so avoid
          // renormalizing every historical day-theme key on this hot path.
          preferences,
        }
      }, { undoable: false })
      return true
    },

    generatePlan(templateId: Id, date: string, replaceRequested: boolean, quizAnswers: TemplateQuizAnswers = {}) {
      if (date < todayISO() && generatedPlanForDate(get(store).plans, date)) return
      if (deferHistoryAction(() => plannerStore.generatePlan(templateId, date, replaceRequested, quizAnswers))) return
      const current = get(store)
      // An emptied day keeps its record, so generating it replaces that record.
      const replaceExisting = replaceRequested || current.plans.some((plan) => plan.date === date && plan.items.length === 0)
      const template = current.templates.find((candidate) => candidate.id === templateId)
      if (!template) return
      const notifications: TaskNotification[] = []
      const generated = generatePlanFromTemplate(
        templateForGeneration(template, current.templateItemConditions, current.projects, date),
        date,
        dailyReminderForGeneratedPlan(current.plans, date),
        quizAnswers,
        current.listTemplates,
        current.templateListExpansions,
        notifications,
      )

      const previous = replaceExisting ? current.plans.find((plan) => plan.date === date) : undefined
      const previousIds = new Set(previous ? generatedItemMarkers(previous.items).map(({ id }) => id) : [])
      const preserved = previous ? preservedPlanItems(previous, current.uneditedPlanItems) : []
      const preservedIds = new Set(preserved.map(({ id }) => id))
      const replaceItems = previous?.items.filter(({ id }) => !preservedIds.has(id)) ?? []
      if (previous) {
        generated.id = previous.id
        generated.createdAt = previous.createdAt
      }
      // A kept row already covers its day. Fresh rows go above kept rows too.
      const keptProcessDates = new Set(preserved.map(processUncheckedTasksDate))
      const processRows = processUncheckedTasksItems(current.plans, date)
        .filter((item) => !keptProcessDates.has(processUncheckedTasksDate(item)))
      const visiblePlan = { ...generated, items: [...processRows, ...preserved, ...generated.items] }
      generated.items = [...processRows, ...generated.items]
      const freshMarkers = generatedItemMarkers(generated.items)
      const insertPositions = processRows.length > 0
        ? { insertPositions: Object.fromEntries(processRows.map(({ id }, position) => [id, position])) }
        : {}

      // Keep the legacy wire field empty; the selected day belongs to this device.
      commit('regenerate_plan', { templateId, date, replaceExisting, activePlanDate: '', generatedPlan: generated, replaceItems, requireUntouched: true, ...insertPositions }, (state) => {
        const plans = replaceExisting ? state.plans.filter((plan) => plan.date !== date) : state.plans
        return {
          ...state,
          activePlanDate: date,
          plans: [...plans, visiblePlan].sort((a, b) => b.date.localeCompare(a.date)),
          uneditedPlanItems: [...state.uneditedPlanItems.filter(({ id }) => !previousIds.has(id)), ...freshMarkers],
          taskNotifications: [...state.taskNotifications, ...notifications.map(record => ({ ...record, sourceId: generated.id }))],
        }
      })
    },

    patchPlanDailyReminder(planId: Id, dailyReminder: string) {
      commit(
        'patch_plan_daily_reminder',
        { planId, dailyReminder },
        (state) => updatePlan(state, planId, (plan) => applyPatch(plan, { dailyReminder })),
        { mergeKey: `plan-daily-reminder:${planId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    addRootPlanItem(planId: Id) {
      const item = createPlanItem()
      commit('add_plan_item', { planId, parentId: null, item }, (state) => updatePlan(state, planId, (plan) => ({
        ...plan,
        items: addPlanItem(plan.items, null, item),
      })))
    },

    // Logs an already-finished task at the end of a day, e.g. a completed review.
    addCompletedPlanItem(planId: Id, text: string) {
      const item: PlanItem = { ...createPlanItem(text), html: escapeHTML(text), done: true }
      commit('add_plan_item', { planId, parentId: null, item }, (state) => updatePlan(state, planId, (plan) => ({
        ...plan,
        items: addPlanItem(plan.items, null, item),
      })))
      return item.id
    },

    addPlanItemFromSiri(text: string, requestId: string, date = todayISO()): Promise<boolean> {
      return addTaskLikeSiri(text, requestId, date, insertSiriReminder)
    },

    // Keep quick-add on the viewed day, including empty and completed days.
    // Reuse Siri's placement and storage action without its heading or rollover.
    addQuickTask(text: string, date = todayISO()): Promise<boolean> {
      return addTaskLikeSiri(text, createId('quick-add'), date, insertQuickTask, false)
    },


    patchPlanItem(
      planId: Id,
      itemId: Id,
      patch: Partial<Omit<PlanItem, 'id' | 'children'>>,
      options: TextChangeOptions = {},
    ) {
      const isTextPatch = 'text' in patch || 'html' in patch
      const completedParentIds: Id[] = []
      const completedDescendantIds: Id[] = []
      const mergeOptions =
        options.mergeKey && options.mergeHistory !== false
          ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
          : isTextPatch && options.mergeHistory !== false
            ? { mergeKey: `plan-item-text:${planId}:${itemId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
            : {}
      commit('patch_plan_item', { planId, itemId, patch, completedParentIds, completedDescendantIds }, (state) => updatePlan(state, planId, (plan) => {
        let items = updatePlanItem(plan.items, itemId, (item) => applyPatch(item, patch))
        if (patch.done === true) {
          const completedDescendants = completePlanItemDescendants(items, [itemId])
          items = completedDescendants.items
          completedDescendantIds.push(...completedDescendants.completedDescendantIds)
          const completed = completePlanItemAncestors(items, [itemId])
          items = completed.items
          completedParentIds.push(...completed.completedParentIds)
        }
        return items === plan.items ? plan : { ...plan, items }
      }), mergeOptions)
    },

    // Patches several tasks as one undo entry, for their times. The batch reuses
    // the single-task primitive so older clients replay it unchanged.
    patchPlanItems(planId: Id, patches: ItemPatch<Omit<PlanItem, 'id' | 'children' | 'done'>>[], options: TextChangeOptions = {}) {
      if (patches.length === 1) {
        plannerStore.patchPlanItem(planId, patches[0].itemId, patches[0].patch, options)
        return
      }
      const plan = get(store).plans.find((candidate) => candidate.id === planId)
      if (!plan || patches.length === 0) return
      const operations = patches.map((patch) => ({ type: 'patch_plan_item', payload: { planId, planDate: plan.date, ...patch } }))
      commit('batch', { action: 'patch_plan_items', operations }, (state) => updatePlan(state, planId, (current) => {
        const items = patches.reduce((tree, { itemId, patch }) => updatePlanItem(tree, itemId, (item) => applyPatch(item, patch)), current.items)
        return items === current.items ? current : { ...current, items }
      }), multiItemMergeOptions(patches.map(({ itemId }) => itemId), options))
    },

    patchPlanItemsDone(planId: Id, itemIds: Id[], done: boolean) {
      if (itemIds.length === 0) return

      const completedParentIds: Id[] = []
      const completedDescendantIds: Id[] = []

      commit('patch_plan_items_done', { planId, itemIds, done, completedParentIds, completedDescendantIds }, (state) => updatePlan(state, planId, (plan) => {
        let items = setSelectedPlanItemsDone(plan.items, itemIds, done)

        if (done) {
          const completedDescendants = completePlanItemDescendants(items, itemIds)
          items = completedDescendants.items
          completedDescendantIds.push(...completedDescendants.completedDescendantIds)
          const completed = completePlanItemAncestors(items, itemIds)
          items = completed.items
          completedParentIds.push(...completed.completedParentIds)
        }

        return items === plan.items ? plan : { ...plan, items }
      }))
    },

    splitPlanItem(
      planId: Id,
      itemId: Id,
      before: Partial<Omit<PlanItem, 'id' | 'children'>>,
      after: { html: string; text: string },
      preserveChildren = false,
    ) {
      const emptyItem = !(before.text ?? '').trim() && !after.text.trim()
      let placement = emptyItem ? 'after' : splitPlacementForBeforeText(before)
      const patch = placement === 'before' ? after : before
      const inserted = placement === 'before' ? before : after
      const moveChildrenToNewItem = !preserveChildren && shouldMoveChildrenToSplitItem(before, after)

      const newItem = {
        ...createPlanItem(inserted.text ?? ''),
        html: inserted.html ?? '',
      }

      commit('split_plan_item', { planId, itemId, patch, newItem, placement, moveChildrenToNewItem }, (state) => updatePlan(state, planId, (plan) => {
        const items = splitPlanItem(plan.items, itemId, patch, newItem, placement, moveChildrenToNewItem)
        return items === plan.items ? plan : { ...plan, items }
      }))

      return newItem.id
    },

    deletePlanItem(planId: Id, itemId: Id) {
      const completedParentIds: Id[] = []
      commit('delete_plan_item', { planId, itemId, completedParentIds }, (state) => updatePlan(state, planId, (plan) => ({
        ...plan,
        items: completeParentsAfterPlanItemRemoval(
          plan.items,
          deletePlanItem(plan.items, itemId),
          [itemId],
          completedParentIds,
        ),
      })))
    },

    deletePlanItemPreservingChildren(planId: Id, itemId: Id) {
      const completedParentIds: Id[] = []
      commit('delete_plan_item_preserving_children', { planId, itemId, completedParentIds }, (state) =>
        updatePlan(state, planId, (plan) => ({
          ...plan,
          items: completeParentsAfterPlanItemRemoval(
            plan.items,
            deletePlanItemPreservingChildren(plan.items, itemId),
            [itemId],
            completedParentIds,
          ),
        })),
      )
    },

    backspacePlanItemAtStart(planId: Id, itemId: Id) {
      if (deferHistoryAction(() => plannerStore.backspacePlanItemAtStart(planId, itemId))) return null
      const plan = get(store).plans.find((candidate) => candidate.id === planId)
      if (!plan) return null

      const result = backspacePlanItemAtStartInTree(plan.items, itemId)
      if (!result) return null
      const completedParentIds: Id[] = []
      const removedItemId = result.operation.action === 'delete_previous' ? result.operation.previousId : itemId
      const items = completeParentsAfterPlanItemRemoval(plan.items, result.items, [removedItemId], completedParentIds)

      const payload = { planId, planDate: plan.date, itemId, ...result.operation, completedParentIds }
      const movedIds = result.operation.action === 'merge' ? childrenMovedBeforeMerge(plan.items, result.operation.previousId, itemId) : []
      commit(
        ...backspaceOperation('backspace_plan_item_at_start', payload, movedIds.map((sourceId) => ({
          type: 'move_plan_item', payload: { planId, planDate: plan.date, sourceId, targetId: itemId, placement: 'before' },
        }))),
        (state) =>
          updatePlan(state, planId, (candidate) =>
            candidate.id === plan.id ? { ...candidate, items } : candidate,
          ),
      )

      return {
        focusItemId: result.focusItemId,
        focusOffset: result.focusOffset,
      }
    },

    copyPlanItems(planId: Id, itemIds: Id[]) {
      const plan = get(store).plans.find((candidate) => candidate.id === planId)
      return plan ? copyPlanItemsFromTree(plan.items, itemIds) : []
    },

    cutPlanItems(planId: Id, itemIds: Id[]) {
      const plan = get(store).plans.find((candidate) => candidate.id === planId)
      const copiedItems = plan ? copyPlanItemsFromTree(plan.items, itemIds) : []
      if (copiedItems.length === 0) return []

      const selectedRootIds = copiedItems.map((item) => item.id)
      const completedParentIds: Id[] = []
      commit('delete_plan_items', { planId, itemIds: selectedRootIds, completedParentIds }, (state) => updatePlan(state, planId, (plan) => ({
        ...plan,
        items: completeParentsAfterPlanItemRemoval(
          plan.items,
          deletePlanItems(plan.items, selectedRootIds),
          selectedRootIds,
          completedParentIds,
        ),
      })))

      return copiedItems
    },

    deletePlanItems(planId: Id, itemIds: Id[]) {
      const plan = get(store).plans.find((candidate) => candidate.id === planId)
      const selectedRootIds = plan ? copyPlanItemsFromTree(plan.items, itemIds).map((item) => item.id) : []
      if (selectedRootIds.length === 0) return []

      const completedParentIds: Id[] = []
      commit('delete_plan_items', { planId, itemIds: selectedRootIds, completedParentIds }, (state) => updatePlan(state, planId, (plan) => ({
        ...plan,
        items: completeParentsAfterPlanItemRemoval(
          plan.items,
          deletePlanItems(plan.items, selectedRootIds),
          selectedRootIds,
          completedParentIds,
        ),
      })))

      return selectedRootIds
    },

    pastePlanItems(planId: Id, itemsToPaste: PlanItem[], targetId: Id | null, placement: 'before' | 'after' | 'inside' | 'replace') {
      if (itemsToPaste.length === 0) return []

      const pastedItems = clonePlanItemsForPaste(itemsToPaste)
      commit('paste_plan_items', { planId, targetId, placement, items: pastedItems }, (state) =>
        updatePlan(state, planId, (plan) => {
          const items = pastePlanItemsIntoTree(plan.items, pastedItems, targetId, placement)
          return items === plan.items ? plan : { ...plan, items }
        }),
      )

      return pastedItems.map((item) => item.id)
    },

    movePlanItem(planId: Id, sourceId: Id, targetId: Id, placement: 'before' | 'after' | 'inside') {
      commit('move_plan_item', { planId, sourceId, targetId, placement }, (state) => updatePlan(state, planId, (plan) => ({
        ...plan,
        items: movePlanItem(plan.items, sourceId, targetId, placement),
      })))
    },

    // Drops a selection as one block: the first item lands at the drop target
    // and each following item follows the one before it. The block is a batch
    // of existing move primitives so older clients replay it unchanged.
    movePlanItems(planId: Id, sourceIds: Id[], targetId: Id, placement: MovePlacement) {
      if (sourceIds.length === 0 || sourceIds.includes(targetId)) return
      if (sourceIds.length === 1) {
        plannerStore.movePlanItem(planId, sourceIds[0], targetId, placement)
        return
      }
      const plan = get(store).plans.find((candidate) => candidate.id === planId)
      if (!plan) return
      const moves = sourceIds.map((sourceId, index) => ({
        sourceId,
        targetId: index === 0 ? targetId : sourceIds[index - 1],
        placement: index === 0 ? placement : 'after' as MovePlacement,
      }))
      const operations = moves.map((move) => ({
        type: 'move_plan_item',
        payload: { planId, planDate: plan.date, ...move },
      }))
      commit('batch', { action: 'move_plan_items', operations }, (state) => updatePlan(state, planId, (current) => ({
        ...current,
        items: moves.reduce(
          (items, move) => movePlanItem(items, move.sourceId, move.targetId, move.placement),
          current.items,
        ),
      })))
    },

    // Keep this existing replicated primitive available for historical operation
    // compatibility even though the former UI that authored it has been removed.
    movePlanItemToPlan(
      sourcePlanId: Id,
      targetPlanId: Id,
      itemId: Id,
      targetId: Id | null,
      placement: 'before' | 'after' | 'inside',
    ) {
      if (sourcePlanId === targetPlanId) return
      if (deferHistoryAction(() => plannerStore.movePlanItemToPlan(sourcePlanId, targetPlanId, itemId, targetId, placement))) return

      const current = get(store)
      const sourcePlan = current.plans.find((plan) => plan.id === sourcePlanId)
      const targetPlan = current.plans.find((plan) => plan.id === targetPlanId)
      if (!sourcePlan || !targetPlan) return

      const item = findPlanItem(sourcePlan.items, itemId)
      if (!item) return
      if (targetId && !findPlanItem(targetPlan.items, targetId)) return

      commit(
        'move_plan_item_to_plan',
        { sourcePlanId, targetPlanId, itemId, targetId, placement, item },
        (state) => ({
          ...state,
          plans: state.plans.map((plan) => {
            if (plan.id === sourcePlanId) return { ...plan, items: deletePlanItem(plan.items, itemId) }
            if (plan.id === targetPlanId) {
              return { ...plan, items: pastePlanItemsIntoTree(plan.items, [item], targetId, placement) }
            }
            return plan
          }),
        }),
      )
    },

    movePlanItemWithinLevel(planId: Id, itemId: Id, direction: 'up' | 'down') {
      commit('move_plan_item_within_level', { planId, itemId, direction }, (state) => updatePlan(state, planId, (plan) => ({
        ...plan,
        items: movePlanItemWithinLevel(plan.items, itemId, direction),
      })))
    },

    movePlanItemsWithinLevel(planId: Id, itemIds: Id[], direction: 'up' | 'down') {
      if (itemIds.length === 0) return

      commit('move_plan_items_within_level', { planId, itemIds, direction }, (state) =>
        updatePlan(state, planId, (plan) => {
          const items = movePlanItemsWithinLevel(plan.items, itemIds, direction)
          return items === plan.items ? plan : { ...plan, items }
        }),
      )
    },

    outdentPlanItem(planId: Id, itemId: Id) {
      commit('outdent_plan_item', { planId, itemId }, (state) => updatePlan(state, planId, (plan) => {
        const items = outdentPlanItemInTree(plan.items, itemId)
        return items === plan.items ? plan : { ...plan, items }
      }))
    },

    indentPlanItems(planId: Id, itemIds: Id[]) {
      if (itemIds.length === 0) return

      commit('indent_plan_items', { planId, itemIds }, (state) =>
        updatePlan(state, planId, (plan) => {
          const items = indentPlanItemsInTree(plan.items, itemIds)
          return items === plan.items ? plan : { ...plan, items }
        }),
      )
    },

    outdentPlanItems(planId: Id, itemIds: Id[]) {
      if (itemIds.length === 0) return

      commit('outdent_plan_items', { planId, itemIds }, (state) =>
        updatePlan(state, planId, (plan) => {
          const items = outdentPlanItemsInTree(plan.items, itemIds)
          return items === plan.items ? plan : { ...plan, items }
        }),
      )
    },

    renameTemplate(templateId: Id, name: string) {
      commit(
        'rename_template',
        { templateId, name },
        (state) => ({
          ...state,
          templates: state.templates.map((template) =>
            template.id === templateId ? { ...template, name, updatedAt: nowISO() } : template,
          ),
        }),
        { mergeKey: `day-template-name:${templateId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    addTemplate() {
      const template = createDailyTemplate()
      commit('add_template', { template }, (state) => ({
        ...state,
        templates: [...state.templates, template],
      }))
      return template.id
    },

    setDayTemplateArchived(templateId: Id, archived: boolean) {
      commitEntities(archived ? 'archive_day_template' : 'unarchive_day_template', { templateId }, (state) => {
        if (state.dayTemplateArchives.some(({ id }) => id === templateId) === archived) return state
        return {
          ...state,
          dayTemplateArchives: archived
            ? [...state.dayTemplateArchives, { id: templateId, archivedAt: nowISO() }]
            : state.dayTemplateArchives.filter(({ id }) => id !== templateId),
        }
      })
    },

    // Leaves any archive record behind, so undo brings the template back archived.
    deleteTemplate(templateId: Id) {
      commit('delete_template', { templateId }, (state) => {
        if (state.templates.length <= 1 || !state.templates.some((template) => template.id === templateId)) {
          return state
        }
        return {
          ...state,
          templates: state.templates.filter((template) => template.id !== templateId),
        }
      })
    },

    moveTemplate(sourceId: Id, targetId: Id, placement: 'before' | 'after') {
      if (sourceId === targetId) return

      commit('move_template', { sourceId, targetId, placement }, (state) => {
        const templates = moveById(state.templates, sourceId, targetId, placement)
        return templates === state.templates ? state : { ...state, templates }
      })
    },

    addRootTemplateItem(templateId: Id) {
      const item = createTemplateItem()
      commit('add_template_item', { templateId, parentId: null, item }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: addTemplateItem(template.items, null, item),
        })),
      )
    },

    addTemplateChild(templateId: Id, parentId: Id) {
      const item = createTemplateItem()
      commit('add_template_item', { templateId, parentId, item }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: addTemplateItem(template.items, parentId, item),
        })),
      )
    },

    // Keep choices for removed options so undoing deletion restores them.
    setTemplateListExpansion(optionId: Id, listTemplateId: Id, enabled: boolean) {
      commitEntities('set_template_list_expansion', { optionId, listTemplateId, enabled }, (state) => {
        const existing = state.templateListExpansions.find(({ id }) => id === optionId)
        const ids = existing?.listTemplateIds ?? []
        if (ids.includes(listTemplateId) === enabled) return state
        const listTemplateIds = enabled ? [...ids, listTemplateId] : ids.filter((id) => id !== listTemplateId)
        return { ...state, templateListExpansions: existing
          ? state.templateListExpansions.map((record) => record.id === optionId ? { ...record, listTemplateIds } : record)
          : [...state.templateListExpansions, { id: optionId, listTemplateIds }] }
      })
    },

    // Day and list template rows alike. A null question removes it. Keep
    // deleted-row records for undo.
    setTemplateItemQuestion(itemId: Id, question: string | null) {
      commitEntities(
        'set_template_item_question',
        { itemId },
        (state) => {
          const existing = state.templateQuestions.find(({ id }) => id === itemId)
          if (question === null) {
            return existing ? { ...state, templateQuestions: state.templateQuestions.filter(({ id }) => id !== itemId) } : state
          }
          if (existing?.question === question) return state
          return {
            ...state,
            templateQuestions: existing
              ? state.templateQuestions.map((record) => (record.id === itemId ? { ...record, question } : record))
              : [...state.templateQuestions, { id: itemId, question }],
          }
        },
        { mergeKey: `template-question:${itemId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    // The record goes away once the row has no conditions left.
    setTemplateItemNoActiveProject(itemId: Id, enabled: boolean) {
      commitEntities('set_template_item_no_active_project', { itemId, enabled }, (state) => {
        const existing = state.templateItemConditions.find(({ id }) => id === itemId)
        if (Boolean(existing?.noActiveProject) === enabled) return state
        const { noActiveProject: _noActiveProject, ...rest } = existing ?? { id: itemId }
        const record: TemplateItemCondition = enabled ? { ...rest, noActiveProject: true } : rest
        const others = state.templateItemConditions.filter(({ id }) => id !== itemId)
        return {
          ...state,
          templateItemConditions: Object.keys(record).length === 1
            ? others
            : existing
              ? state.templateItemConditions.map((candidate) => (candidate.id === itemId ? record : candidate))
              : [...state.templateItemConditions, record],
        }
      })
    },

    patchTemplateItem(templateId: Id, itemId: Id, patch: Partial<TemplateItem>, options: TextChangeOptions = {}) {
      const mergeOptions =
        options.mergeKey && options.mergeHistory !== false
          ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
          : {}
      commit('patch_template_item', { templateId, itemId, patch }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = updateTemplateItem(template.items, itemId, (item) => applyPatch(item, patch))
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
        mergeOptions,
      )
    },

    // Patches several rows as one undo entry, like patchPlanItems.
    patchTemplateItems(templateId: Id, patches: ItemPatch<TemplateItem>[], options: TextChangeOptions = {}) {
      if (patches.length === 1) {
        plannerStore.patchTemplateItem(templateId, patches[0].itemId, patches[0].patch, options)
        return
      }
      if (patches.length === 0) return
      const operations = patches.map((patch) => ({ type: 'patch_template_item', payload: { templateId, ...patch } }))
      commit('batch', { action: 'patch_template_items', operations }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = patches.reduce((tree, { itemId, patch }) => updateTemplateItem(tree, itemId, (item) => applyPatch(item, patch)), template.items)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
        multiItemMergeOptions(patches.map(({ itemId }) => itemId), options),
      )
    },

    splitTemplateItem(
      templateId: Id,
      itemId: Id,
      optionId: Id,
      before: Partial<TemplateOption>,
      after: { html: string; text: string },
    ) {
      const template = get(store).templates.find((candidate) => candidate.id === templateId)
      const probability = findTemplateOption(template?.items ?? [], optionId)?.probability ?? 100
      const placement = splitPlacementForBeforeText(before)
      const patch = placement === 'before' ? after : before
      const inserted = placement === 'before' ? before : after
      const insertedProbability = (inserted.text ?? '') === '' ? 100 : probability
      const newItem = {
        ...createTemplateItem(inserted.text ?? ''),
        options: [
          {
            ...createTemplateOption(inserted.text ?? '', insertedProbability),
            html: inserted.html ?? '',
          },
        ],
      }

      commit('split_template_item', { templateId, itemId, optionId, patch, newItem, placement }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = splitTemplateItem(template.items, itemId, optionId, patch, newItem, placement)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )

      return newItem.options[0].id
    },

    backspaceTemplateOptionAtStart(templateId: Id, itemId: Id, optionId: Id) {
      if (deferHistoryAction(() => plannerStore.backspaceTemplateOptionAtStart(templateId, itemId, optionId))) return null
      const template = get(store).templates.find((candidate) => candidate.id === templateId)
      if (!template) return null

      const result = backspaceTemplateOptionAtStartInTree(template.items, itemId, optionId)
      if (!result) return null

      const movedIds = result.operation.action === 'merge' ? childrenMovedBeforeMerge(template.items, result.operation.previousItemId, itemId) : []
      commit(
        ...backspaceOperation('backspace_template_option_at_start', { templateId, itemId, optionId, ...result.operation }, movedIds.map((sourceId) => ({
          type: 'move_template_item', payload: { templateId, sourceId, targetId: itemId, placement: 'before' },
        }))),
        (state) =>
          updateTemplate(state, templateId, (candidate) =>
            candidate.id === template.id
              ? { ...candidate, updatedAt: nowISO(), items: result.items }
              : candidate,
          ),
      )

      return { focusOptionId: result.focusOptionId, focusOffset: result.focusOffset }
    },

    deleteTemplateItem(templateId: Id, itemId: Id) {
      commit('delete_template_item', { templateId, itemId }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: deleteTemplateItem(template.items, itemId),
        })),
      )
    },

    deleteTemplateItemPreservingChildren(templateId: Id, itemId: Id) {
      commit('delete_template_item_preserving_children', { templateId, itemId }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: deleteTemplateItemPreservingChildren(template.items, itemId),
        })),
      )
    },

    copyTemplateItems(templateId: Id, itemIds: Id[]) {
      const template = get(store).templates.find((candidate) => candidate.id === templateId)
      return template ? copyTemplateItemsFromTree(template.items, itemIds) : []
    },

    cutTemplateItems(templateId: Id, itemIds: Id[]) {
      const template = get(store).templates.find((candidate) => candidate.id === templateId)
      const copiedItems = template ? copyTemplateItemsFromTree(template.items, itemIds) : []
      if (copiedItems.length === 0) return []

      const rootIds = copiedItems.map((item) => item.id)
      commit('delete_template_items', { templateId, itemIds: rootIds }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: deleteTemplateItems(template.items, rootIds),
        })),
      )
      return copiedItems
    },

    deleteTemplateItems(templateId: Id, itemIds: Id[]) {
      const template = get(store).templates.find((candidate) => candidate.id === templateId)
      const rootIds = template ? copyTemplateItemsFromTree(template.items, itemIds).map((item) => item.id) : []
      if (rootIds.length === 0) return []

      commit('delete_template_items', { templateId, itemIds: rootIds }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: deleteTemplateItems(template.items, rootIds),
        })),
      )
      return rootIds
    },

    pasteTemplateItems(
      templateId: Id,
      itemsToPaste: TemplateItem[],
      targetId: Id | null,
      placement: 'after' | 'replace',
      listExpansions: TemplateListExpansion[] = [],
      questions: TemplateQuestion[] = [],
      conditions: TemplateItemCondition[] = [],
    ) {
      if (itemsToPaste.length === 0) return []
      const pastedItems = cloneTemplateItemsForPaste(itemsToPaste)
      const copiedExpansions: TemplateListExpansion[] = []
      const copiedQuestions: TemplateQuestion[] = []
      const copiedConditions: TemplateItemCondition[] = []
      const copyChoices = (source: TemplateItem[], pasted: TemplateItem[]) => source.forEach((item, index) => {
        const question = questions.find(({ id }) => id === item.id)
        if (question) copiedQuestions.push({ ...question, id: pasted[index].id })
        const condition = conditions.find(({ id }) => id === item.id)
        if (condition) copiedConditions.push({ ...condition, id: pasted[index].id })
        item.options.forEach((option, optionIndex) => {
          const choice = listExpansions.find(({ id }) => id === option.id)
          if (choice) copiedExpansions.push({ ...choice, id: pasted[index].options[optionIndex].id, listTemplateIds: [...choice.listTemplateIds] })
        })
        copyChoices(item.children, pasted[index].children)
      })
      copyChoices(itemsToPaste, pastedItems)
      // Existing relational paste plus generic entity patches share one undo entry.
      commit('paste_template_items', { templateId, targetId, placement, items: pastedItems }, (state) => {
        const next = updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: pasteTemplateItemsIntoTree(template.items, pastedItems, targetId, placement),
        }))
        if (next === state) return next
        return {
          ...next,
          templateListExpansions: copiedExpansions.length === 0 ? next.templateListExpansions : [...next.templateListExpansions, ...copiedExpansions],
          templateQuestions: copiedQuestions.length === 0 ? next.templateQuestions : [...next.templateQuestions, ...copiedQuestions],
          templateItemConditions: copiedConditions.length === 0 ? next.templateItemConditions : [...next.templateItemConditions, ...copiedConditions],
        }
      })
      return pastedItems.map((item) => item.id)
    },

    moveTemplateItemsWithinLevel(templateId: Id, itemIds: Id[], direction: 'up' | 'down') {
      commit('move_template_items_within_level', { templateId, itemIds, direction }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: moveTemplateItemsWithinLevelInTree(template.items, itemIds, direction),
        })),
      )
    },

    indentTemplateItems(templateId: Id, itemIds: Id[]) {
      commit('indent_template_items', { templateId, itemIds }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: indentTemplateItemsInTree(template.items, itemIds),
        })),
      )
    },

    outdentTemplateItems(templateId: Id, itemIds: Id[]) {
      commit('outdent_template_items', { templateId, itemIds }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: outdentTemplateItemsInTree(template.items, itemIds),
        })),
      )
    },

    moveTemplateItem(templateId: Id, sourceId: Id, targetId: Id, placement: 'before' | 'after' | 'inside') {
      commit('move_template_item', { templateId, sourceId, targetId, placement }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = moveTemplateItem(template.items, sourceId, targetId, placement)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    moveTemplateItemWithinLevel(templateId: Id, itemId: Id, direction: 'up' | 'down') {
      commit('move_template_item_within_level', { templateId, itemId, direction }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = moveTemplateItemWithinLevel(template.items, itemId, direction)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    outdentTemplateItem(templateId: Id, itemId: Id) {
      commit('outdent_template_item', { templateId, itemId }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = outdentTemplateItemInTree(template.items, itemId)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    addTemplateOption(templateId: Id, itemId: Id) {
      const option = createTemplateOption('', 0)
      commit('add_template_option', { templateId, itemId, option }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: updateTemplateItem(template.items, itemId, (item) => ({
            ...item,
            options: [...item.options, option],
          })),
        })),
      )
    },

    // Enter in an alternative adds another beside it. The batch reuses existing
    // option primitives so older clients replay it unchanged; options only append,
    // so the ones that follow are re-added after the new one.
    splitTemplateOption(
      templateId: Id,
      itemId: Id,
      optionId: Id,
      before: { html: string; text: string },
      after: { html: string; text: string },
    ) {
      const template = get(store).templates.find((candidate) => candidate.id === templateId)
      const item = template ? findTemplateItem(template.items, itemId) : null
      if (!item?.options.some(({ id }) => id === optionId)) return null
      const placement = splitPlacementForBeforeText(before)
      const patch = placement === 'before' ? after : before
      const option = { ...createTemplateOption('', 0), ...(placement === 'before' ? before : after) }
      const options = insertBeside(item.options, optionId, patch, option, placement)
      const following = options.slice(options.indexOf(option) + 1)
      const operations = [
        { type: 'patch_template_option', payload: { templateId, itemId, optionId, patch } },
        ...following.map(({ id }) => ({ type: 'delete_template_option', payload: { templateId, itemId, optionId: id } })),
        ...[option, ...following].map((added) => ({ type: 'add_template_option', payload: { templateId, itemId, option: added } })),
      ]
      commit('batch', { action: 'split_template_option', operations }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: updateTemplateItem(template.items, itemId, (current) => ({ ...current, options })),
        })),
      )
      return option.id
    },

    patchTemplateOption(
      templateId: Id,
      itemId: Id,
      optionId: Id,
      patch: Partial<TemplateOption>,
      options: TextChangeOptions = {},
    ) {
      const isTextPatch = 'text' in patch || 'html' in patch
      commit('patch_template_option', { templateId, itemId, optionId, patch }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = updateTemplateItem(template.items, itemId, (item) => {
            let changed = false
            const options = item.options.map((option) => {
              if (option.id !== optionId) return option
              const nextOption = applyPatch(option, patch)
              if (nextOption !== option) changed = true
              return nextOption
            })

            return changed ? { ...item, options } : item
          })

          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
        isTextPatch && options.mergeHistory !== false
          ? { mergeKey: `template-option-text:${templateId}:${itemId}:${optionId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
          : {},
      )
    },

    // Sets the odds of one or more options as one undo entry.
    patchTemplateOptionProbabilities(
      templateId: Id,
      changes: { itemId: Id; optionId: Id; probability: number }[],
      options: TextChangeOptions = {},
    ) {
      if (changes.length === 0) return
      const operations = changes.map(({ itemId, optionId, probability }) => ({
        type: 'patch_template_option', payload: { templateId, itemId, optionId, patch: { probability } },
      }))
      commit('batch', { action: 'patch_template_option_probabilities', operations }, (state) =>
        updateTemplate(state, templateId, (template) => {
          const items = changes.reduce((tree, { itemId, optionId, probability }) => updateTemplateItem(tree, itemId, (item) =>
            item.options.some((option) => option.id === optionId && option.probability !== probability)
              ? { ...item, options: item.options.map((option) => option.id === optionId ? { ...option, probability } : option) }
              : item), template.items)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
        multiItemMergeOptions(changes.map(({ optionId }) => optionId), options),
      )
    },

    deleteTemplateOption(templateId: Id, itemId: Id, optionId: Id) {
      commit('delete_template_option', { templateId, itemId, optionId }, (state) =>
        updateTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: updateTemplateItem(template.items, itemId, (item) => {
            if (item.options.length <= 1) return item
            return {
              ...item,
              options: item.options.filter((option) => option.id !== optionId),
            }
          }),
        })),
      )
    },

    // ---- List templates ----

    addListTemplate() {
      const template = createListTemplate('')
      commitEntities('add_list_template', { templateId: template.id }, (state) => ({
        ...state,
        listTemplates: [...state.listTemplates, template],
      }))
      return template.id
    },

    setListTemplateArchived(templateId: Id, archived: boolean) {
      commitEntities(archived ? 'archive_list_template' : 'unarchive_list_template', { templateId }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          if (Boolean(template.archivedAt) === archived) return template
          if (archived) return { ...template, archivedAt: nowISO(), updatedAt: nowISO() }
          const { archivedAt: _archivedAt, ...rest } = template
          return { ...rest, updatedAt: nowISO() }
        }),
      )
    },

    moveListTemplate(sourceId: Id, targetId: Id, placement: 'before' | 'after') {
      if (sourceId === targetId) return

      commitEntities('move_list_template', { sourceId, targetId, placement }, (state) => {
        const listTemplates = moveById(state.listTemplates, sourceId, targetId, placement)
        if (listTemplates === state.listTemplates) return state
        return { ...state, listTemplates }
      })
    },

    putProjectSort(next: ProjectSort, previous?: ProjectSort) {
      commitEntities('update_project_sort', { sortId: next.id }, (state) => {
        const current = state.projectSortLayouts.find(s => s.id === next.id)
        const visible = current ?? getProjectSortLayouts(state).find(sort => sort.id === next.id)
        if (visible?.savedAt || visible !== previous) return state
        const projectSortLayouts = current
          ? state.projectSortLayouts.map(s => s.id === next.id ? next : s)
          : [next, ...state.projectSortLayouts]
        return { ...state, projectSortLayouts }
      }, { undoable: false })
    },

    copySortToProjectHistory(sortId: Id) {
      commitEntities('add_sort_to_project_history', { sortId }, (state) => {
        const sort = getProjectSortLayouts(state).find(s => s.id === sortId)
        if (!sort?.savedAt) return state
        const noteId = projectHistoryNoteId(todayISO())
        const existing = state.projectHistoryNotes.find(note => note.id === noteId)
        const url = navigationURL('project-sort', sortId)
        const timestamp = nowISO()
        const title = 'Project sort · ' + new Date(sort.startedAt).toLocaleString()
        const item = { ...createNoteItem(title), html: `<a href="${escapeHTML(url)}">${escapeHTML(title)}</a>` }
        const projectHistoryNotes = existing
          ? state.projectHistoryNotes.map(note => note === existing ? { ...note, updatedAt: timestamp, items: [...note.items, item] } : note)
          : [...state.projectHistoryNotes, { id: noteId, createdAt: timestamp, updatedAt: timestamp, items: [item] }]
        return { ...state, projectHistoryNotes }
      })
    },

    addProject(name: string, nameHtml?: string) {
      if (!name.trim()) return null
      const timestamp = nowISO()
      const project = { id: createId('project'), name: name.trim(), nameHtml: sanitizeInlineHTML(nameHtml ?? escapeHTML(name.trim())), description: '', items: [], color: pickerColorToHex({ hue: Math.floor(Math.random() * 360), lightness: 50 }), archived: false, createdAt: timestamp, updatedAt: timestamp }
      commitEntities('add_project', { projectId: project.id }, (state) => ({ ...state, projects: [project, ...state.projects] }))
      return project.id
    },

    setProjectColor(projectId: Id, color: string) {
      commitEntities('set_project_color', { projectId, color }, (state) =>
        updateProjectRecord(state, projectId, (project) => project.color === color ? project : { ...project, color, updatedAt: nowISO() }))
    },

    // Completing or archiving ends an active stretch; reopening clears both.
    setProjectStatus(projectId: Id, status: ProjectStatus) {
      commitEntities('set_project_status', { projectId, status }, (state) =>
        updateProjectRecord(state, projectId, (project) => withProjectStatus(project, status, nowISO())))
    },

    projectTasks: rootedTaskActions('project', projectTree),
    ideaTasks: rootedTaskActions('idea', ideaTree),

    migrateProjectSelections() {
      if (!get(store).projects.some(needsProjectSelectionMigration)) return
      const timestamp = nowISO()
      commitEntities('migrate_project_selections', {}, (state) => ({
        ...state,
        projects: state.projects.map((project) => migrateProjectSelection(project, timestamp)),
      }), { undoable: false })
    },

    setProjectActive(projectId: Id, active: boolean) {
      const timestamp = nowISO()
      const createPeriodId = () => createId('project-period')
      commitEntities('set_project_active', { projectId, active }, (state) =>
        updateProjectRecord(state, projectId, (project) => active
          ? startProjectSelection(project, timestamp, createPeriodId)
          : endProjectSelection(project, timestamp, 'stopped')))
    },

    pickProjects(activeIds: Id[]) {
      if (activeIds.length === 0) return
      const timestamp = nowISO()
      const picked = new Set(activeIds)
      commitEntities('review_projects', { activeIds }, (state) => ({
        ...state,
        projects: state.projects.map((project) => picked.has(project.id)
          ? startProjectSelection(project, timestamp, () => createId('project-period'))
          : project),
      }))
    },

    permanentlyDeleteArchivedProject(projectId: Id) {
      commitEntities('delete_archived_project', { projectId }, (state) => {
        if (!state.projects.some((project) => project.id === projectId && project.archived)) return state
        return { ...state, projects: state.projects.filter((project) => project.id !== projectId) }
      })
    },

    // One-time retirement of the progress tracker: a project whose latest
    // check-in reached 100% becomes completed, then the check-ins go.
    retireProjectCheckIns() {
      if (!get(store).projectCheckIns.length) return
      commitEntities('retire_project_check_ins', {}, (state) => {
        if (!state.projectCheckIns.length) return state
        const latest = new Map<Id, ProjectCheckIn>()
        for (const entry of state.projectCheckIns) {
          const current = latest.get(entry.projectId)
          if (!current || entry.createdAt > current.createdAt || (entry.createdAt === current.createdAt && entry.id > current.id)) latest.set(entry.projectId, entry)
        }
        const projects = state.projects.map((project) => {
          const entry = latest.get(project.id)
          return entry?.progress === 100 && !project.archived && !project.completedAt ? { ...project, completedAt: entry.createdAt } : project
        })
        return { ...state, projects, projectCheckIns: [] }
      }, { undoable: false })
    },

    // ---- Day generation ----

    // Remembers the template chosen for a date while its dialogs are open.
    // Earlier days' unfinished generations are dropped.
    startDayGeneration(date: string, templateId: Id, { resume = false } = {}) {
      commitEntities('start_day_generation', { date, templateId }, (state) => {
        const today = todayISO()
        const existing = state.dayGenerations.find(({ id }) => id === date)
        const stale = state.dayGenerations.some(({ id }) => id !== date && id < today)
        if (resume && existing?.templateId === templateId && existing.open && !stale) return state
        const record = resume && existing
          ? { ...existing, templateId, open: true }
          : { id: date, templateId, open: true, shownIdeaIds: existing?.shownIdeaIds ?? [] }
        const kept = state.dayGenerations.filter(({ id }) => id !== date && id >= today)
        return { ...state, dayGenerations: [...kept, record] }
      }, { undoable: false })
    },

    // Closing a dialog keeps the chosen template but stops resuming.
    pauseDayGeneration(date: string) {
      commitEntities('pause_day_generation', { date }, (state) => {
        if (!state.dayGenerations.some(({ id, open }) => id === date && open)) return state
        return { ...state, dayGenerations: state.dayGenerations.map((record) => record.id === date ? { ...record, open: false } : record) }
      }, { undoable: false })
    },

    answerDayGenerationCalendarCheck(date: string, addToDay: boolean) {
      commitEntities('answer_day_generation_calendar_check', { date }, (state) => {
        const existing = state.dayGenerations.find(({ id }) => id === date)
        if (!existing || existing.calendarAnswer === addToDay) return state
        return { ...state, dayGenerations: state.dayGenerations.map((record) => record === existing ? { ...record, calendarAnswer: addToDay } : record) }
      }, { undoable: false })
    },

    // Returns how many ideas earlier passes for the date showed that are no
    // longer waiting.
    showDayGenerationIdeas(date: string, ideaIds: Id[]): number {
      const shownBefore = get(store).dayGenerations.find(({ id }) => id === date)?.shownIdeaIds ?? []
      const shown = new Set([...shownBefore, ...ideaIds])
      commitEntities('show_day_generation_ideas', { date }, (state) => {
        const existing = state.dayGenerations.find(({ id }) => id === date)
        if (!existing || ideaIds.every((id) => existing.shownIdeaIds.includes(id))) return state
        const shownIdeaIds = [...new Set([...existing.shownIdeaIds, ...ideaIds])]
        return { ...state, dayGenerations: state.dayGenerations.map((record) => record === existing ? { ...record, shownIdeaIds } : record) }
      }, { undoable: false })
      return shown.size - ideaIds.length
    },

    finishDayGeneration(date: string) {
      commitEntities('finish_day_generation', { date }, (state) => {
        if (!state.dayGenerations.some(({ id }) => id === date)) return state
        return { ...state, dayGenerations: state.dayGenerations.filter(({ id }) => id !== date) }
      }, { undoable: false })
    },

    // ---- Idea groups (plan-item trees inside fixed group records) ----

    movePlanItemToIdeas(planId: Id, itemId: Id) {
      const planDate = get(store).plans.find((plan) => plan.id === planId)?.date
      if (!planDate) return

      const itemIds = [itemId]
      const completedParentIds: Id[] = []
      const operations = [{ type: 'delete_plan_items', payload: { planId, planDate, itemIds, completedParentIds } }]
      // The batch carries the Ideas entity patch alongside the relational delete.
      commit('batch', { action: 'move_plan_item_to_ideas', operations }, (state) => {
        const plan = state.plans.find((candidate) => candidate.id === planId)
        const item = plan && findPlanItem(plan.items, itemId)
        if (!plan || !item) return state

        const [idea] = clonePlanItemsForPaste([item])
        const items = completeParentsAfterPlanItemRemoval(
          plan.items,
          deletePlanItems(plan.items, itemIds),
          itemIds,
          completedParentIds,
        )
        const next = updatePlan(state, planId, (current) => ({ ...current, items }))
        return updateIdeaGroup(next, 'proposition', (group) => withNewIdeas(group, [{ ...idea, bucketedAt: nowISO() }]))
      })
    },

    addIdea(text: string, kind: IdeaGroupKind = 'proposition', html?: string) {
      const trimmed = text.trim()
      if (!hasTextOrImage(trimmed, html ?? '')) return null
      const item: IdeaItem = { ...createPlanItem(trimmed), ...(html ? { html } : {}), bucketedAt: nowISO() }
      commitEntities('add_idea', { kind, itemId: item.id }, (state) =>
        updateIdeaGroup(state, kind, (group) => withNewIdeas(group, [item])))
      return item.id
    },

    // Add idea's unsaved text, kept as an idea in case the app closes. Undo
    // passes drafts by; saving replaces the draft with an undoable idea.
    saveIdeaDraft(draftId: Id | null, text: string, html: string): Id {
      const draft = { text: text.trim(), html }
      const found = draftId ? findIdea(get(store).ideaBuckets, draftId) : null
      const item: IdeaItem = found?.item ?? { ...createPlanItem(''), bucketedAt: nowISO() }
      commitEntities('save_idea_draft', { itemId: item.id }, (state) => found
        ? updateIdeaGroupById(state, found.group.id, (group) => {
          const items = updatePlanItem(group.items, item.id, (current) => applyPatch(current, draft))
          return items === group.items ? group : { ...group, items }
        })
        : updateIdeaGroup(state, 'proposition', (group) => withNewIdeas(group, [{ ...item, ...draft }])),
      { undoable: false })
      return item.id
    },

    discardIdeaDraft(draftId: Id) {
      commitEntities('discard_idea_draft', { itemId: draftId }, (state) => {
        const found = findIdea(state.ideaBuckets, draftId)
        return found
          ? updateIdeaGroupById(state, found.group.id, (group) => ({ ...group, items: deletePlanItem(group.items, draftId) }))
          : state
      }, { undoable: false })
    },

    // The idea starts with any typed text; transcription adds below it.
    addVoiceIdea(recording: Pick<VoiceClip, 'dataURL' | 'durationMs' | 'peaks'> & Partial<Pick<VoiceClip, 'id' | 'createdAt'>>, typed?: { text: string; html: string }) {
      const text = typed?.text.trim() ?? ''
      const item: IdeaItem = { ...createPlanItem(text), ...(typed && hasTextOrImage(text, typed.html) ? { html: typed.html } : {}), bucketedAt: nowISO() }
      const clip: VoiceClip = { id: createId('voice'), createdAt: nowISO(), ...recording, ideaId: item.id }
      commitEntities('add_voice_idea', { itemId: item.id, clipId: clip.id }, (state) => state.voiceClips.some((existing) => existing.id === clip.id) ? state : {
        ...updateIdeaGroup(state, 'proposition', (group) => withNewIdeas(group, [item])),
        voiceClips: [...state.voiceClips, clip],
      })
      return item.id
    },

    // Puts the transcript in its idea, on a new line below any typed text.
    applyVoiceTranscript(clipId: Id, transcript: NonNullable<VoiceClip['transcript']>) {
      // Transcripts arrive on their own, so undo passes them by.
      commitEntities('transcribe_voice_idea', { clipId }, (state) => {
        const clip = state.voiceClips.find((candidate) => candidate.id === clipId)
        if (!clip) return state
        const voiceClips = state.voiceClips.map((candidate) => candidate === clip ? { ...clip, transcript } : candidate)
        const found = findIdea(state.ideaBuckets, clip.ideaId)
        const spoken = transcript.text.trim()
        if (!found || !spoken || found.item.text.includes(spoken)) return { ...state, voiceClips }
        const typed = hasTextOrImage(found.item.text, found.item.html)
        return {
          ...updateIdeaGroupById(state, found.group.id, (group) => ({
            ...group,
            items: updatePlanItem(group.items, clip.ideaId, (item) => typed
              ? { ...item, text: `${item.text.trimEnd()}\n${spoken}`.trimStart(), html: `${item.html.replace(/(?:<br>|\s)+$/, '')}<br>${escapeHTML(spoken)}` }
              : { ...item, text: spoken, html: escapeHTML(spoken) }),
          })),
          voiceClips,
        }
      }, { undoable: false })
    },

    deleteVoiceClip(clipId: Id) {
      commitEntities('delete_voice_clip', { clipId }, (state) => {
        const voiceClips = state.voiceClips.filter((clip) => clip.id !== clipId)
        return voiceClips.length === state.voiceClips.length ? state : { ...state, voiceClips }
      })
    },

    importIdeas(items: PlanItem[], kind: IdeaGroupKind = 'proposition') {
      if (items.length === 0) return []
      const bucketedAt = nowISO()
      const fresh = clonePlanItemsForPaste(items).map((item) => ({ ...item, bucketedAt }))
      commitEntities('import_ideas', { kind, count: fresh.length }, (state) =>
        updateIdeaGroup(state, kind, (group) => withNewIdeas(group, fresh)))
      return fresh.map((item) => item.id)
    },

    // Reviewed ideas keep their group until the day is generated; the fresh
    // stamp counts the reservation as their review decision.
    assignIdeaToDay(itemId: Id, date: string) {
      commitEntities('assign_idea_to_day', { itemId, date }, (state) => {
        const found = findIdea(state.ideaBuckets, itemId)
        if (!found || found.group.kind === 'trash') return state
        const reviewed = found.group.kind === 'proposition' ? {} : { bucketedAt: nowISO() }
        return updateIdeaGroup(state, found.group.kind, (group) => ({
          ...group,
          items: group.items.map((item) => item.id === itemId ? { ...item, ...reviewed, dayAssignmentDate: date } : item),
        }))
      })
    },

    // Moves a root-level idea to the end of a group, or the top of Trash. Keeping an idea in its own
    // group (a review answering Genuinely again) requeues it at the end. The
    // timestamp restarts the Trash countdown and records when the decision was made.
    moveIdeaToGroup(itemId: Id, kind: IdeaGroupKind) {
      let moved = false
      commitEntities('move_idea', { itemId, kind }, (state) => {
        const next = moveIdeaInState(state, itemId, kind)
        moved = next !== state
        return next
      })
      return moved
    },

    // Moves several root-level ideas, in the given order, as one undo step.
    moveIdeasToGroup(itemIds: Id[], kind: IdeaGroupKind) {
      if (itemIds.length === 0) return
      // Trash adds each idea on top, so the last one goes in first.
      const ordered = kind === 'trash' ? [...itemIds].reverse() : itemIds
      commitEntities('move_ideas', { itemIds, kind }, (state) =>
        ordered.reduce((next, itemId) => moveIdeaInState(next, itemId, kind), state))
    },

    // Undoes a sort decision: each idea returns to the group and position it
    // held before, wherever the decision moved, merged or removed it.
    restoreSortedIdeas(snapshots: IdeaSnapshot[], noteId: Id | null) {
      commitEntities('restore_sorted_ideas', { itemIds: snapshots.map(({ item }) => item.id), noteId }, (state) => {
        let next = noteId && state.notes.some((note) => note.id === noteId)
          ? { ...state, notes: state.notes.filter((note) => note.id !== noteId) }
          : state
        for (const { item } of snapshots) {
          const found = findIdea(next.ideaBuckets, item.id)
          if (found) next = updateIdeaGroup(next, found.group.kind, (group) => ({ ...group, items: group.items.filter((candidate) => candidate.id !== item.id) }))
        }
        for (const { kind, index, item } of [...snapshots].sort((a, b) => a.index - b.index)) {
          next = updateIdeaGroup(next, kind, (group) => ({ ...group, items: [...group.items.slice(0, index), item, ...group.items.slice(index)] }))
        }
        return next
      })
    },

    // Rejoins an idea the importer split from its predecessor: the text is
    // appended to the previous idea wherever it now lives and the fragment is removed.
    appendIdeaToPrevious(itemId: Id, previousId: Id) {
      let merged = false
      commitEntities('merge_idea', { itemId, previousId }, (state) => {
        const current = findIdea(state.ideaBuckets, itemId)
        const previous = findIdea(state.ideaBuckets, previousId)
        if (!current || !previous || itemId === previousId) return state
        merged = true
        const text = `${previous.item.text.replace(/\s+$/, '')} ${current.item.text.trim()}`.trim()
        const html = [previous.item.html || escapeHTML(previous.item.text), current.item.html || escapeHTML(current.item.text)]
          .filter(Boolean).join(' ')
        const joined: IdeaItem = { ...previous.item, text, html, children: [...previous.item.children, ...current.item.children] }
        const removed = updateIdeaGroup(state, current.group.kind, (group) => ({ ...group, items: group.items.filter((candidate) => candidate.id !== itemId) }))
        return updateIdeaGroup(removed, previous.group.kind, (group) => ({ ...group, items: group.items.map((candidate) => candidate.id === previousId ? joined : candidate) }))
      })
      return merged
    },

    setIdeaReviewDays(kind: ScheduledIdeaReviewKind, value: number) {
      const days = parseIdeaReviewDays(value)
      if (days === null) return false
      commitEntities('set_idea_review_days', { kind, days }, (state) =>
        updateIdeaGroup(state, kind, (group) => group.reviewDays === days ? group : { ...group, reviewDays: days }))
      return true
    },

    setBacklogPerDay(value: number) {
      const perDay = parseIdeaCount(value)
      if (perDay === null) return false
      commitEntities('set_backlog_per_day', { perDay }, (state) =>
        updateIdeaGroup(state, 'backlog', (group) => group.perDay === perDay ? group : { ...group, perDay }))
      return true
    },

    setAfterlifePerReview(value: number) {
      const perReview = parseIdeaCount(value)
      if (perReview === null) return false
      commitEntities('set_afterlife_per_review', { perReview }, (state) =>
        updateIdeaGroup(state, 'afterlife', (group) => group.perReview === perReview ? group : { ...group, perReview }))
      return true
    },

    // Records a new Idea Afterlife sample so resuming or another device asks the same ideas.
    startAfterlifeSample(start: NonNullable<AfterlifeSample['start']>) {
      commitEntities('start_afterlife_sample', { date: start.sample.date }, (state) =>
        updateIdeaGroup(state, 'afterlife', (group) => ({ ...group, sample: start.sample, seenIdeaIds: start.seenIdeaIds })), { undoable: false })
    },

    // Remembers which Backlog ideas a date's generation showed.
    showBacklogIdeas(date: string, ideaIds: Id[]) {
      commitEntities('show_backlog_ideas', { date }, (state) =>
        updateIdeaGroup(state, 'backlog', (group) => {
          const before = group.daySort?.date === date ? group.daySort.shownIdeaIds : []
          if (ideaIds.every((id) => before.includes(id))) return group
          return { ...group, daySort: { date, shownIdeaIds: [...new Set([...before, ...ideaIds])] } }
        }), { undoable: false })
    },

    purgeExpiredIdeas(now = Date.now()) {
      commitEntities('purge_expired_ideas', { now }, (state) =>
        updateIdeaGroup(state, 'trash', (group) => {
          const items = group.items.filter((item) => !isIdeaTrashExpired(item, now))
          return items.length === group.items.length ? group : { ...group, items }
        }), { undoable: false })
    },

    addRootIdeaItem(groupId: Id) {
      const item: IdeaItem = { ...createPlanItem(), bucketedAt: nowISO() }
      commitEntities('add_idea_item', { groupId, parentId: null, item }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => withNewIdeas(group, [item])))
      return item.id
    },

    pasteIdeaItems(groupId: Id, itemsToPaste: PlanItem[], targetId: Id, placement: 'before' | 'after' | 'replace') {
      if (itemsToPaste.length === 0) return []
      const pasted: IdeaItem[] = clonePlanItemsForPaste(itemsToPaste).map((item) => ({ ...item, bucketedAt: nowISO() }))
      commitEntities('paste_idea_items', { groupId, targetId, placement, itemIds: pasted.map((item) => item.id) }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => {
          const items = pastePlanItemsIntoTree(group.items, pasted, targetId, placement)
          return items === group.items ? group : { ...group, items }
        }))
      return pasted.map((item) => item.id)
    },

    patchIdeaItem(groupId: Id, itemId: Id, patch: Partial<Omit<PlanItem, 'id' | 'children'>>, options: TextChangeOptions = {}) {
      const isTextPatch = 'text' in patch || 'html' in patch
      const mergeOptions =
        options.mergeKey && options.mergeHistory !== false
          ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
          : isTextPatch && options.mergeHistory !== false
            ? { mergeKey: `idea-item-text:${groupId}:${itemId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
            : {}
      commitEntities('patch_idea_item', { groupId, itemId, patch }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => {
          const items = updatePlanItem(group.items, itemId, (item) => applyPatch(item, patch))
          return items === group.items ? group : { ...group, items }
        }),
        mergeOptions,
      )
    },

    splitIdeaItem(
      groupId: Id,
      itemId: Id,
      before: Partial<Omit<PlanItem, 'id' | 'children'>>,
      after: { html: string; text: string },
    ) {
      const placement = splitPlacementForBeforeText(before)
      const patch = placement === 'before' ? after : before
      const inserted = placement === 'before' ? before : after
      const moveChildrenToNewItem = shouldMoveChildrenToSplitItem(before, after)
      const newItem: IdeaItem = { ...createPlanItem(inserted.text ?? ''), html: inserted.html ?? '', bucketedAt: nowISO() }
      commitEntities('split_idea_item', { groupId, itemId, patch, newItem, placement, moveChildrenToNewItem }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => {
          const items = splitPlanItem(group.items, itemId, patch, newItem, placement, moveChildrenToNewItem)
          return items === group.items ? group : { ...group, items }
        }),
      )
      return newItem.id
    },

    deleteIdeaItem(groupId: Id, itemId: Id) {
      commitEntities('delete_idea_item', { groupId, itemId }, (state) =>
        deleteOrTrashIdea(state, groupId, itemId, false))
    },

    deleteIdeaItems(groupId: Id, itemIds: Id[]) {
      if (itemIds.length === 0) return
      commitEntities('delete_idea_items', { groupId, itemIds }, (state) =>
        itemIds.reduceRight((next, itemId) => deleteOrTrashIdea(next, groupId, itemId, false), state))
    },

    setIdeasDone(groupId: Id, itemIds: Id[], done: boolean) {
      if (itemIds.length === 0) return
      commitEntities('set_ideas_done', { groupId, itemIds, done }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => {
          const items = itemIds.reduce((current, itemId) => updatePlanItem(current, itemId, (item) => applyPatch(item, { done })), group.items)
          return items === group.items ? group : { ...group, items }
        }))
    },

    deleteIdeaItemPreservingChildren(groupId: Id, itemId: Id) {
      commitEntities('delete_idea_item_preserving_children', { groupId, itemId }, (state) =>
        deleteOrTrashIdea(state, groupId, itemId, true))
    },

    // The paste and its Ideas patch must undo together. Otherwise a restored
    // reservation can be pasted again while its first copy is still on the day.
    moveAssignedIdeasToPlan(planId: Id, ideaIds: Id[], targetId: Id | null, placement: MovePlacement | 'replace'): Id[] {
      if (ideaIds.length === 0) return []
      if (deferHistoryAction(() => plannerStore.moveAssignedIdeasToPlan(planId, ideaIds, targetId, placement))) return []
      const current = get(store)
      const plan = current.plans.find((candidate) => candidate.id === planId)
      if (!plan) return []
      const reserved = ideaIds.flatMap((id) => {
        const found = findIdea(current.ideaBuckets, id)
        return found && found.group.kind !== 'trash' && found.item.dayAssignmentDate === plan.date ? [found.item] : []
      })
      const pasted = clonePlanItemsForPaste(reserved.map(({ bucketedAt, dayAssignmentDate, ...item }) => item))
      const items = pastePlanItemsIntoTree(plan.items, pasted, targetId, placement)
      if (items === plan.items) return []

      const moved = new Set(reserved.map(({ id }) => id))
      commit('paste_plan_items', { planId, targetId, placement, items: pasted }, (state) => ({
        ...updatePlan(state, planId, (day) => ({ ...day, items })),
        ideaBuckets: state.ideaBuckets.map((group) => {
          const remaining = group.items.filter((item) => !moved.has(item.id))
          return remaining.length === group.items.length ? group : { ...group, items: remaining }
        }),
      }))
      return pasted.map(({ id }) => id)
    },

    backspaceIdeaItemAtStart(groupId: Id, itemId: Id) {
      if (deferHistoryAction(() => plannerStore.backspaceIdeaItemAtStart(groupId, itemId))) return null
      const group = get(store).ideaBuckets.find((candidate) => candidate.id === groupId)
      if (!group) return null
      const result = backspacePlanItemAtStartInTree(group.items, itemId)
      if (!result) return null
      commitEntities('backspace_idea_item_at_start', { groupId, itemId, ...result.operation }, (state) =>
        updateIdeaGroupById(state, groupId, (candidate) => candidate === group ? { ...candidate, items: result.items } : candidate))
      return { focusItemId: result.focusItemId, focusOffset: result.focusOffset }
    },

    moveIdeaItem(groupId: Id, sourceId: Id, targetId: Id, placement: 'before' | 'after' | 'inside') {
      commitEntities('move_idea_item', { groupId, sourceId, targetId, placement }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => ({ ...group, items: movePlanItem(group.items, sourceId, targetId, placement) })))
    },

    moveIdeaItemWithinLevel(groupId: Id, itemId: Id, direction: 'up' | 'down') {
      commitEntities('move_idea_item_within_level', { groupId, itemId, direction }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => ({ ...group, items: movePlanItemWithinLevel(group.items, itemId, direction) })))
    },

    indentIdeaItems(groupId: Id, itemIds: Id[]) {
      if (itemIds.length === 0) return
      commitEntities('indent_idea_items', { groupId, itemIds }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => {
          const items = indentPlanItemsInTree(group.items, itemIds)
          return items === group.items ? group : { ...group, items }
        }))
    },

    outdentIdeaItems(groupId: Id, itemIds: Id[]) {
      if (itemIds.length === 0) return
      commitEntities('outdent_idea_items', { groupId, itemIds }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => {
          const items = outdentPlanItemsInTree(group.items, itemIds)
          return items === group.items ? group : { ...group, items }
        }))
    },

    outdentIdeaItem(groupId: Id, itemId: Id) {
      commitEntities('outdent_idea_item', { groupId, itemId }, (state) =>
        updateIdeaGroupById(state, groupId, (group) => {
          const items = outdentPlanItemInTree(group.items, itemId)
          return items === group.items ? group : { ...group, items }
        }))
    },

    // ---- Notes (reuse the plan-item tree and shared rich-text editor) ----

    // With audio, the recording follows the idea's text into the note.
    moveIdeaToNewNote(itemId: Id, audio?: AudioAsset) {
      let noteId: Id | null = null
      if (audio) rememberAudio(audio)
      commitEntities('move_idea_to_note', { itemId, ...(audio ? { audioId: audio.id } : {}) }, (state) => {
        const found = findIdea(state.ideaBuckets, itemId)
        if (!found) return state
        const toNoteItem = (item: PlanItem): NoteItem => ({
          ...item,
          id: createId('note_item'),
          kind: 'checklist',
          children: item.children.map(toNoteItem),
        })
        const { bucketedAt, ...idea } = found.item
        const item = audio ? { ...idea, html: `${idea.html || escapeHTML(idea.text)}${idea.text.trim() ? ' ' : ''}${audioHTML(audio.id)}` } : idea
        // Proposition Party ideas keep their bucketedAt from when they were
        // written, so the note takes the default title for that moment.
        const writtenAt = found.group.kind === 'proposition' && bucketedAt ? new Date(bucketedAt) : new Date()
        const note = { ...createNote(formatDefaultNoteTitle(Number.isNaN(writtenAt.getTime()) ? new Date() : writtenAt)), items: [toNoteItem(item)] }
        noteId = note.id
        const removed = updateIdeaGroup(state, found.group.kind, (group) => ({
          ...group, items: group.items.filter((candidate) => candidate.id !== itemId),
        }))
        return { ...removed, notes: [note, ...removed.notes], ...(audio ? { audio: [...removed.audio, audio] } : {}) }
      })
      return noteId
    },

    addNote() {
      const note = createNote()
      commitEntities('add_note', { noteId: note.id }, (state) => ({ ...state, notes: [note, ...state.notes] }))
      return note.id
    },

    // A standalone copy: its own note, not a version, and never resurfaces.
    copyNote(sourceNoteId: Id) {
      const source = get(plannerStore).notes.find((note) => note.id === sourceNoteId)
      if (!source) return ''
      const note = { ...createNote(source.title), items: copyNoteItemsWithNewIds(source.items) }
      commitEntities('copy_note', { noteId: note.id, sourceNoteId }, (state) => ({ ...state, notes: [note, ...state.notes] }))
      return note.id
    },

    // A version starts as a copy of the version it was made from, placed in
    // the same group so the Notes page shows them as tabs of one note.
    addNoteVersion(sourceNoteId: Id) {
      const source = get(plannerStore).notes.find((note) => note.id === sourceNoteId)
      if (!source) return ''
      const createdAt = nowISO()
      const version: Note = {
        id: createId('note'),
        title: source.title,
        items: copyNoteItemsWithNewIds(source.items),
        createdAt,
        updatedAt: createdAt,
        versionOf: noteVersionGroupId(source),
      }
      commitEntities('add_note_version', { noteId: version.id, sourceNoteId }, (state) => ({
        ...state,
        notes: [version, ...state.notes],
      }))
      return version.id
    },

    renameNoteVersion(noteId: Id, versionName: string) {
      commitEntities(
        'rename_note_version',
        { noteId, versionName },
        (state) => updateNote(state, noteId, (note) => (note.versionName ?? '') === versionName ? note : { ...note, versionName }),
      )
    },

    // Every version of a note goes to the Bin together.
    trashNoteVersions(noteId: Id) {
      const deletedAt = nowISO()
      commitEntities('trash_note', { noteId, deletedAt, versions: true }, (state) => {
        const target = state.notes.find((note) => note.id === noteId)
        if (!target) return state
        const groupId = noteVersionGroupId(target)
        let changed = false
        const notes = state.notes.map((note) => {
          if (note.deletedAt || noteVersionGroupId(note) !== groupId) return note
          changed = true
          return { ...note, deletedAt }
        })
        return changed ? { ...state, notes } : state
      })
    },

    trashNote(noteId: Id) {
      const deletedAt = nowISO()
      commitEntities('trash_note', { noteId, deletedAt }, (state) =>
        updateNote(state, noteId, (note) => note.deletedAt ? note : { ...note, deletedAt }),
      )
    },

    restoreNote(noteId: Id) {
      commitEntities('restore_note', { noteId }, (state) =>
        updateNote(state, noteId, (note) => note.deletedAt ? { ...note, deletedAt: null } : note),
      )
    },

    permanentlyDeleteNote(noteId: Id) {
      commitEntities(
        'permanently_delete_note',
        { noteId },
        (state) => withoutResurfacingOfMissingNotes({ ...state, notes: state.notes.filter((note) => note.id !== noteId) }),
      )
    },

    // null turns it off. A new cadence counts from the note's last appearance.
    setNoteResurfacing(noteId: Id, days: number | null) {
      commitEntities('set_note_resurfacing', { noteId, days }, (state) => {
        const existing = state.noteResurfacing.find(({ id }) => id === noteId)
        if ((existing?.days ?? null) === days) return state
        const others = state.noteResurfacing.filter(({ id }) => id !== noteId)
        if (days === null) return { ...state, noteResurfacing: others }
        const record = { ...existing, ...scheduleResurfacing(noteId, days, existing?.last ?? todayISO()) }
        return { ...state, noteResurfacing: existing ? state.noteResurfacing.map((candidate) => candidate.id === noteId ? record : candidate) : [...others, record] }
      })
    },

    // An empty reason removes it.
    setNoteResurfacingReason(noteId: Id, reason: string) {
      commitEntities('set_note_resurfacing_reason', { noteId, reason }, (state) => {
        const existing = state.noteResurfacing.find(({ id }) => id === noteId)
        if (!existing || (existing.reason ?? '') === reason) return state
        const { reason: _previous, ...rest } = existing
        const record = reason ? { ...rest, reason } : rest
        return { ...state, noteResurfacing: state.noteResurfacing.map((candidate) => candidate === existing ? record : candidate) }
      }, { mergeKey: `note-resurface-reason:${noteId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS })
    },

    // The note was read during day generation on date; it comes back after
    // its usual interval.
    resurfaceNote(noteId: Id, date: string) {
      commitEntities('resurface_note', { noteId, date }, (state) => {
        if (!state.noteResurfacing.some(({ id }) => id === noteId)) return state
        return {
          ...state,
          noteResurfacing: state.noteResurfacing.map((record) => record.id === noteId
            ? { ...record, ...scheduleResurfacing(noteId, record.days, date) }
            : record),
        }
      })
    },

    emptyNoteTrash() {
      commitEntities(
        'empty_note_trash',
        {},
        (state) => {
          const notes = state.notes.filter((note) => !note.deletedAt)
          return notes.length === state.notes.length ? state : withoutResurfacingOfMissingNotes({ ...state, notes })
        },
      )
    },

    purgeExpiredNotes(now = Date.now()) {
      commitEntities(
        'purge_expired_notes',
        { now },
        (state) => {
          const notes = state.notes.filter((note) => !isNoteTrashExpired(note, now))
          return notes.length === state.notes.length ? state : withoutResurfacingOfMissingNotes({ ...state, notes })
        },
        { undoable: false },
      )
    },

    // Versions share their note's title.
    renameNote(noteId: Id, title: string) {
      commitEntities(
        'rename_note',
        { noteId, title },
        (state) => {
          const target = state.notes.find((note) => note.id === noteId)
          if (!target) return state
          const groupId = noteVersionGroupId(target)
          const updatedAt = nowISO()
          const notes = state.notes.map((note) =>
            note.id === noteId || (!note.deletedAt && noteVersionGroupId(note) === groupId)
              ? { ...note, title, ...(note.id === noteId ? { updatedAt } : {}) }
              : note,
          )
          return { ...state, notes }
        },
        { mergeKey: `note-title:${noteId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    addRootNoteItem(noteId: Id, kind: NoteItemKind = 'paragraph') {
      const item = createNoteItem('', kind)
      commitEntities('add_note_item', { noteId, item }, (state) =>
        updateNote(state, noteId, (note) => ({
          ...note,
          updatedAt: nowISO(),
          items: [...note.items, item],
        })),
      )
      return item.id
    },

    patchNoteItem(noteId: Id, itemId: Id, patch: Partial<NoteItem>, options: TextChangeOptions = {}) {
      patchDocumentItem('notes', noteId, itemId, patch, options)
    },

    patchNoteItemsDone(noteId: Id, itemIds: Id[], done: boolean) {
      patchDocumentItemsDone('notes', noteId, itemIds, done)
    },

    // Structural edits from the Notes editor (Lexical) arrive as a
    // complete next tree. Item ids are stable and unchanged items keep their
    // object identity, so the replicated change is still an id-addressed patch
    // per touched item (see entityPatch.ts), never a whole-array replacement.
    // `summary` is history/diagnostic metadata only.
    replaceNoteItems(noteId: Id, items: NoteItem[], summary = 'edit', options: TextChangeOptions = {}) {
      replaceDocumentItems('notes', noteId, items, summary, options)
    },

    // Projects > History writing; the first item creates its record.
    addProjectHistoryNoteItem(noteId: Id) {
      const item = createNoteItem('', 'paragraph')
      commitEntities('add_project_history_note_item', { noteId, item }, (state) => {
        const timestamp = nowISO()
        const existing = state.projectHistoryNotes.find((note) => note.id === noteId)
        const projectHistoryNotes = existing
          ? state.projectHistoryNotes.map((note) => note === existing ? { ...note, updatedAt: timestamp, items: [...note.items, item] } : note)
          : [...state.projectHistoryNotes, { id: noteId, items: [item], createdAt: timestamp, updatedAt: timestamp }]
        return { ...state, projectHistoryNotes }
      })
      return item.id
    },

    patchProjectHistoryNoteItem(noteId: Id, itemId: Id, patch: Partial<NoteItem>, options: TextChangeOptions = {}) {
      patchDocumentItem('projectHistoryNotes', noteId, itemId, patch, options)
    },

    patchProjectHistoryNoteItemsDone(noteId: Id, itemIds: Id[], done: boolean) {
      patchDocumentItemsDone('projectHistoryNotes', noteId, itemIds, done)
    },

    replaceProjectHistoryNoteItems(noteId: Id, items: NoteItem[], summary = 'edit', options: TextChangeOptions = {}) {
      replaceDocumentItems('projectHistoryNotes', noteId, items, summary, options)
    },

    renameListTemplate(templateId: Id, name: string) {
      commitEntities(
        'rename_list_template',
        { templateId, name },
        (state) => updateListTemplate(state, templateId, (template) => ({ ...template, name, updatedAt: nowISO() })),
        { mergeKey: `list-template-name:${templateId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    setListTemplateIdealMinutes(templateId: Id, idealMinutes: number) {
      const normalized = Math.max(0, Math.round(idealMinutes) || 0)
      commitEntities(
        'set_list_template_ideal_minutes',
        { templateId, idealMinutes: normalized },
        (state) =>
          updateListTemplate(state, templateId, (template) =>
            (template.idealMinutes ?? 0) === normalized
              ? template
              : { ...template, idealMinutes: normalized, updatedAt: nowISO() },
          ),
        { mergeKey: `list-template-ideal-minutes:${templateId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    setListTemplateShuffle(templateId: Id, shuffle: boolean) {
      commitEntities('set_list_template_shuffle', { templateId, shuffle }, (state) =>
        updateListTemplate(state, templateId, (template) =>
          Boolean(template.shuffle) === shuffle ? template : { ...template, shuffle, updatedAt: nowISO() },
        ),
      )
    },

    setListTemplateMaxWords(templateId: Id, maxExpectedWords: number) {
      const normalized = Math.max(0, Math.round(maxExpectedWords) || 0)
      commitEntities('set_list_template_max_words', { templateId, maxExpectedWords: normalized }, (state) =>
        updateListTemplate(state, templateId, (template) =>
          template.maxExpectedWords === normalized
            ? template
            : { ...template, maxExpectedWords: normalized, updatedAt: nowISO() },
        ),
      )
    },

    addRootListTemplateItem(templateId: Id) {
      const item = createListTemplateItem()
      commitEntities('add_list_template_item', { templateId, parentId: null, item }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: addListTemplateItem(template.items, null, item),
        })),
      )
    },

    addListTemplateChild(templateId: Id, parentId: Id) {
      const item = createListTemplateItem()
      commitEntities('add_list_template_item', { templateId, parentId, item }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: addListTemplateItem(template.items, parentId, item),
        })),
      )
    },

    patchListTemplateItem(templateId: Id, itemId: Id, patch: Partial<ListTemplateItem>, options: TextChangeOptions = {}) {
      const normalizedPatch =
        patch.probability !== undefined
          ? { ...patch, probability: clampListItemProbability(patch.probability) }
          : patch
      const isTextPatch = 'text' in patch || 'html' in patch
      const mergeOptions =
        options.mergeKey && options.mergeHistory !== false
          ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
          : isTextPatch && options.mergeHistory !== false
            ? { mergeKey: `list-template-item-text:${templateId}:${itemId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
            : {}
      commitEntities('patch_list_template_item', { templateId, itemId, patch: normalizedPatch }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const items = updateListTemplateItem(template.items, itemId, (item) => applyPatch(item, normalizedPatch))
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
        mergeOptions,
      )
    },

    addListTemplateItemAlternative(templateId: Id, itemId: Id) {
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      const item = template ? findListTemplateItemLocation(template.items, itemId)?.item : undefined
      if (!item) return null
      const alternative = createListTemplateItemAlternative()
      const alternatives = withEvenShares([...(item.alternatives ?? []), alternative])
      commitEntities('add_list_template_item_alternative', { templateId, itemId, alternative }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: updateListTemplateItem(template.items, itemId, (current) => ({ ...current, alternatives })),
        })),
      )
      return alternative.id
    },

    splitListTemplateItemAlternative(
      templateId: Id,
      itemId: Id,
      alternativeId: Id,
      before: { html: string; text: string },
      after: { html: string; text: string },
    ) {
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      const existing = template ? findListTemplateItemLocation(template.items, itemId)?.item.alternatives ?? [] : []
      if (!existing.some(({ id }) => id === alternativeId)) return null
      const placement = splitPlacementForBeforeText(before)
      const patch = placement === 'before' ? after : before
      const alternative = { ...createListTemplateItemAlternative(), ...(placement === 'before' ? before : after) }
      const alternatives = withEvenShares(insertBeside(existing, alternativeId, patch, alternative, placement))
      commitEntities('split_list_template_item_alternative', { templateId, itemId, alternativeId, alternative }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: updateListTemplateItem(template.items, itemId, (current) => ({ ...current, alternatives })),
        })),
      )
      return alternative.id
    },

    patchListTemplateItemAlternative(
      templateId: Id,
      itemId: Id,
      alternativeId: Id,
      patch: Partial<Omit<ListTemplateItemAlternative, 'id'>>,
      options: TextChangeOptions = {},
    ) {
      // A share can grow only into what the item's own wording still holds.
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      const otherShares = (template ? findListTemplateItemLocation(template.items, itemId)?.item.alternatives ?? [] : [])
        .filter(({ id }) => id !== alternativeId)
        .reduce((sum, alternative) => sum + clampListItemAlternativeShare(alternative.probability), 0)
      const normalizedPatch =
        patch.probability !== undefined
          ? { ...patch, probability: Math.min(clampListItemAlternativeShare(patch.probability), Math.max(0, 100 - otherShares)) }
          : patch
      const isTextPatch = 'text' in patch || 'html' in patch
      const mergeOptions =
        options.mergeKey && options.mergeHistory !== false
          ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
          : isTextPatch && options.mergeHistory !== false
            ? { mergeKey: `list-template-item-alternative-text:${templateId}:${alternativeId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
            : {}
      commitEntities('patch_list_template_item_alternative', { templateId, itemId, alternativeId, patch: normalizedPatch }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const items = updateListTemplateItem(template.items, itemId, (item) => {
            let changed = false
            const alternatives = (item.alternatives ?? []).map((alternative) => {
              if (alternative.id !== alternativeId) return alternative
              const next = applyPatch(alternative, normalizedPatch)
              if (next !== alternative) changed = true
              return next
            })
            return changed ? { ...item, alternatives } : item
          })
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
        mergeOptions,
      )
    },

    deleteListTemplateItemAlternative(templateId: Id, itemId: Id, alternativeId: Id) {
      commitEntities('delete_list_template_item_alternative', { templateId, itemId, alternativeId }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const items = updateListTemplateItem(template.items, itemId, (item) => {
            const alternatives = (item.alternatives ?? []).filter(({ id }) => id !== alternativeId)
            if (alternatives.length === (item.alternatives ?? []).length) return item
            if (alternatives.length > 0) return { ...item, alternatives }
            const { alternatives: _removed, ...rest } = item
            return rest
          })
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    splitListTemplateItem(
      templateId: Id,
      itemId: Id,
      before: Partial<Pick<ListTemplateItem, 'text' | 'html'>>,
      after: { html: string; text: string },
    ) {
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      const probability = findListTemplateItemLocation(template?.items ?? [], itemId)?.item.probability ?? 100
      const placement: 'before' | 'after' = splitPlacementForBeforeText(before) === 'before' ? 'before' : 'after'
      const patch = placement === 'before' ? after : before
      const inserted = placement === 'before' ? before : after
      const insertedProbability = (inserted.text ?? '') === '' ? 100 : probability
      const newItem = {
        ...createListTemplateItem(inserted.text ?? ''),
        html: inserted.html ?? '',
        probability: insertedProbability,
      }

      commitEntities('split_list_template_item', { templateId, itemId, patch, newItem, placement }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const items = splitListTemplateItem(template.items, itemId, patch, newItem, placement)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )

      return newItem.id
    },

    deleteListTemplateItem(templateId: Id, itemId: Id) {
      const archivedAt = nowISO()
      const archivedDate = calendarDateISO()
      const archiveId = createId('archived_list_item')
      commitEntities('delete_list_template_item', { templateId, itemId, archiveId, archivedAt, archivedDate }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...archiveListTemplateItem(template, itemId, false, archiveId, archivedAt, archivedDate),
          updatedAt: archivedAt,
        })),
      )
    },

    deleteListTemplateItemPreservingChildren(templateId: Id, itemId: Id) {
      const archivedAt = nowISO()
      const archivedDate = calendarDateISO()
      const archiveId = createId('archived_list_item')
      commitEntities('delete_list_template_item_preserving_children', { templateId, itemId, archiveId, archivedAt, archivedDate }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...archiveListTemplateItem(template, itemId, true, archiveId, archivedAt, archivedDate),
          updatedAt: archivedAt,
        })),
      )
    },

    backspaceListTemplateItemAtStart(templateId: Id, itemId: Id) {
      if (deferHistoryAction(() => plannerStore.backspaceListTemplateItemAtStart(templateId, itemId))) return null
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      if (!template) return null

      const result = backspaceListTemplateItemAtStartInTree(template.items, itemId)
      if (!result) return null

      commitEntities('backspace_list_template_item_at_start', { templateId, itemId, ...result.operation }, (state) =>
        updateListTemplate(state, templateId, (candidate) =>
          candidate.id === template.id
            ? { ...candidate, updatedAt: nowISO(), items: result.items }
            : candidate,
        ),
      )

      return { focusItemId: result.focusItemId, focusOffset: result.focusOffset }
    },

    copyListTemplateItems(templateId: Id, itemIds: Id[]) {
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      return template ? copyListTemplateItemsFromTree(template.items, itemIds) : []
    },

    cutListTemplateItems(templateId: Id, itemIds: Id[]) {
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      const copiedItems = template ? copyListTemplateItemsFromTree(template.items, itemIds) : []
      if (copiedItems.length === 0) return []

      const rootIds = copiedItems.map((item) => item.id)
      commitEntities('cut_list_template_items', { templateId, itemIds: rootIds }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: deleteListTemplateItems(template.items, rootIds),
        })),
      )
      return copiedItems
    },

    deleteListTemplateItems(templateId: Id, itemIds: Id[]) {
      const template = get(store).listTemplates.find((candidate) => candidate.id === templateId)
      const rootIds = template ? copyListTemplateItemsFromTree(template.items, itemIds).map((item) => item.id) : []
      if (rootIds.length === 0) return []

      const archivedAt = nowISO()
      const archivedDate = calendarDateISO()
      const archiveIds = rootIds.map(() => createId('archived_list_item'))
      commitEntities('delete_list_template_items', { templateId, itemIds: rootIds, archiveIds, archivedAt, archivedDate }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const archivedItems = rootIds.flatMap((itemId, index) => {
            const location = findListTemplateItemLocation(template.items, itemId)
            if (!location || !listTemplateItemHasArchiveContent(location.item)) return []
            return [{
              id: archiveIds[index],
              item: location.item,
              parentId: location.parentId,
              position: location.position,
              archivedAt,
              archivedDate,
            } satisfies ArchivedListTemplateItem]
          })
          return {
            ...template,
            updatedAt: archivedAt,
            items: deleteListTemplateItems(template.items, rootIds),
            archivedItems: [...template.archivedItems, ...archivedItems],
          }
        }),
      )
      return rootIds
    },

    pasteListTemplateItems(
      templateId: Id,
      itemsToPaste: ListTemplateItem[],
      targetId: Id | null,
      placement: 'after' | 'replace',
      listExpansions: TemplateListExpansion[] = [],
      questions: TemplateQuestion[] = [],
    ) {
      if (itemsToPaste.length === 0) return []
      const pastedItems = cloneListTemplateItemsForPaste(itemsToPaste)
      const copiedExpansions: TemplateListExpansion[] = []
      const copiedQuestions: TemplateQuestion[] = []
      const copyChoices = (source: ListTemplateItem[], pasted: ListTemplateItem[]) => source.forEach((item, index) => {
        const question = questions.find(({ id }) => id === item.id)
        if (question) copiedQuestions.push({ ...question, id: pasted[index].id })
        const pastedWordings = [pasted[index], ...(pasted[index].alternatives ?? [])]
        ;[item, ...(item.alternatives ?? [])].forEach((wording, wordingIndex) => {
          const choice = listExpansions.find(({ id }) => id === wording.id)
          if (choice) copiedExpansions.push({ ...choice, id: pastedWordings[wordingIndex].id, listTemplateIds: [...choice.listTemplateIds] })
        })
        copyChoices(item.children, pasted[index].children)
      })
      copyChoices(itemsToPaste, pastedItems)
      const archivedAt = nowISO()
      const archivedDate = calendarDateISO()
      const archiveId = createId('archived_list_item')
      commitEntities('paste_list_template_items', { templateId, targetId, placement, items: pastedItems, archiveId, archivedAt, archivedDate }, (state) => {
        const next = updateListTemplate(state, templateId, (template) => {
          const archivedTemplate = placement === 'replace' && targetId
            ? archiveListTemplateItemSnapshot(template, targetId, archiveId, archivedAt, archivedDate)
            : template
          return {
            ...archivedTemplate,
            updatedAt: archivedAt,
            items: pasteListTemplateItemsIntoTree(template.items, pastedItems, targetId, placement),
          }
        })
        if (next === state) return next
        return {
          ...next,
          templateListExpansions: copiedExpansions.length === 0 ? next.templateListExpansions : [...next.templateListExpansions, ...copiedExpansions],
          templateQuestions: copiedQuestions.length === 0 ? next.templateQuestions : [...next.templateQuestions, ...copiedQuestions],
        }
      })
      return pastedItems.map((item) => item.id)
    },

    restoreArchivedListTemplateItem(templateId: Id, archiveId: Id) {
      commitEntities('restore_archived_list_template_item', { templateId, archiveId }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const archived = template.archivedItems.find((entry) => entry.id === archiveId)
          if (!archived) return template

          const restoredItem = listTemplateItemIdExists(template.items, archived.item.id)
            ? cloneListTemplateItemWithFreshIds(archived.item)
            : archived.item
          const items = insertListTemplateItemAt(
            template.items,
            archived.parentId,
            archived.position,
            restoredItem,
          )
          return {
            ...template,
            updatedAt: nowISO(),
            items,
            archivedItems: template.archivedItems.filter((entry) => entry.id !== archiveId),
          }
        }),
      )
    },

    permanentlyDeleteArchivedListTemplateItem(templateId: Id, archiveId: Id) {
      commitEntities('delete_archived_list_template_item', { templateId, archiveId }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          if (!template.archivedItems.some((entry) => entry.id === archiveId)) return template
          return {
            ...template,
            updatedAt: nowISO(),
            archivedItems: template.archivedItems.filter((entry) => entry.id !== archiveId),
          }
        }),
      )
    },

    moveListTemplateItemsWithinLevel(templateId: Id, itemIds: Id[], direction: 'up' | 'down') {
      commitEntities('move_list_template_items_within_level', { templateId, itemIds, direction }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: moveListTemplateItemsWithinLevelInTree(template.items, itemIds, direction),
        })),
      )
    },

    indentListTemplateItems(templateId: Id, itemIds: Id[]) {
      commitEntities('indent_list_template_items', { templateId, itemIds }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: indentListTemplateItemsInTree(template.items, itemIds),
        })),
      )
    },

    outdentListTemplateItems(templateId: Id, itemIds: Id[]) {
      commitEntities('outdent_list_template_items', { templateId, itemIds }, (state) =>
        updateListTemplate(state, templateId, (template) => ({
          ...template,
          updatedAt: nowISO(),
          items: outdentListTemplateItemsInTree(template.items, itemIds),
        })),
      )
    },

    shuffleListTemplateItems(templateId: Id) {
      commitEntities('shuffle_list_template_items', { templateId }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          if (template.items.length < 2) return template
          const items = [...template.items]
          // Shuffle the top-level groups together with their nested rows.
          do {
            for (let index = items.length - 1; index > 0; index--) {
              const other = Math.floor(Math.random() * (index + 1))
              const item = items[index]
              items[index] = items[other]
              items[other] = item
            }
          } while (items.every((item, index) => item === template.items[index]))
          return { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    moveListTemplateItem(templateId: Id, sourceId: Id, targetId: Id, placement: 'before' | 'after' | 'inside') {
      commitEntities('move_list_template_item', { templateId, sourceId, targetId, placement }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const items = moveListTemplateItem(template.items, sourceId, targetId, placement)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    moveListTemplateItemWithinLevel(templateId: Id, itemId: Id, direction: 'up' | 'down') {
      commitEntities('move_list_template_item_within_level', { templateId, itemId, direction }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const items = moveListTemplateItemWithinLevel(template.items, itemId, direction)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    outdentListTemplateItem(templateId: Id, itemId: Id) {
      commitEntities('outdent_list_template_item', { templateId, itemId }, (state) =>
        updateListTemplate(state, templateId, (template) => {
          const items = outdentListTemplateItemInTree(template.items, itemId)
          return items === template.items ? template : { ...template, updatedAt: nowISO(), items }
        }),
      )
    },

    // ---- List instances (reuse PlanItem tree functions) ----

    ensureListForDate(listTemplateId: Id, date: string, quizAnswers: TemplateQuizAnswers = {}): Id | null {
      const current = get(store)
      const existing = current.lists.find((list) => list.listTemplateId === listTemplateId && list.date === date)
      if (existing) return existing.id

      const template = current.listTemplates.find((candidate) => candidate.id === listTemplateId)
      if (!template) return null

      const notifications: TaskNotification[] = []
      const generated = generateListFromTemplate(
        template,
        date,
        notifications,
        quizAnswers,
        current.listTemplates,
        current.templateListExpansions,
      )
      commitEntities('generate_list', { listTemplateId, date, generated }, (state) => {
        if (state.lists.some((list) => list.listTemplateId === listTemplateId && list.date === date)) return state
        return { ...state, lists: [...state.lists, generated], taskNotifications: [...state.taskNotifications, ...notifications] }
      })

      return generated.id
    },

    addRootListItem(listId: Id) {
      const item = createPlanItem()
      commitEntities('add_list_item', { listId, parentId: null, item }, (state) =>
        updateList(state, listId, (list) => ({ ...list, items: addPlanItem(list.items, null, item) })),
      )
    },

    patchListItem(listId: Id, itemId: Id, patch: Partial<Omit<PlanItem, 'id' | 'children'>>, options: TextChangeOptions = {}) {
      const isTextPatch = 'text' in patch || 'html' in patch
      const mergeOptions =
        options.mergeKey && options.mergeHistory !== false
          ? { mergeKey: options.mergeKey, mergeWindowMs: options.mergeWindowMs ?? TEXT_MERGE_WINDOW_MS }
          : isTextPatch && options.mergeHistory !== false
            ? { mergeKey: `list-item-text:${listId}:${itemId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS }
            : {}
      commitEntities('patch_list_item', { listId, itemId, patch }, (state) =>
        updateList(state, listId, (list) => {
          const items = updatePlanItem(list.items, itemId, (item) =>
            withListCompletionTime(list.createdAt, item, applyPatch(item, patch), Date.now()),
          )
          return items === list.items ? list : { ...list, items }
        }),
        mergeOptions,
      )
    },

    splitListItem(
      listId: Id,
      itemId: Id,
      before: Partial<Omit<PlanItem, 'id' | 'children'>>,
      after: { html: string; text: string },
    ) {
      let placement = splitPlacementForBeforeText(before)
      const patch = placement === 'before' ? after : before
      const inserted = placement === 'before' ? before : after
      let moveChildrenToNewItem = shouldMoveChildrenToSplitItem(before, after)

      const newItem = { ...createPlanItem(inserted.text ?? ''), html: inserted.html ?? '' }

      commitEntities('split_list_item', { listId, itemId, patch, newItem, placement, moveChildrenToNewItem }, (state) =>
        updateList(state, listId, (list) => {
          const items = splitPlanItem(list.items, itemId, patch, newItem, placement, moveChildrenToNewItem)
          return items === list.items ? list : { ...list, items }
        }),
      )

      return newItem.id
    },

    deleteListItem(listId: Id, itemId: Id) {
      commitEntities('delete_list_item', { listId, itemId }, (state) =>
        updateList(state, listId, (list) => ({ ...list, items: deletePlanItem(list.items, itemId) })),
      )
    },

    deleteListItemPreservingChildren(listId: Id, itemId: Id) {
      commitEntities('delete_list_item_preserving_children', { listId, itemId }, (state) =>
        updateList(state, listId, (list) => ({
          ...list,
          items: deletePlanItemPreservingChildren(list.items, itemId),
        })),
      )
    },

    backspaceListItemAtStart(listId: Id, itemId: Id) {
      if (deferHistoryAction(() => plannerStore.backspaceListItemAtStart(listId, itemId))) return null
      const list = get(store).lists.find((candidate) => candidate.id === listId)
      if (!list) return null

      const result = backspacePlanItemAtStartInTree(list.items, itemId)
      if (!result) return null

      commitEntities('backspace_list_item_at_start', { listId, itemId, ...result.operation }, (state) =>
        updateList(state, listId, (candidate) =>
          candidate.id === list.id ? { ...candidate, items: result.items } : candidate,
        ),
      )

      return { focusItemId: result.focusItemId, focusOffset: result.focusOffset }
    },

    moveListItem(listId: Id, sourceId: Id, targetId: Id, placement: 'before' | 'after' | 'inside') {
      commitEntities('move_list_item', { listId, sourceId, targetId, placement }, (state) =>
        updateList(state, listId, (list) => ({ ...list, items: movePlanItem(list.items, sourceId, targetId, placement) })),
      )
    },

    moveListItemWithinLevel(listId: Id, itemId: Id, direction: 'up' | 'down') {
      commitEntities('move_list_item_within_level', { listId, itemId, direction }, (state) =>
        updateList(state, listId, (list) => ({ ...list, items: movePlanItemWithinLevel(list.items, itemId, direction) })),
      )
    },

    outdentListItem(listId: Id, itemId: Id) {
      commitEntities('outdent_list_item', { listId, itemId }, (state) =>
        updateList(state, listId, (list) => {
          const items = outdentPlanItemInTree(list.items, itemId)
          return items === list.items ? list : { ...list, items }
        }),
      )
    },

    // ---- Metrics ----

    addMetric() {
      const metric = createMetric()
      commitEntities('add_metric', { metricId: metric.id }, (state) => ({ ...state, metrics: [...state.metrics, metric] }))
      return metric.id
    },

    deleteMetric(metricId: Id) {
      commitEntities('delete_metric', { metricId }, (state) => ({
        ...state,
        metrics: state.metrics.filter((metric) => metric.id !== metricId),
        metricEntries: state.metricEntries.filter((entry) => entry.metricId !== metricId),
      }))
    },

    setMetricArchived(metricId: Id, archived: boolean) {
      commitEntities(archived ? 'archive_metric' : 'unarchive_metric', { metricId }, (state) =>
        updateMetric(state, metricId, (metric) => {
          if (Boolean(metric.archivedAt) === archived) return metric
          if (archived) return { ...metric, archivedAt: nowISO(), updatedAt: nowISO() }
          const { archivedAt: _archivedAt, ...rest } = metric
          return { ...rest, updatedAt: nowISO() }
        }),
      )
    },

    renameMetric(metricId: Id, name: string) {
      commitEntities(
        'rename_metric',
        { metricId, name },
        (state) => updateMetric(state, metricId, (metric) => ({ ...metric, name, updatedAt: nowISO() })),
        { mergeKey: `metric-name:${metricId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    addMetricQuestion(metricId: Id) {
      const question = createMetricQuestion('')
      commitEntities('add_metric_question', { metricId, question }, (state) =>
        updateMetric(state, metricId, (metric) => ({
          ...metric,
          updatedAt: nowISO(),
          questions: [...metric.questions, question],
        })),
      )
      return question.id
    },

    splitMetricQuestion(
      metricId: Id,
      questionId: Id,
      before: Pick<MetricQuestion, 'prompt' | 'html'>,
      after: Pick<MetricQuestion, 'prompt' | 'html'>,
    ) {
      const currentQuestion = get(store).metrics
        .find((metric) => metric.id === metricId)
        ?.questions.find((question) => question.id === questionId)
      if (!currentQuestion) return ''

      const question = {
        ...createMetricQuestion(after.prompt, currentQuestion.type),
        html: after.html,
      }
      commitEntities('split_metric_question', { metricId, questionId, before, question }, (state) =>
        updateMetric(state, metricId, (metric) => {
          const index = metric.questions.findIndex((candidate) => candidate.id === questionId)
          if (index === -1) return metric
          const questions = [...metric.questions]
          questions.splice(index, 1, { ...questions[index], ...before }, question)
          return { ...metric, updatedAt: nowISO(), questions }
        }),
      )
      return question.id
    },

    patchMetricQuestion(metricId: Id, questionId: Id, patch: Partial<Pick<MetricQuestion, 'prompt' | 'html' | 'type'>>) {
      const isTextPatch = 'prompt' in patch
      commitEntities(
        'patch_metric_question',
        { metricId, questionId, patch },
        (state) =>
          updateMetric(state, metricId, (metric) => {
            let changed = false
            const questions = metric.questions.map((question) => {
              if (question.id !== questionId) return question
              const next = applyPatch(question, patch)
              if (next !== question) changed = true
              return next
            })
            return changed ? { ...metric, updatedAt: nowISO(), questions } : metric
          }),
        isTextPatch ? { mergeKey: `metric-question-text:${metricId}:${questionId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS } : {},
      )
    },

    deleteMetricQuestion(metricId: Id, questionId: Id) {
      commitEntities('delete_metric_question', { metricId, questionId }, (state) =>
        updateMetric(state, metricId, (metric) => ({
          ...metric,
          updatedAt: nowISO(),
          questions: metric.questions.filter((question) => question.id !== questionId),
        })),
      )
    },

    moveMetricQuestion(metricId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) {
      commitEntities('move_metric_question', { metricId, sourceId, targetId, placement }, (state) =>
        updateMetric(state, metricId, (metric) => {
          if (sourceId === targetId) return metric
          const source = metric.questions.find((question) => question.id === sourceId)
          if (!source || !metric.questions.some((question) => question.id === targetId)) return metric

          const questions = metric.questions.filter((question) => question.id !== sourceId)
          const targetIndex = questions.findIndex((question) => question.id === targetId)
          questions.splice(targetIndex + (placement === 'before' ? 0 : 1), 0, source)
          return { ...metric, updatedAt: nowISO(), questions }
        }),
      )
    },

    upsertMetricAnswer(metricId: Id, date: string, questionId: Id, value: string) {
      commitEntities(
        'upsert_metric_answer',
        { metricId, date, questionId, value },
        (state) => {
          const existing = state.metricEntries.find((entry) => entry.metricId === metricId && entry.date === date)
          if (!existing) {
            const entry = { ...createMetricEntry(metricId, date), answers: [{ questionId, value }] }
            return { ...state, metricEntries: [...state.metricEntries, entry] }
          }
          const answers = existing.answers.some((answer) => answer.questionId === questionId)
            ? existing.answers.map((answer) => (answer.questionId === questionId ? { ...answer, value } : answer))
            : [...existing.answers, { questionId, value }]
          const nextEntry = { ...existing, answers, updatedAt: nowISO() }
          return { ...state, metricEntries: state.metricEntries.map((entry) => (entry === existing ? nextEntry : entry)) }
        },
        { mergeKey: `metric-answer:${metricId}:${date}:${questionId}`, mergeWindowMs: TEXT_MERGE_WINDOW_MS },
      )
    },

    bulkImportMetricEntries(metricId: Id, rows: { date: string; answers: { questionId: Id; value: string }[] }[]) {
      if (rows.length === 0) return
      commitEntities('bulk_import_metric_entries', { metricId, count: rows.length }, (state) => {
        let metricEntries = state.metricEntries
        for (const row of rows) {
          const existing = metricEntries.find((entry) => entry.metricId === metricId && entry.date === row.date)
          if (existing) {
            const merged = new Map(existing.answers.map((answer) => [answer.questionId, answer.value]))
            for (const answer of row.answers) merged.set(answer.questionId, answer.value)
            const nextEntry = {
              ...existing,
              answers: [...merged].map(([questionId, value]) => ({ questionId, value })),
              updatedAt: nowISO(),
            }
            metricEntries = metricEntries.map((entry) => (entry === existing ? nextEntry : entry))
          } else {
            const entry = { ...createMetricEntry(metricId, row.date), answers: row.answers.map((answer) => ({ ...answer })) }
            metricEntries = [...metricEntries, entry]
          }
        }
        return metricEntries === state.metricEntries ? state : { ...state, metricEntries }
      })
    },

    async undo(): Promise<string | null> {
      if (isTauri()) return withNativeHistory(async () => {
        await flushOperations()
        const expected = undoStack.at(-1)
        const resultJson = await invoke<string | null>('undo_last_operation', {
          expectedOperationId: expected?.operationId ?? null,
        })
        const result = parseBackendHistoryResult(resultJson)
        if (!result) {
          undoStack = []
          redoStack = []
          redoAvailableState.set(false)
          return null
        }

        const operationType = result.operationId === expected?.operationId
          ? expected.operationType
          : result.operationType ?? result.state?.operations.find((operation) => operation.id === result.operationId)?.type ?? 'history'
        lastOperationMergeKey = null
        if (expected && result.operationId === expected.operationId && result.state === null) {
          undoStack.pop()
          redoStack.push(expected)
          store.update((current) => stateFromNativeHistoryEntry(current, expected.before, expected.after, result.localSequence))
        } else if (result.state) {
          const parsed = parseStoredState(JSON.stringify(result.state))
          if (parsed) {
            undoStack = []
            redoStack = []
            store.update((current) => ({ ...parsed, historyRevision: current.historyRevision + 1 }))
          }
        }
        if (result.state) knownNativeRevision = result.revision ?? null
        else advanceKnownNativeRevision(result.previousRevision, result.revision)
        redoAvailableState.set(result.canRedo)
        notifyPersistedOperation()
        return operationType
      })

      let operationToPersist: Operation | null = null
      let operationType: string | null = null

      store.update((state) => {
        const entry = undoStack.pop()
        if (!entry) return state

        operationType = entry.operationType
        redoStack.push(entry)
        lastOperationMergeKey = null
        const next = applyHistorySnapshot(state, entry.before, 'history_undo', entry)
        operationToPersist = next.operations.at(-1) ?? null
        return next
      })

      if (operationToPersist) queueOperationPersistence(operationToPersist)
      redoAvailableState.set(redoStack.length > 0)
      return operationType
    },

    async redo(): Promise<boolean> {
      if (isTauri()) return withNativeHistory(async () => {
        await flushOperations()
        const expected = redoStack.at(-1)
        const resultJson = await invoke<string | null>('redo_last_operation', {
          expectedOperationId: expected?.operationId ?? null,
        })
        const result = parseBackendHistoryResult(resultJson)
        if (!result) {
          undoStack = []
          redoStack = []
          redoAvailableState.set(false)
          return false
        }

        lastOperationMergeKey = null
        if (expected && result.operationId === expected.operationId && result.state === null) {
          redoStack.pop()
          undoStack.push(expected)
          store.update((current) => stateFromNativeHistoryEntry(current, expected.after, expected.before, result.localSequence))
        } else if (result.state) {
          const parsed = parseStoredState(JSON.stringify(result.state))
          if (parsed) {
            undoStack = []
            redoStack = []
            store.update((current) => ({ ...parsed, historyRevision: current.historyRevision + 1 }))
          }
        }
        if (result.state) knownNativeRevision = result.revision ?? null
        else advanceKnownNativeRevision(result.previousRevision, result.revision)
        redoAvailableState.set(result.canRedo)
        notifyPersistedOperation()
        return true
      })

      let operationToPersist: Operation | null = null

      store.update((state) => {
        const entry = redoStack.pop()
        if (!entry) return state

        undoStack.push(entry)
        lastOperationMergeKey = null
        const next = applyHistorySnapshot(state, entry.after, 'history_redo', entry)
        operationToPersist = next.operations.at(-1) ?? null
        return next
      })

      if (operationToPersist) queueOperationPersistence(operationToPersist)
      redoAvailableState.set(redoStack.length > 0)
      return operationToPersist !== null
    },

    async restoreRecoveryEntry(historyId: string): Promise<boolean> {
      if (!isTauri()) return false

      return withNativeHistory(async () => {
        await flushOperations()
        const stateJson = await invoke<string | null>('restore_recovery_entry', { historyId })
        const parsed = parseStoredState(stateJson)
        knownNativeRevision = null
        nativeFingerprints = null
        if (!parsed) return false

        lastOperationMergeKey = null
        undoStack = []
        redoStack = []
        redoAvailableState.set(false)
        store.update((current) => ({ ...parsed, historyRevision: current.historyRevision + 1 }))
        notifyPersistedOperation()
        return true
      })
    },

    async flushPendingOperations(): Promise<void> {
      if (!isTauri()) return
      await waitForNativeHistory()
      await flushOperations()
    },

    async reloadFromBackend(): Promise<void> {
      if (!isTauri()) return
      await requestStableBackendReload()
    },
  }
}

function parseBackendHistoryResult(raw: string | null): BackendHistoryResult | null {
  if (!raw) return null
  try {
    const result = JSON.parse(raw) as Partial<BackendHistoryResult>
    if (
      typeof result.operationId !== 'string' ||
      typeof result.localSequence !== 'number' ||
      !Number.isSafeInteger(result.localSequence) ||
      typeof result.canRedo !== 'boolean' ||
      (result.state !== null && (typeof result.state !== 'object' || result.state === undefined))
    ) {
      return null
    }
    return result as BackendHistoryResult
  } catch {
    return null
  }
}

function stateFromNativeHistoryEntry(current: AppState, snapshot: AppState, opposite: AppState, localSequence: number): AppState {
  return {
    ...snapshot,
    images: current.images,
    deviceId: current.deviceId,
    localSequence,
    // Preferences, day generation progress, task collapse and Situate may
    // have changed after this history entry was recorded.
    // Native undo never rewinds them, except collapses the entry itself set.
    preferences: current.preferences,
    dayGenerations: current.dayGenerations,
    situateRules: current.situateRules,
    todayTaskCollapses: historyTodayTaskCollapses(current, snapshot, opposite),
    activePlanDate: current.activePlanDate,
    operations: [],
    historyRevision: current.historyRevision + 1,
  }
}

// Fields a native history snapshot restores; stateFromNativeHistoryEntry
// keeps the rest current.
const NATIVE_HISTORY_KEPT_FIELDS = new Set<string>(['images', 'deviceId', 'localSequence', 'preferences', 'dayGenerations', 'situateRules', 'todayTaskCollapses', 'activePlanDate', 'operations', 'historyRevision'])

function changesNativeHistoryContent(before: AppState, after: AppState): boolean {
  return (Object.keys(after) as (keyof AppState)[]).some((key) => !NATIVE_HISTORY_KEPT_FIELDS.has(key) && before[key] !== after[key])
}

function applyPatch<T extends object>(target: T, patch: Partial<Record<keyof T, unknown>>): T {
  const changed = (Object.entries(patch) as Array<[keyof T, unknown]>).some(([key, value]) => target[key] !== value)
  return changed ? ({ ...target, ...patch } as T) : target
}

// Undo keeps later collapse changes and rewinds only the records the entry
// itself changed (Option+F's fold), as native entity undo does.
function historyTodayTaskCollapses(current: AppState, target: AppState, opposite: AppState): AppState['todayTaskCollapses'] {
  if (target.todayTaskCollapses === opposite.todayTaskCollapses) return current.todayTaskCollapses
  const wanted = new Map(target.todayTaskCollapses.map(record => [record.id, record]))
  const other = new Map(opposite.todayTaskCollapses.map(record => [record.id, record]))
  const touched = [...new Set([...wanted.keys(), ...other.keys()])]
    .filter(id => wanted.get(id)?.collapsed !== other.get(id)?.collapsed || wanted.has(id) !== other.has(id))
  if (!touched.length) return current.todayTaskCollapses
  const records = new Map(current.todayTaskCollapses.map(record => [record.id, record]))
  for (const id of touched) {
    const record = wanted.get(id)
    if (record) records.set(id, record)
    else records.delete(id)
  }
  return [...records.values()]
}

function applyHistorySnapshot(current: AppState, entryState: AppState, type: string, entry: HistoryEntry): AppState {
  const sequence = current.localSequence + 1
  const snapshot = {
    ...entryState,
    dayGenerations: current.dayGenerations,
    situateRules: current.situateRules,
    todayTaskCollapses: historyTodayTaskCollapses(current, entryState, entryState === entry.before ? entry.after : entry.before),
  }

  return {
    ...snapshot,
    images: current.images,
    deviceId: current.deviceId,
    localSequence: sequence,
    activePlanDate: current.activePlanDate,
    operations: [
      ...current.operations,
      {
        id: `op_${current.deviceId}_${sequence}`,
        deviceId: current.deviceId,
        sequence,
        type,
        timestamp: nowISO(),
        payload: {
          mergeKey: entry.mergeKey,
          state: { ...snapshot, activePlanDate: '' },
        },
      },
    ],
    historyRevision: current.historyRevision + 1,
  }
}

function recordHistory(
  before: AppState,
  after: AppState,
  operationId: string,
  operationType: string,
  options: CommitOptions,
  historyGroup: string,
  now: number,
): void {
  const mergeKey = options.mergeKey ?? null
  const last = undoStack.at(-1)
  recordedHistoryChanges += 1
  // Native history operations are already durable in SQLite. Keeping their
  // ever-growing in-memory operation arrays would turn the snapshot cache into
  // quadratic memory use during a long session.
  const historyBefore = isTauri() ? { ...before, operations: [] } : before
  const historyAfter = isTauri() ? { ...after, operations: [] } : after

  if (last && last.historyGroup === historyGroup) {
    last.after = historyAfter
    last.operationId = operationId
    last.operationType = operationType
    last.updatedAt = now
  } else {
    undoStack.push({ operationId, operationType, historyGroup, before: historyBefore, after: historyAfter, mergeKey, updatedAt: now })
    if (undoStack.length > MAX_HISTORY_ENTRIES) undoStack = undoStack.slice(-MAX_HISTORY_ENTRIES)
  }

  redoStack = []
  redoAvailableState.set(false)
}

type ProjectStatus = 'open' | 'completed' | 'archived'

function updateProjectRecord(state: AppState, projectId: Id, updater: (project: Project) => Project): AppState {
  const project = state.projects.find(({ id }) => id === projectId)
  if (!project) return state
  const next = updater(project)
  return next === project ? state : { ...state, projects: state.projects.map((candidate) => candidate === project ? next : candidate) }
}

function withEditedTasks(project: Project, items: PlanItem[]): Project {
  return items === projectTasks(project) ? project : { ...withProjectTasks(project, items), updatedAt: nowISO() }
}

// Like Today: finishing a task finishes its subtasks, and a parent whose
// subtasks are all done is done. The project itself is only finished by hand.
function completeTasks(items: PlanItem[], itemIds: Id[]): PlanItem[] {
  return completePlanItemAncestors(completePlanItemDescendants(items, itemIds).items, itemIds).items
}

function withProjectDone(project: Project, done: boolean): Project {
  if (done === Boolean(project.completedAt)) return project
  const items = projectTasks(project)
  const tasks = done ? withEditedTasks(project, completePlanItemDescendants([{ ...projectRootTask(project), children: items }], [project.id]).items[0]!.children) : project
  return withProjectStatus(tasks, done ? 'completed' : 'open', nowISO())
}

function withProjectStatus(project: Project, status: ProjectStatus, timestamp: string): Project {
  const next = status === 'open' ? migrateProjectSelection(project, timestamp) : endProjectSelection(project, timestamp, status)
  const { completedAt: _completedAt, archivedAt: _archivedAt, ...rest } = next
  return {
    ...rest,
    archived: status === 'archived',
    ...(status === 'completed' ? { completedAt: project.completedAt ?? timestamp } : {}),
    ...(status === 'archived' && project.completedAt ? { completedAt: project.completedAt } : {}),
    ...(status === 'archived' ? { archivedAt: project.archivedAt ?? timestamp } : {}),
    updatedAt: timestamp,
  }
}

// How a tree under one fixed top-level task is read and written.
type RootedTree = {
  root: (state: AppState, rootId: Id) => PlanItem | undefined
  patchRoot: (state: AppState, rootId: Id, patch: Partial<Pick<PlanItem, 'text' | 'html' | 'done'>>) => AppState
  editChildren: (state: AppState, rootId: Id, edit: (items: PlanItem[]) => PlanItem[]) => AppState
}

const projectTree: RootedTree = {
  root(state, projectId) {
    const project = state.projects.find(({ id }) => id === projectId)
    return project && projectRootTask(project)
  },
  patchRoot: (state, projectId, patch) => updateProjectRecord(state, projectId, (project) => {
    const name = patch.text?.trim()
    const renamed = name ? applyPatch(project, { name, nameHtml: patch.html ?? escapeHTML(name) }) : project
    const touched = renamed === project ? project : { ...renamed, updatedAt: nowISO() }
    return patch.done === undefined ? touched : withProjectDone(touched, patch.done)
  }),
  editChildren: (state, projectId, edit) =>
    updateProjectRecord(state, projectId, (project) => withEditedTasks(project, edit(projectTasks(project)))),
}

const ideaTree: RootedTree = {
  root: (state, ideaId) => findIdea(state.ideaBuckets, ideaId)?.item,
  // An idea keeps its text rather than going blank.
  patchRoot: (state, ideaId, { text, html, done }) => updateIdea(state, ideaId, (idea) => applyPatch(idea, {
    ...(text !== undefined && hasTextOrImage(text, html ?? '') ? { text, html: html ?? escapeHTML(text) } : {}),
    ...(done === undefined ? {} : { done }),
  })),
  editChildren: (state, ideaId, edit) => updateIdea(state, ideaId, (idea) => {
    const children = edit(idea.children)
    return children === idea.children ? idea : { ...idea, children }
  }),
}

function updateIdea(state: AppState, ideaId: Id, updater: (idea: IdeaItem) => IdeaItem): AppState {
  const found = findIdea(state.ideaBuckets, ideaId)
  if (!found) return state
  const next = updater(found.item)
  return next === found.item ? state : updateIdeaGroup(state, found.group.kind, (group) =>
    ({ ...group, items: group.items.map((item) => item === found.item ? next : item) }))
}

function updatePlan(state: AppState, planId: Id, updater: (plan: DailyPlan) => DailyPlan): AppState {
  let changed = false
  const plans = state.plans.map((plan) => {
    if (plan.id !== planId) return plan
    const nextPlan = updater(plan)
    if (nextPlan !== plan) changed = true
    return nextPlan
  })

  return changed ? { ...state, plans } : state
}

function updateTemplate(state: AppState, templateId: Id, updater: (template: AppState['templates'][number]) => AppState['templates'][number]): AppState {
  let changed = false
  const templates = state.templates.map((template) => {
    if (template.id !== templateId) return template
    const nextTemplate = updater(template)
    if (nextTemplate !== template) changed = true
    return nextTemplate
  })

  return changed ? { ...state, templates } : state
}

function updateListTemplate(state: AppState, templateId: Id, updater: (template: ListTemplate) => ListTemplate): AppState {
  let changed = false
  const listTemplates = state.listTemplates.map((template) => {
    if (template.id !== templateId) return template
    const nextTemplate = updater(template)
    if (nextTemplate !== template) changed = true
    return nextTemplate
  })

  return changed ? { ...state, listTemplates } : state
}

function findTemplateOption(items: TemplateItem[], optionId: Id): TemplateOption | null {
  for (const item of items) {
    const option = item.options.find((candidate) => candidate.id === optionId)
    if (option) return option
    const child = findTemplateOption(item.children, optionId)
    if (child) return child
  }
  return null
}

type ListTemplateItemLocation = {
  item: ListTemplateItem
  parentId: Id | null
  position: number
}

function findListTemplateItemLocation(
  items: ListTemplateItem[],
  itemId: Id,
  parentId: Id | null = null,
): ListTemplateItemLocation | null {
  for (let position = 0; position < items.length; position += 1) {
    const item = items[position]
    if (item.id === itemId) return { item, parentId, position }
    const child = findListTemplateItemLocation(item.children, itemId, item.id)
    if (child) return child
  }
  return null
}

function listTemplateItemHasArchiveContent(item: ListTemplateItem): boolean {
  return item.text.trim() !== '' || htmlToPlainText(item.html).trim() !== '' || item.children.length > 0
}

function archiveListTemplateItemSnapshot(
  template: ListTemplate,
  itemId: Id,
  archiveId: Id,
  archivedAt: string,
  archivedDate: string,
  preserveChildren = false,
): ListTemplate {
  const location = findListTemplateItemLocation(template.items, itemId)
  if (!location) return template

  const snapshot = preserveChildren ? { ...location.item, children: [] } : location.item
  if (!listTemplateItemHasArchiveContent(snapshot)) return template

  const archived: ArchivedListTemplateItem = {
    id: archiveId,
    item: snapshot,
    parentId: location.parentId,
    position: location.position,
    archivedAt,
    archivedDate,
  }
  return { ...template, archivedItems: [...template.archivedItems, archived] }
}

function archiveListTemplateItem(
  template: ListTemplate,
  itemId: Id,
  preserveChildren: boolean,
  archiveId: Id,
  archivedAt: string,
  archivedDate: string,
): ListTemplate {
  const archived = archiveListTemplateItemSnapshot(
    template,
    itemId,
    archiveId,
    archivedAt,
    archivedDate,
    preserveChildren,
  )
  return {
    ...archived,
    items: preserveChildren
      ? deleteListTemplateItemPreservingChildren(template.items, itemId)
      : deleteListTemplateItem(template.items, itemId),
  }
}

function listTemplateItemIdExists(items: ListTemplateItem[], itemId: Id): boolean {
  return items.some((item) => item.id === itemId || listTemplateItemIdExists(item.children, itemId))
}

function cloneListTemplateItemWithFreshIds(item: ListTemplateItem): ListTemplateItem {
  return {
    ...item,
    id: createId('list_item'),
    ...(item.alternatives ? { alternatives: cloneListTemplateItemAlternatives(item.alternatives) } : {}),
    children: item.children.map(cloneListTemplateItemWithFreshIds),
  }
}

function insertListTemplateItemAt(
  items: ListTemplateItem[],
  parentId: Id | null,
  position: number,
  item: ListTemplateItem,
): ListTemplateItem[] {
  if (!parentId) {
    const insertion = Math.min(Math.max(0, position), items.length)
    return [...items.slice(0, insertion), item, ...items.slice(insertion)]
  }

  const nested = insertListTemplateItemAtExistingParent(items, parentId, position, item)
  return nested === items ? [...items, item] : nested
}

function insertListTemplateItemAtExistingParent(
  items: ListTemplateItem[],
  parentId: Id,
  position: number,
  item: ListTemplateItem,
): ListTemplateItem[] {
  for (let index = 0; index < items.length; index += 1) {
    const candidate = items[index]
    if (candidate.id === parentId) {
      const insertion = Math.min(Math.max(0, position), candidate.children.length)
      return [
        ...items.slice(0, index),
        {
          ...candidate,
          children: [
            ...candidate.children.slice(0, insertion),
            item,
            ...candidate.children.slice(insertion),
          ],
        },
        ...items.slice(index + 1),
      ]
    }

    const children = insertListTemplateItemAtExistingParent(candidate.children, parentId, position, item)
    if (children !== candidate.children) {
      return [
        ...items.slice(0, index),
        { ...candidate, children },
        ...items.slice(index + 1),
      ]
    }
  }
  return items
}

type NoteDocumentCollection = 'notes' | 'projectHistoryNotes'
type NoteDocument = { id: Id; items: NoteItem[]; updatedAt: string }
const NOTE_DOCUMENT_ACTIONS: Record<NoteDocumentCollection, string> = { notes: 'note', projectHistoryNotes: 'project_history_note' }

function updateNoteDocument(state: AppState, collection: NoteDocumentCollection, noteId: Id, updater: <T extends NoteDocument>(note: T) => T): AppState {
  let changed = false
  const documents = (state[collection] as NoteDocument[]).map((note) => {
    if (note.id !== noteId) return note
    const next = updater(note)
    if (next !== note) changed = true
    return next
  })
  return changed ? { ...state, [collection]: documents } : state
}

function updateNote(state: AppState, noteId: Id, updater: (note: Note) => Note): AppState {
  let changed = false
  const notes = state.notes.map((note) => {
    if (note.id !== noteId) return note
    const nextNote = updater(note)
    if (nextNote !== note) changed = true
    return nextNote
  })
  return changed ? { ...state, notes } : state
}

// Moves a root-level idea to the end of a group, or the top of Trash, clearing its day reservation.
// The timestamp restarts the Trash countdown and records when the decision was made.
function moveIdeaInState(state: AppState, itemId: Id, kind: IdeaGroupKind): AppState {
  const found = findIdea(state.ideaBuckets, itemId)
  if (!found) return state
  const { dayAssignmentDate: _dayAssignmentDate, ...unassigned } = found.item
  const item: IdeaItem = { ...unassigned, bucketedAt: nowISO() }
  const removed = updateIdeaGroup(state, found.group.kind, (group) => ({ ...group, items: group.items.filter((candidate) => candidate.id !== itemId) }))
  return updateIdeaGroup(removed, kind, (group) => kind === 'trash' ? withNewIdeas(group, [item]) : { ...group, items: [...group.items, item] })
}

// Only Trash can discard an idea. Row deletion elsewhere retains its content,
// including nested ideas; preserving children leaves them at their original level.
// Blank rows hold nothing worth keeping, so they are discarded outright.
function deleteOrTrashIdea(state: AppState, groupId: Id, itemId: Id, preserveChildren: boolean): AppState {
  const group = state.ideaBuckets.find((candidate) => candidate.id === groupId)
  const item = group && findPlanItem(group.items, itemId)
  if (!group || !item) return state
  const remove = preserveChildren ? deletePlanItemPreservingChildren : deletePlanItem
  const removed = updateIdeaGroupById(state, groupId, (candidate) => ({ ...candidate, items: remove(candidate.items, itemId) }))
  const children = preserveChildren ? [] : item.children
  if (group.kind === 'trash' || (isPlanItemTextEmpty(item) && children.length === 0)) return removed
  const { dayAssignmentDate: _dayAssignmentDate, ...unassigned } = item as IdeaItem
  const trashed: IdeaItem = { ...unassigned, children, bucketedAt: nowISO() }
  return updateIdeaGroup(removed, 'trash', (trash) => withNewIdeas(trash, [trashed]))
}

// Proposition Party and Trash grow from the top; the other groups grow from the bottom.
function withNewIdeas(group: IdeaGroup, items: IdeaItem[]): IdeaGroup {
  return { ...group, items: group.kind === 'proposition' || group.kind === 'trash' ? [...items, ...group.items] : [...group.items, ...items] }
}

// Idea groups are fixed records created on first write, so missing ones are
// materialized empty before the updater runs.
function updateIdeaGroup(state: AppState, kind: IdeaGroupKind, updater: (group: IdeaGroup) => IdeaGroup): AppState {
  const id = ideaGroupId(kind)
  const existing = state.ideaBuckets.find((group) => group.id === id)
  const group = existing ?? { id, kind, items: [] }
  const nextGroup = updater(group)
  if (nextGroup === group) return state
  const ideaBuckets = existing
    ? state.ideaBuckets.map((candidate) => candidate === existing ? nextGroup : candidate)
    : [...state.ideaBuckets, nextGroup]
  return { ...state, ideaBuckets }
}

function updateIdeaGroupById(state: AppState, groupId: Id, updater: (group: IdeaGroup) => IdeaGroup): AppState {
  const kind = IDEA_GROUP_KINDS.find((candidate) => ideaGroupId(candidate) === groupId)
  return kind ? updateIdeaGroup(state, kind, updater) : state
}

function updateList(state: AppState, listId: Id, updater: (list: ListInstance) => ListInstance): AppState {
  let changed = false
  const lists = state.lists.map((list) => {
    if (list.id !== listId) return list
    const nextList = updater(list)
    if (nextList !== list) changed = true
    return nextList
  })

  return changed ? { ...state, lists } : state
}

function updateMetric(state: AppState, metricId: Id, updater: (metric: Metric) => Metric): AppState {
  let changed = false
  const metrics = state.metrics.map((metric) => {
    if (metric.id !== metricId) return metric
    const nextMetric = updater(metric)
    if (nextMetric !== metric) changed = true
    return nextMetric
  })

  return changed ? { ...state, metrics } : state
}

function dailyReminderForGeneratedPlan(plans: DailyPlan[], date: string): string {
  const existingPlan = plans.find((plan) => plan.date === date)
  if (existingPlan) return existingPlan.dailyReminder

  const priorPlan = plans
    .filter((plan) => plan.date < date)
    .sort((a, b) => b.date.localeCompare(a.date))[0]

  return priorPlan?.dailyReminder ?? DEFAULT_DAILY_REMINDER
}

export function exportJSON(state: AppState): string {
  return JSON.stringify(
    {
      exportedAt: nowISO(),
      app: 'Balance',
      formatVersion: 1,
      state,
    },
    null,
    2,
  )
}

export function exportHTML(state: AppState): string {
  const plans = [...state.plans].sort((a, b) => a.date.localeCompare(b.date))
  const renderedPlans = plans
    .map(
      (plan) => `
        <section class="plan">
          <h2>${escapeHTML(plan.title)} <span>${escapeHTML(plan.date)}</span></h2>
          ${renderItems(plan.items)}
        </section>
      `,
    )
    .join('\n')

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Balance Export</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 32px; color: #222; }
    h1 { margin-bottom: 24px; }
    h2 { border-bottom: 1px solid #ddd; padding-bottom: 8px; }
    h2 span { color: #777; font-size: 0.75em; font-weight: 400; }
    .plan { margin-bottom: 32px; }
    ul { list-style: none; padding-left: 20px; }
    li { margin: 6px 0; }
    .time { color: #555; font-variant-numeric: tabular-nums; margin-right: 8px; }
    .done { color: #777; text-decoration: line-through; }
  </style>
</head>
<body>
  <h1>Balance Export</h1>
  ${renderedPlans}
</body>
</html>`
}

function renderItems(items: PlanItem[]): string {
  if (items.length === 0) return '<p>No items.</p>'

  return `<ul>${items
    .map((item) => {
      const time =
        item.timeHidden !== true && item.startMinutes !== null && item.endMinutes !== null
          ? `<span class="time">${formatMinutes(item.startMinutes)}-${formatMinutes(item.endMinutes)}</span>`
          : ''
      const html = item.html ? sanitizeInlineHTML(item.html) : escapeHTML(item.text)
      const text = `<span class="${item.done ? 'done' : ''}">${item.done ? '[x]' : '[ ]'} ${time}${html}</span>`
      return `<li>${text}${item.children.length > 0 ? renderItems(item.children) : ''}</li>`
    })
    .join('')}</ul>`
}

export const plannerStore = createPlannerStore()

let lastTodayTaskCollapses: AppState['todayTaskCollapses'] | undefined
export const todayCollapsedPlanItemIds = derived(plannerStore, (state, set: (ids: ReadonlySet<Id>) => void) => {
  if (lastTodayTaskCollapses === state.todayTaskCollapses) return
  lastTodayTaskCollapses = state.todayTaskCollapses
  set(new Set(state.todayTaskCollapses.filter(record => record.collapsed !== false).map(record => record.id)))
}, new Set<Id>())

export function setTodayTaskCollapsed(id: Id, collapsed: boolean) {
  plannerStore.setTodayTaskCollapses([[id, collapsed]])
}

// Balance runs day to day from the dev server. A hot update would start a
// second store beside this one, and both would allocate operation IDs from
// their own sequence, colliding in the database. Save what this one still
// holds, then reload the page instead.
if (import.meta.hot) {
  import.meta.hot.dispose(() => flushOperations().catch(() => {}))
  import.meta.hot.accept(() => window.location.reload())
}

// Dev-server-only hook for the Notes editor conformance tests: applies an item
// tree the editors did not produce, standing in for a sync/remote update.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __balanceNotesTestHook?: unknown }).__balanceNotesTestHook = {
    replaceItems(noteId: Id, mutateSource: string) {
      const note = get(plannerStore).notes.find((candidate) => candidate.id === noteId)
      if (!note) throw new Error(`No note ${noteId}`)
      const mutate = new Function(`return (${mutateSource})`)() as (items: NoteItem[]) => NoteItem[]
      plannerStore.replaceNoteItems(noteId, mutate(structuredClone(note.items)), 'test-remote')
    },
    noteItems(noteId: Id) {
      return get(plannerStore).notes.find((candidate) => candidate.id === noteId)?.items ?? null
    },
  }
}

export async function getRecoveryKeyStatus(): Promise<RecoveryKeyStatus | null> {
  if (!isTauri()) return null
  return invoke<RecoveryKeyStatus>('get_recovery_key_status')
}

export async function confirmRecoveryKey(recoveryKey: string): Promise<void> {
  if (!isTauri()) return
  await invoke('confirm_recovery_key', { recoveryKey })
}

export async function rotateDatabaseRecoveryKey(): Promise<RecoveryKeyRotationResult | null> {
  if (!isTauri()) return null
  return invoke<RecoveryKeyRotationResult>('rotate_database_recovery_key')
}

export async function recoverDatabaseWithKey(recoveryKey: string): Promise<void> {
  if (!isTauri()) return
  await invoke('recover_database_with_key', { recoveryKey })
  cachedSyncSettings = null
  pendingSyncSettings = null
}

export async function listRecoveryEntries(): Promise<RecoveryEntry[]> {
  if (!isTauri()) return []
  const raw = await invoke<string>('list_recovery_entries')
  const parsed = JSON.parse(raw) as { entries: RecoveryEntry[] }
  return parsed.entries ?? []
}

export async function searchRecoveryHistory(query: string): Promise<RecoverySearchMatch[]> {
  if (!isTauri() || !query.trim()) return []
  const raw = await invoke<string>('search_recovery_history', { query: query.trim() })
  const parsed = JSON.parse(raw) as { entries: RecoverySearchMatch[] }
  return parsed.entries ?? []
}

// --- Multi-device sync (cr-sqlite engine; see src-tauri/src/sync) -----------

export type SyncSettings = {
  enabled: boolean
  pairingCode: string | null
  relayUrl: string
}

let cachedSyncSettings: SyncSettings | null = null
let pendingSyncSettings: Promise<SyncSettings> | null = null

function rememberSyncSettings(settings: SyncSettings): SyncSettings {
  cachedSyncSettings = settings
  return settings
}

/** Device-local sync configuration from encrypted, non-replicated DB metadata. */
export async function getSyncSettings(): Promise<SyncSettings> {
  if (!isTauri()) return { enabled: false, pairingCode: null, relayUrl: '' }
  if (cachedSyncSettings) return cachedSyncSettings
  if (!pendingSyncSettings) {
    pendingSyncSettings = invoke<SyncSettings>('get_sync_settings')
      .then(rememberSyncSettings)
      .finally(() => {
        pendingSyncSettings = null
      })
  }
  return pendingSyncSettings
}

/** Persist this device's relay endpoint outside origin-scoped webview storage. */
export async function setSyncRelayUrl(relayUrl: string): Promise<SyncSettings> {
  if (!isTauri()) return { enabled: false, pairingCode: null, relayUrl: relayUrl.trim() }
  return invoke<SyncSettings>('set_sync_relay_url', { relayUrl }).then(rememberSyncSettings)
}

/** Generate a fresh account sync key and return its QR/pairing code. */
export async function syncNewPairingCode(): Promise<string> {
  if (!isTauri()) return ''
  return invoke<string>('sync_new_pairing_code')
}

/** Enable sync as the primary device — keep this device's data as the baseline. */
export async function syncEnablePrimary(pairingCode: string, relayUrl: string): Promise<SyncSettings> {
  if (!isTauri()) throw new Error("Sync is available in the Balance app.")
  await plannerStore.flushPendingOperations()
  return invoke<SyncSettings>('sync_enable_primary', { pairingCode, relayUrl }).then(rememberSyncSettings)
}

/** Enable sync as a joining device — adopt the primary's data (local is backed up). */
export async function syncEnableJoiner(pairingCode: string, relayUrl: string): Promise<SyncSettings> {
  if (!isTauri()) throw new Error("Sync is available in the Balance app.")
  await plannerStore.flushPendingOperations()
  return invoke<SyncSettings>('sync_enable_joiner', { pairingCode, relayUrl }).then(rememberSyncSettings)
}

export type SyncPassResult = {
  pulledOperations: number
  pushedOperations: number
  stateChanged: boolean
  checkpointCommitted: boolean
  epoch: string
  latestSequence: number
}

export async function syncRelayOnce(reason: string): Promise<SyncPassResult> {
  await plannerStore.flushPendingOperations()
  return invoke<SyncPassResult>('sync_relay_once', { reason })
}

export type LocalNetworkPassResult = {
  syncedDevices: number
  pulledOperations: number
  pushedOperations: number
  stateChanged: boolean
  lastDirectSyncMs: number | null
  error: string | null
}

/** Exchange directly with paired devices on this network. */
export async function syncLocalNetworkOnce(): Promise<LocalNetworkPassResult | null> {
  if (!isTauri()) return null
  return invoke<LocalNetworkPassResult | null>('sync_local_network_once')
}

/**
 * Structural sync trace whose database strings are replaced with account-keyed
 * one-way tokens. Paired devices can be compared without exposing their text.
 */
export async function syncAnonymousDiagnostics(frontendStateJson: string, renderedPlanJson: string): Promise<string> {
  if (!isTauri()) throw new Error('Anonymous sync diagnostics require the Balance app.')
  await plannerStore.flushPendingOperations()
  const today = todayISO()
  const nearbyDates = [today, shiftCalendarDateISO(today, -1)]
  return invoke<string>('sync_anonymous_diagnostics', { frontendStateJson, renderedPlanJson, nearbyDates })
}

export async function saveExportFile(filename: string, content: string): Promise<string> {
  if (!isTauri()) throw new Error('Saving exports requires the Balance app.')
  return invoke<string>('save_export_file', { filename, content })
}

export type MetadataEntry = {
  key: string
  value: string
}

export async function listMetadata(): Promise<MetadataEntry[]> {
  if (!isTauri()) return []
  const raw = await invoke<string>('list_metadata')
  const parsed = JSON.parse(raw) as { entries: MetadataEntry[] }
  return parsed.entries ?? []
}

export async function inspectDatabase(): Promise<DatabaseInspection | null> {
  if (!isTauri()) return null
  const raw = await invoke<string>('inspect_database')
  const parsed = JSON.parse(raw) as DatabaseInspection
  return {
    operations: parsed.operations ?? [],
    historyEntries: parsed.historyEntries ?? [],
    plans: normalizeState({
      schemaVersion: 1,
      deviceId: '',
      localSequence: 0,
      historyRevision: 0,
      activePlanDate: '',
      preferences: normalizeReplicatedPreferences(null),
      templates: [],
      plans: parsed.plans ?? [],
      uneditedPlanItems: [],
      todayTaskCollapses: [],
      templateQuestions: [],
      templateItemConditions: [],
      noteResurfacing: [],
      templateListExpansions: [],
      dayTemplateArchives: [],
      taskNotifications: [],
      situateRules: [],
      listTemplates: [],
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
    }).plans,
  }
}

export async function compactDatabase(): Promise<DatabaseCompactionResult | null> {
  if (!isTauri()) return null
  await plannerStore.flushPendingOperations()
  return invoke<DatabaseCompactionResult>('compact_database')
}

export async function getDatabaseMaintenanceStatus(): Promise<DatabaseMaintenanceStatus | null> {
  if (!isTauri()) return null
  return invoke<DatabaseMaintenanceStatus>('get_database_maintenance_status')
}

export async function runDatabaseMaintenanceIfNeeded(): Promise<DatabaseCompactionResult | null> {
  if (!isTauri()) return null
  await plannerStore.flushPendingOperations()
  return invoke<DatabaseCompactionResult | null>('run_database_maintenance_if_needed')
}

export async function completeDatabaseMaintenanceStartup(): Promise<void> {
  if (!isTauri()) return
  await invoke('complete_database_maintenance_startup')
}

function normalizeState(state: AppState): AppState {
  const steps = normalizeStateSteps(state)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

function* normalizeRecords<T>(records: T[], normalize: (record: T) => T): Generator<void, T[], void> {
  const normalized: T[] = []
  for (const record of records) {
    normalized.push(normalize(record))
    yield
  }
  return normalized
}

// Changed records arriving between complete reads join the latest snapshot's
// cache instead of replacing it, within the same bounds.
function normalizeCachedHTML(value: string): string {
  const cached = storedHTMLCache.get(value)
  if (cached !== undefined) return cached
  const html = sanitizeInlineHTML(value)
  const bytes = 2 * (value.length + html.length)
  if (storedHTMLCache.size < 16_384 && storedHTMLCacheBytes + bytes <= 8 * 1024 * 1024) {
    storedHTMLCache.set(value, html)
    storedHTMLCacheBytes += bytes
  }
  return html
}

function recordNormalizers(normalizeHTML: (value: string) => string) {
  return {
    templates: (template: DailyTemplate): DailyTemplate => ({
      ...template,
      items: normalizeTemplateItems(template.items, normalizeHTML),
    }),
    plans: (plan: DailyPlan): DailyPlan => ({
      ...plan,
      dailyReminder: plan.dailyReminder ?? DEFAULT_DAILY_REMINDER,
      items: normalizePlanItems(plan.items, normalizeHTML),
    }),
    listTemplates: (template: ListTemplate): ListTemplate => ({
      ...template,
      maxExpectedWords: template.maxExpectedWords ?? 0,
      items: normalizeListTemplateItems(template.items ?? [], normalizeHTML),
      archivedItems: (template.archivedItems ?? []).map(entry => normalizeArchivedListTemplateItem(entry, normalizeHTML)),
    }),
    lists: (list: ListInstance): ListInstance => ({
      ...list,
      items: normalizePlanItems(list.items ?? [], normalizeHTML),
    }),
    metrics: (metric: Metric): Metric => ({
      ...metric,
      questions: (metric.questions ?? []).map((question) => ({
        ...question,
        html: normalizeHTML(question.html ?? escapeHTML(question.prompt ?? '')),
        type: question.type === 'boolean' || question.type === 'number' ? question.type : 'text',
      })),
    }),
    metricEntries: (entry: MetricEntry): MetricEntry => ({
      ...entry,
      answers: (entry.answers ?? []).map((answer) => ({ ...answer })),
    }),
    notes: (note: Note): Note => ({
      ...note,
      title: note.title ?? '',
      deletedAt: typeof note.deletedAt === 'string' && Number.isFinite(Date.parse(note.deletedAt)) ? note.deletedAt : null,
      items: normalizeNoteItems(note.items ?? [], normalizeHTML),
    }),
    projectHistoryNotes: (note: ProjectHistoryNote): ProjectHistoryNote => ({
      ...note,
      items: normalizeNoteItems(note.items ?? [], normalizeHTML),
    }),
  }
}

function* normalizeStateSteps(state: AppState): Generator<void, AppState, void> {
  const nextHTMLCache = new Map<string, string>()
  let cachedBytes = 0
  const normalizeHTML = (value: string): string => {
    // Cache by the complete untrusted input, never an item ID. A changed field
    // still passes through the sanitizer, including changes received via sync.
    const cached = nextHTMLCache.get(value)
    if (cached !== undefined) return cached
    const html = storedHTMLCache.get(value) ?? sanitizeInlineHTML(value)
    const bytes = 2 * (value.length + html.length)
    if (nextHTMLCache.size < 16_384 && cachedBytes + bytes <= 8 * 1024 * 1024) {
      nextHTMLCache.set(value, html)
      cachedBytes += bytes
    }
    return html
  }
  const normalize = recordNormalizers(normalizeHTML)
  const normalized: AppState = {
    ...state,
    images: state.images ?? [],
    uneditedPlanItems: state.uneditedPlanItems ?? [],
    todayTaskCollapses: state.todayTaskCollapses ?? [],
    templateQuestions: state.templateQuestions ?? [],
    templateItemConditions: state.templateItemConditions ?? [],
    noteResurfacing: state.noteResurfacing ?? [],
    templateListExpansions: state.templateListExpansions ?? [],
    dayTemplateArchives: state.dayTemplateArchives ?? [],
    taskNotifications: state.taskNotifications ?? [],
    situateRules: state.situateRules ?? [],
    projects: state.projects ?? [],
    projectCheckIns: state.projectCheckIns ?? [],
    projectSortLayouts: state.projectSortLayouts ?? [],
    projectHistoryNotes: yield* normalizeRecords(state.projectHistoryNotes ?? [], normalize.projectHistoryNotes),
    dayGenerations: state.dayGenerations ?? [],
    ideaBuckets: state.ideaBuckets ?? [],
    voiceClips: state.voiceClips ?? [],
    audio: state.audio ?? [],
    preferences: normalizeReplicatedPreferences(state.preferences),
    templates: yield* normalizeRecords(state.templates, normalize.templates),
    plans: yield* normalizeRecords(state.plans, normalize.plans),
    listTemplates: yield* normalizeRecords(state.listTemplates ?? [], normalize.listTemplates),
    lists: yield* normalizeRecords(state.lists ?? [], normalize.lists),
    metrics: yield* normalizeRecords(state.metrics ?? [], normalize.metrics),
    metricEntries: yield* normalizeRecords(state.metricEntries ?? [], normalize.metricEntries),
    notes: yield* normalizeRecords(state.notes ?? [], normalize.notes),
  }
  storedHTMLCache = nextHTMLCache
  storedHTMLCacheBytes = cachedBytes
  return normalized
}

function normalizeArchivedListTemplateItem(entry: ArchivedListTemplateItem, normalizeHTML: (value: string) => string): ArchivedListTemplateItem {
  const archivedAt = typeof entry.archivedAt === 'string' && Number.isFinite(Date.parse(entry.archivedAt))
    ? entry.archivedAt
    : nowISO()
  const archivedDate = /^\d{4}-\d{2}-\d{2}$/.test(entry.archivedDate ?? '')
    ? entry.archivedDate
    : archivedAt.slice(0, 10)

  return {
    ...entry,
    parentId: entry.parentId ?? null,
    position: Math.max(0, Math.round(entry.position) || 0),
    archivedAt,
    archivedDate,
    item: normalizeListTemplateItems([entry.item], normalizeHTML)[0] ?? createListTemplateItem(),
  }
}

function normalizeNoteItems(items: NoteItem[], normalizeHTML: (value: string) => string): NoteItem[] {
  if (Array.isArray(items) && items.length === 0) return items
  return items.map((item) => {
    const html = normalizeHTML(item.html ?? escapeHTML(item.text ?? ''))

    return {
      ...item,
      text: item.text ?? htmlToPlainText(html),
      html,
      startMinutes: item.startMinutes ?? null,
      endMinutes: item.endMinutes ?? null,
      kind: noteItemKinds.has(item.kind) ? item.kind : 'paragraph',
      children: normalizeNoteItems(item.children ?? [], normalizeHTML),
    }
  })
}

function normalizeListTemplateItemAlternative(alternative: ListTemplateItemAlternative, normalizeHTML: (value: string) => string): ListTemplateItemAlternative {
  const html = normalizeHTML(alternative.html ?? escapeHTML(alternative.text ?? ''))
  return {
    ...alternative,
    text: alternative.text ?? htmlToPlainText(html),
    html,
    probability: clampListItemAlternativeShare(alternative.probability ?? 0),
  }
}

function normalizeListTemplateItems(items: ListTemplateItem[], normalizeHTML: (value: string) => string): ListTemplateItem[] {
  if (Array.isArray(items) && items.length === 0) return items
  return items.map((item) => {
    const html = normalizeHTML(item.html ?? escapeHTML(item.text ?? ''))
    return {
      ...item,
      text: item.text ?? htmlToPlainText(html),
      html,
      probability: clampListItemProbability(item.probability ?? 100),
      ...(Array.isArray(item.alternatives) ? { alternatives: item.alternatives.map(alternative => normalizeListTemplateItemAlternative(alternative, normalizeHTML)) } : {}),
      children: normalizeListTemplateItems(item.children ?? [], normalizeHTML),
    }
  })
}

function normalizePlanItems(items: PlanItem[], normalizeHTML: (value: string) => string): PlanItem[] {
  if (Array.isArray(items) && items.length === 0) return items
  return items.map((item) => {
    const html = normalizeHTML(item.html ?? escapeHTML(item.text ?? ''))

    return {
      ...item,
      text: item.text ?? htmlToPlainText(html),
      html,
      startMinutes: item.startMinutes ?? null,
      endMinutes: item.endMinutes ?? null,
      timeHidden: item.timeHidden === true || undefined,
      children: normalizePlanItems(item.children ?? [], normalizeHTML),
    }
  })
}

function normalizeTemplateItems(items: TemplateItem[], normalizeHTML: (value: string) => string): TemplateItem[] {
  if (Array.isArray(items) && items.length === 0) return items
  return items.map((item) => ({
    ...item,
    startMinutes: item.startMinutes ?? null,
    endMinutes: item.endMinutes ?? null,
    timeHidden: item.timeHidden === true || undefined,
    options: item.options.map((option) => {
      const html = normalizeHTML(option.html ?? escapeHTML(option.text ?? ''))

      return {
        ...option,
        text: option.text ?? htmlToPlainText(html),
        html,
      }
    }),
    children: normalizeTemplateItems(item.children ?? [], normalizeHTML),
  }))
}
