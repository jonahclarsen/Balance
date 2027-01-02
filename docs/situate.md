# Situate

Situate adds app boundaries to Balance on macOS and Android.
Review the modes in **Situate**, then grant the device permissions.
With sync on, rules, descriptions, schedules, on/off state and passes follow you across
devices, so turning a mode off on one turns it off on the others. Blocking keeps working
from each device's own copy, which updates while Balance's main window is running
(within 30 seconds while a Mac's window is hidden). On Android, background sync also
updates it about every five minutes while Balance is closed; schedule changes wait
until Balance is opened, and edits not yet synced from the phone hold back all updates until then.
A Mac starts the shared copy from its customized rules; a phone adopts it and never
starts it. Planner data is never shared with integrations.

## Defaults

- **Dolo:** social apps, messaging (Google Messages, WhatsApp, Messenger, Instagram,
  Feurstagram, Signal), and entertainment. Resets at 7 a.m. and evening. Its
  off quiz asks whether you got up and thrust your chosen object in and out of
  your bag.
- **Touch grass:** AI chats and entertainment. Turns on only at evening, with
  heads-ups 15 and 5 minutes before. Turned on by hand during the day, it turns off without
  a quiz. At night, confirm that you just peed and spent
  a minute in bed with the lights off and Herdr muted. Passes last 50 minutes, or
  25 minutes after the late-night boundary; a pass still running at the boundary drops to 25.
- **Discord:** the Discord app and website on Mac and Android, manually enabled.
- **Active Projects** runs from 7 a.m. until the later of 7:30 p.m. and sunset + 2 hours.
  **Turn on for 1 hour** adds an hour from the moment you press it.

This reminder blocks no apps or websites, has no quiz, and shows its description
when clicked in the sidebar. A reminder's start or end can use a clock time alone
or the later of that time and sunset plus an offset.

Each mode has a description, shown on its card and in the notification when it
turns on, a color used across Balance while it is on, and a device list (desktop, mobile, or
both). A mode appears only on the devices it covers, and edits save as you make them.

Evening is the later of 9:30 p.m. and sunset + 4 hours. The late-night boundary is
sunset + 8 hours. Times after sunset round to the nearest 15 minutes. Sunset is calculated offline for
the largest Canadian city sharing the device's time zone (Vancouver for Pacific time,
Toronto for Eastern, and so on). Synced devices share one city, since a phone and a
computer can report different time zones with the same clock: a computer picks it
first, then whichever device last moved to another time zone. Outside those time zones, or when there is no sunset,
the fallback times are 9:30 p.m. and 2:30 a.m.
The 7 a.m. Situate reset does not change the planner's day boundary.

Scheduled modes turn on at morning and evening, or only at **Evening**; passing a
mode's quiz turns it off for 5, 15, or 60 minutes, or until the next one (until you turn
it on, for a mode turned on only by hand). When the answers already set a length, as
Touch grass's night passes do, there is no choice. An evening-only mode turned on by hand
during the day stays on until morning at most, and has no day quiz. There is no global switch: set a mode
to **Only by hand** to keep it off until you turn it on. Overlapping modes must each
be passed. A **Heads-up** notifies 15 or 5 minutes before an off mode comes back on,
whether at its scheduled time or when a pass ends.
Within an hour of a mode turning on or off, its pill in the sidebar and home screen widget
counts down the minutes; a mode about to turn on appears faded, and clicking its sidebar pill turns it on now.

Entertainment has a separate pass for one site, offered from a blocked site's gate
or the Mac app prompt. After its quiz, choose 5, 15, or 60 minutes. One quiz, edited under **Entertainment access**,
covers every mode that blocks the site, so passing it once unblocks the site in all
of them. Answer no to “Is this visual entertainment?” for work use. Answering yes
requires confirming a meal, dishes, bath, or toothbrushing. Each mode's day and night
quizzes, required answers, and conditions on earlier answers can be edited independently.

## Mac and Chrome

Keep Balance running. Closing its main window while Situate has rules leaves
it running in the background. App activation monitoring hides blocked apps and
opens the quiz, which names the app; passing brings the app back to the front. Passing a quiz opened from a blocked page brings
its browser back the same way. Quitting the blocked app, or that browser, closes its quiz. Quitting Balance stops native app
monitoring. Add Balance to macOS Login Items if it should start after login.
Activation notices use macOS notification permission and obey system Focus settings.
They announce scheduled changes and expired passes, not modes you switch by hand. A notice clears once
its mode changes again, on Mac and Android.

