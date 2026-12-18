<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import ProgressBar from './ProgressBar.svelte'
  import TaskCheckbox from './TaskCheckbox.svelte'
  import OverlayModal from './OverlayModal.svelte'
  import RichTextEditor from './RichTextEditor.svelte'
  import VoiceClipChip from './VoiceClipChip.svelte'
  import VoiceIdeaModal from './VoiceIdeaModal.svelte'
  import { IDEA_UNLOCK_MS, findIdea, ideaGroupMeta, IDEA_SORT_QUESTION } from './ideas'
  import { renderItemDisplayHTML, type ItemLink, type ItemTextSegment } from './planner'
  import { openClickedLink, openRenderedLinkFromShortcut } from './externalLinks'
  import type { AudioAsset, Id, IdeaGroup, IdeaGroupKind, IdeaItem, IdeaSnapshot, PlanItem, VoiceClip } from './types'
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
  // Recordings show on their card as on the Ideas page and open the same dialog.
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
  // Scheduled reviews open on a summary page before the first card.
  export let intro: { days: number } | undefined = undefined
  // Pasted items must be read: Yes and No answer at once, but every choice
  // after them stays locked until the card has been up this long.
  export let readDelayMs = 0
  // Cards open already answered Yes, as when an idea was just pasted in.
  export let answeredYes = false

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
  let openClipId: Id | null = null
  // The pressed button vanishes as the step or card changes, so its label
  // briefly floats above the buttons to confirm what was pressed.
  let echo: { label: string; id: number } | null = null
  let echoId = 0
  // The first card appears plainly; every later one glitches in.
  let warpReady = false

  // Ideas that stopped being top-level ideas elsewhere, such as indented under
  // another idea while the sort waited on the Ideas page.
  let placedElsewhere = 0

  $: sorted = sortedBefore + history.length + placedElsewhere
  // The list being sorted, so its count can visibly shrink as ideas leave it.
  let sourceKind: IdeaGroupKind | undefined
  let startSize: number | undefined
  $: if (!sourceKind && queue[0]) sourceKind = findIdea(groups, queue[0].id)?.group.kind
  $: listSize = sourceKind ? groups.find((group) => group.kind === sourceKind)?.items.length : undefined
  $: if (startSize === undefined && listSize !== undefined) startSize = listSize
  $: shrunk = startSize !== undefined && listSize !== undefined ? startSize - listSize : 0
  $: dropPlacedElsewhere(groups)
  $: queued = queue[index]
  $: current = queued ? findIdea(groups, queued.id)?.item ?? queued : undefined
  $: clip = current ? voiceClips.find((candidate) => candidate.ideaId === current.id) : undefined
  // Until its transcript arrives the audio is the whole idea, and it only
  // survives in an idea group, so choices that leave the groups wait.
  $: untranscribed = Boolean(clip && !clip.transcript)
  $: openClip = openClipId ? voiceClips.find((candidate) => candidate.id === openClipId) ?? null : null
  $: options = step === 'yes' ? (['possible', 'genuine'] as const) : step === 'no' ? (['trash', 'afterlife'] as const) : []
  $: resetCard(index)

  function dropPlacedElsewhere(groups: IdeaGroup[]) {
    if (groups.length === 0) return
    const gone = new Set(queue.filter((item) => !findIdea(groups, item.id)).map((item) => item.id))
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

  // A brief glitch as the next card arrives: the card swings in while red
  // and cyan copies jitter beside it and torn bands slide sideways, settling in
  // 300-500 ms. Everything moves by transform and clip only, so the compositor
  // draws it at the same cost whatever the idea's length (an SVG displacement
  // filter here dropped WebKit to a few frames per warp on long ideas). Purely
  // visual; the decision has already saved and the next key works at once.
  function warpIn(card: HTMLElement) {
    if (!warpReady || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      warpReady = true
      return
    }
    const duration = 300 + Math.random() * 200
    const turn = Math.random() < .5 ? -1 : 1
    // Pivot on the part of the card the list shows.
    const box = card.getBoundingClientRect()
    const view = card.parentElement!.getBoundingClientRect()
    const top = Math.max(box.top, view.top) - box.top
    const bottom = Math.min(box.bottom, view.bottom) - box.top
    card.style.transformOrigin = `50% ${(top + bottom) / 2}px`
    const motion = card.animate([
      { transform: `perspective(700px) rotateY(${turn * 28}deg) skewX(${turn * -16}deg) scale(.82, 1.12)`, opacity: .15 },
      { transform: `perspective(700px) rotateY(${turn * -7}deg) skewX(${turn * 5}deg) scale(1.04, .97)`, opacity: 1, offset: .55 },
      { transform: 'none', opacity: 1 },
    ], { duration, easing: 'cubic-bezier(.2, .7, .3, 1)' })

    // Bands are placed within the visible part so a long card glitches where
    // it can be seen.
    const span = Math.max(1, bottom - top)
    const height = Math.max(1, box.height)
    const band = (size: number) => {
      const at = top + Math.random() * span * (1 - size)
      return `inset(${(at / height) * 100}% 0 ${(1 - (at + span * size) / height) * 100}% 0)`
    }
    const steps = 9
    const content = [...card.childNodes]
    const ghost = (kind: string, frame: (left: number) => Keyframe) => {
      const copy = document.createElement('div')
      copy.className = `idea-sort-ghost ${kind}`
      copy.setAttribute('aria-hidden', 'true')
      copy.inert = true
      for (const child of content) copy.append(child.cloneNode(true))
      for (const el of copy.querySelectorAll('[id]')) el.removeAttribute('id')
      card.append(copy)
      const keyframes = Array.from({ length: steps }, (_, i) => ({ ...frame((1 - i / steps) ** 2), easing: 'steps(1, end)' }))
      const animation = copy.animate([...keyframes, { transform: 'none', opacity: 0, clipPath: 'none' }], { duration, fill: 'forwards' })
      return { copy, animation }
    }
    const jitter = (left: number, reach: number) => (Math.random() - .3) * turn * reach * left
    const ghosts = [
      ghost('red', (left) => ({ transform: `translate(${jitter(left, 26)}px, ${jitter(left, 6)}px)`, opacity: .85 * Math.sqrt(left), clipPath: Math.random() < .4 ? band(.35 + Math.random() * .5) : 'none' })),
      ghost('cyan', (left) => ({ transform: `translate(${-jitter(left, 26)}px, ${jitter(left, 6)}px)`, opacity: .85 * Math.sqrt(left), clipPath: Math.random() < .4 ? band(.35 + Math.random() * .5) : 'none' })),
      ghost('tear', (left) => ({ transform: `translateX(${jitter(left, 60)}px)`, opacity: left > .05 ? 1 : 0, clipPath: band(.06 + Math.random() * .16) })),
    ]
    const stop = () => {
      motion.cancel()
      for (const { copy, animation } of ghosts) {
        animation.cancel()
        copy.remove()
      }
      card.style.transformOrigin = ''
    }
    motion.onfinish = stop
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
    openClipId = null
    editing = false
    if (readTimer !== null) window.clearTimeout(readTimer)
    reading = readDelayMs > 0
    readTimer = reading ? window.setTimeout(() => { readTimer = null; reading = false }, readDelayMs) : null
    if (answeredYes) answer('yes', false)
  }

  function startSorting() {
    introOpen = false
    shownAt = Date.now()
  }

  function pressed(label: string) {
    echoId += 1
    echo = { label, id: echoId }
  }

  function answer(next: 'yes' | 'no', echo = true) {
    if (echo) pressed(next === 'yes' ? 'Yes' : 'No')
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
    pressed(ideaGroupMeta(kind).label)
    record(snapshot(current.id))
    onDecide(current.id, kind)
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
        pressed('Back')
        step = 'yes'
      }
      return
    }
    if (step !== 'question') {
      pressed('Back')
      step = 'question'
      return
    }
    const last = history.at(-1)
    if (!last) return
    pressed('Back')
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
    pressed('Append to previous')
    record(snapshots)
    dropCurrent()
  }

  function cut() {
    if (!current || untranscribed || refuse('cut')) return
    pressed('Cut')
    record(snapshot(current.id))
    onCut(current.id)
    dropCurrent()
  }

  function addToDay() {
    if (!current || !onAddToDay || untranscribed || refuse('day')) return
    pressed('Add to day')
    record(snapshot(current.id))
    onAddToDay(current.id)
    dropCurrent()
  }

  function addToNote() {
    if (!current || untranscribed || refuse('note')) return
    pressed('Add to new note')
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
    pressed(include ? 'Yes' : 'No')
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
    if (text && changed) onEdit(current.id, editHTML, text)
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
    // The Voice idea dialog owns the keyboard while it's open.
    if (!active || suspended || openClip || event.metaKey || event.ctrlKey || event.repeat) return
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
    const key = event.key.toLowerCase()
    let handled = true
    if (event.key === 'Escape') onFinish(false)
    else if (key === 'b' || event.key === 'ArrowLeft') goBack()
    else if (key === 'e') void startEdit()
    else if (key === 'i' && current) onView(current.id)
    else if (key === 'm') appendToPrevious()
    else if (step === 'question' && key === 'y') answer('yes')
    else if (step === 'question' && key === 'n') answer('no')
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
      <span>Every {intro.days} days</span>
      <button class="primary shortcut-button" type="button" aria-keyshortcuts="Enter" on:click={startSorting}><span>Start</span><kbd class="nav-shortcut" aria-hidden="true">Enter</kbd></button>
    </div>
  {:else}
  <div class="paste-review">
    <ProgressBar done={sorted} {total} label="Ideas sorted" />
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
                onChange={(event) => onToggleDone(current.id, current.id, event.currentTarget.checked)}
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
              {:else}
                <!-- Delegates clicks from native, keyboard-accessible anchors in the rendered HTML. -->
                <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
                <div
                  on:click={(event) => openClickedLink(event, onOpenLink)}
                  class="paste-review-text item-text item-text-display"
                  class:done={current.done}
                  class:empty={!current.text?.trim() && !clip}
                >{@html current.text?.trim() ? renderIdeaHTML(current) : clip ? '' : '(empty idea)'}</div>
              {/if}
              {#if clip}
                <VoiceClipChip {clip} onOpen={() => { openClipId = clip.id }} />
              {/if}
            </div>
            {#if current.children.length > 0}{@render childRows(current.id, current.children)}{/if}
          </div>
        {/key}
      {/if}
    </div>

    <div class="paste-review-actions idea-sort-actions">
      {#if echo}
        {#key echo.id}
          <span class="idea-sort-echo" aria-hidden="true" on:animationend={() => { echo = null }}>{echo.label}</span>
        {/key}
      {/if}
      {#if editing}
        <button class="primary shortcut-button" type="button" aria-keyshortcuts="Enter" on:click={saveEdit}><span>Save</span><kbd class="nav-shortcut" aria-hidden="true">Enter</kbd></button>
        <button class="shortcut-button" type="button" aria-keyshortcuts="Escape" on:click={() => (editing = false)}><span>Cancel</span><kbd class="nav-shortcut" aria-hidden="true">Esc</kbd></button>
      {:else if step === 'audio'}
        <button class="shortcut-button" type="button" aria-keyshortcuts="N" disabled={audioBusy} on:click={() => void answerAudio(false)}><span>No</span><kbd class="nav-shortcut" aria-hidden="true">N</kbd></button>
        <button class="primary shortcut-button" type="button" aria-keyshortcuts="Y" disabled={audioBusy} on:click={() => void answerAudio(true)}>{#if audioBusy}Compressing…{:else}<span>Yes</span><kbd class="nav-shortcut" aria-hidden="true">Y</kbd>{/if}</button>
        {#if audioError}<p class="idea-sort-audio-error" role="alert">{audioError}</p>{/if}
      {:else if step === 'question'}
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

    <p class="paste-review-hint">
      {sorted}/{total} sorted
      {#if listSize !== undefined}
        · {listSize} in list
        {#if shrunk > 0}
          {#key shrunk}<span class="idea-sort-shrunk" aria-label={`${shrunk} fewer`}>−{shrunk}</span>{/key}
        {/if}
      {/if}
    </p>
  </div>
  {/if}
</OverlayModal>

{#if active && openClip && current}
  {#key openClip.id}
    <VoiceIdeaModal
      clip={openClip}
      idea={current}
      onEdit={(text, html) => { if (current) onEdit(current.id, html, text) }}
      onTranscribe={() => { if (openClip) onTranscribe(openClip) }}
      onClose={() => { openClipId = null }}
    />
  {/key}
{/if}

<style>
  .idea-sort-audio-error { flex-basis: 100%; margin: 0; color: var(--danger); font-size: 13px; }
  .idea-sort-echo {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 50%;
    padding: 4px 12px;
    border-radius: 999px;
    background: var(--accent);
    color: white;
    font-size: 14px;
    font-weight: 600;
    white-space: nowrap;
    pointer-events: none;
    animation: idea-sort-echo 520ms ease-out forwards;
  }
  @keyframes idea-sort-echo {
    0% { opacity: 0; transform: translate(-50%, 6px) scale(.85); }
    18% { opacity: 1; transform: translate(-50%, 0) scale(1.06); }
    60% { opacity: 1; transform: translate(-50%, -4px) scale(1); }
    100% { opacity: 0; transform: translate(-50%, -10px) scale(1); }
  }
  @media (prefers-reduced-motion: reduce) {
    .idea-sort-echo { animation-name: idea-sort-echo-fade; }
    @keyframes idea-sort-echo-fade {
      0%, 60% { opacity: 1; transform: translateX(-50%); }
      100% { opacity: 0; transform: translateX(-50%); }
    }
  }
  .idea-sort-shrunk {
    display: inline-block;
    margin-left: 4px;
    padding: 0 7px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
    font-weight: 700;
    animation: idea-sort-shrunk 480ms cubic-bezier(.3, 1.6, .5, 1);
  }
  @keyframes idea-sort-shrunk {
    0% { transform: scale(.6); opacity: .4; }
    45% { transform: scale(1.35); opacity: 1; }
    100% { transform: scale(1); }
  }
  @media (prefers-reduced-motion: reduce) {
    .idea-sort-shrunk { animation: none; }
  }
  /* Glitch copies laid over the arriving card (see warpIn). */
  :global(.idea-sort-ghost) {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: inherit;
    border-radius: inherit;
    pointer-events: none;
    will-change: transform, opacity;
  }
  :global(.idea-sort-ghost.red), :global(.idea-sort-ghost.red *) { color: #ff2a4f !important; }
  :global(.idea-sort-ghost.cyan), :global(.idea-sort-ghost.cyan *) { color: #00d8ff !important; }
  :global(.idea-sort-ghost.red *), :global(.idea-sort-ghost.cyan *) {
    background: transparent !important;
    border-color: currentColor !important;
  }
  :global(.idea-sort-ghost.tear) { background: var(--paper-strong); }
</style>
