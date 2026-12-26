package app.balance.local

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.content.*
import android.graphics.PixelFormat
import android.os.*
import android.view.*
import android.view.accessibility.AccessibilityEvent
import android.widget.*
import org.json.JSONObject
import java.util.concurrent.Executors

/** Observes app identities only. No node trees, text, usage history, or gestures. */
class SituateAccessibility : AccessibilityService() {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val appIdentity by lazy { SituateAppIdentity(this) }
    private var foregroundPackage = ""
    private var eventTime = 0L
    private var generation = 0L
    private var evaluating = false
    private var connected = false
    private var tracing = false
    private fun trace(message: String) { if (tracing) android.util.Log.i("BalanceSituate", message) }
    private var gate: LinearLayout? = null
    private var gateTitle: TextView? = null
    private var gateStatus: TextView? = null
    private var gateButton: Button? = null
    /** Opens the quiz again until Balance reports that it is in front. */
    private var quizRetry: Runnable? = null
    private var gatePackage = ""
    private var gateLeaving: Runnable? = null
    private var quizUrl = ""
    /** When the quiz still waiting for Balance was first requested, or 0. */
    private var quizRequestedAt = 0L
    /** The blocked app whose quiz opened by itself. Coming back to it from Balance shows
     *  the gate instead of reopening the quiz, so Back can't loop between them. */
    private var quizOpenedFor = ""
    private var quizOpenedAt = 0L
    /** Balance came to the front for the last quiz opened. */
    private var quizArrived = false
    private var observer: FileObserver? = null
    private val tick = object : Runnable {
        override fun run() {
            if (!connected) return
            reconcile()
            main.postDelayed(this, 1000)
        }
    }
    private val resumed = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val at = intent.getLongExtra("at", 0)
            // Lifecycle callbacks can arrive late after the planner is backgrounded.
            // Only acknowledge the explicit quiz handoff that is still pending.
            // If the blocked app has opened another window since, it may be in front
            // again: keep waiting, and the retry settles it.
            if (quizRequestedAt == 0L || at < quizRequestedAt || at < eventTime) return
            trace("quiz arrived after ${at - quizRequestedAt}ms")
            quizRequestedAt = 0
            quizArrived = true
            foregroundPackage = packageName
            eventTime = at
            invalidate()
        }
    }
    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { invalidate() }
    }
    companion object {
        @Volatile private var current: SituateAccessibility? = null
        fun enforceCurrent() { Handler(Looper.getMainLooper()).post { current?.invalidate() } }
        fun appResumed(context: Context) {
            // The planner and blocker have separate processes. Both sender and
            // receiver require the app's signature permission, including on API 31.
            context.sendBroadcast(Intent(context.packageName + ".SITUATE_APP_RESUMED").setPackage(context.packageName)
                .putExtra("at", SystemClock.uptimeMillis()),
                context.packageName + ".permission.SITUATE_INTERNAL")
        }
    }
    override fun onServiceConnected() {
        super.onServiceConnected()
        if (connected) return
        connected = true
        // Explicit opt-in on a disposable debug CI installation; never log real app usage.
        tracing = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
            java.io.File(filesDir, "situate-ci-trace").exists()
        current = this
        // This process loads only the pure rules evaluator. Never initialize the
        // planner, widget database, notification archive, or WebView here.
        BalanceSituate.nativeInitialize(applicationContext)
        @Suppress("DEPRECATION")
        val watcher = object : FileObserver(noBackupFilesDir.absolutePath, CLOSE_WRITE or MOVED_TO or DELETE) {
            override fun onEvent(event: Int, path: String?) {
                if (path == "situate-rules.json") main.post { if (connected) invalidate() }
            }
        }
        observer = watcher
        watcher.startWatching()
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF); addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_USER_PRESENT)
        }
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screen, filter, Context.RECEIVER_NOT_EXPORTED)
        else registerReceiver(screen, filter)
        val resumedFilter = IntentFilter(packageName + ".SITUATE_APP_RESUMED")
        val permission = packageName + ".permission.SITUATE_INTERNAL"
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(resumed, resumedFilter, permission, main, Context.RECEIVER_NOT_EXPORTED)
        else registerReceiver(resumed, resumedFilter, permission, main)
        main.post(tick)
    }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED || event.eventTime < eventTime) return
        val pkg = event.packageName?.toString() ?: return
        trace("window package=$pkg changes=${event.contentChangeTypes} class=${event.className} time=${event.eventTime}")
        // Pane changes (including a pane disappearing from the app we just left)
        // are not foreground-window changes. Accepting them can re-block Home.
        if (event.contentChangeTypes != 0) return
        // System panels and our own overlay are not a new foreground app.
        // MainActivity reports its own resume explicitly, including quiz navigation.
        if (pkg == "com.android.systemui") return
        if (pkg == packageName && gate != null && event.className?.toString() != MainActivity::class.java.name) return
        if (getSystemService(android.view.inputmethod.InputMethodManager::class.java)
                .enabledInputMethodList.any { it.packageName == pkg }) return
        // The blocked app often opens more windows while the quiz is on its way, such
        // as its main screen after a splash screen. Only leaving it cancels the quiz.
        if (pkg != packageName && pkg != gatePackage && event.eventTime >= quizRequestedAt) quizRequestedAt = 0
        eventTime = event.eventTime
        // Repeated pane events in the same app must not continually discard the
        // in-flight decision. Only an identity/rule/lifecycle change makes it stale.
        if (pkg == foregroundPackage) reconcile()
        else { foregroundPackage = pkg; invalidate() }
    }
    // Identifies one saved rules file. Saves replace it atomically, so a new
    // save changes the inode, and usually the size and time too.
    private fun rulesStamp(): String = try {
        val file = java.io.File(noBackupFilesDir, "situate-rules.json")
        val stat = android.system.Os.stat(file.path)
        "${stat.st_ino}:${stat.st_size}:${file.lastModified()}"
    } catch (_: Exception) { "" }
    private fun interactive() = getSystemService(PowerManager::class.java).isInteractive &&
        !getSystemService(KeyguardManager::class.java).isKeyguardLocked
    private fun invalidate() {
        generation++
        reconcile()
    }
    private fun reconcile() {
        if (!connected) return
        if (!interactive()) {
            // A quiz that never arrived opens again after unlocking.
            if (quizRequestedAt != 0L) quizOpenedFor = ""
            hideGate()
            return
        }
        if (evaluating) return
        val expected = generation
        val reportedPackage = foregroundPackage
        val reportedAt = System.currentTimeMillis() - SystemClock.uptimeMillis() + eventTime
        // Only while a quiz has just opened; later, Balance's own report stands.
        val openedFor = quizOpenedFor
        val quizOpenedAtWall = if (openedFor.isNotBlank() && SystemClock.uptimeMillis() - quizOpenedAt < 4000)
            System.currentTimeMillis() - SystemClock.uptimeMillis() + quizOpenedAt else 0L
        evaluating = true
        // Never queue behind archive encryption/export, and never read rules on the UI thread.
        worker.execute {
            val stamp = rulesStamp()
            val observed = try { appIdentity.latest() } catch (_: Exception) { null }
            // Balance can report its resume after the blocked app has already covered it.
            // Android's own record of the newest app to come forward settles that.
            val coveredQuiz = observed != null && reportedPackage == packageName &&
                quizOpenedAtWall != 0L && observed.packageName == openedFor && observed.at > quizOpenedAtWall
            val recovered = observed?.takeIf { reportedPackage.isBlank() || it.at > reportedAt || coveredQuiz }
            val pkg = recovered?.packageName ?: reportedPackage
            val mode = try { if (pkg.isBlank()) null else BalanceSituate.blocked(this, pkg).firstOrNull() }
            catch (error: Exception) {
                android.util.Log.w("BalanceSituate", "App rule evaluation failed: " + error.javaClass.simpleName)
                null
            }
            main.post {
                evaluating = false
                trace("identity reported=$reportedPackage at=$reportedAt usage=${observed?.packageName} at=${observed?.at}")
                if (!connected) return@post
                // A queued result must not resurrect a gate after a pass, app switch, or Home.
                // The rules file can be replaced before its change event reaches this thread.
                if (expected != generation || stamp != rulesStamp()) { reconcile(); return@post }
                if (pkg != foregroundPackage) {
                    val currentAt = System.currentTimeMillis() - SystemClock.uptimeMillis() + eventTime
                    // A real app-switch event may have arrived while usage access was queried.
                    if (recovered == null || (!coveredQuiz && foregroundPackage.isNotBlank() && recovered.at <= currentAt)) { reconcile(); return@post }
                    foregroundPackage = pkg
                    eventTime = SystemClock.uptimeMillis() - (System.currentTimeMillis() - recovered.at)
                    generation++
                }
                trace("decision package=$pkg blocked=${mode != null} generation=$generation")
                if (!interactive()) hideGate()
                else if (mode != null) showGate(pkg, mode)
                else {
                    // Any other app, Home included, ends the visit; a pass does too.
                    if (pkg.isNotBlank() && pkg != packageName) quizOpenedFor = ""
                    if (pkg == packageName) quizArrived = true
                    // Leaving for another app: the launcher or next app reports its window
                    // when the transition starts, so wait for it to cover the blocked app.
                    if (gate != null && pkg != gatePackage) releaseGateAfterTransition()
                    else hideGate()
                }
            }
        }
    }
    private fun showGate(pkg: String, mode: JSONObject) {
        val targets = mode.getJSONArray("targets")
        val target = (0 until targets.length()).map { targets.getJSONObject(it) }
            .first { it.optString("kind") == "app" && it.optString("value") == pkg }
        val uri = android.net.Uri.Builder().scheme("balance").authority("situate")
            .appendQueryParameter("mode", mode.getString("id"))
        if (target.optString("category") == "entertainment") uri.appendQueryParameter("target", target.getString("id"))
        // Only the app's display name, so the quiz can say what was opened.
        appLabel(pkg)?.let { uri.appendQueryParameter("from", it) }
        quizUrl = uri.build().toString()
        val title = mode.getString("name") + " is on"
        gateTitle?.text = title
        gatePackage = pkg
        // The gate covers the app while the quiz opens, and stays if Balance can't open.
        // An app still starting can put its next screen over the quiz that just opened;
        // within a few seconds of the first opening, that isn't someone coming back.
        val covered = quizArrived && SystemClock.uptimeMillis() - quizOpenedAt < 4000
        val autoQuiz = (quizOpenedFor != pkg || covered) && !ciGateOnly()
        if (autoQuiz && quizOpenedFor != pkg) {
            quizOpenedFor = pkg
            quizOpenedAt = SystemClock.uptimeMillis()
        }
        gate?.let { view ->
            gateLeaving?.let { main.removeCallbacks(it); gateLeaving = null }
            view.animate().cancel()
            view.alpha = 1f
            setGateTouchable(view, true)
            if (autoQuiz) openQuizAutomatically()
            // Nothing is opening the quiz any more, so don't keep saying so.
            else if (quizRequestedAt == 0L && quizRetry == null) showOpening(false)
            return
        }
        val themed = ContextThemeWrapper(this, applicationInfo.theme)
        val layout = object : LinearLayout(themed) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                if (event.keyCode == KeyEvent.KEYCODE_BACK) {
                    if (event.action == KeyEvent.ACTION_UP) leave()
                    return true
                }
                return super.dispatchKeyEvent(event)
            }
        }.apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 100, 48, 48)
            // A service window has no Activity decor to supply an opaque background.
            val background = android.util.TypedValue()
            themed.theme.resolveAttribute(android.R.attr.colorBackground, background, true)
            setBackgroundColor(background.data)
        }
        val heading = TextView(themed).apply { text = title; textSize = 28f }
        layout.addView(heading)
        val status = TextView(themed).apply { text = "Opening quiz…"; textSize = 18f }
        layout.addView(status)
        val button = Button(themed).apply { text = "Open quiz"; setOnClickListener { openQuiz() } }
        layout.addView(button)
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL, PixelFormat.OPAQUE
        ).apply { setTitle("Situate app boundary") }
        try {
            getSystemService(WindowManager::class.java).addView(layout, params)
            gate = layout
            gateTitle = heading
            gateStatus = status
            gateButton = button
            layout.post {
                if (Build.VERSION.SDK_INT >= 33 && gate === layout) layout.findOnBackInvokedDispatcher()?.registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT
                ) { leave() }
            }
        } catch (error: RuntimeException) {
            android.util.Log.w("BalanceSituate", "App gate unavailable: " + error.javaClass.simpleName)
            // Retry on the next tick; never mark a failed window as displayed.
        }
        if (autoQuiz) openQuizAutomatically() else showOpening(false)
    }
    // While a quiz opens by itself, say so instead of offering a button for it.
    private fun showOpening(opening: Boolean) {
        gateStatus?.visibility = if (opening) View.VISIBLE else View.GONE
        gateButton?.visibility = if (opening) View.GONE else View.VISIBLE
    }
    // Android can drop or hold the launch, and the blocked app can open its next screen
    // over it, so keep asking until Balance reports that it is in front.
    private fun openQuizAutomatically() {
        cancelQuizRetry()
        quizArrived = false
        showOpening(true)
        openQuiz()
        var attempts = 0
        val retry = object : Runnable {
            override fun run() {
                if (quizRetry !== this) return
                // Balance arrived, or the blocked app was left.
                if (quizRequestedAt == 0L || gate == null || gateLeaving != null || foregroundPackage != gatePackage) { quizRetry = null; return }
                attempts++
                // The quiz should be open by now, so offer the button as well.
                if (attempts == 4) showOpening(false)
                if (attempts > 8) { quizRetry = null; return }
                openQuiz()
                main.postDelayed(this, 1000)
            }
        }
        quizRetry = retry
        main.postDelayed(retry, 1000)
    }
    private fun cancelQuizRetry() {
        quizRetry?.let { main.removeCallbacks(it) }
        quizRetry = null
    }
    private fun openQuiz() {
        if (quizUrl.isBlank()) return
        trace("quiz package=$gatePackage generation=$generation")
        // Retries keep the first time, so whichever launch arrives is recognized.
        if (quizRequestedAt == 0L) quizRequestedAt = SystemClock.uptimeMillis()
        try {
            startActivity(Intent(this, MainActivity::class.java)
                .setData(android.net.Uri.parse(quizUrl))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            // MainActivity.resume acknowledges the handoff and removes the gate.
        } catch (error: RuntimeException) {
            android.util.Log.w("BalanceSituate", "Quiz unavailable: " + error.javaClass.simpleName)
        }
    }
    private fun appLabel(pkg: String): String? = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString().takeIf { it.isNotBlank() }
    } catch (_: Exception) { null }
    // Disposable debug CI installations can keep the gate up to test it alone.
    private fun ciGateOnly() = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
        java.io.File(filesDir, "situate-ci-gate").exists()
    private fun leave() {
        quizRequestedAt = 0
        quizArrived = false
        trace("leave generation=$generation")
        // Home is asynchronous. Keep the gate until the launcher's window
        // event arrives; removing it here briefly refocuses the blocked app,
        // which emits a fresh event and can put a stale gate over Home.
        performGlobalAction(GLOBAL_ACTION_HOME)
    }
    private fun releaseGateAfterTransition() {
        val view = gate ?: return
        if (gateLeaving != null) return
        val scale = try {
            android.provider.Settings.Global.getFloat(contentResolver, android.provider.Settings.Global.TRANSITION_ANIMATION_SCALE, 1f)
        } catch (_: Exception) { 1f }
        val release = Runnable {
            if (gate !== view) return@Runnable
            view.animate().alpha(0f).setDuration(150).withEndAction { if (gate === view) hideGate() }.start()
        }
        gateLeaving = release
        setGateTouchable(view, false)
        main.postDelayed(release, (400 * scale).toLong())
    }
    private fun setGateTouchable(view: View, touchable: Boolean) {
        val params = view.layoutParams as? WindowManager.LayoutParams ?: return
        val flags = if (touchable) params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            else params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        if (flags == params.flags) return
        params.flags = flags
        try { getSystemService(WindowManager::class.java).updateViewLayout(view, params) } catch (_: RuntimeException) {}
    }
    private fun hideGate() {
        val view = gate ?: return
        gateLeaving?.let { main.removeCallbacks(it) }
        gateLeaving = null
        cancelQuizRetry()
        view.animate().cancel()
        gate = null
        gateTitle = null
        gateStatus = null
        gateButton = null
        gatePackage = ""
        quizUrl = ""
        quizRequestedAt = 0
        getSystemService(WindowManager::class.java).removeViewImmediate(view)
    }
    override fun onUnbind(intent: Intent?): Boolean { disconnect(); return super.onUnbind(intent) }
    override fun onDestroy() { disconnect(); worker.shutdown(); super.onDestroy() }
    private fun disconnect() {
        if (!connected) return
        connected = false
        generation++
        if (current === this) current = null
        observer?.stopWatching()
        observer = null
        unregisterReceiver(screen)
        unregisterReceiver(resumed)
        main.removeCallbacksAndMessages(null)
        hideGate()
    }
    override fun onInterrupt() { invalidate() }
}
