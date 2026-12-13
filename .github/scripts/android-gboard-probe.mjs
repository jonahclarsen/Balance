import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { lifecycleFixture } from './android-history-fixture.mjs'
import {
  adb, appPid, connectDevTools, launchApp, packageName, sleep, waitFor, waitForDatabaseReady,
} from './android-sync-profile-helpers.mjs'

assert(process.env.CI && adb(['shell', 'getprop', 'ro.kernel.qemu']).trim() === '1')
mkdirSync('gboard-probe', { recursive: true })
const keyboardPackage = 'com.google.android.inputmethod.latin'
const keyboard = adb(['shell', 'ime', 'list', '-a', '-s']).split('\n')
  .find((line) => line.startsWith(keyboardPackage + '/'))
assert(keyboard, 'The emulator image must include Google Gboard')
adb(['shell', 'ime', 'enable', keyboard])
adb(['shell', 'ime', 'set', keyboard])
assert.equal(adb(['shell', 'settings', 'get', 'secure', 'default_input_method']).trim(), keyboard)
adb(['shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1'])
adb(['shell', 'wm', 'dismiss-keyguard'])
console.log('Gboard selected; installing Balance')
adb(['install', '--no-streaming', '-r', 'balance-debug.apk'], { timeout: 120_000 })
console.log('Balance installed')
adb(['shell', 'pm', 'clear', packageName])
adb(['shell', 'run-as', packageName, 'mkdir', '-p', 'Balance'])
adb(['shell', 'run-as', packageName, 'touch',
  'Balance/large-sync-profile-complete', 'Balance/android-startup-profile-complete'])
adb(['shell', 'pm', 'grant', packageName, 'android.permission.POST_NOTIFICATIONS'], { allowFailure: true })
launchApp()
let client = await connectDevTools(await waitFor(appPid, 'Balance'))
const report = {
  keyboard: adb(['shell', 'dumpsys', 'package', keyboardPackage]).match(/versionName=(\S+)/)?.[1],
  webview: adb(['shell', 'dumpsys', 'webviewupdate']).split('\n').find(line => line.includes('Current WebView')),
  trials: [],
}

function screenshot(name) {
  const png = execFileSync('adb', ['exec-out', 'screencap', '-p'], { timeout: 15_000, maxBuffer: 10 * 1024 * 1024 })
  writeFileSync(`gboard-probe/${name}.png`, png)
}

