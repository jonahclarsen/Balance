# Interface speed, December 2026

A pass over editing, the idea sorter, Notes, Search and page switches, aimed at
WebKit on macOS and the Iridescent theme. Behavior and looks stay the same.

## How it was measured

Playwright WebKit on an M1 Mac mini at 1728x1080@2x, with a synthetic workspace:
160 tasks today, 400 days, 500 lists, 250 notes and 1,040 ideas. Main and the
branch alternate, and the tables show the median of 15 runs. The machine was
shared with other jobs, so a difference under about 30% counts only if other runs
repeat it. Main against itself showed that much. "Painted" is the time from the
key press to the painted result. "Late frames" is the time lost to frames that
ran long in the 400 ms after the key press.

| Step | Metric | Before | After |
| --- | --- | --- | --- |
| Indent a task | painted | 142 ms | 59 ms |
| Back to Today | painted | 226 ms | 113 ms |
| Outdent a task | painted | 80 ms | 53 ms |
| New task | painted | 55 ms | 41 ms |
| Arrow to the next task | painted | 45 ms | 35 ms |
| Paste after cutting rows | painted | 45 ms | 34 ms |
| Select a row with Shift+Arrow | painted | 31 ms | 25 ms |
| Sorter: trash | late frames | 78 ms | 48 ms |
| Sorter: done | late frames | 80 ms | 58 ms |
| Sorter: undo | late frames | 49 ms | 39 ms |

Plain copy and paste did not change in this pass (the second one below did). Typing, checking, startup, and opening Notes and
Quizzes are also flat. Opening Ideas went from 64 to 73 ms, because Today now
stays mounted behind it.

Every run was also checked for sameness: the same key presses save the same
operations, and 91 screenshots match, except the sorter's answer buttons, whose
unlock timer lands on either side of a shot at random, and a few smoothing
pixels in the corners of Iridescent's task-list ring (at most 10/255).

## What changed

- **Sticky parents.** `stickyParentRows.ts` marks the row being edited with
  `data-text-focused`. The CSS used `:has([data-rich-text-input]:focus)`, which
  made WebKit restyle every parent on each focus change or row move. This was
  most of the indent and outdent time.
- **Page cache.** Notes, Ideas and Settings keep no page in memory, so visiting
  them no longer pushes Today out. The limits of three pages and 30 seconds stay.
- **Sorter warp.** The SVG filter covers only what each frame can reach. The
  filter is nearly all of the sorter's cost.
- **Task-list ring.** On WebKit, `background-clip: border-area` fills Iridescent's
  ring without a mask, which every edit had to composite over the whole list.
- **Today edits.** Unchanged rows keep their objects through deletes, edits run
  fewer `App.svelte` statements, tree walks skip leaves, and each row depends
  only on the selection and warnings it shows.
- **Saving.** The open day is written when it changes, not on every edit.
- **Reference caches.** Image, audio and task-reminder lookups are warmed after
  launch, and an edit rechecks only its own day.
- **Notes and Search.** A keystroke updates one note's card. A query searches
  once and formats each date once.
- **Situate.** The one-second check no longer builds year-long lists.

## Tried and dropped

- Stepping Iridescent's brand and active-page gradients eight times a second.
  Idle processor time on Notes and Ideas fell by half, but every key press was
  handled about 6 ms later, on main as well as on the branch. Continuous frames
  keep WebKit ready for the next key. Measure key presses, not just idle load,
  before calming an animation.
- Reading the native clipboard differently: a miss costs 0.03 ms.
- Moving persistence: it already runs off the main thread.
- Other ways to draw the theme rings (`clip-path: shape()`, linear gradients, own
  layers), or `border-area` on the window-sized ones: no repeatable gain, or the
  edges changed.
- A simpler sorter warp: faster, but looks different.
- Removing the sorter's backdrop blur or card ring: no gain.

## What is left

