# Balance — agent guidance

## Work in an isolated worktree except for one-edit changes

Before changing any code or project files, create a dedicated Git worktree and
make the complete change there. The main checkout is often running Balance in
development mode for normal use, so incomplete edits there cause disruptive
rebuilds. Only bring finished, tested work onto `main`, then push it, remove the
worktree and delete its temporary branch.

After creating a worktree, run pnpm install --frozen-lockfile --offline.

Exception: make a trivial change that takes a single edit tool call directly on
`main`. If it needs a second edit, move it to a worktree.

## This is a public repo — never commit secrets

Never commit API keys, tokens, passwords, private keys, sync/relay credentials
or personal data. Keep secrets in gitignored `.env*` files, the OS keychain or
GitHub Actions secrets. Check the diff before committing; if a secret does get
pushed, treat it as compromised and rotate it.

## Never decrypt or inspect the user's database

While working on Balance, never retrieve, reveal, export, or use the user's
database recovery key, including through the OS keychain or Android Keystore.
Never open or decrypt the user's installed database, a backup of it, or a copy
of it, and never use personal application data as a migration or test fixture.

Never take screenshots of the app running with the user's real data, or access
it in any other way.

All database, migration, recovery, backup, and sync tests must use databases
generated specifically for testing with synthetic data and test-only keys. If a
problem cannot be reproduced with generated fixtures, stop and explain what the
user can verify themselves without exposing their key or database contents.

## Preserve Situate's privacy boundary

Read [docs/situate.md](docs/situate.md) before changing Situate or its adapters.
Android notification history belongs in its separate encrypted, no-backup archive,
never in planner records, sync, widget snapshots, or integration status files.
Herdr, Cactus, and Chrome receive only the allowlisted rule/status contract; they
cannot grant passes or access planner data. Test notification history and terminal
gates with disposable synthetic fixtures, never installed user data.

## Always commit and push after making changes

After completing a code change, always commit it and push to the remote. Other
changes and commits may land while you work, so keep commits separate.

## Keep the keyboard-shortcuts reference in sync

Keyboard shortcuts live in `handleGlobalKeydown` in `src/App.svelte`, and the
user-facing reference is a hand-maintained list in
`src/lib/KeyboardShortcutsModal.svelte` (opened with `?`). Update both in the
same change.

## Build every modal with OverlayModal

Every modal goes through `src/lib/OverlayModal.svelte`, which owns the
backdrop, card, header, close button, dismissal, scroll lock and phone keyboard
fitting. Never hand-roll a backdrop or card surface; style only the content
inside, and add a prop to `OverlayModal` when a dialog needs something new. The
one exception is the native `<dialog>` in `ImageLayer.svelte`, which reuses the
`--radius-modal` and `--modal-backdrop` tokens.

`OverlayModal` ignores the click from the press that opened it, since touch
WebViews deliver that click to whatever appeared under the finger. Open
surfaces on `click` where possible; any other surface opened from `pointerdown`
or `pointerup` (drawers, menus) must use `ignoreOpeningPress` from
`src/lib/openingPressGuard.ts`.

## Keep the app code clean
This app currently only has one user, but it might have thousands in the future.
If there's a part of the code that's no longer used, there's no need to hold
onto regression tests or migration code for it forever, that just bloats the
codebase for no reason.

## Keep browser tests focused on useful behavior

Preserve coverage for persistence, undo, sync, keyboard editing, recovery errors,
and controls staying usable. Avoid pinning theme RGB values, font choices,
padding, or exact layout dimensions unless they protect a specific usability
regression. Remove tests for retired UI instead of restoring the UI to satisfy
them. Use `tests/helpers/navigation.ts` for primary navigation and generation
on desktop and mobile. Date fixtures must respect Balance's 5 a.m. day boundary;
time-editing fixtures should fix the clock rather than assume it is morning.
The baseline checks are `pnpm check`, `pnpm test:unit`, `pnpm test:relay`, and
`pnpm test:visual` (on CI; see below). The Frontend behavior tests workflow runs the full browser
suite, including desktop, mobile, and WebKit, rather than selected files only.

## Keep local test runs light — heavy suites run on CI

Several agent sessions often share this machine with the user's own work, and
full browser runs slow everything down. Locally, run only `pnpm check`,
`pnpm test:unit`, `pnpm test:relay`, and the specific visual spec files your
change touches on the desktop project, for example
`pnpm test:visual tests/visual/foo.spec.ts --project=desktop`. Local Playwright
configs already default to one worker; don't raise it.