function tap(x, y) {
  adb(['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))])
}

async function invoke(command, args) {
  return client.evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args ?? {})})`, 60_000)
}

try {
  assert(!(await waitForDatabaseReady(client)).failed)
  const fixture = lifecycleFixture(4)
  for (const [index, text] of ['Pick up milk', 'Buy green apples', 'Water plants', 'Take a walk'].entries()) {
    Object.assign(fixture.plans[0].items[index], { text, html: text })
  }
  await invoke('initialize_app_state', { stateJson: JSON.stringify(fixture) })
  await client.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    const status = await invoke('get_recovery_key_status')
    if (!status.confirmed) await invoke('confirm_recovery_key', { recoveryKey: status.recoveryKey })
    localStorage.setItem('balance:activePlanDate', ${JSON.stringify(fixture.activePlanDate)})
    setTimeout(() => location.reload(), 0)
  })()`)
  await sleep(700)
  client.close()
  client = await connectDevTools(await waitFor(appPid, 'reloaded Balance'))
  const { width, height, scale } = await waitFor(() => client.evaluate(`(() => {
    const editor = document.querySelector('.day-pane [data-plan-text-input]')
    if (!editor?.offsetHeight) return null
    return { width: screen.width * devicePixelRatio, height: screen.height * devicePixelRatio, scale: devicePixelRatio }
  })()`), 'synthetic tasks on Today', 60_000)
  const screen = adb(['shell', 'wm', 'size']).match(/(\d+)x(\d+)\s*$/m)
  assert(Math.abs(width - Number(screen[1])) < 3 && Math.abs(height - Number(screen[2])) < 3, 'Unexpected screen geometry')
  // Gboard's Return is the rightmost key of the bottom letter-layout row.
  const enter = { x: width * 0.92, y: height - 49 * scale }
  report.enter = enter

  for (const [index, placement] of ['end', 'middle', 'composing'].entries()) {
    const trial = { placement }
    report.trials.push(trial)
    await client.evaluate(`(() => {
      const editor = document.querySelector('[data-plan-text-input-id="lifecycle-item-${index}"]')
      if (!editor) throw new Error('Missing synthetic fixture editor')
      editor.scrollIntoView({ block: 'nearest' })
      window.probeEditor = editor
      window.probeEvents = []
      for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend']) {
        editor.addEventListener(type, event => {
          const entry = { type, key: event.key, inputType: event.inputType, data: event.data,
            trusted: event.isTrusted, composing: event.isComposing, cancelable: event.cancelable, html: editor.innerHTML }
          window.probeEvents.push(entry)
          queueMicrotask(() => { entry.prevented = event.defaultPrevented; entry.after = editor.innerHTML })
        }, { capture: true })
      }
      window.probeState = () => {
        const range = getSelection().rangeCount ? getSelection().getRangeAt(0) : null
        return {
          focused: editor === document.activeElement,
          html: editor.innerHTML, visualText: editor.innerText,
          height: editor.getBoundingClientRect().height,
          caret: range && [range.startContainer.nodeName, range.startOffset, range.getBoundingClientRect().top],
          rows: [...document.querySelectorAll('.day-pane [data-plan-text-input]')].map(el => el.innerText),
        }
      }
    })()`)
    // Trusted touch focuses the field and summons the real input method.
    const point = await client.evaluate(`(() => {
      const rect = window.probeEditor.getBoundingClientRect()
      return { x: rect.left + 20, y: rect.top + rect.height / 2 }
    })()`)
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await waitFor(() => /mInputShown=true|mImeWindowVis=3|mImeWindowVis=7/.test(
      adb(['shell', 'dumpsys', 'input_method'])), 'Gboard to be visible')
    await client.evaluate(`(() => {
      const editor = window.probeEditor
      if (document.activeElement !== editor) throw new Error('The task missed focus')
      const selection = getSelection()
      selection.selectAllChildren(editor)
      selection.collapseToEnd()
      if (${placement === 'middle'}) selection.collapse(editor.firstChild, 4)
    })()`)
    await sleep(350)
    if (placement === 'composing') {
      // Tap a letter on Gboard to exercise its composing-text route.
      tap(width * 0.43, enter.y - 53 * scale)
      await waitFor(() => client.evaluate('window.probeEvents.some(event => event.type === "input")'), 'a letter from Gboard')
    }
    trial.pre = await client.evaluate('window.probeState()')
    screenshot(`${placement}-pre`)
    const offset = await client.evaluate('window.probeEvents.length')
    tap(enter.x, enter.y)
    await sleep(700)
    trial.post = await client.evaluate('window.probeState()')
    trial.events = await client.evaluate(`window.probeEvents.slice(${offset})`)
    screenshot(`${placement}-post`)
    console.log(JSON.stringify(trial))
    assert(trial.events.some(event => event.trusted && (event.key === 'Enter'
      || /insertParagraph|insertLineBreak/.test(event.inputType) || /[\r\n]/.test(event.data ?? ''))),
    'The Gboard tap did not produce a trusted Enter edit')
  }
  const middle = report.trials[1]
  report.lineHeight = middle.post.height - middle.pre.height
  assert(report.lineHeight > 10, 'Middle Enter should still add a line')
  for (const trial of report.trials) {
    trial.addedVisualLines = (trial.post.height - trial.pre.height) / report.lineHeight
    assert(Math.abs(trial.addedVisualLines - 1) < 0.1,
      `${trial.placement}: expected one visible line, measured ${trial.addedVisualLines}`)
  }
} finally {
  writeFileSync('gboard-probe/report.json', JSON.stringify(report, null, 2))
  screenshot('last-screen')
  client.close()
}
