<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import ProgressBar from './ProgressBar.svelte'
  import TaskCheckbox from './TaskCheckbox.svelte'
  import OverlayModal from './OverlayModal.svelte'
  import RichTextEditor from './RichTextEditor.svelte'
  import VoiceClipChip from './VoiceClipChip.svelte'
  import VoiceIdeaPlayer from './VoiceIdeaPlayer.svelte'
  import { IDEA_UNLOCK_MS, findIdea, ideaGroupMeta, IDEA_SORT_QUESTION } from './ideas'
  import { renderItemDisplayHTML, type ItemLink, type ItemTextSegment } from './planner'
  import { openClickedLink, openRenderedLinkFromShortcut } from './externalLinks'
  import type { AudioAsset, Id, IdeaGroup, IdeaGroupKind, IdeaItem, IdeaSnapshot, PlanItem, VoiceClip } from './types'
  import { hasTextOrImage } from './imageMarkup'
  import { noteAudioFromClip } from './noteAudio'

  // Ideas are sorted one card at a time in queue order (bottom of the list first). Each card asks
  // the key question; Yes picks a keep group, No picks a discard group.
  export let queue: IdeaItem[]
  export let groups: IdeaGroup[]
  export let title: string
  // Ideas an earlier pass already sorted, so progress continues across passes.
  export let sortedBefore = 0
  export let linkSegments: (text: string) => ItemTextSegment[]
  export let onOpenLink: (link: ItemLink) => void
  // Shows the idea on the Ideas page; the sort waits there for the return.
  export let onView: (itemId: Id) => void
  // Hidden while another page is open; the sort resumes where it left off.
  export let active = true
  // Add idea, Search or the shortcuts list is open on top and owns the keyboard.
  export let suspended = false
  export let onDecide: (itemId: Id, kind: IdeaGroupKind) => void
  export let onAppendToPrevious: (itemId: Id, previousId: Id) => boolean
  export let onEdit: (itemId: Id, html: string, text: string) => void
  // Recordings show on their card as on the Ideas page; the chip opens the
  // transcript and player there.
  export let voiceClips: VoiceClip[] = []
  export let onTranscribe: (clip: VoiceClip) => void = () => {}
  // Toggles the idea or one of its children, found under the idea being sorted.
  export let onToggleDone: (ideaId: Id, itemId: Id, done: boolean) => void
  // Removes the idea and puts it on the clipboard to paste where it belongs.
  export let onCut: (itemId: Id) => void
  // With audio, the idea's recording goes into the note as well.
  export let onAddToNote: (itemId: Id, audio?: AudioAsset) => Id | null
  // Only offered while generating a day: the idea joins that day's tasks.
  export let onAddToDay: ((itemId: Id) => void) | undefined = undefined
  // Back puts the ideas a decision touched back where they were and removes
  // the note an Add to new note created.
  export let onRestore: (snapshots: IdeaSnapshot[], noteId: Id | null) => void
  export let onFinish: (completed: boolean) => void
  // Generation's Backlog share and scheduled reviews open on a summary page
  // before the first card.
  export let intro: { cadence: string } | undefined = undefined
  // Pasted items must be read: Yes and No answer at once, but every choice
  // after them stays locked until the card has been up this long.
  export let readDelayMs = 0
  // Cards open already answered Yes, as when an idea was just pasted in.
  export let answeredYes = false
  // Opened from a recording's chip: its player is already open, and Escape
  // closes the whole dialog.
  export let voiceOpen = false

  // 'audio' asks whether Add to new note brings the idea's recording along.
  type Step = 'question' | 'yes' | 'no' | 'audio'

  let index = 0
  let introOpen = Boolean(intro)
  let step: Step = 'question'
  // The note's 64 kbps copy, encoded while the audio question is up.
  let noteAudio: { clipId: Id; asset: Promise<AudioAsset> } | null = null
  let audioBusy = false
  let audioError = ''
  let editing = false
  let editHTML = ''
  let editText = ''
  // Every way an idea leaves the queue counts as sorted, so the total stays
  // fixed and progress only moves forward until Back undoes a decision.
  let total = sortedBefore + queue.length
  // Ideas added while sorting, which join the end of the queue and stay there through Back.
  let appended: IdeaItem[] = []
  // Each decision records where its ideas were, so Back can undo it instead of
  // leaving the idea in both its old and new place.
  type Undo = { index: number; queue: IdeaItem[]; snapshots: IdeaSnapshot[]; noteId: Id | null }
  let history: Undo[] = []
  // Commitment buttons unlock on a delay measured from the Yes or No answer, in
  // every sort including Genuinely Worth Doing reviews. Possibly and Genuinely
  // count their full delay from when the card appeared, and still take a third
  // of it after Yes.
  let shownAt = Date.now()
  let answeredAt = Date.now()
  let unlockTimers: number[] = []
  let unlockTick = 0
  let reading = false
  let readTimer: number | null = null
  type Action = IdeaGroupKind | 'note' | 'cut' | 'day'
  let shaking: Action | null = null
  let shakeTimer: number | null = null
  let playerOpen = voiceOpen
  let player: VoiceIdeaPlayer | undefined
  // The first card appears plainly; every later one warps in.
  let warpReady = false
  let warpFilter: SVGFilterElement

  // Ideas that stopped being top-level ideas elsewhere, such as indented under
  // another idea while the sort waited on the Ideas page, or that were decided
  // without this sort knowing: on the Ideas page, or before a reload or hot
  // update remounted the sort with its original queue.
  let placedElsewhere = 0

  $: sorted = sortedBefore + history.length + placedElsewhere
  $: dropPlacedElsewhere(groups)
  $: queued = queue[index]
  $: current = queued ? findIdea(groups, queued.id)?.item ?? queued : undefined
  $: clip = current ? voiceClips.find((candidate) => candidate.ideaId === current.id) : undefined
  // Until its transcript arrives the audio is the whole idea, and it only
  // survives in an idea group, so choices that leave the groups wait.
  $: untranscribed = Boolean(clip && !clip.transcript)
  $: openClip = playerOpen ? clip : undefined
  $: options = step === 'yes' ? (['possible', 'genuine'] as const) : step === 'no' ? (['trash', 'afterlife'] as const) : []
  $: resetCard(index)

  // Every decision restamps bucketedAt, marks the idea done (checking it off
  // counts as Done) or reserves it for a day; Back restores the idea exactly, so it counts as undecided again.
  function decidedSinceQueued(queued: IdeaItem, item: IdeaItem) {
    return item.bucketedAt !== queued.bucketedAt || (item.done && !queued.done) || item.dayAssignmentDate !== queued.dayAssignmentDate
  }

  function dropPlacedElsewhere(groups: IdeaGroup[]) {
    if (groups.length === 0) return
    const itemsById = new Map<Id, IdeaItem>()
    for (const group of groups) for (const item of group.items) if (!itemsById.has(item.id)) itemsById.set(item.id, item)
    // Cards already passed belong to this sort's own history.
    const gone = new Set(queue.filter((queued, at) => {
      const item = itemsById.get(queued.id)
      return !item || (at >= index && decidedSinceQueued(queued, item))
    }).map((item) => item.id))
    if (gone.size === 0) return
    const without = (items: IdeaItem[], at: number) => ({
      items: items.filter((item) => !gone.has(item.id)),
      at: at - items.slice(0, at).filter((item) => gone.has(item.id)).length,
    })
    const currentGone = Boolean(queued && gone.has(queued.id))
    const kept = without(queue, index)
    queue = kept.items
    index = kept.at
    appended = appended.filter((item) => !gone.has(item.id))
    history = history.map((entry) => {
      const { items, at } = without(entry.queue, entry.index)
      return { ...entry, queue: items, index: at }
    })
    placedElsewhere += gone.size
    if (index >= queue.length) onFinish(true)
    else if (currentGone) resetCard(index)
  }

  export function append(item: IdeaItem) {
    if (queue.some(({ id }) => id === item.id)) return
    queue = [...queue, item]
    appended = [...appended, item]
    total += 1
  }

  // About five lines of idea text: taller cards warp without the filter.
  const WARP_FILTER_MAX_HEIGHT = 160

  // A brief trippy warp as the next card arrives: per-channel displacement
  // through animated noise, settling in 300-500 ms. Purely visual; the
  // decision has already saved and the next key works at once.
  function warpIn(card: HTMLElement) {
    if (!warpReady || !warpFilter || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      warpReady = true
      return
    }
    const duration = 300 + Math.random() * 200
    const turn = Math.random() < .5 ? -1 : 1
    const noise = warpFilter.querySelector('feTurbulence')!
    const maps = warpFilter.querySelectorAll('feDisplacementMap')
    const hue = warpFilter.querySelector('feColorMatrix[type="hueRotate"]')!
    noise.setAttribute('seed', String(Math.floor(Math.random() * 1000)))
    // The filter costs for every pixel it covers, so a card of more than a
    // few lines dropped WebKit to a few frames per warp, even when cut to what
    // the list shows. Taller cards keep the swing alone, which the compositor
    // draws, pivoting on the part the list shows.
    const { offsetWidth: width, offsetHeight: height } = card
    const filtered = height <= WARP_FILTER_MAX_HEIGHT
    if (filtered) {
      card.style.filter = 'url(#idea-sort-warp)'
    } else {
      const box = card.getBoundingClientRect()
      const view = card.parentElement!.getBoundingClientRect()
      card.style.transformOrigin = `50% ${(Math.max(box.top, view.top) + Math.min(box.bottom, view.bottom)) / 2 - box.top}px`
    }
    const motion = card.animate([
      { transform: `perspective(700px) rotateY(${turn * 28}deg) skewX(${turn * -16}deg) scale(.82, 1.12)`, opacity: .15 },
      { transform: `perspective(700px) rotateY(${turn * -7}deg) skewX(${turn * 5}deg) scale(1.04, .97)`, opacity: 1, offset: .55 },
      { transform: 'none', opacity: 1 },
    ], { duration, easing: 'cubic-bezier(.2, .7, .3, 1)' })
    let started: number | null = null
    let frame = 0
    const draw = (now: number) => {
      started ??= now
      const t = Math.min(1, (now - started) / duration)
      const left = (1 - t) ** 2
      const wobble = 1 + .45 * Math.sin(t * Math.PI * 5)
      const strength = 90 * left * wobble
      // Cover only as far as this frame can move a pixel (half the largest
      // scale below) from the card and its 3px outline: the rest is empty.
      const reach = strength * .75 + 4
      const [x, y] = [Math.min(.25, reach / width), Math.min(.25, reach / height)]
      warpFilter.setAttribute('x', String(-x))
      warpFilter.setAttribute('y', String(-y))
      warpFilter.setAttribute('width', String(1 + x * 2))
      warpFilter.setAttribute('height', String(1 + y * 2))
      noise.setAttribute('baseFrequency', `${.004 + .02 * left + .006 * Math.sin(t * 9)} ${.03 + .09 * left}`)
      maps[0]!.setAttribute('scale', String(strength))
      maps[1]!.setAttribute('scale', String(-strength * .7))
      maps[2]!.setAttribute('scale', String(strength * 1.5))
      hue.setAttribute('values', String(turn * 220 * left))
      if (t < 1) frame = requestAnimationFrame(draw)
      else stop()
    }
    const stop = () => {
      cancelAnimationFrame(frame)
      motion.cancel()
      card.style.filter = ''
      card.style.transformOrigin = ''
    }
    if (filtered) frame = requestAnimationFrame(draw)
    else motion.onfinish = stop
    return { destroy: stop }
  }

  function renderIdeaHTML(item: PlanItem) {
    return renderItemDisplayHTML(item.html, item.text, linkSegments(item.text))
  }

  function resetCard(_index: number) {
    step = 'question'
    noteAudio = null
    audioBusy = false
    audioError = ''
    shownAt = Date.now()
    playerOpen = voiceOpen
    editing = false
    if (readTimer !== null) window.clearTimeout(readTimer)
    reading = readDelayMs > 0
    readTimer = reading ? window.setTimeout(() => { readTimer = null; reading = false }, readDelayMs) : null
    if (answeredYes) answer('yes')
  }

  function startSorting() {
    introOpen = false
    shownAt = Date.now()
  }

  function answer(next: 'yes' | 'no') {
    step = next
    answeredAt = Date.now()
    for (const timer of unlockTimers) window.clearTimeout(timer)
    unlockTimers = []
    for (const kind of ['trash', 'afterlife', 'possible', 'genuine'] as const) {
      const delay = unlockAt(kind) - answeredAt
      if (delay > 0) unlockTimers.push(window.setTimeout(() => { unlockTick += 1 }, delay))
    }
  }

  function unlockAt(kind: IdeaGroupKind): number {
    const delay = IDEA_UNLOCK_MS[kind]
    if (kind !== 'possible' && kind !== 'genuine') return answeredAt + delay
    return Math.max(shownAt + delay, answeredAt + delay / 3)
  }

  function locked(action: Action, _tick: number, _reading: boolean): boolean {
    if (reading) return true
    return action in IDEA_UNLOCK_MS && Date.now() < unlockAt(action as IdeaGroupKind)
  }

  // Shakes and refuses an action that is still locked.
  function refuse(action: Action): boolean {
    if (!locked(action, unlockTick, reading)) return false
    shake(action)
    return true
  }

  function shake(kind: Action) {
    shaking = kind
    if (shakeTimer !== null) window.clearTimeout(shakeTimer)
    shakeTimer = window.setTimeout(() => { shaking = null }, 420)
  }

  function snapshot(itemId: Id): IdeaSnapshot[] {
    const found = findIdea(groups, itemId)
    return found ? [{ kind: found.group.kind, index: found.index, item: found.item }] : []
  }

  function record(snapshots: IdeaSnapshot[], noteId: Id | null = null) {
    history = [...history, { index, queue, snapshots, noteId }]
  }

  function choose(kind: IdeaGroupKind) {
    if (!current || refuse(kind)) return
    record(snapshot(current.id))
    onDecide(current.id, kind)
    advance()
  }

  // Done keeps the idea in its group, among the completed ones.
  function complete() {
    if (!current || reading) return
    record(snapshot(current.id))
    onToggleDone(current.id, current.id, true)
    advance()
  }

  function advance() {
    if (index >= queue.length - 1) {
      onFinish(true)
      return
    }
    index += 1
  }

  function goBack() {
    if (step === 'audio') {
      if (!audioBusy) {
        step = 'yes'
      }
      return
    }
    if (step !== 'question') {
      step = 'question'
      return
    }
    const last = history.at(-1)
    if (!last) return
    history = history.slice(0, -1)
    onRestore(last.snapshots, last.noteId)
    queue = [...last.queue, ...appended.filter((item) => !last.queue.some(({ id }) => id === item.id))]
    index = last.index
    resetCard(index)
  }

  function appendToPrevious() {
    if (!current || index === 0 || untranscribed) return
    const previousId = queue[index - 1]!.id
    const snapshots = [...snapshot(previousId), ...snapshot(current.id)]
    if (!onAppendToPrevious(current.id, previousId)) return
    record(snapshots)
    dropCurrent()
  }

  function cut() {
    if (!current || untranscribed || refuse('cut')) return
    record(snapshot(current.id))
    onCut(current.id)
    dropCurrent()
  }

  function addToDay() {
    if (!current || !onAddToDay || untranscribed || refuse('day')) return
    record(snapshot(current.id))
    onAddToDay(current.id)
    dropCurrent()
  }

  function addToNote() {
    if (!current || untranscribed || refuse('note')) return
    if (clip) {
      step = 'audio'
      audioError = ''
      if (noteAudio?.clipId !== clip.id) {
        const asset = noteAudioFromClip(clip)
        asset.catch(() => {})
        noteAudio = { clipId: clip.id, asset }
      }
      return
    }
    moveToNote()
  }

  async function answerAudio(include: boolean) {
    if (!current || audioBusy) return
    if (!include || !noteAudio) {
      moveToNote()
      return
    }
    const ideaId = current.id
    audioBusy = true
    try {
      const asset = await noteAudio.asset
      if (current?.id === ideaId && step === 'audio') moveToNote(asset)
    } catch (error) {
      audioError = error instanceof Error ? error.message : String(error)
      noteAudio = null
    } finally {
      audioBusy = false
    }
  }

  function moveToNote(audio?: AudioAsset) {
    if (!current) return
    const snapshots = snapshot(current.id)
    const noteId = onAddToNote(current.id, audio)
    if (!noteId) return
    record(snapshots, noteId)
    dropCurrent()
  }

  function dropCurrent() {
    if (!current) return
    const removedId = current.id
    queue = queue.filter((item) => item.id !== removedId)
    if (index >= queue.length) onFinish(true)
    else resetCard(index)
  }

  async function startEdit() {
    if (!current) return
    if (openClip) {
      player?.focusText()
      return
    }
    editHTML = current.html ?? ''
    editText = current.text
    editing = true
    await tick()
    const input = document.querySelector<HTMLElement>('.idea-sort [data-rich-text-input]')
    if (!input) return
    input.focus()
    const range = document.createRange()
    range.selectNodeContents(input)
    range.collapse(false)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  function saveEdit() {
    if (!current) return
    const text = editText.trim()
    // Blurring reports the rendered markup, which alone isn't an edit.
    const changed = text !== current.text || (editHTML !== (current.html ?? '') && editHTML !== renderIdeaHTML(current))
    if (hasTextOrImage(text, editHTML) && changed) onEdit(current.id, editHTML, text)
    editing = false
  }

  // The window listener saves; this only stops the editor adding a paragraph.
  function handleEditKeydown(_editor: HTMLDivElement, event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey) event.preventDefault()
  }

  // Some soft keyboards report Enter only as a paragraph insertion.
  function handleEditBeforeInput(_editor: HTMLDivElement, event: InputEvent) {
    if (event.inputType !== 'insertParagraph') return
    event.preventDefault()
    saveEdit()
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!active || suspended || event.metaKey || event.ctrlKey || event.repeat) return
    if (introOpen) {
      if (event.altKey) return
      if (event.key === 'Enter') startSorting()
      else if (event.key === 'Escape') onFinish(false)
      else return
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.altKey) {
      if (!event.shiftKey && event.code === 'KeyG' && !editing && current &&
          openRenderedLinkFromShortcut(renderIdeaHTML(current), onOpenLink)) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    if (editing) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        saveEdit()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        editing = false
      }
      return
    }
    // Typing in the transcript isn't sorting; Escape leaves the text first.
    if (event.target instanceof HTMLTextAreaElement) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      event.target.blur()
      return
    }
    const key = event.key.toLowerCase()
    let handled = true
    if (event.key === 'Escape' && openClip && !voiceOpen) playerOpen = false
    else if (event.key === 'Escape') onFinish(false)
    else if (key === 'b' || event.key === 'ArrowLeft') goBack()
    else if (key === 'e') void startEdit()
    else if (key === 'i' && current) onView(current.id)
    else if (key === 'm') appendToPrevious()
    else if (step === 'question' && key === 'y') answer('yes')
    else if (step === 'question' && key === 'n') answer('no')
    else if (step === 'question' && key === 'c') complete()
    else if (step === 'yes' && key === 'g') choose('genuine')
    else if (step === 'yes' && key === 'p') choose('possible')
    else if (step === 'yes' && key === 'x') cut()
    else if (step === 'yes' && key === 'n') addToNote()
    else if (step === 'audio' && key === 'y') void answerAudio(true)
    else if (step === 'audio' && key === 'n') void answerAudio(false)
    else if (step === 'yes' && key === 'd' && onAddToDay) addToDay()
    else if (step === 'no' && key === 'a') choose('afterlife')
    else if (step === 'no' && key === 't') choose('trash')
    else handled = false
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  onDestroy(() => {
    for (const timer of unlockTimers) window.clearTimeout(timer)
    if (shakeTimer !== null) window.clearTimeout(shakeTimer)
    if (readTimer !== null) window.clearTimeout(readTimer)
  })