From a worktree, set `PLAYWRIGHT_PORT` to a free port. Playwright otherwise
reuses whatever server already runs on 5123, which can be another checkout's:

```bash
PLAYWRIGHT_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])') \
  pnpm test:visual tests/visual/projects.spec.ts --project=desktop --grep 'active projects lead the list and sidebar'
```

Never run the full `pnpm test:visual` suite, the `mobile` or `webkit-*`
projects, or any `*-performance` config or profile locally; CI runs them.

Don't wait for CI before merging. Once the light local checks pass, merge to
`main`, push, clean up and finish; `frontend-tests.yml` runs on `main` by itself.
Wait for CI only when the user asks, when cutting a release, or when the change
can't be checked locally at all (such as Android).

## Keep theme animation contained

Do not animate inherited CSS variables or backgrounds on `:root` or `body`.
Keep Iridescent border animation scoped to the decorated pseudo-elements and
full-window motion on the fixed compositor layer. When changing animated theme
variables, dispatch `system-load-profile.yml`, which profiles interactions under
CPU contention with `graphite` and `iridescent`.

## Keep edits cheap

Read [docs/optimization.md](docs/optimization.md) before changing how Today rows
update, sticky parents, the page cache or Iridescent's animations. In WebKit,
`:has()` on tree rows restyles every parent on each focus change or row move.
Render rows through `WindowedItems` or `EachItem` and pass selection as
`RowSelection`, or every edit wakes every row. Keep `TaskListRing` before the rows.

## Keep retired goal data

The Goals feature was removed from the app, but its `goals` and
`goalCompletions` entity rows (and `generatedGoalId(s)` fields on plans) stay
in the database, checkpoints and sync so it can be restored from an older
commit. Never delete, migrate away or compact out that data, and keep the native
`replace_goal_data` handler and `goalCompletions` entity keys.

## Android: CI only — never build locally

Do not build, link, or run anything Android locally: no `tauri android build` or
`init`, no Android SDK, NDK, Gradle or emulator installs.

All Android verification happens in CI. Branch pushes do not start Android builds:
push the branch, then dispatch `android.yml` with `gh workflow run android.yml
--ref <branch>` for the debug APK and emulator smoke test. Set `build_release=true`
and `minify_release=true` when verifying the signed arm64 release APK. Situate's
optimized blocking and failure-recovery matrices are in `android-lifecycle-tests.yml`:
use `scenario=situate` or `scenario=situate-stress`, respectively.

## Area guides

Read the matching skill in `.agents/skills/` before touching its area. Only
`balance-widgets` is linked for Claude Code to discover by itself.

- `balance-themes`: themes, including removing or renaming one
- `balance-sync`: sync engine, pairing, relay and background scheduling
- `balance-widgets`: macOS and Android widgets, installing the macOS app
- `balance-siri`: Siri, Shortcuts, App Intents and `balance://` capture
- `profile-android-sync-catchup`: the Android background sync profiler

## Preserve operation compatibility

When adding or changing persisted actions, record fields, or collections, read
[the balance-operations skill](.agents/skills/balance-operations/SKILL.md).
Feature actions must use the stable storage vocabulary and preserve data from
newer clients through edits, undo and checkpoints. Verify changes with the
synthetic database and mixed-version CI before releasing.

## Keep the website screenshots current

The site and docs at balance.jonah.art show screenshots of the app. Whenever a
change alters what the app looks like (styling, layout, labels, or a captured
page's content), refresh them in the same piece of work: run
`pnpm site:capture` and `pnpm site:images`, check every image, update any docs
text whose labels changed, and commit the new `website/public/images/*.webp`
with the change. Details are in `website/README.md`.

## The website deploys on push

Pushing changes under `website/` to `main` deploys balance.jonah.art through
Cloudflare Workers Builds. Check the live page after pushing; `pnpm site:deploy`
deploys by hand if a build fails.

## Signal when nothing is left for the user

When working in a Herdr tab on the user's computer, if you fully solved the
request as asked and the user doesn't need to reply at all, end your final
message (after everything is committed and pushed) with the banner in
`docs/finished-banner.txt`, copied exactly into a code block, so the user can see
at a glance that the tab is safe to close without reading. Don't close the tab
yourself. Never show it when the user needs to read, decide, verify, or answer
something.
