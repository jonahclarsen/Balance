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

Plain copy and paste did not change: a copy takes 1 ms of work and a paste is
on screen in about 30 ms. Typing, checking, startup, and opening Notes and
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
