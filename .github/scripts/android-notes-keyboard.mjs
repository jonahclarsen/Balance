#!/usr/bin/env node

// Taps into a long synthetic note on a real WebView and follows the caret on
// every frame while the soft keyboard opens. The tapped line must stay in view
// and the page must settle without overshooting. Also lists the native text
// selection menu, which must not offer Copy twice.

import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'

const packageName = 'app.balance.local.debug'
const devToolsPort = 9226
const failures = []
const report = { cases: [], menus: [] }

const log = (message) => console.log(`[notes-keyboard] ${message}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function adb(args, options = {}) {
  const result = spawnSync('adb', args, { encoding: options.binary ? null : 'utf8', timeout: options.timeout ?? 60_000, maxBuffer: 32 * 1024 * 1024 })
  if (!options.allowFailure && (result.error || result.status !== 0)) {
    throw new Error(`adb ${args.join(' ')} failed (${result.status}): ${result.error ?? result.stderr ?? result.stdout}`)
  }
  return options.binary ? result.stdout : String(result.stdout ?? '').replaceAll('\r', '')
}

async function waitFor(check, description, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError}` : ''}`)
}

async function connect() {
  const pid = await waitFor(() => adb(['shell', 'pidof', packageName], { allowFailure: true }).trim().split(/\s+/)[0], 'the running Balance process')
  const socketName = await waitFor(() => adb(['shell', 'cat', '/proc/net/unix'])
    .match(new RegExp(`@(webview_devtools_remote_${pid})\\s*$`, 'm'))?.[1], 'the WebView DevTools socket')
  adb(['forward', '--remove', `tcp:${devToolsPort}`], { allowFailure: true })
  adb(['forward', `tcp:${devToolsPort}`, `localabstract:${socketName}`])
  const target = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${devToolsPort}/json/list`, { signal: AbortSignal.timeout(2_000) })
    return (response.ok ? await response.json() : []).find((candidate) => candidate.type === 'page' && candidate.webSocketDebuggerUrl)
  }, 'the Balance WebView DevTools target')
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let nextId = 1
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error || message.result?.exceptionDetails) request.reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)))
    else request.resolve(message.result?.result?.value)
  })
  return {
    evaluate(expression, timeoutMs = 30_000) {
      const id = nextId++
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        setTimeout(() => {
          if (pending.delete(id)) reject(new Error(`DevTools evaluation timed out: ${expression.slice(0, 80)}`))
        }, timeoutMs)
      })
    },
    close: () => socket.close(),
  }
}

const screenshot = (name) => writeFileSync(`android-notes-keyboard-${name}.png`, adb(['exec-out', 'screencap', '-p'], { binary: true }))
const keyboardShown = () => /mInputShown=true/.test(adb(['shell', 'dumpsys', 'input_method']))

process.on('uncaughtExceptionMonitor', () => {
  try { screenshot('failure') } catch { /* The emulator may be gone. */ }
  writeFileSync('android-notes-keyboard.json', `${JSON.stringify({ ...report, failures }, null, 2)}\n`)
})

adb(['install', '-r', 'balance-debug.apk'], { timeout: 300_000 })
adb(['shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1'])
adb(['logcat', '-c'])
adb(['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'])
let client = await connect()
// The debug APK runs native CI profiles at startup; begin after they release the database.
await waitFor(() => {
  const logcat = adb(['logcat', '-d'], { allowFailure: true })
  return logcat.includes('BALANCE_SYNC_E2E: OK') && logcat.includes('BALANCE_ANDROID_STARTUP_PROFILE:')
}, 'debug startup profiles', 120_000)
// Generated CI database and test key only; never return or log the key.
await client.evaluate(`(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const status = await invoke('get_recovery_key_status')
  if (!status.confirmed) await invoke('confirm_recovery_key', { recoveryKey: status.recoveryKey })
  setTimeout(() => location.reload(), 0)
})()`, 60_000)
await sleep(500)
client.close()
client = await connect()
await waitFor(() => client.evaluate(`Boolean(document.querySelector('.app-shell')) && !document.querySelector('.database-loading-backdrop')`), 'the planner', 120_000)
report.webView = await client.evaluate('navigator.userAgent')
log(report.webView)