</script>

<svelte:window on:keydown={handleKeydown} />

<!-- Children read as the idea's own checklist: the same checkbox and text as
     the idea, smaller, hanging under its text on a tree guide. -->
{#snippet childRows(ideaId: Id, items: PlanItem[])}
  <ul class="idea-sort-children">
    {#each items as child (child.id)}
      <li>
        <div class="idea-sort-child">
          <TaskCheckbox
            checked={child.done}
            onChange={(event) => onToggleDone(ideaId, child.id, event.currentTarget.checked)}
          />
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div
            on:click={(event) => openClickedLink(event, onOpenLink)}
            class="item-text item-text-display idea-sort-child-text"
            class:done={child.done}
          >{@html renderIdeaHTML(child)}</div>
        </div>
        {#if child.children.length > 0}{@render childRows(ideaId, child.children)}{/if}
      </li>
    {/each}
  </ul>
{/snippet}

<!-- Shares the paste-review layout so card sorting looks the same everywhere.
     Sits inside .content-shell so the sidebar stays usable. -->
<OverlayModal
  {active}
  {title}
  class="idea-sort"
  z={65}
  maxWidth={760}
  height={intro && introOpen ? null : 640}
  phoneFill={!(intro && introOpen)}
  fill
  closeOnEscape={false}
  onClose={() => onFinish(false)}
>
  {#if intro && introOpen}
    <div class="idea-sort-intro">
      <strong>{queue.length} {queue.length === 1 ? 'idea' : 'ideas'}</strong>
      <span>{intro.cadence}</span>
      <button class="primary shortcut-button" type="button" aria-keyshortcuts="Enter" on:click={startSorting}><span>Start</span><kbd class="nav-shortcut" aria-hidden="true">Enter</kbd></button>
    </div>
  {:else}
  <div class="paste-review">
    <p class="idea-sort-question">{step === 'audio' ? 'Include the recording?' : IDEA_SORT_QUESTION}</p>
    <div class="paste-review-list" aria-label="Idea being sorted">
      {#if current}
        {#key current.id}
          <div
            use:warpIn
            class="paste-review-card paste-review-item idea-sort-card current"
            class:done={current.done}
            data-idea-id={current.id}
          >
            <div class="paste-review-line">
              <TaskCheckbox
                checked={current.done}
                onChange={(event) => { if (event.currentTarget.checked) complete(); else onToggleDone(current.id, current.id, false) }}
              />
              {#if editing}
                <RichTextEditor
                  className="paste-review-text item-text"
                  kind="idea"
                  inputId={current.id}
                  html={editHTML}
                  text={editText}
                  done={current.done}
                  placeholder="Idea text"
                  ariaLabel="Edit idea"
                  internalLinkSegments={linkSegments(editText)}
                  onChange={(html, text) => {
                    editHTML = html
                    editText = text
                  }}
                  onKeyDown={handleEditKeydown}
                  onBeforeInput={handleEditBeforeInput}
                  onInternalLinkClick={(link) => onOpenLink(link)}
                />
              {:else if openClip}
                <!-- Another page hides the sort, which stops the audio. -->
                {#if active}
                  {#key openClip.id}
                    <VoiceIdeaPlayer
                      bind:this={player}
                      clip={openClip}
                      idea={current}
                      {suspended}
                      onEdit={(text, html) => onEdit(current.id, html, text)}
                      onTranscribe={() => { if (openClip) onTranscribe(openClip) }}
                    />
                  {/key}
                {/if}
              {:else}
                <!-- Delegates clicks from native, keyboard-accessible anchors in the rendered HTML. -->
                <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
                <div
                  on:click={(event) => openClickedLink(event, onOpenLink)}
                  class="paste-review-text item-text item-text-display"
                  class:done={current.done}
                  class:empty={!hasTextOrImage(current.text ?? '', current.html ?? '') && !clip}
                >{@html hasTextOrImage(current.text ?? '', current.html ?? '') ? renderIdeaHTML(current) : clip ? '' : '(empty idea)'}</div>
              {/if}
              {#if clip && (!openClip || editing)}
                <VoiceClipChip {clip} onOpen={() => { editing = false; playerOpen = true }} />
              {/if}
            </div>
            {#if current.children.length > 0}{@render childRows(current.id, current.children)}{/if}
          </div>
        {/key}
      {/if}
    </div>

    <div class="paste-review-actions idea-sort-actions">
      {#if editing}
        <button class="primary shortcut-button" type="button" aria-keyshortcuts="Enter" on:click={saveEdit}><span>Save</span><kbd class="nav-shortcut" aria-hidden="true">Enter</kbd></button>
        <button class="shortcut-button" type="button" aria-keyshortcuts="Escape" on:click={() => (editing = false)}><span>Cancel</span><kbd class="nav-shortcut" aria-hidden="true">Esc</kbd></button>
      {:else if step === 'audio'}
        <button class="shortcut-button" type="button" aria-keyshortcuts="N" disabled={audioBusy} on:click={() => void answerAudio(false)}><span>No</span><kbd class="nav-shortcut" aria-hidden="true">N</kbd></button>
        <button class="primary shortcut-button" type="button" aria-keyshortcuts="Y" disabled={audioBusy} on:click={() => void answerAudio(true)}>{#if audioBusy}Compressing…{:else}<span>Yes</span><kbd class="nav-shortcut" aria-hidden="true">Y</kbd>{/if}</button>
        {#if audioError}<p class="idea-sort-audio-error" role="alert">{audioError}</p>{/if}
      {:else if step === 'question'}
        <button class="shortcut-button" type="button" aria-keyshortcuts="C" disabled={!current} on:click={complete}><span>Done</span><kbd class="nav-shortcut" aria-hidden="true">C</kbd></button>
        <button class="shortcut-button" type="button" aria-keyshortcuts="N" on:click={() => answer('no')}><span>No</span><kbd class="nav-shortcut" aria-hidden="true">N</kbd></button>
        <button class="primary shortcut-button" type="button" aria-keyshortcuts="Y" on:click={() => answer('yes')}><span>Yes</span><kbd class="nav-shortcut" aria-hidden="true">Y</kbd></button>
      {:else}
        {#each options as kind (kind)}
          {@const meta = ideaGroupMeta(kind)}
          <button
            type="button"
            class="idea-group-button shortcut-button"
            class:primary={kind === 'afterlife'}
            class:locked={locked(kind, unlockTick, reading)}
            class:shaking={shaking === kind}
            aria-disabled={locked(kind, unlockTick, reading) ? 'true' : undefined}
            aria-keyshortcuts={meta.key.toUpperCase()}
            on:click={() => choose(kind)}
          ><span>{meta.label}</span><kbd class="nav-shortcut" aria-hidden="true">{meta.key.toUpperCase()}</kbd></button>
        {/each}
        {#if step === 'yes' && !untranscribed}
          {#snippet extra(action: Action, title: string, label: string, key: string, run: () => void)}
            <button
              type="button"
              class="idea-group-button shortcut-button"
              class:locked={locked(action, unlockTick, reading)}
              class:shaking={shaking === action}
              aria-disabled={locked(action, unlockTick, reading) ? 'true' : undefined}
              {title}
              aria-keyshortcuts={key}
              on:click={run}
            ><span>{label}</span><kbd class="nav-shortcut" aria-hidden="true">{key}</kbd></button>
          {/snippet}
          {@render extra('note', 'Move this idea into a new note', 'Add to new note', 'N', addToNote)}
          {@render extra('cut', 'Remove this idea and copy it to paste somewhere else', 'Cut', 'X', cut)}
          {#if onAddToDay}
            {@render extra('day', 'Add this idea to the day being generated', 'Add to day', 'D', addToDay)}
          {/if}
        {/if}
      {/if}
    </div>

    {#if !editing}
      <div class="paste-review-actions idea-sort-secondary">
        <button type="button" disabled={history.length === 0 && step === 'question'} class="shortcut-button" aria-keyshortcuts="B" on:click={goBack}><span>Back</span><kbd class="nav-shortcut" aria-hidden="true">B</kbd></button>
        <button type="button" disabled={index === 0 || untranscribed} class="shortcut-button" aria-keyshortcuts="M" title="Join this idea onto the previous one" on:click={appendToPrevious}><span>Append to previous</span><kbd class="nav-shortcut" aria-hidden="true">M</kbd></button>
        <button class="shortcut-button" type="button" aria-keyshortcuts="E" on:click={() => void startEdit()}><span>Edit</span><kbd class="nav-shortcut" aria-hidden="true">E</kbd></button>
        <button class="shortcut-button" type="button" aria-keyshortcuts="I" disabled={!current} on:click={() => { if (current) onView(current.id) }}><span>View</span><kbd class="nav-shortcut" aria-hidden="true">I</kbd></button>
      </div>
    {/if}

    <div class="idea-sort-progress">
      <p class="paste-review-hint">
        {sorted} sorted · {total - sorted} remaining
      </p>
      <ProgressBar done={sorted} {total} label="Ideas sorted" />
    </div>
  </div>
  {/if}
</OverlayModal>

<svg class="idea-sort-warp" aria-hidden="true" width="0" height="0">
  <filter id="idea-sort-warp" bind:this={warpFilter} x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency="0.01 0.05" numOctaves="2" result="noise" />
    <!-- Each colour channel is displaced by its own amount, then recombined. -->
    {#each ['1 0 0 0 0  0 0 0 0 0  0 0 0 0 0', '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0', '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0'] as channel, i (i)}
      <feDisplacementMap in="SourceGraphic" in2="noise" scale="0" xChannelSelector="R" yChannelSelector="G" />
      <feColorMatrix type="matrix" values={`${channel}  0 0 0 1 0`} result={`channel-${i}`} />
    {/each}
    <feBlend in="channel-0" in2="channel-1" mode="screen" result="red-green" />
    <feBlend in="red-green" in2="channel-2" mode="screen" />
    <feColorMatrix type="hueRotate" values="0" />
  </filter>
</svg>

<style>
  /* The bar sits under the count, only a little wider than its text. */
  .idea-sort-progress {
    display: grid;
    gap: 4px;
    width: fit-content;
    margin-inline: auto;
  }
  .idea-sort-progress :global(.list-progress) {
    width: calc(100% + 16px);
    height: 4px;
    margin-inline: -8px;
  }
  .idea-sort-audio-error { flex-basis: 100%; margin: 0; color: var(--danger); font-size: 13px; }
  .idea-sort-warp {
    position: absolute;
    width: 0;
    height: 0;
    overflow: hidden;
    pointer-events: none;
  }
</style>