- Creating row components is nearly all of Today's first mount.
- A search with about 1,700 results takes about 200 ms to open, mostly rows.
- The Notes list builds every card while its menu is closed.

# Second pass: copy, cut and paste

Measured in a real WKWebView on the same shared M1 (1728x1000@2x, Iridescent,
160 tasks and 96 subtasks, native clipboard, synthetic data), main and the
branch alternating. "On screen" is from the key press to the presented frame.
About 9 ms of each figure is waiting for the 60 Hz display: a change that costs
nothing also takes that long.

| Step | Before | After |
| --- | --- | --- |
| Paste at the caret | 48 ms | 32 ms |
| Paste three selected rows | 43 ms | 37 ms |
| Cut | 68 ms | 37 ms |
| Paste after a cut | 55 ms | 37 ms |
| New task | 40 ms | 32 ms |
| Select a row with Shift+Arrow | 35 ms | 23 ms |

Those times move with the machine's load: an earlier run gave 42 to 31 ms for the
first row. Instructions per action are steadier (millions, web plus GPU process,
idle animation subtracted, median of 9):

| Step | Before | After |
| --- | --- | --- |
| Paste and delete | 303 | 205 |
| New task and undo | 309 | 211 |
| Select down and up | 222 | 120 |
| Arrow down and up | 253 | 123 |
| Type a character | 62 | 43 |

## What changed

- **Rows wake alone.** A legacy Svelte `{#each}` treats every item as changed
  when the list changes, even with `<svelte:options immutable />`. Our Svelte
  patch applies that option to items, so in `WindowedItems` and `EachItem` a row
  wakes only when its own object is replaced. `RowSelection` tells only the rows whose
  selection changed, and `RetainedDay` holds a day's IDs and warnings as state.
  A paste makes 60,000 calls, down from 161,000.
- **Task-list ring.** A conic gradient on a box as tall as the list is slow to
  draw. `TaskListRing` draws four edges with linear gradients whose stops hit the
  same colors. It comes before the rows: after them, WebKit gives each edge a
  layer as tall as the list, because the focused row has its own layer.
- **Row layers.** `opacity` on the drag dots gave every row a layer. The alpha is
  now in the color. The clock and chevron icons no longer clip.
- **Search.** Lowercase ASCII skips Unicode folding, a repeated line is scored
  once, and results stack without nested grids. Opening 1,660 results went from
  134 to 95 ms, and a date search from 126 to 62 ms.
- **Notes.** Cards use normal flow and stop building a preview at 90 characters:
  opening Notes went from 100 to 80 ms. Copying 650 numbered lines went from 24 to
  15 ms.
- **Projects.** The excerpt layout uses a class instead of four `:has()` rules:
  filtering went from 43 to 25 ms.
- **Ideas.** A list first paints only the rows on screen and mounts the ones
  around them in the next frame, so it shows 7-9 ms sooner.
- **Reference warm-up** after launch uses a third less processor time.

## Tried and dropped

- Runes in the list components instead of the Svelte patch. Removing a focused
  row blurs it during the update, and a runes component then throws
  `state_unsafe_mutation` when the blur handler sets state.
- A cheaper sorter warp with the same pixels: other filter primitives, fixed
  regions or fewer steps were no faster. The filter is still about half of a
  decision's 60 ms.
- `content-visibility: auto` on rows saves 6-8 ms, but scroll positions can jump.
- One size container per row costs about a fifth of a paste. Rows need it to
  adapt to their own width.
- Removing blur, the panel shadow, clip paths, transitions or sticky parents: no
  repeatable gain for paste.
- Masking only the ring's corners: the gradient is the cost, not the mask.
- Leaving hidden toolbars out of Project History: typing got slower.
- Hiding or delaying the Notes list: Notes opens faster, its menu opens slower.
- Skipping scroll restoration between pages: the layout only moves later.

The first pass's synthetic idea groups had the wrong IDs, so its sorter decisions
saved but never moved an idea behind the modal. The second pass fixed that.