await client.evaluate(`document.querySelector('.mobile-menu-button').click()`)
await sleep(600)
await client.evaluate(`document.querySelector('.primary-nav [data-nav-view="notes"]').click()`)
await waitFor(() => client.evaluate(`Boolean(document.querySelector('.notes-drawer-toggle'))`), 'Notes')
await client.evaluate(`(async () => {
  document.querySelector('.notes-drawer-toggle').click()
  await new Promise((resolve) => setTimeout(resolve, 500))
  ;[...document.querySelectorAll('button')].find((button) => /new note/i.test(button.textContent + (button.getAttribute('aria-label') ?? ''))).click()
})()`)
await waitFor(() => client.evaluate(`Boolean(document.querySelector('.note-title') && document.querySelector('.note-empty-editor, [data-note-text-input] .note-text'))`), 'a new note')
// A new note starts in its title, with one empty row under it.
await waitFor(() => client.evaluate(`(() => {
  const row = document.querySelector('[data-note-text-input] .note-text')
  if (!row) return false
  row.closest('[data-note-text-input]').focus()
  getSelection().setPosition(row, 0)
  return document.activeElement.matches('[data-note-text-input]')
})()`), 'the note editor')
await sleep(300)
await client.evaluate(`(() => {
  const data = new DataTransfer()
  const rows = Array.from({ length: 70 }, (_, index) => '<p>Synthetic line ' + (index + 1) + ' keeps its place while the keyboard opens</p>').join('')
  data.setData('text/html', rows)
  data.setData('text/plain', 'Synthetic lines')
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
})()`)
await waitFor(() => client.evaluate(`document.querySelectorAll('.note-text').length >= 70`), 'the long note')

async function closeKeyboard() {
  await client.evaluate(`document.activeElement?.blur(); getSelection()?.removeAllRanges()`)
  await waitFor(() => !keyboardShown(), 'the keyboard to close')
  await sleep(700)
}

const geometry = `(() => {
  const selection = getSelection()
  let caret = null
  if (selection?.focusNode && document.activeElement?.matches('[data-note-text-input]')) {
    const range = document.createRange()
    range.setStart(selection.focusNode, selection.focusOffset)
    const rect = range.getClientRects()[0]
    if (rect) caret = [Math.round(rect.top), Math.round(rect.bottom)]
  }
  const bar = document.querySelector('.note-format-toolbar')
  const line = window.__tapped?.getBoundingClientRect()
  return {
    at: Math.round(performance.now() - (window.__startedAt ?? 0)), y: Math.round(scrollY), inner: innerHeight,
    vv: Math.round(visualViewport.height), vvTop: Math.round(visualViewport.offsetTop), doc: document.documentElement.scrollHeight,
    pad: document.querySelector('.content-shell').style.paddingBottom, caret, line: line ? Math.round(line.top) : null,
    bar: bar && getComputedStyle(bar).position === 'fixed' ? Math.round(bar.getBoundingClientRect().top) : null,
  }
})()`

