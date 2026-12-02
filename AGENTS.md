# Balance — agent guidance

## Work in an isolated worktree except for one-edit changes

Before changing any code or project files, create a dedicated Git worktree and
make the complete change there. The main checkout is often running Balance in
development mode for normal use, so incomplete edits there cause disruptive
rebuilds and visible UI churn. Test and finish the work in the worktree first;
only then bring the completed change onto `main`, resolve any integration issues,
and push it. Once the change is integrated and pushed, completely remove the
dedicated worktree and delete its temporary branch so no worktree directory or
stale Git worktree metadata is left behind. Do not use the main checkout as a
live editing workspace.

After creating a worktree, run pnpm install --frozen-lockfile --offline.

Exception: if a change is genuinely trivial and can be completed with a single
edit tool call, make it directly on `main` instead of creating a worktree. If it
requires a second edit or expands in scope, move the work to a dedicated
worktree before continuing.

## This is a public repo — never commit secrets

Balance is open source and the remote is public. Never commit API keys, tokens,
passwords, private keys, sync/relay credentials, or personal data — anything
pushed here is world-readable and stays in the git history even after removal.
Keep secrets in untracked local files (`.env*`, gitignored) or the OS keychain,
and reference them via environment variables. In CI, use GitHub Actions secrets.
Before committing, check the diff for anything credential-shaped; if a secret
does get pushed, treat it as compromised and rotate it.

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

After completing a code change, always commit it and push to the remote — don't
leave work uncommitted. Use a clear commit message describing the change.

Watch out for changes and commits happening while you are working, be sure to
keep commits separate.

## Keep the keyboard-shortcuts reference in sync

Keyboard shortcuts live in `handleGlobalKeydown` in `src/App.svelte`, and the
user-facing reference is a hand-maintained list in
`src/lib/KeyboardShortcutsModal.svelte` (opened with `?`). These can drift.
Whenever you add, remove, or change a shortcut in `handleGlobalKeydown`, update
`KeyboardShortcutsModal.svelte` in the same change so the modal stays accurate.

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

Never run the full `pnpm test:visual` suite, the `mobile` or `webkit-*`
projects, or any `*-performance` config or profile locally. Push the branch and
let CI run them (`frontend-tests.yml` runs automatically; trigger profile
workflows with `gh workflow run <workflow> --ref <branch>`), then check results
with `gh run watch` or `gh run view`.

## Preserve Goal Rhythm rendering containment

Do not animate inherited CSS variables or backgrounds on `:root` or `body`.
Keep Iridescent border animation scoped to the decorated pseudo-elements and
full-window motion on the fixed compositor layer. Goal Rhythm deliberately
overrides the theme's border variables at its panel boundary. Without those
boundaries, an animation can repeatedly style and paint every cell in Goal
Rhythm, including thousands of offscreen cells. Preserve the
`goal-history-day-row` and `goal-history-day-chunk` wrappers and their
`content-visibility`/intrinsic sizing when changing `GoalHistoryPanel.svelte` or
its CSS. Unrelated task edits and scrolling must cause zero
`buildGoalDayCells` calls; a completion change should rebuild exactly once per
visible goal. When changing those wrappers, Goal Rhythm reactivity, or animated
theme variables, run the Goal Rhythm behavior tests and dispatch
`system-load-profile.yml`, which profiles interactions under CPU contention with
`graphite` and `iridescent`.

## Android: CI only — never build locally

Do **not** build, link, or run anything Android locally (no `tauri android build`,
no `tauri android init`, no Android SDK/NDK/gradle/emulator installs). The local
dev box doesn't have the toolchain and the disk is tight; attempting it wastes
time and risks the environment.

All Android verification happens in CI. Branch pushes do not start Android builds:
push the branch, then dispatch `android.yml` with `gh workflow run android.yml
--ref <branch>` for the debug APK and emulator smoke test. Set `build_release=true`
and `minify_release=true` when verifying the signed arm64 release APK. Situate's
optimized blocking and failure-recovery matrices are in `android-lifecycle-tests.yml`:
use `scenario=situate` or `scenario=situate-stress`, respectively.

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
message (after everything is committed and pushed) with this banner, exactly
as below and in a code block, so the user can see at a glance that the tab is
safe to close without reading. Don't close the tab yourself. Never show it when
the user needs to read, decide, verify, or answer something.

