<script lang="ts">
  import OverlayModal from './OverlayModal.svelte'

  export let onClose: () => void

  const isMac = /Mac|iPhone|iPad|iPod/.test(
    (typeof navigator !== 'undefined' && (navigator.platform || navigator.userAgent)) || '',
  )

  // Each token maps to a rendered <kbd>. `mod` is the platform primary modifier
  // (⌘ on macOS, Ctrl elsewhere).
  const tokenLabels: Record<string, string> = {
    mod: isMac ? '⌘' : 'Ctrl',
    alt: isMac ? '⌥' : 'Alt',
    altOrMod: isMac ? '⌥ / ⌘' : 'Alt / Ctrl',
    shift: isMac ? '⇧' : 'Shift',
    ctrl: isMac ? '⌃' : 'Ctrl',
    meta: isMac ? '⌘' : 'Win',
    up: '↑',
    down: '↓',
    left: '←',
    right: '→',
    esc: 'Esc',
    enter: '↵',
    tab: 'Tab',
    del: isMac ? '⌫' : 'Del',
  }

  type Shortcut = { keys: string[]; label: string; alt?: string[] }
  type Group = { title: string; shortcuts: Shortcut[] }

  const groups: Group[] = [
    { title: 'Project sort', shortcuts: [
      { keys: ['mod', 'Z'], label: 'Undo the last cut or placement' },
      { keys: ['Space'], label: 'Cut the next title or select the next slip on the table' },
      { keys: ['up', 'down', 'left', 'right'], label: 'Move the selected slip' },
    ] },
    { title: 'Images', shortcuts: [
      { keys: ['enter'], label: 'Paste current compression preview' },
      { keys: ['mod', 'enter'], label: 'Paste original image (in compression dialog)' },
      { keys: ['esc'], label: 'Close image viewer / cancel image paste' },
    ] },
    {
      title: 'General',
      shortcuts: [
        { keys: ['mod', 'K'], label: 'Open / close search', alt: ['alt', 'C'] },
        { keys: ['mod', 'F'], label: 'Find in current view / search projects' },
        { keys: ['enter'], label: 'Next match (in Find)' },
        { keys: ['shift', 'enter'], label: 'Previous match (in Find)' },
        { keys: ['mod', 'G'], label: 'Next find match (while Find is open)', alt: ['F3'] },
        { keys: ['mod', 'shift', 'G'], label: 'Previous find match (while Find is open)', alt: ['shift', 'F3'] },
        { keys: ['esc'], label: 'Close Find' },
        { keys: ['mod', 'Z'], label: 'Undo and reveal change (undoes typing in unsaved fields)' },
        { keys: ['mod', 'shift', 'Z'], label: 'Redo and reveal change (redoes typing in unsaved fields)', alt: ['mod', 'shift', 'C'] },
        { keys: ['mod', 'shift', 'P'], label: 'Open recovery panel' },
        { keys: ['esc'], label: 'Close backup browser (workspace shortcuts pause while browsing)' },
        { keys: ['mod', 'shift', 'G'], label: 'Choose a day template (while Find is closed)' },
        { keys: ['mod', 'shift', 'letter'], label: 'Generate an empty day with the template showing that letter' },
        { keys: ['mod', 'N'], label: 'Create note (while in Notes)' },
        { keys: ['mod', 'shift', 'F'], label: 'Filter notes (while in Notes)' },
        { keys: ['alt', 'A'], label: 'Add an idea to Proposition Party' },
        { keys: ['alt', 'E'], label: 'Edit the idea saved in the last 5 minutes (in Add idea)' },
        { keys: ['alt', 'I'], label: 'Toggle IMAX mode' },
        { keys: ['?'], label: 'Show this shortcuts reference' },
        { keys: ['esc'], label: 'Close overlay / clear selection' },
      ],
    },
    {
      title: 'Navigate',
      shortcuts: [
        { keys: ['alt', 'C'], label: 'Search' },
        { keys: ['W / S'], label: 'Hold to scroll up / down (also ↑ / ↓; not while typing or with a selection)' },
        { keys: ['alt', 'T'], label: 'Open Today; press again to jump to the next unchecked task' },
        { keys: ['alt', 'H'], label: 'Open List History' },
        { keys: ['alt', 'N'], label: 'Open Notes' },
        { keys: ['alt', 'P'], label: 'Open Projects' },
        { keys: ['alt', 'B'], label: 'Open Ideas' },
        { keys: ['alt', 'D'], label: 'Open Days' },
        { keys: ['alt', 'E'], label: 'Open Lists; press again to view today\'s list' },
        { keys: ['alt', 'V'], label: 'Open Quizzes' },
        { keys: ['alt', 'S'], label: 'Open Settings' },
        { keys: ['alt', 'Z'], label: 'Open Situate' },
        { keys: ['alt', 'Q'], label: 'Previous day, template, or quiz' },
        { keys: ['alt', 'W'], label: 'Next day, template, or quiz' },
      ],
    },
    {
      title: 'Selecting items',
      shortcuts: [
        { keys: ['mod', 'A'], label: 'Select all items' },
        { keys: ['mod', 'shift', 'A'], label: 'Select focused item, then all items' },
        { keys: ['enter'], label: 'Add a task or idea after the selection' },
        { keys: ['up'], label: 'Edit selection from start', alt: ['left'] },
        { keys: ['down'], label: 'Edit selection from end', alt: ['right'] },
        { keys: ['shift', 'up'], label: 'Extend selection', alt: ['shift', 'down'] },
        { keys: ['mod', 'shift', 'up'], label: 'Directly select / extend items', alt: ['mod', 'shift', 'down'] },
        { keys: ['esc'], label: 'Clear selection / leave the task or idea editor' },
      ],
    },
    {
      title: 'Editing items',
      shortcuts: [
        { keys: ['mod', 'D'], label: 'Toggle done (keeps selected items selected; Today and Ideas)' },
        { keys: ['mod', 'D'], label: 'Toggle selected checkboxes (in Notes)', alt: ['mod', 'enter'] },
        { keys: ['mod', 'R'], label: 'Hide / show children of the active or selected items (Today, Ideas and Notes)' },
        { keys: ['alt', 'F'], label: 'Focus task on Today (collapse other branches, open its subtasks; again to restore)' },
        { keys: ['alt', 'F'], label: 'Open the active task’s link in project details' },
        { keys: ['alt', 'G'], label: 'Go to the link at the mouse or cursor, else from the active task or idea (web or any Balance destination; first web URL takes priority)' },
        { keys: ['W / O'], label: 'Select previous list item (overlay and List History)' },
        { keys: ['S / L'], label: 'Select next list item (overlay and List History)' },
        { keys: ['E'], label: 'Edit selected list item (overlay)' },
        { keys: ['[ / ]'], label: 'Selected list / untimed day-template probability −/+5% (first day-template option)' },
        { keys: ['altOrMod', '[ / ]'], label: 'List / untimed day-template probability −/+5% at caret (Shift also works)' },
        { keys: ['T'], label: 'Add fresh time / clear time from selected items' },
        { keys: ['['], label: 'Move selected start earlier / later', alt: [']'] },
        { keys: ['shift', '['], label: 'Move selected end earlier / later', alt: ['shift', ']'] },
        { keys: ['alt', 'shift', 'T'], label: 'Add fresh task time / clear time' },
        { keys: ['alt', '['], label: 'Move task start earlier / later', alt: ['alt', ']'] },
        { keys: ['mod', '['], label: 'Move task end earlier / later', alt: ['mod', ']'] },
        { keys: ['altOrMod', 'shift', '[ / ]'], label: 'Shift task time earlier / later' },
        { keys: ['alt', 'shift', 'T'], label: 'Add / remove time at the caret (in Notes; the keys above adjust it)' },
        { keys: ['alt', 'up'], label: 'Move item; hold to repeat (↑ pauses once before checked)', alt: ['alt', 'down'] },
        { keys: ['meta', 'ctrl', 'up'], label: 'Move note line up / down (in Notes)', alt: ['meta', 'ctrl', 'down'] },
        { keys: ['tab'], label: 'Indent', alt: ['shift', 'tab'] },
        { keys: ['mod', 'shift', 'S'], label: 'Strikethrough' },
        { keys: ['mod', 'C'], label: 'Copy items' },
        { keys: ['mod', 'X'], label: 'Cut items' },
        { keys: ['mod', 'V'], label: 'Paste items; paste text or images into the focused editor' },
        { keys: ['mod', 'alt', 'shift', 'V'], label: 'Paste item text only' },
        { keys: ['del'], label: 'Delete selected items' },
      ],
    },
    {
      title: 'Ideas',
      shortcuts: [
        { keys: ['mod', 'V'], label: 'Paste copied items at the focused or selected idea, else into the open bucket' },
        { keys: ['G / P / A / T / U / B'], label: 'Move the selected ideas to Genuinely / Possibly / Afterlife / Trash / Proposition Party / Backlog' },
        { keys: ['mod', 'shift', 'A'], label: 'Select the focused idea or subidea, then all' },
        { keys: ['up'], label: 'Select the previous / next idea', alt: ['down'] },
        { keys: ['left'], label: 'Edit selection from start / end', alt: ['right'] },
        { keys: ['tab'], label: 'Indent / outdent the selected ideas', alt: ['shift', 'tab'] },
        { keys: ['shift', 'up'], label: 'Select the idea above / below too (also with mod, or from an idea\'s text)', alt: ['shift', 'down'] },
        { keys: ['del'], label: 'Move the selected ideas to Trash' },
        { keys: ['X'], label: 'Cut the selected ideas (also with mod)' },
        { keys: ['mod', 'C'], label: 'Copy the selected ideas' },
        { keys: ['Y / N'], label: 'Sorting: answer the key question' },
        { keys: ['C'], label: 'Sorting: mark the idea done, keeping it in its group' },
        { keys: ['B'], label: 'Sorting: back one idea', alt: ['left'] },
        { keys: ['M'], label: 'Sorting: append this idea to the previous one' },
        { keys: ['E'], label: 'Sorting: edit the idea and its subideas (Esc saves)' },
        { keys: ['I'], label: 'Sorting: view the idea on the Ideas page' },
        { keys: ['alt', 'G'], label: 'Sorting: open a link in the idea' },
        { keys: ['mod', 'enter'], label: 'Voice idea: play or pause the selection' },
        { keys: ['Space'], label: 'Voice idea: play or pause, outside the text' },
        { keys: ['X'], label: 'Sorting: after Yes, cut the idea to the clipboard' },
        { keys: ['D'], label: 'Sorting: after Yes, add the idea to the day being generated' },
        { keys: ['alt', 'Q'], label: 'Generating a day: leave for the previous day (back within 5 min resumes)', alt: ['alt', 'W'] },
        { keys: ['N'], label: 'Sorting: after Yes, add the idea to a new note' },
        { keys: ['Y / N'], label: 'Sorting: after Add to new note on a voice idea, include the recording or not' },
      ],
    },
    {
      title: 'Situate quiz',
      shortcuts: [
        { keys: ['Y / N'], label: 'Yes / No' },
        { keys: ['1 / 2 / 3'], label: 'Pass for 5 / 15 / 60 minutes' },
        { keys: ['4'], label: 'Pass until the mode turns back on / with no limit' },
        { keys: ['enter'], label: 'Okay, after the quiz is not passed' },
      ],
    },
    {
      title: 'Calendar check (generating a day)',
      shortcuts: [
        { keys: ['enter'], label: 'Done' },
        { keys: ['D'], label: 'Add "Empty out your calendar" to the top of the day (not two days running)' },
        { keys: ['meta', 'V'], label: 'Paste an idea or event and sort it, already answered Yes' },
      ],
    },
    {
      title: 'Resurfaced note',
      shortcuts: [
        { keys: ['enter'], label: 'Done' },
        { keys: ['alt', 'G'], label: 'Open the first link in the note (web links take priority)' },
        { keys: ['O'], label: 'Open the note' },
        { keys: ['C'], label: 'Copy the note to a new note' },
      ],
    },
    {
      title: 'Template review (from a review link)',
      shortcuts: [
        { keys: ['left'], label: 'Discard item (instant)', alt: ['del'] },
        { keys: ['right'], label: 'Keep item (after the 2-second read bar fills)', alt: ['enter'] },
        { keys: ['esc'], label: 'Cancel review without changing the template' },
      ],
    },
    {
      title: 'Celebration review',
      shortcuts: [
        { keys: ['left'], label: 'Previous / next celebration', alt: ['right'] },
        { keys: ['Y'], label: 'Keep and continue' },
        { keys: ['N'], label: 'Mark for removal and continue' },
        { keys: ['C'], label: 'Copy removal list' },
        { keys: ['esc'], label: 'Close review' },
      ],
    },
  ]