Balance checks Chrome and Brave for the extension (reading only its entry in each
profile's preferences) and shows a warning until every installed browser has it.
**Set up** copies the extension to `~/.local/share/balance-situate/extension`,
installs the native messaging host for each browser, and lists the steps:
open the extensions page, enable Developer mode, then **Load unpacked** that folder.
Its public manifest key keeps the ID stable.

The extension reads only a small local Situate status file through Chrome native
messaging. No web server, Discord token, message content, browsing-history log,
or planner database is involved. Website permissions cover custom domains and
embedded media. Enter opens the first quiz a blocked page lists. Its link passes only its host name, which the quiz shows. Blocking facebook.com leaves Meta's work tools open (business, adsmanager
and developers.facebook.com, including Events Manager) unless a target names them. Blocking youtube.com likewise leaves
studio.youtube.com open. Blocking claude.ai or chatgpt.com leaves its settings
(such as `claude.ai/new#settings/usage` and `chatgpt.com/settings/usage`) open. It checks pages and single-page navigation once per second.
If Balance isn't running when a block is due, the feed goes stale 10 seconds later and
the extension restores the configured boundaries until Balance refreshes it. Heads-ups
and reminders never make it stale, and after sleep the extension gives Balance 5 seconds
to refresh it first. Before the first successful connection, the popup reports setup is incomplete.

For Frank, the Chrome host refreshes all thread IDs from Frank's existing session index,
only while a Discord tab is open (at most every 30 seconds). No Frank code changes or
Discord token are needed. Create a private (0600) `~/.local/share/balance-situate/frank-sync.json`:

```json
{"host": "oracle-arm", "sessions": ["/absolute/Frank/state/sessions.json"]}
```

Use each instance's actual `FRANK_STATE_DIR/sessions.json` path. Balance installs
`sync-frank.py` next to the native host, which runs it over SSH. The fixed remote
reader outputs **only numeric Discord thread IDs**; session data and messages stay
on Frank's host. It atomically updates a private local `frank-threads.json`;
known IDs remain blocked during SSH outages. Newly created threads become known
on the next successful refresh. The Chrome host adds these IDs only to Touch grass.
For multiple instances on one host, list each index in `sessions`. The SSH
account needs read access to those indexes; the helper never elevates privileges.
If an instance is unavailable, it retains the previous combined list. Different
hosts can instead export a combined ID list into the same private
`frank-threads.json` contract. A channel ID can also be added as a **Discord**
target; that blocks only threads opened inside the channel, not the channel itself.
For a thread opened on its own page, the extension reads the thread's parent channel
from the element IDs in Discord's channel list; a thread missing from that list is
not recognized unless it is a Frank thread.

## Herdr and Cactus

The optional adapters read `~/.local/share/balance-situate/status.json` (directory
0700, file 0600). Its allowlisted contract contains mode IDs/names, app/domain
rules, active state, next on/off time, heads-up minutes, expiry, and the quiz link. It contains no coordinates, quiz
answers, tasks, notes, recovery keys, or notification text. Readers cannot write
grants or run shell commands through the feed.

The local `herdr-broken` patch hides Codex/Claude tab content while Touch grass is
on, mutes sounds, and opens the Balance quiz with Enter. Ctrl+C/Cmd+C still
interrupt the hidden agent and Cmd+W still closes its tab. Other tabs work. In the
Herdr app, Active Projects gates agents the same way, without a quiz, in every space
except those locked in by right-clicking the space and choosing **Lock in**. Rebuild
and install that helper normally; attached clients must reattach to load the new
renderer, preserving their running terminal sessions.

The Cactus adapter shows an active night-pass countdown in its window and menu
bar. Its own timer continues underneath. Touch grass's 5-minute heads-up starts a
5-minute Cactus timer. Cactus cannot extend a Situate pass.
The Mac widget opens a compact Situate window, without loading the planner.
Android's widget can resize vertically and includes active mode controls.

## Android notification history

When access is missing, a compact permission notice appears at the top of Situate.
Tap it to see only the missing permissions, what stops working, and an **Enable**
button for each. The notice disappears when all access is granted. It rechecks when you return
from Settings. It also checks battery optimization and, on Samsung, explains the
separate sleeping-app setting that Android cannot report.