```
✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅
✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅
                                                               ----:-==-:                           
                                                            -=--:::::---==-.::::                    
                                                          ..::::::.......:--..::::-:                
                                                        ...:--:.............-::-++=::::             
                                                      ..:--.:-+*##*===--:.......:::...::            
                                                     .::.:=*#%%%%%%%%@%%%#+-:.....----::            
                                                    =*+++*###%%########%%%%#*+-.....::::            
                                                   =#++*######################*+:..::.=:            
                                                   *+=+*##%%#################***+::::--:            
                                                  -#+=++++++*@@%%%##########*****:::--..            
                                                  ++-##***#@%#%@@@@%######%%#***=::-=:.             
                                                 @@+#%#*#=:=**#%%%%#%##****#***+:..:-::             
                                                #@*##%#####*+=*****+*=*##%*+++*=:.::::              
                                                %%+##%%%%#*+****++#**==+##%*==+=::--*:              
                                               =@+#%@@@%*##%%#*+##***####*#+-=---:.:+               
                                               %#+#@@@%#*==***#*+#########==--.-=++:.               
                                                =#@@%#**##%%%##**#%@%%###*=:-:+%%@@+                
                                                +%@@%*--=+##%%##%%%@%%##*+-::+%@@@@                 
                                                +@@@%#*++++=-=*##%%%##**++-:-#@@@+                  
                                                -#@@@%%%%##**++*#%%%##*++-:-%@@%                    
                                                 -#%@@@@@@%%%##%%%%###*=-:-##*+                     
                                                 .:*%%@@@@@%%%%#%#%#*+-:-=+                         
                                                 -:-=+*******+++**+=-:-=*+.                         
                                                 #=+-+***++======---=*%#*-                          
                                                .*=##+===--=======+*%%#*+                           
                                             -=+=+=*%%%%###**+**#######*-                           
                                          =*#**+=++*##################*=-=**-                       
                                       -*##*+=-==*+*#################*++*###+                       
                                      *##*+-:-+#=**##############%#*+++*****+                       
                                  =++-++===+*##*-****#########%#*++++++++++=-=-                     
                               +***++-=+-+####*+=*#***#######*-:--+++++++---====+                   
            *+               +****=++=---=******+*#***###+--------:-====---===+==+=                 
           @@@*            -**++++=+==---=*****++*++++++------------:-----====+====+=               
          %@@@+           +*+++++=-==----=*****+++=====-=============----============++             
         -@@@@           ++++++++=-===----****+++=======================-======+======+++=          
     -+#%@@%@*         -++++=++===--=-----****+++==--=====================================++        
 *@@@%%%%@@%#-        :++++=++=====-------*#***=============================================++      
:%%%##%@@@@@%#       :+++++=========------*%#+==============================-=++++++=========++     
*@@@%%%%%%%%%#       ++++============---=-=+================================-=+++++++=========++    
+#%%%#%@@@@%++      =+=+==========-------=----=============================--=+===+++==========+=   
.%@@@%#%%##*=-     =+=--===========-==-=----=========+===================+=:-=====+=++==========+   
 *@%#%%@@%#--:    =+==-====================-=============================+--============---==++**=  
 +%%%%*==-:=:    =====================================--======+===========-====-==========+++++***  
  =#%#####%#   -+===================================-=------==================-========+===+++++**+ 
  ..-=+****:  :----=--=====================--====*##++=-=++**+====-=-==-======-========+====+++++*+ 
 --=------:::---------======================--==##%*=*++++*####+-======--====-===============++++++ 
:-.-*#%%%#+=-:-:----::-===================---==**+#*#%:-%+=--=**=-===-==-=----===============++++++:
✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅
✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅✅
```

The figure is converted from a photo by PattayaPatrol
(https://www.flickr.com/photos/194424926@N05/54263179086, CC BY-SA 2.0).
