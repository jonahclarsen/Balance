<script lang="ts">
  import { templateItemsToListTemplateItems, listTemplateItemsToTemplateItems, planItemsClipboardText, parsePlainTaskClipboard, planItemsToListTemplateItems, planItemsToTemplateItems } from './lib/taskClipboard'
  import ImageLayer from './lib/ImageLayer.svelte'
  import { installAudioChips } from './lib/audioChips'
  import BackupBrowser from './lib/BackupBrowser.svelte'
  import ListStorageDiagnostics from './lib/ListStorageDiagnostics.svelte'
  import { blobDataURL, selectedImage } from './lib/imageService'
  import { clipboardHasDirectImage, IMAGE_CLIPBOARD_TYPE } from './lib/imageMarkup'
  import { onBackButtonPress } from '@tauri-apps/api/app'
  import SituatePanel from './lib/SituatePanel.svelte'
  import SituateQuiz from './lib/SituateQuiz.svelte'
  import SituateMissed from './lib/SituateMissed.svelte'
  import SituateReminder from './lib/SituateReminder.svelte'
  import SituatePills from './lib/SituatePills.svelte'
  import SituateExtensionSetup from './lib/SituateExtensionSetup.svelte'
  import { watchExtension } from './lib/situate/extension'
  import { startSituate, situateDeepLink } from './lib/situate/store'
  import { startSituateSync } from './lib/situate/sync'
  import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
  import { listen } from '@tauri-apps/api/event'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import { confirm as confirmDialog, open as openDialog } from '@tauri-apps/plugin-dialog'
  import { onDestroy, onMount, tick } from 'svelte'
  import { applyThemeStyles } from './lib/themeStyles'
  import { startListStorageMaintenance } from './lib/listStorageMaintenance'
  import { startFreezeDiagnostics } from './lib/freezeDiagnostics'
  import { installMobileKeyboardScroll } from './lib/mobileKeyboardScroll'
  import { installMouseButtonPresses } from './lib/mouseButtonPresses'
  import GoalColorPicker from './lib/GoalColorPicker.svelte'
  import GoalCopyButton from './lib/GoalCopyButton.svelte'
  import { goalNoteListBlocks } from './lib/goalNoteList'
  import { noteClipboardHTML, noteClipboardPlainText } from './lib/noteClipboard'
  import RecentPage from './lib/RecentPage.svelte'
  import { createRecentPages } from './lib/recentPages'
  import GoalHistoryPanel from './lib/GoalHistoryPanel.svelte'
  import ProgressBar from './lib/ProgressBar.svelte'
  import GoalRecentHistory from './lib/GoalRecentHistory.svelte'
  import PlanItemEditor from './lib/PlanItemEditor.svelte'
  import RecentDayPlans from './lib/RecentDayPlans.svelte'
  import NextTaskPanel from './lib/NextTaskPanel.svelte'
  import { findNextTask } from './lib/nextTask'
  import { collapsedPlanItemIds, setPlanItemCollapsed } from './lib/collapsedPlanItems'
  import TaskCheckbox from './lib/TaskCheckbox.svelte'
  import TemplateItemEditor from './lib/TemplateItemEditor.svelte'
  import TemplateTabs from './lib/TemplateTabs.svelte'
  import ListTemplateItemEditor from './lib/ListTemplateItemEditor.svelte'
  import ListPanel from './lib/ListPanel.svelte'
  import ListTimeClock from './lib/ListTimeClock.svelte'
  import {
    exceedsIdealMinutes,
    formatDuration,
    listPace,
    shouldSuggestTrim,
    summarizeListTiming,
  } from './lib/listTiming'
  import { getProjectSortLayouts } from './lib/legacyProjectSort'
  import ProjectSortPage from './lib/ProjectSortPage.svelte'
  import ProjectsPanel from './lib/ProjectsPanel.svelte'
  import { activeProjects, needsProjectPick, templateForGeneration } from './lib/projects'
  import IdeasPanel from './lib/IdeasPanel.svelte'
  import { finishVoiceRecording, recoverVoiceRecordings, voiceRecording, voiceRecordingError } from './lib/voiceRecorder'
  import VoiceRecordControls from './lib/VoiceRecordControls.svelte'
  import IdeaSortModal from './lib/IdeaSortModal.svelte'
  import { dayTemplateShortcutLetters } from './lib/dayTemplateShortcuts'
  import IdeaImportModal from './lib/IdeaImportModal.svelte'
  import CalendarCheckModal from './lib/CalendarCheckModal.svelte'
  import { calendarTaskAddedYesterday, createCalendarTask } from './lib/calendarCheck'
  import { projectRootTask, projectTasks } from './lib/projectTasks'
  import { countIdeas, dueIdeaReviews, ideaGroupItems, findIdea, IDEA_GROUPS, readActiveIdeaGroup, saveActiveIdeaGroup, noteIdeasSeen, ideasSeenRecently } from './lib/ideas'
  import { canTranscribe, transcribeClips, transcriptionStatus } from './lib/voiceTranscription'
  import { IDEA_REVIEW_LABELS, type IdeaReviewKind } from './lib/ideaLinks'
  import NotesPanel from './lib/NotesPanel.svelte'
  import { NOTE_DRAG_TYPE, dropNoteIntoSplit, noteSplitSideAt, type NoteSplit, type NoteSplitSide } from './lib/noteSplit'
  import ImaxButton from './lib/ImaxButton.svelte'
  import OverlayModal from './lib/OverlayModal.svelte'
  import SyncPanel from './lib/SyncPanel.svelte'
  import SyncStatusIndicator from './lib/SyncStatusIndicator.svelte'
  import MetricQuiz from './lib/MetricQuiz.svelte'
  import TemplateDayQuiz from './lib/TemplateDayQuiz.svelte'
  import ResurfacedNoteModal from './lib/ResurfacedNoteModal.svelte'
  import { dueResurfacedNote } from './lib/noteResurfacing'
  import MetricGraph from './lib/MetricGraph.svelte'
  import MetricQuestionEditor from './lib/MetricQuestionEditor.svelte'
  import RichTextEditor from './lib/RichTextEditor.svelte'
  import NavIcon from './lib/NavIcon.svelte'
  import WiiSportsFrame from './lib/WiiSportsFrame.svelte'
  import WindowCaption from './lib/WindowCaption.svelte'
  import ControlPanelTasks from './lib/ControlPanelTasks.svelte'
  import SearchModal from './lib/SearchModal.svelte'
  import KeyboardShortcutsModal from './lib/KeyboardShortcutsModal.svelte'
  import ThemeTaskPreview from './lib/ThemeTaskPreview.svelte'
  import DocumentFindBar from './lib/DocumentFindBar.svelte'
  import Celebration from './lib/Celebration.svelte'
  import CelebrationSettings from './lib/CelebrationSettings.svelte'
  import GoalBurst from './lib/GoalBurst.svelte'
  import GoalDoabilityModal from './lib/GoalDoabilityModal.svelte'
  import ProjectPickModal from './lib/ProjectPickModal.svelte'
  import GoalStatsModal from './lib/GoalStatsModal.svelte'
  import { randomIridescentSelectionAnimationDelay, restartElementAnimations } from './lib/iridescentSelectionAnimation'
  import {
    filterGoalsByPhrase,
    goalDaysUntilLapse,
    goalLightnessShift,
    goalNameMatchesAnyTerm,
    goalsMatchingItemText,
    goalsNeedingDoabilityReview,
    isGoalActiveOnDate,
    parseMatchTerms,
    sortGoalsByUrgency,
    type GoalDoabilityReview,
  } from './lib/goals'
  import {
    compactDatabase,
    completeDatabaseMaintenanceStartup,
    confirmRecoveryKey,
    databaseLoadError,
    databaseLoadPending,
    databaseLoadProgress,
    exportHTML,
    exportJSON,
    getDatabaseMaintenanceStatus,
    getRecoveryKeyStatus,
    inspectDatabase,
    listMetadata,
    listRecoveryEntries,
    persistenceError,
    plannerStore,
    redoAvailable,
    recordedHistoryChangeCount,
    recoverDatabaseWithKey,
    rotateDatabaseRecoveryKey,
    runDatabaseMaintenanceIfNeeded,
  } from './lib/store'
  import type { DatabaseHistoryEntry, DatabaseInspection, DatabaseMaintenanceStatus, DatabaseOperationEntry, MetadataEntry, RecoveryEntry, RecoveryKeyStatus } from './lib/store'
  import type { ArchivedListTemplateItem, ColorSchemePreference, DailyPlan, DailyTemplate, DeviceAppearancePreferences, Goal, Id, IdeaGroupKind, ListInstance, ListTemplate, ListTemplateItem, Metric, MetricEntry, MetricQuestion, MoveDirection, MovePlacement, Note, NoteViewState, PlanItem, TemplateItem, TemplateQuizAnswers, VoiceClip } from './lib/types'
  import { historyDestination, type HistoryDestination } from './lib/historyNavigation'
  import { captureTreeEditorSelection, restoreTreeEditorSelection } from './lib/treeEditorSelection'
  import type { SearchResult } from './lib/search'
  import { keepBelowPinnedParents, scrollMovedItemsIntoView, type ItemRowKind } from './lib/itemScroll'
  import { focusTaskBelow, focusTaskById, TASK_COMPLETION_FOCUS_EVENT, type TaskCaretOffsets, type TaskCompletionFocusDetail } from './lib/taskCompletionFocus'
  import { rememberFocusReturn, type FocusReturn } from './lib/focusReturn'
  import { buildItemTimeWarnings, createPlanItem, DEFAULT_DAILY_REMINDER, defaultPlanItemTimeRange, defaultTemplateItemTimeRange, escapeHTML, expectedWordCount, formatMinutes, formatPlanTitle, hasActiveTimeRange, hasIncompletePlanItems, isUnwrittenNote, itemLinkFromURL, linkifyItemText, listTemplateQuizSteps, MAX_TIMELINE_MINUTES, MIN_LIST_ITEM_PROBABILITY, processUncheckedTasksDate, renderItemDisplayHTML, sanitizeInlineHTML, templateQuizSteps, todayISO, totalWordCount, type ItemLink, type TemplateQuizStep, type TemplateReviewKind } from './lib/planner'
  import { hexToPickerColor, pickerColorToHex, type PickerColor } from './lib/colors'
  import { automaticSyncStatus, requestSync, startAutomaticSync } from './lib/syncScheduler'
  import { DEFAULT_DATABASE_LOADING_MESSAGES, replicatedDayTheme } from './lib/preferences'
  import {
    applyIridescentHueShift,
    COLOR_SCHEME_QUERY,
    createDefaultDeviceAppearance,
    deviceAppearanceFromLegacyPreferences,
    effectiveColorScheme,
    effectiveThemeForDate,
    normalizeDeviceAppearance,
    persistEncryptedDeviceAppearance,
    readDeviceAppearanceBootstrap,
    readEncryptedDeviceAppearance,
    selectedColorSchemeForDate,
    selectedThemeForDate,
    writeDeviceAppearanceBootstrap,
  } from './lib/deviceAppearance'
  import {
    DEFAULT_PRESET_THEME_ID,
    DEFAULT_THEME_ID,
    normalizePresetThemeId,
    THEME_OPTIONS,
    THEME_PRESETS,
    type PresetThemeId,
    type ThemeId,
  } from './lib/themes'
  import { isNoteTrashed } from './lib/noteTrash'
  import { noteVersionGroupId } from './lib/noteVersions'
  import LinkContextMenu from './lib/LinkContextMenu.svelte'
  import { navigationURL, parseNavigationURL } from './lib/navigationLinks'
  import { BALANCE_DEEP_LINK_EVENT, parseBalanceDeepLink } from './lib/deepLinks'
  import { captureRenderedPlanSnapshot } from './lib/renderedPlanDiagnostics'
  import { openClickedLink, openRenderedLinkFromShortcut } from './lib/externalLinks'
  import { ignoreOpeningPress } from './lib/openingPressGuard'
  import { setNativeWindowButtonsHidden, watchFullscreen } from './lib/nativeWindow'
  import {
    DEFAULT_COMPLETION_CELEBRATION_ID,
    getCompletionCelebration,
    type CompletionCelebrationId,
  } from './lib/celebrations'

  // Pasting four or more items onto a different day sorts them like new ideas,
  // one card at a time, with Add to day sending a card to the pasted spot.
  const PASTE_REVIEW_THRESHOLD = 4
  const PASTE_REVIEW_READ_MS = 2000
  const TEMPLATE_REVIEW_COOLDOWN_MS = 2000
  const REVIEW_DISCARD_SWEEP_MS = 420
  const PASTE_MATCH_STYLE_EVENT = 'balance-paste-match-style'
  const MACOS_ALT_SHORTCUT_EVENT = 'balance-macos-alt-shortcut'
  const TIME_KEYBOARD_STEP_MINUTES = 15
  const TIME_KEYBOARD_MERGE_WINDOW_MS = 1500
  const COLOR_SCHEME_OPTIONS: ReadonlyArray<{
    id: ColorSchemePreference
    name: string
    description: string
  }> = [
    { id: 'system', name: 'System', description: 'Match this device' },
    { id: 'light', name: 'Light', description: 'Always use light mode' },
    { id: 'dark', name: 'Dark', description: 'Always use dark mode' },
  ]

  type View = 'situate' | 'next' | 'today' | 'templates' | 'listTemplates' | 'lists' | 'notes' | 'projects' | 'projectSort' | 'projectHistory' | 'ideas' | 'metrics' | 'goals' | 'settings'
  const WINDOW_CAPTIONS = {
    situate: { title: 'Situate', icon: 'situate' },
    next: { title: 'Next', icon: 'next' },
    today: { title: 'Today', icon: 'today' },
    templates: { title: 'Days', icon: 'templates' },
    listTemplates: { title: 'Lists', icon: 'listTemplates' },
    lists: { title: 'List History', icon: 'lists' },
    notes: { title: 'Notes', icon: 'notes' },
    projects: { title: 'Projects', icon: 'projects' },
    projectSort: { title: 'Project sort', icon: 'projects' },
    projectHistory: { title: 'Project History', icon: 'projects' },
    ideas: { title: 'Ideas', icon: 'ideas' },
    metrics: { title: 'Quizzes', icon: 'metrics' },
    goals: { title: 'Goals', icon: 'goals' },
    settings: { title: 'Settings', icon: 'settings' },
  } as const satisfies Record<View, { title: string; icon: string }>
  type Opener = { container: 'plan' | 'list'; containerId: Id; itemId: Id }
  type ExportSettings = {
    exportDirectory: string
    defaultExportDirectory: string
    usesDefaultExportDirectory: boolean
  }
  type AvailableUpdate = { version: string; url: string }
  type MacosWidgetSettings = { hideContentAfterClose: boolean }
  type MacosAltShortcut = { code: string; shiftKey: boolean; repeat: boolean }
  type CelebrationPreviewSession = {
    token: number
    celebrationId: CompletionCelebrationId
    previewDate: string
    returnView: View
    settingsScrollTop: number
    focusCelebrationId: CompletionCelebrationId
  }

  const GOAL_RHYTHM_HIDE_MS = 6 * 60 * 60 * 1000
  const GOAL_HISTORY_UPDATE_DEBOUNCE_MS = 1_000
  const GOAL_HISTORY_EDIT_UPDATE_DEBOUNCE_MS = 5_000
  const KEYBOARD_SCROLL_SPEED = 950
  const KEYBOARD_SCROLL_ACCELERATION_MS = 1_000
  const KEYBOARD_SCROLL_SPEED_INCREASE = 0.5
  const heldScrollKeys = new Set<string>()
  let keyboardScrollFrame: number | null = null
  let keyboardScrollStartTime = 0
  let keyboardScrollTime = 0
  let keyboardScrollPosition = 0
  let pendingKeyboardScrollEvent: KeyboardEvent | null = null

  function keyboardScrollDistanceAt(elapsedMs: number) {
    const elapsed = Math.max(0, elapsedMs)
    const rampElapsed = Math.min(elapsed, KEYBOARD_SCROLL_ACCELERATION_MS)
    const rampBonusMs = KEYBOARD_SCROLL_SPEED_INCREASE * rampElapsed * rampElapsed / (2 * KEYBOARD_SCROLL_ACCELERATION_MS)
    const fullSpeedBonusMs = KEYBOARD_SCROLL_SPEED_INCREASE * Math.max(0, elapsed - KEYBOARD_SCROLL_ACCELERATION_MS)
    return KEYBOARD_SCROLL_SPEED * (elapsed + rampBonusMs + fullSpeedBonusMs) / 1000
  }

  function isKeyboardScrollKey(event: KeyboardEvent) {
    return !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.isComposing &&
      (event.code === 'KeyW' || event.code === 'KeyS' || event.code === 'ArrowUp' || event.code === 'ArrowDown')
  }

  function canKeyboardScroll() {
    return selectedItemIds.length === 0 &&
      !isFormFieldActive() && !isRichTextActive() &&
      !document.activeElement?.closest('[contenteditable="true"]') &&
      !searchOpen && !documentFindOpen && !shortcutsHelpOpen && !mobileDrawerOpen &&
      !listOverlayVisible && !ideaSortVisible && !metricOverlay && !recoveryPanelOpen && !templateReview && !celebrationPreview &&
      !$databaseLoadPending && !$databaseLoadError && !document.hidden &&
      !document.querySelector('.overlay-backdrop, dialog[open]')
  }

  function stopKeyboardScroll() {
    heldScrollKeys.clear()
    if (keyboardScrollFrame !== null) cancelAnimationFrame(keyboardScrollFrame)
    keyboardScrollFrame = null
  }

  function advanceKeyboardScroll(time: number) {
    if (!canKeyboardScroll()) {
      stopKeyboardScroll()
      return
    }
    const direction = Number(heldScrollKeys.has('KeyS') || heldScrollKeys.has('ArrowDown')) -
      Number(heldScrollKeys.has('KeyW') || heldScrollKeys.has('ArrowUp'))
    const scroller = usesWindowScroll() ? document.scrollingElement : workspaceEl
    if (scroller) {
      const distance = keyboardScrollDistanceAt(time - keyboardScrollStartTime) -
        keyboardScrollDistanceAt(keyboardScrollTime - keyboardScrollStartTime)
      keyboardScrollPosition = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight,
        keyboardScrollPosition + direction * distance))
      scroller.scrollTo({ top: keyboardScrollPosition, behavior: 'instant' })
    }
    keyboardScrollTime = time
    keyboardScrollFrame = requestAnimationFrame(advanceKeyboardScroll)
  }

  const GOAL_HISTORY_HEIGHT_KEY = 'balance:goalHistoryHeight'
  const GOAL_RHYTHM_HIDDEN_UNTIL_KEY = 'balance:goalRhythmHiddenUntil'
  const DISMISSED_UPDATE_VERSION_KEY = 'balance:dismissedUpdateVersion'
  const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000
  const DATABASE_LOADING_MESSAGE_INTERVAL_MS = 10_000
  const WORD_CAP_UNLOCK_MS = 10_000
  const APP_DEFAULT_ZOOM = 1.1
  const isAndroid = /android/i.test(navigator.userAgent)
  const DAY_TEMPLATE_SELECTION_KEY = 'balance:selectedDayTemplateId'
  const LIST_TEMPLATES_VIEW_STATE_KEY = 'balance:listTemplatesViewState'
  const WORKSPACE_VIEW_STATE_KEY = 'balance:workspaceViewState'
  const isMobile = /android|iphone|ipad|ipod/i.test(
    (typeof navigator !== 'undefined' && navigator.userAgent) || '',
  )
  const isMac = /Mac|iPhone|iPad|iPod/.test(
    (typeof navigator !== 'undefined' && (navigator.platform || navigator.userAgent)) || '',
  )

  function altShortcutLabel(key: string): string {
    return `${isMac ? '⌥' : 'Alt+'}${key}`
  }

  function primaryShortcutLabel(key: string): string {
    return `${isMac ? '⌘' : 'Ctrl+'}${key}`
  }

  function shiftShortcutLabel(key: string): string {
    return `${isMac ? '⇧' : 'Shift+'}${key}`
  }

  const storedWorkspaceViewState = readWorkspaceViewState()
  const launchDate = todayISO()
  // Next greets the first launch of each Balance day; later launches that day
  // resume the last page. Playwright pins the start page to Today because most
  // tests begin there.
  const resumesLastView = import.meta.env.VITE_BALANCE_START_VIEW === 'today' || storedWorkspaceViewState?.launchDate === launchDate
  const recentPages = createRecentPages()
  $: recentPages.visit(view)
  onDestroy(() => recentPages.destroy())

  let view: View = import.meta.env.VITE_BALANCE_START_VIEW === 'today'
    ? 'today'
    : (resumesLastView && storedWorkspaceViewState?.view) || 'next'
  let linkedProjectId = ''
  let openProjectId = ''

  function applyDefaultZoom(zoom = APP_DEFAULT_ZOOM) {
    if (!isTauri()) {
      document.documentElement.dataset.balanceCssZoom = 'true'
      return
    }

    delete document.documentElement.dataset.balanceCssZoom
    void getCurrentWebview().setZoom(zoom).catch((error) => {
      console.error('Could not set the default app zoom', error)
    })
  }

  applyDefaultZoom()
  let currentDay = todayISO()
  // Minute-resolution clock for active projects lapsing.
  let projectClock = Date.now()
  $: sidebarActiveProjects = activeProjects($plannerStore.projects, projectClock)
  let mobileNavPreview: View | null = null
  let mobileNavRevision = 0
  $: selectedNavView = mobileNavPreview ?? view
  // After this long away, the Today page returns to the current Balance day
  // instead of the day that was open when the app was last used.
  const ACTIVE_DAY_RESET_AFTER_MS = 6 * 60 * 60 * 1000
  const LAST_VISIBLE_AT_KEY = 'balance:lastVisibleAt'
  // The focused or selected task on recent Today pages, so a relaunch returns
  // to it. Keyed by item context like the in-memory caret and selection maps.
  const TODAY_ITEM_POSITIONS_KEY = 'balance:todayItemPositions'
  const MAX_TODAY_ITEM_POSITIONS = 7
  let mobileDrawerOpen = false
  let mobileDrawerPressing = false
  let mobileDrawerPressPointerId: number | null = null
  let mobileDrawerDragging = false
  let mobileDrawerEl: HTMLElement | null = null
  let mobileDrawerBackdropEl: HTMLButtonElement | null = null
  let mobileDrawerAnimationFrame: number | null = null
  let mobileDrawerPendingOffset = 0
  let mobileDrawerGesture: {
    pointerId: number
    startX: number
    startY: number
    axis: 'horizontal' | 'vertical' | null
    offset: number
  } | null = null
  // List History is a contextual child of Lists. Once opened, keep its sidebar
  // entry available while visiting other pages; returning to Lists dismisses it.
  let listHistoryNavigationVisible = false
  // Project History behaves the same way under Projects.
  let sortLinkId = ''
  let sortPage: ProjectSortPage | null = null
  let projectHistoryNavigationVisible = false
  let searchOpen = false
  let retainedSearchQuery = ''
  let searchQueryExpiresAt = 0
  let activeNavAnimationTarget: View | 'search' = view
  let activeNavAnimationDelay = randomIridescentSelectionAnimationDelay()
  let activeNavAnimationRevision = 0
  let primaryNavEl: HTMLElement | null = null
  let documentFindOpen = false
  let documentFindBar: DocumentFindBar | null = null
  let documentFindQuery = ''
  let shortcutsHelpOpen = false
  let workspaceEl: HTMLElement
  let scrollPositionsByPage: Record<string, number> = {}
  let lastScrolledPage = ''
  let scrollRestoreNonce = 0
  let restoringScroll = false
  let workspaceViewStateReady = false
  let listTemplatesViewStateReady = false
  let dayTemplateSelectionReady = false
  let goalHistoryHeight: number | null = null
  let goalRhythmVisible = true
  let goalRhythmAutoShowTimer: number | null = null
  let maximizedView: View | null = null
  // Leaving an IMAX page and coming back soon after keeps it in IMAX.
  const IMAX_RETURN_MS = 20_000
  let imaxReturn: { view: View; until: number } | null = null
  let goalRhythmVisibleBeforeMaximize = true
  let maximizeClickHandoff: {
    left: number
    top: number
    width: number
    height: number
    pointerX: number
    pointerY: number
  } | null = null
  // Empty means "use the active theme color"; a hex value overrides it.
  let doneTintColor = ''
  let checkboxColor = ''

  function updateActiveNavAnimationDelay(target: View | 'search') {
    if (target === activeNavAnimationTarget) return
    activeNavAnimationTarget = target
    activeNavAnimationDelay = randomIridescentSelectionAnimationDelay()
    const revision = ++activeNavAnimationRevision
    void tick().then(() => {
      if (revision !== activeNavAnimationRevision) return
      restartElementAnimations(primaryNavEl?.querySelector('button.active'))
    })
  }

  $: updateActiveNavAnimationDelay(searchOpen ? 'search' : view)
  let themeId: ThemeId = DEFAULT_THEME_ID
  let effectiveThemeId: PresetThemeId = DEFAULT_PRESET_THEME_ID
  let preferencesReady = false
  let randomThemeScheduled = false
  let deviceAppearance: DeviceAppearancePreferences = readDeviceAppearanceBootstrap()
    ?? createDefaultDeviceAppearance()
  let systemPrefersDark = window.matchMedia(COLOR_SCHEME_QUERY).matches
  let deviceAppearanceDatabaseReady = false
  let lastObservedTodayKey = ''
  let historicalThemeId: string | null = null
  let displayedThemeId: PresetThemeId = DEFAULT_PRESET_THEME_ID
  let completionTrackingReady = false
  let planCompletionById = new Map<Id, boolean>()
  let listCompletionById = new Map<Id, boolean>()
  let celebration: Celebration | null = null
  let celebrationDate: string | null = null
  let celebrationListId: Id | null = null
  let celebrationKind: 'day' | 'list' | null = null
  let celebrationPreview: CelebrationPreviewSession | null = null
  let celebrationPreviewTimer: number | null = null
  let celebrationPreviewToken = 0
  let celebrationPreviewAnnouncement = ''
  let celebrationPreviewAnnouncementTimer: number | null = null
  let goalBurst: GoalBurst | null = null
  let goalDoabilityReviews: GoalDoabilityReview[] = []
  $: projectPickVisible = projectPick?.view === view
  type ProjectPickOutcome = 'picked' | 'add-to-day' | 'cancelled'
  let projectPick: { date: string; view: View; canAddToDay: boolean; resolve: (outcome: ProjectPickOutcome) => void } | null = null
  // Asked first while generating a day; resolves whether to add the calendar task, or null when closed.
  let calendarCheck: { date: string; resolve: (addToDay: boolean | null) => void } | null = null
  // Kept here so typed text survives the sort that a paste opens over the check.
  let calendarCheckDraft = ''
  let dayQuiz: { title: string; steps: TemplateQuizStep[]; resolve: (answers: TemplateQuizAnswers | null) => void } | null = null
  let resurfacing: { noteId: Id; date: string; resolve: (read: boolean) => void } | null = null
  $: resurfacingNote = resurfacing && $plannerStore.notes.find(({ id }) => id === resurfacing?.noteId)
  $: resurfacingRecord = resurfacing && $plannerStore.noteResurfacing.find(({ id }) => id === resurfacing?.noteId)
  $: if (resurfacing && !(resurfacingNote && !resurfacingNote.deletedAt && resurfacingRecord)) skipVanishedResurfacedNote()
  // One-card-at-a-time idea sorting; resolves true once every queued idea has a group.
  // A sort belongs to the page it was opened on: it hides while another page is
  // open and picks up where it left off on return.
  // Sorts run during day generation can also pick ideas for the new day.
  type IdeaSortOptions = {
    addToDay?: (itemId: Id) => void
    sortedBefore?: number
    intro?: { days: number }
    readDelayMs?: number
    answeredYes?: boolean
    // Sorts of Proposition Party take ideas saved in Add idea while open, last.
    onNewIdea?: (itemId: Id) => void
  }
  let ideaSort: IdeaSortOptions & { queue: import('./lib/types').IdeaItem[]; title: string; view: View; resolve: (completed: boolean) => void } | null = null
  let ideaSortModal: IdeaSortModal | null = null
  $: ideaSortVisible = Boolean(ideaSort && view === ideaSort.view)
  let ideaImportOpen = false
  let activeIdeaGroup = readActiveIdeaGroup()
  // Tracks each plan item's done state so we can fire a goal burst the moment an
  // item that contributes to a goal transitions to done (via any completion path).
  let goalItemDoneById = new Map<Id, boolean>()
  let goalRhythmScrollRequest: { goalId: string; nonce: number } | null = null
  let selectedTemplateId = ''
  // The day generation whose dialogs this window is showing.
  let dayGenerationRunning: { run: number; date: string } | null = null
  let dayGenerationRuns = 0
  // Lists + Metrics feature state
  let selectedListTemplateId = ''
  let listViewTemplateId = ''
  let listArchiveOpen = false
  let archivedMetricsOpen = false
  // The list overlay toast lives inside a modal that doesn't reliably hold DOM
  // focus, so the global key handler routes arrows / Cmd+D into its ListPanel
  // through this binding. The Lists-tab ListPanel handles its own keys directly.
  let overlayListPanel: ListPanel | null = null
  let notesPanel: NotesPanel | null = null
  $: if (view !== 'notes' && notesPanel) notesPanel.rememberBeforeLeaving()
  let notesTrashOpen = false
  const noteViewStatesById = new Map<Id, NoteViewState>()
  let wordCapUnlocked = false
  const noTypicalItemMs = new Map<Id, number>()
  let wordCapUnlockTimer: number | null = null
  let selectedMetricId = ''
  let selectedNoteId = ''
  let listOverlay: { listId: Id; date: string; opener: Opener | null } | null = null
  let selectedListOverlayItemIdsByList: Record<Id, Id | null> = {}
  let listOverlayScrollTopsByList: Record<Id, number> = {}
  let listOverlayBottomCollapsesByList: Record<Id, number> = {}
  let listOverlayArmed = false
  // The page the list overlay was opened over. Navigating to any other page
  // hides the overlay, then returning shows it again with its state intact.
  let listOverlayView: View | null = null
  let metricOverlay: { metricId: Id; date: string; opener: Opener | null; questionId?: Id } | null = null
  let importMetricId = ''
  let importOverlayOpen = false
  let importRaw = ''
  let importParser = `// Return an array of rows: { date: 'YYYY-MM-DD', answers: { questionKey: value } }
// questionKey matches a question's prompt (case-insensitive) or its 0-based index.
// Booleans: true/'y'/'yes' -> yes, anything else -> no.
const rows = []
for (const block of raw.trim().split(/\\n(?=\\w+ \\d+:)/)) {
  const header = block.match(/^(\\w+ \\d+):/)
  if (!header) continue
  // map your header to an ISO date here
  rows.push({ date: header[1], answers: {} })
}
return rows`
  let importError = ''
  let importPreview: { date: string; answers: { questionId: Id; value: string }[] }[] | null = null
  let recoveryKeyStatus: RecoveryKeyStatus | null = null
  let recoveryKeyConfirmation = ''
  let recoveryKeyConfirmationError = ''
  let recoveryKeyCopied = false
  let recoveryKeyRotationArchivedAccount = ''
  let recoveryKeyRotationBusy = false
  let recoveryKeyRotationStatus = ''
  let recoveryKeyRotationStatusIsError = false
  let databaseRecoveryKey = ''
  let databaseRecoveryBusy = false
  let databaseRecoveryStatus = ''
  let freezeReportBusy = false
  let freezeReportStatus = ''
  let exportStatus = ''
  let exportStatusIsError = false
  let exportSavedPath = ''
  let exportSettings: ExportSettings | null = null
  let buildInfo: { version: string; commit: string } | null = null
  let availableUpdate: AvailableUpdate | null = null
  // Stays set after "Not now" so Settings can still offer the update.
  let latestUpdate: AvailableUpdate | null = null
  let updateInstallState: 'idle' | 'downloading' | 'installing' = 'idle'
  let updateChecksReady = false
  let lastUpdateCheckAt = 0
  let updateInstallError = ''
  // Settings' manual check: 'current' once GitHub has no newer release.
  let updateCheckState: 'idle' | 'checking' | 'current' | 'error' = 'idle'
  let updateCheckError = ''
  let exportSettingsStatus = ''
  let exportSettingsStatusIsError = false
  let exportSettingsBusy = false
  let widgetHideContentAfterClose = true
  let widgetPrivacySettingsReady = false
  let widgetPrivacySettingsBusy = false
  let widgetPrivacySettingsStatus = ''
  let widgetPrivacySettingsStatusIsError = false
  let recoveryPanelOpen = false
  let quickAddOpen = false
  let quickAddSaving = false
  let quickAddPendingId: Id | null = null
  // Within five minutes of saving an idea, the next quick add can reopen it instead.
  const QUICK_ADD_EDIT_WINDOW_MS = 5 * 60 * 1000
  let lastQuickAddedIdea: { id: Id; at: number } | null = null
  let quickAddCanEditLast = false
  let quickAddEditing = false
  // Set once a recording starts from the dialog.
  let quickAddRecorded = false
  let quickAddReturnFocus: FocusReturn | null = null
  let quickAddText = ''
  let quickAddHTML = ''
  let recoveryEntries: RecoveryEntry[] = []
  let recoveryBusy = false
  let recoveryStatus = ''
  let recoveryStatusIsError = false
  let recoveryExpandedId: string | null = null
  let recoveryListOpen = false
  let backupBrowserOpen = false
  let metadataEntries: MetadataEntry[] = []
  let databaseInspection: DatabaseInspection | null = null
  let databaseInspectionBusy = false
  let databaseCompactionBusy = false
  let listStorageDiagnosticsRefresh = 0
  let databaseMaintenanceStatus: DatabaseMaintenanceStatus | null = null
  let launchMaintenanceStarted = false
  let databaseInspectionError = ''
  let databaseSearch = ''
  let databaseExpandedId: string | null = null
  let databaseCopyStatus = ''
  let databaseLoadingMessages = [...DEFAULT_DATABASE_LOADING_MESSAGES]
  let databaseLoadingMessagesDraft = databaseLoadingMessages.join('\n')
  let databaseLoadingMessageIndex = randomDatabaseLoadingMessageIndex(databaseLoadingMessages)
  let editingDatabaseLoadingMessages = false
  let previousDatabaseLoadingMessages = databaseLoadingMessages
  // Holds the id of the plan whose reminder is being edited.
  let editingReminderPlanId: Id | null = null
  let dailyReminderDraft = ''
  let dailyReminderInput: HTMLInputElement | null = null
  let dailyReminderHistoryRevision = 0
  type TaskContainer = Pick<DailyPlan, 'id' | 'date' | 'items'>
  type ItemSurface = 'plan' | 'day-template' | 'list-template'
  type TreeNode = { id: Id; children: TreeNode[] }
  type ItemSelectionState = {
    selectedItemIds: Id[]
    selectionAnchorId: Id | null
    selectionFocusId: Id | null
  }
  type ItemCaretState = {
    inputId: Id
    start: number
    end: number
  }
  type CompletionUndoCaret = {
    operationId: Id
    containerId: Id
    completedItemId: Id
    target: HTMLElement
    start: number | null
    end: number | null
    completedCaret: TaskCaretOffsets | null
  }
  type PlanKeyboardMoveSession = {
    planId: Id
    itemId: Id
    direction: MoveDirection
    stopBeforeChecked: boolean
  }
  let selectedItemIds: Id[] = []
  let selectionAnchorId: Id | null = null
  let selectionFocusId: Id | null = null
  let selectedItemContext = ''
  let itemStateContext = ''
  let itemContextRestoreNonce = 0
  const itemSelectionsByContext: Record<string, ItemSelectionState> = {}
  const itemCaretsByContext: Record<string, ItemCaretState> = {}
  for (const [context, position] of Object.entries(readTodayItemPositions())) {
    if (position.selection) itemSelectionsByContext[context] = position.selection
    else if (position.caret) itemCaretsByContext[context] = position.caret
  }
  let todayItemPositionsTimer: number | null = null
  let pendingTodayItemPositionContext = ''
  let explicitTodayReveals = 0
  let completionUndoCaret: CompletionUndoCaret | null = null
  let planKeyboardMoveSession: PlanKeyboardMoveSession | null = null
  let selectingItems = false
  type PlanItemClipboard = { items: PlanItem[]; cut: boolean; sourceDate: string; portable?: boolean }
  type TemplateItemClipboard =
    | {
      kind: 'day-template'
      items: TemplateItem[]
      cut: boolean
      listExpansions?: import('./lib/types').TemplateListExpansion[]
      questions?: import('./lib/types').TemplateQuestion[]
      conditions?: import('./lib/types').TemplateItemCondition[]
    }
    | { kind: 'list-template'; items: ListTemplateItem[]; cut: boolean; questions?: import('./lib/types').TemplateQuestion[] }
  type ItemClipboard = PlanItemClipboard | TemplateItemClipboard
  type ClipboardContents = { imageDataURL?: string | null; structuredPayload: string | null; plainText: string | null; html: string | null }
  // Browser-only fallback for Vite/Playwright, where native pasteboard commands do
  // not exist. It is accepted only while its plain text still matches the real clipboard.
  let browserItemClipboard: ItemClipboard | null = null
  let clipboardWritePending: Promise<unknown> | null = null
  type AndroidBackListener = Awaited<ReturnType<typeof onBackButtonPress>>
  let androidBackListener: AndroidBackListener | null = null
  let androidBackRegistration: Promise<AndroidBackListener> | null = null
  let androidBackWanted = false
  // Template review: every row of a day or list template is re-confirmed one at a
  // time. Discarding is instant; keeping waits out the read-cooldown so the template
  // is recommitted to on purpose rather than skimmed through. Discards are applied
  // to the template in one undoable step once the queue empties.
  type TemplateReviewNode = { id: Id; depth: number; html: string; empty: boolean; timeLabel: string | null }
  let templateReview: {
    kind: TemplateReviewKind
    templateId: Id
    name: string
    nodes: TemplateReviewNode[]
    index: number
    kept: number[]
    discarded: number[]
  } | null = null
  let templateReviewReady = false
  let templateReviewProgress = 0
  let cancelTemplateReviewCooldownFrames: (() => void) | null = null
  // Discarded cards sweep off before collapsing, without blocking the next decision.
  let templateReviewSweeping: number[] = []
  let templateReviewList: HTMLDivElement | null = null
  let itemTextDragOrigin: { itemId: Id; input: HTMLElement } | null = null
  let preserveSelectionFocusUntil = 0
  $: syncAndroidBackListener(isAndroid && isTauri())
  let newGoalName = ''
  let newGoalNameHtml = ''
  // Bumped after adding so the still-focused name editor clears its DOM.
  let newGoalFormResets = 0
  let newGoalCadenceDays = 1
  let newGoalTerms = ''
  let newGoalTermsHtml = ''
  let newGoalHue = randomGoalHue()
  let goalFormStatus = ''
  let newGoalNameMismatch = false
  let goalSearch = ''
  let goalSearchInput: HTMLInputElement | null = null
  let projectsPanel: ProjectsPanel | null = null
  let ideasPanel: IdeasPanel | null = null
  let goalStatsOpen = false
  let goalsCopyState: 'idle' | 'copied' | 'failed' = 'idle'
  let goalsCopyResetTimer: ReturnType<typeof setTimeout> | undefined
  let highlightedGoalCardId: Id | null = null
  let lockedGoalOrder: Id[] | null = null

  // Svelte's legacy prop/store equality treats arrays as changed even when the
  // reference is identical. Keep stable collection references so editing one
  // plan item does not invalidate unrelated, expensive trees (most notably the
  // goal-history grid) on every keystroke.
  let templates = $plannerStore.templates
  let listTemplates = $plannerStore.listTemplates
  let lists = $plannerStore.lists
  let metrics = $plannerStore.metrics
  let allNotes = $plannerStore.notes
  let notes = allNotes.filter((note) => !isNoteTrashed(note))
  let goals = $plannerStore.goals
  let goalCompletions = $plannerStore.goalCompletions
  let goalHistoryGoals = goals
  let goalHistoryUpdateTimer: number | null = null
  let goalNameEditing = false
  $: if (templates !== $plannerStore.templates) templates = $plannerStore.templates
  $: if (listTemplates !== $plannerStore.listTemplates) listTemplates = $plannerStore.listTemplates
  $: if (lists !== $plannerStore.lists) lists = $plannerStore.lists
  $: if (metrics !== $plannerStore.metrics) metrics = $plannerStore.metrics
  $: if (allNotes !== $plannerStore.notes) {
    allNotes = $plannerStore.notes
    notes = allNotes.filter((note) => !isNoteTrashed(note))
  }
  $: if (goals !== $plannerStore.goals) goals = $plannerStore.goals
  $: if (goalCompletions !== $plannerStore.goalCompletions) goalCompletions = $plannerStore.goalCompletions
  $: {
    const matchTerms = parseMatchTerms(newGoalTerms)
    newGoalNameMismatch = Boolean(
      newGoalName.trim() && matchTerms.length > 0 && !goalNameMatchesAnyTerm(newGoalName, matchTerms),
    )
  }
  // The native store holds placeholder goals until the database opens. Show the
  // loaded goals at once instead of debouncing them like an edit.
  let goalHistoryAwaitingLoad = isTauri()
  $: if (goals !== goalHistoryGoals) {
    if (goalHistoryAwaitingLoad) {
      goalHistoryGoals = goals
      if (!$databaseLoadPending) goalHistoryAwaitingLoad = false
    } else {
      scheduleGoalHistoryUpdate()
    }
  }
  $: displayedPlanDate = celebrationPreview?.previewDate ?? $plannerStore.activePlanDate
  $: activePlan = $plannerStore.plans.find((plan) => plan.date === displayedPlanDate)
  $: currentDayPlan = $plannerStore.plans.find((plan) => plan.date === currentDay)
  $: nextTask = view === 'next' && currentDayPlan ? findNextTask(currentDayPlan.items) : null
  // Scroll position is remembered per page. Today scrolls independently for each
  // date, and List Templates scrolls independently for each template.
  $: scrollPageKey =
    view === 'today'
      ? `today:${displayedPlanDate || ''}`
      : view === 'listTemplates'
        ? `list-template:${selectedListTemplate?.id ?? ''}`
        : `view:${view}`
  $: if (workspaceViewStateReady) restoreScrollForPage(scrollPageKey)
  $: activeDailyReminder = activePlan?.dailyReminder ?? DEFAULT_DAILY_REMINDER
  $: if (!editingReminderPlanId) dailyReminderDraft = activeDailyReminder
  $: if ($plannerStore.historyRevision !== dailyReminderHistoryRevision) {
    dailyReminderHistoryRevision = $plannerStore.historyRevision
    if (editingReminderPlanId) {
      const editedPlan = $plannerStore.plans.find((plan) => plan.id === editingReminderPlanId)
      if (editedPlan) dailyReminderDraft = editedPlan.dailyReminder
    }
  }
  $: selectedTemplate = templates.find((template) => template.id === selectedTemplateId) ?? templates[0]
  $: selectedTemplateTimeWarnings = buildItemTimeWarnings(selectedTemplate?.items ?? [])
  $: if (!selectedTemplateId && templates[0]) selectedTemplateId = templates[0].id
  $: if (dayTemplateSelectionReady && templates.length > 0 && !templates.some((template) => template.id === selectedTemplateId)) {
    selectedTemplateId = templates[0].id
  }
  $: if (dayTemplateSelectionReady && selectedTemplate) {
    localStorage.setItem(DAY_TEMPLATE_SELECTION_KEY, selectedTemplate.id)
  }

  // ---- Lists ----
  $: if (view === 'lists') listHistoryNavigationVisible = true
  $: if (view === 'projectHistory') projectHistoryNavigationVisible = true
  // Archived lists are hidden from Lists but stay visible in List History.
  $: activeListTemplates = listTemplates.filter((template) => !template.archivedAt)
  $: selectedListTemplate = activeListTemplates.find((template) => template.id === selectedListTemplateId) ?? activeListTemplates[0]
  $: if (!selectedListTemplateId && activeListTemplates[0]) selectedListTemplateId = activeListTemplates[0].id
  $: if (listTemplatesViewStateReady && !activeListTemplates.some((template) => template.id === selectedListTemplateId)) {
    selectedListTemplateId = activeListTemplates[0]?.id ?? ''
  }
  $: if (listTemplatesViewStateReady) persistListTemplatesViewState(selectedListTemplateId)
  $: if (!listViewTemplateId && listTemplates[0]) listViewTemplateId = (activeListTemplates[0] ?? listTemplates[0]).id
  $: listViewTemplate = listTemplates.find((template) => template.id === listViewTemplateId)
  $: selectedListExpectedWordCount = selectedListTemplate ? expectedWordCount(selectedListTemplate.items, 1, metrics) : 0
  $: selectedListWordCount = Math.round(selectedListExpectedWordCount)
  $: selectedListTotalWordCount = selectedListTemplate ? totalWordCount(selectedListTemplate.items, metrics) : 0
  $: selectedArchivedListItems = [...(selectedListTemplate?.archivedItems ?? [])]
    .sort((left, right) => right.archivedAt.localeCompare(left.archivedAt))
  // Only the list-template page shows these stats, so skip the work elsewhere.
  $: selectedListTiming =
    view === 'listTemplates' && selectedListTemplate ? summarizeListTiming(lists, selectedListTemplate.id, selectedListTemplate.items) : null
  $: showListTrimNudge =
    selectedListTemplate !== undefined &&
    selectedListTiming !== null &&
    shouldSuggestTrim(selectedListTiming, selectedListTemplate.idealMinutes)
  $: listViewInstance = lists.find(
    (list) => list.listTemplateId === listViewTemplateId && list.date === $plannerStore.activePlanDate,
  )

  // ---- Metrics ----
  // Archived quizzes leave the rail but stay openable from its Archived section.
  $: activeMetrics = metrics.filter((metric) => !metric.archivedAt)
  $: archivedMetrics = metrics.filter((metric) => metric.archivedAt)
  $: selectedMetric = metrics.find((metric) => metric.id === selectedMetricId) ?? activeMetrics[0]
  $: if (!selectedMetricId && activeMetrics[0]) selectedMetricId = activeMetrics[0].id
  $: if (!importMetricId && metrics[0]) importMetricId = metrics[0].id
  // ---- Notes ----
  $: if (!selectedNoteId && notes[0]) selectedNoteId = notes[0].id
  $: rememberSelectedNoteGroup(selectedNoteId, allNotes)
  // When a version disappears (undo, sync), stay on another version of the same note.
  $: if (selectedNoteId && !allNotes.some((note) => note.id === selectedNoteId)) selectedNoteId = fallbackNoteId(notes)

  // A second note can sit beside the selected one; dragging a card from the
  // notes list to either side of the notes area opens it there.
  let noteSplit: NoteSplit = null
  let draggingNoteId: Id | null = null
  let noteDropSide: NoteSplitSide | null = null
  let notesSplitElement: HTMLElement | null = null
  $: splitOpen = Boolean(noteSplit) && !notesTrashOpen
  $: if (noteSplit && (noteSplit.noteId === selectedNoteId || !notes.some((note) => note.id === noteSplit?.noteId))) noteSplit = null

  function selectPrimaryNote(noteId: Id) {
    if (noteSplit && noteId === noteSplit.noteId) {
      noteSplit = notes.some((note) => note.id === selectedNoteId) ? { ...noteSplit, noteId: selectedNoteId } : null
    }
    selectedNoteId = noteId
  }

  function selectSplitNote(noteId: Id) {
    if (!noteSplit) return
    if (!noteId) noteSplit = null
    else if (noteId === selectedNoteId) {
      selectedNoteId = noteSplit.noteId
      noteSplit = { ...noteSplit, noteId }
    } else noteSplit = { ...noteSplit, noteId }
  }

  function closePrimaryNotePane() {
    if (!noteSplit) return
    selectedNoteId = noteSplit.noteId
    noteSplit = null
  }

  async function binSplitNote(noteId: Id) {
    if (binNote(noteId)) noteSplit = null
    return false
  }

  function isNoteDrag(event: DragEvent) {
    return draggingNoteId !== null && Array.from(event.dataTransfer?.types ?? []).includes(NOTE_DRAG_TYPE)
  }

  function dragNoteOverSplit(event: DragEvent) {
    if (!isNoteDrag(event) || !notesSplitElement) return
    event.preventDefault()
    event.dataTransfer!.dropEffect = 'move'
    noteDropSide = noteSplitSideAt(event.clientX, notesSplitElement.getBoundingClientRect())
  }

  function dropNoteOnSplit(event: DragEvent) {
    if (!isNoteDrag(event) || !notesSplitElement) return
    event.preventDefault()
    const noteId = event.dataTransfer!.getData(NOTE_DRAG_TYPE) || draggingNoteId!
    const side = noteSplitSideAt(event.clientX, notesSplitElement.getBoundingClientRect())
    const next = dropNoteIntoSplit(selectedNoteId, noteSplit, noteId, side)
    endNoteDrag()
    selectedNoteId = next.primaryId
    noteSplit = next.split
  }

  function endNoteDrag() {
    draggingNoteId = null
    noteDropSide = null
  }

  let lastSelectedNoteGroupId = ''
  function rememberSelectedNoteGroup(noteId: Id, candidates: Note[]) {
    const selected = candidates.find((note) => note.id === noteId)
    if (selected) lastSelectedNoteGroupId = noteVersionGroupId(selected)
  }

  function fallbackNoteId(candidates: Note[]) {
    return candidates.find((note) => noteVersionGroupId(note) === lastSelectedNoteGroupId)?.id ?? candidates[0]?.id ?? ''
  }

  function rememberNoteViewState(noteId: Id, state: NoteViewState) {
    noteViewStatesById.set(noteId, state)
  }

  // ---- Overlays: auto-close a list toast once every box is checked ----
  // Only auto-close when the list *transitions* to complete while open, so
  // reopening an already-finished list lets you review it instead of slamming shut.
  $: listOverlayInstance = listOverlay ? lists.find((list) => list.id === listOverlay?.listId) : null
  $: if (listOverlay && listOverlayInstance) {
    if (!allPlanItemsDone(listOverlayInstance.items)) {
      listOverlayArmed = true
    } else if (listOverlayArmed) {
      completeListOverlay()
    }
  }
  $: metricOverlayMetric = metricOverlay ? metrics.find((metric) => metric.id === metricOverlay?.metricId) : null
  $: metricOverlayAnswers =
    metricOverlay && metricOverlayMetric ? answersForEntry($plannerStore.metricEntries, metricOverlay.metricId, metricOverlay.date) : {}
  $: canGenerateDisplayedDay = displayedPlanDate >= currentDay || !activePlan
  $: dayTemplateShortcuts = dayTemplateShortcutLetters(templates.map((template) => template.name || 'Untitled day'))
  $: dayGenerationTemplateId = $plannerStore.dayGenerations.find(({ id }) => id === displayedPlanDate)?.templateId
  $: generateButtonLabel = 'Generate day'
  $: activeGoalCount = goals.filter((goal) => isGoalActiveOnDate(goal, currentDay)).length
  $: sortedGoals = sortGoalsByUrgency(goals, goalCompletions, currentDay)
  $: lockGoalOrderForCurrentVisit(view, sortedGoals)
  $: displayedGoals = lockedGoalOrder ? applyGoalOrder(sortedGoals, lockedGoalOrder) : sortedGoals
  $: filteredGoals = filterGoalsByPhrase(displayedGoals, goalSearch)
  $: activeFilteredGoals = filteredGoals.filter((goal) => isGoalActiveOnDate(goal, currentDay))
  $: archivedFilteredGoals = filteredGoals.filter((goal) => !isGoalActiveOnDate(goal, currentDay))
  $: groupedFilteredGoals = [...activeFilteredGoals, ...archivedFilteredGoals]
  $: themeId = selectedThemeForDate(deviceAppearance, currentDay)
  $: effectiveThemeId = effectiveThemeForDate(deviceAppearance, currentDay)
  $: randomThemeScheduled = deviceAppearance.themeId !== 'random'
    && deviceAppearance.randomThemeStartDate > currentDay
  $: colorSchemePreference = selectedColorSchemeForDate(deviceAppearance, currentDay)
  $: systemColorSchemeScheduled = deviceAppearance.colorScheme !== 'system'
    && deviceAppearance.systemColorSchemeStartDate > currentDay
  $: if (
    preferencesReady
    && deviceAppearance.colorScheme !== 'system'
    && deviceAppearance.systemColorSchemeStartDate
    && deviceAppearance.systemColorSchemeStartDate <= currentDay
  ) {
    activateScheduledSystemColorScheme()
  }
  $: if (
    preferencesReady
    && deviceAppearance.themeId !== 'random'
    && deviceAppearance.randomThemeStartDate
    && deviceAppearance.randomThemeStartDate <= currentDay
  ) {
    activateScheduledRandomTheme()
  }
  $: doneTintColor = deviceAppearance.doneTintColor
  $: checkboxColor = deviceAppearance.checkboxColor
  $: historicalThemeId = view === 'today'
    && !celebrationPreview
    && displayedPlanDate < currentDay
    ? replicatedDayTheme($plannerStore.preferences, displayedPlanDate)
    : null
  $: displayedThemeId = historicalThemeId
    ? normalizePresetThemeId(historicalThemeId)
    : effectiveThemeId
  $: document.documentElement.dataset.colorScheme = effectiveColorScheme(
    colorSchemePreference,
    systemPrefersDark,
  )
  $: applyThemeStyles(displayedThemeId)
  $: observeCurrentTodayTheme(
    preferencesReady
      && view === 'today'
      && !celebrationPreview
      && displayedPlanDate === currentDay,
    currentDay,
    effectiveThemeId,
  )
  $: if ($plannerStore.preferences.databaseLoadingMessages !== previousDatabaseLoadingMessages) {
    previousDatabaseLoadingMessages = $plannerStore.preferences.databaseLoadingMessages
    databaseLoadingMessages = $plannerStore.preferences.databaseLoadingMessages
    databaseLoadingMessageIndex = randomDatabaseLoadingMessageIndex(databaseLoadingMessages)
    if (!editingDatabaseLoadingMessages) databaseLoadingMessagesDraft = databaseLoadingMessages.join('\n')
  }
  $: activeTheme = THEME_PRESETS.find((theme) => theme.id === displayedThemeId) ?? THEME_PRESETS[0]
  $: doneTintHex = doneTintColor || activeTheme.doneColor
  $: checkboxColorHex = checkboxColor || activeTheme.checkboxColor
  $: doneTintPickerColor = hexToPickerColor(doneTintHex)
  $: checkboxPickerColor = hexToPickerColor(checkboxColorHex)
  // Blend the chosen color in lightly so the row reads as a tint, not a fill.
  $: doneTintValue = `color-mix(in srgb, ${doneTintHex} 14%, transparent)`
  // XP and Vista draw real bitmaps, which only stay crisp at whole-pixel scales.
  $: windowsChrome = activeTheme.id === 'windowsxp' || activeTheme.id === 'windowsvista'
  $: if (isTauri() && !isMobile) applyDefaultZoom(windowsChrome ? 1 : APP_DEFAULT_ZOOM)
  // Retro themes draw their own caption in wide windows, with buttons that
  // replace the traffic lights. Narrow windows keep the native ones. Wide
  // mobile windows (Samsung DeX) get the caption without window buttons.
  $: captionVariant = windowsChrome ? 'windows' as const : activeTheme.id === 'system1' ? 'mac' as const : null
  let wideWindow = typeof matchMedia === 'function' && matchMedia('(min-width: 761px)').matches
  // Behaviour follows the layout on screen, not the device: a phone driving a
  // desktop-sized window (Samsung DeX) is used with a keyboard and mouse.
  $: phoneLayout = isMobile && !wideWindow
  $: mobileHeaderSelection = phoneLayout && isAndroid && selectedItemIds.length > 0
  let windowFullscreen = false
  $: drawsWindowButtons = Boolean(captionVariant) && wideWindow
  // Reapplied on every full-screen change, since macOS rebuilds the title bar then.
  $: if (isMac && !isMobile) {
    void windowFullscreen
    setNativeWindowButtonsHidden(drawsWindowButtons)
  }
  $: appShellStyle = [
    doneTintColor ? `--done-tint: ${doneTintValue}; --done-color: ${doneTintHex}` : '',
    checkboxColor ? `--checkbox-checked: ${checkboxColorHex}` : '',
    checkboxColor
      ? `--checkbox-checked-hover: color-mix(in srgb, ${checkboxColorHex} 88%, black)`
      : '',
  ]
    .filter(Boolean)
    .join('; ')
  $: contentShellStyle = [
    !goalRhythmVisible || view !== 'today'
      ? '--goal-history-height: 0px'
      : goalHistoryHeight != null
        ? `--goal-history-height: ${goalHistoryHeight}px`
        : '',
  ]
    .filter(Boolean)
    .join('; ')
  // Before viewMaximized: returning to a recent IMAX page sets maximizedView.
  $: followViewWithImax(view)
  $: viewMaximized = maximizedView === view
  // Derived rather than computed on demand so switching surfaces retriggers the guard below.
  $: if (view !== 'projects' && view !== 'projectHistory') openProjectId = ''
  $: openProject = view === 'projects' || view === 'projectHistory'
    ? $plannerStore.projects.find((project) => project.id === openProjectId)
    : undefined
  // The task tree being edited: the open project's, or the displayed day's.
  $: activeTasks = (openProject
    ? { id: openProject.id, date: '', items: [projectRootTask(openProject)] }
    : activePlan) as TaskContainer | undefined
  $: activeItemContext =
    openProject
      ? `project:${openProject.id}`
      : view === 'today' && activePlan
      ? `plan:${activePlan.id}`
      : view === 'templates' && selectedTemplate
        ? `day-template:${selectedTemplate.id}`
        : view === 'listTemplates' && selectedListTemplate
          ? `list-template:${selectedListTemplate.id}`
          : ''
  $: if (activeItemContext !== itemStateContext) void switchItemContext(activeItemContext)
  // After the context switch, which can restore a remembered selection.
  $: selectedItemIdSet = new Set(selectedItemIds)
  $: if (itemStateContext.startsWith('plan:')) scheduleTodayItemPositionPersist(selectedItemIds)
  // The list overlay toast belongs to the page it was opened over: leaving that
  // page hides it, returning shows it again (its state + selection persist).
  $: listOverlayVisible = Boolean(listOverlay && listOverlayInstance && view === listOverlayView)
  $: if (!listOverlayVisible && listOverlayInstance && overlayListPanel) overlayListPanel.rememberBeforeLeaving()
  $: if (workspaceViewStateReady && !celebrationPreview) {
    persistWorkspaceViewState(
      view,
      listOverlay,
      listOverlayView,
      selectedListOverlayItemIdsByList,
      listOverlayScrollTopsByList,
      listOverlayBottomCollapsesByList,
    )
  }
  $: filteredDatabaseOperations = filterDatabaseRows(databaseInspection?.operations ?? [], databaseSearch)
  $: filteredDatabaseHistoryEntries = filterDatabaseRows(databaseInspection?.historyEntries ?? [], databaseSearch)
  $: filteredDatabasePlans = filterDatabaseRows(databaseInspection?.plans ?? [], databaseSearch)
  $: observeActivePlanCompletion(activePlan, displayedPlanDate, view, completionTrackingReady)
  $: observeGoalItemCompletions(activePlan, view, completionTrackingReady)
  $: observeListCompletions(
    lists,
    view === 'lists' ? (listViewInstance?.id ?? null) : null,
    listOverlayVisible ? (listOverlayInstance?.id ?? null) : null,
    completionTrackingReady,
  )

  function allPlanItemsDone(items: PlanItem[]): boolean {
    if (items.length === 0) return false
    return items.every((item) => item.done && (item.children.length === 0 || allPlanItemsDone(item.children)))
  }

  function openLists() {
    view = 'listTemplates'
    listHistoryNavigationVisible = false
  }

  function openTodaysList(template: ListTemplate) {
    openLink({ kind: 'list', listTemplateId: template.id, label: template.name }, null, currentDay)
  }

  function openListHistory() {
    view = 'lists'
    listHistoryNavigationVisible = true
  }

  function openProjects() {
    view = 'projects'
    projectHistoryNavigationVisible = false
  }

  function openProjectHistory() {
    view = 'projectHistory'
    projectHistoryNavigationVisible = true
  }

  function mobileDrawerWidth() {
    return Math.min(window.innerWidth * 0.86, 320)
  }

  function previewMobileDrawer(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary || mobileDrawerPressPointerId !== null) return
    // Keep release on the opener, even if the finger drifts or the drawer
    // moves over it during the press.
    if (event.isTrusted) (event.currentTarget as HTMLButtonElement).setPointerCapture(event.pointerId)
    mobileDrawerPressPointerId = event.pointerId
    mobileDrawerPressing = true
  }

  function finishMobileDrawerPress() {
    mobileDrawerPressPointerId = null
    mobileDrawerOpen = true
    mobileDrawerPressing = false
  }

  function releaseMobileDrawerPress(event: PointerEvent) {
    if (event.pointerId !== mobileDrawerPressPointerId) return
    // A touch release need not produce a click. Commit before the preview
    // disappears instead of racing a timer against that optional event.
    finishMobileDrawerPress()
  }

  function cancelMobileDrawerPress(event: PointerEvent) {
    if (event.pointerId !== mobileDrawerPressPointerId) return
    mobileDrawerPressPointerId = null
    mobileDrawerPressing = false
  }

  // Preview only the existing selection styling. Never navigate on pointerdown:
  // a press may turn into scrolling or the drawer's close gesture.
  function previewMobileNavigation(node: HTMLElement) {
    let press: { id: number; x: number; y: number } | null = null
    function reset() {
      press = null
      mobileNavPreview = null
    }
    function down(event: PointerEvent) {
      if (!mobileDrawerOpen || event.button !== 0 || !event.isPrimary) return
      const button = (event.target as Element).closest<HTMLButtonElement>('button[data-nav-view]')
      if (!button || !node.contains(button)) return
      press = { id: event.pointerId, x: event.clientX, y: event.clientY }
      mobileNavPreview = button.dataset.navView as View
    }
    function move(event: PointerEvent) {
      if (press?.id !== event.pointerId) return
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) reset()
    }
    function end(event: PointerEvent) {
      if (press?.id !== event.pointerId) return
      if (event.type === 'pointercancel') return reset()
      // Keep a tap's selection through to its click instead of flipping back
      // between release and navigation. Clear it if no navigation follows.
      press = null
      const revision = mobileNavRevision
      setTimeout(() => {
        if (!press && revision === mobileNavRevision) mobileNavPreview = null
      }, 500)
    }
    node.addEventListener('pointerdown', down)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return {
      destroy() {
        node.removeEventListener('pointerdown', down)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      },
    }
  }

  function closeMobileDrawer() {
    mobileNavRevision += 1
    mobileNavPreview = null
    mobileDrawerOpen = false
    mobileDrawerPressing = false
    mobileDrawerPressPointerId = null
    finishMobileDrawerGesture()
  }

  async function openActiveProject(projectId: Id) {
    linkedProjectId = ''
    await selectMobileDrawerView('projects')
    await tick()
    linkedProjectId = projectId
  }

  async function selectMobileDrawerView(nextView: View) {
    const revealNextTask = nextView === 'today' && view === 'today'
    if (mobileDrawerOpen) {
      const revision = ++mobileNavRevision
      mobileNavPreview = nextView
      // Give the selected button a paint before mounting the destination can
      // occupy the main thread. Desktop navigation stays synchronous.
      await tick()
      await waitForAnimationFrame()
      await waitForAnimationFrame()
      if (revision !== mobileNavRevision || !mobileDrawerOpen) return
    }
    openMobileDrawerView(nextView)
    if (revealNextTask) void revealTodayNextTask()
  }

  // Choosing Today while it is already open returns to today's plan and moves
  // to its next unchecked task, overriding any remembered place on it.
  async function revealTodayNextTask() {
    const today = todayISO()
    explicitTodayReveals += 1
    try {
      if (displayedPlanDate !== today) plannerStore.setActivePlanDate(today)
      // Let the page's own scroll and caret restoration finish first.
      await tick()
      await waitForAnimationFrame()
      const plan = $plannerStore.plans.find((plan) => plan.date === today)
      if (plan && view === 'today') await revealNextTaskInPlan(plan)
    } finally {
      explicitTodayReveals -= 1
    }
  }

  // Today opens at the next unchecked task whenever it has no remembered place:
  // a new day, after a long absence, or a page that was never scrolled or edited.
  async function revealDefaultTodayTask() {
    await tick()
    if (
      explicitTodayReveals > 0 ||
      view !== 'today' ||
      celebrationPreview ||
      // An open list or metric overlay is where the user is.
      (listOverlay && listOverlayView === view) ||
      metricOverlay ||
      !activePlan ||
      activePlan.date !== currentDay ||
      selectedItemIds.length > 0 ||
      itemCaretsByContext[`plan:${activePlan.id}`] ||
      currentWorkspaceScrollTop() !== 0
    ) return
    await revealNextTaskInPlan(activePlan)
  }

  // The next task is the first unchecked one, descending into its first
  // unchecked subtask for as long as there is one.
  async function revealNextTaskInPlan(plan: DailyPlan) {
    const next = findNextTask(plan.items)
    if (!next) return
    for (const ancestor of next.ancestors) setPlanItemCollapsed(ancestor.id, false)
    clearItemSelection()
    await tick()
    const row = workspaceEl?.querySelector<HTMLElement>(
      `[data-plan-item-id="${CSS.escape(next.item.id)}"][data-item-container-id="${CSS.escape(plan.id)}"]`,
    )
    if (!row) return
    row.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    keepBelowPinnedParents(row)
    // Focusing a task in the phone layout would raise the keyboard, so only scroll there.
    if (!phoneLayout) await focusTaskById(plan.id, next.item.id)
  }

  function openMobileDrawerView(nextView: View) {
    closeMobileDrawer()
    if (nextView === 'settings' && view === 'today') captureRenderedPlanSnapshot()
    if (nextView === 'listTemplates') {
      openLists()
    } else if (nextView === 'lists') {
      openListHistory()
    } else if (nextView === 'projects') {
      openProjects()
    } else if (nextView === 'projectHistory') {
      openProjectHistory()
    } else if (nextView === 'goals') {
      void openGoals()
    } else {
      view = nextView
    }
  }

  async function openSyncError() {
    openMobileDrawerView('settings')
    await tick()
    // Let the page's saved scroll position restore before targeting the error.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (view !== 'settings') return
    const error = document.getElementById('sync-error')
    error?.focus({ preventScroll: true })
    error?.scrollIntoView({ block: 'center' })
  }

  function openMobileDrawerSearch() {
    closeMobileDrawer()
    documentFindOpen = false
    searchOpen = true
  }

  // A press made while an earlier undo or redo is still waiting on the
  // database (for example behind a sync pass) is dropped rather than queued.
  // Queued presses all landed late and undid far more than intended. Presses
  // during the quick reveal that follows still queue so fast typing works.
  let historyQueue = Promise.resolve()
  let historyAwaitingDatabase = false
  let historyNotice = ''
  let historyNoticeTimer: ReturnType<typeof setTimeout> | undefined

  async function undoAndOpenDestination() {
    await queueHistory('undo')
  }

  async function redoAndOpenDestination() {
    await queueHistory('redo')
  }

  async function queueHistory(direction: 'undo' | 'redo') {
    if (historyAwaitingDatabase) return
    historyAwaitingDatabase = true
    historyQueue = historyQueue.then(() => applyHistoryAndReveal(direction)).catch((error) => {
      historyAwaitingDatabase = false
      console.error(`Could not ${direction}`, error)
    })
    await historyQueue
  }

  async function applyHistoryAndReveal(direction: 'undo' | 'redo') {
    const before = $plannerStore
    const editorSelection = captureTreeEditorSelection()
    const latestOperationId = before.operations.at(-1)?.id
    const completionCaret = direction === 'undo' && completionUndoCaret &&
      completionUndoCaret.operationId === latestOperationId && completionUndoCaretIsUntouched()
        ? completionUndoCaret : null
    completionUndoCaret = null
    try {
      let changed
      try {
        changed = direction === 'undo' ? await plannerStore.undo() : await plannerStore.redo()
      } finally {
        historyAwaitingDatabase = false
      }
      if (!changed) return
      const destination = historyDestination(before, $plannerStore)
      // Next shows today's plan changes in place, so undo stays there instead
      // of jumping to Today, whose editor rows are not mounted.
      const stayOnNext = view === 'next' && destination?.view === 'today'
      if (destination && !stayOnNext) await revealHistoryDestination(destination)
      if (stayOnNext) {
        // Leave focus alone.
      } else if (completionCaret) {
        await focusTaskById(completionCaret.containerId, completionCaret.completedItemId, completionCaret.completedCaret ?? undefined)
      } else if (destination?.entityId === editorSelection?.containerId) {
        restoreTreeEditorSelection(editorSelection)
      }
      historyNotice = `${direction === 'undo' ? 'Undid' : 'Redid'} ${destination?.label ?? 'change'}`
      stopKeyboardScroll()
      clearTimeout(historyNoticeTimer)
      historyNoticeTimer = setTimeout(() => { historyNotice = '' }, 4000)
    } catch (error) {
      historyNotice = `Could not ${direction}: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  async function revealHistoryDestination(destination: HistoryDestination) {
    // An explicit destination replaces Today's default next-task reveal.
    explicitTodayReveals += 1
    try {
      await revealHistoryDestinationTarget(destination)
    } finally {
      explicitTodayReveals -= 1
    }
  }

  async function revealHistoryDestinationTarget(destination: HistoryDestination) {
    searchOpen = false
    documentFindOpen = false
    // Preserve a list parked on another page unless it would cover the destination.
    if (listOverlayVisible || destination.view === listOverlayView) listOverlay = null
    metricOverlay = null
    clearItemSelection()
    closeMobileDrawer()
    const { view: nextView, entityId, itemId, date } = destination
    if (nextView === 'today' || nextView === 'lists') {
      const alreadyDisplayed = nextView === 'today' && view === 'today' && displayedPlanDate === date
      if (date && !alreadyDisplayed) plannerStore.setActivePlanDate(date)
      if (nextView === 'lists') listViewTemplateId = destination.listTemplateId ?? ''
    } else if (nextView === 'templates') selectedTemplateId = entityId
    else if (nextView === 'listTemplates') {
      selectedListTemplateId = entityId
      listArchiveOpen = false
    } else if (nextView === 'notes') {
      selectedNoteId = entityId
      const note = $plannerStore.notes.find((note) => note.id === entityId)
      notesTrashOpen = note ? isNoteTrashed(note) : false
    } else if (nextView === 'metrics') selectedMetricId = entityId
    else if (nextView === 'goals') goalSearch = ''
    // Undoing an add removes the project, so there is nothing to reveal.
    else if (nextView === 'projects') linkedProjectId = !$plannerStore.projects.some((project) => project.id === entityId) || view === 'projectHistory' ? '' : entityId
    // Project History shows stretches, so undoing one stays there.
    openMobileDrawerView(nextView === 'projects' && view === 'projectHistory' ? 'projectHistory' : nextView)
    await tick()
    if (nextView === 'metrics' && date && $plannerStore.metrics.some((metric) => metric.id === entityId)) {
      metricOverlay = { metricId: entityId, date, opener: null, questionId: itemId }
      await tick()
    }
    // Let page and note scroll restoration finish before the explicit reveal.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const attribute = {
      today: 'data-plan-item-id', lists: 'data-plan-item-id', templates: 'data-template-item-id',
      listTemplates: 'data-list-template-item-id', notes: 'data-note-item-id',
      projects: 'data-plan-item-id', ideas: 'data-plan-item-id', metrics: 'data-metric-question-id', goals: 'data-goal-id',
    }[nextView]
    const targetId = nextView === 'goals' ? entityId : itemId
    // Goals have no container, and a note's rows only belong to the open note.
    const containerAttribute = nextView === 'goals' || nextView === 'notes' ? '' : `[data-item-container-id="${CSS.escape(entityId)}"]`
    const row = targetId ? workspaceEl?.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(targetId)}"]${containerAttribute}`) : null
    const containerSelector = {
      today: `[data-plan-item-scope="${CSS.escape(entityId)}"]`, lists: '.list-panel',
      templates: '.template-panel', listTemplates: '.template-panel',
      projects: `#project-${CSS.escape(entityId)}`, ideas: `[data-plan-item-scope="${CSS.escape(entityId)}"]`, notes: '.note-document', metrics: '.metric-card', goals: '.goal-list',
    }[nextView]
    const target = (metricOverlay ? document.querySelector<HTMLElement>('.metric-quiz') : row) ??
      workspaceEl?.querySelector<HTMLElement>(containerSelector) ?? workspaceEl?.querySelector<HTMLElement>('h2')
    if (!target) return
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true
    }
    const rect = target.getBoundingClientRect()
    const scroller = findScrollContainer(target)
    const bounds = scroller?.getBoundingClientRect()
    if (rect.top < Math.max(bounds?.top ?? 0, isMobile ? 64 : 0) || rect.bottom > Math.min(bounds?.bottom ?? innerHeight, innerHeight)) {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      keepBelowPinnedParents(target)
    }
  }

  function handleTaskCompletionFocus(event: Event) {
    if (!(event instanceof CustomEvent)) return
    const detail = event.detail as TaskCompletionFocusDetail
    const target = event.target
    const operation = $plannerStore.operations.at(-1)
    if (
      !detail.completedItemId ||
      !(target instanceof HTMLElement) ||
      !operation ||
      !operationMatchesCompletionFocus(operation.type, operation.payload, detail)
    ) {
      return
    }

    let start: number | null = null
    let end: number | null = null
    const selection = document.getSelection()
    if (target.matches('[contenteditable="true"]')) {
      if (!selection || selection.rangeCount === 0) return
      const range = selection.getRangeAt(0)
      if (!target.contains(range.startContainer) || !target.contains(range.endContainer)) return
      start = textOffsetForRangeBoundary(target, range.startContainer, range.startOffset)
      end = textOffsetForRangeBoundary(target, range.endContainer, range.endOffset)
    }

    completionUndoCaret = {
      operationId: operation.id,
      containerId: detail.containerId,
      completedItemId: detail.completedItemId,
      target,
      start,
      end,
      completedCaret: detail.completedCaret ?? null,
    }
  }

  function operationMatchesCompletionFocus(type: string, payload: unknown, detail: TaskCompletionFocusDetail) {
    if (!payload || typeof payload !== 'object') return false
    const record = payload as Record<string, unknown>
    if (type === 'patch_plan_item') {
      return record.planId === detail.containerId && record.itemId === detail.completedItemId &&
        Boolean(record.patch && typeof record.patch === 'object' && (record.patch as Record<string, unknown>).done === true)
    }
    if (type === 'patch_plan_items_done') {
      return record.planId === detail.containerId && record.done === true &&
        Array.isArray(record.itemIds) && record.itemIds.includes(detail.completedItemId)
    }
    if (type === 'patch_list_item') {
      return record.listId === detail.containerId && record.itemId === detail.completedItemId &&
        Boolean(record.patch && typeof record.patch === 'object' && (record.patch as Record<string, unknown>).done === true)
    }
    return false
  }

  function completionUndoCaretIsUntouched() {
    const pending = completionUndoCaret
    if (!pending) return false
    if (
      document.activeElement instanceof Element &&
      document.activeElement.closest('[data-completion-undo-trigger]')
    ) return true
    if (!pending.target.isConnected || document.activeElement !== pending.target) return false
    if (pending.start === null || pending.end === null) return true

    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    if (!pending.target.contains(range.startContainer) || !pending.target.contains(range.endContainer)) return false
    return textOffsetForRangeBoundary(pending.target, range.startContainer, range.startOffset) === pending.start &&
      textOffsetForRangeBoundary(pending.target, range.endContainer, range.endOffset) === pending.end
  }

  function validateCompletionUndoCaret() {
    // A selectionchange can occur long after the completion's focus call. Clear
    // the handoff on its first real caret move so moving away and back does not
    // accidentally qualify as an untouched caret.
    if (completionUndoCaret && !completionUndoCaretIsUntouched()) completionUndoCaret = null
  }

  function beginMobileDrawerGesture(event: PointerEvent) {
    if (!usesMobileLayout() || !mobileDrawerOpen || event.button !== 0 || mobileDrawerGesture) return

    mobileDrawerGesture = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      axis: null,
      offset: 0,
    }
  }

  function renderMobileDrawerOffset(offset: number) {
    mobileDrawerPendingOffset = offset
    if (mobileDrawerAnimationFrame != null) return
    mobileDrawerAnimationFrame = requestAnimationFrame(() => {
      mobileDrawerAnimationFrame = null
      const width = mobileDrawerWidth()
      mobileDrawerEl?.style.setProperty('transform', `translate3d(${mobileDrawerPendingOffset}px, 0, 0)`)
      mobileDrawerBackdropEl?.style.setProperty('opacity', String(1 - Math.abs(mobileDrawerPendingOffset) / width))
    })
  }

  function finishMobileDrawerGesture() {
    if (mobileDrawerAnimationFrame != null) {
      cancelAnimationFrame(mobileDrawerAnimationFrame)
      mobileDrawerAnimationFrame = null
    }
    mobileDrawerGesture = null
    mobileDrawerDragging = false
    void tick().then(() => {
      mobileDrawerEl?.style.removeProperty('transform')
      mobileDrawerBackdropEl?.style.removeProperty('opacity')
    })
  }

  function moveMobileDrawerGesture(event: PointerEvent) {
    const gesture = mobileDrawerGesture
    if (!gesture || event.pointerId !== gesture.pointerId) return
    const deltaX = event.clientX - gesture.startX
    const deltaY = event.clientY - gesture.startY

    if (!gesture.axis && Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= 8) {
      gesture.axis = Math.abs(deltaX) > Math.abs(deltaY) ? 'horizontal' : 'vertical'
      if (gesture.axis === 'vertical') {
        finishMobileDrawerGesture()
        return
      }
      mobileDrawerDragging = true
    }
    if (gesture.axis !== 'horizontal') return

    event.preventDefault()
    const width = mobileDrawerWidth()
    gesture.offset = Math.max(-width, Math.min(0, deltaX))
    renderMobileDrawerOffset(gesture.offset)
  }

  function endMobileDrawerGesture(event?: PointerEvent) {
    const gesture = mobileDrawerGesture
    if (!gesture || (event && event.pointerId !== gesture.pointerId)) return
    const width = mobileDrawerWidth()
    if (gesture.axis === 'horizontal') {
      mobileDrawerOpen = gesture.offset > -width * 0.35
    }
    finishMobileDrawerGesture()
  }

  function observeActivePlanCompletion(
    plan: DailyPlan | undefined,
    selectedDate: string,
    currentView: View,
    ready: boolean,
  ) {
    if (!ready) return

    if (celebrationKind === 'day' && celebrationDate && (celebrationDate !== selectedDate || (currentView !== 'today' && currentView !== 'next'))) {
      dismissCelebration()
    }
    if (!plan) {
      if (celebrationKind === 'day') dismissCelebration()
      return
    }

    const complete = allPlanItemsDone(plan.items)
    const wasComplete = planCompletionById.get(plan.id)
    planCompletionById.set(plan.id, complete)

    if (wasComplete === false && complete && (currentView === 'today' || currentView === 'next') && plan.date === todayISO()) {
      celebrationDate = plan.date
      celebrationListId = null
      celebrationKind = 'day'
      celebration?.play({ kind: 'day', celebrationId: DEFAULT_COMPLETION_CELEBRATION_ID })
    } else if (wasComplete === true && !complete && celebrationKind === 'day' && celebrationDate === plan.date) {
      dismissCelebration()
    }
  }

  function observeListCompletions(
    lists: ListInstance[],
    visibleListId: Id | null,
    visibleOverlayListId: Id | null,
    ready: boolean,
  ) {
    if (!ready) return

    const currentListIds = new Set(lists.map((list) => list.id))
    for (const trackedId of listCompletionById.keys()) {
      if (!currentListIds.has(trackedId)) listCompletionById.delete(trackedId)
    }

    for (const list of lists) {
      const complete = allPlanItemsDone(list.items)
      const wasComplete = listCompletionById.get(list.id)
      listCompletionById.set(list.id, complete)

      const visible = list.id === visibleListId || list.id === visibleOverlayListId
      if (wasComplete === false && complete && visible) {
        celebrateList(list.id)
      } else if (wasComplete === true && !complete && celebrationKind === 'list' && celebrationListId === list.id) {
        dismissCelebration()
      }
    }
  }

  function celebrateList(listId: Id) {
    if (celebrationKind === 'list' && celebrationListId === listId) return
    celebrationDate = null
    celebrationListId = listId
    celebrationKind = 'list'
    celebration?.play({ kind: 'list' })
  }

  function dismissCelebration() {
    celebrationDate = null
    celebrationListId = null
    celebrationKind = null
    celebration?.dismiss()
  }

  function waitForAnimationFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()))
  }

  function clearCelebrationPreviewTimer() {
    if (celebrationPreviewTimer !== null) {
      window.clearTimeout(celebrationPreviewTimer)
      celebrationPreviewTimer = null
    }
  }

  async function startCelebrationPreview(id: CompletionCelebrationId) {
    clearCelebrationPreviewTimer()
    dismissCelebration()
    rememberWorkspaceScroll()

    const token = ++celebrationPreviewToken
    const settingsScrollTop = currentWorkspaceScrollTop()
    scrollPositionsByPage['view:settings'] = settingsScrollTop
    celebrationPreview = {
      token,
      celebrationId: id,
      previewDate: shiftISODate(currentDay, -1),
      returnView: view,
      settingsScrollTop,
      focusCelebrationId: id,
    }
    celebrationPreviewAnnouncement = ''
    closeMobileDrawer()
    view = 'today'

    await tick()
    await waitForAnimationFrame()
    if (!celebrationPreview || celebrationPreview.token !== token) return

    const definition = getCompletionCelebration(id)
    const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const previewDuration = prefersReducedMotion
      ? 2_000
      : Math.min(5_000, Math.max(3_200, definition.durationMs))
    try {
      celebration?.play({ kind: 'day', celebrationId: definition.id, preview: true })
    } catch (error) {
      console.error(`Could not preview ${definition.name}`, error)
    }
    celebrationPreviewTimer = window.setTimeout(() => {
      void finishCelebrationPreview(token)
    }, previewDuration)
  }

  async function finishCelebrationPreview(token = celebrationPreview?.token) {
    const preview = celebrationPreview
    if (!preview || token !== preview.token || token !== celebrationPreviewToken) return

    clearCelebrationPreviewTimer()
    celebration?.dismiss()
    celebrationDate = null
    celebrationListId = null
    celebrationKind = null
    celebrationPreview = null
    view = preview.returnView
    scrollPositionsByPage['view:settings'] = preview.settingsScrollTop

    await tick()
    await waitForAnimationFrame()
    if (token !== celebrationPreviewToken || celebrationPreview) return

    if (usesWindowScroll()) window.scrollTo(0, preview.settingsScrollTop)
    else if (workspaceEl) workspaceEl.scrollTop = preview.settingsScrollTop
    const previewButton = document.querySelector<HTMLButtonElement>(
      `[data-celebration-option="${preview.focusCelebrationId}"]`,
    )
    const galleryToggle = document.querySelector<HTMLButtonElement>('[data-celebration-gallery-toggle]')
    const focusTarget = previewButton ?? galleryToggle
    focusTarget?.focus({ preventScroll: true })
    celebrationPreviewAnnouncement = 'Preview finished. Settings restored.'
    if (celebrationPreviewAnnouncementTimer !== null) {
      window.clearTimeout(celebrationPreviewAnnouncementTimer)
    }
    celebrationPreviewAnnouncementTimer = window.setTimeout(() => {
      celebrationPreviewAnnouncement = ''
      celebrationPreviewAnnouncementTimer = null
    }, 2_500)
  }

  function handleCelebrationVisibilityChange() {
    if (document.hidden && celebrationPreview) {
      void finishCelebrationPreview(celebrationPreview.token)
    }
  }

  // Fire a fun burst whenever a plan item that contributes to a goal is checked
  // off. Diffing done state here (rather than at each checkbox) catches every
  // completion path — checkbox, keyboard `d`, and bulk toggles alike.
  function observeGoalItemCompletions(plan: DailyPlan | undefined, currentView: View, ready: boolean) {
    if (!ready || !plan) return

    const goals = $plannerStore.goals
    const justCompleted: { item: PlanItem; goals: Goal[] }[] = []

    const visit = (items: PlanItem[]) => {
      for (const item of items) {
        const wasDone = goalItemDoneById.get(item.id)
        if (wasDone === false && item.done) {
          const matched = goalsMatchingItemText(item, goals, plan.date)
          if (matched.length > 0) justCompleted.push({ item, goals: matched })
        }
        goalItemDoneById.set(item.id, item.done)
        visit(item.children)
      }
    }
    visit(plan.items)

    // Only celebrate on the plan surface, where the checked item is on screen.
    if (currentView !== 'today') return
    for (const { item, goals: matched } of justCompleted) fireGoalBurst(item.id, matched)
  }

  function fireGoalBurst(itemId: Id, goals: Goal[]) {
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-plan-item-id="${CSS.escape(itemId)}"]`)
      const check = row?.querySelector<HTMLElement>('.check') ?? row
      const rect = check?.getBoundingClientRect()
      if (!rect || rect.width === 0) return

      // A quick springy nudge on the completed row, tinted with the goal color.
      if (row) {
        const goal = goals[0]
        row.style.setProperty('--goal-pop-color', `hsla(${goal.hue}, 74%, 55%, 0.65)`)
        pulseElement(row, 'goal-row-pop', 600)
      }

      goalBurst?.burst(rect.left + rect.width / 2, rect.top + rect.height / 2, goals, goalRhythmTarget(goals[0]))
    })
  }

  // Where the burst's homing comet should fly: the goal's cell for today in the
  // Goal Rhythm strip, if that panel is open and the goal is showing. The comet
  // then flares the goal's row so completing an item visibly "feeds" the goal.
  function goalRhythmTarget(goal: Goal): { x: number; y: number; onArrive?: () => void } | undefined {
    if (!goalRhythmVisible) return undefined
    const goalRow = document.querySelector<HTMLElement>(`.goal-history-panel [data-goal-id="${CSS.escape(goal.id)}"]`)
    const todayHead = document.querySelector<HTMLElement>(`.goal-history-panel [data-goal-date="${todayISO()}"]`)
    if (!goalRow || !todayHead) return undefined

    const rowRect = goalRow.getBoundingClientRect()
    const headRect = todayHead.getBoundingClientRect()
    return {
      x: headRect.left + headRect.width / 2,
      y: rowRect.top + rowRect.height / 2,
      onArrive: () => pulseElement(goalRow, 'goal-rhythm-hit', 700),
    }
  }

  function pulseElement(element: HTMLElement, className: string, durationMs: number) {
    element.classList.remove(className)
    // Force reflow so re-adding the class restarts the animation on rapid repeats.
    void element.offsetWidth
    element.classList.add(className)
    window.setTimeout(() => element.classList.remove(className), durationMs)
  }

  function planItemCompletion(items: PlanItem[]): { done: number; total: number } {
    return items.reduce(
      (counts, item) => {
        const childCounts = planItemCompletion(item.children)
        return {
          done: counts.done + (item.done ? 1 : 0) + childCounts.done,
          total: counts.total + 1 + childCounts.total,
        }
      },
      { done: 0, total: 0 },
    )
  }

  // Dates whose saved day still has an unchecked item. Goal Rhythm marks past
  // ones with a red X. The set keeps its identity while its members are
  // unchanged so unrelated edits do not re-render the date row.
  let incompletePlanDates = new Set<string>()
  // Keep the expensive cached grid quiet while another page is active. Apply
  // live data on return, and release old render inputs when Today is evicted.
  let renderedRhythmGoals = goalHistoryGoals
  let renderedRhythmCompletions = goalCompletions
  let renderedRhythmIncompleteDates = new Set<string>()
  let renderedRhythmDate = todayISO()
  $: rhythmRenderPaused = view !== 'today' && $recentPages.includes('today')
  $: if (!rhythmRenderPaused && renderedRhythmGoals !== goalHistoryGoals) renderedRhythmGoals = goalHistoryGoals
  $: if (!rhythmRenderPaused && renderedRhythmCompletions !== goalCompletions) renderedRhythmCompletions = goalCompletions
  $: if (!rhythmRenderPaused && renderedRhythmIncompleteDates !== incompletePlanDates) renderedRhythmIncompleteDates = incompletePlanDates
  $: if (!rhythmRenderPaused) renderedRhythmDate = $plannerStore.activePlanDate || todayISO()
  $: incompletePlanDates = nextIncompletePlanDates($plannerStore.plans, incompletePlanDates)
  function nextIncompletePlanDates(plans: DailyPlan[], previous: Set<string>): Set<string> {
    const next = new Set<string>()
    for (const plan of plans) {
      if (hasIncompletePlanItems(plan.items)) next.add(plan.date)
    }
    if (next.size === previous.size && [...next].every((date) => previous.has(date))) return previous
    return next
  }

  function firstUncheckedItemId(items: PlanItem[]): Id | null {
    for (const item of items) {
      if (!item.done) return item.id
      const childId = firstUncheckedItemId(item.children)
      if (childId) return childId
    }
    return null
  }

  function openLink(link: ItemLink, opener: Opener | null, date = $plannerStore.activePlanDate) {
    if (link.kind === 'navigation') {
      void openNavigationLink(link.url)
    } else if (link.kind === 'goalStats') {
      view = 'goals'
      goalStatsOpen = true
    } else if (link.kind === 'templateReview') {
      startTemplateReview(link.templateKind, link.templateId)
    } else if (link.kind === 'projects') {
      linkedProjectId = ''
      view = 'projects'
      void tick().then(() => linkedProjectId = link.projectId)
    } else if (link.kind === 'ideas') {
      view = 'ideas'
      if (link.review) void startIdeaReview(link.review)
    } else if (link.kind === 'note') {
      const note = allNotes.find(note => note.id === link.noteId)
      if (note) {
        selectedNoteId = link.noteId
        notesTrashOpen = isNoteTrashed(note)
        view = 'notes'
      } else unavailableLink()
    } else if (link.kind === 'list') {
      ensureListForDate(link.listTemplateId, date, (listId) => {
        const instance = $plannerStore.lists.find((list) => list.id === listId)
        selectedListOverlayItemIdsByList = {
          ...selectedListOverlayItemIdsByList,
          [listId]: instance ? firstUncheckedItemId(instance.items) : null,
        }
        listOverlayArmed = false
        listOverlayView = view
        delete listOverlayScrollTopsByList[listId]
        delete listOverlayBottomCollapsesByList[listId]
        listOverlay = { listId, date, opener }
      })
    } else if (opener?.container === 'list') {
      // A quiz inside an open list is taken for that list's day, even from the Lists page.
      const listDate = $plannerStore.lists.find((list) => list.id === opener.containerId)?.date
      metricOverlay = { metricId: link.metricId, date: listDate ?? date, opener }
    } else if (view === 'listTemplates') {
      // While authoring a list template, a quiz link edits the quiz instead of taking it.
      if (metrics.some((metric) => metric.id === link.metricId)) {
        selectedMetricId = link.metricId
        openMobileDrawerView('metrics')
      }
    } else {
      metricOverlay = { metricId: link.metricId, date, opener }
    }
  }

  let navigationMessage = ''
  let navigationMessageTimer: ReturnType<typeof setTimeout>
  function unavailableLink() {
    navigationMessage = 'Link destination unavailable'
    clearTimeout(navigationMessageTimer)
    navigationMessageTimer = setTimeout(() => navigationMessage = '', 4000)
  }

  function revealTaskParents(items: PlanItem[], id: string): boolean {
    for (const item of items) {
      if (item.id === id) return true
      if (revealTaskParents(item.children, id)) {
        setPlanItemCollapsed(item.id, false)
        return true
      }
    }
    return false
  }

  async function openNavigationLink(url: string) {
    explicitTodayReveals += 1
    try { await revealNavigationLink(url) }
    finally { explicitTodayReveals -= 1 }
  }

  async function revealNavigationLink(url: string) {
    const target = parseNavigationURL(url)
    if (!target) return
    navigationMessage = ''
    searchOpen = false
    documentFindOpen = false
    closeMobileDrawer()
    listOverlay = null
    metricOverlay = null
    goalStatsOpen = false
    clearItemSelection()
    let selector = ''
    if (target.kind === 'page') {
      view = target.view
    } else if (target.kind === 'day') {
      openDateInToday(target.date)
    } else if (target.kind === 'pick-projects') {
      void askProjectPick(target.date)
    } else if (target.kind === 'project-sort') {
      if (!getProjectSortLayouts($plannerStore).some(sort => sort.id === target.id && sort.savedAt)) return unavailableLink()
      sortLinkId = target.id
      if (view === 'projectSort') sortPage?.showSaved(target.id)
      view = 'projectSort'
    } else if (target.kind === 'task') {
      const plan = $plannerStore.plans.find(plan => findPlanItem(plan.items, target.id))
      const list = !plan && $plannerStore.lists.find(list => findPlanItem(list.items, target.id))
      const idea = !plan && !list && $plannerStore.ideaBuckets.find(group => findPlanItem(group.items, target.id))
      const project = !plan && !list && !idea && $plannerStore.projects.find(project => findPlanItem(projectTasks(project), target.id))
      if (plan) { revealTaskParents(plan.items, target.id); openDateInToday(plan.date) }
      else if (list) {
        revealTaskParents(list.items, target.id)
        plannerStore.setActivePlanDate(list.date)
        listViewTemplateId = list.listTemplateId
        openListHistory()
      } else if (idea) { revealTaskParents(idea.items, target.id); showIdeaGroup(idea.kind); view = 'ideas' }
      else if (project) {
        revealTaskParents(projectTasks(project), target.id)
        await openActiveProject(project.id)
        // The modal opens a moment after its page shows.
        await tick()
        await tick()
      } else return unavailableLink()
      selector = `[data-plan-item-id="${CSS.escape(target.id)}"]`
    } else if (target.kind === 'note') {
      const note = allNotes.find(note => note.id === target.id)
      if (!note) return unavailableLink()
      selectedNoteId = target.id
      notesTrashOpen = isNoteTrashed(note)
      view = 'notes'
      if (target.itemId) selector = `[data-note-item-id="${CSS.escape(target.itemId)}"]`
    } else if (target.kind === 'day-template') {
      if (!templates.some(template => template.id === target.id)) return unavailableLink()
      selectedTemplateId = target.id
      view = 'templates'
      if (target.itemId) selector = `[data-template-item-id="${CSS.escape(target.itemId)}"]`
    } else if (target.kind === 'list-template') {
      if (!activeListTemplates.some(template => template.id === target.id)) return unavailableLink()
      selectedListTemplateId = target.id
      listArchiveOpen = false
      openLists()
      if (target.itemId) selector = `[data-list-template-item-id="${CSS.escape(target.itemId)}"]`
    } else if (target.kind === 'list') {
      const list = $plannerStore.lists.find(list => list.id === target.id)
      if (!list) return unavailableLink()
      plannerStore.setActivePlanDate(list.date)
      listViewTemplateId = list.listTemplateId
      openListHistory()
      if (target.itemId) {
        if (!revealTaskParents(list.items, target.itemId)) return unavailableLink()
        selector = `[data-plan-item-id="${CSS.escape(target.itemId)}"]`
      }
    } else if (target.kind === 'quiz') {
      if (!metrics.some(metric => metric.id === target.id)) return unavailableLink()
      selectedMetricId = target.id
      view = 'metrics'
      if (target.date) {
        metricOverlay = { metricId: target.id, date: target.date, opener: null, questionId: target.itemId }
        return
      }
      if (target.itemId) selector = `[data-metric-question-id="${CSS.escape(target.itemId)}"]`
    } else if (target.kind === 'goal') {
      if (!goals.some(goal => goal.id === target.id)) return unavailableLink()
      goalSearch = ''
      await openGoals(target.id)
    } else if (target.kind === 'idea-group') {
      if (!IDEA_GROUPS.some(group => group.kind === target.id)) return unavailableLink()
      showIdeaGroup(target.id as IdeaGroupKind)
      view = 'ideas'
      selector = `[data-idea-group="${CSS.escape(target.id)}"]`
    }
    if (!selector) return
    await tick()
    if (target.kind === 'task') await ideasPanel?.includeIdea(target.id)
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const row = workspaceEl?.querySelector<HTMLElement>(selector)
    if (!row) return unavailableLink()
    scrollElementToCenter(row)
    row.classList.add('search-result-target')
    setTimeout(() => row.classList.remove('search-result-target'), 1800)
  }

  function openLinkedDestinationForActiveTask(): boolean {
    if (view === 'next') {
      return currentDayPlan && nextTask
        ? openItemLinkFromShortcut(currentDayPlan, nextTask.item, currentDay)
        : false
    }
    if (activeItemSurface() !== 'plan' || !activeTasks) return false

    const itemId = selectedItemIds.length > 0
      ? (selectionFocusId ?? selectedItemIds.at(-1) ?? null)
      : activeFocusedItemId()
    const item = itemId ? findPlanItem(activeTasks.items, itemId) : null
    if (!item) return false
    return openItemLinkFromShortcut(activeTasks, item)
  }

  function openItemLinkFromShortcut(plan: Pick<DailyPlan, 'id'>, item: PlanItem, date?: string): boolean {
    return openRenderedLinkFromShortcut(
      renderItemDisplayHTML(item.html, item.text, linkifyItemText(item.text, listTemplates, metrics, notes)),
      (link) => openLink(link, { container: 'plan', containerId: plan.id, itemId: item.id }, date),
    )
  }

  function binNote(noteId: Id): boolean {
    const note = $plannerStore.notes.find((candidate) => candidate.id === noteId)
    if (!note || note.deletedAt) return false
    plannerStore.trashNoteVersions(noteId)
    return true
  }

  // Leaving a note nobody wrote in deletes it instead of keeping a blank note.
  function discardUnwrittenNote(noteId: Id) {
    const note = $plannerStore.notes.find((candidate) => candidate.id === noteId)
    if (!note || note.deletedAt || !isUnwrittenNote(note)) return
    const groupId = noteVersionGroupId(note)
    if ($plannerStore.notes.some((other) => other.id !== noteId && noteVersionGroupId(other) === groupId)) return
    plannerStore.permanentlyDeleteNote(noteId)
  }

  async function confirmPermanentlyDeleteNote(noteId: Id): Promise<boolean> {
    const note = $plannerStore.notes.find((candidate) => candidate.id === noteId)
    if (!note?.deletedAt) return false
    const message = `Delete “${note.title.trim() || 'Untitled note'}” now instead of waiting 30 days? You can still undo this action.`
    const confirmed = isTauri()
      ? await confirmDialog(message, { title: 'Delete note now?', kind: 'warning' })
      : window.confirm(message)
    if (!confirmed) return false
    plannerStore.permanentlyDeleteNote(noteId)
    return true
  }

  async function confirmEmptyNoteTrash(): Promise<boolean> {
    const count = $plannerStore.notes.filter((note) => note.deletedAt).length
    if (count === 0) return false
    const message = `Delete ${count} note${count === 1 ? '' : 's'} now instead of waiting 30 days? You can still undo this action.`
    const confirmed = isTauri()
      ? await confirmDialog(message, { title: 'Empty Bin?', kind: 'warning' })
      : window.confirm(message)
    if (!confirmed) return false
    plannerStore.emptyNoteTrash()
    return true
  }

  // Jump from a generated list item to the source item on the list-templates
  // page (so it can actually be edited). The overlay stays armed over the page
  // it opened from, so returning there brings it back.
  // Generated items carry fresh ids, so the template item is matched by content.
  function editListItemInTemplate(instance: { id: Id; listTemplateId: Id; items: PlanItem[] }, itemId: Id) {
    const listItem = findPlanItem(instance.items, itemId)
    if (!listItem) return

    const template = $plannerStore.listTemplates.find((candidate) => candidate.id === instance.listTemplateId)
    const templateInputId = template ? findListTemplateInputIdByContent(template.items, listItem) : null

    openLists()
    selectedListTemplateId = instance.listTemplateId

    if (templateInputId) void focusListTemplateItem(templateInputId)
  }

  function flattenListTemplateItems(items: ListTemplateItem[]): ListTemplateItem[] {
    return items.flatMap((item) => [item, ...flattenListTemplateItems(item.children)])
  }

  // Returns the editor input id of the matching item or alternative wording.
  function findListTemplateInputIdByContent(items: ListTemplateItem[], target: PlanItem): Id | null {
    // Prefer an exact html+text match; fall back to plain text so items whose
    // html was normalized at generation time still resolve.
    const wordings = (item: ListTemplateItem) => [item, ...(item.alternatives ?? [])]
    const exact = (wording: { text: string; html: string }) => wording.html === target.html && wording.text === target.text
    const plain = (wording: { text: string }) => wording.text === target.text
    for (const matches of [exact, plain]) {
      const item = findListTemplateItem(items, (candidate) => wordings(candidate).some(matches))
      if (item) return wordings(item).find(matches)?.id ?? null
    }
    return null
  }

  function findListTemplateItem(
    items: ListTemplateItem[],
    predicate: (item: ListTemplateItem) => boolean,
  ): ListTemplateItem | null {
    for (const item of items) {
      if (predicate(item)) return item
      const child = findListTemplateItem(item.children, predicate)
      if (child) return child
    }
    return null
  }

  async function focusListTemplateItem(itemId: Id) {
    // Switching views remounts the whole template editor, so the target row may
    // not exist yet after a single tick — poll a few frames until it appears.
    const input = await waitForListTemplateInput(itemId)
    if (!input) return

    input.focus()
    if (input.matches('[contenteditable="true"]')) {
      const range = document.createRange()
      range.selectNodeContents(input)
      range.collapse(false)
      const selection = document.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }

    // Scroll last (after focus, on the next frame) so the browser's own
    // focus-scroll doesn't override the centering and the layout has settled.
    requestAnimationFrame(() => {
      input.scrollIntoView({ block: 'center' })
      keepBelowPinnedParents(input.closest<HTMLElement>('[data-list-template-item-id]') ?? input)
    })
  }

  async function waitForListTemplateInput(itemId: Id, attempts = 10): Promise<HTMLElement | null> {
    for (let i = 0; i < attempts; i++) {
      await tick()
      const input = Array.from(
        document.querySelectorAll<HTMLElement>('[data-list-template-text-input-id]'),
      ).find((candidate) => candidate.dataset.listTemplateTextInputId === itemId)
      if (input) return input
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    return null
  }

  function completeListOverlay() {
    const overlay = listOverlay
    if (!overlay) return
    celebrateList(overlay.listId)
    listOverlay = null
    const opener = overlay.opener
    if (!opener) return
    // This runs from a reactive triggered by a store change; defer the opener
    // patch out of the current flush so the nested store update isn't dropped.
    queueMicrotask(() => {
      if (opener.container === 'plan') {
        plannerStore.patchPlanItem(opener.containerId, opener.itemId, { done: true })
      } else {
        plannerStore.patchListItem(opener.containerId, opener.itemId, { done: true })
      }
      void focusTaskBelow(opener.containerId, [opener.itemId])
    })
  }

  // Finishing a metric survey checks off the list/plan item it was opened from,
  // mirroring completeListOverlay. Dismissing the survey early does not.
  function completeMetricOverlay() {
    const overlay = metricOverlay
    metricOverlay = null
    if (!overlay) return
    const opener = overlay.opener
    if (!opener) return
    if (opener.container === 'plan') {
      plannerStore.patchPlanItem(opener.containerId, opener.itemId, { done: true })
    } else {
      plannerStore.patchListItem(opener.containerId, opener.itemId, { done: true })
    }
    void focusTaskBelow(opener.containerId, [opener.itemId])
  }

  // Takes the entries explicitly so the reactive caller refreshes as answers are saved.
  function answersForEntry(entries: MetricEntry[], metricId: Id, date: string): Record<Id, string> {
    const entry = entries.find((candidate) => candidate.metricId === metricId && candidate.date === date)
    const map: Record<Id, string> = {}
    for (const answer of entry?.answers ?? []) map[answer.questionId] = answer.value
    return map
  }

  type MetricGraphData = { type: 'number' | 'boolean'; points: { date: string; value: number }[] } | null

  function buildGraph(metric: Metric, question: MetricQuestion): MetricGraphData {
    const rows = $plannerStore.metricEntries
      .filter((entry) => entry.metricId === metric.id)
      .map((entry) => ({ date: entry.date, value: entry.answers.find((answer) => answer.questionId === question.id)?.value ?? '' }))

    if (question.type === 'boolean') {
      return { type: 'boolean', points: rows.map((row) => ({ date: row.date, value: row.value === 'y' ? 1 : 0 })) }
    }

    if (question.type !== 'number') return null

    const nonEmpty = rows.filter((row) => row.value.trim() !== '')
    const numeric = nonEmpty.map((row) => ({ date: row.date, value: Number(row.value) }))
    if (nonEmpty.length > 0 && numeric.every((point) => Number.isFinite(point.value))) {
      return { type: 'number', points: numeric }
    }
    return null
  }

  function findImportQuestion(metric: Metric, key: string): MetricQuestion | null {
    const lower = key.trim().toLowerCase()
    const byId = metric.questions.find((question) => question.id === key)
    if (byId) return byId
    const byPrompt = metric.questions.find((question) => question.prompt.trim().toLowerCase() === lower)
    if (byPrompt) return byPrompt
    const index = Number(key)
    if (Number.isInteger(index) && metric.questions[index]) return metric.questions[index]
    return null
  }

  function normalizeImportValue(raw: unknown, question: MetricQuestion): string {
    if (question.type === 'boolean') {
      const truthy = raw === true || raw === 1 || ['y', 'yes', 'true', '1'].includes(String(raw).trim().toLowerCase())
      return truthy ? 'y' : 'n'
    }
    return String(raw)
  }

  function runImportPreview() {
    importError = ''
    importPreview = null
    const metric = metrics.find((candidate) => candidate.id === importMetricId)
    if (!metric) {
      importError = 'Select a quiz first.'
      return
    }
    try {
      // eslint-disable-next-line no-new-func
      const parser = new Function('raw', importParser) as (raw: string) => unknown
      const result = parser(importRaw)
      if (!Array.isArray(result)) throw new Error('Parser must return an array of rows.')

      importPreview = result.map((row) => {
        const record = row as { date?: unknown; answers?: Record<string, unknown> }
        const date = String(record.date ?? '').trim()
        const answers: { questionId: Id; value: string }[] = []
        for (const [key, value] of Object.entries(record.answers ?? {})) {
          const question = findImportQuestion(metric, key)
          if (question) answers.push({ questionId: question.id, value: normalizeImportValue(value, question) })
        }
        return { date, answers }
      })
    } catch (error) {
      importError = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    }
  }

  function runImport() {
    if (!importPreview) runImportPreview()
    if (!importPreview || importError) return
    const valid = importPreview.filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.answers.length > 0)
    if (valid.length === 0) {
      importError = 'No rows with a valid YYYY-MM-DD date and at least one mapped answer.'
      return
    }
    plannerStore.bulkImportMetricEntries(importMetricId, valid)
    importPreview = null
    importRaw = ''
  }

  async function createListTemplateAndSelect() {
    const id = plannerStore.addListTemplate()
    selectedListTemplateId = id
    openLists()
    await tick()
    document.getElementById('list-template-name')?.focus()
  }

  function selectDayTemplate(templateId: Id) {
    selectedTemplateId = templateId
  }

  async function selectAdjacentDayTemplate(direction: -1 | 1) {
    if (templates.length < 2 || !selectedTemplate) return

    const currentIndex = templates.findIndex((template) => template.id === selectedTemplate.id)
    if (currentIndex === -1) return

    const nextIndex = (currentIndex + direction + templates.length) % templates.length
    selectedTemplateId = templates[nextIndex].id

    await tick()
    const selectedTab = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-day-template-tab-id]'),
    ).find((tab) => tab.dataset.dayTemplateTabId === selectedTemplateId)
    selectedTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function createDayTemplateAndSelect() {
    selectedTemplateId = plannerStore.addTemplate()
    view = 'templates'
  }

  async function confirmDeleteDayTemplate(templateId: Id, templateName: string) {
    if (templates.length <= 1) return

    const message = `Delete “${templateName || 'Untitled day'}”? Saved days generated from it will be kept.`
    const confirmed = isTauri()
      ? await confirmDialog(message, { title: 'Delete day template?', kind: 'warning' })
      : window.confirm(message)
    if (!confirmed) return

    const currentIndex = templates.findIndex((template) => template.id === templateId)
    const nextTemplate = templates[currentIndex + 1] ?? templates[currentIndex - 1]
    plannerStore.deleteTemplate(templateId)
    if (selectedTemplateId === templateId) selectedTemplateId = nextTemplate?.id ?? ''
  }

  async function selectAdjacentListTemplate(direction: -1 | 1) {
    if (activeListTemplates.length < 2 || !selectedListTemplate) return

    const currentIndex = activeListTemplates.findIndex((template) => template.id === selectedListTemplate.id)
    if (currentIndex === -1) return

    const nextIndex = (currentIndex + direction + activeListTemplates.length) % activeListTemplates.length
    selectedListTemplateId = activeListTemplates[nextIndex].id

    await tick()
    const selectedTab = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-list-template-tab-id]'),
    ).find((tab) => tab.dataset.listTemplateTabId === selectedListTemplateId)
    selectedTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function archiveListTemplate(templateId: Id) {
    plannerStore.setListTemplateArchived(templateId, true)
  }

  function toggleWordCapUnlock() {
    if (wordCapUnlocked) {
      wordCapUnlocked = false
      if (wordCapUnlockTimer !== null) window.clearTimeout(wordCapUnlockTimer)
      wordCapUnlockTimer = null
      return
    }

    wordCapUnlocked = true
    wordCapUnlockTimer = window.setTimeout(() => {
      wordCapUnlocked = false
      wordCapUnlockTimer = null
    }, WORD_CAP_UNLOCK_MS)
  }

  function formatArchivedListItemDate(entry: ArchivedListTemplateItem): string {
    const [year, month, day] = entry.archivedDate.split('-').map(Number)
    if (!year || !month || !day) return entry.archivedDate
    return new Date(year, month - 1, day).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
  }

  function archivedListItemChildCount(item: ListTemplateItem): number {
    return item.children.reduce((count, child) => count + 1 + archivedListItemChildCount(child), 0)
  }

  async function confirmPermanentlyDeleteArchivedListItem(entry: ArchivedListTemplateItem) {
    if (!selectedListTemplate) return
    const label = entry.item.text.trim() || 'Untitled list item'
    const message = `Delete “${label}” from the archive forever? You can still undo this action.`
    const confirmed = isTauri()
      ? await confirmDialog(message, { title: 'Delete archived item?', kind: 'warning' })
      : window.confirm(message)
    if (!confirmed) return
    plannerStore.permanentlyDeleteArchivedListTemplateItem(selectedListTemplate.id, entry.id)
  }

  function createMetricAndSelect() {
    const id = plannerStore.addMetric()
    selectedMetricId = id
    if (!importMetricId) importMetricId = id
  }

  async function addMetricQuestionAndFocus(metricId: Id) {
    const questionId = plannerStore.addMetricQuestion(metricId)
    await tick()
    const editor = Array.from(document.querySelectorAll<HTMLDivElement>('[data-metric-question-text-input]')).find(
      (candidate) => candidate.dataset.metricQuestionTextInputId === questionId,
    )
    editor?.focus()
  }

  async function selectAdjacentMetric(direction: -1 | 1) {
    if (activeMetrics.length < 2 || !selectedMetric) return

    const currentIndex = activeMetrics.findIndex((metric) => metric.id === selectedMetric.id)
    if (currentIndex === -1) return

    const nextIndex = (currentIndex + direction + activeMetrics.length) % activeMetrics.length
    selectedMetricId = activeMetrics[nextIndex].id

    await tick()
    const selectedTab = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-metric-tab-id]'),
    ).find((tab) => tab.dataset.metricTabId === selectedMetricId)
    selectedTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function archiveMetric(metricId: Id) {
    const index = activeMetrics.findIndex((metric) => metric.id === metricId)
    const remaining = activeMetrics.filter((metric) => metric.id !== metricId)
    plannerStore.setMetricArchived(metricId, true)
    selectedMetricId = remaining[Math.min(Math.max(index, 0), remaining.length - 1)]?.id ?? ''
  }

  async function confirmDeleteArchivedMetric(metric: Metric) {
    if (!metric.archivedAt) return
    const name = metric.name.trim() || 'Untitled quiz'
    const entryCount = $plannerStore.metricEntries.filter((entry) => entry.metricId === metric.id).length
    const message =
      entryCount > 0
        ? `Permanently delete “${name}” and its ${entryCount} saved answer${entryCount === 1 ? '' : 's'}? You can still undo this action.`
        : `Permanently delete “${name}” from the archive? You can still undo this action.`
    const confirmed = isTauri()
      ? await confirmDialog(message, { title: 'Permanently delete quiz?', kind: 'warning' })
      : window.confirm(message)
    if (!confirmed) return
    plannerStore.deleteMetric(metric.id)
    if (selectedMetricId === metric.id) selectedMetricId = activeMetrics[0]?.id ?? ''
  }

  function openImportModal() {
    if (selectedMetricId) importMetricId = selectedMetricId
    importError = ''
    importOverlayOpen = true
  }

  onMount(() => installAudioChips((run) => plannerStore.subscribe((state) => run(state.audio))))

  onMount(() => {
    const wideQuery = matchMedia('(min-width: 761px)')
    const updateWideWindow = () => { wideWindow = wideQuery.matches }
    wideQuery.addEventListener('change', updateWideWindow)
    const stopWatchingFullscreen = isMobile ? () => {} : watchFullscreen(next => { windowFullscreen = next })
    return () => {
      wideQuery.removeEventListener('change', updateWideWindow)
      stopWatchingFullscreen()
    }
  })

  onMount(() => {
    const stopFreezeDiagnostics = startFreezeDiagnostics()
    let stopSituate: (() => void) | undefined
    const situateStarted = startSituate().then(stop => {
      const stopSync = startSituateSync()
      const stopAll = () => { stopSync(); stop() }
      if (mounted) stopSituate = stopAll; else stopAll()
    })
    const stopExtensionWatch = watchExtension()
    const stopMobileKeyboardScroll = installMobileKeyboardScroll()
    const stopMouseButtonPresses = isMobile ? installMouseButtonPresses() : () => {}
    let mounted = true
    let stopAutomaticSync: (() => void) | null = null
    let stopListStorageMaintenance: (() => void) | null = null
    let stopPasteMatchStyleListener: (() => void) | null = null
    let stopMacosAltShortcutListener: (() => void) | null = null
    let stopDeepLinkListener: (() => void) | null = null
    let deepLinksReady = false
    const pendingDeepLinks: string[] = []
    let noteTrashCleanupTimer: number | null = null
    const colorSchemeMedia = window.matchMedia(COLOR_SCHEME_QUERY)
    const handleSystemColorSchemeChange = (event: MediaQueryListEvent) => {
      systemPrefersDark = event.matches
    }
    colorSchemeMedia.addEventListener('change', handleSystemColorSchemeChange)
    window.addEventListener(TASK_COMPLETION_FOCUS_EVENT, handleTaskCompletionFocus)

    function receiveDeepLink(raw: string) {
      pendingDeepLinks.push(raw)
      if (deepLinksReady) drainDeepLinks()
    }

    let drainingDeepLinks = false
    async function drainDeepLinks() {
      if (!deepLinksReady || $databaseLoadError || drainingDeepLinks) return
      drainingDeepLinks = true
      try {
        while (mounted && pendingDeepLinks.length > 0) {
          const raw = pendingDeepLinks[0]
          if (raw.startsWith('balance://situate')) await situateStarted
          if (situateDeepLink(raw)) {
            view = 'situate'
            closeMobileDrawer()
            await invoke('acknowledge_deep_link', { url: raw })
            pendingDeepLinks.shift()
            continue
          }
          const destination = itemLinkFromURL(raw, notes)
          if (destination) {
            listOverlay = null
            metricOverlay = null
            goalStatsOpen = false
            searchOpen = false
            closeMobileDrawer()
            if (destination.kind === 'navigation') await openNavigationLink(destination.url)
            else openLink(destination, null)
            await invoke('acknowledge_deep_link', { url: raw })
            pendingDeepLinks.shift()
            continue
          }
          const deepLink = parseBalanceDeepLink(raw)
          const added = deepLink
            ? await plannerStore.addPlanItemFromSiri(deepLink.text, deepLink.requestId, todayISO())
            : false
          await plannerStore.flushPendingOperations()
          if (deepLink) await invoke('confirm_siri_request_saved', { requestId: deepLink.requestId })
          await invoke('acknowledge_deep_link', { url: raw })
          pendingDeepLinks.shift()
          if (!added || !mounted) continue
          closeMobileDrawer()
          view = 'today'
        }
      } catch (error) {
        console.error('Could not process Balance deep link', error)
      } finally {
        drainingDeepLinks = false
      }
    }

    if (isTauri()) {
      void listen<string>(BALANCE_DEEP_LINK_EVENT, ({ payload }) => {
        receiveDeepLink(payload)
      }).then(async (stopListening) => {
        if (!mounted) {
          stopListening()
          return
        }
        stopDeepLinkListener = stopListening
        const queued = await invoke<string[]>('pending_deep_links')
        for (const raw of queued) receiveDeepLink(raw)
      }).catch((error) => {
        console.error('Could not listen for Balance deep links', error)
      })
    }

    const databaseLoadingMessageTimer = window.setInterval(() => {
      if (!$databaseLoadPending || databaseLoadingMessages.length < 2) return
      databaseLoadingMessageIndex = randomDatabaseLoadingMessageIndex(
        databaseLoadingMessages,
        databaseLoadingMessageIndex,
      )
    }, DATABASE_LOADING_MESSAGE_INTERVAL_MS)
    trackActiveDayUse()
    const currentDayTimer = window.setInterval(refreshCurrentDay, 60_000)
    window.addEventListener('focus', refreshCurrentDay)
    window.addEventListener('focus', resumeDayGeneration)
    window.addEventListener('blur', trackActiveDayUse)
    window.addEventListener('pagehide', persistTodayItemPosition)
    document.addEventListener('visibilitychange', refreshCurrentDay)
    document.addEventListener('visibilitychange', handleIdeasVisibilityChange)
    window.addEventListener('pagehide', handleIdeasPageHide)
    document.addEventListener('visibilitychange', handleCelebrationVisibilityChange)

    selectedTemplateId = localStorage.getItem(DAY_TEMPLATE_SELECTION_KEY) ?? selectedTemplateId

    const storedListTemplatesViewState = readListTemplatesViewState()
    if (storedListTemplatesViewState) {
      selectedListTemplateId = storedListTemplatesViewState.selectedTemplateId
      scrollPositionsByPage = {
        ...scrollPositionsByPage,
        ...Object.fromEntries(
          Object.entries(storedListTemplatesViewState.scrollTopsByTemplate).map(([templateId, scrollTop]) => [
            `list-template:${templateId}`,
            scrollTop,
          ]),
        ),
      }
    }

    const storedGoalHistoryHeight = Number(localStorage.getItem(GOAL_HISTORY_HEIGHT_KEY))
    if (Number.isFinite(storedGoalHistoryHeight) && storedGoalHistoryHeight > 0) {
      goalHistoryHeight = clampGoalHistoryHeight(storedGoalHistoryHeight)
    }
    restoreGoalRhythmHide()

    async function initialize() {
      if (isTauri()) {
        try {
          recoveryKeyStatus = await getRecoveryKeyStatus()
        } catch (error) {
          databaseLoadError.set(error instanceof Error ? error.message : String(error))
          console.error('Could not open encrypted Balance database', error)
          return
        }
      }

      await plannerStore.ready

      // The store intentionally starts with a placeholder so Svelte can render
      // before native hydration. Never treat that placeholder as user data when
      // SQLCipher or Android Keystore failed to open the real database.
      if ($databaseLoadError) return

      const bootstrapAppearance = readDeviceAppearanceBootstrap()
      let encryptedAppearance: DeviceAppearancePreferences | null = null
      if (!bootstrapAppearance && isTauri()) {
        try {
          encryptedAppearance = await readEncryptedDeviceAppearance()
        } catch (error) {
          console.error('Could not read this device appearance', error)
        }
      }
      deviceAppearance = normalizeDeviceAppearance(
        bootstrapAppearance
          ?? encryptedAppearance
          ?? deviceAppearanceFromLegacyPreferences($plannerStore.preferences),
      )
      writeDeviceAppearanceBootstrap(deviceAppearance)
      deviceAppearanceDatabaseReady = true
      void persistEncryptedDeviceAppearance(deviceAppearance).catch((error) => {
        console.error('Could not save this device appearance', error)
      })

      preferencesReady = true

      plannerStore.purgeExpiredNotes()
      plannerStore.purgeExpiredIdeas()
      noteTrashCleanupTimer = window.setInterval(() => { plannerStore.purgeExpiredNotes(); plannerStore.purgeExpiredIdeas() }, 60 * 1000)
      plannerStore.retireProjectCheckIns()

      // Android may serialize event-plugin registration with command IPC while
      // the WebView is starting. Register optional listeners only after the
      // encrypted database has either opened or failed visibly.
      if (isTauri()) {
        // Settings' About section must not wait on the launch sync, which can
        // stall for a long time on a phone with a poor or missing connection.
        void invoke<{ version: string; commit: string }>('build_info')
          .then((info) => { buildInfo = info })
          .catch((error) => console.error('Failed to load build info', error))

        void listen(PASTE_MATCH_STYLE_EVENT, () => {
          void pasteSystemClipboardAsPlainText()
        }).then((stopListening) => {
          if (mounted) stopPasteMatchStyleListener = stopListening
          else stopListening()
        }).catch((error) => {
          console.error('Could not listen for Paste and Match Style', error)
        })

        void listen<MacosAltShortcut>(MACOS_ALT_SHORTCUT_EVENT, ({ payload }) => {
          dispatchMacosAltShortcut(payload)
        }).then((stopListening) => {
          if (mounted) stopMacosAltShortcutListener = stopListening
          else stopListening()
        }).catch((error) => {
          console.error('Could not listen for native macOS Option shortcuts', error)
        })

        if (import.meta.env.PROD) {
          updateChecksReady = true
          checkForUpdate()
        }
      }

      if (!templates.some((template) => template.id === selectedTemplateId)) {
        selectedTemplateId = templates[0]?.id ?? ''
      }
      dayTemplateSelectionReady = true

      if (storedWorkspaceViewState) {
        scrollPositionsByPage = {
          ...scrollPositionsByPage,
          ...storedWorkspaceViewState.scrollPositionsByPage,
        }
        selectedListOverlayItemIdsByList = storedWorkspaceViewState.selectedListOverlayItemIdsByList
        listOverlayScrollTopsByList = storedWorkspaceViewState.listOverlayScrollTopsByList
        listOverlayBottomCollapsesByList = storedWorkspaceViewState.listOverlayBottomCollapsesByList

        const storedOverlay = resumesLastView ? storedWorkspaceViewState.listOverlay : null
        if (storedOverlay && $plannerStore.lists.some((list) => list.id === storedOverlay.listId)) {
          listOverlay = {
            listId: storedOverlay.listId,
            date: storedOverlay.date,
            opener: storedOverlay.opener,
          }
          listOverlayView = storedOverlay.view
          view = storedOverlay.view
          if ($plannerStore.activePlanDate !== storedOverlay.date) {
            plannerStore.setActivePlanDate(storedOverlay.date)
          }
        }
      }

      workspaceViewStateReady = true
      listTemplatesViewStateReady = true
      deepLinksReady = true
      drainDeepLinks()
      planCompletionById = new Map(
        $plannerStore.plans.map((plan) => [plan.id, allPlanItemsDone(plan.items)]),
      )
      listCompletionById = new Map(
        $plannerStore.lists.map((list) => [list.id, allPlanItemsDone(list.items)]),
      )
      completionTrackingReady = true
      await loadExportSettings()
      await loadMacosWidgetSettings()

      if (!mounted || !isTauri()) return

      stopAutomaticSync = startAutomaticSync()
      stopListStorageMaintenance = startListStorageMaintenance(
        () => invoke<{ more: boolean }>('maintain_list_storage'),
        () => mounted && !$databaseLoadError && !databaseCompactionBusy && !recoveryBusy,
      )
      // Pull remote changes before evaluating threshold-based housekeeping.
      await requestSync('launch')
      plannerStore.purgeExpiredNotes()
      plannerStore.purgeExpiredIdeas()
      plannerStore.retireProjectCheckIns()

      if (!recoveryKeyStatus?.recoveryKey) {
        await runLaunchDatabaseMaintenance()
      }

    }

    void initialize()

    return () => {
      stopFreezeDiagnostics()
      stopMobileKeyboardScroll()
      stopMouseButtonPresses()
      stopSituate?.()
      stopExtensionWatch()
      stopKeyboardScroll()
      clearTimeout(historyNoticeTimer)
      rememberWorkspaceScroll()
      mounted = false
      stopAutomaticSync?.()
      stopListStorageMaintenance?.()
      stopPasteMatchStyleListener?.()
      stopMacosAltShortcutListener?.()
      stopDeepLinkListener?.()
      stopAndroidBackListener()
      window.removeEventListener(TASK_COMPLETION_FOCUS_EVENT, handleTaskCompletionFocus)
      colorSchemeMedia.removeEventListener('change', handleSystemColorSchemeChange)
      window.clearInterval(databaseLoadingMessageTimer)
      window.clearInterval(currentDayTimer)
      if (noteTrashCleanupTimer !== null) window.clearInterval(noteTrashCleanupTimer)
      window.removeEventListener('focus', refreshCurrentDay)
      window.removeEventListener('focus', resumeDayGeneration)
      window.removeEventListener('blur', trackActiveDayUse)
      window.removeEventListener('pagehide', persistTodayItemPosition)
      document.removeEventListener('visibilitychange', refreshCurrentDay)
      document.removeEventListener('visibilitychange', handleIdeasVisibilityChange)
      window.removeEventListener('pagehide', handleIdeasPageHide)
      document.removeEventListener('visibilitychange', handleCelebrationVisibilityChange)
      if (goalHistoryUpdateTimer !== null) window.clearTimeout(goalHistoryUpdateTimer)
      clearCelebrationPreviewTimer()
      if (celebrationPreviewAnnouncementTimer !== null) {
        window.clearTimeout(celebrationPreviewAnnouncementTimer)
      }
      if (wordCapUnlockTimer !== null) window.clearTimeout(wordCapUnlockTimer)
      celebrationPreviewToken += 1
      celebrationPreview = null
      clearGoalRhythmAutoShowTimer()
      dismissCelebration()
    }
  })

  // Android keeps the app alive in the background for days, so checking only at
  // launch can miss a release for a long time. Re-check whenever the app is
  // used again, at most every UPDATE_CHECK_INTERVAL_MS.
  function checkForUpdate() {
    if (!updateChecksReady || Date.now() - lastUpdateCheckAt < UPDATE_CHECK_INTERVAL_MS) return
    lastUpdateCheckAt = Date.now()
    void invoke<AvailableUpdate | null>('check_for_update').then((update) => {
      latestUpdate = update
      if (update && localStorage.getItem(DISMISSED_UPDATE_VERSION_KEY) !== update.version) {
        availableUpdate = update
      }
    }).catch((error) => {
      console.error('Failed to check GitHub Releases', error)
    })
  }

  async function checkForUpdateNow() {
    if (updateCheckState === 'checking') return
    updateCheckState = 'checking'
    updateCheckError = ''
    try {
      const update = await invoke<AvailableUpdate | null>('check_for_update')
      lastUpdateCheckAt = Date.now()
      latestUpdate = update
      updateCheckState = update ? 'idle' : 'current'
    } catch (error) {
      updateCheckState = 'error'
      updateCheckError = error instanceof Error ? error.message : String(error)
    }
  }

  async function openLatestUpdate(update: AvailableUpdate) {
    if (isAndroid) {
      await installUpdate(update)
      return
    }
    try {
      await invoke('open_external_url', { url: update.url })
    } catch (error) {
      console.error('Could not open the GitHub release', error)
    }
  }

  function refreshCurrentDay() {
    checkForUpdate()
    projectClock = Date.now()
    applyIridescentHueShift()
    restoreGoalRhythmHide()
    const nextDay = todayISO()
    if (nextDay !== currentDay) {
      currentDay = nextDay
      lastObservedTodayKey = ''
    }
    recordVisibleTodayTheme()
    trackActiveDayUse()
  }

  function readLastVisibleAt(): number | null {
    try {
      const raw = localStorage.getItem(LAST_VISIBLE_AT_KEY)
      const value = raw === null ? Number.NaN : Number(raw)
      return Number.isFinite(value) ? value : null
    } catch {
      return null
    }
  }

  function recordLastVisibleAt() {
    try {
      localStorage.setItem(LAST_VISIBLE_AT_KEY, String(Date.now()))
    } catch {
      // Without storage the next launch simply keeps the last open day.
    }
  }

  function returnToTodayAfterLongAbsence() {
    const lastVisibleAt = readLastVisibleAt()
    if (lastVisibleAt === null || Date.now() - lastVisibleAt < ACTIVE_DAY_RESET_AFTER_MS) return
    const today = todayISO()
    forgetTodayPosition(today)
    if ($plannerStore.activePlanDate !== today) plannerStore.setActivePlanDate(today)
    else if (view === 'today' && workspaceViewStateReady) void revealTodayNextTask()
  }

  function forgetTodayPosition(date: string) {
    const pageKey = `today:${date}`
    delete scrollPositionsByPage[pageKey]
    if (storedWorkspaceViewState) delete storedWorkspaceViewState.scrollPositionsByPage[pageKey]
    const planContexts = new Set($plannerStore.plans.filter((plan) => plan.date === date).map((plan) => `plan:${plan.id}`))
    const positions = readTodayItemPositions()
    for (const [context, position] of Object.entries(positions)) {
      if (position.date === date) planContexts.add(context)
    }
    for (const context of planContexts) {
      delete itemCaretsByContext[context]
      delete itemSelectionsByContext[context]
      delete positions[context]
      if (selectedItemContext === context) clearItemSelection()
    }
    writeTodayItemPositions(positions)
  }

  type TodayItemPosition = { date: string; caret?: ItemCaretState; selection?: ItemSelectionState }

  function readTodayItemPositions(): Record<string, TodayItemPosition> {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(TODAY_ITEM_POSITIONS_KEY) ?? '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, TodayItemPosition] => {
        const position = entry[1] as Partial<TodayItemPosition> | null
        if (!entry[0].startsWith('plan:') || !position || typeof position.date !== 'string') return false
        const caret = position.caret
        const selection = position.selection
        return Boolean(
          (caret && typeof caret.inputId === 'string' && Number.isFinite(caret.start) && Number.isFinite(caret.end)) ||
          (selection && Array.isArray(selection.selectedItemIds) && selection.selectedItemIds.every((id) => typeof id === 'string')),
        )
      }))
    } catch {
      return {}
    }
  }

  function writeTodayItemPositions(positions: Record<string, TodayItemPosition>) {
    try {
      const recent = Object.entries(positions).slice(-MAX_TODAY_ITEM_POSITIONS)
      localStorage.setItem(TODAY_ITEM_POSITIONS_KEY, JSON.stringify(Object.fromEntries(recent)))
    } catch {
      // The position is still remembered for this session.
    }
  }

  // Takes the selection only so reactive callers rerun when it changes.
  function scheduleTodayItemPositionPersist(_selection?: Id[]) {
    if (pendingTodayItemPositionContext && pendingTodayItemPositionContext !== itemStateContext) {
      persistTodayItemPosition()
    }
    if (todayItemPositionsTimer !== null) window.clearTimeout(todayItemPositionsTimer)
    pendingTodayItemPositionContext = itemStateContext
    todayItemPositionsTimer = window.setTimeout(persistTodayItemPosition, 400)
  }

  function persistTodayItemPosition() {
    if (todayItemPositionsTimer !== null) window.clearTimeout(todayItemPositionsTimer)
    todayItemPositionsTimer = null
    const context = pendingTodayItemPositionContext
    pendingTodayItemPositionContext = ''
    const plan = $plannerStore.plans.find((candidate) => `plan:${candidate.id}` === context)
    if (!plan) return
    const positions = readTodayItemPositions()
    delete positions[context]
    // Leaving a page moves its live selection into the per-context map.
    const active = context === itemStateContext
    const selection = active
      ? (selectedItemContext === context && selectedItemIds.length > 0
        ? { selectedItemIds: [...selectedItemIds], selectionAnchorId, selectionFocusId }
        : null)
      : itemSelectionsByContext[context]
    const caret = itemCaretsByContext[context]
    if (selection) positions[context] = { date: plan.date, selection }
    else if (caret) positions[context] = { date: plan.date, caret }
    writeTodayItemPositions(positions)
  }

  // A desktop window stays visible behind other apps for hours, so only a
  // focused window counts as use there. Mobile keeps the web view alive in the
  // background, so returning to it needs the same check as a cold launch. The
  // timestamp keeps ticking while in use and is stamped once more as use ends.
  let activeDayInUse = false
  function trackActiveDayUse() {
    const inUse = document.visibilityState === 'visible' && (isAndroid || document.hasFocus())
    if (inUse) returnToTodayAfterLongAbsence()
    if (inUse || activeDayInUse) recordLastVisibleAt()
    activeDayInUse = inUse
  }

  function observeCurrentTodayTheme(visible: boolean, date: string, concreteThemeId: PresetThemeId) {
    if (!visible) {
      lastObservedTodayKey = ''
      return
    }
    const observationKey = `${date}\0${concreteThemeId}`
    if (lastObservedTodayKey === observationKey) return
    lastObservedTodayKey = observationKey
    plannerStore.recordDayTheme(date, concreteThemeId)
  }

  function recordVisibleTodayTheme() {
    if (
      preferencesReady
      && view === 'today'
      && !celebrationPreview
      && displayedPlanDate === currentDay
    ) {
      plannerStore.recordDayTheme(currentDay, effectiveThemeId)
    }
  }

  function commitDeviceAppearance(patch: Partial<DeviceAppearancePreferences>) {
    deviceAppearance = normalizeDeviceAppearance({ ...deviceAppearance, ...patch })
    writeDeviceAppearanceBootstrap(deviceAppearance)
    if (deviceAppearanceDatabaseReady) {
      void persistEncryptedDeviceAppearance(deviceAppearance).catch((error) => {
        console.error('Could not save this device appearance', error)
      })
    }
  }

  function normalizeDatabaseLoadingMessages(value: string): string[] {
    return value
      .split(/\r?\n/)
      .map((message) => message.trim())
      .filter(Boolean)
  }

  function randomDatabaseLoadingMessageIndex(messages: string[], currentIndex = -1): number {
    if (messages.length < 2) return 0
    const nextOffset = 1 + Math.floor(Math.random() * (messages.length - 1))
    return currentIndex < 0 ? Math.floor(Math.random() * messages.length) : (currentIndex + nextOffset) % messages.length
  }

  function updateDatabaseLoadingMessages(value: string) {
    editingDatabaseLoadingMessages = true
    databaseLoadingMessagesDraft = value
    databaseLoadingMessages = normalizeDatabaseLoadingMessages(value)
    databaseLoadingMessageIndex = randomDatabaseLoadingMessageIndex(databaseLoadingMessages)
    plannerStore.patchPreferences({ databaseLoadingMessages })
  }

  function finishEditingDatabaseLoadingMessages() {
    editingDatabaseLoadingMessages = false
    databaseLoadingMessagesDraft = databaseLoadingMessages.join('\n')
  }

  function resetDatabaseLoadingMessages() {
    editingDatabaseLoadingMessages = false
    databaseLoadingMessages = [...DEFAULT_DATABASE_LOADING_MESSAGES]
    databaseLoadingMessagesDraft = databaseLoadingMessages.join('\n')
    databaseLoadingMessageIndex = randomDatabaseLoadingMessageIndex(databaseLoadingMessages)
    plannerStore.patchPreferences({ databaseLoadingMessages })
  }

  async function loadMacosWidgetSettings() {
    if (!isTauri() || !isMac || isMobile) return

    widgetPrivacySettingsBusy = true
    widgetPrivacySettingsStatus = ''
    widgetPrivacySettingsStatusIsError = false
    try {
      const settings = await invoke<MacosWidgetSettings>('get_macos_widget_settings')
      widgetHideContentAfterClose = settings.hideContentAfterClose
      widgetPrivacySettingsReady = true
    } catch (error) {
      widgetPrivacySettingsStatusIsError = true
      widgetPrivacySettingsStatus = error instanceof Error ? error.message : String(error)
    } finally {
      widgetPrivacySettingsBusy = false
    }
  }

  async function updateWidgetHideContentAfterClose(enabled: boolean) {
    const previous = widgetHideContentAfterClose
    widgetHideContentAfterClose = enabled
    widgetPrivacySettingsBusy = true
    widgetPrivacySettingsStatus = ''
    widgetPrivacySettingsStatusIsError = false
    try {
      const settings = await invoke<MacosWidgetSettings>('set_macos_widget_hide_content_after_close', { enabled })
      widgetHideContentAfterClose = settings.hideContentAfterClose
      widgetPrivacySettingsStatus = enabled
        ? 'Widget content will be hidden 15 minutes after Balance closes.'
        : 'Widget content will remain visible when Balance closes.'
    } catch (error) {
      widgetHideContentAfterClose = previous
      widgetPrivacySettingsStatusIsError = true
      widgetPrivacySettingsStatus = error instanceof Error ? error.message : String(error)
    } finally {
      widgetPrivacySettingsBusy = false
    }
  }

  function clampGoalHistoryHeight(value: number): number {
    return Math.max(140, Math.min(window.innerHeight * 0.7, value))
  }

  function normalizeHexColor(value: string): string | null {
    const hex = value.trim().replace(/^#/, '')
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null
    return `#${hex.toLowerCase()}`
  }

  function updateDoneTint(value: string) {
    const normalized = normalizeHexColor(value)
    if (!normalized) return
    commitDeviceAppearance({ doneTintColor: normalized })
  }

  function updateCheckboxColor(value: string) {
    const normalized = normalizeHexColor(value)
    if (!normalized) return
    commitDeviceAppearance({ checkboxColor: normalized })
  }

  function updateDoneTintFromPicker(color: PickerColor) {
    updateDoneTint(pickerColorToHex(color))
  }

  function updateCheckboxColorFromPicker(color: PickerColor) {
    updateCheckboxColor(pickerColorToHex(color))
  }

  function updateTheme(nextThemeId: ThemeId) {
    // A preset should look cohesive immediately. Fine-tuned completion colors
    // remain available below and become overrides only after the preset is set.
    if (nextThemeId === themeId) return
    commitDeviceAppearance({
      themeId: nextThemeId,
      randomThemeStartDate: nextThemeId === 'random' ? '' : deviceAppearance.randomThemeStartDate,
      doneTintColor: '',
      checkboxColor: '',
    })
  }

  function updateColorScheme(colorScheme: ColorSchemePreference) {
    if (colorScheme === deviceAppearance.colorScheme) return
    commitDeviceAppearance({
      colorScheme,
      systemColorSchemeStartDate: colorScheme === 'system' ? '' : deviceAppearance.systemColorSchemeStartDate,
    })
  }

  function toggleSystemColorSchemeSchedule() {
    commitDeviceAppearance({
      systemColorSchemeStartDate: systemColorSchemeScheduled ? '' : shiftISODate(currentDay, 1),
    })
  }

  function activateScheduledSystemColorScheme() {
    commitDeviceAppearance({ colorScheme: 'system', systemColorSchemeStartDate: '' })
  }

  function toggleRandomThemeSchedule() {
    commitDeviceAppearance({
      randomThemeStartDate: randomThemeScheduled ? '' : shiftISODate(currentDay, 1),
    })
  }

  function activateScheduledRandomTheme() {
    commitDeviceAppearance({
      themeId: 'random',
      randomThemeStartDate: '',
      doneTintColor: '',
      checkboxColor: '',
    })
  }

  function resetCompletedItemColors() {
    commitDeviceAppearance({ doneTintColor: '', checkboxColor: '' })
  }

  function clearGoalRhythmAutoShowTimer() {
    if (goalRhythmAutoShowTimer === null) return
    window.clearTimeout(goalRhythmAutoShowTimer)
    goalRhythmAutoShowTimer = null
  }

  function scheduleGoalHistoryUpdate() {
    if (goalHistoryUpdateTimer !== null) window.clearTimeout(goalHistoryUpdateTimer)
    goalHistoryUpdateTimer = window.setTimeout(() => {
      goalHistoryUpdateTimer = null
      goalHistoryGoals = goals
    }, goalNameEditing ? GOAL_HISTORY_EDIT_UPDATE_DEBOUNCE_MS : GOAL_HISTORY_UPDATE_DEBOUNCE_MS)
  }

  function setGoalNameEditing(focused: boolean) {
    goalNameEditing = focused
    if (goals !== goalHistoryGoals) scheduleGoalHistoryUpdate()
  }

  function leaveViewMaximized() {
    maximizeClickHandoff = null
    if (!maximizedView) return
    maximizedView = null
    goalRhythmVisible = goalRhythmVisibleBeforeMaximize
    if (!goalRhythmVisible) restoreGoalRhythmHide()
  }

  function viewSupportsImax(targetView: View) {
    return targetView === 'today' || targetView === 'notes' || targetView === 'projectSort'
  }

  function switchViewFromShortcut(nextView: View) {
    if (maximizedView && viewSupportsImax(view) && viewSupportsImax(nextView)) {
      maximizeClickHandoff = null
      maximizedView = nextView
    }
    view = nextView
  }

  function followViewWithImax(nextView: View) {
    if (maximizedView && nextView !== maximizedView) {
      imaxReturn = { view: maximizedView, until: Date.now() + IMAX_RETURN_MS }
      leaveViewMaximized()
    } else if (!maximizedView && imaxReturn?.view === nextView) {
      if (imaxReturn.until > Date.now()) maximizeView(nextView)
      imaxReturn = null
    }
  }

  function toggleViewMaximized(targetView: View, event?: MouseEvent) {
    if (maximizedView === targetView) {
      leaveViewMaximized()
      return
    }

    const button = event?.currentTarget instanceof HTMLElement && event.detail > 0
      ? event.currentTarget
      : null
    const buttonRect = button?.getBoundingClientRect()
    maximizeClickHandoff = isMac && !isMobile && buttonRect && event
      ? {
          left: buttonRect.left,
          top: buttonRect.top,
          width: buttonRect.width,
          height: buttonRect.height,
          pointerX: event.clientX,
          pointerY: event.clientY,
        }
      : null
    maximizeView(targetView)
  }

  function maximizeView(targetView: View) {
    goalRhythmVisibleBeforeMaximize = goalRhythmVisible
    maximizedView = targetView
    goalRhythmVisible = false
    clearGoalRhythmAutoShowTimer()
  }

  function showGoalRhythm() {
    clearGoalRhythmAutoShowTimer()
    try {
      localStorage.removeItem(GOAL_RHYTHM_HIDDEN_UNTIL_KEY)
    } catch {}
    leaveViewMaximized()
    goalRhythmVisible = true
  }

  function hideGoalRhythm() {
    const hiddenUntil = Date.now() + GOAL_RHYTHM_HIDE_MS
    try {
      localStorage.setItem(GOAL_RHYTHM_HIDDEN_UNTIL_KEY, String(hiddenUntil))
    } catch {}
    goalRhythmVisible = false
    scheduleGoalRhythmAutoShow(hiddenUntil)
  }

  // The hide survives reloads. Focus also re-checks it, since a sleeping
  // machine can hold the timer past its deadline.
  function restoreGoalRhythmHide() {
    if (maximizedView) return
    let hiddenUntil = 0
    try {
      hiddenUntil = Number(localStorage.getItem(GOAL_RHYTHM_HIDDEN_UNTIL_KEY)) || 0
    } catch {}
    if (!hiddenUntil) return
    if (hiddenUntil <= Date.now()) {
      showGoalRhythm()
      return
    }
    goalRhythmVisible = false
    scheduleGoalRhythmAutoShow(hiddenUntil)
  }

  function scheduleGoalRhythmAutoShow(hiddenUntil: number) {
    clearGoalRhythmAutoShowTimer()
    goalRhythmAutoShowTimer = window.setTimeout(showGoalRhythm, Math.max(0, hiddenUntil - Date.now()))
  }

  function toggleGoalRhythm() {
    if (goalRhythmVisible) hideGoalRhythm()
    else showGoalRhythm()
  }

  function focusGoalInRhythm(goalId: string) {
    showGoalRhythm()
    // Bump a nonce so repeated clicks on the same goal badge re-trigger the
    // scroll/highlight in the rhythm panel even when the id is unchanged.
    goalRhythmScrollRequest = { goalId, nonce: (goalRhythmScrollRequest?.nonce ?? 0) + 1 }
  }

  function handleGoalCardBackgroundClick(event: MouseEvent, goalId: Id, active: boolean) {
    if (!active || !(event.target instanceof Element)) return
    if (event.target.closest('button, input, textarea, select, a, [contenteditable="true"], [role="button"]')) return
    focusGoalInRhythm(goalId)
  }

  function applyGoalOrder(goals: Goal[], order: Id[]): Goal[] {
    const positions = new Map(order.map((goalId, index) => [goalId, index]))
    return [...goals].sort(
      (left, right) => (positions.get(left.id) ?? Number.POSITIVE_INFINITY) - (positions.get(right.id) ?? Number.POSITIVE_INFINITY),
    )
  }

  function lockGoalOrderForCurrentVisit(currentView: View, currentOrder: Goal[]) {
    if (currentView !== 'goals') {
      lockedGoalOrder = null
      return
    }

    if (lockedGoalOrder === null) lockedGoalOrder = currentOrder.map((goal) => goal.id)
  }

  async function openGoals(goalId?: Id) {
    view = 'goals'
    if (!goalId) return

    await tick()
    // Page scroll restoration also settles after the view update. Center the
    // explicitly requested goal one frame later so that intentional jump wins.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const goalCard = workspaceEl?.querySelector<HTMLElement>(`[data-goal-id="${goalId}"]`)
    if (!goalCard) return

    scrollElementToCenter(goalCard)
    highlightedGoalCardId = goalId
    // Let the highlight layer reach its final transparent frame before removing
    // the animation trigger.
    setTimeout(() => {
      if (highlightedGoalCardId === goalId) highlightedGoalCardId = null
    }, 1700)
  }

  function scrollElementToCenter(element: HTMLElement) {
    const scrollContainer = findScrollContainer(element)
    const elementRect = element.getBoundingClientRect()
    if (scrollContainer) {
      const containerRect = scrollContainer.getBoundingClientRect()
      const effectiveZoom = element.currentCSSZoom || 1
      scrollContainer.scrollTop += (
        elementRect.top - containerRect.top - (containerRect.height - elementRect.height) / 2
      ) / effectiveZoom
      return
    }

    window.scrollBy({ top: elementRect.top - (window.innerHeight - elementRect.height) / 2 })
  }

  function findScrollContainer(element: HTMLElement): HTMLElement | null {
    let current = element.parentElement
    while (current) {
      const overflowY = window.getComputedStyle(current).overflowY
      if (/(auto|scroll|overlay)/.test(overflowY) && current.scrollHeight > current.clientHeight) {
        return current
      }
      current = current.parentElement
    }
    return null
  }

  function startGoalHistoryResize(event: PointerEvent) {
    event.preventDefault()

    const handle = event.currentTarget as HTMLElement | null
    const panel = handle?.closest('.goal-history-panel') as HTMLElement | null
    const shell = handle?.closest('.content-shell') as HTMLElement | null
    const effectiveZoom = panel?.currentCSSZoom || 1
    const startY = event.clientY
    const startHeight = goalHistoryHeight ?? (panel ? panel.getBoundingClientRect().height / effectiveZoom : 230)
    let nextHeight = startHeight
    let frame = 0

    handle?.setPointerCapture?.(event.pointerId)
    document.body.style.userSelect = 'none'

    // While dragging, write the CSS variable straight to the DOM (rAF-coalesced) instead of
    // mutating the reactive `goalHistoryHeight`, which would re-render the whole App component on
    // every pointermove. We commit to reactive state + persist only once on pointerup.
    const onMove = (move: PointerEvent) => {
      nextHeight = clampGoalHistoryHeight(startHeight + (startY - move.clientY) / effectiveZoom)
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0
          shell?.style.setProperty('--goal-history-height', `${nextHeight}px`)
        })
      }
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (frame !== 0) cancelAnimationFrame(frame)
      document.body.style.userSelect = ''
      goalHistoryHeight = nextHeight
      localStorage.setItem(GOAL_HISTORY_HEIGHT_KEY, String(nextHeight))
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  async function openQuickAdd() {
    if (!quickAddOpen) quickAddReturnFocus = rememberFocusReturn()
    quickAddText = ''
    quickAddHTML = ''
    quickAddPendingId = null
    quickAddEditing = false
    quickAddRecorded = false
    quickAddCanEditLast = Boolean(
      lastQuickAddedIdea &&
      Date.now() - lastQuickAddedIdea.at < QUICK_ADD_EDIT_WINDOW_MS &&
      findIdea($plannerStore.ideaBuckets, lastQuickAddedIdea.id),
    )
    quickAddOpen = true
    await tick()
    document.querySelector<HTMLElement>('.quick-add-dialog [data-rich-text-input]')?.focus()
  }

  // Loads the idea added last into the dialog; Save then patches it in place.
  async function editLastQuickAddedIdea() {
    if (quickAddSaving || !quickAddCanEditLast || !lastQuickAddedIdea) return
    quickAddCanEditLast = false
    const found = findIdea($plannerStore.ideaBuckets, lastQuickAddedIdea.id)
    if (!found) return
    // The editor only takes outside text while unfocused, and blurring flushes its draft.
    const input = document.querySelector<HTMLElement>('.quick-add-dialog [data-rich-text-input]')
    input?.blur()
    quickAddPendingId = found.item.id
    quickAddText = found.item.text
    quickAddHTML = found.item.html ?? ''
    quickAddEditing = true
    await tick()
    if (!input) return
    input.focus()
    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(false)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  // Closing hands focus and the caret back to wherever Option+A was pressed.
  function closeQuickAdd() {
    if (quickAddSaving) return
    quickAddPendingId = null
    quickAddEditing = false
    quickAddCanEditLast = false
    quickAddOpen = false
    quickAddText = ''
    quickAddHTML = ''
    const returnFocus = quickAddReturnFocus
    quickAddReturnFocus = null
    returnFocus?.restore()
  }

  // Closing never throws away audio recorded here; it saves like Save.
  function dismissQuickAdd() {
    if (quickAddRecorded && $voiceRecording.state === 'recording') void saveQuickAdd()
    else closeQuickAdd()
  }

  // Quick add drops the text into Proposition Party; the next day generation sorts it.
  async function saveQuickAdd() {
    if (quickAddSaving) return
    const text = quickAddText.trim()
    // A recording takes the typed text into its idea.
    if (!quickAddEditing && $voiceRecording.state === 'recording') {
      quickAddSaving = true
      try {
        await finishVoiceRecording({ text, html: quickAddHTML })
      } finally {
        quickAddSaving = false
      }
      closeQuickAdd()
      return
    }
    // Erasing an idea being edited and saving deletes it.
    if (!text && quickAddEditing) {
      const found = quickAddPendingId ? findIdea($plannerStore.ideaBuckets, quickAddPendingId) : null
      if (found) plannerStore.deleteIdeaItem(found.group.id, found.item.id)
      lastQuickAddedIdea = null
      quickAddSaving = true
      try {
        await plannerStore.flushPendingOperations()
        quickAddSaving = false
        closeQuickAdd()
      } catch (error) {
        console.error('Could not delete idea', error)
      } finally {
        quickAddSaving = false
      }
      return
    }
    if (!text) return
    quickAddSaving = true
    try {
      // A rejected IPC acknowledgement can follow a successful commit.
      // Retry the same idea rather than inserting a second copy.
      const pending = quickAddPendingId ? findIdea($plannerStore.ideaBuckets, quickAddPendingId) : null
      if (pending) {
        plannerStore.patchIdeaItem(pending.group.id, pending.item.id, { text, html: quickAddHTML })
      } else {
        quickAddPendingId = plannerStore.addIdea(text, 'proposition', quickAddHTML)
        const added = quickAddPendingId ? findIdea($plannerStore.ideaBuckets, quickAddPendingId) : null
        if (added && ideaSort?.onNewIdea) {
          ideaSortModal?.append(added.item)
          ideaSort.onNewIdea(added.item.id)
        }
      }
      // Closing the dialog acknowledges Save. Android can reclaim the WebView
      // immediately afterward, before a persistence debounce or lifecycle event.
      await plannerStore.flushPendingOperations()
      if (quickAddPendingId) lastQuickAddedIdea = { id: quickAddPendingId, at: Date.now() }
      quickAddSaving = false
      closeQuickAdd()
    } catch (error) {
      console.error('Could not save idea', error)
      // The store exposes the save error; retain the draft and ID for retry.
    } finally {
      quickAddSaving = false
    }
  }

  // Sorting starts at the bottom of the list and works up, so Proposition
  // Party, which grows from the top, is sorted oldest first.
  function askIdeaSort(queue: import('./lib/types').IdeaItem[], title: string, options: IdeaSortOptions = {}): Promise<boolean> {
    ideaSort?.resolve(false)
    return new Promise((resolve) => {
      ideaSort = { ...options, queue: [...queue].reverse(), title, view, resolve }
    })
  }

  function finishIdeaSort(completed: boolean) {
    const sort = ideaSort
    ideaSort = null
    sort?.resolve(completed)
  }

  // A sort opened elsewhere waits on its own page; one opened on Ideas would
  // cover the idea, so it ends there with every decision so far kept.
  function viewSortedIdea(itemId: Id) {
    if (ideaSort?.view === 'ideas') finishIdeaSort(false)
    void openNavigationLink(navigationURL('task', itemId))
  }

  function cutSortedIdea(itemId: Id) {
    const found = findIdea($plannerStore.ideaBuckets, itemId)
    if (!found) return
    const { bucketedAt: _bucketedAt, dayAssignmentDate: _dayAssignmentDate, ...item } = found.item
    writePlanItemsToSystemClipboard({ items: [item], cut: true, sourceDate: todayISO() })
    plannerStore.moveIdeaToGroup(itemId, 'trash')
  }

  function copyIdeaFromMenu(groupId: Id, itemId: Id, cut = false) {
    const group = $plannerStore.ideaBuckets.find((candidate) => candidate.id === groupId)
    const found = group ? findPlanItem(group.items, itemId) : null
    if (!found) return
    const { bucketedAt: _bucketedAt, dayAssignmentDate: _dayAssignmentDate, ...item } = found as import('./lib/types').IdeaItem
    writePlanItemsToSystemClipboard({ items: [item], cut, sourceDate: todayISO() })
    // Like the sorter's cut, the idea waits in Trash until it is pasted.
    if (cut) plannerStore.deleteIdeaItem(groupId, itemId)
  }

  async function pasteIdeaFromMenu(groupId: Id, itemId: Id) {
    const clipboard = await readSystemClipboard()
    const structured = parsePlanItemClipboard(clipboard.structuredPayload) ?? plainPlanItemClipboard(clipboard.plainText)
    if (structured) plannerStore.pasteIdeaItems(groupId, structured.items, itemId, 'after')
  }

  function showIdeaGroup(kind: IdeaGroupKind) {
    if (kind !== activeIdeaGroup) ideasPanel?.releaseTextFocus()
    activeIdeaGroup = kind
    saveActiveIdeaGroup(kind)
    // A group chosen on the way into Ideas (a link, an import) is a fresh visit.
    noteIdeasSeen()
  }

  // After a while away, Ideas opens at Proposition Party instead of the group left open.
  let ideasViewShown = false
  $: syncIdeasVisit(view === 'ideas' && !document.hidden)

  function syncIdeasVisit(shown: boolean) {
    if (shown === ideasViewShown) return
    ideasViewShown = shown
    if (!shown) noteIdeasSeen()
    else if (!ideasSeenRecently() && !ideaSort && activeIdeaGroup !== 'proposition') showIdeaGroup('proposition')
  }

  function handleIdeasVisibilityChange() {
    syncIdeasVisit(view === 'ideas' && !document.hidden)
  }

  // Quitting on Ideas counts as leaving it then.
  function handleIdeasPageHide() {
    if (view === 'ideas') noteIdeasSeen()
  }

  async function startIdeaReview(kind: IdeaReviewKind = 'genuine') {
    showIdeaGroup(kind)
    const queue = ideaGroupItems($plannerStore.ideaBuckets, kind)
    if (queue.length > 0) await askIdeaSort(queue, IDEA_REVIEW_LABELS[kind])
  }

  function sortPropositions() {
    const queue = ideaGroupItems($plannerStore.ideaBuckets, 'proposition')
    if (queue.length > 0) void askIdeaSort(queue, 'Sort Proposition Party', { onNewIdea: () => {} })
  }

  function importIdeas(items: PlanItem[]) {
    ideaImportOpen = false
    showIdeaGroup('proposition')
    const ids = new Set(plannerStore.importIdeas(items))
    const queue = ideaGroupItems($plannerStore.ideaBuckets, 'proposition').filter((item) => ids.has(item.id))
    if (queue.length > 0) void askIdeaSort(queue, 'Sort imported ideas', { onNewIdea: () => {} })
  }

  function handleQuickAddKeydown(_editor: HTMLDivElement, event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismissQuickAdd()
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      saveQuickAdd()
    }
  }

  // Some soft keyboards report Enter only as a paragraph insertion.
  function handleQuickAddBeforeInput(_editor: HTMLDivElement, event: InputEvent) {
    if (event.inputType !== 'insertParagraph') return
    event.preventDefault()
    saveQuickAdd()
  }

  function shiftActivePlanDate(days: number) {
    plannerStore.setActivePlanDate(shiftISODate($plannerStore.activePlanDate || todayISO(), days))
  }

  async function addRootPlanItemAndFocus(planId: Id) {
    plannerStore.addRootPlanItem(planId)
    await tick()
    const input = Array.from(document.querySelectorAll<HTMLDivElement>(
      `[data-plan-item-scope="${CSS.escape(planId)}"] [data-plan-text-focus-target]`,
    )).at(-1)
    if (!input) return

    input.focus()
    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  function openDateInToday(date: string) {
    plannerStore.setActivePlanDate(date)
    view = 'today'
  }

  function usesWindowScroll() {
    return window.matchMedia('(max-width: 760px)').matches
  }

  function currentWorkspaceScrollTop() {
    return usesWindowScroll() ? window.scrollY : (workspaceEl?.scrollTop ?? 0)
  }

  function rememberWorkspaceScroll() {
    if (!restoringScroll && lastScrolledPage) {
      rememberPageScroll(lastScrolledPage, currentWorkspaceScrollTop())
    }
  }

  function rememberPageScroll(pageKey: string, scrollTop: number) {
    scrollPositionsByPage[pageKey] = scrollTop
    if (pageKey.startsWith('list-template:')) persistListTemplatesViewState(selectedListTemplateId)
    if (pageKey.startsWith('today:')) {
      persistWorkspaceViewState(
        view,
        listOverlay,
        listOverlayView,
        selectedListOverlayItemIdsByList,
        listOverlayScrollTopsByList,
        listOverlayBottomCollapsesByList,
      )
    }
  }

  function handleWorkspaceScroll() {
    if (!usesWindowScroll()) {
      rememberWorkspaceScroll()
    }
  }

  function handleWindowScroll() {
    if (usesWindowScroll()) {
      rememberWorkspaceScroll()
    }
  }

  async function restoreScrollForPage(pageKey: string) {
    if (!pageKey || pageKey === lastScrolledPage) return

    if (lastScrolledPage) {
      rememberPageScroll(lastScrolledPage, currentWorkspaceScrollTop())
    }

    lastScrolledPage = pageKey
    const restoreTop = scrollPositionsByPage[pageKey] ?? 0
    const restoreNonce = ++scrollRestoreNonce
    restoringScroll = true
    await tick()
    if (restoreNonce !== scrollRestoreNonce) return
    if (!workspaceEl) {
      restoringScroll = false
      return
    }

    if (usesWindowScroll()) window.scrollTo(0, restoreTop)
    else workspaceEl.scrollTop = restoreTop
    if (restoreTop === 0 && pageKey === `today:${currentDay}`) void revealDefaultTodayTask()

    requestAnimationFrame(() => {
      if (restoreNonce === scrollRestoreNonce) restoringScroll = false
    })
  }

  function readWorkspaceViewState(): {
    view: View | null
    launchDate: string | null
    scrollPositionsByPage: Record<string, number>
    listOverlay: ({ listId: Id; date: string; opener: Opener | null; view: View }) | null
    selectedListOverlayItemIdsByList: Record<Id, Id | null>
    listOverlayScrollTopsByList: Record<Id, number>
    listOverlayBottomCollapsesByList: Record<Id, number>
  } | null {
    const raw = localStorage.getItem(WORKSPACE_VIEW_STATE_KEY)
    if (!raw) return null

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const rawOverlay = parsed.listOverlay
      let storedOverlay: { listId: Id; date: string; opener: Opener | null; view: View } | null = null

      if (rawOverlay && typeof rawOverlay === 'object' && !Array.isArray(rawOverlay)) {
        const overlay = rawOverlay as Record<string, unknown>
        const overlayView = isView(overlay.view) ? overlay.view : null
        const opener = readStoredOpener(overlay.opener)
        if (typeof overlay.listId === 'string' && typeof overlay.date === 'string' && overlayView) {
          storedOverlay = { listId: overlay.listId, date: overlay.date, opener, view: overlayView }
        }
      }

      return {
        view: isView(parsed.view) ? parsed.view : null,
        launchDate: typeof parsed.launchDate === 'string' ? parsed.launchDate : null,
        scrollPositionsByPage: readStoredNumberRecord(parsed.scrollPositionsByPage, (key) => key.startsWith('today:')),
        listOverlay: storedOverlay,
        selectedListOverlayItemIdsByList: readStoredNullableIdRecord(parsed.selectedListOverlayItemIdsByList),
        listOverlayScrollTopsByList: readStoredNumberRecord(parsed.listOverlayScrollTopsByList),
        listOverlayBottomCollapsesByList: readStoredNumberRecord(parsed.listOverlayBottomCollapsesByList),
      }
    } catch {
      return null
    }
  }

  function isView(value: unknown): value is View {
    return (
      value === 'next' ||
      value === 'today' ||
      value === 'templates' ||
      value === 'listTemplates' ||
      value === 'lists' ||
      value === 'notes' ||
      value === 'projects' ||
      value === 'projectSort' ||
      value === 'projectHistory' ||
      value === 'ideas' ||
      value === 'metrics' ||
      value === 'goals' ||
      value === 'settings'
    )
  }

  function readStoredOpener(value: unknown): Opener | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const opener = value as Record<string, unknown>
    if (
      (opener.container === 'plan' || opener.container === 'list') &&
      typeof opener.containerId === 'string' &&
      typeof opener.itemId === 'string'
    ) {
      return { container: opener.container, containerId: opener.containerId, itemId: opener.itemId }
    }
    return null
  }

  function readStoredNumberRecord(value: unknown, includeKey: (key: string) => boolean = () => true): Record<string, number> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, number] =>
          includeKey(entry[0]) && typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0,
      ),
    )
  }

  function readStoredNullableIdRecord(value: unknown): Record<Id, Id | null> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string | null] => typeof entry[1] === 'string' || entry[1] === null,
      ),
    )
  }

  function persistWorkspaceViewState(
    currentView: View,
    overlay: { listId: Id; date: string; opener: Opener | null } | null,
    overlayView: View | null,
    selectedItemIdsByList: Record<Id, Id | null>,
    overlayScrollTopsByList: Record<Id, number>,
    overlayBottomCollapsesByList: Record<Id, number>,
  ) {
    if (!workspaceViewStateReady) return

    const scrollPositions = Object.fromEntries(
      Object.entries(scrollPositionsByPage).filter(
        ([pageKey, scrollTop]) => pageKey.startsWith('today:') && Number.isFinite(scrollTop) && scrollTop >= 0,
      ),
    )
    const visibleOverlay = overlay && overlayView === currentView ? { ...overlay, view: overlayView } : null

    localStorage.setItem(
      WORKSPACE_VIEW_STATE_KEY,
      JSON.stringify({
        view: currentView,
        launchDate,
        scrollPositionsByPage: scrollPositions,
        listOverlay: visibleOverlay,
        selectedListOverlayItemIdsByList: selectedItemIdsByList,
        listOverlayScrollTopsByList: overlayScrollTopsByList,
        listOverlayBottomCollapsesByList: overlayBottomCollapsesByList,
      }),
    )
  }

  function readListTemplatesViewState(): {
    selectedTemplateId: string
    scrollTopsByTemplate: Record<string, number>
  } | null {
    const raw = localStorage.getItem(LIST_TEMPLATES_VIEW_STATE_KEY)
    if (!raw) return null

    try {
      const parsed = JSON.parse(raw) as {
        selectedTemplateId?: unknown
        scrollTopsByTemplate?: unknown
      }
      const scrollTopsByTemplate = Object.fromEntries(
        parsed.scrollTopsByTemplate && typeof parsed.scrollTopsByTemplate === 'object' && !Array.isArray(parsed.scrollTopsByTemplate)
          ? Object.entries(parsed.scrollTopsByTemplate).filter(
              (entry): entry is [string, number] =>
                typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0,
            )
          : [],
      )
      return {
        selectedTemplateId: typeof parsed.selectedTemplateId === 'string' ? parsed.selectedTemplateId : '',
        scrollTopsByTemplate,
      }
    } catch {
      return null
    }
  }

  function persistListTemplatesViewState(selectedTemplateId: string) {
    if (!listTemplatesViewStateReady) return

    const scrollTopsByTemplate = Object.fromEntries(
      Object.entries(scrollPositionsByPage)
        .filter(([pageKey, scrollTop]) =>
          pageKey.startsWith('list-template:') && Number.isFinite(scrollTop) && scrollTop >= 0)
        .map(([pageKey, scrollTop]) => [pageKey.slice('list-template:'.length), scrollTop]),
    )
    localStorage.setItem(
      LIST_TEMPLATES_VIEW_STATE_KEY,
      JSON.stringify({ selectedTemplateId, scrollTopsByTemplate }),
    )
  }

  function shiftISODate(date: string, days: number): string {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
    if (!match) return todayISO()

    const shifted = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days)
    const year = shifted.getFullYear()
    const month = String(shifted.getMonth() + 1).padStart(2, '0')
    const day = String(shifted.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  function addGoal() {
    const name = newGoalName.trim()
    const matchTerms = parseMatchTerms(newGoalTerms)
    if (!name || matchTerms.length === 0) {
      goalFormStatus = 'Add a name and at least one matching word or phrase.'
      return
    }

    plannerStore.addGoal(name, newGoalCadenceDays, matchTerms, newGoalHue, 50, newGoalTermsHtml, newGoalNameHtml)
    newGoalName = ''
    newGoalNameHtml = ''
    newGoalFormResets += 1
    newGoalCadenceDays = 1
    newGoalTerms = ''
    newGoalTermsHtml = ''
    newGoalHue = randomGoalHue(newGoalHue)
    goalFormStatus = ''
  }

  function randomGoalHue(excludedHue?: number): number {
    if (excludedHue === undefined) return Math.floor(Math.random() * 360)

    const hue = Math.floor(Math.random() * 359)
    return hue >= excludedHue ? hue + 1 : hue
  }

  async function confirmDeleteArchivedGoal(goalId: Id, goalName: string) {
    const goal = $plannerStore.goals.find((candidate) => candidate.id === goalId)
    if (!goal || isGoalActiveOnDate(goal, currentDay)) return

    const completionCount = $plannerStore.goalCompletions.filter((completion) => completion.goalId === goalId).length
    const message =
      completionCount > 0
        ? `Permanently delete “${goalName}” and its ${completionCount} saved completion${completionCount === 1 ? '' : 's'}? You can still undo this action.`
        : `Permanently delete “${goalName}” from the archive? You can still undo this action.`
    const confirmed = isTauri()
      ? await confirmDialog(message, { title: 'Permanently delete goal?', kind: 'warning' })
      : window.confirm(message)
    if (!confirmed) return

    plannerStore.deleteGoal(goalId)
  }

  async function confirmReplaceExistingPlan(): Promise<boolean> {
    const message = 'Generate a fresh day below your added or modified tasks? Untouched generated tasks will be replaced.'

    if (isTauri()) {
      return confirmDialog(message, { title: 'Regenerate day?', kind: 'warning' })
    }

    return window.confirm(message)
  }

  function generateEmptyDay(templateId: Id) {
    selectDayTemplate(templateId)
    void generateDayFromTemplate(templateId)
  }

  // Carries on a generation whose dialogs were open when Balance last closed,
  // here or on another device. Waiting for focus keeps a window left open
  // elsewhere from starting it while another device is sorting.
  function resumeDayGeneration() {
    if ($databaseLoadPending || $databaseLoadError || !dayTemplateSelectionReady || dayGenerationRunning || !document.hasFocus()) return
    const generation = $plannerStore.dayGenerations.find((record) => record.open &&
      templates.some(({ id }) => id === record.templateId) &&
      !$plannerStore.plans.some((plan) => plan.date === record.id))
    if (!generation) return
    plannerStore.setActivePlanDate(generation.id)
    view = 'today'
    void generateDayFromTemplate(generation.templateId, generation.id)
  }

  $: if ($plannerStore.dayGenerations.length > 0 && dayTemplateSelectionReady && !$databaseLoadPending) resumeDayGeneration()
  let voiceRecoveryStarted = false
  $: if (!voiceRecoveryStarted && !$databaseLoadPending && !$databaseLoadError) {
    voiceRecoveryStarted = true
    void recoverVoiceRecordings()
  }
  // The Mac transcribes recordings as they arrive, from this device or a sync.
  // A clip is tried once per launch; the Ideas page button retries failures.
  const autoTranscribed = new Set<Id>()
  $: if (canTranscribe && !$databaseLoadPending && $voiceRecording.state === 'idle' && $transcriptionStatus.state === 'idle') {
    autoTranscribe($plannerStore.voiceClips)
  }
  function autoTranscribe(clips: VoiceClip[]) {
    const pending = clips.filter((clip) => !clip.transcript && !autoTranscribed.has(clip.id))
    if (pending.length === 0) return
    for (const clip of pending) autoTranscribed.add(clip.id)
    void transcribeClips(pending, plannerStore.applyVoiceTranscript)
  }

  async function generateDayFromTemplate(templateId: Id, date = $plannerStore.activePlanDate || todayISO()) {
    const template = templates.find((candidate) => candidate.id === templateId)
    if (!template) return

    const exists = $plannerStore.plans.some((plan) => plan.date === date)
    if (exists && date < todayISO()) return
    const replaceExisting = exists ? await confirmReplaceExistingPlan() : false

    if (exists && !replaceExisting) {
      plannerStore.setActivePlanDate(date)
      view = 'today'
      return
    }

    const run = ++dayGenerationRuns
    dayGenerationRunning = { run, date }
    plannerStore.startDayGeneration(date, template.id)
    let generated = false
    try {
      generated = await runDayGeneration(template, date, replaceExisting)
    } finally {
      if (dayGenerationRunning?.run === run) dayGenerationRunning = null
      // A newer press for the same date owns its record now.
      if (dayGenerationRunning?.date !== date) {
        if (generated) plannerStore.finishDayGeneration(date)
        else plannerStore.pauseDayGeneration(date)
      }
    }
  }

  async function runDayGeneration(template: DailyTemplate, date: string, replaceExisting: boolean): Promise<boolean> {
    // Ideas pasted here join Proposition Party and are sorted next.
    // Backdating a day before one already generated skips the calendar check.
    const backdating = $plannerStore.plans.some((plan) => plan.date > date && plan.generatedFromTemplateId !== null)
    // Answered once per generation; resuming it doesn't ask again.
    const answered = $plannerStore.dayGenerations.find(({ id }) => id === date)?.calendarAnswer
    const addCalendarTask = backdating ? false : answered ?? await askCalendarCheck(date)
    if (addCalendarTask === null) return false
    if (!backdating && answered === undefined) plannerStore.answerDayGenerationCalendarCheck(date, addCalendarTask)
    // Every proposition must land in a group or the new day before it begins.
    // Keep day reservations on the ideas until generation succeeds, so closing
    // either the sorter or the quiz preserves choices for this specific date.
    const propositions = ideaGroupItems($plannerStore.ideaBuckets, 'proposition')
      .filter((item) => item.dayAssignmentDate !== date)
    const addToDay = (itemId: Id) => plannerStore.assignIdeaToDay(itemId, date)
    if (propositions.length > 0 && !(await askIdeaSort(propositions, 'Sort new ideas', {
      addToDay,
      sortedBefore: plannerStore.showDayGenerationIdeas(date, propositions.map(({ id }) => id)),
      onNewIdea: (itemId) => plannerStore.showDayGenerationIdeas(date, [itemId]),
    }))) return false
    // Scheduled reviews block generation like new ideas do. Each decision
    // restamps its idea, so closing midway resumes with the rest.
    for (const review of dueIdeaReviews($plannerStore.ideaBuckets)) {
      const queue = review.items.filter((item) => item.dayAssignmentDate !== date)
      if (queue.length > 0 && !(await askIdeaSort(queue, IDEA_REVIEW_LABELS[review.kind], { addToDay, intro: { days: review.days } }))) return false
    }
    const resurfaced = dueResurfacedNote($plannerStore.noteResurfacing, $plannerStore.notes, date)
    if (resurfaced && !(await askResurfacedNote(resurfaced.note.id, date))) return false
    let deferProjectPick = false
    if (needsProjectPick($plannerStore.projects, date, todayISO())) {
      const outcome = await askProjectPick(date, true)
      if (outcome === 'cancelled') return false
      deferProjectPick = outcome === 'add-to-day'
    }

    const steps = templateQuizSteps(
      templateForGeneration(template, $plannerStore.templateItemConditions, $plannerStore.projects, date),
      $plannerStore.templateQuestions,
      $plannerStore.listTemplates,
      $plannerStore.templateListExpansions,
    )
    const quizAnswers = steps.length > 0 ? await askDayQuiz(`Plan your day · ${template.name}`, steps) : {}
    if (!quizAnswers) return false

    // Another device may have generated the day while these dialogs were open.
    if (!replaceExisting && $plannerStore.plans.some((plan) => plan.date === date)) {
      if (deferProjectPick) addProjectPickTaskToDay(date)
      plannerStore.setActivePlanDate(date)
      view = 'today'
      return true
    }
    if (date < todayISO() && $plannerStore.plans.some((plan) => plan.date === date)) return false
    const doabilityReviews = goalsNeedingDoabilityReview(
      $plannerStore.goals,
      $plannerStore.goalCompletions,
      $plannerStore.plans,
      todayISO(),
    )
    plannerStore.generatePlan(template.id, date, replaceExisting, quizAnswers)
    const dayIdeaIds = $plannerStore.ideaBuckets.filter((group) => group.kind !== 'trash')
      .flatMap((group) => group.items).filter((item) => item.dayAssignmentDate === date).map((item) => item.id)
    moveIdeasToDay(dayIdeaIds, date)
    if (addCalendarTask) addCalendarTaskToDay(date)
    if (deferProjectPick) addProjectPickTaskToDay(date)
    view = 'today'
    if (doabilityReviews.length > 0) goalDoabilityReviews = doabilityReviews
    return true
  }

  function moveIdeasToDay(itemIds: Id[], date: string) {
    const plan = $plannerStore.plans.find((candidate) => candidate.date === date)
    if (!plan) return
    // Reserved ideas go above the template's items in their group order.
    const found = itemIds.flatMap((itemId) => findIdea($plannerStore.ideaBuckets, itemId) ?? [])
    if (found.length === 0) return
    const items = found.map(({ item: { bucketedAt: _bucketedAt, dayAssignmentDate: _dayAssignmentDate, ...item } }) => item)
    // Process-unchecked-tasks rows stay on top.
    const next = plan.items.find((item) => !processUncheckedTasksDate(item))
    const last = plan.items.at(-1)
    plannerStore.pastePlanItems(plan.id, items, next?.id ?? last?.id ?? null, next ? 'before' : 'after')
    for (const { group, item } of found) plannerStore.removeIdeaAfterTransfer(group.id, item.id)
  }

  function askCalendarCheck(date: string): Promise<boolean | null> {
    calendarCheck?.resolve(null)
    // Generating from the phone drawer would leave it covering the check.
    if (mobileDrawerOpen) closeMobileDrawer()
    calendarCheckDraft = ''
    return new Promise((resolve) => {
      calendarCheck = { date, resolve }
    })
  }

  // Pasted ideas are sorted at once; the check comes back once they are.
  // A pasted idea opens already answered Yes. These sorts stay out of the
  // generation's shown ideas, so the Proposition Party count after the check
  // covers only ideas that were already waiting there.
  async function sortCalendarCheckIdeas(items: PlanItem[], pasted: boolean) {
    const date = calendarCheck?.date
    if (!date) return
    const ids = new Set(plannerStore.importIdeas(items))
    const fresh = ideaGroupItems($plannerStore.ideaBuckets, 'proposition').filter((item) => ids.has(item.id))
    if (fresh.length === 0) return
    await askIdeaSort(fresh, 'Sort new ideas', {
      answeredYes: pasted,
      addToDay: (itemId) => plannerStore.assignIdeaToDay(itemId, date),
      onNewIdea: () => {},
    })
  }

  function finishCalendarCheck(addToDay: boolean | null, typed: PlanItem[] = []) {
    const check = calendarCheck
    calendarCheck = null
    if (check && addToDay !== null) plannerStore.importIdeas(typed)
    check?.resolve(addToDay)
  }

  // Goes above everything but the process-unchecked-tasks rows.
  function addCalendarTaskToDay(date: string) {
    const plan = $plannerStore.plans.find((candidate) => candidate.date === date)
    if (!plan) return
    const next = plan.items.find((item) => !processUncheckedTasksDate(item))
    const last = plan.items.at(-1)
    plannerStore.pastePlanItems(plan.id, [createCalendarTask()], next?.id ?? last?.id ?? null, next ? 'before' : 'after')
  }

  function askResurfacedNote(noteId: Id, date: string): Promise<boolean> {
    resurfacing?.resolve(false)
    return new Promise((resolve) => {
      resurfacing = { noteId, date, resolve }
    })
  }

  // Binned, deleted or turned off elsewhere while shown: carry on without it.
  function skipVanishedResurfacedNote() {
    const shown = resurfacing
    resurfacing = null
    shown?.resolve(true)
  }

  // Done and Open both reschedule at the same interval; Open pauses
  // generation on the note, where the interval can be changed.
  function finishResurfacedNote(outcome: 'done' | 'open' | undefined) {
    const shown = resurfacing
    resurfacing = null
    if (shown && outcome) plannerStore.resurfaceNote(shown.noteId, shown.date)
    shown?.resolve(outcome === 'done')
    if (shown && outcome === 'open') {
      selectedNoteId = shown.noteId
      notesTrashOpen = false
      view = 'notes'
    }
  }

  function askProjectPick(date: string, canAddToDay = false): Promise<ProjectPickOutcome> {
    projectPick?.resolve('cancelled')
    return new Promise((resolve) => {
      projectPick = { date, view, canAddToDay, resolve }
    })
  }

  function finishProjectPick(outcome: ProjectPickOutcome) {
    const pick = projectPick
    projectPick = null
    pick?.resolve(outcome)
  }

  function addProjectPickTaskToDay(date: string) {
    const plan = $plannerStore.plans.find((candidate) => candidate.date === date)
    if (!plan) return
    const href = navigationURL('pick-projects', date)
    if (plan.items.some((item) => item.html.includes(`href="${href}"`))) return
    const task = { ...createPlanItem('Pick projects'), html: `<a href="${href}">Pick projects</a>` }
    plannerStore.pastePlanItems(plan.id, [task], plan.items[0]?.id ?? null, 'before')
  }

  function askDayQuiz(title: string, steps: TemplateQuizStep[]): Promise<TemplateQuizAnswers | null> {
    dayQuiz?.resolve(null)
    return new Promise((resolve) => {
      dayQuiz = { title, steps, resolve }
    })
  }

  // Asks a new list's questions before generating it. Without questions the
  // list is ready right away; closing the quiz leaves it ungenerated.
  function ensureListForDate(listTemplateId: Id, date: string, onReady: (listId: Id) => void = () => {}) {
    const template = $plannerStore.listTemplates.find(({ id }) => id === listTemplateId)
    const exists = $plannerStore.lists.some((list) => list.listTemplateId === listTemplateId && list.date === date)
    const steps = template && !exists ? listTemplateQuizSteps(template, $plannerStore.templateQuestions) : []
    const generate = (quizAnswers: TemplateQuizAnswers | null) => {
      const listId = quizAnswers && plannerStore.ensureListForDate(listTemplateId, date, quizAnswers)
      if (listId) onReady(listId)
    }
    if (template && steps.length > 0) void askDayQuiz(template.name, steps).then(generate)
    else generate({})
  }

  function finishDayQuiz(answers: TemplateQuizAnswers | null) {
    const quiz = dayQuiz
    dayQuiz = null
    quiz?.resolve(answers)
  }

  async function generateSelectedDay() {
    if (!selectedTemplate) return
    await generateDayFromTemplate(selectedTemplate.id)
  }

  async function saveTauriExportFile(filename: string, content: string): Promise<string> {
    return invoke<string>('save_export_file', { filename, content })
  }

  async function download(filename: string, content: string, type: string) {
    exportStatus = ''
    exportStatusIsError = false
    exportSavedPath = ''

    if (isTauri()) {
      try {
        const savedPath = await saveTauriExportFile(filename, content)
        exportSavedPath = savedPath
      } catch (error) {
        exportStatusIsError = true
        exportStatus = error instanceof Error ? error.message : String(error)
      }
      return
    }

    const blob = new Blob([content], { type })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    exportStatus = `Download started for ${filename}`
  }

  async function revealSavedExport() {
    if (!exportSavedPath) return

    exportStatus = ''
    exportStatusIsError = false

    try {
      await invoke('reveal_path_in_file_manager', { path: exportSavedPath })
    } catch (error) {
      exportStatusIsError = true
      exportStatus = error instanceof Error ? error.message : String(error)
    }
  }

  async function exportFreezeReport() {
    freezeReportBusy = true
    freezeReportStatus = ''
    try {
      freezeReportStatus = await invoke<string>('save_freeze_diagnostics')
    } catch {
      freezeReportStatus = 'Could not export the freeze report. Try again after reopening Balance.'
    } finally {
      freezeReportBusy = false
    }
  }

  function downloadJSON() {
    if (isMobile) return

    void download(`balance-export-${todayISO()}.json`, exportJSON($plannerStore), 'application/json')
  }

  function downloadHTML() {
    void download(`balance-history-${todayISO()}.html`, exportHTML($plannerStore), 'text/html')
  }

  async function loadExportSettings(): Promise<ExportSettings | null> {
    if (!isTauri()) return null

    try {
      exportSettings = await invoke<ExportSettings>('get_export_settings')
      return exportSettings
    } catch (error) {
      exportSettingsStatusIsError = true
      exportSettingsStatus = error instanceof Error ? error.message : String(error)
      return null
    }
  }

  async function chooseExportDirectory() {
    if (!isTauri()) return

    exportSettingsStatus = ''
    exportSettingsStatusIsError = false
    exportSettingsBusy = true

    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: 'Choose export folder',
        defaultPath: exportSettings?.exportDirectory,
      })

      if (typeof selected === 'string') {
        exportSettings = await invoke<ExportSettings>('set_export_directory', { directory: selected })
        exportSettingsStatus = `Exports save to ${exportSettings.exportDirectory}`
      }
    } catch (error) {
      exportSettingsStatusIsError = true
      exportSettingsStatus = error instanceof Error ? error.message : String(error)
    } finally {
      exportSettingsBusy = false
    }
  }

  async function resetExportDirectory() {
    if (!isTauri()) return

    exportSettingsStatus = ''
    exportSettingsStatusIsError = false
    exportSettingsBusy = true

    try {
      exportSettings = await invoke<ExportSettings>('reset_export_directory')
      exportSettingsStatus = `Exports save to ${exportSettings.exportDirectory}`
    } catch (error) {
      exportSettingsStatusIsError = true
      exportSettingsStatus = error instanceof Error ? error.message : String(error)
    } finally {
      exportSettingsBusy = false
    }
  }

  // When you add/remove/change a shortcut here, also update the user-facing
  // reference in src/lib/KeyboardShortcutsModal.svelte (opened with `?`).
  const sidebarViewByCode: Partial<Record<string, View>> = {
    KeyX: 'next',
    KeyD: 'templates',
    KeyN: 'notes',
    KeyP: 'projects',
    KeyB: 'ideas',
    KeyV: 'metrics',
    KeyZ: 'situate',
    KeyS: 'settings',
  }

  // Alt+letter shortcuts that switch views, like the sidebar buttons.
  function handleSidebarShortcut(event: KeyboardEvent) {
    const sidebarView = sidebarViewByCode[event.code]
    if (sidebarView) {
      event.preventDefault()
      if (sidebarView === 'projects') {
        linkedProjectId = ''
        projectHistoryNavigationVisible = false
      }
      if (sidebarView === 'settings' && view === 'today') captureRenderedPlanSnapshot()
      switchViewFromShortcut(sidebarView)
      return true
    }

    // Alt+L is an intentionally unlisted alias for Alt+E.
    if (event.code === 'KeyE' || event.code === 'KeyL') {
      event.preventDefault()
      if (view === 'listTemplates' && selectedListTemplate) {
        if (!event.repeat) openTodaysList(selectedListTemplate)
      } else openLists()
      return true
    }

    if (event.code === 'KeyH') {
      event.preventDefault()
      openListHistory()
      return true
    }

    if (event.code === 'KeyT') {
      event.preventDefault()
      if (view === 'today') void revealTodayNextTask()
      else switchViewFromShortcut('today')
      return true
    }

    if (event.code === 'KeyG') {
      event.preventDefault()
      void openGoals()
      return true
    }

    return false
  }

  function handleGlobalKeydown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key === 'Escape') stopKeyboardScroll()
    if (document.querySelector('dialog[data-image-dialog][open]')) return
    if ($selectedImage && event.target === $selectedImage.editor && (event.key === 'Backspace' || event.key === 'Delete' || event.key === 'Escape' || event.key.startsWith('Arrow'))) return
    // The native store begins with a disposable bootstrap state. Do not let a
    // shortcut mutate it while SQLCipher is still opening the real database.
    if ($databaseLoadPending || $databaseLoadError) return

    // Reading a backup must not send editing shortcuts to the live workspace.
    if (recoveryPanelOpen && backupBrowserOpen) {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRecoveryPanel()
      }
      return
    }

    if (celebrationPreview) {
      if (event.key === 'Escape') {
        event.preventDefault()
        void finishCelebrationPreview(celebrationPreview.token)
      }
      return
    }

    if (mobileDrawerOpen && event.key === 'Escape') {
      event.preventDefault()
      closeMobileDrawer()
      return
    }

    const key = event.key.toLowerCase()
    const primaryModifier = event.metaKey || event.ctrlKey

    // `?` (Shift+/) — or any of Cmd/Ctrl/Alt + / — toggles the shortcuts reference.
    // Modifier combos work even inside inputs; plain `?` only when not typing so it
    // can still be typed into text fields.
    if (event.code === 'Slash') {
      const withModifier = event.altKey || primaryModifier
      const plainQuestionMark = event.shiftKey && !withModifier
      if (withModifier || (plainQuestionMark && !isFormFieldActive() && !isRichTextActive())) {
        event.preventDefault()
        shortcutsHelpOpen = !shortcutsHelpOpen
        return
      }
    }

    if (shortcutsHelpOpen) {
      if (event.key === 'Escape') {
        event.preventDefault()
        // Stopped so a sorter underneath doesn't also see it.
        event.stopPropagation()
        shortcutsHelpOpen = false
      }
      return
    }

    if (
      event.code === 'KeyK' &&
      event.altKey &&
      !primaryModifier &&
      !event.shiftKey
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleGoalRhythm()
      return
    }

    if (event.altKey && !primaryModifier && !event.shiftKey && event.code === 'KeyA') {
      event.preventDefault()
      if (!event.repeat) void openQuickAdd()
      return
    }

    if (quickAddOpen && quickAddCanEditLast && event.altKey && !primaryModifier && !event.shiftKey && event.code === 'KeyE') {
      event.preventDefault()
      if (!event.repeat) void editLastQuickAddedIdea()
      return
    }

    // The browser reads Balance's copied tasks here; Tauri delivers a paste event.
    if (!isTauri() && isQuickAddEditorActive() && primaryModifier && !event.altKey && !event.shiftKey && key === 'v') {
      event.preventDefault()
      void pasteIntoQuickAdd()
      return
    }

    // Quick add owns the keyboard while open; its editor handles Enter and Escape.
    if (quickAddOpen) return

    // The sort modal owns the keyboard while open (its own window listener),
    // apart from Add idea above, Search, which opens over it, and the
    // sidebar's view shortcuts, which leave it like the buttons do.
    if (ideaSortVisible) {
      const searchShortcut = (primaryModifier && !event.altKey && !event.shiftKey && key === 'k') ||
        (event.altKey && !primaryModifier && !event.shiftKey && event.code === 'KeyC')
      if (searchShortcut) {
        event.preventDefault()
        searchOpen = !searchOpen
      } else if (searchOpen) {
        // Stopped so the sorter, resumed as Search closes, doesn't also see it.
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          searchOpen = false
        }
      } else if (event.altKey && !primaryModifier && !event.shiftKey) {
        handleSidebarShortcut(event)
      }
      return
    }

    if (templateReview) {
      if (event.key === 'Enter' || event.key === 'ArrowRight') {
        event.preventDefault()
        templateReviewDecide(true)
      } else if (event.key === 'Backspace' || event.key === 'Delete' || event.key === 'ArrowLeft') {
        event.preventDefault()
        templateReviewDecide(false)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        cancelTemplateReview()
      }
      return
    }

    if (primaryModifier && !event.altKey && !event.shiftKey && key === 'k') {
      event.preventDefault()
      documentFindOpen = false
      searchOpen = !searchOpen
      return
    }

    if (event.altKey && !primaryModifier && !event.shiftKey && event.code === 'KeyC') {
      event.preventDefault()
      documentFindOpen = false
      searchOpen = !searchOpen
      return
    }

    if (primaryModifier && !event.altKey && !event.shiftKey && key === 'f') {
      event.preventDefault()
      searchOpen = false
      if (view === 'goals') {
        documentFindOpen = false
        goalSearchInput?.focus()
        return
      }
      if (view === 'projects' && projectsPanel) {
        documentFindOpen = false
        projectsPanel.focusSearch()
        return
      }
      documentFindOpen = true
      void tick().then(() => documentFindBar?.focus())
      return
    }

    if (documentFindOpen && !event.isComposing && !event.altKey && (
      (primaryModifier && key === 'g') || (!primaryModifier && event.key === 'F3')
    )) {
      event.preventDefault()
      event.stopPropagation()
      documentFindBar?.find(event.shiftKey)
      return
    }

    if (documentFindOpen && !event.isComposing && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      documentFindBar?.close()
      return
    }

    if (searchOpen) {
      if (event.key === 'Escape') {
        event.preventDefault()
        searchOpen = false
      }
      return
    }

    if (view === 'projectSort' && !documentFindOpen && !mobileDrawerOpen && !document.querySelector('[role="dialog"]') && sortPage?.handleKey(event)) return

    if (
      view === 'goals' &&
      primaryModifier &&
      !event.altKey &&
      !event.shiftKey &&
      event.code === 'KeyS'
    ) {
      event.preventDefault()
      if (!event.repeat) goalStatsOpen = true
      return
    }

    if (
      view === 'notes' &&
      primaryModifier &&
      !event.altKey &&
      !event.shiftKey &&
      event.code === 'KeyN'
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) notesPanel?.createNote()
      return
    }

    if (primaryModifier && !event.altKey && !event.isComposing && event.code === 'KeyG' && event.shiftKey) {
      event.preventDefault()
      if (!event.repeat) void generateSelectedDay()
      return
    }

    // Cmd/Ctrl-Shift and a template's letter generate an empty day with it.
    if (view === 'today' && !activePlan && !dayQuiz && !projectPickVisible && primaryModifier && event.shiftKey && !event.altKey && event.code.startsWith('Key')) {
      const index = dayTemplateShortcuts.indexOf(event.code.slice(3))
      if (templates[index]) {
        event.preventDefault()
        if (!event.repeat) generateEmptyDay(templates[index].id)
        return
      }
    }

    if (event.altKey && !primaryModifier && !event.shiftKey) {
      if (event.code === 'KeyI' && viewSupportsImax(view)) {
        event.preventDefault()
        if (!event.repeat) toggleViewMaximized(view)
        return
      }

      if (handleSidebarShortcut(event)) return
    }

    if (
      event.altKey &&
      !primaryModifier &&
      !event.shiftKey &&
      event.code === 'KeyF' &&
      !metricOverlay
    ) {
      const openedLink = listOverlayVisible && overlayListPanel
        ? overlayListPanel.openSelectedLink()
        : openLinkedDestinationForActiveTask()
      if (openedLink) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
    }

    // While the list overlay toast is open it owns the keyboard: route arrows and
    // Cmd-D to its own selection before any plan-level shortcut can fire (an
    // unscoped ArrowUp would otherwise jump focus to a plan row behind the toast).
    if (listOverlayVisible && overlayListPanel) {
      // Leave Escape to OverlayModal so it closes the topmost overlay instead of
      // the plan-level handler below swallowing it to clear a focused row.
      if (event.key === 'Escape') return

      if (!event.shiftKey && !event.altKey && !primaryModifier && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault()
        event.stopPropagation()
        overlayListPanel.moveSelection(event.key === 'ArrowUp' ? -1 : 1)
        return
      }

      // W/O move up and S/L move down, mirroring the arrow keys.
      if (
        !event.shiftKey &&
        !event.altKey &&
        !primaryModifier &&
        (key === 'w' || key === 'o' || key === 's' || key === 'l') &&
        !metricOverlay &&
        !isFormFieldActive() &&
        !isRichTextActive()
      ) {
        event.preventDefault()
        event.stopPropagation()
        overlayListPanel.moveSelection(key === 'w' || key === 'o' ? -1 : 1)
        return
      }

      if (primaryModifier && !event.altKey && !event.shiftKey && key === 'd' && overlayListPanel.hasSelection()) {
        event.preventDefault()
        event.stopPropagation()
        overlayListPanel.toggleSelectedDone()
        return
      }

      if (
        key === 'e' &&
        !event.shiftKey &&
        !event.altKey &&
        !primaryModifier &&
        !metricOverlay &&
        !isFormFieldActive() &&
        !isRichTextActive() &&
        overlayListPanel.hasSelection()
      ) {
        event.preventDefault()
        event.stopPropagation()
        overlayListPanel.editSelectedTemplateItem()
        return
      }
    }

    if (primaryModifier && event.shiftKey && key === 'p') {
      event.preventDefault()
      void openRecoveryPanel()
      return
    }

    if (
      activeItemSurface() &&
      primaryModifier &&
      event.shiftKey &&
      !event.altKey &&
      key === 'a' &&
      // A template row's question field belongs to its row, unlike other inputs.
      (!isFormFieldActive() || document.activeElement?.matches('.question-input'))
    ) {
      if (selectedItemIds.length > 0) {
        event.preventDefault()
        event.stopPropagation()
        selectAllItems()
        return
      }

      const itemId = activeFocusedItemId()
      if (!itemId) return
      event.preventDefault()
      event.stopPropagation()
      selectSingleItem(itemId)
      return
    }

    if (event.key === 'Escape' && recoveryPanelOpen) {
      event.preventDefault()
      closeRecoveryPanel()
      return
    }

    if (
      (selectedItemIds.length > 0 || ((event.altKey || primaryModifier) && focusedProbabilityItemId())) &&
      !listOverlayVisible &&
      (activeItemSurface() === 'day-template' || activeItemSurface() === 'list-template') &&
      !(event.altKey && primaryModifier) &&
      (event.code === 'BracketLeft' || event.code === 'BracketRight') &&
      // Day-template items with a time pill take the time shortcuts below instead.
      !timeItemsForIds(activeTimeTargetIds()).some(hasActiveTimeRange)
    ) {
      event.preventDefault()
      event.stopPropagation()
      adjustItemProbabilities(event.code === 'BracketLeft' ? -5 : 5)
      return
    }

    if (
      event.altKey &&
      !primaryModifier &&
      event.shiftKey &&
      event.code === 'KeyT'
    ) {
      const itemIds = activeTimeTargetIds()
      if (itemIds.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleItemTimes(itemIds)
      return
    }

    if (
      ((event.altKey && !primaryModifier) ||
        (primaryModifier && !event.altKey && event.shiftKey)) &&
      (event.code === 'BracketLeft' || event.code === 'BracketRight')
    ) {
      const itemIds = activeTimeTargetIds()
      if (itemIds.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      adjustItemTimes(
        itemIds,
        event.shiftKey ? 'both' : 'start',
        event.code === 'BracketLeft' ? -TIME_KEYBOARD_STEP_MINUTES : TIME_KEYBOARD_STEP_MINUTES,
      )
      return
    }

    if (
      primaryModifier &&
      !event.altKey &&
      !event.shiftKey &&
      (event.code === 'BracketLeft' || event.code === 'BracketRight')
    ) {
      const itemIds = activeTimeTargetIds()
      if (itemIds.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      adjustItemTimes(
        itemIds,
        'end',
        event.code === 'BracketLeft' ? -TIME_KEYBOARD_STEP_MINUTES : TIME_KEYBOARD_STEP_MINUTES,
      )
      return
    }

    // Let the task menu consume Escape even when its trigger is focused in a task row.
    if (event.key === 'Escape' && !document.querySelector('.mobile-task-menu') &&
      (selectedItemIds.length > 0 || (view === 'today' && activeFocusedItemId()))) {
      event.preventDefault()
      event.stopPropagation()
      releaseTextEditingFocus()
      clearItemSelection()
      return
    }

    if (isKeyboardScrollKey(event) && canKeyboardScroll()) {
      // Pages and widgets handle these keys in their own listeners, which run
      // after this capture listener. A listener added to the window now runs
      // last in this event's bubble phase, so scroll only if none claimed it.
      pendingKeyboardScrollEvent = event
      window.addEventListener('keydown', startKeyboardScrollIfUnclaimed, { once: true })
      return
    }

    if (
      selectedItemIds.length > 0 &&
      !event.altKey &&
      !primaryModifier &&
      !event.shiftKey &&
      event.code === 'KeyT'
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleItemTimes(selectedItemIds)
      return
    }

    if (
      selectedItemIds.length > 0 &&
      !event.altKey &&
      !primaryModifier &&
      (event.code === 'BracketLeft' || event.code === 'BracketRight')
    ) {
      event.preventDefault()
      event.stopPropagation()
      adjustItemTimes(
        selectedItemIds,
        event.shiftKey ? 'end' : 'start',
        event.code === 'BracketLeft' ? -TIME_KEYBOARD_STEP_MINUTES : TIME_KEYBOARD_STEP_MINUTES,
      )
      return
    }

    if (
      selectedItemIds.length > 0 &&
      !event.shiftKey &&
      !event.altKey &&
      !primaryModifier &&
      event.key === 'Enter' &&
      activeItemSurface() === 'plan'
    ) {
      event.preventDefault()
      event.stopPropagation()
      void addPlanItemAfterSelection()
      return
    }

    if (
      selectedItemIds.length > 0 &&
      !event.shiftKey &&
      !event.altKey &&
      !primaryModifier &&
      (event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight')
    ) {
      event.preventDefault()
      event.stopPropagation()
      focusSelectedItemBoundary(event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? 'start' : 'end')
      return
    }

    if (
      selectedItemIds.length > 0 &&
      event.shiftKey &&
      !event.altKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      event.preventDefault()
      event.stopPropagation()
      extendItemSelectionByKeyboard(event.key === 'ArrowUp' ? 'up' : 'down')
      return
    }

    if (selectedItemIds.length > 0 && (event.key === 'Backspace' || event.key === 'Delete')) {
      event.preventDefault()
      deleteSelectedItems()
      return
    }

    if (
      selectedItemIds.length > 0 &&
      event.key === 'Tab' &&
      !event.altKey &&
      !primaryModifier &&
      !isRichTextActive()
    ) {
      const rootIds = selectedRootIds()
      if (rootIds.length === 0) return
      event.preventDefault()
      indentSelectedItems(rootIds, event.shiftKey ? 'out' : 'in')
      return
    }

    if (
      selectedItemIds.length > 0 &&
      event.altKey &&
      !primaryModifier &&
      !event.shiftKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      const rootIds = selectedRootIds()
      if (rootIds.length === 0) return
      event.preventDefault()
      void moveSelectedItems(rootIds, event.key === 'ArrowUp' ? 'up' : 'down')
      return
    }

    if (
      (view === 'today' || view === 'templates' || view === 'lists' || view === 'listTemplates' || view === 'metrics') &&
      event.altKey &&
      !primaryModifier &&
      !event.shiftKey
    ) {
      if (event.code === 'KeyQ') {
        event.preventDefault()
        if (view === 'templates') void selectAdjacentDayTemplate(-1)
        else if (view === 'listTemplates') void selectAdjacentListTemplate(-1)
        else if (view === 'metrics') void selectAdjacentMetric(-1)
        else if (view === 'today') shiftActivePlanDate(-1)
        else if (view === 'lists') shiftActivePlanDate(-1)
        return
      }

      if (event.code === 'KeyW') {
        event.preventDefault()
        if (view === 'templates') void selectAdjacentDayTemplate(1)
        else if (view === 'listTemplates') void selectAdjacentListTemplate(1)
        else if (view === 'metrics') void selectAdjacentMetric(1)
        else if (view === 'today') shiftActivePlanDate(1)
        else if (view === 'lists') shiftActivePlanDate(1)
        return
      }
    }

    // The native macOS Edit menu owns Paste and Match Style in the desktop app.
    // Keep the canonical shortcut usable in browser-only development too. Use
    // `code` because Option changes `key` from "v" to a macOS symbol.
    if (
      !isTauri() &&
      event.code === 'KeyV' &&
      isRichTextActive() &&
      primaryModifier &&
      event.shiftKey &&
      event.altKey
    ) {
      event.preventDefault()
      event.stopPropagation()
      void pasteSystemClipboardAsPlainText()
      return
    }

    if (!primaryModifier || event.altKey) return

    if (canPasteIdeas() && key === 'v' && !event.shiftKey) {
      if (isTauri() && isRichTextActive()) return
      event.preventDefault()
      void pasteIdeasSystemClipboard()
      return
    }

    if (activeItemSurface() === 'plan' && activeTasks && key === 'd' && !event.shiftKey && selectedItemIds.length > 0) {
      event.preventDefault()
      toggleSelectedPlanItemsDone(activeTasks.id)
      return
    }

    if (activeItemSurface() === 'plan' && activeTasks && key === 'r' && !event.shiftKey) {
      // Always claim Cmd+R on Today so it never reloads the window mid-edit.
      event.preventDefault()
      if (!event.repeat) void togglePlanItemChildrenFromKeyboard(activeTasks.items)
      return
    }

    if (activeItemSurface() && !hasActiveRichTextSelection() && !isFormFieldActive()) {
      if ((key === 'c' || key === 'x') && !event.shiftKey && selectedItemIds.length > 0) {
        event.preventDefault()
        if (key === 'x') void cutSelectedItems()
        else copySelectedItems()
        return
      }

      if (key === 'v' && !event.shiftKey) {
        // Let the installed WebView deliver its actual clipboard representations
        // to the editor. Whole-item paste is handled from that paste event below.
        if (isTauri() && isRichTextActive()) return
        event.preventDefault()
        if (activeItemSurface() === 'plan') void pasteSystemClipboard()
        else void pasteTemplateSystemClipboard()
        return
      }

      if (key === 'a' && !event.shiftKey && !isRichTextActive()) {
        event.preventDefault()
        selectAllItems()
        return
      }
    }

    if (view === 'next' && key === 'd' && !event.shiftKey) {
      event.preventDefault()
      if (currentDayPlan && nextTask && !event.repeat) {
        plannerStore.patchPlanItem(currentDayPlan.id, nextTask.item.id, { done: true })
      }
      return
    }

    if (key === 'd' && !event.shiftKey) {
      const itemId = activeItemSurface() === 'plan' ? activeFocusedItemId() : null
      const plan = itemId ? planContainingItem(itemId) : undefined
      const item = itemId && plan ? findPlanItem(plan.items, itemId) : null
      if (!plan || !item) return

      event.preventDefault()
      const done = !item.done
      taskActions(plan.id).patchPlanItem(plan.id, item.id, { done })
      if (done) void focusTaskBelow(plan.id, [item.id])
      return
    }

    if (key === 'z' || (event.shiftKey && key === 'c')) {
      // Typing that never reached the history (drafts like New project,
      // fields saved on blur) would make global undo jump to an unrelated
      // change. Let the browser undo and redo it in the field instead.
      if (isTypingUnrecorded()) return
      // Situate rules live outside the planner history, so their text
      // fields keep the browser's own undo.
      if (isNativeUndoField()) return
    }

    if (key === 'z' && !event.shiftKey) {
      event.preventDefault()
      void undoAndOpenDestination()
      return
    }

    if (event.shiftKey && (key === 'z' || key === 'c')) {
      event.preventDefault()
      void redoAndOpenDestination()
    }
  }

  // Copies every goal, active then archived, as a bulleted note list. Rich HTML
  // makes real bullets when pasted into a note; plain text keeps "- " markers.
  async function copyGoalsAsNote() {
    const ordered = [
      ...displayedGoals.filter((goal) => isGoalActiveOnDate(goal, currentDay)),
      ...displayedGoals.filter((goal) => !isGoalActiveOnDate(goal, currentDay)),
    ]
    const blocks = goalNoteListBlocks(ordered, goalCompletions, currentDay)
    const plainText = noteClipboardPlainText(blocks)
    const html = noteClipboardHTML(blocks)
    try {
      if (isTauri()) {
        await invoke('write_note_clipboard', { plainText, html: `<meta charset='utf-8'>${html}` })
          .catch(() => writeRichClipboard(plainText, html))
      } else await writeRichClipboard(plainText, html)
      goalsCopyState = 'copied'
    } catch {
      goalsCopyState = 'failed'
    }
    clearTimeout(goalsCopyResetTimer)
    goalsCopyResetTimer = setTimeout(() => { goalsCopyState = 'idle' }, 1500)
  }

  async function writeRichClipboard(plainText: string, html: string) {
    if (typeof ClipboardItem === 'undefined') return navigator.clipboard.writeText(plainText)
    await navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob([plainText], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    })]).catch(() => navigator.clipboard.writeText(plainText))
  }

  function goalDueLabel(days: number) {
    if (days < 0) return `Overdue by ${-days} day${days === -1 ? '' : 's'}`
    if (days === 0) return 'Due today'
    return `Due in ${days} day${days === 1 ? '' : 's'}`
  }

  function startKeyboardScrollIfUnclaimed(event: KeyboardEvent) {
    if (event !== pendingKeyboardScrollEvent) return
    pendingKeyboardScrollEvent = null
    if (event.defaultPrevented || !canKeyboardScroll()) return
    event.preventDefault()
    if (event.repeat) return
    heldScrollKeys.add(event.code)
    if (keyboardScrollFrame !== null) return
    keyboardScrollPosition = currentWorkspaceScrollTop()
    keyboardScrollStartTime = performance.now()
    keyboardScrollTime = keyboardScrollStartTime
    keyboardScrollFrame = requestAnimationFrame(advanceKeyboardScroll)
  }

  // Captured before the field's own input handler, so typing that saves on
  // each keystroke (Today's tasks) moves the count past this mark. Adding a
  // draft also moves it, so Cmd+Z right after Enter undoes the add.
  let lastTyping: { field: EventTarget | null; historyChanges: number } | null = null

  function noteTyping(event: Event) {
    lastTyping = { field: event.target, historyChanges: recordedHistoryChangeCount() }
  }

  function isTypingUnrecorded() {
    return !!lastTyping && lastTyping.field === document.activeElement &&
      lastTyping.historyChanges === recordedHistoryChangeCount()
  }

  function isNativeUndoField() {
    const active = document.activeElement
    return (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && !!active.closest('[data-native-undo]')
  }

  function handleGlobalKeyup(event: KeyboardEvent) {
    heldScrollKeys.delete(event.code)
    if (heldScrollKeys.size === 0) stopKeyboardScroll()
    if (
      event.key === 'Alt' ||
      (event.key === 'ArrowUp' && planKeyboardMoveSession?.direction === 'up') ||
      (event.key === 'ArrowDown' && planKeyboardMoveSession?.direction === 'down')
    ) {
      planKeyboardMoveSession = null
    }
  }

  function dispatchMacosAltShortcut(shortcut: MacosAltShortcut) {
    const key = shortcut.code.startsWith('Key')
      ? shortcut.code.slice(3)
      : shortcut.code === 'Slash'
        ? '/'
        : shortcut.code === 'BracketLeft'
          ? '['
          : shortcut.code === 'BracketRight'
            ? ']'
            : shortcut.code
    const target = document.activeElement ?? window
    target.dispatchEvent(new KeyboardEvent('keydown', {
      altKey: true,
      shiftKey: shortcut.shiftKey,
      bubbles: true,
      cancelable: true,
      code: shortcut.code,
      key,
      repeat: shortcut.repeat,
    }))
  }

  function findPlanItemParent(items: PlanItem[], itemId: Id, parent: PlanItem | null = null): PlanItem | null | undefined {
    for (const item of items) {
      if (item.id === itemId) return parent
      const found = findPlanItemParent(item.children, itemId, item)
      if (found !== undefined) return found
    }

    return undefined
  }

  // Hides or shows the subtasks of the focused (or selected) task. On a task
  // without subtasks it acts on the parent, so Cmd+R from inside a group folds
  // that group away and leaves the cursor on its parent. With several tasks
  // selected it acts on each selected task that has subtasks, hiding them all
  // unless every one is already hidden.
  async function togglePlanItemChildrenFromKeyboard(items: PlanItem[]) {
    if (selectedItemIds.length > 1) {
      const parents = selectedItemIds
        .map((id) => findPlanItem(items, id))
        .filter((item): item is PlanItem => Boolean(item?.children.length))
      const collapse = parents.some((parent) => !$collapsedPlanItemIds.has(parent.id))
      for (const parent of parents) setPlanItemCollapsed(parent.id, collapse)
      return
    }

    const focused = document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>('[data-plan-text-focus-target-id]')?.dataset.planTextFocusTargetId
      : undefined
    const itemId = focused ?? (selectedItemIds.length === 1 ? selectedItemIds[0] : undefined)
    if (!itemId) return

    const item = findPlanItem(items, itemId)
    const target = item?.children.length ? item : findPlanItemParent(items, itemId)
    if (!target) return

    const collapse = !$collapsedPlanItemIds.has(target.id)
    setPlanItemCollapsed(target.id, collapse)
    if (collapse && target.id !== itemId) {
      if (selectedItemIds.length > 0) selectedItemIds = []
      await tick()
      focusItemTextInput(target.id)
    }
  }

  function findPlanItem(items: PlanItem[], itemId: string): PlanItem | null {
    for (const item of items) {
      if (item.id === itemId) return item
      const child = findPlanItem(item.children, itemId)
      if (child) return child
    }

    return null
  }

  function collectSelectedTimeItems<T extends { id: Id; children: T[] }>(items: T[], selectedIds: Set<Id>): T[] {
    return items.flatMap((item) => [
      ...(selectedIds.has(item.id) ? [item] : []),
      ...collectSelectedTimeItems(item.children, selectedIds),
    ])
  }

  function timeItemsForIds(itemIds: Id[]): Array<PlanItem | TemplateItem> {
    const surface = activeItemSurface()
    const selectedIds = new Set(itemIds)

    if (surface === 'plan') return collectSelectedTimeItems(activeTasks?.items ?? [], selectedIds)
    if (surface === 'day-template') return collectSelectedTimeItems(selectedTemplate?.items ?? [], selectedIds)

    return []
  }

  // Resolves each selected item to itself if it has a time, otherwise to its
  // nearest timed ancestor, so time shortcuts on an untimed subtask move its parent.
  function collectTimedTargetItems<T extends PlanItem | TemplateItem>(
    items: T[],
    selectedIds: Set<Id>,
    nearestTimedAncestor: T | null = null,
    targets = new Set<T>(),
  ): Set<T> {
    for (const item of items) {
      const timedTarget = hasActiveTimeRange(item) ? item : nearestTimedAncestor
      if (selectedIds.has(item.id) && timedTarget) targets.add(timedTarget)
      collectTimedTargetItems(item.children as T[], selectedIds, timedTarget, targets)
    }
    return targets
  }

  function timedTargetItemsForIds(itemIds: Id[]): Array<PlanItem | TemplateItem> {
    const surface = activeItemSurface()
    const selectedIds = new Set(itemIds)

    if (surface === 'plan') return [...collectTimedTargetItems(activeTasks?.items ?? [], selectedIds)]
    if (surface === 'day-template') return [...collectTimedTargetItems(selectedTemplate?.items ?? [], selectedIds)]

    return []
  }

  function activeTimeTargetIds(): Id[] {
    const surface = activeItemSurface()
    if (surface !== 'plan' && surface !== 'day-template') return []
    if (selectedItemIds.length > 0) return selectedItemIds

    const focusedItemId = activeFocusedItemId()
    return focusedItemId ? [focusedItemId] : []
  }

  function patchSelectedTimeItem(
    itemId: Id,
    patch: Pick<Partial<PlanItem>, 'startMinutes' | 'endMinutes' | 'timeHidden'>,
    mergeKey?: string,
  ) {
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    if (!containerId) return

    const options = mergeKey
      ? { mergeKey, mergeWindowMs: TIME_KEYBOARD_MERGE_WINDOW_MS }
      : undefined

    if (surface === 'plan') taskActions(containerId).patchPlanItem(containerId, itemId, patch, options)
    else if (surface === 'day-template') plannerStore.patchTemplateItem(containerId, itemId, patch, options)
  }

  function toggleItemTimes(itemIds: Id[]) {
    const surface = activeItemSurface()
    const items = timeItemsForIds(itemIds)
    if ((surface !== 'plan' && surface !== 'day-template') || items.length === 0) return

    const removeTimes = items.every(hasActiveTimeRange)

    for (const item of items) {
      if (removeTimes) {
        patchSelectedTimeItem(item.id, { startMinutes: null, endMinutes: null, timeHidden: null })
      } else if (!hasActiveTimeRange(item)) {
        const range = surface === 'plan'
          ? defaultPlanItemTimeRange(activeTasks?.items ?? [], item.id, activeTasks?.date)
          : defaultTemplateItemTimeRange(selectedTemplate?.items ?? [], item.id)
        patchSelectedTimeItem(item.id, { ...range, timeHidden: null })
      }
    }
  }

  function focusedProbabilityItemId(): Id | null {
    const active = document.activeElement
    return active instanceof HTMLElement && active.matches('[data-template-option-text-input], [data-list-template-text-input]')
      ? activeFocusedItemId()
      : null
  }

  function adjustItemProbabilities(delta: number) {
    const focusedId = focusedProbabilityItemId()
    const itemIds = selectedItemIds.length > 0 ? selectedItemIds : focusedId ? [focusedId] : []
    const focusedOptionId = selectedItemIds.length === 0 && document.activeElement instanceof HTMLElement
      ? document.activeElement.dataset.templateOptionTextInputId
      : undefined
    if (activeItemSurface() === 'day-template' && selectedTemplate) {
      for (const item of collectSelectedTimeItems(selectedTemplate.items, new Set(itemIds))) {
        const option = focusedOptionId ? item.options.find((option) => option.id === focusedOptionId) : item.options[0]
        if (!option) continue
        const probability = Math.max(0, Math.min(100, option.probability + delta))
        if (probability !== option.probability) {
          plannerStore.patchTemplateOption(selectedTemplate.id, item.id, option.id, { probability })
        }
      }
    } else if (activeItemSurface() === 'list-template' && selectedListTemplate) {
      for (const itemId of itemIds) {
        const item = findListTemplateItem(selectedListTemplate.items, (item) => item.id === itemId)
        if (!item) continue
        const probability = Math.max(MIN_LIST_ITEM_PROBABILITY, Math.min(100, item.probability + delta))
        if (probability !== item.probability) {
          plannerStore.patchListTemplateItem(selectedListTemplate.id, item.id, { probability })
        }
      }
    }
  }

  function adjustItemTimes(itemIds: Id[], endpoint: 'start' | 'end' | 'both', delta: number) {
    const surface = activeItemSurface()
    if (surface !== 'plan' && surface !== 'day-template') return

    const timedItems = timedTargetItemsForIds(itemIds).filter(
      (item): item is (PlanItem | TemplateItem) & { startMinutes: number; endMinutes: number } =>
        hasActiveTimeRange(item),
    )
    if (timedItems.length === 0) return

    const adjustedDelta = endpoint === 'both'
      ? Math.max(
          -Math.min(...timedItems.map((item) => item.startMinutes)),
          Math.min(delta, MAX_TIMELINE_MINUTES - Math.max(...timedItems.map((item) => item.endMinutes))),
        )
      : delta

    for (const item of timedItems) {
      const startMinutes = endpoint === 'both'
        ? item.startMinutes + adjustedDelta
        : endpoint === 'start'
          ? Math.max(0, Math.min(item.startMinutes + delta, item.endMinutes - TIME_KEYBOARD_STEP_MINUTES))
          : item.startMinutes
      const endMinutes = endpoint === 'both'
        ? item.endMinutes + adjustedDelta
        : endpoint === 'end'
          ? Math.min(MAX_TIMELINE_MINUTES, Math.max(item.endMinutes + delta, item.startMinutes + TIME_KEYBOARD_STEP_MINUTES))
          : item.endMinutes

      if (startMinutes === item.startMinutes && endMinutes === item.endMinutes) continue

      patchSelectedTimeItem(
        item.id,
        { startMinutes, endMinutes },
        `${surface}-item-time-keyboard:${activeItemContainerId()}:${item.id}:${endpoint}`,
      )
    }
  }

  function planContainingItem(itemId: Id): TaskContainer | undefined {
    return activeTasks && findPlanItem(activeTasks.items, itemId) ? activeTasks : undefined
  }

  // A project's tasks take the same actions as a day's.
  function taskActions(containerId: Id) {
    return $plannerStore.projects.some((project) => project.id === containerId) ? plannerStore.projectTasks : plannerStore
  }

  function taskContainer(containerId: Id): TaskContainer | undefined {
    const project = $plannerStore.projects.find((candidate) => candidate.id === containerId)
    return project
      ? { id: project.id, date: '', items: [projectRootTask(project)] }
      : $plannerStore.plans.find((plan) => plan.id === containerId)
  }

  function activeItemSurface(): ItemSurface | null {
    if (openProject) return 'plan'
    if (view === 'today' && activePlan) return 'plan'
    if (view === 'templates' && selectedTemplate) return 'day-template'
    if (view === 'listTemplates' && selectedListTemplate) return 'list-template'
    return null
  }

  function activeItemContainerId(): Id | null {
    const surface = activeItemSurface()
    if (surface === 'plan') return activeTasks?.id ?? null
    if (surface === 'day-template') return selectedTemplate?.id ?? null
    if (surface === 'list-template') return selectedListTemplate?.id ?? null
    return null
  }

  function activeItemTree(): TreeNode[] {
    const surface = activeItemSurface()
    if (surface === 'plan') return (activeTasks?.items ?? []) as TreeNode[]
    if (surface === 'day-template') return (selectedTemplate?.items ?? []) as TreeNode[]
    if (surface === 'list-template') return (selectedListTemplate?.items ?? []) as TreeNode[]
    return []
  }

  function activeItemContextKey() {
    return activeItemContext
  }

  async function switchItemContext(nextContext: string) {
    const previousContext = itemStateContext
    // Retained editors remain connected, so their image action's destroy hook
    // no longer clears the floating image toolbar when we leave the page.
    if ($selectedImage?.editor.closest('.retained-day, .recent-page')) {
      $selectedImage.image.removeAttribute('data-image-selected')
      selectedImage.set(null)
    }
    if (previousContext) {
      if (selectedItemContext === previousContext && selectedItemIds.length > 0) {
        itemSelectionsByContext[previousContext] = {
          selectedItemIds: [...selectedItemIds],
          selectionAnchorId,
          selectionFocusId,
        }
        delete itemCaretsByContext[previousContext]
      } else {
        delete itemSelectionsByContext[previousContext]
      }
    }

    itemStateContext = nextContext
    const restoreNonce = ++itemContextRestoreNonce
    const savedSelection = nextContext ? itemSelectionsByContext[nextContext] : undefined
    const validItemIds = new Set(savedSelection ? flattenItemIds(activeItemTree()) : [])
    const restoredItemIds = savedSelection?.selectedItemIds.filter((itemId) => validItemIds.has(itemId)) ?? []

    if (nextContext && restoredItemIds.length > 0) {
      selectedItemIds = restoredItemIds
      selectedItemContext = nextContext
      selectionAnchorId = savedSelection && validItemIds.has(savedSelection.selectionAnchorId ?? '')
        ? savedSelection.selectionAnchorId
        : restoredItemIds[0]
      selectionFocusId = savedSelection && validItemIds.has(savedSelection.selectionFocusId ?? '')
        ? savedSelection.selectionFocusId
        : restoredItemIds.at(-1) ?? null
      return
    }

    if (selectedItemIds.length) selectedItemIds = []
    selectedItemContext = ''
    selectionAnchorId = null
    selectionFocusId = null
    selectingItems = false

    const savedCaret = nextContext ? itemCaretsByContext[nextContext] : undefined
    if (!savedCaret) return

    await tick()
    if (restoreNonce !== itemContextRestoreNonce || activeItemContext !== nextContext) return

    const editor = workspaceEl?.querySelector<HTMLDivElement>(
      `[data-rich-text-input-id="${CSS.escape(savedCaret.inputId)}"]`,
    )
    if (!editor || !editorMatchesActiveItemSurface(editor)) {
      delete itemCaretsByContext[nextContext]
      return
    }

    // The page's own scroll position was just restored, so the caret goes back
    // without scrolling, even when it is off screen.
    editor.focus({ preventScroll: true })
    const range = document.createRange()
    const start = domPositionForTextOffset(editor, savedCaret.start)
    const end = domPositionForTextOffset(editor, savedCaret.end)
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  function rememberActiveItemCaret() {
    validateCompletionUndoCaret()
    if (!itemStateContext || itemStateContext !== activeItemContext || selectedItemIds.length > 0) return

    const active = document.activeElement
    const editor = active instanceof HTMLElement
      ? active.closest<HTMLDivElement>('[data-rich-text-input]')
      : null
    const selection = document.getSelection()
    if (!editor || !editorMatchesActiveItemSurface(editor) || !selection || selection.rangeCount === 0) return

    const range = selection.getRangeAt(0)
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return

    const inputId = editor.dataset.richTextInputId
    if (!inputId) return

    itemCaretsByContext[itemStateContext] = {
      inputId,
      start: textOffsetForRangeBoundary(editor, range.startContainer, range.startOffset),
      end: textOffsetForRangeBoundary(editor, range.endContainer, range.endOffset),
    }
    delete itemSelectionsByContext[itemStateContext]
    scheduleTodayItemPositionPersist()
  }

  function editorMatchesActiveItemSurface(editor: HTMLElement) {
    const kind = editor.dataset.richTextKind
    const surface = activeItemSurface()
    return (
      (surface === 'plan' && kind === 'plan') ||
      (surface === 'day-template' && kind === 'template-option') ||
      (surface === 'list-template' && kind === 'list-template-item')
    )
  }

  function textOffsetForRangeBoundary(editor: HTMLElement, boundaryNode: Node, boundaryOffset: number) {
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.setEnd(boundaryNode, boundaryOffset)
    return range.toString().length
  }

  function domPositionForTextOffset(editor: HTMLElement, offset: number) {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
    let remaining = offset
    let node = walker.nextNode()

    while (node) {
      const length = node.textContent?.length ?? 0
      if (remaining <= length) return { node, offset: remaining }
      remaining -= length
      node = walker.nextNode()
    }

    return { node: editor as Node, offset: editor.childNodes.length }
  }

  function itemRowSelector() {
    const surface = activeItemSurface()
    if (surface === 'plan') return '[data-plan-item-id]'
    if (surface === 'day-template') return '[data-template-item-id]'
    return '[data-list-template-item-id]'
  }

  function rowItemId(row: HTMLElement): Id | null {
    const surface = activeItemSurface()
    if (surface === 'plan') return row.dataset.planItemId ?? null
    if (surface === 'day-template') return row.dataset.templateItemId ?? null
    return row.dataset.listTemplateItemId ?? null
  }

  function flattenItemIds(items: TreeNode[]): Id[] {
    return items.flatMap((item) => [item.id, ...flattenItemIds(item.children)])
  }

  function activeFocusedItemId(): Id | null {
    const active = document.activeElement
    const row = active instanceof Element ? active.closest<HTMLElement>(itemRowSelector()) : null
    return row ? rowItemId(row) : null
  }

  function beginItemSelection(itemId: Id, event: PointerEvent) {
    if (event.button !== 0 || !activeItemSurface()) return
    event.preventDefault()
    event.stopPropagation()
    selectingItems = true
    selectedItemContext = activeItemContextKey()
    releaseTextEditingFocus()

    if (event.shiftKey && extendSelectionTo(itemId)) return
    if (event.shiftKey && selectionAnchorId) {
      selectItemRange(selectionAnchorId, itemId, event.metaKey || event.ctrlKey)
      return
    }

    selectionAnchorId = itemId
    if (event.metaKey || event.ctrlKey) {
      selectedItemIds = selectedItemIds.includes(itemId)
        ? selectedItemIds.filter((selectedId) => selectedId !== itemId)
        : [...selectedItemIds, itemId]
      selectionFocusId = itemId
      return
    }
    selectSingleItem(itemId)
  }

  function selectSingleItem(itemId: Id) {
    if (!activeItemSurface()) return
    selectedItemContext = activeItemContextKey()
    selectionAnchorId = itemId
    selectionFocusId = itemId
    selectedItemIds = [itemId]
    releaseTextEditingFocus()
  }

  function startMobileItemSelection(itemId: Id) {
    selectSingleItem(itemId)
  }

  function toggleMobileItemSelection(itemId: Id) {
    if (!activeItemSurface()) return

    const nextIds = selectedItemIds.includes(itemId)
      ? selectedItemIds.filter((selectedId) => selectedId !== itemId)
      : [...selectedItemIds, itemId]

    if (nextIds.length === 0) {
      clearItemSelection()
      return
    }

    selectedItemIds = nextIds
    selectedItemContext = activeItemContextKey()
    selectionAnchorId = nextIds[0]
    selectionFocusId = itemId
    releaseTextEditingFocus()
  }

  function selectItemRange(fromId: Id, toId: Id, additive: boolean) {
    const itemIds = flattenItemIds(activeItemTree())
    const fromIndex = itemIds.indexOf(fromId)
    const toIndex = itemIds.indexOf(toId)
    if (fromIndex === -1 || toIndex === -1) return
    const [start, end] = fromIndex < toIndex ? [fromIndex, toIndex] : [toIndex, fromIndex]
    const rangeIds = itemIds.slice(start, end + 1)
    selectedItemIds = additive ? [...new Set([...selectedItemIds, ...rangeIds])] : rangeIds
    selectedItemContext = activeItemContextKey()
    selectionFocusId = toId
    releaseTextEditingFocus()
  }

  // Shift-click with items already selected adds every item between the
  // nearest selected item and the clicked one, keeping the rest selected.
  function extendSelectionTo(itemId: Id) {
    if (selectedItemIds.length === 0 || selectedItemContext !== activeItemContextKey()) return false
    const itemIds = flattenItemIds(activeItemTree())
    const targetIndex = itemIds.indexOf(itemId)
    const selectedIndexes = selectedItemIds.map((id) => itemIds.indexOf(id)).filter((index) => index !== -1)
    if (targetIndex === -1 || selectedIndexes.length === 0) return false
    const nearestIndex = selectedIndexes.reduce((nearest, index) =>
      Math.abs(index - targetIndex) < Math.abs(nearest - targetIndex) ? index : nearest)
    const [start, end] = nearestIndex < targetIndex ? [nearestIndex, targetIndex] : [targetIndex, nearestIndex]
    selectedItemIds = [...new Set([...selectedItemIds, ...itemIds.slice(start, end + 1)])]
    selectionFocusId = itemId
    releaseTextEditingFocus()
    return true
  }

  function extendItemSelection(itemId: Id) {
    if (usesMobileLayout() || !selectingItems || !selectionAnchorId) return
    selectItemRange(selectionAnchorId, itemId, false)
  }

  function itemIdAtPoint(clientX: number, clientY: number): Id | null {
    const rows = Array.from(document.querySelectorAll<HTMLElement>(itemRowSelector()))
    const row = rows.find((candidate) => {
      const rect = candidate.getBoundingClientRect()
      return clientY >= rect.top && clientY <= rect.bottom && clientX >= rect.left && clientX <= rect.right
    })
    return row ? rowItemId(row) : null
  }

  function handleSelectionPointerMove(event: PointerEvent) {
    if (
      maximizeClickHandoff
      && Math.hypot(
        event.clientX - maximizeClickHandoff.pointerX,
        event.clientY - maximizeClickHandoff.pointerY,
      ) > 2
    ) {
      maximizeClickHandoff = null
    }
    moveMobileDrawerGesture(event)
    if (usesMobileLayout()) {
      itemTextDragOrigin = null
      return
    }

    if (!selectingItems && itemTextDragOrigin && (event.buttons & 1) === 1 && pointerLeftElement(event, itemTextDragOrigin.input)) {
      event.preventDefault()
      selectingItems = true
      selectedItemContext = activeItemContextKey()
      selectionAnchorId = itemTextDragOrigin.itemId
      selectionFocusId = itemTextDragOrigin.itemId
      selectedItemIds = [itemTextDragOrigin.itemId]
      releaseTextEditingFocus()
    }
    if (!selectingItems) return
    const itemId = itemIdAtPoint(event.clientX, event.clientY)
    if (itemId) extendItemSelection(itemId)
  }

  function endItemSelection(event?: PointerEvent) {
    endMobileDrawerGesture(event)
    if (selectingItems && selectedItemIds.length > 0) preserveSelectionFocusUntil = Date.now() + 250
    selectingItems = false
    itemTextDragOrigin = null
  }

  function handleGlobalPointerDown(event: PointerEvent) {
    stopKeyboardScroll()
    const pointerTarget = event.target instanceof Element ? event.target : null
    if (
      completionUndoCaret &&
      !pointerTarget?.closest('[data-completion-undo-trigger]') &&
      !completionUndoCaret.target.contains(pointerTarget)
    ) completionUndoCaret = null

    beginMobileDrawerGesture(event)
    if (event.button !== 0 || !activeItemSurface()) {
      itemTextDragOrigin = null
      return
    }

    const target = event.target instanceof Element ? event.target : null
    const input = target?.closest<HTMLElement>('[data-rich-text-input]')

    // The short focus guard created after a whole-item pointer selection is only
    // meant to suppress focus from that same gesture. A new pointer-down in an
    // editor is an intentional target change and must be allowed to focus before
    // copy/paste resolves its insertion point.
    if (input) preserveSelectionFocusUntil = 0

    if (usesMobileLayout()) {
      itemTextDragOrigin = null
      return
    }

    const row = input?.closest<HTMLElement>(itemRowSelector())
    const itemId = row ? rowItemId(row) : null

    if (event.shiftKey && input && itemId) {
      if (extendSelectionTo(itemId)) {
        event.preventDefault()
        event.stopPropagation()
        itemTextDragOrigin = null
        return
      }
      const focusedItemId = activeFocusedItemId()

      if (focusedItemId && focusedItemId !== itemId) {
        event.preventDefault()
        event.stopPropagation()
        selectionAnchorId = focusedItemId
        selectItemRange(focusedItemId, itemId, false)
        itemTextDragOrigin = null
        return
      }
    }

    itemTextDragOrigin = input && itemId ? { itemId, input } : null
  }

  function handleGlobalFocusIn(event: FocusEvent) {
    stopKeyboardScroll()
    const target = event.target instanceof Element ? event.target : null
    if (
      completionUndoCaret &&
      target !== completionUndoCaret.target &&
      !target?.closest('[data-completion-undo-trigger]')
    ) completionUndoCaret = null
    if (!target?.closest('input, textarea, [contenteditable="true"]')) return

    const probabilityRow = target.closest('[data-item-probability-control]')?.closest<HTMLElement>(itemRowSelector())
    const probabilityItemId = probabilityRow ? rowItemId(probabilityRow) : null
    if (probabilityItemId && selectedItemIds.includes(probabilityItemId)) return

    const checkboxRow = target.closest('input.check[type="checkbox"]')?.closest<HTMLElement>('[data-plan-item-id]')
    if (checkboxRow?.dataset.planItemId && selectedItemIds.includes(checkboxRow.dataset.planItemId)) return

    if (selectedItemIds.length > 0 && (selectingItems || Date.now() < preserveSelectionFocusUntil)) {
      releaseTextEditingFocus()
      return
    }

    clearItemSelection()
  }

  function selectItemWithAdjacent(itemId: Id, direction: MoveDirection) {
    const itemIds = flattenItemIds(activeItemTree())
    const index = itemIds.indexOf(itemId)
    if (index === -1) return
    const targetIndex = direction === 'up' ? Math.max(0, index - 1) : Math.min(itemIds.length - 1, index + 1)
    if (targetIndex === index) return
    selectionAnchorId = itemId
    const targetId = itemIds[targetIndex]
    selectItemRange(itemId, targetId, false)
    scrollItemTextInputIntoView(targetId)
  }

  function extendItemSelectionByKeyboard(direction: MoveDirection) {
    const itemIds = flattenItemIds(activeItemTree())
    const anchorId = selectionAnchorId ?? selectedItemIds[0]
    const focusId = selectionFocusId ?? selectedItemIds.at(-1)
    const focusIndex = focusId ? itemIds.indexOf(focusId) : -1
    if (!anchorId || focusIndex === -1) return
    const targetIndex = direction === 'up' ? Math.max(0, focusIndex - 1) : Math.min(itemIds.length - 1, focusIndex + 1)
    const targetId = itemIds[targetIndex]
    if (targetId === anchorId) {
      clearItemSelection()
      focusItemTextInput(anchorId)
      return
    }
    selectItemRange(anchorId, targetId, false)
    scrollItemTextInputIntoView(targetId)
  }

  function selectAllItems() {
    selectedItemIds = flattenItemIds(activeItemTree())
    selectedItemContext = activeItemContextKey()
    selectionAnchorId = selectedItemIds[0] ?? null
    selectionFocusId = selectedItemIds.at(-1) ?? null
    releaseTextEditingFocus()
  }

  function clearItemSelection() {
    selectedItemIds = []
    selectedItemContext = ''
    selectionAnchorId = null
    selectionFocusId = null
    selectingItems = false
  }

  function handleAndroidBack() {
    // Give the topmost dialog its usual dismissal before navigating the page.
    const nativeDialog = document.querySelector<HTMLDialogElement>('dialog[open]')
    if (nativeDialog) {
      if (nativeDialog.dispatchEvent(new Event('cancel', { cancelable: true }))) nativeDialog.close()
      return
    }
    const overlays = Array.from(document.querySelectorAll<HTMLElement>('.overlay-backdrop:not([hidden])'))
    const topOverlay = overlays.sort((a, b) =>
      (Number.parseInt(getComputedStyle(b).zIndex, 10) || 0) - (Number.parseInt(getComputedStyle(a).zIndex, 10) || 0),
    )[0]
    const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
    if (topOverlay) {
      topOverlay.dispatchEvent(escape)
      return
    }
    // Reuse Escape handling for menus, search, editing and task selection.
    const target = document.activeElement ?? document.body
    if (!target.dispatchEvent(escape)) return
    if ($databaseLoadPending || $databaseLoadError) return
    finishMobileDrawerPress()
  }

  function syncAndroidBackListener(wanted: boolean) {
    androidBackWanted = wanted
    if (!wanted) {
      const listener = androidBackListener
      androidBackListener = null
      if (listener) void listener.unregister()
      return
    }
    if (androidBackListener || androidBackRegistration) return

    const registration = onBackButtonPress(handleAndroidBack)
    androidBackRegistration = registration
    void registration.then((listener) => {
      if (androidBackRegistration === registration) androidBackRegistration = null
      if (androidBackWanted) androidBackListener = listener
      else void listener.unregister()
    }).catch((error) => {
      if (androidBackRegistration === registration) androidBackRegistration = null
      console.error('Could not listen for the Android back button', error)
    })
  }

  function stopAndroidBackListener() {
    androidBackWanted = false
    const listener = androidBackListener
    androidBackListener = null
    if (listener) void listener.unregister()
  }

  function pointerLeftElement(event: PointerEvent, element: HTMLElement) {
    const rect = element.getBoundingClientRect()
    const threshold = 3

    return (
      event.clientX < rect.left - threshold ||
      event.clientX > rect.right + threshold ||
      event.clientY < rect.top - threshold ||
      event.clientY > rect.bottom + threshold
    )
  }

  function usesMobileLayout() {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches
  }

  function selectedRootIds(): Id[] {
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    if (!surface || !containerId) return []
    if (surface === 'plan') return taskActions(containerId).copyPlanItems(containerId, selectedItemIds).map((item) => item.id)
    if (surface === 'day-template') return plannerStore.copyTemplateItems(containerId, selectedItemIds).map((item) => item.id)
    return plannerStore.copyListTemplateItems(containerId, selectedItemIds).map((item) => item.id)
  }

  function selectedPlanItems() {
    if (!activeTasks) return []
    const plan = activeTasks
    return selectedItemIds
      .map((itemId) => findPlanItem(plan.items, itemId))
      .filter((item): item is PlanItem => item !== null)
  }

  // Dragging one selected task carries the whole selection with it.
  function movePlanItemFromDrag(planId: Id, sourceId: Id, targetId: Id, placement: MovePlacement) {
    const selectedRoots = activeItemSurface() === 'plan' && activeTasks?.id === planId && selectedItemIdSet.has(sourceId)
      ? taskActions(planId).copyPlanItems(planId, selectedItemIds)
      : []
    if (selectedRoots.length < 2) {
      taskActions(planId).movePlanItem(planId, sourceId, targetId, placement)
      return
    }
    // A drop onto the selection itself has nowhere to go.
    if (selectedRoots.some((root) => root.id === targetId || findPlanItem(root.children, targetId))) return
    taskActions(planId).movePlanItems(planId, selectedRoots.map((root) => root.id), targetId, placement)
  }

  function toggleSelectedPlanItemsDone(planId: Id): boolean | null {
    if (activeItemSurface() !== 'plan' || activeTasks?.id !== planId) return null
    const items = selectedPlanItems()
    if (items.length === 0) return null
    const done = !items.every((item) => item.done)
    taskActions(planId).patchPlanItemsDone(planId, items.map((item) => item.id), done)
    return done
  }

  function focusSelectedItemBoundary(position: 'start' | 'end') {
    const selectedIds = new Set(selectedItemIds)
    const orderedIds = flattenItemIds(activeItemTree()).filter((itemId) => selectedIds.has(itemId))
    const targetId = position === 'start' ? orderedIds[0] : orderedIds.at(-1)
    if (!targetId) return
    clearItemSelection()
    focusItemTextInput(targetId, position)
  }

  async function addPlanItemAfterSelection() {
    if (activeItemSurface() !== 'plan' || !activeTasks) return

    const selectedIds = new Set(selectedItemIds)
    const finalSelectedId = flattenItemIds(activeTasks.items).filter((itemId) => selectedIds.has(itemId)).at(-1)
    if (!finalSelectedId) return

    const newItemId = taskActions(activeTasks.id).splitPlanItem(
      activeTasks.id,
      finalSelectedId,
      {},
      { html: '', text: '' },
    )
    clearItemSelection()
    await tick()
    focusItemTextInput(newItemId, 'start')
    scrollItemTextInputIntoView(newItemId)
  }

  function copySelectedItems() {
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    if (!surface || !containerId || selectedItemIds.length === 0) return
    if (surface === 'plan' && activeTasks) {
      const items = taskActions(containerId).copyPlanItems(containerId, selectedItemIds)
      if (items.length > 0) writePlanItemsToSystemClipboard({ items, cut: false, sourceDate: activeTasks.date, portable: selectedItemIds.length > 1 })
      return
    }
    if (surface === 'day-template') {
      const items = plannerStore.copyTemplateItems(containerId, selectedItemIds)
      if (items.length > 0) writeTemplateItemsToSystemClipboard({ kind: surface, items, cut: false })
    } else {
      const items = plannerStore.copyListTemplateItems(containerId, selectedItemIds)
      if (items.length > 0) writeTemplateItemsToSystemClipboard({ kind: 'list-template', items, cut: false })
    }
  }

  function copyAndClearSelectedItems() {
    copySelectedItems()
    clearItemSelection()
  }

  function copyPlanItemFromMenu(planId: Id, itemId: Id) {
    const plan = taskContainer(planId)
    if (!plan) return

    const items = taskActions(planId).copyPlanItems(planId, [itemId])
    if (items.length > 0) writePlanItemsToSystemClipboard({ items, cut: false, sourceDate: plan.date })
  }

  function insertGoalTask(planId: Id, goal: { name: string; html: string }, targetId: Id, placement: 'before' | 'after') {
    plannerStore.pastePlanItems(planId, [{ ...createPlanItem(goal.name), html: goal.html }], targetId, placement)
  }

  async function pastePlanItemFromMenu(planId: Id, itemId: Id) {
    const clipboard = await readSystemClipboard()
    const structured = parsePlanItemClipboard(clipboard.structuredPayload) ?? plainPlanItemClipboard(clipboard.plainText)
    if (!structured) return
    pastePlanItemClipboard(structured, null, { planId, targetId: itemId, placement: 'after' })
  }

  function cutPlanItemFromMenu(planId: Id, itemId: Id) {
    const plan = taskContainer(planId)
    if (!plan) return

    const items = taskActions(planId).cutPlanItems(planId, [itemId])
    if (items.length > 0) writePlanItemsToSystemClipboard({ items, cut: true, sourceDate: plan.date })
  }

  async function cutSelectedItems() {
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    if (!surface || !containerId || selectedItemIds.length === 0) return
    const orderedIds = flattenItemIds(activeItemTree())
    if (surface === 'plan' && activeTasks) {
      const items = taskActions(containerId).cutPlanItems(containerId, selectedItemIds)
      if (items.length > 0) writePlanItemsToSystemClipboard({ items, cut: true, sourceDate: activeTasks.date, portable: selectedItemIds.length > 1 })
      await finishCut(orderedIds, items)
      return
    }
    if (surface === 'day-template') {
      const items = plannerStore.cutTemplateItems(containerId, selectedItemIds)
      if (items.length > 0) writeTemplateItemsToSystemClipboard({ kind: surface, items, cut: true })
      await finishCut(orderedIds, items)
    } else {
      const items = plannerStore.cutListTemplateItems(containerId, selectedItemIds)
      if (items.length > 0) writeTemplateItemsToSystemClipboard({ kind: 'list-template', items, cut: true })
      await finishCut(orderedIds, items)
    }
  }

  async function finishCut(orderedIds: Id[], removedItems: TreeNode[]) {
    if (removedItems.length === 0) {
      clearItemSelection()
      return
    }

    const removedIds = new Set(flattenItemIds(removedItems))
    const lastRemovedIndex = orderedIds.reduce(
      (lastIndex, itemId, index) => removedIds.has(itemId) ? index : lastIndex,
      -1,
    )
    const nextItemId = orderedIds[lastRemovedIndex + 1]

    clearItemSelection()
    if (!nextItemId) return

    await tick()
    focusItemTextInput(nextItemId, 'start')
  }

  function deleteSelectedItems() {
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    if (!surface || !containerId || selectedItemIds.length === 0) return
    const deletedIds = surface === 'plan'
      ? taskActions(containerId).deletePlanItems(containerId, selectedItemIds)
      : surface === 'day-template'
        ? plannerStore.deleteTemplateItems(containerId, selectedItemIds)
        : plannerStore.deleteListTemplateItems(containerId, selectedItemIds)
    if (deletedIds.length > 0) clearItemSelection()
  }

  function indentSelectedItems(rootIds: Id[], direction: 'in' | 'out') {
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    if (!surface || !containerId) return
    if (surface === 'plan') {
      if (direction === 'in') taskActions(containerId).indentPlanItems(containerId, rootIds)
      else taskActions(containerId).outdentPlanItems(containerId, rootIds)
    } else if (surface === 'day-template') {
      if (direction === 'in') plannerStore.indentTemplateItems(containerId, rootIds)
      else plannerStore.outdentTemplateItems(containerId, rootIds)
    } else {
      if (direction === 'in') plannerStore.indentListTemplateItems(containerId, rootIds)
      else plannerStore.outdentListTemplateItems(containerId, rootIds)
    }
  }

  function previousPlanItemSibling(items: PlanItem[], itemId: Id): PlanItem | null | undefined {
    const index = items.findIndex((item) => item.id === itemId)
    if (index >= 0) return items[index - 1] ?? null

    for (const item of items) {
      const previousSibling = previousPlanItemSibling(item.children, itemId)
      if (previousSibling !== undefined) return previousSibling
    }

    return undefined
  }

  function canMovePlanItemFromKeyboard(
    planId: Id,
    itemId: Id,
    direction: MoveDirection,
  ) {
    const plan = taskContainer(planId)
    if (!plan) return false

    const previousSibling = direction === 'up' ? previousPlanItemSibling(plan.items, itemId) : null
    if (
      !planKeyboardMoveSession ||
      planKeyboardMoveSession.planId !== planId ||
      planKeyboardMoveSession.itemId !== itemId ||
      planKeyboardMoveSession.direction !== direction
    ) {
      planKeyboardMoveSession = {
        planId,
        itemId,
        direction,
        stopBeforeChecked: direction === 'up' && previousSibling != null && !previousSibling.done,
      }
    }

    return !(direction === 'up' && planKeyboardMoveSession.stopBeforeChecked && previousSibling?.done)
  }

  function movePlanItemWithinLevelFromKeyboard(
    planId: Id,
    itemId: Id,
    direction: MoveDirection,
  ) {
    if (!canMovePlanItemFromKeyboard(planId, itemId, direction)) return false
    taskActions(planId).movePlanItemWithinLevel(planId, itemId, direction)
    return true
  }

  async function moveSelectedItems(rootIds: Id[], direction: MoveDirection) {
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    if (!surface || !containerId) return
    if (surface === 'plan' && rootIds.length === 1) {
      if (!movePlanItemWithinLevelFromKeyboard(containerId, rootIds[0], direction)) return
    } else if (surface === 'plan') {
      taskActions(containerId).movePlanItemsWithinLevel(containerId, rootIds, direction)
    } else if (surface === 'day-template') plannerStore.moveTemplateItemsWithinLevel(containerId, rootIds, direction)
    else plannerStore.moveListTemplateItemsWithinLevel(containerId, rootIds, direction)
    await tick()
    scrollMovedItemsIntoView(surface satisfies ItemRowKind, rootIds, direction)
  }

  function canPasteIdeas() {
    return view === 'ideas' && !document.querySelector('[role="dialog"], dialog[open]') &&
      !isFormFieldActive() && !hasActiveRichTextSelection()
  }

  async function pasteIdeasSystemClipboard(contents?: ClipboardContents) {
    const kind = activeIdeaGroup
    const clipboard = contents ?? await readSystemClipboard()
    const source = parsePlanItemClipboard(clipboard.structuredPayload) ?? plainPlanItemClipboard(clipboard.plainText)
    if (source) plannerStore.importIdeas(source.items, kind)
    else pastePlainClipboardIntoActiveEditor(clipboard)
  }

  function isQuickAddEditorActive() {
    return quickAddOpen && document.activeElement instanceof HTMLElement && document.activeElement.dataset.richTextInputId === 'quick-add'
  }

  // Copied tasks paste into the idea dialog, not the page behind it. One task
  // joins the draft; several become their own ideas, which ends an empty draft.
  async function pasteIntoQuickAdd(contents?: ClipboardContents) {
    const editor = document.activeElement
    const clipboard = contents ?? await readSystemClipboard()
    if (!isQuickAddEditorActive() || document.activeElement !== editor) return
    const items = (parsePlanItemClipboard(clipboard.structuredPayload) ?? plainPlanItemClipboard(clipboard.plainText))?.items ?? []
    if (items.length === 0) {
      pastePlainClipboardIntoActiveEditor(clipboard)
      return
    }
    const single = items.length === 1 && items[0]!.children.length === 0 ? items[0]! : null
    if (single || quickAddEditing) {
      pastePlainClipboardIntoActiveEditor({
        structuredPayload: null,
        plainText: single ? single.text : planItemsClipboardText(items),
        html: single?.html ?? null,
      })
      return
    }
    plannerStore.importIdeas(items, 'proposition')
    if (!quickAddText.trim() && $voiceRecording.state !== 'recording') {
      await plannerStore.flushPendingOperations().catch(() => {})
      closeQuickAdd()
    }
  }

  async function handleNativeEditorPaste(event: ClipboardEvent) {
    if (isQuickAddEditorActive() && event.clipboardData && !event.defaultPrevented) {
      if (clipboardHasDirectImage(event.clipboardData) || event.clipboardData.getData(IMAGE_CLIPBOARD_TYPE)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      const fallback: ClipboardContents = { structuredPayload: null, plainText: event.clipboardData.getData('text/plain'), html: event.clipboardData.getData('text/html') }
      let clipboard = await readSystemClipboard().catch(() => fallback)
      if (!clipboard.structuredPayload && (fallback.plainText || fallback.html)) clipboard = { ...clipboard, ...fallback }
      await pasteIntoQuickAdd(clipboard)
      return
    }

    if (canPasteIdeas() && event.clipboardData && !event.defaultPrevented) {
      if (clipboardHasDirectImage(event.clipboardData) || event.clipboardData.getData(IMAGE_CLIPBOARD_TYPE)) return
      event.preventDefault()
      event.stopPropagation()
      const fallback: ClipboardContents = { structuredPayload: null, plainText: event.clipboardData.getData('text/plain'), html: event.clipboardData.getData('text/html') }
      const clipboard = await readSystemClipboard().catch(() => fallback)
      await pasteIdeasSystemClipboard(clipboard.structuredPayload ? clipboard : fallback)
      return
    }

    if (!isTauri() || !activeItemSurface() || !isRichTextActive() || hasActiveRichTextSelection() || !event.clipboardData || event.defaultPrevented) return
    // Images go straight to the shared editor, just as they do in Notes. A
    // separate pasteboard read can omit the raster representation WebKit offers.
    if (clipboardHasDirectImage(event.clipboardData) || event.clipboardData.getData(IMAGE_CLIPBOARD_TYPE)) return
    const editor = document.activeElement as HTMLElement
    const context = activeItemContextKey()
    const selection = document.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
    const fallback: ClipboardContents = { structuredPayload: null, plainText: event.clipboardData.getData('text/plain'), html: event.clipboardData.getData('text/html') }
    event.preventDefault()
    event.stopImmediatePropagation()
    let clipboard = await readSystemClipboard().catch(() => fallback)
    // Preserve the event's rich text when there are no Balance rows to paste.
    if (!clipboard.structuredPayload && (fallback.plainText || fallback.html)) clipboard = { ...clipboard, ...fallback }
    if (document.activeElement !== editor || activeItemContextKey() !== context) return
    if (range && editor.contains(range.commonAncestorContainer)) {
      selection?.removeAllRanges(); selection?.addRange(range)
    }
    if (activeItemSurface() === 'plan') await pasteSystemClipboard(clipboard)
    else await pasteTemplateSystemClipboard(clipboard)
  }

  async function pasteTemplateSystemClipboard(contents?: ClipboardContents) {
    const clipboard = contents ?? await readSystemClipboard()
    const surface = activeItemSurface()
    const containerId = activeItemContainerId()
    const source = parseTemplateItemClipboard(clipboard.structuredPayload)
    // Questions follow rows between day and list templates.
    const questionIds = new Set(source?.questions?.map(({ id }) => id))
    const structured: TemplateItemClipboard | null = source && surface === 'list-template' && source.kind === 'day-template'
      ? { kind: 'list-template', items: templateItemsToListTemplateItems(source.items, questionIds), cut: source.cut, questions: source.questions }
      : source && surface === 'day-template' && source.kind === 'list-template'
        ? { kind: 'day-template', items: listTemplateItemsToTemplateItems(source.items, questionIds), cut: source.cut, questions: source.questions }
        : source ?? templateClipboardFromPlanItems(clipboard, surface)
    if (!structured || structured.kind !== surface || !containerId) {
      pastePlainClipboardIntoActiveEditor(clipboard)
      return
    }

    const explicitTargetId = activeFocusedItemId() ?? selectedRootIds().at(-1) ?? null
    const emptyPlaceholderId = explicitTargetId ? null : soleEmptyTemplateItemId(structured.kind)
    const targetId = explicitTargetId ?? emptyPlaceholderId
    const placement = targetId && isEmptyTemplateLeaf(structured.kind, targetId) ? 'replace' : 'after'
    const pastedIds = structured.kind === 'day-template'
      ? plannerStore.pasteTemplateItems(containerId, structured.items, targetId, placement, structured.listExpansions, structured.questions, structured.conditions)
      : plannerStore.pasteListTemplateItems(containerId, structured.items, targetId, placement, structured.questions)
    if (pastedIds.length === 0) return

    selectedItemIds = pastedIds
    selectedItemContext = activeItemContextKey()
    selectionAnchorId = pastedIds.at(-1) ?? null
    selectionFocusId = pastedIds.at(-1) ?? null
    releaseTextEditingFocus()
    if (structured.cut) writeTemplateItemsToSystemClipboard({ ...(source ?? structured), cut: false })
  }

  async function pasteSystemClipboard(contents?: ClipboardContents) {
    // Read this before the asynchronous clipboard request: native pasteboard access can
    // briefly disturb the DOM selection even though the user has not moved the caret.
    const pasteBeforeItemId = planItemIdWithCaretAtStart()
    const clipboard = contents ?? await readSystemClipboard()
    const structured = parsePlanItemClipboard(clipboard.structuredPayload) ?? plainPlanItemClipboard(clipboard.plainText)
    if (structured) {
      pastePlanItemClipboard(structured, pasteBeforeItemId)
      return
    }

    pastePlainClipboardIntoActiveEditor(clipboard)
  }

  async function pasteSystemClipboardAsPlainText() {
    const editor = document.activeElement
    if (!(editor instanceof HTMLElement) || !editor.matches('[data-rich-text-input]')) return

    const clipboard = await readSystemClipboard()
    // Clipboard reads are asynchronous. Do not paste into a different item if focus
    // moved while the native pasteboard request was in flight.
    if (document.activeElement !== editor) return
    editor.dispatchEvent(new CustomEvent('balancepaste', {
      detail: { plainText: clipboard.plainText, html: null },
    }))
  }

  function pastePlanItemClipboard(
    planItemClipboard: PlanItemClipboard,
    pasteBeforeItemId: Id | null,
    destination?: { planId: Id; targetId: Id; placement: 'after' },
  ) {
    const destinationPlan = destination
      ? taskContainer(destination.planId)
      : activeTasks
    if (!destinationPlan) return

    const targetId = destination?.targetId ?? pasteTargetPlanItemId()
    const placement = destination?.placement ?? (
      shouldReplaceFocusedPlanItemOnPaste(targetId)
        ? 'replace'
        : targetId === pasteBeforeItemId
          ? 'before'
          : 'after'
    )

    const destinationDay = $plannerStore.plans.find((plan) => plan.id === destinationPlan.id)
    if (destinationDay && countIdeas(planItemClipboard.items) >= PASTE_REVIEW_THRESHOLD && planItemClipboard.sourceDate !== destinationDay.date) {
      void sortPastedPlanItems(destinationDay, planItemClipboard.items, targetId, placement, planItemClipboard.cut)
      return
    }

    insertPastedPlanItems(destinationPlan.id, planItemClipboard.items, targetId, placement, planItemClipboard.cut)
  }

  // The pasted items join Proposition Party and run through the idea sorter.
  // Add to day reserves a card for this plan; when the sort ends or closes, the
  // reserved cards land where the paste was aimed, and the rest stay as ideas.
  async function sortPastedPlanItems(
    plan: DailyPlan,
    items: PlanItem[],
    targetId: Id | null,
    placement: 'before' | 'after' | 'replace',
    cut: boolean,
  ) {
    releaseTextEditingFocus()
    const ideaIds = plannerStore.importIdeas(items)
    if (cut) writePlanItemsToSystemClipboard({ items, cut: false, sourceDate: plan.date })
    const queue = ideaIds.flatMap((id) => findIdea($plannerStore.ideaBuckets, id)?.item ?? [])
    // askIdeaSort works bottom-up; reverse so the cards follow the pasted order.
    await askIdeaSort([...queue].reverse(), 'Sort pasted items', { addToDay: (itemId) => plannerStore.assignIdeaToDay(itemId, plan.date), readDelayMs: PASTE_REVIEW_READ_MS })
    const reserved = ideaIds.flatMap((id) => {
      const found = findIdea($plannerStore.ideaBuckets, id)
      return found && found.group.kind !== 'trash' && found.item.dayAssignmentDate === plan.date ? [found] : []
    })
    if (reserved.length === 0) return
    const kept = reserved.map(({ item: { bucketedAt: _bucketedAt, dayAssignmentDate: _dayAssignmentDate, ...item } }) => item)
    insertPastedPlanItems(plan.id, kept, targetId, placement, false)
    for (const { group, item } of reserved) plannerStore.removeIdeaAfterTransfer(group.id, item.id)
  }

  // Drives a read-cooldown bar frame by frame and reports progress until the
  // duration elapses. Returns a cancel function for when the review moves on.
  function runReadCooldown(durationMs: number, onProgress: (progress: number, ready: boolean) => void): () => void {
    const start = performance.now()
    let frame: number | null = null
    const step = (now: number) => {
      const elapsed = now - start
      if (elapsed >= durationMs) {
        frame = null
        onProgress(1, true)
        return
      }
      onProgress(Math.min(1, elapsed / durationMs), false)
      frame = requestAnimationFrame(step)
    }
    onProgress(0, false)
    frame = requestAnimationFrame(step)
    return () => {
      if (frame != null) cancelAnimationFrame(frame)
      frame = null
    }
  }

  function scrollCurrentReviewItem(list: HTMLDivElement | null) {
    const current = list?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!list || !current) return

    const listRect = list.getBoundingClientRect()
    const currentRect = current.getBoundingClientRect()
    const effectiveZoom = current.currentCSSZoom || 1
    const top = list.scrollTop
      + (currentRect.top - listRect.top - listRect.height * 0.3) / effectiveZoom
    list.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }

  function insertPastedPlanItems(
    planId: Id,
    items: PlanItem[],
    targetId: Id | null,
    placement: 'before' | 'after' | 'replace',
    cut: boolean,
  ) {
    const plan = taskContainer(planId)
    if (!plan) return

    const pastedRootIds = taskActions(planId).pastePlanItems(plan.id, items, targetId, placement)
    if (pastedRootIds.length === 0) return

    selectedItemIds = pastedRootIds
    selectedItemContext = activeItemContextKey()
    selectionAnchorId = pastedRootIds.at(-1) ?? null
    selectionFocusId = pastedRootIds.at(-1) ?? null
    releaseTextEditingFocus()
    // A cut becomes a copy after its first successful paste. Keeping the structured
    // clipboard alive makes subsequent pastes create more task rows instead of falling
    // through to the browser's plain-text clipboard handling.
    if (cut) {
      writePlanItemsToSystemClipboard({ items, cut: false, sourceDate: plan.date })
    }
  }

  function templateReviewNodesForDay(items: TemplateItem[], depth = 0): TemplateReviewNode[] {
    return items.flatMap((item) => {
      const options = item.options.filter((option) => option.text.trim())
      const html = options.map((option) => {
        const label = sanitizeInlineHTML(option.html || escapeHTML(option.text))
        return options.length > 1 || option.probability < 100
          ? `${label} <span class="template-review-probability">${Math.round(option.probability)}%</span>`
          : label
      }).join(' <span class="template-review-separator">or</span> ')
      const timeLabel = hasActiveTimeRange(item) && !item.timeHidden
        ? `${formatMinutes(item.startMinutes)}–${formatMinutes(item.endMinutes)}`
        : null
      return [
        { id: item.id, depth, html, empty: options.length === 0, timeLabel },
        ...templateReviewNodesForDay(item.children, depth + 1),
      ]
    })
  }

  function templateReviewNodesForList(items: ListTemplateItem[], depth = 0): TemplateReviewNode[] {
    return items.flatMap((item) => {
      const label = sanitizeInlineHTML(item.html || escapeHTML(item.text))
      const html = item.probability < 100
        ? `${label} <span class="template-review-probability">${Math.round(item.probability)}%</span>`
        : label
      return [
        { id: item.id, depth, html, empty: !item.text.trim(), timeLabel: null },
        ...templateReviewNodesForList(item.children, depth + 1),
      ]
    })
  }

  function startTemplateReview(kind: TemplateReviewKind, templateId: Id) {
    if (templateReview) return
    const template = kind === 'day'
      ? $plannerStore.templates.find((candidate) => candidate.id === templateId)
      : $plannerStore.listTemplates.find((candidate) => candidate.id === templateId)
    if (!template) return

    const nodes = kind === 'day'
      ? templateReviewNodesForDay((template as DailyTemplate).items)
      : templateReviewNodesForList((template as ListTemplate).items)
    if (nodes.length === 0) return

    templateReview = {
      kind,
      templateId,
      name: template.name.trim() || (kind === 'day' ? 'Untitled day' : 'Untitled list'),
      nodes,
      index: 0,
      kept: [],
      discarded: [],
    }
    templateReviewSweeping = []
    releaseTextEditingFocus()
    startTemplateReviewCooldown()
  }

  function startTemplateReviewCooldown() {
    cancelTemplateReviewCooldown()
    cancelTemplateReviewCooldownFrames = runReadCooldown(TEMPLATE_REVIEW_COOLDOWN_MS, (progress, ready) => {
      templateReviewProgress = progress
      templateReviewReady = ready
    })
  }

  function cancelTemplateReviewCooldown() {
    cancelTemplateReviewCooldownFrames?.()
    cancelTemplateReviewCooldownFrames = null
  }

  // keep === true recommits the current row (only once the read-cooldown has
  // elapsed); keep === false discards it immediately, along with its children,
  // since a dropped parent takes its subtree with it.
  function templateReviewDecide(keep: boolean) {
    if (!templateReview) return
    if (keep && !templateReviewReady) return

    const review = templateReview
    const current = review.nodes[review.index]
    if (!current) return

    let next = review.index + 1
    const kept = keep ? [...review.kept, review.index] : review.kept
    let discarded = review.discarded
    if (!keep) {
      const dropped = [review.index]
      while (next < review.nodes.length && review.nodes[next].depth > current.depth) dropped.push(next++)
      discarded = [...discarded, ...dropped]
      templateReviewSweeping = [...templateReviewSweeping, ...dropped]
      window.setTimeout(() => {
        templateReviewSweeping = templateReviewSweeping.filter((index) => !dropped.includes(index))
      }, REVIEW_DISCARD_SWEEP_MS)
    }

    if (next >= review.nodes.length) {
      finishTemplateReview({ ...review, kept, discarded })
      return
    }

    templateReview = { ...review, kept, discarded, index: next }
    startTemplateReviewCooldown()
    void tick().then(() => scrollCurrentReviewItem(templateReviewList))
  }

  function finishTemplateReview(review: NonNullable<typeof templateReview>) {
    cancelTemplateReview()
    const itemIds = review.discarded.map((index) => review.nodes[index].id)
    if (itemIds.length === 0) return
    if (review.kind === 'day') plannerStore.deleteTemplateItems(review.templateId, itemIds)
    else plannerStore.deleteListTemplateItems(review.templateId, itemIds)
  }

  function cancelTemplateReview() {
    cancelTemplateReviewCooldown()
    templateReview = null
    templateReviewSweeping = []
  }

  async function openRecoveryPanel(historyId: string | null = null) {
    recoveryPanelOpen = true
    recoveryExpandedId = historyId
    recoveryListOpen = historyId !== null
    await Promise.all([
      refreshRecoveryEntries(),
      refreshMetadata(),
      refreshDatabaseInspection(),
      refreshDatabaseMaintenanceStatus(),
    ])
    if (historyId) {
      await tick()
      document.querySelector<HTMLElement>(`[data-recovery-history-id="${CSS.escape(historyId)}"]`)
        ?.scrollIntoView({ block: 'center' })
    }
  }

  async function refreshMetadata() {
    try {
      metadataEntries = await listMetadata()
    } catch (error) {
      metadataEntries = []
      recoveryStatusIsError = true
      recoveryStatus = error instanceof Error ? error.message : String(error)
    }
  }

  async function refreshDatabaseInspection() {
    databaseInspectionBusy = true
    databaseInspectionError = ''
    databaseCopyStatus = ''

    try {
      databaseInspection = await inspectDatabase()
    } catch (error) {
      databaseInspection = null
      databaseInspectionError = error instanceof Error ? error.message : String(error)
    } finally {
      databaseInspectionBusy = false
    }
  }

  function formatDatabaseBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    const units = ['KiB', 'MiB', 'GiB']
    let value = bytes / 1024
    let unit = units[0]
    for (let index = 1; index < units.length && value >= 1024; index += 1) {
      value /= 1024
      unit = units[index]
    }
    return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${unit}`
  }

  function formatMaintenanceTimestamp(timestamp: string | null | undefined): string {
    const milliseconds = Number(timestamp?.replace(/^unix-ms-/, ''))
    if (!Number.isFinite(milliseconds)) return 'Never'
    return new Date(milliseconds).toLocaleString()
  }

  async function refreshDatabaseMaintenanceStatus() {
    databaseMaintenanceStatus = await getDatabaseMaintenanceStatus()
  }

  async function runLaunchDatabaseMaintenance() {
    if (!isTauri() || launchMaintenanceStarted) return
    launchMaintenanceStarted = true

    try {
      await completeDatabaseMaintenanceStartup()
      await refreshDatabaseMaintenanceStatus()
      if (!databaseMaintenanceStatus?.due) return
      const result = await runDatabaseMaintenanceIfNeeded()
      if (!result) return
      await plannerStore.reloadFromBackend()
      await refreshDatabaseMaintenanceStatus()
    } catch (error) {
      console.error('Automatic database housekeeping failed', error)
    }
  }

  async function optimizeDatabase() {
    if (databaseCompactionBusy || recoveryBusy) return

    const confirmed = await confirmDialog(
      'Reclaim unused database pages now? Balance verifies the complete state before installing the smaller encrypted file. Sync operations, undo/recovery history, and independently scheduled backups are unchanged.',
      { title: 'Optimize database?', kind: 'warning' },
    )
    if (!confirmed) return

    databaseCompactionBusy = true
    recoveryStatus = 'Measuring and verifying the encrypted database…'
    recoveryStatusIsError = false

    try {
      await requestSync('manual-database-optimization-preflight')
      recoveryStatus = 'Reclaiming unused pages from a verified copy…'

      const result = await compactDatabase()
      if (!result) throw new Error('Database optimization is available only in the desktop or mobile app.')
      listStorageDiagnosticsRefresh++

      await plannerStore.reloadFromBackend()
      recoveryEntries = await listRecoveryEntries()
      await Promise.all([
        refreshMetadata(),
        refreshDatabaseInspection(),
        refreshDatabaseMaintenanceStatus(),
      ])
      recoveryStatus = `Optimized ${formatDatabaseBytes(result.beforeBytes)} → ${formatDatabaseBytes(result.afterBytes)} ` +
        `(${formatDatabaseBytes(result.reclaimedBytes)} reclaimed) without changing sync or recovery history.` +
        (result.backupPath ? ` Latest independent backup: ${result.backupPath}` : '')
    } catch (error) {
      recoveryStatusIsError = true
      recoveryStatus = error instanceof Error ? error.message : String(error)
    } finally {
      databaseCompactionBusy = false
    }
  }

  function closeRecoveryPanel() {
    if (databaseCompactionBusy) return
    recoveryPanelOpen = false
    backupBrowserOpen = false
  }

  async function refreshRecoveryEntries() {
    recoveryBusy = true
    recoveryStatus = ''
    recoveryStatusIsError = false

    try {
      recoveryEntries = await listRecoveryEntries()
      if (recoveryEntries.length === 0) {
        recoveryStatus = 'No recoverable history was found.'
      }
    } catch (error) {
      recoveryStatusIsError = true
      recoveryStatus = error instanceof Error ? error.message : String(error)
    } finally {
      recoveryBusy = false
    }
  }

  async function restoreRecoveryEntry(entry: RecoveryEntry) {
    if (recoveryBusy) return

    const description = entry.restoredItemCount > 0
      ? `Restore ${entry.restoredItemCount} item${entry.restoredItemCount === 1 ? '' : 's'}${
          entry.preview ? ` (“${entry.preview}”)` : ''
        }? This reverses the action that removed them.`
      : `Restore the earlier state${entry.preview ? ` (“${entry.preview}”)` : ''}? ` +
        'This reverses that saved change against the current data.'
    const confirmed = await confirmDialog(
      description,
      { title: entry.restoredItemCount > 0 ? 'Restore items' : 'Restore earlier state', kind: 'warning' },
    )
    if (!confirmed) return

    recoveryBusy = true
    recoveryStatus = ''
    recoveryStatusIsError = false

    try {
      const restored = await plannerStore.restoreRecoveryEntry(entry.historyId)
      if (restored) {
        recoveryStatus = entry.restoredItemCount > 0
          ? 'Restored. Check your plan — the items should be back.'
          : 'Restored the earlier state. Check the affected item or document.'
        await refreshRecoveryEntries()
      } else {
        recoveryStatusIsError = true
        recoveryStatus = 'Nothing was restored for that entry.'
      }
    } catch (error) {
      recoveryStatusIsError = true
      recoveryStatus = error instanceof Error ? error.message : String(error)
    } finally {
      recoveryBusy = false
    }
  }

  function formatRecoveryTimestamp(entry: RecoveryEntry): string {
    const source = entry.timestamp ? Date.parse(entry.timestamp) : entry.createdAtMs
    if (Number.isNaN(source)) return ''
    return new Date(source).toLocaleString()
  }

  function filterDatabaseRows<T>(rows: T[], search: string): T[] {
    const needle = search.trim().toLowerCase()
    if (!needle) return rows

    return rows.filter((row) => JSON.stringify(row).toLowerCase().includes(needle))
  }

  function databaseRowId(prefix: string, id: string | number) {
    return `${prefix}:${id}`
  }

  function prettyJson(value: unknown): string {
    if (typeof value === 'string') {
      try {
        return JSON.stringify(JSON.parse(value), null, 2)
      } catch {
        return value
      }
    }

    return JSON.stringify(value, null, 2)
  }

  function planPreview(plan: { items: PlanItem[] }) {
    const texts = flattenPlanItemTexts(plan.items).filter((value) => value.trim() !== '')
    return texts.slice(0, 5).join(' · ')
  }

  function flattenPlanItemTexts(items: PlanItem[]): string[] {
    return items.flatMap((item) => [item.text, ...flattenPlanItemTexts(item.children)])
  }

  async function copyDatabaseJson(value: unknown) {
    if (!navigator.clipboard?.writeText) return

    await navigator.clipboard.writeText(prettyJson(value))
    databaseCopyStatus = 'Copied JSON'
    window.setTimeout(() => {
      databaseCopyStatus = ''
    }, 1500)
  }

  function operationPayload(entry: DatabaseOperationEntry) {
    return prettyJson(entry.payloadJson)
  }

  function historyJson(entry: DatabaseHistoryEntry) {
    return prettyJson({
      undo: parseJsonString(entry.undoJson),
      redo: parseJsonString(entry.redoJson),
    })
  }

  function parseJsonString(value: string): unknown {
    try {
      return JSON.parse(value)
    } catch {
      return value
    }
  }

  function shouldReplaceFocusedPlanItemOnPaste(targetId: Id | null) {
    if (!activeTasks || !targetId) return false
    if (!(document.activeElement instanceof HTMLElement) || !document.activeElement.matches('[data-plan-text-input]')) return false

    const item = findPlanItem(activeTasks.items, targetId)
    // Only replace a genuinely empty leaf. Replacing an empty-titled item that still has
    // children would cascade-delete the whole subtree (data loss on paste).
    return Boolean(
      item && item.text.trim() === '' && item.html.trim() === '' && item.children.length === 0,
    )
  }

  function soleEmptyTemplateItemId(kind: TemplateItemClipboard['kind']): Id | null {
    const items = kind === 'day-template' ? selectedTemplate?.items : selectedListTemplate?.items
    const item = items?.length === 1 ? items[0] : null
    return item && isEmptyTemplateLeaf(kind, item.id) ? item.id : null
  }

  function isEmptyTemplateLeaf(kind: TemplateItemClipboard['kind'], itemId: Id): boolean {
    if (kind === 'day-template') {
      const item = findTreeItem(selectedTemplate?.items ?? [], itemId)
      return Boolean(
        item &&
        item.children.length === 0 &&
        item.options.every((option) => option.text.trim() === '' && option.html.trim() === ''),
      )
    }

    const item = findTreeItem(selectedListTemplate?.items ?? [], itemId)
    return Boolean(
      item && item.children.length === 0 && item.text.trim() === '' && item.html.trim() === '',
    )
  }

  function findTreeItem<T extends { id: Id; children: T[] }>(items: T[], itemId: Id): T | null {
    for (const item of items) {
      if (item.id === itemId) return item
      const child = findTreeItem(item.children, itemId)
      if (child) return child
    }

    return null
  }

  function planItemIdWithCaretAtStart(): Id | null {
    const editor = document.activeElement
    if (!(editor instanceof HTMLElement) || !editor.matches('[data-plan-text-input]')) return null

    const selection = document.getSelection()
    if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return null

    const caret = selection.getRangeAt(0)
    if (!editor.contains(caret.startContainer)) return null

    const beforeCaret = document.createRange()
    beforeCaret.selectNodeContents(editor)
    beforeCaret.setEnd(caret.startContainer, caret.startOffset)
    return beforeCaret.toString().length === 0 ? editor.dataset.planTextInputId ?? null : null
  }

  function pasteTargetPlanItemId() {
    const focusedItemId = activeFocusedItemId()
    if (focusedItemId) return focusedItemId

    const rootIds = selectedRootIds()
    return rootIds.at(-1) ?? null
  }

  function writePlanItemsToSystemClipboard(clipboard: PlanItemClipboard) {
    const plainText = planItemsClipboardText(clipboard.items, clipboard.portable)
    writeItemClipboard(clipboard, plainText)
  }

  function writeTemplateItemsToSystemClipboard(clipboard: TemplateItemClipboard) {
    if (clipboard.kind === 'list-template' && !clipboard.questions) {
      const itemIds = new Set<Id>()
      const visit = (items: ListTemplateItem[]) => items.forEach((item) => {
        itemIds.add(item.id)
        visit(item.children)
      })
      visit(clipboard.items)
      clipboard = { ...clipboard, questions: $plannerStore.templateQuestions.filter(({ id }) => itemIds.has(id)).map((record) => ({ ...record })) }
    }
    if (clipboard.kind === 'day-template' && (!clipboard.listExpansions || !clipboard.questions || !clipboard.conditions)) {
      const itemIds = new Set<Id>()
      const optionIds = new Set<Id>()
      const visit = (items: TemplateItem[]) => items.forEach((item) => {
        itemIds.add(item.id)
        item.options.forEach((option) => optionIds.add(option.id))
        visit(item.children)
      })
      visit(clipboard.items)
      clipboard = {
        ...clipboard,
        listExpansions: clipboard.listExpansions ?? $plannerStore.templateListExpansions
          .filter(({ id }) => optionIds.has(id)).map((record) => ({ ...record, listTemplateIds: [...record.listTemplateIds] })),
        questions: clipboard.questions ?? $plannerStore.templateQuestions
          .filter(({ id }) => itemIds.has(id)).map((record) => ({ ...record })),
        conditions: clipboard.conditions ?? $plannerStore.templateItemConditions
          .filter(({ id }) => itemIds.has(id)).map((record) => ({ ...record })),
      }
    }
    const plainText = templateClipboardPlainText(clipboard)
    writeItemClipboard(clipboard, plainText)
  }

  function writeItemClipboard(clipboard: ItemClipboard, plainText: string) {
    if (!plainText) return

    const structuredPayload = JSON.stringify(clipboard)
    if (isTauri()) {
      clipboardWritePending = invoke('write_balance_clipboard', { plainText, structuredPayload })
        .catch(async () => {
          browserItemClipboard = clipboard
          await navigator.clipboard?.writeText(plainText).catch(() => {})
        })
      return
    }

    browserItemClipboard = clipboard
    clipboardWritePending = navigator.clipboard?.writeText(plainText).catch(() => {}) ?? null
  }

  async function readSystemClipboard(): Promise<ClipboardContents> {
    await clipboardWritePending
    clipboardWritePending = null
    if (isTauri()) {
      const nativeClipboard = await invoke<ClipboardContents>('read_balance_clipboard')
      if (nativeClipboard.imageDataURL && nativeClipboard.html) {
        const template = document.createElement('template')
        template.innerHTML = nativeClipboard.html
        if (template.content.textContent?.trim()) nativeClipboard.imageDataURL = null
      }
      if (nativeClipboard.structuredPayload || nativeClipboard.plainText || nativeClipboard.html || nativeClipboard.imageDataURL) return nativeClipboard
    }

    if (navigator.clipboard?.read) {
      try {
        const items = await navigator.clipboard.read()
        for (const item of items) {
          if (item.types.includes('text/html')) {
            const html = await (await item.getType('text/html')).text()
            if (html.includes('data-balance-image=')) return { structuredPayload: null, plainText: '', html }
          }
          const type = item.types.find((type) => type.startsWith('image/'))
          if (!type) continue
          if (item.types.includes('text/html')) {
            const template = document.createElement('template')
            template.innerHTML = await (await item.getType('text/html')).text()
            if (template.content.textContent?.trim()) continue
          }
          return { imageDataURL: await blobDataURL(await item.getType(type)), structuredPayload: null, plainText: null, html: null }
        }
      } catch { /* Text-only clipboard access can still succeed. */ }
    }
    const plainText = await navigator.clipboard?.readText().catch(() => null) ?? null
    const structuredPayload = browserItemClipboard && (plainText === null || itemClipboardPlainText(browserItemClipboard) === plainText)
      ? JSON.stringify(browserItemClipboard)
      : null
    if (!structuredPayload) browserItemClipboard = null
    return { structuredPayload, plainText, html: null }
  }

  function plainPlanItemClipboard(text: string | null): PlanItemClipboard | null {
    const items = parsePlainTaskClipboard(text)
    return items ? { items, cut: false, sourceDate: '', portable: true } : null
  }

  function parsePlanItemClipboard(raw: string | null): PlanItemClipboard | null {
    if (!raw) return null
    try {
      const value = JSON.parse(raw) as Partial<PlanItemClipboard>
      if (!Array.isArray(value.items) || typeof value.cut !== 'boolean' || typeof value.sourceDate !== 'string') return null
      return value as PlanItemClipboard
    } catch {
      return null
    }
  }

  function templateClipboardFromPlanItems(clipboard: ClipboardContents, surface: ItemSurface | null): TemplateItemClipboard | null {
    if (surface !== 'day-template' && surface !== 'list-template') return null
    const items = (parsePlanItemClipboard(clipboard.structuredPayload) ?? plainPlanItemClipboard(clipboard.plainText))?.items
    if (!items) return null
    return surface === 'day-template'
      ? { kind: surface, items: planItemsToTemplateItems(items), cut: false }
      : { kind: surface, items: planItemsToListTemplateItems(items), cut: false }
  }

  function parseTemplateItemClipboard(raw: string | null): TemplateItemClipboard | null {
    if (!raw) return null
    try {
      const value = JSON.parse(raw) as Partial<TemplateItemClipboard>
      if (
        (value.kind !== 'day-template' && value.kind !== 'list-template') ||
        !Array.isArray(value.items) ||
        typeof value.cut !== 'boolean'
      ) return null
      return value as TemplateItemClipboard
    } catch {
      return null
    }
  }

  function pastePlainClipboardIntoActiveEditor(clipboard: ClipboardContents) {
    const editor = document.activeElement
    if (!(editor instanceof HTMLElement) || !editor.matches('[data-rich-text-input]')) return
    editor.dispatchEvent(new CustomEvent('balancepaste', { detail: clipboard }))
  }

  function itemClipboardPlainText(clipboard: ItemClipboard): string {
    return 'sourceDate' in clipboard ? planItemsClipboardText(clipboard.items, clipboard.portable) : templateClipboardPlainText(clipboard)
  }

  function templateClipboardPlainText(clipboard: TemplateItemClipboard): string {
    return clipboard.kind === 'day-template'
      ? dayTemplateItemsToPlainText(clipboard.items)
      : listTemplateItemsToPlainText(clipboard.items)
  }

  function dayTemplateItemsToPlainText(items: TemplateItem[], depth = 0): string {
    return items.map((item) => {
      const line = `${'  '.repeat(depth)}${item.options[0]?.text ?? ''}`
      const children = dayTemplateItemsToPlainText(item.children, depth + 1)
      return children ? `${line}\n${children}` : line
    }).join('\n')
  }

  function listTemplateItemsToPlainText(items: ListTemplateItem[], depth = 0): string {
    return items.map((item) => {
      const line = `${'  '.repeat(depth)}${item.text}`
      const children = listTemplateItemsToPlainText(item.children, depth + 1)
      return children ? `${line}\n${children}` : line
    }).join('\n')
  }


  function isRichTextActive() {
    return document.activeElement instanceof HTMLElement && document.activeElement.matches('[data-rich-text-input]')
  }

  // A plain form field (e.g. the goal search box) has focus, so editing
  // shortcuts like Cmd+A should act on its text, not the daily plan.
  function isFormFieldActive() {
    return document.activeElement instanceof HTMLElement && document.activeElement.matches('input, textarea, select')
  }

  function hasActiveRichTextSelection() {
    const selection = document.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false

    const active = document.activeElement
    const input = active instanceof HTMLElement ? active.closest('[data-rich-text-input]') : null
    if (!input) return false

    const range = selection.getRangeAt(0)
    return input.contains(range.commonAncestorContainer)
  }

  function releaseTextEditingFocus() {
    if (itemStateContext && selectedItemIds.length > 0) {
      delete itemCaretsByContext[itemStateContext]
    }
    document.getSelection()?.removeAllRanges()

    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('input, textarea, [contenteditable="true"]')) {
      document.activeElement.blur()
    }
  }

  function itemTextInput(itemId: Id): HTMLDivElement | null {
    const surface = activeItemSurface()
    const selector = surface === 'plan'
      ? `[data-plan-text-focus-target-id="${CSS.escape(itemId)}"]`
      : surface === 'day-template'
        ? `[data-template-item-id="${CSS.escape(itemId)}"] [data-template-option-text-input]`
        : `[data-list-template-text-input-id="${CSS.escape(itemId)}"]`
    return document.querySelector<HTMLDivElement>(selector)
  }

  function scrollItemTextInputIntoView(itemId: Id) {
    const input = itemTextInput(itemId)
    if (!input) return

    const itemIds = flattenItemIds(activeItemTree())
    const itemIndex = itemIds.indexOf(itemId)
    if (itemIndex !== -1 && (itemIndex === 0 || itemIndex === itemIds.length - 1)) {
      const scrollContainer = findScrollContainer(input)
      const scrollToTop = itemIndex === 0
      if (scrollContainer) {
        scrollContainer.scrollTop = scrollToTop ? 0 : scrollContainer.scrollHeight
      } else {
        window.scrollTo(0, scrollToTop ? 0 : document.documentElement.scrollHeight)
      }
      return
    }

    input.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function focusItemTextInput(itemId: Id, position: 'start' | 'end' = 'end') {
    const input = itemTextInput(itemId)
    if (!input) return

    input.focus()
    if (!input.matches('[contenteditable="true"]')) return

    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(position === 'start')

    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  async function copyRecoveryKey() {
    const recoveryKey = recoveryKeyStatus?.recoveryKey
    if (!recoveryKey) return

    if (isTauri()) {
      await invoke('write_balance_clipboard', {
        plainText: recoveryKey,
        structuredPayload: '',
      }).catch(() => navigator.clipboard.writeText(recoveryKey))
    } else {
      await navigator.clipboard.writeText(recoveryKey)
    }
    recoveryKeyCopied = true
  }

  async function finishRecoveryKeySetup() {
    if (!recoveryKeyConfirmation.trim()) return

    recoveryKeyConfirmationError = ''
    try {
      await confirmRecoveryKey(recoveryKeyConfirmation)
      recoveryKeyConfirmation = ''
      recoveryKeyStatus = await getRecoveryKeyStatus()
      if (recoveryKeyRotationArchivedAccount) {
        recoveryKeyRotationStatus = `Database key rotated. The previous key remains in Keychain as “${recoveryKeyRotationArchivedAccount}” for older backups.`
        recoveryKeyRotationArchivedAccount = ''
      }
      await runLaunchDatabaseMaintenance()
    } catch (error) {
      recoveryKeyConfirmationError = error instanceof Error ? error.message : String(error)
    }
  }

  async function rotateRecoveryKey() {
    if (recoveryKeyRotationBusy || !isTauri()) return

    const confirmed = await confirmDialog(
      'Rotate the key that encrypts the live Balance database? Balance will build and verify a complete encrypted copy before switching. The previous key will remain in Keychain for backups created before this rotation.',
      { title: 'Rotate database key?', kind: 'warning' },
    )
    if (!confirmed) return

    recoveryKeyRotationBusy = true
    recoveryKeyRotationStatusIsError = false
    recoveryKeyRotationStatus = 'Creating and verifying a newly encrypted database…'
    try {
      await requestSync('manual-database-key-rotation-preflight')
      const result = await rotateDatabaseRecoveryKey()
      if (!result) throw new Error('Database-key rotation is available only in the installed app.')
      recoveryKeyStatus = result.recoveryKeyStatus
      recoveryKeyRotationArchivedAccount = result.archivedKeyAccount
      recoveryKeyConfirmation = ''
      recoveryKeyConfirmationError = ''
      recoveryKeyCopied = false
      recoveryKeyRotationStatus = 'Rotation verified. Save the new recovery key to finish.'
      await plannerStore.reloadFromBackend()
    } catch (error) {
      recoveryKeyRotationStatusIsError = true
      recoveryKeyRotationStatus = error instanceof Error ? error.message : String(error)
    } finally {
      recoveryKeyRotationBusy = false
    }
  }

  async function recoverAndroidDatabase() {
    if (!databaseRecoveryKey.trim()) {
      databaseRecoveryStatus = 'Enter the recovery key you saved when Balance was set up.'
      return
    }
    databaseRecoveryBusy = true
    databaseRecoveryStatus = 'Verifying the encrypted database…'
    try {
      await recoverDatabaseWithKey(databaseRecoveryKey)
      databaseRecoveryKey = ''
      databaseRecoveryStatus = 'Database verified. Reopening Balance…'
      window.location.reload()
    } catch (error) {
      databaseRecoveryStatus = error instanceof Error ? error.message : String(error)
    } finally {
      databaseRecoveryBusy = false
    }
  }

  async function startDailyReminderEdit(plan: DailyPlan | undefined) {
    if (!plan) return

    dailyReminderDraft = plan.dailyReminder
    editingReminderPlanId = plan.id
    await tick()
    dailyReminderInput?.focus()
    dailyReminderInput?.select()
  }

  function updateDailyReminder(value: string) {
    dailyReminderDraft = value
    if (editingReminderPlanId) plannerStore.patchPlanDailyReminder(editingReminderPlanId, value)
  }

  function handleDailyReminderKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault()
      dailyReminderInput?.blur()
    }
  }

  async function openSearchResult(result: SearchResult) {
    searchOpen = false
    clearItemSelection()
    const { target } = result
    if (target.kind === 'link') {
      await openNavigationLink(target.url)
      return
    }
    if (target.kind === 'history') {
      await openRecoveryPanel(target.historyId)
      return
    }
    if (target.kind === 'project') {
      await openActiveProject(target.projectId)
      return
    }

    let selector = ''
    if (target.kind === 'list-history') {
      listViewTemplateId = target.listTemplateId
      openListHistory()
    } else if (target.kind === 'deleted-list-items') {
      selectedListTemplateId = target.listTemplateId
      listArchiveOpen = true
      openLists()
      selector = '#list-item-archive'
    } else {
      openProjectHistory()
      if (target.itemId) selector = `[data-note-item-id="${CSS.escape(target.itemId)}"]`
    }

    if (!selector) return
    await tick()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const row = workspaceEl?.querySelector<HTMLElement>(selector)
    if (!row) return

    scrollElementToCenter(row)
    row.classList.add('search-result-target')
    window.setTimeout(() => row.classList.remove('search-result-target'), 1800)
  }


  function dismissAvailableUpdate() {
    if (availableUpdate) {
      localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, availableUpdate.version)
    }
    availableUpdate = null
  }

  async function installUpdate(update: AvailableUpdate) {
    if (updateInstallState !== 'idle') return
    updateInstallState = 'downloading'
    updateInstallError = ''
    try {
      const onStatus = new Channel<{ state: 'idle' | 'installing'; message: string }>()
      onStatus.onmessage = ({ state, message }) => {
        updateInstallState = state
        updateInstallError = message
      }
      await invoke('install_android_update', { version: update.version, onStatus })
    } catch (error) {
      updateInstallState = 'idle'
      updateInstallError = error instanceof Error ? error.message : String(error)
    }
  }

  async function openAvailableUpdate() {
    if (!availableUpdate) return
    if (isAndroid) {
      await installUpdate(availableUpdate)
      return
    }

    try {
      await invoke('open_external_url', { url: availableUpdate.url })
      dismissAvailableUpdate()
    } catch (error) {
      console.error('Could not open the GitHub release', error)
    }
  }
</script>

<ImageLayer />

<svelte:window
  on:keydown|capture={handleGlobalKeydown}
  on:paste|capture={handleNativeEditorPaste}
  on:keyup|capture={handleGlobalKeyup}
  on:input|capture={noteTyping}
  on:blur={stopKeyboardScroll}
  on:wheel|passive={stopKeyboardScroll}
  on:focusin={handleGlobalFocusIn}
  on:scroll={handleWindowScroll}
  on:pointerdown|capture={handleGlobalPointerDown}
  on:pointermove={handleSelectionPointerMove}
  on:pointerup={endItemSelection}
  on:pointercancel={endItemSelection}
/>
<svelte:document on:selectionchange={rememberActiveItemCaret} on:visibilitychange={stopKeyboardScroll} />

{#if documentFindOpen}
  <DocumentFindBar bind:this={documentFindBar} bind:query={documentFindQuery} root={workspaceEl} onClose={() => (documentFindOpen = false)} />
{/if}

{#if $persistenceError}
  <div class="app-error-banner persistence-error-banner" class:android={isAndroid} role="alert">
    <span class="app-error-banner-icon" aria-hidden="true">!</span>
    <div class="app-error-banner-text">
      <strong>Database save failed</strong>
      <span>{$persistenceError}</span>
    </div>
    <div class="app-error-banner-actions">
      <button type="button" class="ghost" on:click={() => { void openRecoveryPanel() }}>Inspect DB</button>
    </div>
  </div>
{/if}

{#if availableUpdate && !$persistenceError && $automaticSyncStatus.initialSyncComplete && !$automaticSyncStatus.lastError}
  <div class="app-error-banner update-available-banner" class:android={isAndroid} role="status" aria-live="polite">
    <span class="app-error-banner-icon" aria-hidden="true">↑</span>
    <div class="app-error-banner-text">
      <strong>Balance {availableUpdate.version} is available</strong>
      {#if updateInstallError}
        <span>{updateInstallError}</span>
      {:else if isAndroid}
        <span>{updateInstallState === 'idle' ? 'Update downloads and installs it in one step.' : 'Android will finish installing the update.'}</span>
      {:else}
        <span>A newer release is ready to download from GitHub.</span>
      {/if}
    </div>
    <div class="app-error-banner-actions">
      <button type="button" class="ghost" disabled={updateInstallState !== 'idle'} on:click={dismissAvailableUpdate}>Not now</button>
      <button type="button" class="primary" disabled={updateInstallState !== 'idle'} on:click={() => { void openAvailableUpdate() }}>
        {#if !isAndroid}View release{:else if updateInstallState === 'downloading'}Downloading…{:else if updateInstallState === 'installing'}Installing…{:else}Update{/if}
      </button>
    </div>
  </div>
{/if}

{#if $databaseLoadPending && !$databaseLoadError}
  <div class="database-loading-backdrop" role="status" aria-live="polite" aria-busy="true">
    <div class="database-loading-card">
      <span class="database-maintenance-spinner" aria-hidden="true"></span>
      <div>
        <p class="database-loading-brand">Balance</p>
        <h2>Loading…</h2>
        <div
          class="database-loading-progress"
          role="progressbar"
          aria-label="Database loading progress"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={$databaseLoadProgress.percent}
          aria-valuetext={$databaseLoadProgress.stage}
        >
          <span style={`width: ${$databaseLoadProgress.percent}%`}></span>
        </div>
        <div class="database-loading-progress-copy">
          <span>{$databaseLoadProgress.stage}</span>
          <strong>{$databaseLoadProgress.percent}%</strong>
        </div>
        {#if databaseLoadingMessages.length > 0}
          <p class="database-loading-message">{databaseLoadingMessages[databaseLoadingMessageIndex]}</p>
        {/if}
      </div>
    </div>
  </div>
{/if}

{#if $databaseLoadError}
  <OverlayModal
    role="alertdialog"
    eyebrow="Database protected"
    title="Balance couldn’t open your encrypted database"
    cover="viewport"
    z={200}
    maxWidth={560}
  >
    <div class="recovery-dialog">
      <p class="recovery-copy">
        Your saved database has not been replaced. The empty workspace behind this message is only a startup
        placeholder—do not enter new data or change sync settings in it.
      </p>
      <p class="database-load-error">{$databaseLoadError}</p>
      <p class="recovery-copy">
        Try again once. If this returns, keep the app installed so its private database and recovery-key file remain
        available for recovery.
      </p>
      <div class="recovery-actions">
        <button class="primary" type="button" on:click={() => window.location.reload()}>Try opening again</button>
      </div>
      {#if isAndroid}
        <div class="database-key-recovery">
          <p class="recovery-copy">
            If Android lost access to its Keystore entry, use the recovery key Balance asked you to save. It is
            verified against the existing database before any stored key file is changed.
          </p>
          <label for="database-recovery-key">Saved database recovery key</label>
          <input
            id="database-recovery-key"
            type="password"
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            bind:value={databaseRecoveryKey}
            disabled={databaseRecoveryBusy}
          />
          <button
            type="button"
            disabled={databaseRecoveryBusy || !databaseRecoveryKey.trim()}
            on:click={() => { void recoverAndroidDatabase() }}
          >{databaseRecoveryBusy ? 'Verifying…' : 'Unlock with recovery key'}</button>
          {#if databaseRecoveryStatus}
            <p class="database-recovery-status" role="status">{databaseRecoveryStatus}</p>
          {/if}
        </div>
      {/if}
    </div>
  </OverlayModal>
{/if}

<LinkContextMenu />

<main
  class="app-shell"
  class:android={isAndroid}
  class:macos-titlebar-overlay={isMac && !isMobile}
  class:sidebar-hidden={viewMaximized}
  class:page-maximized={viewMaximized}
  class:mobile-drawer-dragging={mobileDrawerDragging}
  style={appShellStyle}
  inert={$databaseLoadPending || Boolean($databaseLoadError) || Boolean(celebrationPreview)}
  aria-hidden={$databaseLoadPending || $databaseLoadError || celebrationPreview ? 'true' : undefined}
>
  {#if isMac && !isMobile}
    {#if activeTheme.id === 'iridescent'}
      <div class="iridescent-sidebar-backdrop" aria-hidden="true"></div>
    {/if}
    <div class="macos-titlebar-drag-region" data-tauri-drag-region aria-hidden="true"></div>
  {/if}
  {#if captionVariant === 'windows'}
    <WindowCaption variant="windows" title={WINDOW_CAPTIONS[view].title} icon={WINDOW_CAPTIONS[view].icon} fullscreen={windowFullscreen} controls={!isMobile} />
  {:else if captionVariant === 'mac'}
    <WindowCaption variant="mac" title="Balance" fullscreen={windowFullscreen} controls={!isMobile} />
  {:else if activeTheme.id === 'wiisports'}
    <WiiSportsFrame title={WINDOW_CAPTIONS[view].title} />
  {/if}

  {#if maximizeClickHandoff}
    <button
      class="imax-click-handoff"
      type="button"
      tabindex="-1"
      aria-hidden="true"
      style={`left: ${maximizeClickHandoff.left}px; top: ${maximizeClickHandoff.top}px; width: ${maximizeClickHandoff.width}px; height: ${maximizeClickHandoff.height}px`}
      on:click={leaveViewMaximized}
    ></button>
  {/if}

  {#if viewMaximized}
    <div class="imax-exit-control">
      <ImaxButton active onToggle={(event) => toggleViewMaximized(view, event)} />
    </div>
  {/if}

  <header class="mobile-app-header" aria-label="Mobile app header" data-tauri-drag-region={isMac && !isMobile ? '' : undefined}>
    <div class="mobile-app-header-row" data-tauri-drag-region={isMac && !isMobile ? '' : undefined}>
      <button
        class="mobile-menu-button"
        type="button"
        title="Open navigation"
        aria-label="Open navigation"
        aria-expanded={mobileDrawerOpen}
        aria-controls="primary-sidebar"
        on:pointerdown={previewMobileDrawer}
        on:pointerup={releaseMobileDrawerPress}
        on:pointercancel={cancelMobileDrawerPress}
        on:lostpointercapture={cancelMobileDrawerPress}
        on:click={finishMobileDrawerPress}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
      </button>
      <div class="mobile-app-title" data-tauri-drag-region={isMac && !isMobile ? '' : undefined}>
        <strong data-tauri-drag-region={isMac && !isMobile ? '' : undefined}>{mobileHeaderSelection ? `${selectedItemIds.length} selected` : WINDOW_CAPTIONS[view].title}</strong>
        {#if isTauri() && !$databaseLoadPending && !$databaseLoadError}
          <SyncStatusIndicator onOpenError={openSyncError} />
        {/if}
      </div>
      <div class="mobile-header-actions">
        {#if isMobile && view === 'today' && !mobileHeaderSelection}
          <div class="mobile-day-buttons" role="group" aria-label="Day navigation">
            <button
              class="mobile-header-previous-day-button"
              type="button"
              title="Previous day"
              aria-label="Previous day"
              on:click={() => shiftActivePlanDate(-1)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 6-6 6 6 6" /></svg>
            </button>
            <button
              class="mobile-header-next-day-button"
              type="button"
              title="Next day"
              aria-label="Next day"
              on:click={() => shiftActivePlanDate(1)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m10 6 6 6-6 6" /></svg>
            </button>
          </div>
        {/if}
        {#if isMobile && !mobileHeaderSelection}
          <button
            class="mobile-header-quick-add-button"
            type="button"
            title="Add idea"
            aria-label="Add idea"
            on:click={() => { void openQuickAdd() }}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
          </button>
        {/if}
        {#if isAndroid}
          {#if mobileHeaderSelection}
            <button
              class="mobile-header-copy-button"
              type="button"
              title="Copy selected tasks"
              aria-label="Copy selected tasks"
              on:click={copyAndClearSelectedItems}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="11" height="11" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
            </button>
            <button
              class="mobile-header-delete-button"
              type="button"
              title="Delete selected tasks"
              aria-label="Delete selected tasks"
              on:click={deleteSelectedItems}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6" /></svg>
            </button>
          {/if}
          <button class="mobile-header-undo-button" data-completion-undo-trigger type="button" title="Undo" aria-label="Undo" on:pointerdown|preventDefault on:click={() => { void undoAndOpenDestination() }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 14-5-5 5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H12" /></svg>
          </button>
        {/if}
        <button class="mobile-search-button" type="button" title="Search" aria-label="Search" on:click={openMobileDrawerSearch}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
        </button>
      </div>
    </div>
  </header>

  {#if isMobile && (historyNotice || $redoAvailable)}
    <div class="history-notice" role="status">
      <span>{historyNotice || 'Change undone'}</span>
      {#if $redoAvailable}<button type="button" on:pointerdown|preventDefault on:click={() => { void redoAndOpenDestination() }}>Redo</button>{/if}
    </div>
  {/if}

  <aside
    id="primary-sidebar"
    class="sidebar"
    class:sidebar-hidden={viewMaximized}
    class:mobile-drawer-open={mobileDrawerOpen || mobileDrawerPressing}
    class:mobile-drawer-pressing={mobileDrawerPressing}
    aria-label="Primary navigation drawer"
    aria-hidden={mobileDrawerPressing && !mobileDrawerOpen ? 'true' : undefined}
    inert={mobileDrawerPressing}
    use:ignoreOpeningPress={mobileDrawerOpen}
    bind:this={mobileDrawerEl}
  >
    <div class="sidebar-quick-actions">
      <button
        class="sidebar-search-button"
        class:active={searchOpen}
        type="button"
        title="Search (Alt+C or Cmd/Ctrl+K)"
        aria-label="Search"
        aria-keyshortcuts="Alt+C"
        on:click={openMobileDrawerSearch}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
        <kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('C')}</kbd>
      </button>
      <button
        class="sidebar-add-idea-button"
        type="button"
        title="Add idea (Alt+A)"
        aria-label="Add idea"
        aria-keyshortcuts="Alt+A"
        on:click={() => { void openQuickAdd() }}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
        <kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('A')}</kbd>
      </button>
    </div>

    <div class="sidebar-brand">
      <div class="sidebar-brand-heading">
        <h1>Balance</h1>
        {#if isTauri() && !$databaseLoadPending && !$databaseLoadError}
          <SyncStatusIndicator onOpenError={openSyncError} />
        {/if}
      </div>
      <p class="muted">Focus on what matters today</p>
      {#if sidebarActiveProjects.length}
        <ul class="sidebar-active-projects" aria-label="Active projects">
          {#each sidebarActiveProjects as project (project.id)}
            <li><button type="button" style:--project-color={project.color} data-balance-link={`balance://projects/${project.id}`} on:click={() => openActiveProject(project.id)}><span class="project-dot" aria-hidden="true"></span><span class="sidebar-active-project-name">{project.name}</span></button></li>
          {/each}
        </ul>
      {/if}
      <SituatePills />
    </div>

    <button
      class="mobile-drawer-close-button"
      type="button"
      title="Close navigation"
      aria-label="Close navigation"
      on:click={closeMobileDrawer}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18" /></svg>
    </button>

    <nav
      class="primary-nav"
      aria-label="Primary"
      style:--active-nav-animation-delay={activeNavAnimationDelay}
      bind:this={primaryNavEl}
      use:previewMobileNavigation
    >
      <button data-nav-view="today" aria-current={view === 'today' ? 'page' : undefined} class:active={selectedNavView === 'today'} type="button" title="Today (Alt+T)" aria-keyshortcuts="Alt+T" on:click={() => selectMobileDrawerView('today')}><span class="nav-label"><NavIcon name="today" />Today</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('T')}</kbd></button>
      <button data-nav-view="next" aria-current={view === 'next' ? 'page' : undefined} class:active={selectedNavView === 'next'} type="button" title="Next (Alt+X)" aria-keyshortcuts="Alt+X" on:click={() => selectMobileDrawerView('next')}><span class="nav-label"><NavIcon name="next" />Next</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('X')}</kbd></button>
      <button data-nav-view="templates" aria-current={view === 'templates' ? 'page' : undefined} class:active={selectedNavView === 'templates'} type="button" title="Days (Alt+D)" aria-keyshortcuts="Alt+D" on:click={() => selectMobileDrawerView('templates')}><span class="nav-label"><NavIcon name="templates" />Days</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('D')}</kbd></button>
      <button data-nav-view="listTemplates" aria-current={view === 'listTemplates' ? 'page' : undefined} class:active={selectedNavView === 'listTemplates'} type="button" title="Lists (Alt+E)" aria-keyshortcuts="Alt+E" on:click={() => selectMobileDrawerView('listTemplates')}><span class="nav-label"><NavIcon name="listTemplates" />Lists</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('E')}</kbd></button>
      {#if listHistoryNavigationVisible}
        <button class="nav-child" data-nav-view="lists" aria-current={view === 'lists' ? 'page' : undefined} class:active={selectedNavView === 'lists'} type="button" title="List History (Alt+H)" aria-keyshortcuts="Alt+H" on:click={() => selectMobileDrawerView('lists')}><span class="nav-label"><NavIcon name="lists" />List History</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('H')}</kbd></button>
      {/if}
      <button data-nav-view="notes" aria-current={view === 'notes' ? 'page' : undefined} class:active={selectedNavView === 'notes'} type="button" title="Notes (Alt+N)" aria-keyshortcuts="Alt+N" on:click={() => selectMobileDrawerView('notes')}><span class="nav-label"><NavIcon name="notes" />Notes</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('N')}</kbd></button>
      <button data-nav-view="metrics" aria-current={view === 'metrics' ? 'page' : undefined} class:active={selectedNavView === 'metrics'} type="button" title="Quizzes (Alt+V)" aria-keyshortcuts="Alt+V" on:click={() => selectMobileDrawerView('metrics')}><span class="nav-label"><NavIcon name="metrics" />Quizzes</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('V')}</kbd></button>
      <button data-nav-view="goals" aria-current={view === 'goals' ? 'page' : undefined} class:active={selectedNavView === 'goals'} type="button" title="Goals (Alt+G)" aria-keyshortcuts="Alt+G" on:click={() => selectMobileDrawerView('goals')}><span class="nav-label"><NavIcon name="goals" />Goals</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('G')}</kbd></button>
      <button data-nav-view="projects" aria-current={view === 'projects' || view === 'projectSort' ? 'page' : undefined} class:active={selectedNavView === 'projects' || selectedNavView === 'projectSort'} type="button" title="Projects (Alt+P)" aria-keyshortcuts="Alt+P" on:click={() => { linkedProjectId = ''; selectMobileDrawerView('projects') }}><span class="nav-label"><NavIcon name="projects" />Projects</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('P')}</kbd></button>
      {#if projectHistoryNavigationVisible}
        <button class="nav-child" data-nav-view="projectHistory" aria-current={view === 'projectHistory' ? 'page' : undefined} class:active={selectedNavView === 'projectHistory'} type="button" title="Project History" on:click={() => selectMobileDrawerView('projectHistory')}><span class="nav-label"><NavIcon name="lists" />Project History</span></button>
      {/if}
      <button data-nav-view="ideas" aria-current={view === 'ideas' ? 'page' : undefined} class:active={selectedNavView === 'ideas'} type="button" title="Ideas (Alt+B)" aria-keyshortcuts="Alt+B" on:click={() => selectMobileDrawerView('ideas')}><span class="nav-label"><NavIcon name="ideas" />Ideas</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('B')}</kbd></button>
      <button data-nav-view="situate" aria-current={view === 'situate' ? 'page' : undefined} class:active={selectedNavView === 'situate'} type="button" title="Situate (Alt+Z)" aria-keyshortcuts="Alt+Z" on:click={() => selectMobileDrawerView('situate')}><span class="nav-label"><NavIcon name="situate" />Situate</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('Z')}</kbd></button>
      <button data-nav-view="settings" aria-current={view === 'settings' ? 'page' : undefined} class:active={selectedNavView === 'settings'} type="button" title="Settings (Alt+S)" aria-keyshortcuts="Alt+S" on:click={() => selectMobileDrawerView('settings')}><span class="nav-label"><NavIcon name="settings" />Settings</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('S')}</kbd></button>
      {#if !isAndroid}
        <button
          class="mobile-undo-button"
          data-completion-undo-trigger
          type="button"
          title="Undo"
          aria-label="Undo"
          on:pointerdown|preventDefault
          on:click={() => { void undoAndOpenDestination() }}
        >
          <span class="nav-label"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 14-5-5 5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H12" /></svg>Undo</span>
        </button>
      {/if}
    </nav>

    <div class="sidebar-footer">
      {#if selectedTemplate && view === 'today'}
        <label class="generation-template-field">
          <span>Template</span>
          <select
            value={selectedTemplate.id}
            on:change={(event) => selectDayTemplate(event.currentTarget.value)}
          >
            {#each templates as template (template.id)}
              <option value={template.id}>{template.name || 'Untitled day'}</option>
            {/each}
          </select>
        </label>
      {/if}
      {#if view === 'today'}
        <button
          class="primary generate-day-button"
          type="button"
          title={`${generateButtonLabel} (${primaryShortcutLabel(shiftShortcutLabel('G'))})`}
          aria-keyshortcuts={isMac ? 'Meta+Shift+G' : 'Control+Shift+G'}
          disabled={!canGenerateDisplayedDay}
          on:click={() => { void generateSelectedDay() }}
        ><span>{generateButtonLabel}</span><kbd class="nav-shortcut" aria-hidden="true">{primaryShortcutLabel(shiftShortcutLabel('G'))}</kbd></button>
      {/if}
      <p class="tiny sidebar-stats">
        <span>{$plannerStore.plans.length} saved days</span>
        <span>{activeGoalCount} active goals</span>
      </p>
    </div>
  </aside>

  <button
    class="mobile-drawer-backdrop"
    class:open={mobileDrawerOpen || mobileDrawerPressing || mobileDrawerDragging}
    class:mobile-drawer-pressing={mobileDrawerPressing}
    type="button"
    aria-label="Close navigation"
    tabindex={mobileDrawerOpen ? 0 : -1}
    on:click={closeMobileDrawer}
    use:ignoreOpeningPress={mobileDrawerOpen}
    bind:this={mobileDrawerBackdropEl}
  ></button>

  <div class="content-shell" style={contentShellStyle}>
    {#if navigationMessage}<p class="navigation-link-status" role="status">{navigationMessage}</p>{/if}
    <section
      class="workspace"
      data-balance-link={view === 'templates' && selectedTemplate ? navigationURL('day-template', selectedTemplate.id) : view === 'listTemplates' && selectedListTemplate ? navigationURL('list-template', selectedListTemplate.id) : view === 'metrics' && selectedMetric ? navigationURL('quiz', selectedMetric.id) : navigationURL('page', view)}
      class:notes-view-workspace={view === 'notes'}
      class:settings-workspace={view === 'settings'}
      class:list-template-workspace={view === 'templates' || view === 'listTemplates'}
      class:tree-sticky-workspace={view === 'today' || view === 'lists' || view === 'ideas'}
      class:before-current-day-workspace={view === 'today' && displayedPlanDate < currentDay}
      class:current-day-workspace={view === 'today' && displayedPlanDate === currentDay}
      class:after-current-day-workspace={view === 'today' && displayedPlanDate > currentDay}
      bind:this={workspaceEl}
      on:scroll={handleWorkspaceScroll}
    >
    {#if view === 'next'}
      <NextTaskPanel
        plan={currentDayPlan}
        next={nextTask}
        {goals}
        {listTemplates}
        {metrics}
        {notes}
        onOpenLink={(link, itemId) => currentDayPlan && openLink(link, { container: 'plan', containerId: currentDayPlan.id, itemId }, currentDay)}
        onGoalClick={(goalId) => { void openGoals(goalId) }}
        onComplete={(planId, itemId) => plannerStore.patchPlanItem(planId, itemId, { done: true })}
        onOpenToday={() => openDateInToday(currentDay)}
      />
    {/if}
    <RecentPage retained={$recentPages.includes('today')} active={view === 'today'}>
      <section
        class="day-pane"
        data-balance-link={navigationURL('day', displayedPlanDate)}
        class:before-current-day-pane={displayedPlanDate < currentDay}
        class:current-day-pane={displayedPlanDate === currentDay}
        class:after-current-day-pane={displayedPlanDate > currentDay}
        aria-label="Daily plan"
        aria-current={displayedPlanDate === currentDay ? 'date' : undefined}
      >
        <header class="page-header imax-page-header">
          <div class="day-pane-heading">
            <h2>
              {activePlan?.title ?? formatPlanTitle(displayedPlanDate)}
              {#if editingReminderPlanId && activePlan && editingReminderPlanId === activePlan.id}
                <span class="daily-reminder-prefix">—</span>
                <input
                  bind:this={dailyReminderInput}
                  class="daily-reminder-input"
                  aria-label="Edit daily reminder"
                  value={dailyReminderDraft}
                  on:input={(event) => updateDailyReminder(event.currentTarget.value)}
                  on:blur={() => (editingReminderPlanId = null)}
                  on:keydown={handleDailyReminderKeydown}
                />
              {:else}
                <button
                  class="daily-reminder-button"
                  type="button"
                  title={activePlan ? 'Edit daily reminder' : 'Generate a day before editing the reminder'}
                  on:click={() => { void startDailyReminderEdit(activePlan) }}
                >
                  — {activePlan?.dailyReminder ?? DEFAULT_DAILY_REMINDER}
                </button>
              {/if}
            </h2>
          </div>
          <div class="date-controls" aria-label="Day navigation">
            <ImaxButton active={viewMaximized} onToggle={(event) => toggleViewMaximized('today', event)} />
            <input
              class="date-input today-date-input"
              type="date"
              aria-label="Day date"
              value={displayedPlanDate}
              on:input={(event) => plannerStore.setActivePlanDate(event.currentTarget.value)}
            />
          </div>
        </header>

        <RecentDayPlans plans={$plannerStore.plans} activePlanId={activePlan?.id ?? null} let:plan let:timeWarnings>
          <div class="list-panel" data-plan-item-scope={plan.id}>
                {#if plan.items.length === 0}
                  <p class="empty">No items yet.</p>
                {/if}

                {#each plan.items as item (item.id)}
                  <PlanItemEditor
                    {item}
                    allItems={plan.items}
                    {timeWarnings}
                    planId={plan.id}
                    patchItem={plannerStore.patchPlanItem}
                    patchItemsDone={plannerStore.patchPlanItemsDone}
                    toggleSelectedDone={toggleSelectedPlanItemsDone}
                    splitItem={plannerStore.splitPlanItem}
                    backspaceItemAtStart={plannerStore.backspacePlanItemAtStart}
                    deleteItem={plannerStore.deletePlanItem}
                    deleteItemPreservingChildren={plannerStore.deletePlanItemPreservingChildren}
                    moveItem={movePlanItemFromDrag}
                    moveItemWithinLevel={movePlanItemWithinLevelFromKeyboard}
                    outdentItem={plannerStore.outdentPlanItem}
                    historyRevision={$plannerStore.historyRevision}
                    selectedItemIds={selectedItemIdSet}
                    selectionDragging={selectingItems}
                    mobile={phoneLayout}
                    mobileIndent={isMobile}
                    mobileSelectionMode={phoneLayout && selectedItemIds.length > 0}
                    onSelectionPointerDown={beginItemSelection}
                    onSelectionPointerMove={handleSelectionPointerMove}
                    onSelectionPointerEnter={extendItemSelection}
                    onMobileSelectionStart={startMobileItemSelection}
                    onMobileSelectionToggle={toggleMobileItemSelection}
                    onCopyItem={copyPlanItemFromMenu}
                    onPasteItem={pastePlanItemFromMenu}
                    onCutItem={cutPlanItemFromMenu}
                    onTextShiftArrow={selectItemWithAdjacent}
                    {goals}
                    {goalCompletions}
                    planDate={plan.date}
                    onGoalBadgeClick={focusGoalInRhythm}
                    {insertGoalTask}
                    {listTemplates}
                    {metrics}
                    {notes}
                    onOpenLink={(link, itemId) => openLink(link, { container: 'plan', containerId: plan.id, itemId })}
                    collapsible
                  />
                {/each}

                <button class="add-row" type="button" on:click={() => addRootPlanItemAndFocus(plan.id)}>
                  + Add item
                </button>
              </div>
        </RecentDayPlans>
        {#if !activePlan}
              <div class="empty-state">
                <h3>No plan for this date</h3>
                <p>Choose a template to generate this day, or pick another date.</p>
                {#if templates.length > 0}
                  <div class="day-template-options" role="group" aria-label="Day template">
                    {#each templates as template, index (template.id)}
                      {@const letter = dayTemplateShortcuts[index]}
                      <button
                        class="day-template-option"
                        class:selected={dayGenerationTemplateId === template.id}
                        type="button"
                        aria-keyshortcuts={letter ? `${isMac ? 'Meta' : 'Control'}+Shift+${letter}` : undefined}
                        on:click={() => generateEmptyDay(template.id)}
                      >
                        <span>{template.name || 'Untitled day'}</span>
                        {#if letter}<kbd class="nav-shortcut" aria-hidden="true">{primaryShortcutLabel(shiftShortcutLabel(letter))}</kbd>{/if}
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
        {/if}
      </section>
    </RecentPage>

    <RecentPage retained={$recentPages.includes('templates')} active={view === 'templates'}>
      <header class="page-header">
        <div>
          <h2>Days</h2>
        </div>
      </header>

      {#if templates.length > 0}
        <nav class="template-rail list-template-rail" aria-label="Select day template">
          <TemplateTabs
            {templates}
            selectedId={selectedTemplate?.id ?? ''}
            kind="day"
            untitledLabel="Untitled day"
            newLabel="New day"
            onSelect={selectDayTemplate}
            onCreate={createDayTemplateAndSelect}
            onMove={plannerStore.moveTemplate}
          />
        </nav>
      {/if}

      {#if selectedTemplate}
        <div class="template-panel">
          <label class="field-label" for="template-name">Template name</label>
          <input
            id="template-name"
            class="title-input"
            value={selectedTemplate.name}
            on:input={(event) => plannerStore.renameTemplate(selectedTemplate.id, event.currentTarget.value)}
          />

          <div class="template-list">
            {#each selectedTemplate.items as item (item.id)}
              <TemplateItemEditor
                {item}
                allItems={selectedTemplate.items}
                timeWarnings={selectedTemplateTimeWarnings}
                templateId={selectedTemplate.id}
                patchItem={plannerStore.patchTemplateItem}
                splitItem={plannerStore.splitTemplateItem}
                backspaceOptionAtStart={plannerStore.backspaceTemplateOptionAtStart}
                deleteItem={plannerStore.deleteTemplateItem}
                deleteItemPreservingChildren={plannerStore.deleteTemplateItemPreservingChildren}
                moveItem={plannerStore.moveTemplateItem}
                moveItemWithinLevel={plannerStore.moveTemplateItemWithinLevel}
                outdentItem={plannerStore.outdentTemplateItem}
                addOption={plannerStore.addTemplateOption}
                patchOption={plannerStore.patchTemplateOption}
                deleteOption={plannerStore.deleteTemplateOption}
                historyRevision={$plannerStore.historyRevision}
                selectedItemIds={selectedItemIdSet}
                selectionDragging={selectingItems}
                onSelectionPointerDown={beginItemSelection}
                onSelectionPointerMove={handleSelectionPointerMove}
                onSelectionPointerEnter={extendItemSelection}
                onTextShiftArrow={selectItemWithAdjacent}
                {listTemplates}
                {metrics}
                {notes}
                onOpenLink={(link) => openLink(link, null)}
                listExpansions={$plannerStore.templateListExpansions}
                setListExpansion={plannerStore.setTemplateListExpansion}
                templateQuestions={$plannerStore.templateQuestions}
                setQuestion={plannerStore.setTemplateItemQuestion}
                templateItemConditions={$plannerStore.templateItemConditions}
                setNoActiveProject={plannerStore.setTemplateItemNoActiveProject}
              />
            {/each}
          </div>

          <div class="template-panel-actions">
            <button class="add-row" type="button" on:click={() => plannerStore.addRootTemplateItem(selectedTemplate.id)}>
              + Add template item
            </button>
            <button
              class="ghost danger"
              type="button"
              disabled={templates.length <= 1}
              title={templates.length <= 1 ? 'Keep at least one day template' : 'Delete day template'}
              on:click={() => { void confirmDeleteDayTemplate(selectedTemplate.id, selectedTemplate.name) }}
            >
              Delete day template
            </button>
          </div>
        </div>
      {:else}
        <div class="empty-state">
          <h3>No day templates yet</h3>
          <p>Create one to start generating daily plans.</p>
          <button class="primary" type="button" on:click={createDayTemplateAndSelect}>+ New day template</button>
        </div>
      {/if}
    </RecentPage>

    <RecentPage retained={$recentPages.includes('listTemplates')} active={view === 'listTemplates'}>
      <header class="page-header">
        <div>
          <h2>Lists</h2>
        </div>
        <div class="page-actions">
          {#if selectedListTemplate}
            {@const template = selectedListTemplate}
            <button
              class="page-action"
              type="button"
              title={`View Today's List (${altShortcutLabel('E')})`}
              aria-keyshortcuts="Alt+E"
              on:click={() => openTodaysList(template)}
            >
              <span>View Today's List</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('E')}</kbd>
            </button>
          {/if}
          <button class="page-action" type="button" title={`View List History (${altShortcutLabel('H')})`} aria-keyshortcuts="Alt+H" on:click={openListHistory}>
            <span>View List History</span><kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('H')}</kbd>
          </button>
        </div>
      </header>

      {#if activeListTemplates.length > 0}
        <nav class="template-rail list-template-rail" aria-label="Select list">
          <TemplateTabs
            templates={activeListTemplates}
            selectedId={selectedListTemplate?.id ?? ''}
            kind="list"
            untitledLabel="Untitled list"
            newLabel="New list"
            onSelect={(templateId) => (selectedListTemplateId = templateId)}
            onCreate={createListTemplateAndSelect}
            onMove={plannerStore.moveListTemplate}
          />

          {#if selectedListTemplate}
            <div class="word-cap-bar">
              <span
                class="word-cap-count"
                class:over={selectedListTemplate.maxExpectedWords > 0 &&
                  selectedListWordCount > selectedListTemplate.maxExpectedWords}
              >
                {selectedListWordCount} / {selectedListTemplate.maxExpectedWords || '∞'} expected words ·
                {selectedListTotalWordCount} total words
              </span>
              <div class="word-cap-edit">
                <button
                  class="icon-button"
                  type="button"
                  title={wordCapUnlocked ? 'Lock max word count' : 'Unlock to edit max word count'}
                  aria-label={wordCapUnlocked ? 'Lock max word count' : 'Unlock to edit max word count'}
                  aria-pressed={wordCapUnlocked}
                  on:click={toggleWordCapUnlock}
                >
                  <svg class="word-cap-lock-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                    {#if wordCapUnlocked}
                      <path d="M10.75 6V3.5a2.75 2.75 0 0 0-5.5 0" />
                      <rect x="3.25" y="6.75" width="9.5" height="7.25" rx="1.5" />
                    {:else}
                      <path d="M5.25 6V4.75a2.75 2.75 0 0 1 5.5 0V6" />
                      <rect x="3.25" y="6" width="9.5" height="7.25" rx="1.5" />
                    {/if}
                  </svg>
                </button>
                <label>
                  max
                  <input
                    type="number"
                    min="0"
                    disabled={!wordCapUnlocked}
                    value={selectedListTemplate.maxExpectedWords}
                    on:input={(event) =>
                      plannerStore.setListTemplateMaxWords(selectedListTemplate.id, Number(event.currentTarget.value) || 0)}
                  />
                </label>
              </div>
            </div>
          {/if}
        </nav>
      {/if}

      {#if selectedListTemplate}
        <div class="template-panel">
          <div class="list-timing-bar">
            <label class="list-ideal-time">
              Ideal time
              <input
                type="number"
                min="0"
                inputmode="numeric"
                placeholder="—"
                value={selectedListTemplate.idealMinutes || ''}
                on:input={(event) =>
                  plannerStore.setListTemplateIdealMinutes(selectedListTemplate.id, Number(event.currentTarget.value) || 0)}
              />
              min
            </label>
            <label class="list-shuffle">
              <input
                type="checkbox"
                checked={selectedListTemplate.shuffle ?? false}
                on:change={(event) => plannerStore.setListTemplateShuffle(selectedListTemplate.id, event.currentTarget.checked)}
              />
              Random order
            </label>
            {#if selectedListTiming?.expectedRunMs != null}
              <span
                class="list-typical-time"
                class:over={exceedsIdealMinutes(selectedListTiming.expectedRunMs, selectedListTemplate.idealMinutes)}
              >
                Expected to take {formatDuration(selectedListTiming.expectedRunMs)}
              </span>
            {/if}
          </div>

          {#if showListTrimNudge && selectedListTiming?.expectedRunMs != null}
            <p class="list-trim-nudge" role="status">
              As it stands, this list is expected to take about {formatDuration(selectedListTiming.expectedRunMs)}, longer than
              your {selectedListTemplate.idealMinutes} min ideal. Consider trimming it or increasing the ideal time.
            </p>
          {/if}

          <label class="field-label" for="list-template-name">List name</label>
          <input
            id="list-template-name"
            class="title-input"
            value={selectedListTemplate.name}
            on:input={(event) => plannerStore.renameListTemplate(selectedListTemplate.id, event.currentTarget.value)}
          />

          <div class="template-list">
            {#each selectedListTemplate.items as item (item.id)}
              <ListTemplateItemEditor
                {item}
                currentExpected={selectedListExpectedWordCount}
                templateId={selectedListTemplate.id}
                maxExpectedWords={selectedListTemplate.maxExpectedWords}
                typicalItemMs={selectedListTiming?.typicalItemMs ?? noTypicalItemMs}
                patchItem={plannerStore.patchListTemplateItem}
                splitItem={plannerStore.splitListTemplateItem}
                backspaceItemAtStart={plannerStore.backspaceListTemplateItemAtStart}
                deleteItem={plannerStore.deleteListTemplateItem}
                deleteItemPreservingChildren={plannerStore.deleteListTemplateItemPreservingChildren}
                moveItem={plannerStore.moveListTemplateItem}
                moveItemWithinLevel={plannerStore.moveListTemplateItemWithinLevel}
                outdentItem={plannerStore.outdentListTemplateItem}
                addAlternative={plannerStore.addListTemplateItemAlternative}
                patchAlternative={plannerStore.patchListTemplateItemAlternative}
                deleteAlternative={plannerStore.deleteListTemplateItemAlternative}
                templateQuestions={$plannerStore.templateQuestions}
                setQuestion={plannerStore.setTemplateItemQuestion}
                historyRevision={$plannerStore.historyRevision}
                selectedItemIds={selectedItemIdSet}
                selectionDragging={selectingItems}
                onSelectionPointerDown={beginItemSelection}
                onSelectionPointerMove={handleSelectionPointerMove}
                onSelectionPointerEnter={extendItemSelection}
                onTextShiftArrow={selectItemWithAdjacent}
                {listTemplates}
                {metrics}
                {notes}
                onOpenLink={(link) => openLink(link, null)}
              />
            {/each}
          </div>

          <div class="template-panel-actions">
            <button class="add-row" type="button" on:click={() => plannerStore.addRootListTemplateItem(selectedListTemplate.id)}>
              + Add list item
            </button>
            <button
              class="ghost"
              type="button"
              disabled={selectedListTemplate.items.length < 2}
              on:click={() => plannerStore.shuffleListTemplateItems(selectedListTemplate.id)}
            >
              Shuffle list
            </button>
            <button
              class="ghost"
              class:active={listArchiveOpen}
              type="button"
              aria-expanded={listArchiveOpen}
              aria-controls="list-item-archive"
              on:click={() => (listArchiveOpen = !listArchiveOpen)}
            >
              View Archive
            </button>
            <button
              class="ghost"
              type="button"
              on:click={() => archiveListTemplate(selectedListTemplate.id)}
            >
              Archive list
            </button>
          </div>

          {#if listArchiveOpen}
            <section id="list-item-archive" class="list-item-archive" aria-labelledby="list-item-archive-title">
              <div class="list-item-archive-header">
                <div>
                  <p class="eyebrow">Deleted items</p>
                  <h3 id="list-item-archive-title">Archive</h3>
                </div>
                <span>{selectedArchivedListItems.length} saved</span>
              </div>

              {#if selectedArchivedListItems.length === 0}
                <p class="list-item-archive-empty">Deleted list items will appear here.</p>
              {:else}
                <ul class="list-item-archive-list">
                  {#each selectedArchivedListItems as archived (archived.id)}
                    {@const childCount = archivedListItemChildCount(archived.item)}
                    <li class="list-item-archive-row">
                      <div class="list-item-archive-copy">
                        <strong>{archived.item.text.trim() || 'Untitled list item'}</strong>
                        <span>
                          Deleted <time datetime={archived.archivedDate}>{formatArchivedListItemDate(archived)}</time>
                          {#if childCount > 0}
                            · {childCount} nested item{childCount === 1 ? '' : 's'}
                          {/if}
                        </span>
                      </div>
                      <div class="list-item-archive-actions">
                        <button
                          type="button"
                          on:click={() => plannerStore.restoreArchivedListTemplateItem(selectedListTemplate.id, archived.id)}
                        >Restore</button>
                        <button
                          class="ghost danger"
                          type="button"
                          on:click={() => { void confirmPermanentlyDeleteArchivedListItem(archived) }}
                        >Delete forever</button>
                      </div>
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>
          {/if}
        </div>
      {:else}
        <div class="empty-state">
          <h3>No lists yet</h3>
          <p>{listTemplates.length > 0 ? 'All lists are archived. Unarchive one from List History, or create a new one.' : 'Create one to start building checklists.'}</p>
          <button class="primary" type="button" on:click={createListTemplateAndSelect}>+ New list</button>
        </div>
      {/if}
    </RecentPage>

    <RecentPage retained={$recentPages.includes('lists')} active={view === 'lists'}>
      <header class="page-header list-history-header">
        <div class="list-history-heading">
          <button class="list-history-back" type="button" on:click={openLists}>← Back to Lists</button>
          <div>
            <h2>List History</h2>
            <p class="list-history-date">{formatPlanTitle($plannerStore.activePlanDate)}</p>
          </div>
        </div>
        <div class="date-controls" aria-label="Day navigation">
          <button class="date-nav-button" type="button" aria-label="Previous day" on:click={() => shiftActivePlanDate(-1)}>&lt;</button>
          <button class="date-nav-button" type="button" aria-label="Next day" on:click={() => shiftActivePlanDate(1)}>&gt;</button>
          <input
            class="date-input"
            type="date"
            value={$plannerStore.activePlanDate}
            on:input={(event) => plannerStore.setActivePlanDate(event.currentTarget.value)}
          />
        </div>
      </header>

      {#if listTemplates.length > 0}
        <nav class="template-rail" aria-label="Select list">
          {#each listTemplates as template (template.id)}
            <button
              type="button"
              class="rail-chip"
              class:active={listViewTemplateId === template.id}
              aria-current={listViewTemplateId === template.id}
              on:click={() => (listViewTemplateId = template.id)}
            >
              {template.name || 'Untitled list'}
              {#if template.archivedAt}<span class="rail-chip-archived">Archived</span>{/if}
            </button>
          {/each}
        </nav>
      {/if}

      {#if listViewTemplate?.archivedAt}
        {@const archivedTemplate = listViewTemplate}
        <div class="list-archived-banner" role="status">
          <span>This list is archived and hidden from Lists.</span>
          <button type="button" on:click={() => plannerStore.setListTemplateArchived(archivedTemplate.id, false)}>Unarchive</button>
        </div>
      {/if}

      {#if listTemplates.length === 0}
        <div class="empty-state">
          <h3>No lists yet</h3>
          <p>Create a list first.</p>
          <button class="primary" type="button" on:click={createListTemplateAndSelect}>+ New list</button>
        </div>
      {:else if listViewInstance}
        {@const instance = listViewInstance}
        {@const idealMinutes = listTemplates.find((template) => template.id === instance.listTemplateId)?.idealMinutes}
        {#if idealMinutes}
          <div class="list-view-clock">
            <ListTimeClock items={instance.items} createdAt={instance.createdAt} {idealMinutes} pace={listPace(lists, instance.listTemplateId)} />
          </div>
        {/if}
        <ListPanel
          active={view === 'lists'}
          {instance}
          {listTemplates}
          {metrics}
          {notes}
          escapeClearsSelection
          onOpenLink={(link, itemId) => openLink(link, { container: 'list', containerId: instance.id, itemId })}
          onEditTemplate={(itemId) => editListItemInTemplate(instance, itemId)}
        />
      {:else}
        <div class="empty-state">
          <h3>No list generated for this day</h3>
          <p>Generate this list for {$plannerStore.activePlanDate}.</p>
          <button
            class="primary"
            type="button"
            on:click={() => ensureListForDate(listViewTemplateId, $plannerStore.activePlanDate)}
          >
            Generate list
          </button>
        </div>
      {/if}
    </RecentPage>

    {#if view === 'notes'}
      <header class="page-header imax-page-header notes-page-header">
        <div>
          <h2>Notes</h2>
        </div>
        <div class="page-actions notes-page-actions">
          <button
            class="page-action notes-trash-header-button"
            class:active={notesTrashOpen}
            type="button"
            aria-pressed={notesTrashOpen}
            title={notesTrashOpen ? 'Back to Notes' : 'Open Notes Bin'}
            on:click={() => (notesTrashOpen ? notesPanel?.showNotes() : notesPanel?.openTrash())}
          >Bin</button>
          <ImaxButton active={viewMaximized} onToggle={(event) => toggleViewMaximized('notes', event)} />
        </div>
      </header>
      <div
        class="notes-split"
        class:split={splitOpen}
        class:split-left={splitOpen && noteSplit?.side === 'left'}
        role="presentation"
        bind:this={notesSplitElement}
        on:dragover={dragNoteOverSplit}
        on:dragleave={(event) => { if (!(event.relatedTarget instanceof Node && notesSplitElement?.contains(event.relatedTarget))) noteDropSide = null }}
        on:drop={dropNoteOnSplit}
      >
        <NotesPanel
          bind:this={notesPanel}
          bind:trashOpen={notesTrashOpen}
          notes={allNotes}
          {selectedNoteId}
          {listTemplates}
          {metrics}
          historyRevision={$plannerStore.historyRevision}
          viewStatesByNote={noteViewStatesById}
          onViewStateChange={rememberNoteViewState}
          onSelect={selectPrimaryNote}
          onCreate={plannerStore.addNote}
          onTrash={binNote}
          onAddVersion={plannerStore.addNoteVersion}
          onRenameVersion={plannerStore.renameNoteVersion}
          onTrashVersion={plannerStore.trashNote}
          onRestore={plannerStore.restoreNote}
          onPermanentlyDelete={confirmPermanentlyDeleteNote}
          onLeave={discardUnwrittenNote}
          onEmptyTrash={confirmEmptyNoteTrash}
          onRename={plannerStore.renameNote}
          resurfacing={$plannerStore.noteResurfacing}
          onSetResurfacing={plannerStore.setNoteResurfacing}
          onSetResurfacingReason={plannerStore.setNoteResurfacingReason}
          onAddItem={plannerStore.addRootNoteItem}
          patchItem={plannerStore.patchNoteItem}
          patchItemsDone={plannerStore.patchNoteItemsDone}
          replaceItems={plannerStore.replaceNoteItems}
          onOpenLink={(link) => openLink(link, null)}
          onClosePane={splitOpen ? closePrimaryNotePane : null}
          onNoteDragStart={(noteId) => (draggingNoteId = noteId)}
          onNoteDragEnd={endNoteDrag}
        />
        {#if splitOpen && noteSplit}
          <NotesPanel
            paneId="-split"
            notes={allNotes}
            selectedNoteId={noteSplit.noteId}
            {listTemplates}
            {metrics}
            historyRevision={$plannerStore.historyRevision}
            viewStatesByNote={noteViewStatesById}
            onViewStateChange={rememberNoteViewState}
            onSelect={selectSplitNote}
            onCreate={plannerStore.addNote}
            onTrash={binSplitNote}
            onAddVersion={plannerStore.addNoteVersion}
            onRenameVersion={plannerStore.renameNoteVersion}
            onTrashVersion={plannerStore.trashNote}
            onRestore={plannerStore.restoreNote}
            onPermanentlyDelete={confirmPermanentlyDeleteNote}
            onLeave={discardUnwrittenNote}
            onEmptyTrash={confirmEmptyNoteTrash}
            onRename={plannerStore.renameNote}
            resurfacing={$plannerStore.noteResurfacing}
            onSetResurfacing={plannerStore.setNoteResurfacing}
            onSetResurfacingReason={plannerStore.setNoteResurfacingReason}
            onAddItem={plannerStore.addRootNoteItem}
            patchItem={plannerStore.patchNoteItem}
            patchItemsDone={plannerStore.patchNoteItemsDone}
            replaceItems={plannerStore.replaceNoteItems}
            onOpenLink={(link) => openLink(link, null)}
            onClosePane={() => (noteSplit = null)}
            onNoteDragStart={(noteId) => (draggingNoteId = noteId)}
            onNoteDragEnd={endNoteDrag}
          />
        {/if}
        {#if draggingNoteId && noteDropSide && !notesTrashOpen}
          <div class="notes-split-drop" class:right={noteDropSide === 'right'} aria-hidden="true"></div>
        {/if}
      </div>
    {/if}

    {#if view === 'metrics'}
      <header class="page-header">
        <div>
          <h2>Quizzes</h2>
        </div>
        {#if metrics.length > 0}
          <div class="page-actions">
            {#if selectedMetric}
              {@const metric = selectedMetric}
              <button
                class="page-action"
                type="button"
                on:click={() => (metricOverlay = { metricId: metric.id, date: currentDay, opener: null })}
              >
                Take Today's Quiz
              </button>
            {/if}
            <button class="page-action" type="button" on:click={openImportModal}>Import past data</button>
          </div>
        {/if}
      </header>

      {#if metrics.length > 0}
        <nav class="template-rail metric-rail" aria-label="Select quiz">
          {#each activeMetrics as metric (metric.id)}
            <button
              type="button"
              class="rail-chip"
              class:active={selectedMetric?.id === metric.id}
              aria-current={selectedMetric?.id === metric.id}
              data-metric-tab-id={metric.id}
              on:click={() => (selectedMetricId = metric.id)}
            >
              {metric.name || 'Untitled quiz'}
            </button>
          {/each}
          <button type="button" class="rail-chip dashed-edge" on:click={createMetricAndSelect}>New quiz</button>
          {#if archivedMetrics.length > 0}
            <button
              type="button"
              class="rail-chip"
              aria-expanded={archivedMetricsOpen}
              on:click={() => (archivedMetricsOpen = !archivedMetricsOpen)}
            >
              Archived ({archivedMetrics.length})
            </button>
          {/if}
          {#if archivedMetricsOpen}
            {#each archivedMetrics as metric (metric.id)}
              <button
                type="button"
                class="rail-chip"
                class:active={selectedMetric?.id === metric.id}
                aria-current={selectedMetric?.id === metric.id}
                data-archived-metric-tab-id={metric.id}
                on:click={() => (selectedMetricId = metric.id)}
              >
                {metric.name || 'Untitled quiz'}
                <span class="rail-chip-archived">Archived</span>
              </button>
            {/each}
          {/if}
        </nav>
      {/if}

      {#if !selectedMetric}
        <div class="empty-state">
          <h3>No quizzes yet</h3>
          <p>{metrics.length > 0 ? 'All quizzes are archived. Unarchive one from Archived, or create a new one.' : 'Create a quiz to start gathering data, one question at a time.'}</p>
          <button class="primary" type="button" on:click={createMetricAndSelect}>+ New quiz</button>
        </div>
      {:else}
        {@const metric = selectedMetric}
        {#if metric.archivedAt}
          <div class="list-archived-banner" role="status">
            <span>This quiz is archived and hidden from Quizzes.</span>
            <div class="archived-banner-actions">
              <button type="button" on:click={() => plannerStore.setMetricArchived(metric.id, false)}>Unarchive</button>
              <button class="danger-text" type="button" on:click={() => { void confirmDeleteArchivedMetric(metric) }}>Delete</button>
            </div>
          </div>
        {/if}
        <div class="metric-list">
          <div class="metric-card">
            <div class="metric-card-header">
              <input
                class="title-input"
                value={metric.name}
                aria-label="Quiz name"
                on:input={(event) => plannerStore.renameMetric(metric.id, event.currentTarget.value)}
              />
              {#if !metric.archivedAt}
                <button class="ghost" type="button" on:click={() => archiveMetric(metric.id)}>Archive quiz</button>
              {/if}
            </div>

            <div class="metric-question-list" role="list" aria-label="Quiz questions">
              {#each metric.questions as question (question.id)}
                <MetricQuestionEditor
                  metricId={metric.id}
                  {question}
                  questionIds={metric.questions.map((candidate) => candidate.id)}
                  historyRevision={$plannerStore.historyRevision}
                  patchQuestion={plannerStore.patchMetricQuestion}
                  splitQuestion={plannerStore.splitMetricQuestion}
                  deleteQuestion={plannerStore.deleteMetricQuestion}
                  moveQuestion={plannerStore.moveMetricQuestion}
                />
              {/each}
            </div>
            <button class="add-row" type="button" on:click={() => addMetricQuestionAndFocus(metric.id)}>+ Add question</button>

            {#each metric.questions as question (question.id)}
              {@const graph = buildGraph(metric, question)}
              {#if graph}
                <div class="metric-graph-block">
                  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions -->
                  <h4 on:click={(event) => openClickedLink(event, (link) => openLink(link, null))}>{@html sanitizeInlineHTML(question.html || escapeHTML(question.prompt || 'Untitled question'))}</h4>
                  <MetricGraph type={graph.type} points={graph.points} />
                </div>
              {/if}
            {/each}
          </div>
        </div>
      {/if}
    {/if}

    {#if view === 'projectSort' && !$databaseLoadPending && !$databaseLoadError}
      <ProjectSortPage
        bind:this={sortPage}
        linkedId={sortLinkId}
        onBack={openProjects}
        maximized={viewMaximized}
        onToggleImax={(event) => toggleViewMaximized('projectSort', event)}
      />
    {/if}

    {#if view === 'projects' || view === 'projectHistory'}
      <ProjectsPanel
        bind:this={projectsPanel}
        searchShortcutLabel={isMac ? '⌘F' : 'Ctrl+F'}
        projects={$plannerStore.projects}
        {linkedProjectId}
        bind:openProjectId
        selection={{
          ids: selectedItemIdSet,
          dragging: selectingItems,
          onPointerDown: beginItemSelection,
          onPointerMove: handleSelectionPointerMove,
          onPointerEnter: extendItemSelection,
          onMobileStart: startMobileItemSelection,
          onMobileToggle: toggleMobileItemSelection,
          onShiftArrow: selectItemWithAdjacent,
          toggleDone: toggleSelectedPlanItemsDone,
        }}
        moveItem={movePlanItemFromDrag}
        moveItemWithinLevel={movePlanItemWithinLevelFromKeyboard}
        onCopyItem={copyPlanItemFromMenu}
        onPasteItem={pastePlanItemFromMenu}
        onCutItem={cutPlanItemFromMenu}
        mobile={phoneLayout}
        {listTemplates}
        {metrics}
        {notes}
        now={projectClock}
        showingHistory={view === 'projectHistory'}
        onSort={() => { sortLinkId = ''; view = 'projectSort' }}
        onShowHistory={openProjectHistory}
        onHideHistory={openProjects}
        onPick={() => void askProjectPick(todayISO())}
        onOpenLink={(link) => openLink(link, null)}
      />
    {/if}

    {#if view === 'ideas'}
      <IdeasPanel
        bind:this={ideasPanel}
        groups={$plannerStore.ideaBuckets}
        voiceClips={$plannerStore.voiceClips}
        {listTemplates}
        {metrics}
        {notes}
        mobile={phoneLayout}
        activeGroup={activeIdeaGroup}
        findOpen={documentFindOpen}
        onSelectGroup={showIdeaGroup}
        onOpenLink={(link, itemId) => openLink(link, null)}
        onImport={() => (ideaImportOpen = true)}
        onReview={() => { void startIdeaReview(activeIdeaGroup === 'possible' ? 'possible' : 'genuine') }}
        onSortPropositions={sortPropositions}
        onCopyItem={(groupId, itemId) => copyIdeaFromMenu(groupId, itemId)}
        onCutItem={(groupId, itemId) => copyIdeaFromMenu(groupId, itemId, true)}
        onPasteItem={pasteIdeaFromMenu}
      />
    {/if}

    {#if view === 'goals'}
      <header class="page-header">
        <div>
          <h2>Goals</h2>
        </div>
        <div class="page-actions goals-header-actions">
          <button
            class="page-action"
            type="button"
            title={`Stats (${primaryShortcutLabel('S')})`}
            aria-keyshortcuts={isMac ? 'Meta+S' : 'Control+S'}
            on:click={() => (goalStatsOpen = true)}
          >
            <span>Stats</span><kbd class="nav-shortcut" aria-hidden="true">{primaryShortcutLabel('S')}</kbd>
          </button>
          <button
            class="page-action"
            type="button"
            title="Copy goals as a note list"
            disabled={goals.length === 0}
            on:click={() => { void copyGoalsAsNote() }}
          >
            {goalsCopyState === 'copied' ? 'Copied' : goalsCopyState === 'failed' ? 'Copy failed' : 'Copy'}
          </button>
          <input
            class="goal-search-input"
            type="search"
            aria-label="Search goals"
            placeholder={`Search goals… (${isMac ? '⌘F' : 'Ctrl+F'})`}
            bind:this={goalSearchInput}
            bind:value={goalSearch}
          />
        </div>
      </header>

      <div class="goal-create-panel">
        <div class="goal-create-intro">
          <h3>Add a goal</h3>
          <p>It completes automatically when a checked daily-plan item contains any matching word or phrase.</p>
        </div>
        <label class="goal-name-field">
          <span>Name</span>
          <RichTextEditor
            className="goal-rules-editor"
            kind="goal-name"
            inputId="new-goal-name"
            placeholder="Strenuous exercise"
            html={newGoalNameHtml}
            text={newGoalName}
            ariaLabel="New goal name"
            revision={$plannerStore.historyRevision + newGoalFormResets}
            singleLine
            onKeyDown={(_editor, event) => {
              if (event.key !== 'Enter' || event.isComposing) return
              event.preventDefault()
              addGoal()
            }}
            onChange={(html, text) => {
              newGoalNameHtml = html
              newGoalName = text
            }}
          />
        </label>
        <label class="goal-cadence-field">
          <span>Every</span>
          <div>
            <input aria-label="New goal cadence days" type="number" min="1" max="3650" bind:value={newGoalCadenceDays} />
            <span>days</span>
          </div>
        </label>
        <label class="goal-terms-field">
          <span>Matches any</span>
          <RichTextEditor
            className={`goal-rules-editor${newGoalNameMismatch ? ' goal-rules-editor-mismatch' : ''}`}
            kind="goal-match-terms"
            inputId="new-goal-match-terms"
            placeholder="lift, swim, bike"
            html={newGoalTermsHtml}
            text={newGoalTerms}
            ariaLabel="New goal matching terms"
            revision={$plannerStore.historyRevision + newGoalFormResets}
            onKeyDown={(_editor, event) => {
              if (event.key !== 'Enter' || event.isComposing) return
              event.preventDefault()
              addGoal()
            }}
            onChange={(html, text) => {
              newGoalTermsHtml = html
              newGoalTerms = text
            }}
          />
          {#if newGoalNameMismatch}
            <small class="goal-name-match-warning" role="status">Goal name doesn’t match any term, so its inserted item won’t match.</small>
          {/if}
        </label>
        <button
          class="primary goal-add-button"
          type="button"
          style={`--goal-hue: ${newGoalHue}`}
          on:click={addGoal}
        >Add goal</button>
        {#if goalFormStatus}
          <p class="goal-form-status">{goalFormStatus}</p>
        {/if}
      </div>

      <div class="goal-list">
        {#each groupedFilteredGoals as goal (goal.id)}
          {@const active = isGoalActiveOnDate(goal, currentDay)}
          {@const goalCompletionHistory = goalCompletions.filter((completion) => completion.goalId === goal.id)}
          {@const completionCount = goalCompletionHistory.length}
          {@const daysUntilDue = goalDaysUntilLapse(goal, goalCompletionHistory, currentDay)}
          {@const firstPeriod = goal.activityPeriods[0]}
          {#if !active && goal.id === archivedFilteredGoals[0]?.id}
            <h3 class="goal-archive-title">Archive</h3>
          {/if}
          <!-- The card's pointer-only background action complements its accessible child controls. -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
          <article
            class="goal-card"
            class:archived={!active}
            class:goal-card-focus={highlightedGoalCardId === goal.id}
            data-goal-id={goal.id}
            style={`--goal-hue: ${goal.hue}; --goal-lightness-shift: ${goalLightnessShift(goal.lightness)}%`}
            on:click={(event) => handleGoalCardBackgroundClick(event, goal.id, active)}
          >
            <div class="goal-card-accent"></div>
            <div class="goal-card-main">
              <div class="goal-card-title-row">
                <RichTextEditor
                  className="goal-name-input"
                  kind="goal-name"
                  inputId={`goal-name:${goal.id}`}
                  html={goal.nameHtml}
                  text={goal.name}
                  ariaLabel={`Goal name: ${goal.name}`}
                  revision={$plannerStore.historyRevision}
                  singleLine
                  onFocusChange={setGoalNameEditing}
                  onInternalLinkClick={(link) => openLink(link, null)}
                  onChange={(html, text) => plannerStore.patchGoal(goal.id, { name: text, nameHtml: html })}
                />
                <GoalCopyButton name={goal.name} />
                <span class:active class="goal-state">{active ? 'Active' : 'Archived'}</span>
              </div>
              <div class="goal-card-fields">
                <div class="goal-field goal-cadence-field">
                  <span>Complete every</span>
                  <div>
                    <input
                      aria-label={`Cadence days for ${goal.name}`}
                      type="number"
                      min="1"
                      max="3650"
                      value={goal.cadenceDays}
                      on:change={(event) => plannerStore.patchGoal(goal.id, { cadenceDays: Number(event.currentTarget.value) })}
                    />
                    <span>days</span>
                  </div>
                </div>
                {#if firstPeriod}
                  <div class="goal-field goal-start-field">
                    <span>Started on</span>
                    <input
                      aria-label={`Start date for ${goal.name}`}
                      type="date"
                      value={firstPeriod.startDate}
                      max={firstPeriod.endDate ?? undefined}
                      on:change={(event) => {
                        const value = event.currentTarget.value
                        if (value) plannerStore.setGoalStartDate(goal.id, value)
                        else event.currentTarget.value = firstPeriod.startDate
                      }}
                    />
                  </div>
                {/if}
                <label class="goal-field goal-rules-field">
                  <span>A checked item matches any of</span>
                  <RichTextEditor
                    className={`goal-rules-editor${!goalNameMatchesAnyTerm(goal.name, goal.matchTerms) ? ' goal-rules-editor-mismatch' : ''}`}
                    kind="goal-match-terms"
                    inputId={`goal-match-terms:${goal.id}`}
                    html={goal.matchTermsHtml}
                    text={goal.matchTerms.join(', ')}
                    ariaLabel={`Matching terms for ${goal.name}`}
                    revision={$plannerStore.historyRevision}
                    onChange={(html, text) => plannerStore.patchGoal(goal.id, {
                      matchTerms: parseMatchTerms(text),
                      matchTermsHtml: html,
                    })}
                  />
                  {#if !goalNameMatchesAnyTerm(goal.name, goal.matchTerms)}
                    <small class="goal-name-match-warning" role="status">Goal name doesn’t match any term, so its inserted item won’t match.</small>
                  {/if}
                </label>
                <GoalRecentHistory
                  {goal}
                  completions={goalCompletionHistory}
                  currentDate={currentDay}
                  onOpenDate={openDateInToday}
                />
              </div>
            </div>
            <div class="goal-card-actions">
              <button
                type="button"
                on:click={() => plannerStore.setGoalActive(goal.id, !active)}
              >
                {active ? 'Archive' : 'Reactivate'}
              </button>
              {#if !active}
                <button class="danger-text" type="button" on:click={() => { void confirmDeleteArchivedGoal(goal.id, goal.name) }}>Delete</button>
              {/if}
            </div>
            <div class="goal-card-footer">
              <p class="goal-card-meta">
                {completionCount} saved completion{completionCount === 1 ? '' : 's'}
              </p>
              {#if daysUntilDue !== null}
                <p class="goal-card-meta goal-card-due" class:overdue={daysUntilDue < 0}>{goalDueLabel(daysUntilDue)}</p>
              {/if}
            </div>
          </article>
        {:else}
          <div class="empty-state">
            {#if goalSearch.trim()}
              <h3>No goals match “{goalSearch.trim()}”</h3>
              <p>Try a different word, or clear the search to see every goal.</p>
            {:else}
              <h3>No goals yet</h3>
              <p>Add one above. Matching starts immediately for completed items on recent plans.</p>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if view === 'situate'}<SituatePanel />{/if}
    <SituateQuiz />
    <SituateMissed />
    <SituateReminder />
    <SituateExtensionSetup />
    {#if view === 'settings'}
      <header class="page-header">
        <div>
          <h2>Settings</h2>
        </div>
      </header>

      <div class="settings-panel">
        {#if windowsChrome}<ControlPanelTasks />{/if}
        <section class="settings-section" data-cp="theme">
          <div>
            <h3>Color theme</h3>
            <p>Pick a theme based on your mood. Each theme adapts to the appearance selected below.</p>
          </div>

          <div class="theme-options-stack">
            <div class="theme-grid" role="group" aria-label="Color theme">
              {#each THEME_OPTIONS as theme (theme.id)}
                <div
                  class="theme-option"
                  class:active={themeId === theme.id}
                  class:has-schedule={theme.id === 'random' && themeId !== 'random'}
                >
                  <button
                    type="button"
                    class="theme-option-select"
                    aria-pressed={themeId === theme.id}
                    on:click={() => updateTheme(theme.id)}
                  >
                    <span class="theme-swatches" aria-hidden="true">
                      {#each theme.swatches as swatch}
                        <span style={`--theme-swatch: ${swatch}`}></span>
                      {/each}
                    </span>
                    <span class="theme-option-copy">
                      <strong>{theme.name}</strong>
                      <small>{theme.description}</small>
                    </span>
                    <span class="theme-selected-mark" aria-hidden="true">✓</span>
                  </button>
                  {#if theme.id === 'random' && themeId !== 'random'}
                    <button
                      type="button"
                      class="random-theme-schedule"
                      class:scheduled={randomThemeScheduled}
                      aria-pressed={randomThemeScheduled}
                      on:click={toggleRandomThemeSchedule}
                    >
                      {randomThemeScheduled ? 'Cancel start' : 'Start tomorrow'}
                    </button>
                  {/if}
                </div>
              {/each}
            </div>

            <ThemeTaskPreview mobile={phoneLayout} />
          </div>
        </section>

        <section class="settings-section" data-cp="appearance">
          <div>
            <h3>Appearance</h3>
            <p>Choose how Balance looks on this device.</p>
          </div>

          <div class="color-scheme-grid" role="group" aria-label="Appearance">
            {#each COLOR_SCHEME_OPTIONS as option (option.id)}
              <div
                class="color-scheme-option-shell"
                class:has-schedule={option.id === 'system' && colorSchemePreference !== 'system'}
              >
                <button
                  type="button"
                  class="color-scheme-option"
                  class:active={colorSchemePreference === option.id}
                  aria-pressed={colorSchemePreference === option.id}
                  on:click={() => updateColorScheme(option.id)}
                >
                  <span class={`color-scheme-swatch ${option.id}`} aria-hidden="true"></span>
                  <span class="color-scheme-option-copy">
                    <strong>{option.name}</strong>
                    <small>{option.description}</small>
                  </span>
                  <span class="theme-selected-mark" aria-hidden="true">✓</span>
                </button>
                {#if option.id === 'system' && colorSchemePreference !== 'system'}
                  <button
                    type="button"
                    class="random-theme-schedule color-scheme-schedule"
                    class:scheduled={systemColorSchemeScheduled}
                    aria-pressed={systemColorSchemeScheduled}
                    on:click={toggleSystemColorSchemeSchedule}
                  >
                    {systemColorSchemeScheduled ? 'Cancel start' : 'Start tomorrow'}
                  </button>
                {/if}
              </div>
            {/each}
          </div>
        </section>

        <section class="settings-section" data-cp="messages">
          <div>
            <h3>Opening messages</h3>
            <p>
              Add or remove messages, one per line. Balance picks a different one every 10 seconds while your database
              opens. Leave this empty to show only the opening status.
            </p>
          </div>

          <label class="loading-messages-control">
            <span>Messages</span>
            <textarea
              aria-label="Database opening messages"
              rows="3"
              value={databaseLoadingMessagesDraft}
              on:input={(event) => updateDatabaseLoadingMessages(event.currentTarget.value)}
              on:blur={finishEditingDatabaseLoadingMessages}
            ></textarea>
          </label>

          <div class="settings-actions">
            <button type="button" on:click={resetDatabaseLoadingMessages}>Restore defaults</button>
          </div>
        </section>

        {#if isMac && !isMobile && isTauri()}
          <section class="settings-section" data-cp="widget">
            <div>
              <h3>Widget visibility</h3>
              <p>
                When enabled, Balance hides your tasks on the widget after 15 minutes, to help you focus on life outside of day planning.
              </p>
            </div>

            <label class="widget-privacy-control">
              <input
                type="checkbox"
                checked={widgetHideContentAfterClose}
                disabled={!widgetPrivacySettingsReady || widgetPrivacySettingsBusy}
                on:change={(event) => { void updateWidgetHideContentAfterClose(event.currentTarget.checked) }}
              />
              <span>
                <strong>Hide widget content 15 minutes after Balance closes</strong>
              </span>
            </label>

            {#if widgetPrivacySettingsStatus}
              <p class:error={widgetPrivacySettingsStatusIsError} class="export-status">
                {widgetPrivacySettingsStatus}
              </p>
            {/if}
          </section>
        {/if}

        <SyncPanel />

        <section class="settings-section" data-cp="completed">
          <div>
            <h3>Completed item colors</h3>
            <p>Fine-tune the checkbox and checked-row colors, or keep them matched to your theme.</p>
          </div>

          <div class="done-tint-row">
            <div class="completed-color-controls">
              <div class="done-tint-control">
                <span class="color-control-label">Checkbox</span>
                <GoalColorPicker
                  hue={checkboxPickerColor.hue}
                  lightness={checkboxPickerColor.lightness}
                  ariaLabel="Checked checkbox color"
                  mobile={phoneLayout}
                  onChange={updateCheckboxColorFromPicker}
                />
                <input
                  class="done-tint-hex"
                  type="text"
                  aria-label="Checked checkbox hex code"
                  spellcheck="false"
                  maxlength="7"
                  value={checkboxColorHex}
                  on:change={(event) => updateCheckboxColor(event.currentTarget.value)}
                />
              </div>

              <div class="done-tint-control">
                <span class="color-control-label">Row tint</span>
                <GoalColorPicker
                  hue={doneTintPickerColor.hue}
                  lightness={doneTintPickerColor.lightness}
                  ariaLabel="Completed item tint color"
                  mobile={phoneLayout}
                  onChange={updateDoneTintFromPicker}
                />
                <input
                  class="done-tint-hex"
                  type="text"
                  aria-label="Completed item tint hex code"
                  spellcheck="false"
                  maxlength="7"
                  value={doneTintHex}
                  on:change={(event) => updateDoneTint(event.currentTarget.value)}
                />
              </div>
            </div>

            <div class="done-tint-preview plan-row done" aria-label="Example completed item">
              <input class="check" type="checkbox" checked disabled aria-label="Example checked checkbox" />
              <span class="item-text done">Dress up in a porcupine suit</span>
            </div>
          </div>

          <div class="settings-actions">
            <button type="button" disabled={!doneTintColor && !checkboxColor} on:click={resetCompletedItemColors}>Match theme</button>
          </div>
        </section>

        <CelebrationSettings
          onPreview={(id) => { void startCelebrationPreview(id) }}
        />

        {#if isMac && !isMobile}
          <section class="settings-section" data-cp="key">
            <div>
              <h3>Database encryption key</h3>
              <p>
                Replace the key used by the live encrypted database. Balance verifies a complete newly encrypted copy
                before switching, and retains the previous key in Keychain so backups from before the rotation remain
                recoverable.
              </p>
            </div>

            <div class="settings-actions">
              <button
                type="button"
                disabled={!isTauri() || recoveryKeyRotationBusy || databaseCompactionBusy || recoveryBusy}
                on:click={() => { void rotateRecoveryKey() }}
              >
                {recoveryKeyRotationBusy ? 'Rotating and verifying…' : 'Rotate database key'}
              </button>
            </div>

            {#if recoveryKeyRotationStatus}
              <p class:error={recoveryKeyRotationStatusIsError} class="export-status">
                {recoveryKeyRotationStatus}
              </p>
            {/if}
          </section>
        {/if}

        <section class="settings-section" data-cp="recovery">
          <div>
            <h3>Recovery &amp; diagnostics</h3>
            {#if isTauri()}
              <p>
                Balance continuously bounds undo and sync history, creates a verified encrypted backup after the first
                change each day, and reclaims file space only when enough unused pages accumulate.
              </p>
            {:else}
              <p>Restore removed items or earlier states and inspect database history. Automatic housekeeping runs in the installed app.</p>
            {/if}
          </div>

          {#if isTauri()}
            <p class="export-status">
              Last physical optimization: {formatMaintenanceTimestamp(databaseMaintenanceStatus?.lastCompletedAt)}
              · {formatDatabaseBytes(databaseMaintenanceStatus?.reclaimableBytes ?? 0)} currently reclaimable
            </p>
          {/if}

          <div class="settings-actions">
            <button type="button" on:click={() => { void openRecoveryPanel() }}>
              Open recovery &amp; diagnostics
            </button>
            {#if isTauri()}
              <button type="button" data-freeze-report-export disabled={freezeReportBusy} on:click={exportFreezeReport}>
                {freezeReportBusy ? 'Preparing report…' : 'Export freeze report'}
              </button>
            {/if}
          </div>
        </section>

        {#if isTauri()}
          <p class="export-status">If Balance freezes, force quit and reopen it, then export the report here. It includes recent responsiveness and lifecycle events, without task text, keys, or database contents.</p>
          {#if freezeReportStatus}<p class="export-status" role="status">{freezeReportStatus}</p>{/if}
        {/if}

        <section class="settings-section" data-cp="export">
          <div>
            <h3>Manual export</h3>
            <p>Save a portable copy of your plans, templates, goals, and operation log.</p>
          </div>

          <div class="export-panel">
            {#if !isMobile}
              <div>
                <h4>Canonical JSON</h4>
                <p>Full app state for restore or migration.</p>
                <button class="primary" type="button" on:click={downloadJSON}>Export JSON</button>
              </div>
            {/if}

            <div>
              <h4>Readable HTML</h4>
              <p>A simple document with every saved daily plan.</p>
              <button type="button" on:click={downloadHTML}>Export HTML</button>
            </div>
          </div>

          {#if exportStatusIsError && exportStatus}
            <p class:error={exportStatusIsError} class="export-status">{exportStatus}</p>
          {:else if exportSavedPath}
            <p class="export-status">
              Saved to
              <button class="path-link" type="button" on:click={revealSavedExport}>{exportSavedPath}</button>
            </p>
          {:else if exportStatus}
            <p class:error={exportStatusIsError} class="export-status">{exportStatus}</p>
          {/if}
        </section>

        <section class="settings-section" data-cp="folder">
          <div>
            <h3>Export folder</h3>
            {#if isTauri()}
              <p>
                {exportSettings?.usesDefaultExportDirectory
                  ? 'Using the default downloads folder.'
                  : 'Using a custom folder.'}
              </p>
            {:else}
              <p>Browser preview exports use the browser download location.</p>
            {/if}
          </div>

          <div class="path-row">
            <span>{exportSettings?.exportDirectory ?? 'Browser downloads'}</span>
          </div>

          {#if isTauri()}
            <div class="settings-actions">
              <button class="primary" type="button" disabled={exportSettingsBusy} on:click={chooseExportDirectory}>
                Choose folder
              </button>
              <button
                type="button"
                disabled={exportSettingsBusy || Boolean(exportSettings?.usesDefaultExportDirectory)}
                on:click={resetExportDirectory}
              >
                Reset to downloads
              </button>
            </div>
          {/if}
        </section>

        {#if buildInfo}
          <section class="settings-section" data-cp="about">
            <div>
              <h3>About</h3>
              <p>The version and source commit this build came from.</p>
            </div>

            <div class="path-row">
              <span>Balance {buildInfo.version} · {buildInfo.commit}</span>
              {#if latestUpdate}
                <button type="button" disabled={updateInstallState !== 'idle'} on:click={() => { if (latestUpdate) void openLatestUpdate(latestUpdate) }}>
                  {updateInstallState === 'downloading' ? 'Downloading…' : updateInstallState === 'installing' ? 'Installing…' : `Update to ${latestUpdate.version}`}
                </button>
              {:else}
                <button type="button" disabled={updateCheckState === 'checking'} on:click={() => { void checkForUpdateNow() }}>
                  {updateCheckState === 'checking' ? 'Checking…' : updateCheckState === 'current' ? 'Up to date' : 'Check for updates'}
                </button>
              {/if}
            </div>
            {#if isAndroid && latestUpdate && updateInstallError}
              <p class="export-status error">{updateInstallError}</p>
            {:else if updateCheckState === 'error'}
              <p class="export-status error">{updateCheckError}</p>
            {/if}
          </section>
        {/if}
      </div>

      {#if exportSettingsStatus}
        <p class:error={exportSettingsStatusIsError} class="export-status">{exportSettingsStatus}</p>
      {/if}
    {/if}
    </section>

    <!-- The native startup store contains seed goals until hydration succeeds. -->
    <RecentPage retained={!$databaseLoadPending && !$databaseLoadError && $recentPages.includes('today') && (goalRhythmVisible || viewMaximized)} active={view === 'today'}>
      <GoalHistoryPanel
        goals={renderedRhythmGoals}
        completions={renderedRhythmCompletions}
        incompleteDates={renderedRhythmIncompleteDates}
        viewedDate={renderedRhythmDate}
        visible={goalRhythmVisible && view === 'today'}
        onOpenGoals={openGoals}
        onOpenDate={openDateInToday}
        onResizeStart={startGoalHistoryResize}
        onHide={hideGoalRhythm}
        hideShortcutLabel={isMobile ? null : altShortcutLabel('K')}
        scrollRequest={goalRhythmScrollRequest}
      />
    </RecentPage>

    {#if listOverlayInstance && listOverlayView && $recentPages.includes(listOverlayView)}
      {#key listOverlay}
      {@const instance = listOverlayInstance}
      {@const template = listTemplates.find((candidate) => candidate.id === instance.listTemplateId)}
      {@const completion = planItemCompletion(instance.items)}
      <OverlayModal linkURL={navigationURL('list', instance.id)} active={listOverlayVisible} title={template?.name ?? 'List'} z={60} onClose={() => (listOverlay = null)}>
        <div slot="header-middle" class="list-overlay-status">
          <ProgressBar done={completion.done} total={completion.total} label="List completion" />
          {#if template?.idealMinutes}
            <ListTimeClock
              items={instance.items}
              createdAt={instance.createdAt}
              idealMinutes={template.idealMinutes}
              pace={listPace(lists, instance.listTemplateId)}
            />
          {/if}
        </div>
        <ListPanel
          active={listOverlayVisible}
          bind:this={overlayListPanel}
          {instance}
          {listTemplates}
          {metrics}
          {notes}
          bind:selectedItemId={selectedListOverlayItemIdsByList[instance.id]}
          initialScrollTop={listOverlayScrollTopsByList[instance.id] ?? null}
          initialBottomCollapse={listOverlayBottomCollapsesByList[instance.id] ?? 0}
          onScrollTopChange={(scrollTop) => {
            listOverlayScrollTopsByList = { ...listOverlayScrollTopsByList, [instance.id]: scrollTop }
          }}
          onBottomCollapseSettled={(pixels) => {
            listOverlayBottomCollapsesByList = {
              ...listOverlayBottomCollapsesByList,
              [instance.id]: pixels,
            }
          }}
          onOpenLink={(link, itemId) => openLink(link, { container: 'list', containerId: instance.id, itemId })}
          onEditTemplate={(itemId) => editListItemInTemplate(instance, itemId)}
          showEditShortcutHint
          openMetricOnArrowSelection
        />
      </OverlayModal>
      {/key}
    {/if}

    {#if resurfacing && resurfacingNote && resurfacingRecord}
      <ResurfacedNoteModal
        note={resurfacingNote}
        record={resurfacingRecord}
        onDone={() => finishResurfacedNote('done')}
        onOpen={() => finishResurfacedNote('open')}
        onClose={() => finishResurfacedNote(undefined)}
        onOpenLink={(link) => {
          finishResurfacedNote(undefined)
          openLink(link, null)
        }}
        suspended={quickAddOpen || searchOpen || shortcutsHelpOpen}
      />
    {/if}

    {#if calendarCheck && !ideaSort}
      {#key calendarCheck}
        <CalendarCheckModal
          canAddToDay={!calendarTaskAddedYesterday($plannerStore.plans, calendarCheck.date)}
          bind:draft={calendarCheckDraft}
          onImport={(items, pasted) => { void sortCalendarCheckIdeas(items, pasted) }}
          onDone={finishCalendarCheck}
          onClose={() => finishCalendarCheck(null)}
          suspended={quickAddOpen || searchOpen || shortcutsHelpOpen}
        />
      {/key}
    {/if}

    {#if projectPick}
      {#key projectPick}
        <ProjectPickModal
          projects={$plannerStore.projects}
          date={projectPick.date}
          active={projectPickVisible}
          onAdd={(name) => plannerStore.addProject(name)}
          onAddToDay={projectPick.canAddToDay ? () => finishProjectPick('add-to-day') : undefined}
          onSort={() => { finishProjectPick('cancelled'); sortLinkId = ''; view = 'projectSort' }}
          onDone={(endings, activeIds, days) => {
            if (projectPick) plannerStore.reviewProjects(projectPick.date, endings, activeIds, days)
            finishProjectPick('picked')
          }}
          onClose={() => finishProjectPick('cancelled')}
          onOpenLink={(link) => openLink(link, null)}
        />
      {/key}
    {/if}

    {#if dayQuiz}
      <OverlayModal title={dayQuiz.title} z={70} onClose={() => finishDayQuiz(null)}>
        <TemplateDayQuiz steps={dayQuiz.steps} onComplete={finishDayQuiz} />
      </OverlayModal>
    {/if}

    {#if ideaImportOpen}
      <IdeaImportModal onImport={importIdeas} onClose={() => (ideaImportOpen = false)} />
    {/if}

    {#if metricOverlay && metricOverlayMetric}
      {@const overlay = metricOverlay}
      <OverlayModal linkURL={navigationURL('quiz', metricOverlayMetric.id, undefined, overlay.date)} title={`${metricOverlayMetric.name} · ${overlay.date}`} z={70} onClose={() => (metricOverlay = null)}>
        <!-- Each opening starts fresh, including one that replaces an open quiz. -->
        {#key overlay}
          <MetricQuiz
            metric={metricOverlayMetric}
            revealQuestionId={overlay.questionId}
            answers={metricOverlayAnswers}
            onAnswer={(questionId, value) => plannerStore.upsertMetricAnswer(overlay.metricId, overlay.date, questionId, value)}
            onComplete={completeMetricOverlay}
            onOpenLink={(link) => {
              metricOverlay = null
              openLink(link, null, overlay.date)
            }}
          />
        {/key}
      </OverlayModal>
    {/if}

    {#if importOverlayOpen}
      <OverlayModal title="Import past data" z={70} onClose={() => (importOverlayOpen = false)}>
        <div class="metric-import">
          <label class="field-label" for="import-metric">Target quiz</label>
          <select id="import-metric" bind:value={importMetricId}>
            {#each metrics as metric (metric.id)}
              <option value={metric.id}>{metric.name}</option>
            {/each}
          </select>
          <label class="field-label" for="import-raw">Raw data</label>
          <textarea id="import-raw" bind:value={importRaw} placeholder="Paste your raw data here"></textarea>
          <label class="field-label" for="import-parser">Parser (JS function body, receives `raw`, returns rows)</label>
          <textarea id="import-parser" bind:value={importParser}></textarea>
          <div class="template-panel-actions">
            <button type="button" on:click={runImportPreview}>Preview</button>
            <button class="primary" type="button" on:click={runImport} disabled={!importPreview || Boolean(importError)}>Import</button>
          </div>
          {#if importError}
            <p class="metric-import-error">{importError}</p>
          {/if}
          {#if importPreview}
            <p class="metric-import-preview">
              Parsed {importPreview.length} row(s); {importPreview.filter((row) => row.answers.length > 0).length} with mapped answers.
            </p>
          {/if}
        </div>
      </OverlayModal>
    {/if}

    {#if searchOpen}
      <SearchModal
        state={$plannerStore}
        initialQuery={Date.now() < searchQueryExpiresAt ? retainedSearchQuery : ''}
        onRememberQuery={(query) => {
          retainedSearchQuery = query
          searchQueryExpiresAt = Date.now() + 15_000
        }}
        onClose={() => (searchOpen = false)}
        onSelect={(result) => { void openSearchResult(result) }}
      />
    {/if}

    {#if goalStatsOpen && view === 'goals'}
      <GoalStatsModal
        {goals}
        completions={goalCompletions}
        currentDate={currentDay}
        onClose={() => (goalStatsOpen = false)}
      />
    {/if}

    {#if view === 'today' && goalDoabilityReviews.length > 0}
      <GoalDoabilityModal
        reviews={goalDoabilityReviews}
        canAdd={Boolean(activePlan)}
        onAddGoal={async (goalId) => {
          const plan = activePlan
          const goal = $plannerStore.goals.find((candidate) => candidate.id === goalId)
          if (!plan || !goal) return false
          const [itemId] = plannerStore.pastePlanItems(plan.id, [createPlanItem(goal.name)], plan.items[0]?.id ?? null, 'before')
          await plannerStore.flushPendingOperations()
          return $plannerStore.plans.some((candidate) => candidate.id === plan.id && candidate.items.some((item) => item.id === itemId))
        }}
        onClose={() => (goalDoabilityReviews = [])}
        onSelectGoal={(goalId) => {
          void openGoals(goalId)
        }}
      />
    {/if}

    {#if ideaSort}
      {#key ideaSort}
        <IdeaSortModal
          queue={ideaSort.queue}
          groups={$plannerStore.ideaBuckets}
          title={ideaSort.title}
          bind:this={ideaSortModal}
          sortedBefore={ideaSort.sortedBefore}
          linkSegments={(text) => linkifyItemText(text, listTemplates, metrics, notes)}
          onOpenLink={(link) => openLink(link, null)}
          onView={viewSortedIdea}
          active={ideaSortVisible}
          suspended={quickAddOpen || searchOpen || shortcutsHelpOpen}
          onDecide={(itemId, kind) => plannerStore.moveIdeaToGroup(itemId, kind)}
          onAppendToPrevious={(itemId, previousId) => plannerStore.appendIdeaToPrevious(itemId, previousId)}
          onEdit={(itemId, html, text) => { const found = findIdea($plannerStore.ideaBuckets, itemId); if (found) plannerStore.patchIdeaItem(found.group.id, itemId, { text, html }) }}
          voiceClips={$plannerStore.voiceClips}
          onTranscribe={(clip) => { if (clip.transcript) plannerStore.applyVoiceTranscript(clip.id, clip.transcript); else void transcribeClips([clip], plannerStore.applyVoiceTranscript) }}
          onToggleDone={(ideaId, itemId, done) => { const found = findIdea($plannerStore.ideaBuckets, ideaId); if (found) plannerStore.patchIdeaItem(found.group.id, itemId, { done }) }}
          onCut={cutSortedIdea}
          onAddToNote={plannerStore.moveIdeaToNewNote}
          onAddToDay={ideaSort.addToDay}
          intro={ideaSort.intro}
          readDelayMs={ideaSort.readDelayMs}
          answeredYes={ideaSort.answeredYes}
          onRestore={plannerStore.restoreSortedIdeas}
          onFinish={finishIdeaSort}
        />
      {/key}
    {/if}

    {#if shortcutsHelpOpen}
      <KeyboardShortcutsModal onClose={() => (shortcutsHelpOpen = false)} />
    {/if}
  </div>
</main>

{#if celebrationPreviewAnnouncement}
  <div class="celebration-preview-announcement" role="status" aria-live="polite">
    {celebrationPreviewAnnouncement}
  </div>
{/if}

<Celebration bind:this={celebration} />
<GoalBurst bind:this={goalBurst} />

{#if templateReview}
  <OverlayModal
    eyebrow={`Recommit to ${templateReview.name}`}
    title={`Item ${templateReview.index + 1} of ${templateReview.nodes.length}`}
    cover="viewport"
    z={100}
    maxWidth={620}
    fill
    closeOnEscape={false}
    closeTitle="Cancel without changes (Esc)"
    backdropStyle={appShellStyle}
    onClose={cancelTemplateReview}
  >
    <div class="paste-review template-review">

      <div class="paste-review-list" aria-label="Template items under review" bind:this={templateReviewList}>
        {#each templateReview.nodes as node, nodeIndex (node.id)}
          {@const isCurrent = nodeIndex === templateReview.index}
          <div
            class="paste-review-card paste-review-item template-review-item"
            class:current={isCurrent}
            class:kept={templateReview.kept.includes(nodeIndex)}
            class:removed={templateReview.discarded.includes(nodeIndex)}
            class:sweeping={templateReviewSweeping.includes(nodeIndex)}
            style:--paste-depth={node.depth}
            aria-current={isCurrent ? 'true' : undefined}
          >
            <div class="paste-review-line">
              {#if node.timeLabel}<span class="template-review-time">{node.timeLabel}</span>{/if}
              <div class="paste-review-text item-text item-text-display" class:empty={node.empty}>{@html node.empty ? '(empty item)' : node.html}</div>
            </div>
          </div>
        {/each}
      </div>

      <div
        class="paste-review-cooldown"
        class:ready={templateReviewReady}
        role="progressbar"
        aria-label="Read the item before keeping it"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={Math.round(templateReviewProgress * 100)}
      >
        <div class="paste-review-cooldown-fill" style="width: {templateReviewProgress * 100}%"></div>
      </div>

      <div class="paste-review-actions">
        <button type="button" on:click={() => templateReviewDecide(false)}>Discard (←)</button>
        <button
          class="primary"
          type="button"
          disabled={!templateReviewReady}
          on:click={() => templateReviewDecide(true)}
        >
          {templateReviewReady ? 'Keep (→ / Enter)' : 'Read it…'}
        </button>
      </div>

      <p class="paste-review-hint">{templateReview.kept.length} kept · {templateReview.discarded.length} discarded</p>
    </div>
  </OverlayModal>
{/if}

{#if quickAddOpen}
  <OverlayModal title={quickAddEditing ? 'Edit idea' : 'Add idea'} cover="viewport" z={100} maxWidth={480} backdropStyle={appShellStyle} onClose={dismissQuickAdd} closeDisabled={quickAddSaving} closeOnBackdrop={false}>
    <svelte:fragment slot="header-middle">
      {#if quickAddCanEditLast}
        <button
          class="quick-add-edit-last-button"
          type="button"
          title="Edit last idea (Alt+E)"
          aria-label="Edit last idea"
          aria-keyshortcuts="Alt+E"
          disabled={quickAddSaving}
          on:click={() => { void editLastQuickAddedIdea() }}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
          <kbd class="nav-shortcut" aria-hidden="true">{altShortcutLabel('E')}</kbd>
        </button>
      {/if}
    </svelte:fragment>
    <!-- Shares the Today row markup so task formatting changes carry over. -->
    <form class="quick-add-dialog" on:submit|preventDefault={saveQuickAdd}>
      <div class="item-shell" inert={quickAddSaving}>
        <div class="plan-row">
          <div class="plan-item-main">
            <RichTextEditor
              className="item-text"
              kind="idea"
              inputId="quick-add"
              html={quickAddHTML}
              text={quickAddText}
              placeholder="New idea"
              ariaLabel={quickAddEditing ? 'Idea' : 'New idea'}
              onChange={(html, text) => {
                quickAddHTML = html
                quickAddText = text
              }}
              onKeyDown={handleQuickAddKeydown}
              onBeforeInput={handleQuickAddBeforeInput}
            />
          </div>
        </div>
      </div>
      {#if $persistenceError}
        <p role="alert">{$persistenceError}</p>
      {:else if $voiceRecordingError && !quickAddEditing}
        <p role="alert">{$voiceRecordingError}</p>
      {/if}
      <div class="modal-actions">
        {#if !quickAddEditing}
          <div class="quick-add-voice">
            <VoiceRecordControls
              disabled={quickAddSaving}
              onStart={() => { quickAddRecorded = true }}
              onStop={() => { void saveQuickAdd() }}
            />
          </div>
        {/if}
        {#if !(quickAddRecorded && $voiceRecording.state === 'recording')}
          <button type="button" on:click={closeQuickAdd} disabled={quickAddSaving}>Cancel</button>
        {/if}
        <button class="primary" type="submit" disabled={quickAddSaving || (!quickAddText.trim() && !quickAddEditing && $voiceRecording.state !== 'recording')}>Save</button>
      </div>
    </form>
  </OverlayModal>
{/if}

{#if recoveryKeyStatus?.recoveryKey}
  <OverlayModal
    eyebrow="Encryption"
    title={recoveryKeyRotationArchivedAccount ? 'Save your new recovery key' : 'Save your recovery key'}
    cover="viewport"
    z={100}
    maxWidth={560}
  >
    <div class="recovery-dialog">
      <p class="recovery-copy">
        {#if recoveryKeyRotationArchivedAccount}
          This key now unlocks your live Balance database. Your previous key remains in Keychain as
          “{recoveryKeyRotationArchivedAccount}” for backups created before the rotation.
        {:else}
          This key unlocks your encrypted Balance database from a backup or another device. Keep it somewhere private;
          Balance cannot recover it for you.
        {/if}
      </p>

      <div class="recovery-key" aria-label="Recovery key">{recoveryKeyStatus.recoveryKey}</div>

      <form class="recovery-actions" on:submit|preventDefault={finishRecoveryKeySetup}>
        <button type="button" on:click={copyRecoveryKey}>{recoveryKeyCopied ? 'Copied' : 'Copy key'}</button>
        <label class="confirm-line" for="recovery-key-confirmation">
          <span>Re-enter the complete key to prove your saved copy works.</span>
        </label>
        <input
          id="recovery-key-confirmation"
          class="recovery-key-confirmation"
          type="text"
          autocomplete="off"
          enterkeyhint="done"
          spellcheck="false"
          bind:value={recoveryKeyConfirmation}
        />
        {#if recoveryKeyConfirmationError}
          <p class="database-load-error">{recoveryKeyConfirmationError}</p>
        {/if}
        <button class="primary" type="submit" disabled={!recoveryKeyConfirmation.trim()}>
          Continue
        </button>
      </form>

      <p class="database-path">Database: {recoveryKeyStatus.databasePath}</p>
    </div>
  </OverlayModal>
{/if}

{#if recoveryPanelOpen}
  <OverlayModal
    eyebrow={'Recovery & diagnostics'}
    title="Recovery history"
    cover="viewport"
    z={100}
    maxWidth={1040}
    fill
    closeOnEscape={false}
    closeDisabled={databaseCompactionBusy}
    onClose={closeRecoveryPanel}
  >
    <div class="recovery-panel">
      {#if !backupBrowserOpen}
      <p class="recovery-copy">
        Each entry is a saved undo snapshot. It can restore removed content or an earlier version of edited text.
      </p>

      {#if recoveryStatus}
        <p class="recovery-panel-status" class:error={recoveryStatusIsError}>{recoveryStatus}</p>
      {/if}

      <div class="recovery-actions-row">
        <button
          type="button"
          on:click={() => { listStorageDiagnosticsRefresh++; void refreshRecoveryEntries(); void refreshMetadata(); void refreshDatabaseInspection() }}
          disabled={recoveryBusy || databaseInspectionBusy || databaseCompactionBusy}
        >
          Refresh
        </button>
        <button
          type="button"
          class="primary"
          on:click={() => { void optimizeDatabase() }}
          disabled={recoveryBusy || databaseInspectionBusy || databaseCompactionBusy}
        >
          {databaseCompactionBusy ? 'Optimizing…' : 'Optimize database'}
        </button>
      </div>
      <p class="recovery-copy metadata-hint">
        Optimization only returns unused pages to the filesystem. It does not remove sync operations or undo/recovery
        entries. Balance performs logical history cleanup and encrypted daily backups independently.
      </p>
      {/if}

      <div class="recovery-scroll">
      {#if isTauri()}
        <ListStorageDiagnostics refreshKey={listStorageDiagnosticsRefresh} />
        <details class="metadata-section" bind:open={backupBrowserOpen}>
          <summary>Browse encrypted backups</summary>
          {#if backupBrowserOpen}<BackupBrowser />{/if}
        </details>
      {/if}
      <details class="metadata-section" bind:open={recoveryListOpen}>
        <summary>Saved states ({recoveryEntries.length})</summary>
        <ul class="recovery-list">
          {#each recoveryEntries as entry (entry.historyId)}
            <li
              class="recovery-row"
              class:undone={entry.undone}
              class:search-result-target={recoveryExpandedId === entry.historyId}
              data-recovery-history-id={entry.historyId}
            >
              <div class="recovery-row-main">
                <div class="recovery-row-info">
                  <span class="recovery-row-title">
                    {entry.restoredItemCount > 0
                      ? `Restores ${entry.restoredItemCount} item${entry.restoredItemCount === 1 ? '' : 's'}`
                      : 'Restores an earlier state'}
                  </span>
                  {#if entry.preview}<span class="recovery-row-preview">“{entry.preview}”</span>{/if}
                  <span class="recovery-row-meta">
                    {entry.operationType ?? 'unknown'} · seq {entry.sequence} · {formatRecoveryTimestamp(entry)}
                    {#if entry.undone} · already undone{/if}
                  </span>
                </div>
                <div class="recovery-row-buttons">
                  <button
                    type="button"
                    class="ghost"
                    on:click={() => (recoveryExpandedId = recoveryExpandedId === entry.historyId ? null : entry.historyId)}
                  >
                    {recoveryExpandedId === entry.historyId ? 'Hide' : 'Inspect'}
                  </button>
                  <button type="button" class="primary" disabled={recoveryBusy || databaseCompactionBusy} on:click={() => restoreRecoveryEntry(entry)}>
                    Restore
                  </button>
                </div>
              </div>
              {#if recoveryExpandedId === entry.historyId}
                <pre class="recovery-json">{entry.undoJson}</pre>
              {/if}
            </li>
          {/each}
        </ul>
      </details>

      <details class="metadata-section" open>
        <summary>
          Database inspector
          {#if databaseInspectionBusy} loading{/if}
          {#if databaseInspection}
            ({databaseInspection.operations.length} operations · {databaseInspection.historyEntries.length} history · {databaseInspection.plans.length} plans)
          {/if}
        </summary>
        <p class="recovery-copy metadata-hint">
          Read-only view of recent SQLite rows. Search for text, dates, operation types, ids, or URLs from the missing plan.
        </p>
        <div class="database-search-row">
          <input
            type="search"
            placeholder="Search DB rows"
            aria-label="Search database rows"
            bind:value={databaseSearch}
          />
          {#if databaseCopyStatus}<span>{databaseCopyStatus}</span>{/if}
        </div>

        {#if databaseInspectionError}
          <p class="recovery-panel-status error">{databaseInspectionError}</p>
        {/if}

        {#if databaseInspection}
          <details class="database-subsection" open>
            <summary>Current plans ({filteredDatabasePlans.length})</summary>
            <ul class="recovery-list">
              {#each filteredDatabasePlans as plan (plan.id)}
                <li class="recovery-row">
                  <div class="recovery-row-main">
                    <div class="recovery-row-info">
                      <span class="recovery-row-title">{plan.date} · {plan.title}</span>
                      <span class="recovery-row-preview">{planPreview(plan) || 'No visible item text'}</span>
                      <span class="recovery-row-meta">{plan.items.length} top-level items · created {plan.createdAt}</span>
                    </div>
                    <div class="recovery-row-buttons">
                      <button
                        type="button"
                        class="ghost"
                        on:click={() => (databaseExpandedId = databaseExpandedId === databaseRowId('plan', plan.id) ? null : databaseRowId('plan', plan.id))}
                      >
                        {databaseExpandedId === databaseRowId('plan', plan.id) ? 'Hide' : 'Inspect'}
                      </button>
                      <button type="button" class="ghost" on:click={() => { void copyDatabaseJson(plan) }}>Copy</button>
                    </div>
                  </div>
                  {#if databaseExpandedId === databaseRowId('plan', plan.id)}
                    <pre class="recovery-json">{prettyJson(plan)}</pre>
                  {/if}
                </li>
              {/each}
            </ul>
          </details>

          <details class="database-subsection" open>
            <summary>Recent operations ({filteredDatabaseOperations.length})</summary>
            <ul class="recovery-list">
              {#each filteredDatabaseOperations as entry (entry.id)}
                <li class="recovery-row">
                  <div class="recovery-row-main">
                    <div class="recovery-row-info">
                      <span class="recovery-row-title">{entry.type}</span>
                      <span class="recovery-row-meta">seq {entry.sequence} · {entry.timestamp} · {entry.id}</span>
                    </div>
                    <div class="recovery-row-buttons">
                      <button
                        type="button"
                        class="ghost"
                        on:click={() => (databaseExpandedId = databaseExpandedId === databaseRowId('operation', entry.id) ? null : databaseRowId('operation', entry.id))}
                      >
                        {databaseExpandedId === databaseRowId('operation', entry.id) ? 'Hide' : 'Inspect'}
                      </button>
                      <button type="button" class="ghost" on:click={() => { void copyDatabaseJson(entry) }}>Copy</button>
                    </div>
                  </div>
                  {#if databaseExpandedId === databaseRowId('operation', entry.id)}
                    <pre class="recovery-json">{operationPayload(entry)}</pre>
                  {/if}
                </li>
              {/each}
            </ul>
          </details>

          <details class="database-subsection">
            <summary>Raw history ({filteredDatabaseHistoryEntries.length})</summary>
            <ul class="recovery-list">
              {#each filteredDatabaseHistoryEntries as entry (entry.id)}
                <li class="recovery-row" class:undone={entry.undone}>
                  <div class="recovery-row-main">
                    <div class="recovery-row-info">
                      <span class="recovery-row-title">{entry.operationType ?? 'unknown history operation'}</span>
                      <span class="recovery-row-meta">
                        seq {entry.sequence} · {entry.timestamp ?? 'no timestamp'} · {entry.id}
                        {#if entry.undone} · undone{/if}
                      </span>
                    </div>
                    <div class="recovery-row-buttons">
                      <button
                        type="button"
                        class="ghost"
                        on:click={() => (databaseExpandedId = databaseExpandedId === databaseRowId('history', entry.id) ? null : databaseRowId('history', entry.id))}
                      >
                        {databaseExpandedId === databaseRowId('history', entry.id) ? 'Hide' : 'Inspect'}
                      </button>
                      <button type="button" class="ghost" on:click={() => { void copyDatabaseJson(entry) }}>Copy</button>
                    </div>
                  </div>
                  {#if databaseExpandedId === databaseRowId('history', entry.id)}
                    <pre class="recovery-json">{historyJson(entry)}</pre>
                  {/if}
                </li>
              {/each}
            </ul>
          </details>
        {/if}
      </details>

      <details class="metadata-section">
        <summary>Database metadata ({metadataEntries.length})</summary>
        <p class="recovery-copy metadata-hint">Session and database diagnostics.</p>
        <table class="metadata-table">
          <tbody>
            {#each metadataEntries as entry (entry.key)}
              <tr>
                <th scope="row">{entry.key}</th>
                <td>{entry.value}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </details>
      </div>
    </div>
  </OverlayModal>
{/if}
