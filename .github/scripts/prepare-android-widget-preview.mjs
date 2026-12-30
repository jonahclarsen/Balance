// Generates the real widget sources and resources into the preview project.
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const main = resolve('.github/android-widget-preview/src/main')
const generated = resolve('.github/android-widget-preview/build/generator')
await mkdir(generated, { recursive: true })
const activity = join(generated, 'MainActivity.kt')
await writeFile(
  activity,
  'class MainActivity {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(savedInstanceState)\n  }\n}\n',
)
const manifest = join(main, 'AndroidManifest.xml')
const originalManifest = await readFile(manifest, 'utf8')
await writeFile(manifest, '<manifest>\n  <application>\n  </application>\n</manifest>\n')
try {
  execFileSync(
    process.execPath,
    ['.github/scripts/configure-android-widgets.mjs', main, activity, join(generated, 'no-worker.kt')],
    { stdio: 'inherit' },
  )
} finally {
  await writeFile(manifest, originalManifest)
}

// The preview supplies its own snapshots, so it has no native library to load.
const source = join(main, 'java/app/balance/local/BalanceWidgets.kt')
const kotlin = await readFile(source, 'utf8')
const load = 'init { System.loadLibrary("balance_lib") }'
if (!kotlin.includes(load)) throw new Error('Could not find the native library load in the widget source')
await writeFile(source, kotlin.replace(load, ''))
