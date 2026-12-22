<script lang="ts">
  import { fade } from 'svelte/transition'
  import OverlayModal from './OverlayModal.svelte'
  import { situate, quizRequest, answerQuiz } from './situate/store'
  import { ACCESS_MINUTES, choosesLength, epoch, questions, quizProgress, type Answers, type Question } from './situate/core'
  import { clockTime } from './situate/ui'
  let answers: Answers = {}
  let error = ''
  let busy = false
  let previous: unknown
  // The question stays in place while a final answer is saved, so nothing flashes before closing.
  let last: Question | undefined
  // A new quiz starts over; the same one reopened from its blocked app keeps its answers.
  $: requestKey = $quizRequest && `${$quizRequest.mode}|${$quizRequest.target}|${$quizRequest.startedAt}`
  $: if (requestKey !== previous) { previous = requestKey; answers = {}; error = ''; last = undefined }
  $: mode = $situate.modes.find(m => m.id === $quizRequest?.mode)
  $: quiz = mode && $quizRequest ? getQuiz() : []
  $: progress = quizProgress(quiz, answers)
  // A passed quiz asks how long it is needed, unless the answers or the night set the length.
  $: choosing = !!mode && !!$quizRequest && !progress.next && !progress.denied && lengthChoice(answers)
  // A mode pass can also last until the mode would turn back on.
  $: untilEnd = !!mode && !$quizRequest?.target ? (mode.scheduled ? `Until ${clockTime(epoch($situate, Date.now())?.end ?? Date.now())}` : 'No limit') : ''
  $: lengths = [...ACCESS_MINUTES.map(minutes => ({ minutes, label: `${minutes} min` })), ...(untilEnd ? [{ minutes: undefined, label: untilEnd }] : [])]
  $: shown = progress.next ?? last
  // Count only questions that can still be asked, so a skipped follow-up is not counted.
  $: askable = (q: Question) => !q.when || typeof answers[q.when.id] !== 'boolean' || answers[q.when.id] === q.when.answer
  $: total = quiz.filter(askable).length
  function getQuiz() {
    try { return questions($situate, mode!, Date.now(), $quizRequest!.target) }
    catch (e) { error = String(e); return [] }
  }
  function lengthChoice(given: Answers) {
    try { return choosesLength($situate, mode!, given, Date.now(), $quizRequest!.target) } catch { return false }
  }
  async function answer(value: boolean) {
    if (!progress.next || busy) return
    last = progress.next
    answers = { ...answers, [progress.next.id]: value }
    const next = quizProgress(quiz, answers)
    if (!next.next && !next.denied && !lengthChoice(answers)) await finish()
  }
  const shortcut = (label: string) => label[0].toUpperCase()
  let root: HTMLElement
  // Window-wide so they work without focus, but never while typing or in another dialog.
  function onKeydown(event: KeyboardEvent) {
    if (!$quizRequest || !mode || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches('input, textarea, select'))) return
    const focusedDialog = document.activeElement?.closest('[role="dialog"], dialog')
    if (focusedDialog && root && !focusedDialog.contains(root)) return
    const key = event.key.toLowerCase()
    if (key === 'enter') {
      // A focused button in the quiz keeps its own Enter; one behind it must not be pressed.
      if (event.target instanceof Element && event.target !== document.body && root?.closest('[role="dialog"]')?.contains(event.target)) return
      event.preventDefault()
    }
    // A held key answers one question, not every question after it.
    if (event.repeat || busy) return
    if (progress.next && (key === 'y' || key === 'n' || key === 'enter')) {
      event.preventDefault()
      void answer(key !== 'n')
    } else if (choosing) {
      const length = lengths.find(({ label }) => shortcut(label).toLowerCase() === key)
      if (!length) return
      event.preventDefault()
      void finish(length.minutes)
    }
  }
  async function finish(minutes?: number) {
    busy = true
    try { await answerQuiz(answers, minutes) } catch (e) { error = String(e) }
    finally { busy = false }
  }
</script>
<svelte:window on:keydown={onKeydown} />
{#if $quizRequest && mode}
  <OverlayModal title={`${mode.name} quiz`} onClose={() => quizRequest.set(null)} maxWidth={520} cover="viewport" z={150}>
    <div class="quiz" style:--mode={mode.color} bind:this={root}>
      {#if $quizRequest.from}<p class="from">Opened {$quizRequest.from}</p>{/if}
      {#if error}<p role="alert">{error}</p>
      {:else if progress.denied}
        <h2>Keep this boundary for now.</h2><p class="muted">You can come back when you’ve done what you intended.</p>
        <button class="done" type="button" on:click={() => quizRequest.set(null)}>Okay</button>
      {:else if choosing}
        <div in:fade={{ duration: 140 }}>
          <p class="muted" aria-hidden="true">&nbsp;</p>
          <h2>How long?</h2>
          <div class="answers lengths">{#each lengths as { minutes, label }}<button disabled={busy} type="button" aria-keyshortcuts={shortcut(label)} on:click={() => finish(minutes)}>{label} <kbd aria-hidden="true">{shortcut(label)}</kbd></button>{/each}</div>
        </div>
      {:else if shown}
        {#key shown.id}<div in:fade={{ duration: 140 }}>
          <p class="muted">Question {quiz.slice(0, quiz.indexOf(shown) + 1).filter(askable).length} of {total}</p>
          <h2>{shown.text}</h2>
          <div class="answers"><button disabled={busy || !progress.next} type="button" aria-keyshortcuts="N" on:click={() => answer(false)}>No <kbd aria-hidden="true">N</kbd></button><button disabled={busy || !progress.next} type="button" aria-keyshortcuts="Y Enter" on:click={() => answer(true)}>Yes <kbd aria-hidden="true">Y</kbd> <kbd aria-hidden="true">↵</kbd></button></div>
        </div>{/key}
      {/if}
    </div>
  </OverlayModal>
{/if}
<style>
  .quiz { padding: 18px 4px 28px; } h2 { font-size: 1.5rem; line-height: 1.5; font-weight: 550; } .answers { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 30px; } .answers kbd { padding: 1px 6px; border: 1px solid var(--line-strong); border-radius: 4px; font-size: 12px; color: var(--muted); } .lengths kbd { display: block; width: fit-content; margin: 4px auto 0; } .answers button { flex: 1 1 5em; min-height: 64px; font-size: 1.2rem; border-radius: 18px; } .quiz { border-top: 4px solid var(--mode); margin-top: -4px; } .from { margin: 0 0 12px; color: var(--muted); } .muted { color: color-mix(in srgb, var(--mode) 65%, var(--muted)); font-weight: 600; } .done { margin-top: 24px; min-width: 120px; min-height: 48px; border-color: var(--mode); background: var(--mode); color: white; font-weight: 600; } .done:hover { border-color: color-mix(in srgb, var(--mode) 85%, black); background: color-mix(in srgb, var(--mode) 85%, black); }
</style>