</script>

<OverlayModal title="Keyboard shortcuts" ariaLabel="Keyboard shortcuts" z={90} {onClose}>
  <div class="shortcuts">
    {#each groups as group}
      <section class="shortcut-group">
        <h4>{group.title}</h4>
        <dl>
          {#each group.shortcuts as shortcut}
            <div class="shortcut-row">
              <dt>{shortcut.label}</dt>
              <dd>
                <span class="combo">
                  {#each shortcut.keys as token}
                    <kbd>{tokenLabels[token] ?? token}</kbd>
                  {/each}
                </span>
                {#if shortcut.alt}
                  <span class="combo-sep">/</span>
                  <span class="combo">
                    {#each shortcut.alt as token}
                      <kbd>{tokenLabels[token] ?? token}</kbd>
                    {/each}
                  </span>
                {/if}
              </dd>
            </div>
          {/each}
        </dl>
      </section>
    {/each}
  </div>
</OverlayModal>

<style>
  .shortcuts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 22px 32px;
  }

  .shortcut-group h4 {
    margin: 0 0 10px;
    color: var(--muted);
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  dl {
    margin: 0;
    display: grid;
    gap: 9px;
  }

  .shortcut-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 14px;
  }

  dt {
    min-width: 0;
    color: var(--ink);
    font-size: 13.5px;
  }

  dd {
    margin: 0;
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .combo {
    display: inline-flex;
    gap: 3px;
  }

  .combo-sep {
    color: var(--muted);
    font-size: 12px;
  }

  kbd {
    display: inline-grid;
    place-items: center;
    min-width: 20px;
    height: 22px;
    padding: 0 6px;
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    border-radius: 5px;
    background: var(--paper);
    color: var(--ink);
    font-family: inherit;
    font-size: 12px;
    line-height: 1;
    white-space: nowrap;
  }
</style>