Grant notification access for logging/silencing and accessibility access for app
blocking. Notifications from blocked apps are cancelled, including messages containing codes.
A 4–8 digit number (other than a year from two years ago to six years ahead,
part of a phone number, an amount, a four-digit time such as “1130 p.m.”, or a
four-digit Street/Road address), or the words “verification code”, produces
a Balance **Sign-in code received** notification instead, unless that app's
**Codes** toggle in the blocked list is off (it is off by default for Discord and Signal). It shows only the extracted
number(s) and app name, with no sender or message text. If the phrase is present
but no matching number is available, it shows only the app name. Balance needs
notification permission for these replacement notices. Repeated copies of the same
code from one app are forwarded once per ten minutes, including grouped copies.
For bundled conversations, only the newest message can produce a code notice; an old code does not produce another notice for later messages.
Silencing happens before archiving. When a mode turns on, or Android rebinds the
listener after unbinding it in the background, notifications already showing from
apps it blocks are silenced too. The notification listener and its archive run in a
separate process from the planner and app blocker, so a busy or restarted planner
does not interrupt notification cancellation. The listener watches rule edits and
sweeps at schedule changes and pass expiry independently of the planner. It also
rechecks when the screen wakes.
Android delivers listener callbacks after posting notifications, so cancellation
cannot guarantee that an initial sound, vibration, or banner is prevented. Also grant **App detection access** (Android Usage access) so Situate
can recover the current app after a service restart or a missed accessibility
switch. It checks Android's activity identities once per second while unlocked;
only the newest app identity and timestamp stay in memory. On a cold start it
checks at most the previous 24 hours, then small incremental windows. It never
saves a usage log, reads screen text, or sends usage events to integrations.
Without this access, accessibility events still work, but missed-event recovery
is unavailable. Enable **Mode notifications** so activation notices can appear. The accessibility service requests window-change identities only; it
cannot retrieve screen content or perform gestures. The blocker runs in its own process, separate from the planner and WebView.
A service-owned accessibility overlay covers a blocked app while the quiz opens, naming the mode
and saying the quiz is opening. Android can drop or hold that launch, and an app that is still
starting can open its next screen over it, so the blocker asks again every second (up to 8 times)
until Balance is in front. After 4 seconds the overlay also offers an **Open quiz** button. Back to
that app from Balance, it stays with an **Open quiz** button instead of reopening the quiz; leaving for
another app or Home ends that visit. It
rechecks the current rules while an app is open, dismisses the gate when a pass or
rule edit allows it, and re-blocks when a pass expires. Home, Back, locking the
screen, and disabling accessibility release the overlay. Keyboard and system-panel
events do not replace the foreground app identity. Grant exact-alarm permission
for schedule changes during idle; without it Android may delay alarms.