async function tapCase(name, scroll, fraction) {
  await closeKeyboard()
  await client.evaluate(`window.scrollTo(0, ${scroll})`)
  await sleep(500)
  const point = await client.evaluate(`(() => {
    const y = innerHeight * ${fraction}
    const lines = [...document.querySelectorAll('.note-text')].map((line) => ({ line, rect: line.getBoundingClientRect() })).filter(({ rect }) => rect.top > 110 && rect.bottom < innerHeight - 40)
    const { line, rect } = lines.reduce((best, next) => Math.abs(next.rect.top - y) < Math.abs(best.rect.top - y) ? next : best)
    window.__tapped = line
    window.__trace = []
    window.__startedAt = performance.now()
    const record = () => {
      const entry = ${geometry}
      const { at, ...rest } = entry
      const key = JSON.stringify(rest)
      if (key !== window.__lastTrace) { window.__lastTrace = key; window.__trace.push(entry) }
      window.__traceFrame = requestAnimationFrame(record)
    }
    record()
    return { x: (rect.left + 60) * devicePixelRatio, y: (rect.top + 12) * devicePixelRatio, top: rect.top }
  })()`)
  adb(['shell', 'input', 'tap', String(Math.round(point.x)), String(Math.round(point.y))])
  await waitFor(keyboardShown, 'the keyboard to open')
  await sleep(1_500)
  screenshot(name)
  const settled = await client.evaluate(geometry)
  const trace = await client.evaluate(`(cancelAnimationFrame(window.__traceFrame), window.__trace)`)
  // The visible note runs from the app header to the docked toolbar.
  const header = await client.evaluate(`document.querySelector('.mobile-app-header').getBoundingClientRect().bottom`)
  const visible = Boolean(settled.caret && settled.caret[0] >= header - 1 && settled.caret[1] <= (settled.bar ?? settled.vvTop + settled.vv) + 1)
  // Lines at rest, then moving once toward their final place.
  const positions = trace.filter((entry) => entry.line !== null).map((entry) => entry.line)
  const low = Math.min(point.top, settled.line) - 12
  const high = Math.max(point.top, settled.line) + 12
  const strays = positions.filter((top) => top < low || top > high)
  report.cases.push({ name, tappedAt: Math.round(point.top), header, visible, strays, settled, trace })
  log(`${name}: line ${Math.round(point.top)} -> ${settled.line}, caret ${settled.caret}, visible ${visible}, strays ${JSON.stringify(strays)}`)
  if (settled.inner - settled.vv < 100 && settled.inner > screenHeight - 100) failures.push(`${name}: this WebView does not report the keyboard; the check needs version 139 or newer`)
  if (!visible) failures.push(`${name}: the caret is out of view with the keyboard open`)
  if (strays.length) failures.push(`${name}: the tapped line overshot to ${strays.join(', ')}`)
  adb(['shell', 'input', 'text', 'x'])
  await sleep(400)
  const typed = await client.evaluate(geometry)
  report.cases.at(-1).afterTyping = typed
  if (Math.abs(typed.y - settled.y) > 2) failures.push(`${name}: typing moved the page by ${typed.y - settled.y}px`)
}

const screenHeight = await client.evaluate('screen.height')
const max = 'document.documentElement.scrollHeight'
await tapCase('middle-high', 900, 0.3)
await tapCase('middle-low', 900, 0.85)
await tapCase('bottom-high', max, 0.2)
await tapCase('bottom-last', max, 0.95)
await tapCase('top-low', 0, 0.85)

// Long-press a word and read the floating menu through accessibility.
await closeKeyboard()
await client.evaluate('window.scrollTo(0, 900)')
await sleep(500)
const word = await client.evaluate(`(() => {
  const rect = [...document.querySelectorAll('.note-text')].map((line) => line.getBoundingClientRect()).find((rect) => rect.top > innerHeight * 0.3)
  return [(rect.left + 60) * devicePixelRatio, (rect.top + 12) * devicePixelRatio].map((value) => String(Math.round(value)))
})()`)
adb(['shell', 'input', 'swipe', ...word, ...word, '900'])
for (const delay of [1_200, 1_500]) {
  await sleep(delay)
  adb(['shell', 'uiautomator', 'dump', '--windows', '/sdcard/notes-menu.xml'], { allowFailure: true })
  const xml = adb(['exec-out', 'cat', '/sdcard/notes-menu.xml'], { allowFailure: true })
  // A window can be listed twice; each button has its own place on screen.
  const nodes = [...xml.matchAll(/text="(Cut|Copy|Paste|Share|Select all|Bold|Italic|Underline)"[^>]*bounds="([^"]+)"/g)]
  const labels = [...new Map(nodes.map((match) => [`${match[1]} ${match[2]}`, match[1]])).values()]
  report.menus.push(labels)
  log(`selection menu: ${labels.join(', ') || 'not found'}`)
}
screenshot('selection-menu')
if (!report.menus.some((labels) => labels.includes('Copy'))) failures.push('the selection menu did not open')
if (report.menus.some((labels) => labels.filter((label) => label === 'Copy').length > 1)) failures.push('the selection menu has two Copy buttons')

client.close()
adb(['forward', '--remove', `tcp:${devToolsPort}`], { allowFailure: true })
await writeFile('android-notes-keyboard.json', `${JSON.stringify({ ...report, failures }, null, 2)}\n`)
if (failures.length) throw new Error(failures.join('\n'))
log('passed')