On Samsung, set Balance's battery use to **Unrestricted** and add it under
**Settings → Battery → Background usage limits → Never sleeping apps** (called
**Never auto sleeping apps** on some One UI versions). Samsung's sleeping and deep
sleeping controls are separate from Android's battery optimization. See
[Samsung's app-management documentation](https://developer.samsung.com/mobile/app-management.html).
A force-stopped app or a disabled accessibility service cannot block other apps;
reopen Balance or re-enable accessibility after deliberately stopping it.

History is separate from the planner, in Android's no-backup directory. Payloads
use AES-GCM with fresh nonces and a separate Android Keystore key. App identities
and word-search terms use keyed HMAC indexes. No keys or plaintext notification
bodies are written to SQLite, synced, backed up, or sent to integrations. Receipt
and local-open timestamps and blocked flags are unencrypted indexes. OS-delivered
notification text may already be redacted. Android 15+ hides one-time codes from
listeners; Situate lets those notifications through and does not archive them.
It also keeps the summary of any group containing one, because cancelling a summary
removes the whole group.
Android may not let a listener cancel every persistent/system notification.

After passing a mode's quiz on Android, Balance offers the notifications that mode
silenced since it turned on, except Discord's: **Show** lists them by app, and tapping
one opens it like an entry in history. The offer closes after one minute. Choosing
**Show** gives the list its own minute before it closes. Each notification is offered once.

In chats, each message is a separate entry that keeps its original text and time, so
later messages, edits and deletions don't replace it. A message deleted before Android
delivers it to Situate can't be kept. When Android reconnects the listener, notifications
still showing are added to the history.

Search whole words, filter by app or mode, show blocked entries, or sort by when
received or opened from this archive. “Opened here” is not a claim that Balance
knows when a notification was read elsewhere. Original notification actions are
kept in memory (up to 500); after process restart or expiry, tapping opens the
originating app instead. Export streams newline-delimited JSON to an Android
file-picker destination; it creates readable text only at the chosen destination.
A cloud-backed destination uploads that export. Delete history from the archive
controls when no longer needed.

These are voluntary friction controls. OS permissions, disabled extensions,
other browsers, direct terminal clients, or quitting the app can bypass them.
They are not a parental-control or hostile-user security boundary.

## Verification

`pnpm test:unit`, focused Situate browser tests, extension policy tests, native
Rust parity fixtures, Swift bridge checks, and Android generator checks cover the
rules and interfaces. CI runs the full browser suite and native tests. Android's
emulator smoke test explicitly opts into a separate synthetic archive fixture
with test-only keys, verifying encrypted persistence, search, filtering, updates,
reopening, export, and deletion. No installed personal database is a test fixture.

The Android lifecycle workflow also tests Situate with the R8-shrunk APK on API
31, 34, and 36. Its disposable emulator checks activation over an already-open
app, pass dismissal and expiry, overlapping modes, scheduled activation, repeated
launches, Back/Home, lock/unlock, accessibility reconnection, target removal, and
notification blocking/unblocking, cancellation while the planner is stalled or killed,
rule-edit sweeps, and notification-listener reconnection. Dispatch `android-lifecycle-tests.yml` on a test
branch with `scenario=situate` for a focused run; pushing a branch alone does not start the Android build workflow.

The blocking implementation was informed by static inspection of AppBlock 7.22.0
(version code 583), downloaded from APKPure on 2026-10-30. Its base APK SHA-256 was
`cd42de9b90e701af6a5448c3f5b87ce37ffe9d71bc3000baf6900aa103ec39a3`.
`OverlayService` and `OverlayServiceV2` construct full-screen `WindowManager`
windows (type 2038), and `LockAccessibilityService.onAccessibilityEvent` queues
work on a separate executor. Balance uses Android's service-bound
`TYPE_ACCESSIBILITY_OVERLAY` instead, which needs no additional draw-over-apps
permission, and keeps screen-content retrieval disabled. No APK or third-party
implementation code is included in this repository.

For failure testing, dispatch `android-lifecycle-tests.yml` with
`scenario=situate-stress`. It builds two empty native fixture apps, an empty WebView host in the planner
process, and an optimized,
debuggable Balance APK. A hook inserted only into the generated CI APK can discard
accessibility events; the shipped source contains no event-loss switch. The matrix
covers API 31/34/36/37 and restart, missed-event, seeded-navigation, and idle scenarios.
It repeatedly kills the planner while asserting that the blocking process stays
alive, kills the blocking process separately, reconnects without a fresh
launch, revokes Usage access, delays callbacks and legitimate resume acknowledgements,
rejects foreign resume broadcasts, exercises the keyboard and late pane
events, forces Doze across a pass expiry, and waits ten minutes under restricted
background execution. Results and synthetic service/window traces are artifacts.
These AOSP/Google emulator restrictions exercise recovery paths; they do not emulate
Samsung Device Care or prove behavior on physical One UI devices.

Use `situate_case` or `situate_api` to rerun a single stress axis; `apk_run_id`
reuses the same optimized fixture APK so harness fixes do not require rebuilding.
Set `situate_api=37` and `situate_pages=16k` for native 16KB page-size coverage.
Google publishes the Android 17 platform/image as `android-37.0`; the workflow maps
API 37 to that package name. Android 17 is included for newer Galaxy software; Samsung publishes regional
[S25 update notes](https://doc.samsungmobile.com/SM-S931Z/032899250324/eng.html).

The 2026-11-03 reliability audit reproduced missed switches and failed reconnection
in the [baseline APK](https://github.com/jonahclarsen/Balance/actions/runs/41720676160).
After the fixes, the [full stress matrix](https://github.com/jonahclarsen/Balance/actions/runs/41731301599)
passed all 64 cases: 400 seeded transitions, 40 repeated planner-process kills,
separate blocker-process recovery, missed events, and idle expiry across all four
APIs. The [isolated missed-event rerun](https://github.com/jonahclarsen/Balance/actions/runs/41732709913),
[real-app blocking and quiz flows](https://github.com/jonahclarsen/Balance/actions/runs/41732277928),
and [Android 17 16KB run](https://github.com/jonahclarsen/Balance/actions/runs/41731309360)
also passed. The [signed arm64 build and Android smoke tests](https://github.com/jonahclarsen/Balance/actions/runs/41731394491)
passed. This evidence covers disposable emulators, not physical Samsung firmware.
