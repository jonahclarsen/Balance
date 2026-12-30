import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const root = process.argv[2] ?? 'src-tauri/gen/android/app/src/main'
const activityPath =
  process.argv[3] ?? join(root, 'java/app/balance/local/MainActivity.kt')
const workerPath =
  process.argv[4] ?? join(root, 'java/app/balance/local/BalanceSyncWorker.kt')
const manifestPath = join(root, 'AndroidManifest.xml')
const sourcePath = join(root, 'java/app/balance/local/BalanceWidgets.kt')
const resPath = join(root, 'res')

const source = `package app.balance.local

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.util.Log
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.FrameLayout
import android.widget.RemoteViews
import java.io.File
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors
import kotlin.math.roundToInt
import org.json.JSONObject

data class BalanceWidgetSnapshot(
    val date: String,
    val hasPlan: Boolean,
    val unavailable: Boolean,
    val title: String,
    val reminder: String,
    val done: Int,
    val total: Int,
    val items: List<String>,
    val itemDepths: List<Int>,
    val itemTimes: List<String>,
    val themeId: String,
    val activeProjects: List<BalanceWidgetProject> = emptyList(),
)

data class BalanceWidgetProject(
    val id: String,
    val name: String,
    val color: String,
    // Null until the user ends the pick; only legacy timed picks expire.
    val activeUntilMs: Long?,
)

// What a widget of one size has room for.
data class BalanceWidgetFit(
    val rows: Int = 10,
    val showReminder: Boolean = true,
    val showProjects: Boolean = true,
    val showModes: Boolean = true,
    val showProgress: Boolean = true,
    val narrow: Boolean = false,
)

object BalanceWidgets {
    const val ACTION_REDRAW = "app.balance.local.action.REDRAW_WIDGETS"
    private const val SELF_TEST_DELAY_MS = 15_000L
    private const val DAY_ROLLOVER_HOUR = 5
    private const val NARROW_WIDTH_DP = 240f
    private val executor = Executors.newSingleThreadExecutor()

    init { System.loadLibrary("balance_lib") }

    @JvmStatic external fun nativeSnapshot(appDataPath: String, date: String): String

    fun refreshAll(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        update(
            context,
            manager,
            manager.getAppWidgetIds(ComponentName(context, BalanceHomeWidgetProvider::class.java)),
        )
    }

    fun refreshAllAsync(context: Context, finished: (() -> Unit)? = null) {
        val appContext = context.applicationContext
        executor.execute {
            try {
                refreshAll(appContext)
            } catch (error: Throwable) {
                Log.e("BalanceWidgets", "Could not refresh widgets", error)
            } finally {
                finished?.invoke()
            }
        }
    }

    fun updateAsync(context: Context, manager: AppWidgetManager, ids: IntArray, finished: () -> Unit) {
        val appContext = context.applicationContext
        executor.execute {
            try {
                update(appContext, manager, ids)
            } catch (error: Throwable) {
                Log.e("BalanceWidgets", "Could not update widgets", error)
            } finally {
                finished()
            }
        }
    }

    fun update(
        context: Context,
        manager: AppWidgetManager,
        ids: IntArray,
    ) {
        if (ids.isEmpty()) return
        val snapshot = loadSnapshot(context)
        for (id in ids) {
            manager.updateAppWidget(id, renderForSizes(context, manager.getAppWidgetOptions(id), snapshot))
        }
        scheduleRedraw(context, snapshot)
    }

    // A timed project pick stops being active at activeUntil, which can pass while the
    // app is closed, and Situate countdowns tick each minute of the hour
    // before a mode changes. Redraw then; RTC alarms wait for the screen to be
    // on and need no extra permission.
    private fun scheduleRedraw(context: Context, snapshot: BalanceWidgetSnapshot) {
        val now = System.currentTimeMillis()
        val expiry = snapshot.activeProjects.mapNotNull { it.activeUntilMs }.filter { it > now }.minOrNull()
        val tick = situateModes(context).mapNotNull { mode ->
            val change = mode.optLong("changeAt", 0L).takeIf { it > now } ?: return@mapNotNull null
            val start = change - SITUATE_CHANGE_WINDOW_MS
            // The minute count changes whenever change - now crosses a whole minute.
            if (now < start) start else now + ((change - now) % 60_000L).let { if (it == 0L) 60_000L else it }
        }.minOrNull()
        val next = listOfNotNull(expiry, tick).minOrNull()
        val alarm = context.getSystemService(AlarmManager::class.java) ?: return
        val intent = Intent(context, BalanceHomeWidgetProvider::class.java).setAction(ACTION_REDRAW)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pending = PendingIntent.getBroadcast(context, 43, intent, flags)
        when {
            next == null -> alarm.cancel(pending)
            next == tick -> alarm.setWindow(AlarmManager.RTC, next, 5_000L, pending)
            else -> alarm.set(AlarmManager.RTC, next, pending)
        }
    }

    private const val SITUATE_CHANGE_WINDOW_MS = 60 * 60_000L

    private fun situateModes(context: Context): List<JSONObject> {
        val modes = BalanceSituate.status(context).optJSONArray("modes") ?: return emptyList()
        return (0 until modes.length()).mapNotNull { modes.optJSONObject(it) }
    }

    // A mode is on, or turns on within the hour. Within the hour of a change,
    // the pill counts down the minutes, as in the app's sidebar.
    private fun situateLabel(name: String, on: Boolean, change: Long?, now: Long): CharSequence {
        if (change == null) return name
        val minutes = maxOf(1L, (change - now + 59_999L) / 60_000L)
        val text = SpannableString(name + " " + (if (on) "for " else "in ") + minutes + (if (minutes == 1L) " min" else " mins"))
        text.setSpan(RelativeSizeSpan(0.85f), name.length, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return text
    }

    private fun parseProjects(json: JSONObject): List<BalanceWidgetProject> {
        val values = json.optJSONArray("activeProjects") ?: return emptyList()
        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
        format.timeZone = TimeZone.getTimeZone("UTC")
        val projects = ArrayList<BalanceWidgetProject>(values.length())
        for (index in 0 until values.length()) {
            val value = values.optJSONObject(index) ?: continue
            val id = value.optString("id", "")
            val activeUntil = if (value.has("activeUntil")) {
                try {
                    format.parse(value.optString("activeUntil", ""))?.time
                } catch (_: java.text.ParseException) {
                    null
                } ?: continue
            } else {
                null
            }
            if (id.isEmpty()) continue
            projects.add(
                BalanceWidgetProject(id, value.optString("name", ""), value.optString("color", ""), activeUntil),
            )
        }
        return projects
    }

    private fun loadSnapshot(context: Context): BalanceWidgetSnapshot {
        val currentDay = Calendar.getInstance()
        if (currentDay.get(Calendar.HOUR_OF_DAY) < DAY_ROLLOVER_HOUR) {
            currentDay.add(Calendar.DAY_OF_MONTH, -1)
        }
        val date = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(currentDay.time)
        val json = JSONObject(nativeSnapshot(context.applicationInfo.dataDir, date))
        val itemValues = json.getJSONArray("items")
        val depthValues = json.optJSONArray("itemDepths")
        val timeValues = json.optJSONArray("itemTimes")
        val items = ArrayList<String>(itemValues.length())
        val itemDepths = ArrayList<Int>(itemValues.length())
        val itemTimes = ArrayList<String>(itemValues.length())
        for (index in 0 until itemValues.length()) items.add(itemValues.getString(index))
        for (index in 0 until itemValues.length()) {
            itemDepths.add(depthValues?.optInt(index, 0) ?: 0)
            itemTimes.add(timeValues?.optString(index, "") ?: "")
        }
        return BalanceWidgetSnapshot(
            json.getString("date"),
            json.getBoolean("hasPlan"),
            json.getBoolean("unavailable"),
            json.getString("title"),
            json.getString("reminder"),
            json.getInt("done"),
            json.getInt("total"),
            items,
            itemDepths,
            itemTimes,
            json.optString("themeId", "violet"),
            parseProjects(json),
        )
    }

    private fun renderForSizes(context: Context, options: Bundle, snapshot: BalanceWidgetSnapshot): RemoteViews {
        if (Build.VERSION.SDK_INT >= 31) {
            @Suppress("DEPRECATION")
            val sizes = options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES)
            if (!sizes.isNullOrEmpty()) {
                return RemoteViews(sizes.distinct().associateWith { renderFitted(context, snapshot, it.width, it.height) })
            }
        }
        val minWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
        val maxWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH)
        val minHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
        val maxHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
        if (minOf(minWidth, maxWidth, minHeight, maxHeight) <= 0) return renderHome(context, snapshot)
        // Launchers report the portrait size as min width by max height.
        return RemoteViews(
            renderFitted(context, snapshot, maxWidth.toFloat(), minHeight.toFloat()),
            renderFitted(context, snapshot, minWidth.toFloat(), maxHeight.toFloat()),
        )
    }

    fun renderFitted(context: Context, snapshot: BalanceWidgetSnapshot, widthDp: Float, heightDp: Float): RemoteViews =
        renderHome(context, snapshot, fit(context, snapshot, widthDp, heightDp))

    // RemoteViews clips whatever overflows, which would cut a task in half. Lay
    // the widget out here first, and keep only the rows that fit whole. Tasks
    // matter most, so everything else makes way until three of them fit.
    private fun fit(context: Context, snapshot: BalanceWidgetSnapshot, widthDp: Float, heightDp: Float): BalanceWidgetFit {
        val density = context.resources.displayMetrics.density
        val width = View.MeasureSpec.makeMeasureSpec((widthDp * density).toInt(), View.MeasureSpec.EXACTLY)
        val unlimited = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        val available = (heightDp * density).toInt()
        var best = BalanceWidgetFit(narrow = widthDp < NARROW_WIDTH_DP)
        val withoutQuote = best.copy(showReminder = false)
        val withoutProjects = withoutQuote.copy(showProjects = false)
        val withoutModes = withoutProjects.copy(showModes = false)
        for (extras in listOf(best, withoutQuote, withoutProjects, withoutModes, withoutModes.copy(showProgress = false))) {
            var rows = snapshot.items.size.coerceIn(1, 10)
            val view = renderHome(context, snapshot, extras.copy(rows = rows)).apply(context, FrameLayout(context))
            while (true) {
                view.measure(width, unlimited)
                best = extras.copy(rows = rows)
                if (view.measuredHeight <= available || rows == 1) break
                rows -= 1
                view.findViewById<View>(ROW_IDS[rows]).visibility = View.GONE
                view.findViewById<View>(DIVIDER_IDS[rows]).visibility = View.GONE
                view.findViewById<View>(R.id.widget_more).visibility = View.VISIBLE
            }
            if (view.measuredHeight <= available && rows >= minOf(3, snapshot.items.size)) return best
        }
        return best
    }

    private fun renderHome(
        context: Context,
        snapshot: BalanceWidgetSnapshot,
        fit: BalanceWidgetFit = BalanceWidgetFit(),
    ): RemoteViews {
        val views = RemoteViews(context.packageName, themeLayout(snapshot.themeId))
        views.setTextViewText(R.id.widget_brand, brandText(context, snapshot.themeId))
        val now = System.currentTimeMillis()
        val pills = situateModes(context).mapNotNull { mode ->
            val changeAt = mode.optLong("changeAt", 0L).takeIf { it > 0L }
            val changed = changeAt != null && changeAt <= now
            val on = if (changed) !mode.optBoolean("active") else mode.optBoolean("active")
            val change = changeAt?.takeIf { !changed && it - now <= SITUATE_CHANGE_WINDOW_MS }
            if (on || change != null) Triple(mode, on, change) else null
        }
        val pillIds = intArrayOf(R.id.widget_situate_1, R.id.widget_situate_2, R.id.widget_situate_3)
        val upcomingIds = intArrayOf(R.id.widget_situate_upcoming_1, R.id.widget_situate_upcoming_2, R.id.widget_situate_upcoming_3)
        for (index in pillIds.indices) {
            val pill = pills.getOrNull(index)
            // A mode about to turn on uses the faded, dashed pill.
            val viewId = if (pill?.second == false) upcomingIds[index] else pillIds[index]
            views.setViewVisibility(pillIds[index], if (pill != null && viewId == pillIds[index]) View.VISIBLE else View.GONE)
            views.setViewVisibility(upcomingIds[index], if (pill != null && viewId == upcomingIds[index]) View.VISIBLE else View.GONE)
            if (pill != null) {
                val (mode, on, change) = pill
                views.setTextViewText(viewId, situateLabel(mode.optString("name"), on, change, now))
                val color = parseColor(mode.optString("color"))
                if (color != null && Build.VERSION.SDK_INT >= 31) {
                    // The tint keeps the pill's own fill and border opacity.
                    views.setColorStateList(viewId, "setBackgroundTintList", ColorStateList.valueOf(color))
                    if (on) views.setTextColor(viewId, readable(context, color))
                }
                val intent = Intent(context, MainActivity::class.java).setData(android.net.Uri.parse("balance://situate?mode=" + android.net.Uri.encode(mode.optString("id")) + "&widget=1"))
                views.setOnClickPendingIntent(viewId, PendingIntent.getActivity(context, 6700 + index, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            }
        }
        views.setViewVisibility(
            R.id.widget_situate,
            if (pills.isEmpty() || !fit.showModes) View.GONE else View.VISIBLE,
        )
        renderProjects(views, snapshot, fit)
        val hasDay = snapshot.hasPlan && !snapshot.unavailable
        val showTitle = hasDay && snapshot.title.isNotBlank()
        views.setTextViewText(R.id.widget_title, snapshot.title)
        views.setViewVisibility(R.id.widget_title, if (showTitle) View.VISIBLE else View.GONE)
        if (fit.narrow && snapshot.themeId !in WINDOW_THEMES) {
            views.setTextViewTextSize(R.id.widget_title, TypedValue.COMPLEX_UNIT_SP, 17f)
        }
        // A retro window always has its caption. Elsewhere the day's own title
        // heads the widget, as in the app, and Balance stands in without one.
        views.setViewVisibility(
            R.id.widget_brand,
            if (showTitle && snapshot.themeId !in WINDOW_THEMES) View.GONE else View.VISIBLE,
        )
        val showProgress = hasDay && snapshot.total > 0
        views.setTextViewText(R.id.widget_progress, "\${snapshot.done}/\${snapshot.total}")
        views.setContentDescription(R.id.widget_progress, "\${snapshot.done} of \${snapshot.total} tasks complete")
        views.setViewVisibility(R.id.widget_progress, if (showProgress) View.VISIBLE else View.GONE)
        views.setProgressBar(
            R.id.widget_progress_bar,
            snapshot.total.coerceAtLeast(1),
            snapshot.done.coerceIn(0, snapshot.total.coerceAtLeast(1)),
            false,
        )
        views.setViewVisibility(R.id.widget_progress_row, if (showProgress && fit.showProgress) View.VISIBLE else View.GONE)
        views.setTextViewText(R.id.widget_reminder, snapshot.reminder)
        views.setViewVisibility(
            R.id.widget_reminder,
            if (hasDay && fit.showReminder && snapshot.reminder.isNotBlank()) View.VISIBLE else View.GONE,
        )

        val taskViews = intArrayOf(
            R.id.widget_item_1,
            R.id.widget_item_2,
            R.id.widget_item_3,
            R.id.widget_item_4,
            R.id.widget_item_5,
            R.id.widget_item_6,
            R.id.widget_item_7,
            R.id.widget_item_8,
            R.id.widget_item_9,
            R.id.widget_item_10,
        )
        val timeViews = intArrayOf(
            R.id.widget_item_time_1,
            R.id.widget_item_time_2,
            R.id.widget_item_time_3,
            R.id.widget_item_time_4,
            R.id.widget_item_time_5,
            R.id.widget_item_time_6,
            R.id.widget_item_time_7,
            R.id.widget_item_time_8,
            R.id.widget_item_time_9,
            R.id.widget_item_time_10,
        )
        val density = context.resources.displayMetrics.density
        val verticalPadding = (7 * density).roundToInt()
        for (index in ROW_IDS.indices) {
            val text = snapshot.items.getOrNull(index)?.takeIf { index < fit.rows }
            val depth = snapshot.itemDepths.getOrNull(index)?.coerceIn(0, 4) ?: 0
            val time = snapshot.itemTimes.getOrNull(index).orEmpty()
            // A narrow widget has no room for a pill beside the task, so the
            // time leads its text and wraps with it.
            val inlineTime = fit.narrow && time.isNotEmpty()
            views.setTextViewText(taskViews[index], if (inlineTime) timedText(time, text.orEmpty()) else text.orEmpty())
            views.setTextViewText(timeViews[index], time)
            views.setViewVisibility(
                timeViews[index],
                if (text != null && time.isNotEmpty() && !inlineTime) View.VISIBLE else View.GONE,
            )
            views.setViewPadding(
                ROW_IDS[index],
                (depth * 16 * density).roundToInt(),
                verticalPadding,
                0,
                verticalPadding,
            )
            views.setViewVisibility(ROW_IDS[index], if (text == null) View.GONE else View.VISIBLE)
            views.setViewVisibility(
                DIVIDER_IDS[index],
                if (index > 0 && text != null) View.VISIBLE else View.GONE,
            )
        }
        val showTasks = hasDay && snapshot.items.isNotEmpty()
        // The snapshot stops at ten tasks, so count what is left from the totals.
        val more = snapshot.total - snapshot.done - minOf(snapshot.items.size, fit.rows)
        views.setTextViewText(R.id.widget_more, "\$more more")
        views.setViewVisibility(R.id.widget_more, if (showTasks && more > 0) View.VISIBLE else View.GONE)
        views.setViewVisibility(R.id.widget_task_surface, if (showTasks) View.VISIBLE else View.GONE)
        views.setViewVisibility(R.id.widget_all_done, if (showProgress && !showTasks) View.VISIBLE else View.GONE)
        val message = when {
            snapshot.unavailable -> "Open Balance to update your plan"
            !snapshot.hasPlan -> "No plan yet"
            snapshot.total == 0 -> "No tasks yet"
            else -> ""
        }
        views.setTextViewText(R.id.widget_message, message)
        views.setViewVisibility(R.id.widget_message, if (message.isEmpty()) View.GONE else View.VISIBLE)
        attachActions(context, views)
        return views
    }

    private fun renderProjects(views: RemoteViews, snapshot: BalanceWidgetSnapshot, fit: BalanceWidgetFit) {
        val now = System.currentTimeMillis()
        val projects = snapshot.activeProjects.filter { it.activeUntilMs == null || it.activeUntilMs > now }
        val rows = intArrayOf(R.id.widget_project_row_1, R.id.widget_project_row_2, R.id.widget_project_row_3)
        val dots = intArrayOf(R.id.widget_project_dot_1, R.id.widget_project_dot_2, R.id.widget_project_dot_3)
        val names = intArrayOf(R.id.widget_project_1, R.id.widget_project_2, R.id.widget_project_3)
        for (index in rows.indices) {
            val project = projects.getOrNull(index)
            views.setViewVisibility(rows[index], if (project == null) View.GONE else View.VISIBLE)
            if (project == null) continue
            views.setTextViewText(names[index], project.name.ifBlank { "Untitled project" })
            views.setContentDescription(rows[index], project.name + ", active project")
            // The generated dot already uses the theme accent; tint only valid colors.
            val color = parseColor(project.color)
            if (color != null) views.setInt(dots[index], "setColorFilter", color)
        }
        views.setViewVisibility(R.id.widget_projects, if (projects.isEmpty() || !fit.showProjects) View.GONE else View.VISIBLE)
    }

    private val ROW_IDS = intArrayOf(
        R.id.widget_item_row_1,
        R.id.widget_item_row_2,
        R.id.widget_item_row_3,
        R.id.widget_item_row_4,
        R.id.widget_item_row_5,
        R.id.widget_item_row_6,
        R.id.widget_item_row_7,
        R.id.widget_item_row_8,
        R.id.widget_item_row_9,
        R.id.widget_item_row_10,
    )
    private val DIVIDER_IDS = intArrayOf(
        R.id.widget_item_divider_1,
        R.id.widget_item_divider_2,
        R.id.widget_item_divider_3,
        R.id.widget_item_divider_4,
        R.id.widget_item_divider_5,
        R.id.widget_item_divider_6,
        R.id.widget_item_divider_7,
        R.id.widget_item_divider_8,
        R.id.widget_item_divider_9,
        R.id.widget_item_divider_10,
    )
    private val WINDOW_THEMES = setOf("windows98", "system1", "windowsxp", "windowsvista", "wiisports")

    private fun timedText(time: String, text: String): CharSequence = SpannableString("\$time  \$text").apply {
        setSpan(StyleSpan(Typeface.BOLD), 0, time.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

    private fun parseColor(value: String): Int? =
        if (Regex("#[0-9A-Fa-f]{6}").matches(value)) Color.parseColor(value) else null

    private fun isDark(context: Context) =
        context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    // Moves a mode's color toward the text color, like the app's pills.
    private fun readable(context: Context, color: Int): Int {
        val ink = if (isDark(context)) 255 else 0
        fun mix(channel: Int) = (channel * 0.68f + ink * 0.32f).roundToInt()
        return Color.rgb(mix(Color.red(color)), mix(Color.green(color)), mix(Color.blue(color)))
    }

    private fun brandText(context: Context, themeId: String): CharSequence {
        if (themeId != "iridescent") return "Balance"
        val colors = if (isDark(context)) {
            intArrayOf(
                0xFFEF77BC.toInt(),
                0xFFC184DB.toInt(),
                0xFF929CDF.toInt(),
                0xFF61BDC9.toInt(),
                0xFFA7BA94.toInt(),
                0xFFEAA47F.toInt(),
                0xFFEF77BC.toInt(),
            )
        } else {
            intArrayOf(
                0xFFA13C91.toInt(),
                0xFF8251AA.toInt(),
                0xFF5E62AA.toInt(),
                0xFF367B8F.toInt(),
                0xFF6B755C.toInt(),
                0xFF9D614B.toInt(),
                0xFFA13C91.toInt(),
            )
        }
        return SpannableString("Balance").apply {
            colors.forEachIndexed { index, color ->
                setSpan(
                    ForegroundColorSpan(color),
                    index,
                    index + 1,
                    Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
                )
            }
        }
    }

    private fun themeLayout(themeId: String): Int = when (themeId) {
        "iridescent" -> R.layout.balance_home_widget_iridescent
        "windows98" -> R.layout.balance_home_widget_windows98
        "windowsxp" -> R.layout.balance_home_widget_windowsxp
        "windowsvista" -> R.layout.balance_home_widget_windowsvista
        "wiisports" -> R.layout.balance_home_widget_wiisports
        "system1" -> R.layout.balance_home_widget_system1
        "graphite" -> R.layout.balance_home_widget_graphite
        "forest" -> R.layout.balance_home_widget_forest
        "ocean" -> R.layout.balance_home_widget_ocean
        "orange" -> R.layout.balance_home_widget_orange
        "earth" -> R.layout.balance_home_widget_earth
        "crimson" -> R.layout.balance_home_widget_crimson
        "banana" -> R.layout.balance_home_widget_banana
        "pink" -> R.layout.balance_home_widget_pink
        "midnight" -> R.layout.balance_home_widget_midnight
        else -> R.layout.balance_home_widget_violet
    }

    private fun attachActions(context: Context, views: RemoteViews) {
        views.setOnClickPendingIntent(android.R.id.background, openAppIntent(context))
        val addIdea = Intent(context, MainActivity::class.java)
            .setData(android.net.Uri.parse("balance://add-idea"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        views.setOnClickPendingIntent(
            R.id.widget_add_touch_target,
            PendingIntent.getActivity(context, 42, addIdea, flags),
        )
    }

    private fun openAppIntent(context: Context): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getActivity(context, 41, intent, flags)
    }

    fun scheduleSelfTest(context: Context) {
        val appContext = context.applicationContext
        Handler(Looper.getMainLooper()).postDelayed({
            runSelfTest(appContext, 10)
        }, SELF_TEST_DELAY_MS)
    }

    private fun runSelfTest(context: Context, attemptsRemaining: Int) {
        val database = File(context.applicationInfo.dataDir, "Balance/balance.sqlite3")
        if (!database.isFile && attemptsRemaining > 0) {
            Handler(Looper.getMainLooper()).postDelayed({
                runSelfTest(context, attemptsRemaining - 1)
            }, 2_000L)
            return
        }
        if (!database.isFile) {
            Log.e("BalanceWidgets", "BALANCE_WIDGET_E2E: FAIL encrypted database is missing")
            return
        }

        executor.execute {
            try {
                val snapshot = loadSnapshot(context)
                val manager = AppWidgetManager.getInstance(context)
                val providers = manager.installedProviders
                val home = providers.firstOrNull {
                    it.provider.className == BalanceHomeWidgetProvider::class.java.name
                } ?: error("home provider is not installed")
                check(home.widgetCategory.and(1) != 0) { "home provider category is missing" }
                check(home.initialLayout != 0) { "home initial layout is missing" }
                val picks = JSONObject("""{"activeProjects":[{"id":"open"},{"id":"timed","activeUntil":"2026-01-01T00:00:00Z"}]}""")
                check(parseProjects(picks).map { it.activeUntilMs } == listOf(null, 1_767_225_600_000L)) { "active projects were dropped" }
                // Measuring runs on this background thread, as in a real update.
                val fitted = renderFitted(context, snapshot, 320f, 320f)
                Handler(Looper.getMainLooper()).post {
                    try {
                        check(fitted.apply(context, null) != null)
                        check(renderHome(context, snapshot).apply(context, null) != null)
                        Log.i(
                            "BalanceWidgets",
                            "BALANCE_WIDGET_E2E: OK home native-snapshot",
                        )
                    } catch (error: Throwable) {
                        Log.e("BalanceWidgets", "BALANCE_WIDGET_E2E: FAIL", error)
                    }
                }
            } catch (error: Throwable) {
                Log.e("BalanceWidgets", "BALANCE_WIDGET_E2E: FAIL", error)
            }
        }
    }

}

class BalanceHomeWidgetProvider : AppWidgetProvider() {
    // The snapshot opens the encrypted database and can wait on its lock
    // behind a sync. On the main thread that froze the whole app.
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val pending = goAsync()
        BalanceWidgets.updateAsync(context, manager, ids) { pending.finish() }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        val pending = goAsync()
        BalanceWidgets.updateAsync(context, manager, intArrayOf(id)) { pending.finish() }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == BalanceWidgets.ACTION_REDRAW) {
            val pending = goAsync()
            BalanceWidgets.refreshAllAsync(context) { pending.finish() }
        } else {
            super.onReceive(context, intent)
        }
    }
}
`

// Historical days may reference every shipped theme forever. Never delete a
// palette; retire the theme from current selection and Random mode instead.
const widgetThemes = [
  { id: 'iridescent', paper: '#FFFDFE', surface: '#FFFFFF', ink: '#282134', muted: '#736B80', line: '#DDD3E6', accent: '#A13C91', brand: '#A13C91', doneAccent: '#28A987', progressAccent: '#7B5BD6', progressColors: ['#4257C9', '#C85FB0', '#F9A94F'], backgroundColors: ['#F8F3FB', '#F2F8FA', '#FAF6EF'], accentStrong: '#71328B', lineStrong: '#BEAED0', timeFill: '#E7F3F6', timeLine: '#B8CFE1' },
  { id: 'forest', paper: '#FFFDF8', surface: '#FFFFFF', ink: '#1D2428', muted: '#687276', line: '#D8D4CA', accent: '#2F6F68', accentStrong: '#245A54', lineStrong: '#C3BDB0', timeFill: '#EEF7F3', timeLine: '#C6D6D1' },
  { id: 'ocean', paper: '#F9FCFF', surface: '#FFFFFF', ink: '#172733', muted: '#637581', line: '#CCD9E1', accent: '#276A9F', accentStrong: '#1F527C', lineStrong: '#AFC1CC', timeFill: '#EAF5FB', timeLine: '#BDD4E1' },
  { id: 'violet', paper: '#FCFAFF', surface: '#FFFFFF', ink: '#292332', muted: '#756C7F', line: '#DAD2E2', accent: '#7355A2', accentStrong: '#593D83', lineStrong: '#C1B4CE', timeFill: '#F3EDF9', timeLine: '#D2C5DF' },
  { id: 'orange', paper: '#FFFDF9', surface: '#FFFFFF', ink: '#30271F', muted: '#796D61', line: '#E4D8CA', accent: '#B96F25', accentStrong: '#8B4F13', lineStrong: '#CABAA6', timeFill: '#F7EAD8', timeLine: '#DFC7AA' },
  { id: 'earth', paper: '#FCFAF6', surface: '#FFFFFF', ink: '#2D2924', muted: '#756E65', line: '#DED7CD', accent: '#796451', accentStrong: '#574638', lineStrong: '#C4B9AB', timeFill: '#F3EDE6', timeLine: '#D0C1AF' },
  { id: 'crimson', paper: '#FFFAFB', surface: '#FFFFFF', ink: '#321F23', muted: '#78666A', line: '#E1CFD3', accent: '#A92F42', accentStrong: '#812333', lineStrong: '#C9AFB5', timeFill: '#FAE8EB', timeLine: '#DDBEC5' },
  { id: 'banana', paper: '#FFFDF8', surface: '#FFFFFF', ink: '#302D24', muted: '#777164', line: '#E2DED0', accent: '#827136', accentStrong: '#605326', lineStrong: '#C8C1AE', timeFill: '#F3EFE3', timeLine: '#D4CBB3' },
  { id: 'pink', paper: '#FFF9FC', surface: '#FFFFFF', ink: '#31232B', muted: '#7D6A74', line: '#E6D0DC', accent: '#C33F7A', accentStrong: '#932956', lineStrong: '#CFAEBE', timeFill: '#FBE7F0', timeLine: '#E3BFD0' },
  { id: 'midnight', paper: '#FAFBFE', surface: '#FFFFFF', ink: '#202738', muted: '#687083', line: '#D1D6E2', accent: '#425B9B', accentStrong: '#304477', lineStrong: '#B3BBCC', timeFill: '#EAF0FA', timeLine: '#BDC7DF' },
  { id: 'graphite', paper: '#F9F9F7', surface: '#FFFFFF', ink: '#191918', muted: '#6D6D69', line: '#D1D1CD', accent: '#3A3A38', accentStrong: '#151515', lineStrong: '#B1B1B1', timeFill: '#E8E8E8', timeLine: '#C0C0C0' },
  { id: 'windows98', paper: '#FFFFFF', surface: '#C0C0C0', ink: '#000000', muted: '#404040', line: '#808080', accent: '#000080', doneAccent: '#006060', timePill: '#DFDFDF', timePillInk: '#000080' },
  { id: 'system1', paper: '#FFFFFF', surface: '#FFFFFF', ink: '#000000', muted: '#404040', line: '#000000', accent: '#000000', doneAccent: '#404040', timePill: '#FFFFFF', timePillInk: '#000000' },
  { id: 'windowsxp', paper: '#FFFFFF', surface: '#ECE9D8', ink: '#000000', muted: '#454339', line: '#ACA899', accent: '#0055B8', doneAccent: '#347B2A', timePill: '#F5F3E9', timePillInk: '#003B82' },
  { id: 'windowsvista', paper: '#FFFFFF', surface: '#EFF7FB', ink: '#14232D', muted: '#455E6D', line: '#7E9DAD', accent: '#176B98', doneAccent: '#277B50', timePill: '#E4F1F9', timePillInk: '#174F70' },
  { id: 'wiisports', paper: '#FFFFFF', surface: '#F8F9F9', ink: '#101518', muted: '#55636A', line: '#CFD6D8', accent: '#0A7890', doneAccent: '#1F8A4C', timePill: '#FFFFFF', timePillInk: '#075E70' },
]

const darkWidgetThemes = [
  { id: 'iridescent', paper: '#1F1926', surface: '#2A2232', ink: '#F4EDF6', muted: '#B5A6BD', line: '#493B54', accent: '#F5B8E3', brand: '#EF77BC', doneAccent: '#65CFAA', progressAccent: '#B79AF2', progressColors: ['#4257C9', '#C85FB0', '#F9A94F'], backgroundColors: ['#3D2B39', '#274144', '#493D2E'], accentStrong: '#F5B8E3', lineStrong: '#695676', timeFill: '#203840', timeLine: '#4C6877' },
  { id: 'forest', paper: '#1B201F', surface: '#232A28', ink: '#E7ECE8', muted: '#9BA8A3', line: '#34403C', accent: '#79B9AE', accentStrong: '#A5D8CF', lineStrong: '#4A5A55', timeFill: '#20362F', timeLine: '#40665E' },
  { id: 'ocean', paper: '#18222B', surface: '#202D38', ink: '#E8F0F6', muted: '#9FB0BD', line: '#30414E', accent: '#73B7E6', accentStrong: '#ABD8F4', lineStrong: '#465C6C', timeFill: '#1B3442', timeLine: '#365C70' },
  { id: 'violet', paper: '#201C25', surface: '#29232F', ink: '#EEE9F2', muted: '#AFA3B8', line: '#42384B', accent: '#B69ADB', accentStrong: '#D8C5EF', lineStrong: '#5C4C68', timeFill: '#30263B', timeLine: '#5B4A6B' },
  { id: 'orange', paper: '#231F1A', surface: '#2D2821', ink: '#F2ECE5', muted: '#B7AA9D', line: '#473E34', accent: '#DFA15F', accentStrong: '#F1C28D', lineStrong: '#625446', timeFill: '#382B1D', timeLine: '#665038' },
  { id: 'earth', paper: '#201B17', surface: '#2A231E', ink: '#F0EBE5', muted: '#AFA49A', line: '#40362E', accent: '#BDA58F', accentStrong: '#E0CBB8', lineStrong: '#5C4D41', timeFill: '#332922', timeLine: '#604E40' },
  { id: 'crimson', paper: '#24181B', surface: '#2E2023', ink: '#F2E8EA', muted: '#BAA4A9', line: '#4B3439', accent: '#E67F8E', accentStrong: '#F2AEBA', lineStrong: '#67474E', timeFill: '#3C2228', timeLine: '#6B3F49' },
  { id: 'banana', paper: '#211F18', surface: '#2B2920', ink: '#EEEADE', muted: '#AAA38F', line: '#403C30', accent: '#C3B574', accentStrong: '#E0D69F', lineStrong: '#595442', timeFill: '#302D1E', timeLine: '#5B5436' },
  { id: 'pink', paper: '#261A20', surface: '#312229', ink: '#F4E8EE', muted: '#BAA3AF', line: '#4D3541', accent: '#F08DB8', accentStrong: '#FFC0D9', lineStrong: '#684857', timeFill: '#3F2632', timeLine: '#704456' },
  { id: 'midnight', paper: '#181C29', surface: '#212638', ink: '#E9ECF5', muted: '#A1A9BD', line: '#343B52', accent: '#91A7E4', accentStrong: '#C1CDF3', lineStrong: '#4B5572', timeFill: '#232E48', timeLine: '#4C5F8A' },
  { id: 'graphite', paper: '#161617', surface: '#202022', ink: '#F0F0ED', muted: '#A1A19D', line: '#343436', accent: '#70706E', accentStrong: '#E3E3E3', lineStrong: '#515151', timeFill: '#282828', timeLine: '#535353' },
  { id: 'windows98', paper: '#202020', surface: '#303030', ink: '#F2F2F2', muted: '#C0C0C0', line: '#808080', accent: '#80D0D0', doneAccent: '#80C0B0', timePill: '#303030', timePillInk: '#80D0D0' },
  { id: 'system1', paper: '#101010', surface: '#181818', ink: '#FFFFFF', muted: '#BDBDBD', line: '#BDBDBD', accent: '#FFFFFF', doneAccent: '#BDBDBD', timePill: '#181818', timePillInk: '#FFFFFF' },
  { id: 'windowsxp', paper: '#202631', surface: '#303846', ink: '#F4F4EF', muted: '#C1C7D2', line: '#727E91', accent: '#8ABEFF', doneAccent: '#9ACB82', timePill: '#303846', timePillInk: '#C5DEFF' },
  { id: 'windowsvista', paper: '#17242C', surface: '#20343E', ink: '#F1F7FA', muted: '#BED0D9', line: '#658B9E', accent: '#99D9FA', doneAccent: '#94DAB0', timePill: '#203E4F', timePillInk: '#C5ECFF' },
  { id: 'wiisports', paper: '#132C40', surface: '#0E2334', ink: '#EAF5F9', muted: '#A3BFCB', line: '#27465A', accent: '#5FD3E6', doneAccent: '#3FBF73', timePill: '#0C1E2D', timePillInk: '#A4ECF6' },
]

const alphaColor = (hex, alpha) => `#${alpha}${hex.slice(1)}`

// Retro themes draw the widget as a window from their operating system, like
// the macOS widget. Launchers don't clip these widgets, so the window itself is
// the widget's shape and needs no desktop around it as on macOS. Tahoma can't
// be redistributed, so XP uses Android's sans.
const widgetFontFiles = [
  'balance_chicago',
  'balance_geneva',
  'balance_mplus',
  'balance_ms_sans',
  'balance_ms_sans_bold',
  'balance_selawik',
  'balance_selawik_bold',
]
const retroWindows = {
  windowsxp: () => ({
    frame: '#0055EA',
    corners: 8,
    bottomCorners: 0,
    controlRadius: 0,
    clientInset: 4,
    captionInk: '#FFFFFF',
    captionShadow: '#0F1089',
    captionPaddingStart: 12,
    markerFace: ['#DCDCD7', '#FFFFFF'],
    markerBorder: '#1D5281',
    progressRadius: 3,
    progressBlocks: ['#ACEDAD', '#7BE47D', '#4CDA50', '#2ED330', '#42D845', '#76E275', '#8FE791'],
    fonts: { caption: 'sans-serif-medium', status: 'sans-serif', title: 'sans-serif-medium', body: 'sans-serif', time: 'sans-serif' },
    sizes: { caption: 15, status: 13, title: 16, body: 14, time: 11, marker: 13 },
  }),
  windowsvista: (dark) => ({
    corners: 7,
    controlRadius: 2,
    clientInset: 5,
    glass: dark ? ['#3B6179', '#1A3544', '#162E3D'] : ['#EEFAFF', '#75A8C2', '#5893AC'],
    captionGlow: dark ? '#071821' : '#FFFFFF',
    captionPaddingStart: 12,
    markerFace: ['#D4D4D4', '#F6F6F6'],
    markerBorder: '#8E8F8F',
    progressRadius: 2,
    fonts: { caption: '@font/balance_selawik', status: '@font/balance_selawik', title: '@font/balance_selawik_bold', body: '@font/balance_selawik', time: '@font/balance_selawik' },
    sizes: { caption: 16, status: 14, title: 16, body: 14, time: 11, marker: 13 },
  }),
  windows98: (dark) => ({
    corners: 0,
    controlRadius: 0,
    clientInset: 0,
    windowPadding: 3,
    bevel: [dark ? '#737373' : '#FFFFFF', '#000000'],
    captionInk: '#FFFFFF',
    captionPaddingStart: 6,
    captionGradient: ['#000080', '#1084D0'],
    progressRadius: 0,
    progressBlocks: 'accent',
    fonts: { caption: '@font/balance_ms_sans_bold', status: '@font/balance_ms_sans', title: '@font/balance_ms_sans_bold', body: '@font/balance_ms_sans', time: '@font/balance_ms_sans' },
    sizes: { caption: 13, status: 13, title: 14, body: 13, time: 11, marker: 13 },
  }),
  system1: () => ({
    corners: 0,
    controlRadius: 0,
    clientInset: 0,
    windowPadding: 1,
    pinstripes: true,
    captionPaddingStart: 6,
    progressRadius: 0,
    fonts: { caption: '@font/balance_chicago', status: '@font/balance_chicago', title: '@font/balance_chicago', body: '@font/balance_geneva', time: '@font/balance_geneva' },
    sizes: { caption: 16, status: 16, title: 16, body: 16, time: 14, pill: 14, marker: 12 },
  }),
  // A menu screen rather than a window: the white bar with its grey caption tab,
  // the blue field, and the white message window. Colors are the app theme's.
  wiisports: (dark) => ({
    corners: 20,
    controlRadius: 7,
    listRadius: 10,
    clientInset: 8,
    clientTop: 8,
    captionInk: dark ? '#EEF5F7' : '#1A1A1A',
    captionPaddingStart: 0,
    field: dark ? ['#092541', '#0F3A63', '#0A2947'] : ['#3EA5E0', '#58B6EF', '#4AA3DC'],
    bar: dark ? '#11181E' : '#FFFFFF',
    barRules: dark ? ['#4A5054', '#2B3338'] : ['#7F7F7F', '#FFFFFF'],
    captionTab: dark ? '#5C6064' : '#767676',
    rim: dark ? '#0A1722' : '#FFFFFF',
    rimLine: dark ? '#1F6FC4' : '#A3A8A8',
    scanline: dark ? '#10283A' : '#F1F3F3',
    titleBar: ['#0A7F91', '#076C7D'],
    titleEdge: dark ? '#5ECFE0' : '#C4F4FA',
    titleInk: '#FFFFFF',
    controlLine: dark ? '#3C6C82' : '#9FB9C1',
    markerBorder: dark ? '#5ECFE0' : '#082639',
    markerRadius: 4,
    roundDots: true,
    progressRadius: 6,
    progressFill: ['#6FDBE6', '#55CBDB'],
    fonts: { caption: '@font/balance_mplus', status: '@font/balance_mplus', title: '@font/balance_mplus', body: '@font/balance_mplus', time: '@font/balance_mplus' },
    sizes: { caption: 14, status: 14, title: 15, body: 13, time: 11, marker: 14 },
  }),
}
const withRetroWindow = (theme, dark) => ({ ...theme, window: retroWindows[theme.id]?.(dark) })

const fontName = (theme, role, fallback) => theme.window?.fonts[role] ?? fallback
const textSize = (theme, role, fallback) => theme.window?.sizes[role] ?? fallback
const fontAttribute = (theme, role) =>
  theme.window ? `\n        android:fontFamily="${theme.window.fonts[role]}"` : ''
const captionInk = (theme) => theme.window?.captionInk ?? theme.ink

function pngTile(width, height, pixel) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const checksum = Buffer.alloc(4)
    checksum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, checksum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = pixel(x, y)
      if (!color) continue
      const offset = y * (width * 4 + 1) + 1 + x * 4
      raw.writeUInt32BE(Number.parseInt(`${color.slice(1)}FF`, 16), offset)
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// Physical-pixel tiles: 15px is about 5dp on a typical phone.
const scanlineTile = (theme) =>
  pngTile(4, 12, (_x, y) => (y < 6 ? theme.surface : theme.window.scanline))
const pinstripeTile = (theme) =>
  pngTile(4, 15, (_x, y) => (y >= 6 && y < 9 ? theme.ink : theme.paper))
function progressBlockTile(theme) {
  const colors = theme.window.progressBlocks === 'accent' ? [theme.accent] : theme.window.progressBlocks
  return pngTile(30, 33, (x, y) => (x < 24 ? colors[Math.floor((y / 33) * colors.length)] : null))
}

function taskRows(theme) {
  const preview = [
    'Plan the day around what matters most',
    '9am–10am  Focus on the next thing',
    'Take a proper break',
  ]
  return Array.from({ length: 10 }, (_, index) => {
    const item = index + 1
    const previewText = preview[index]?.replace(/^9am–10am  /, '')
    const text = previewText ? `\n            android:text="${previewText}"` : ''
    const visibility = preview[index] ? '' : '\n        android:visibility="gone"'
    const dividerVisibility = index > 0 && preview[index] ? '' : '\n        android:visibility="gone"'
    const time = index === 1 ? '\n            android:text="9am–10am"' : '\n            android:visibility="gone"'
    return `    <TextView
        android:id="@+id/widget_item_divider_${item}"
        android:layout_width="match_parent"
        android:layout_height="1dp"
        android:background="${alphaColor(theme.line, 'BF')}"${dividerVisibility} />

    <LinearLayout
        android:id="@+id/widget_item_row_${item}"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:gravity="center_vertical"
        android:orientation="horizontal"
        android:paddingBottom="7dp"
        android:paddingTop="7dp"${visibility}>

        <ImageView
            android:layout_width="${textSize(theme, 'marker', 16)}dp"
            android:layout_height="${textSize(theme, 'marker', 16)}dp"
            android:layout_marginEnd="10dp"
            android:contentDescription="@null"
            android:importantForAccessibility="no"
            android:src="@drawable/balance_widget_${theme.id}_task_checkbox" />

        <TextView
            android:id="@+id/widget_item_time_${item}"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginEnd="8dp"
            android:background="@drawable/balance_widget_${theme.id}_time_pill"
            android:fontFamily="${fontName(theme, 'time', 'sans-serif-medium')}"
            android:fontFeatureSettings="tnum"
            android:maxLines="1"
            android:paddingBottom="2dp"
            android:paddingEnd="6dp"
            android:paddingStart="6dp"
            android:paddingTop="2dp"
            android:textColor="${theme.timePillInk ?? theme.accentStrong}"
            android:textSize="${textSize(theme, 'time', 11)}sp"${time} />

        <TextView
            android:id="@+id/widget_item_${item}"
            style="@style/BalanceWidgetItem"${theme.window ? `
            android:fontFamily="${theme.window.fonts.body}"
            android:textSize="${theme.window.sizes.body}sp"` : ''}
            android:textColor="${theme.ink}"${text} />
    </LinearLayout>`
  }).join('\n')
}

// Side by side, so three projects cost one line instead of three.
function projectRow(theme) {
  const projects = Array.from({ length: 3 }, (_, index) => {
    const item = index + 1
    return `        <LinearLayout
            android:id="@+id/widget_project_row_${item}"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_marginEnd="8dp"
            android:layout_weight="1"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:visibility="gone">
            <ImageView
                android:id="@+id/widget_project_dot_${item}"
                android:layout_width="8dp"
                android:layout_height="8dp"
                android:layout_marginEnd="7dp"
                android:contentDescription="@null"
                android:importantForAccessibility="no"
                android:src="@drawable/balance_widget_${theme.id}_project_dot" />
            <TextView
                android:id="@+id/widget_project_${item}"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:fontFamily="${fontName(theme, 'body', 'sans-serif-medium')}"
                android:maxLines="1"
                android:textColor="${theme.ink}"
                android:textSize="${textSize(theme, 'body', 13)}sp" />
        </LinearLayout>`
  }).join('\n')
  return `<LinearLayout
        android:id="@+id/widget_projects"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="10dp"
        android:baselineAligned="false"
        android:orientation="horizontal"
        android:visibility="gone">
${projects}
    </LinearLayout>`
}

// Each pill draws 28dp tall inside a 48dp touch target.
function situateRow(theme) {
  const pill = (id, drawable, color) => `        <TextView
            android:id="@+id/${id}"
            android:layout_width="wrap_content"
            android:layout_height="48dp"
            android:layout_marginEnd="6dp"
            android:background="@drawable/balance_widget_${theme.id}_${drawable}"
            android:ellipsize="end"
            android:fontFamily="${fontName(theme, 'body', 'sans-serif-medium')}"
            android:gravity="center"
            android:maxLines="1"
            android:paddingEnd="10dp"
            android:paddingStart="10dp"
            android:textColor="${color}"
            android:textSize="${textSize(theme, 'pill', 12)}sp"
            android:visibility="gone" />`
  const pills = [1, 2, 3].flatMap((index) => [
    pill(`widget_situate_${index}`, 'pill', theme.accentStrong ?? theme.accent),
    pill(`widget_situate_upcoming_${index}`, 'pill_upcoming', theme.muted),
  ]).join('\n')
  return `<LinearLayout
        android:id="@+id/widget_situate"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginBottom="-8dp"
        android:orientation="horizontal"
        android:visibility="gone">
${pills}
    </LinearLayout>`
}

function progressRow(theme) {
  // A retro window counts tasks in its caption.
  const count = theme.window ? '' : `
        <TextView
            android:id="@+id/widget_progress"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginStart="10dp"
            android:fontFamily="sans-serif-medium"
            android:fontFeatureSettings="tnum"
            android:maxLines="1"
            android:text="2/6"
            android:textColor="${theme.muted}"
            android:textSize="12sp" />`
  return `<LinearLayout
        android:id="@+id/widget_progress_row"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp"
        android:gravity="center_vertical"
        android:orientation="horizontal">
        <ProgressBar
            android:id="@+id/widget_progress_bar"
            style="?android:attr/progressBarStyleHorizontal"
            android:layout_width="0dp"
            android:layout_height="${theme.window ? 12 : 6}dp"
            android:layout_weight="1"
            android:indeterminate="false"
            android:max="6"
            android:minHeight="0dp"
            android:progress="2"
            android:progressDrawable="@drawable/balance_widget_${theme.id}_progress" />${count}
    </LinearLayout>`
}

function planBody(theme) {
  const status = (id, color, text, margin, extra = '') => `<TextView
        android:id="@+id/${id}"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="${margin}dp"${extra}
        android:fontFamily="${fontName(theme, 'title', 'sans-serif-medium')}"
        android:gravity="center_vertical"
        android:text="${text}"
        android:textColor="${color}"
        android:textSize="${textSize(theme, 'body', 14)}sp"
        android:visibility="gone" />`
  return `<TextView
        android:id="@+id/widget_reminder"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"${theme.window ? '\n        android:layout_marginTop="4dp"' : ''}
        android:ellipsize="end"${fontAttribute(theme, 'body')}
        android:maxLines="2"
        android:text="This shouldn’t be aspirational"
        android:textColor="${theme.muted}"
        android:textSize="${textSize(theme, 'body', 13)}sp" />

    ${projectRow(theme)}

    ${situateRow(theme)}

    ${progressRow(theme)}

    ${status('widget_all_done', theme.doneAccent ?? theme.accentStrong, 'All done', 12, `
        android:drawablePadding="8dp"
        android:drawableStart="@drawable/balance_widget_${theme.id}_done"`)}

    ${status('widget_message', theme.muted, '', 10)}

    <LinearLayout
        android:id="@+id/widget_task_surface"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp"
        android:background="@drawable/balance_widget_${theme.id}_task_surface"
        android:orientation="vertical"
        android:paddingEnd="12dp"
        android:paddingStart="12dp">

${taskRows(theme)}

        <TextView
            android:id="@+id/widget_more"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:fontFamily="${fontName(theme, 'body', 'sans-serif')}"
            android:maxLines="1"
            android:paddingBottom="7dp"
            android:paddingStart="${textSize(theme, 'marker', 16) + 10}dp"
            android:paddingTop="1dp"
            android:textColor="${theme.muted}"
            android:textSize="${textSize(theme, 'time', 12)}sp"
            android:visibility="gone" />
    </LinearLayout>`
}

function retroHomeLayout(theme) {
  const win = theme.window
  const shadow = win.captionShadow
    ? `
            android:shadowColor="${win.captionShadow}"
            android:shadowDx="1"
            android:shadowDy="1"
            android:shadowRadius="1"`
    : win.captionGlow
      ? `
            android:shadowColor="${win.captionGlow}"
            android:shadowRadius="8"`
      : ''
  const knockout = win.pinstripes ? `\n            android:background="${theme.paper}"` : ''
  const spacer = `<TextView
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1" />`
  const brand = win.captionTab
    ? `<TextView
            android:id="@+id/widget_brand"
            android:layout_width="wrap_content"
            android:layout_height="25dp"
            android:layout_gravity="bottom"
            android:background="@drawable/balance_widget_${theme.id}_caption_tab"
            android:fontFamily="${win.fonts.caption}"
            android:gravity="center_vertical"
            android:maxLines="1"
            android:paddingEnd="4dp"
            android:paddingStart="18dp"
            android:text="Balance"
            android:textColor="#FFFFFF"
            android:textSize="${win.sizes.caption}sp" />
        <ImageView
            android:layout_width="25dp"
            android:layout_height="25dp"
            android:layout_gravity="bottom"
            android:contentDescription="@null"
            android:importantForAccessibility="no"
            android:src="@drawable/balance_widget_${theme.id}_caption_tab_end" />
        ${spacer}`
    : `${win.pinstripes ? spacer : ''}
        <TextView
            android:id="@+id/widget_brand"
            android:layout_width="${win.pinstripes ? 'wrap_content' : '0dp'}"
            android:layout_height="wrap_content"${win.pinstripes ? '' : '\n            android:layout_weight="1"'}${knockout}
            android:fontFamily="${win.fonts.caption}"
            android:maxLines="1"
            android:paddingEnd="6dp"
            android:paddingStart="${win.pinstripes ? 6 : 0}dp"${shadow}
            android:text="Balance"
            android:textColor="${captionInk(theme)}"
            android:textSize="${win.sizes.caption}sp" />
        ${win.pinstripes ? spacer : ''}`
  const titleBar = win.titleBar
    ? `
        android:layout_marginBottom="5dp"
        android:layout_marginTop="3dp"
        android:background="@drawable/balance_widget_${theme.id}_title_bar"
        android:paddingBottom="6dp"
        android:paddingEnd="12dp"
        android:paddingStart="12dp"
        android:paddingTop="6dp"`
    : ''
  return `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@android:id/background"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/balance_widget_${theme.id}_background"
    android:clickable="true">

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:background="@drawable/balance_widget_${theme.id}_window"
        android:orientation="vertical"
        android:padding="${win.windowPadding ?? 0}dp">

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="36dp"
        android:background="@drawable/balance_widget_${theme.id}_caption"
        android:gravity="center_vertical"
        android:orientation="horizontal"
        android:paddingEnd="48dp"
        android:paddingStart="${win.captionPaddingStart}dp">
        ${brand}
        <TextView
            android:id="@+id/widget_progress"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"${knockout}
            android:fontFamily="${win.fonts.status}"
            android:gravity="center"
            android:maxLines="1"
            android:paddingEnd="4dp"
            android:paddingStart="4dp"${shadow}
            android:text="2/6"
            android:textColor="${captionInk(theme)}"
            android:textSize="${win.sizes.status}sp" />
    </LinearLayout>

    ${win.pinstripes ? `<TextView
        android:layout_width="match_parent"
        android:layout_height="1dp"
        android:background="${theme.ink}" />` : ''}

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_marginBottom="${win.clientInset}dp"
        android:layout_marginEnd="${win.clientInset}dp"
        android:layout_marginStart="${win.clientInset}dp"
        android:layout_marginTop="${win.clientTop ?? 0}dp"
        android:layout_weight="1"
        android:background="@drawable/balance_widget_${theme.id}_face"
        android:orientation="vertical"
        android:padding="12dp">

    <TextView
        android:id="@+id/widget_title"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"${titleBar}
        android:ellipsize="end"
        android:fontFamily="${win.fonts.title}"
        android:maxLines="2"
        android:text="Monday"
        android:textColor="${win.titleInk ?? theme.ink}"
        android:textSize="${win.sizes.title}sp" />

    ${planBody(theme)}
    </LinearLayout>
    </LinearLayout>

    <FrameLayout
        android:id="@+id/widget_add_touch_target"
        android:layout_width="48dp"
        android:layout_height="48dp"
        android:layout_gravity="top|end"
        android:contentDescription="Add idea">
        <ImageView
            android:id="@+id/widget_add"
            android:layout_width="36dp"
            android:layout_height="36dp"
            android:layout_gravity="top|end"
            android:background="@drawable/balance_widget_${theme.id}_add_background"
            android:contentDescription="@null"
            android:importantForAccessibility="no"
            android:padding="9dp"
            android:src="@drawable/balance_widget_${theme.id}_add_plus" />
    </FrameLayout>
</FrameLayout>
`
}

function homeLayout(theme) {
  if (theme.window) return retroHomeLayout(theme)
  const heading = (id, text, color, lines) => `<TextView
            android:id="@+id/${id}"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:ellipsize="end"
            android:fontFamily="sans-serif-medium"
            android:letterSpacing="-0.01"
            android:maxLines="${lines}"
            android:text="${text}"
            android:textColor="${color}"
            android:textSize="20sp"`
  // The 48dp header centers the title and a 36dp button, which lines up with
  // the task panel's edge.
  return `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@android:id/background"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/balance_widget_${theme.id}_background"
    android:clickable="true"
    android:orientation="vertical"
    android:paddingBottom="16dp"
    android:paddingEnd="16dp"
    android:paddingStart="16dp"
    android:paddingTop="8dp">

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:gravity="center_vertical"
        android:minHeight="48dp"
        android:orientation="horizontal">

        ${heading('widget_brand', 'Balance', theme.brand ?? theme.accentStrong, 1)}
            android:visibility="gone" />
        ${heading('widget_title', 'Monday', theme.accentStrong, 2)} />

        <FrameLayout
            android:id="@+id/widget_add_touch_target"
            android:layout_width="48dp"
            android:layout_height="48dp"
            android:contentDescription="Add idea">
            <ImageView
                android:id="@+id/widget_add"
                android:layout_width="36dp"
                android:layout_height="36dp"
                android:layout_gravity="center_vertical|end"
                android:background="@drawable/balance_widget_${theme.id}_add_background"
                android:contentDescription="@null"
                android:importantForAccessibility="no"
                android:padding="8dp"
                android:src="@drawable/balance_widget_${theme.id}_add_plus" />
        </FrameLayout>
    </LinearLayout>

    ${planBody(theme)}
</LinearLayout>
`
}

const styles = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="BalanceWidgetItem">
        <item name="android:layout_width">0dp</item>
        <item name="android:layout_height">wrap_content</item>
        <item name="android:layout_weight">1</item>
        <item name="android:breakStrategy">high_quality</item>
        <item name="android:ellipsize">end</item>
        <item name="android:fontFamily">sans-serif</item>
        <item name="android:gravity">top</item>
        <item name="android:lineSpacingExtra">1dp</item>
        <item name="android:maxLines">2</item>
        <item name="android:textSize">14sp</item>
    </style>
</resources>
`

const shapeFile = (body, shape = 'rectangle') => `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="${shape}">
    ${body}
</shape>
`
const transparentShape = shapeFile('<solid android:color="@android:color/transparent" />')

function retroBackground(theme) {
  const win = theme.window
  const colors = win.glass ?? win.field
  // Windows 98 and System 1 draw their square frame on the window surface.
  if (!colors && !win.frame) return transparentShape
  const fill = colors
    ? `<gradient android:angle="315" android:startColor="${colors[0]}" android:centerColor="${colors[1]}" android:endColor="${colors[2]}" />`
    : `<solid android:color="${win.frame}" />`
  const bottom = win.bottomCorners ?? win.corners
  return shapeFile(`${fill}
    <corners android:topLeftRadius="${win.corners}dp" android:topRightRadius="${win.corners}dp" android:bottomLeftRadius="${bottom}dp" android:bottomRightRadius="${bottom}dp" />`)
}

function retroWindowSurface(theme) {
  const win = theme.window
  if (win.bevel) {
    return `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item><shape><solid android:color="${win.bevel[1]}" /></shape></item>
    <item android:bottom="1dp" android:right="1dp"><shape><solid android:color="${win.bevel[0]}" /></shape></item>
    <item android:bottom="1dp" android:left="1dp" android:right="1dp" android:top="1dp"><shape><solid android:color="${theme.surface}" /></shape></item>
</layer-list>
`
  }
  if (win.pinstripes) {
    return shapeFile(`<solid android:color="${theme.surface}" />
    <stroke android:width="1dp" android:color="${theme.ink}" />`)
  }
  return transparentShape
}

function retroCaption(theme) {
  const win = theme.window
  if (win.bar) {
    // The bar's lower edge is the game's menuLine: a rule, a gap and a rule.
    const rule = (color, bottom) =>
      `<item android:bottom="${bottom}dp" android:gravity="bottom" android:height="1dp"><shape><solid android:color="${color}" /></shape></item>`
    return `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape>
            <solid android:color="${win.bar}" />
            <corners android:topLeftRadius="${win.corners}dp" android:topRightRadius="${win.corners}dp" />
        </shape>
    </item>
    ${rule(win.barRules[1], 1)}
    ${rule(win.barRules[0], 0)}
</layer-list>
`
  }
  if (win.pinstripes) {
    return `<?xml version="1.0" encoding="utf-8"?>
<bitmap xmlns:android="http://schemas.android.com/apk/res/android"
    android:src="@drawable/balance_widget_${theme.id}_pinstripes"
    android:tileMode="repeat" />
`
  }
  if (win.captionGradient) {
    return shapeFile(`<gradient android:angle="0" android:startColor="${win.captionGradient[0]}" android:endColor="${win.captionGradient[1]}" />`)
  }
  if (win.glass) {
    return shapeFile(`<gradient android:angle="270" android:startColor="#44FFFFFF" android:endColor="#00FFFFFF" />
    <corners android:topLeftRadius="${win.corners}dp" android:topRightRadius="${win.corners}dp" />`)
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape>
            <gradient android:angle="270" android:centerY="0.1" android:startColor="#0997FF" android:centerColor="#0050EE" android:endColor="#0066FF" />
            <corners android:topLeftRadius="${win.corners}dp" android:topRightRadius="${win.corners}dp" />
        </shape>
    </item>
    <item android:gravity="bottom" android:height="1dp"><shape><solid android:color="#003DD7" /></shape></item>
</layer-list>
`
}

const captionTab = (theme) => shapeFile(`<solid android:color="${theme.window.captionTab}" />
    <corners android:topLeftRadius="8dp" />`)

// The tab's right edge is cut at 45 degrees.
const captionTabEnd = (theme) => `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="25dp"
    android:height="25dp"
    android:viewportWidth="25"
    android:viewportHeight="25">
    <path android:fillColor="${theme.window.captionTab}" android:pathData="M0,0L25,25L0,25Z" />
</vector>
`

const titleBar = (theme) => shapeFile(`<gradient android:angle="270" android:startColor="${theme.window.titleBar[0]}" android:endColor="${theme.window.titleBar[1]}" />
    <corners android:radius="10dp" />
    <stroke android:width="1.5dp" android:color="${theme.window.titleEdge}" />`)

// A thick rim, a thin line inside it, and faint scanlines. The scanline tile is
// inset far enough that its square corners stay inside the rounded line.
function messageWindow(theme) {
  const win = theme.window
  return `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item><shape><solid android:color="${win.rim}" /><corners android:radius="14dp" /></shape></item>
    <item android:bottom="4dp" android:left="4dp" android:right="4dp" android:top="4dp">
        <shape>
            <solid android:color="${theme.surface}" />
            <corners android:radius="10dp" />
            <stroke android:width="1dp" android:color="${win.rimLine}" />
        </shape>
    </item>
    <item android:bottom="8dp" android:left="8dp" android:right="8dp" android:top="8dp">
        <bitmap android:src="@drawable/balance_widget_${theme.id}_scanlines" android:tileMode="repeat" />
    </item>
</layer-list>
`
}

function retroFace(theme) {
  if (theme.window.rim) return messageWindow(theme)
  const stroke = theme.window.glass ? `\n    <stroke android:width="1dp" android:color="${theme.line}" />` : ''
  return shapeFile(`<solid android:color="${theme.surface}" />${stroke}`)
}

function retroProgress(theme) {
  const win = theme.window
  const fill = win.progressBlocks
    ? `<bitmap android:src="@drawable/balance_widget_${theme.id}_progress_blocks" android:tileModeX="repeat" android:tileModeY="clamp" />`
    : win.glass
      ? `<shape><gradient android:angle="270" android:startColor="#CFF5CF" android:centerColor="#2AC92A" android:endColor="#8DEB8D" /></shape>`
      : win.progressFill
        ? `<shape><corners android:radius="${win.progressRadius - 2}dp" /><gradient android:angle="270" android:startColor="${win.progressFill[0]}" android:endColor="${win.progressFill[1]}" /></shape>`
        : `<shape><solid android:color="${theme.ink}" /></shape>`
  return `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:id="@android:id/background">
        <shape android:shape="rectangle">
            <corners android:radius="${win.progressRadius}dp" />
            <solid android:color="${theme.paper}" />
            <stroke android:width="1dp" android:color="${win.pinstripes ? theme.ink : win.controlLine ?? theme.line}" />
        </shape>
    </item>
    <item android:id="@android:id/progress" android:bottom="2dp" android:left="2dp" android:right="2dp" android:top="2dp">
        <clip>
            ${fill}
        </clip>
    </item>
</layer-list>
`
}

function background(theme) {
  if (theme.window) return retroBackground(theme)
  const fill = theme.backgroundColors
    ? `<gradient
        android:angle="135"
        android:centerColor="${theme.backgroundColors[1]}"
        android:endColor="${theme.backgroundColors[2]}"
        android:startColor="${theme.backgroundColors[0]}" />`
    : `<solid android:color="${theme.paper}" />`
  return `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    ${fill}
    <corners android:radius="@dimen/balance_widget_radius" />
</shape>
`
}

const insetPill = (body) => `<?xml version="1.0" encoding="utf-8"?>
<inset xmlns:android="http://schemas.android.com/apk/res/android" android:insetBottom="10dp" android:insetTop="10dp">
    <shape android:shape="rectangle">
        ${body}
    </shape>
</inset>
`
const pill = (theme) => insetPill(`<solid android:color="${alphaColor(theme.accent, '24')}" />
        <corners android:radius="${theme.window?.controlRadius ?? 999}dp" />
        <stroke android:width="1dp" android:color="${alphaColor(theme.accent, '8C')}" />`)
// Android fills a tinted shape that has no fill of its own.
const upcomingPill = (theme) => insetPill(`<solid android:color="#00FFFFFF" />
        <corners android:radius="${theme.window?.controlRadius ?? 999}dp" />
        <stroke android:width="1dp" android:color="${alphaColor(theme.accent, '80')}" android:dashWidth="3dp" android:dashGap="2dp" />`)

function addBackground(theme) {
  if (theme.window) {
    return theme.window.pinstripes ? shapeFile(`<solid android:color="${theme.paper}" />`) : transparentShape
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="oval">
    <solid android:color="${alphaColor(theme.accentStrong, '1F')}" />
</shape>
`
}

function addPlus(theme) {
  return `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="${theme.window ? captionInk(theme) : theme.accentStrong}"
        android:pathData="M11,4h2v7h7v2h-7v7h-2v-7H4v-2h7z" />
</vector>
`
}

function taskSurface(theme) {
  if (theme.window) {
    return shapeFile(`<solid android:color="${theme.paper}" />
    <corners android:radius="${theme.window.listRadius ?? theme.window.controlRadius}dp" />
    <stroke android:width="1dp" android:color="${theme.line}" />`)
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="${theme.surface}" />
    <corners android:radius="12dp" />
    <stroke android:width="1dp" android:color="${theme.line}" />
</shape>
`
}

function timePill(theme) {
  return shapeFile(`<solid android:color="${theme.timePill ?? theme.timeFill}" />
    <corners android:radius="${theme.window?.controlRadius ?? 6}dp" />
    <stroke android:width="1dp" android:color="${theme.timeLine ?? theme.window.controlLine ?? theme.line}" />`)
}

function taskCheckbox(theme) {
  if (theme.window) {
    const face = theme.window.markerFace
      ? `<gradient android:angle="315" android:startColor="${theme.window.markerFace[0]}" android:endColor="${theme.window.markerFace[1]}" />`
      : `<solid android:color="${theme.paper}" />`
    const border = theme.window.markerBorder ?? (theme.window.pinstripes ? theme.ink : theme.line)
    return shapeFile(`<size android:width="${theme.window.sizes.marker}dp" android:height="${theme.window.sizes.marker}dp" />
    ${face}
    <corners android:radius="${theme.window.markerRadius ?? 0}dp" />
    <stroke android:width="1dp" android:color="${border}" />`)
  }
  return shapeFile(`<size android:width="16dp" android:height="16dp" />
    <solid android:color="${theme.surface}" />
    <corners android:radius="4dp" />
    <stroke android:width="1.5dp" android:color="${theme.lineStrong}" />`)
}

function doneIcon(theme) {
  return `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="18dp"
    android:height="18dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:pathData="M4,12.5l5.5,5.5L20,7"
        android:strokeColor="${theme.doneAccent ?? theme.accentStrong}"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:strokeWidth="3" />
</vector>
`
}

function projectDot(theme) {
  return `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="${theme.window && !theme.window.roundDots ? 'rectangle' : 'oval'}">
    <size android:width="7dp" android:height="7dp" />
    <solid android:color="${theme.accent}" />
</shape>
`
}

function progress(theme) {
  if (theme.window) return retroProgress(theme)
  const fill = theme.progressColors
    ? `<gradient android:angle="0" android:startColor="${theme.progressColors[0]}" android:centerColor="${theme.progressColors[1]}" android:endColor="${theme.progressColors[2]}" />`
    : `<solid android:color="${theme.progressAccent ?? theme.accent}" />`
  return `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:id="@android:id/background">
        <shape android:shape="rectangle">
            <corners android:radius="3dp" />
            <solid android:color="${theme.line}" />
        </shape>
    </item>
    <item android:id="@android:id/progress">
        <scale android:scaleGravity="start" android:scaleWidth="100%">
            <shape android:shape="rectangle">
                <corners android:radius="3dp" />
                ${fill}
            </shape>
        </scale>
    </item>
</layer-list>
`
}

const strings = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="balance_home_widget_name">Balance</string>
    <string name="balance_home_widget_description">Plan, next tasks and active projects</string>
</resources>
`

const homeInfo = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:description="@string/balance_home_widget_description"
    android:initialLayout="@layout/balance_home_widget_loading"
    android:minHeight="180dp"
    android:minResizeHeight="120dp"
    android:minResizeWidth="180dp"
    android:minWidth="250dp"
    android:previewLayout="@layout/balance_home_widget_iridescent"
    android:resizeMode="horizontal|vertical"
    android:targetCellHeight="4"
    android:targetCellWidth="4"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen" />
`

// Shown until the first update, so it holds no sample tasks.
const loadingLayout = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@android:id/background"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/balance_widget_iridescent_background" />
`

const dimens = (radius) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <dimen name="balance_widget_radius">${radius}</dimen>
</resources>
`

const files = new Map([
  [join(resPath, 'layout/balance_home_widget_loading.xml'), loadingLayout],
  [join(resPath, 'values/balance_widget_dimens.xml'), dimens('24dp')],
  // Android 12 launchers clip widgets to their own radius.
  [join(resPath, 'values-v31/balance_widget_dimens.xml'), dimens('@android:dimen/system_app_widget_background_radius')],
  [sourcePath, source],
  [join(resPath, 'values/balance_widget_styles.xml'), styles],
  [join(resPath, 'values/balance_widget_strings.xml'), strings],
  [join(resPath, 'xml/balance_home_widget_info.xml'), homeInfo],
])

function addThemeFiles(theme, layoutDirectory, drawableDirectory) {
  files.set(join(resPath, `${layoutDirectory}/balance_home_widget_${theme.id}.xml`), homeLayout(theme))
  files.set(join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_background.xml`), background(theme))
  files.set(join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_pill.xml`), pill(theme))
  files.set(join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_pill_upcoming.xml`), upcomingPill(theme))
  files.set(
    join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_add_background.xml`),
    addBackground(theme),
  )
  files.set(
    join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_add_plus.xml`),
    addPlus(theme),
  )
  files.set(
    join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_task_surface.xml`),
    taskSurface(theme),
  )
  files.set(
    join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_time_pill.xml`),
    timePill(theme),
  )
  files.set(
    join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_task_checkbox.xml`),
    taskCheckbox(theme),
  )
  files.set(
    join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_project_dot.xml`),
    projectDot(theme),
  )
  files.set(
    join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_progress.xml`),
    progress(theme),
  )
  files.set(join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_done.xml`), doneIcon(theme))
  if (!theme.window) return
  const drawable = (name) => join(resPath, `${drawableDirectory}/balance_widget_${theme.id}_${name}.xml`)
  const tile = (name) => join(resPath, `${drawableDirectory}-nodpi/balance_widget_${theme.id}_${name}.png`)
  files.set(drawable('window'), retroWindowSurface(theme))
  files.set(drawable('caption'), retroCaption(theme))
  files.set(drawable('face'), retroFace(theme))
  if (theme.window.captionTab) {
    files.set(drawable('caption_tab'), captionTab(theme))
    files.set(drawable('caption_tab_end'), captionTabEnd(theme))
  }
  if (theme.window.titleBar) files.set(drawable('title_bar'), titleBar(theme))
  if (theme.window.scanline) files.set(tile('scanlines'), scanlineTile(theme))
  if (theme.window.pinstripes) files.set(tile('pinstripes'), pinstripeTile(theme))
  if (theme.window.progressBlocks) files.set(tile('progress_blocks'), progressBlockTile(theme))
}

for (const theme of widgetThemes) {
  addThemeFiles(withRetroWindow(theme, false), 'layout', 'drawable')
}
for (const theme of darkWidgetThemes) {
  addThemeFiles(withRetroWindow(theme, true), 'layout-night', 'drawable-night')
}

for (const [path, content] of files) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

await mkdir(join(resPath, 'font'), { recursive: true })
for (const name of widgetFontFiles) {
  await copyFile(
    join(import.meta.dirname, '../../src-tauri/widget-fonts', `${name}.ttf`),
    join(resPath, `font/${name}.ttf`),
  )
}

for (const path of [
  join(resPath, 'layout/balance_lock_widget.xml'),
  join(resPath, 'xml/balance_lock_widget_info.xml'),
  join(resPath, 'layout/balance_home_widget.xml'),
  join(resPath, 'drawable/balance_widget_background.xml'),
  join(resPath, 'drawable/balance_widget_pill.xml'),
  join(resPath, 'drawable/balance_widget_refresh_background.xml'),
  join(resPath, 'drawable/balance_widget_reminder_background.xml'),
  join(resPath, 'drawable/balance_widget_task_circle.xml'),
  join(resPath, 'drawable/balance_widget_progress.xml'),
  ...widgetThemes.map((theme) =>
    join(resPath, `drawable/balance_widget_${theme.id}_progress_fill.xml`),
  ),
  ...darkWidgetThemes.map((theme) =>
    join(resPath, `drawable-night/balance_widget_${theme.id}_progress_fill.xml`),
  ),
  ...widgetThemes.map((theme) =>
    join(resPath, `drawable/balance_widget_${theme.id}_reminder_background.xml`),
  ),
]) {
  await rm(path, { force: true })
}

let manifest = await readFile(manifestPath, 'utf8')
manifest = manifest.replace(
  /\n[ \t]*<receiver\b(?=[^>]*android:name="\.BalanceLockWidgetProvider")[\s\S]*?<\/receiver>/g,
  '',
)
if (!manifest.includes('BalanceHomeWidgetProvider')) {
  const closingApplication = /^(\s*)<\/application>/m
  const match = manifest.match(closingApplication)
  if (!match) throw new Error(`Could not find </application> in ${manifestPath}`)
  const indent = match[1]
  const receivers = `${indent}    <receiver
${indent}        android:name=".BalanceHomeWidgetProvider"
${indent}        android:exported="false"
${indent}        android:label="@string/balance_home_widget_name">
${indent}        <intent-filter>
${indent}            <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
${indent}        </intent-filter>
${indent}        <meta-data
${indent}            android:name="android.appwidget.provider"
${indent}            android:resource="@xml/balance_home_widget_info" />
${indent}    </receiver>`
  manifest = manifest.replace(closingApplication, `${receivers}\n$&`)
}
await writeFile(manifestPath, manifest)

let activity = await readFile(activityPath, 'utf8')
if (!activity.includes('BalanceWidgets.scheduleSelfTest(this)')) {
  const scheduleMarker = /^(\s*)BalanceSyncWorker\.schedule\(this\)$/m
  const superMarker = /^(\s*)super\.onCreate\(savedInstanceState\)$/m
  const marker = scheduleMarker.test(activity) ? scheduleMarker : superMarker
  if (!marker.test(activity)) {
    throw new Error(`Could not find Android startup call in ${activityPath}`)
  }
  activity = activity.replace(
    marker,
    (line, indent) => `${line}\n${indent}if (BuildConfig.DEBUG) BalanceWidgets.scheduleSelfTest(this)`,
  )
}
if (!activity.includes('BalanceWidgets.refreshAllAsync(this)')) {
  if (/override fun onStop\s*\(/.test(activity)) {
    const superCall = /^(\s*)super\.onStop\(\)$/m
    if (!superCall.test(activity)) {
      throw new Error(`Could not find MainActivity's super.onStop call in ${activityPath}`)
    }
    activity = activity.replace(
      superCall,
      (_line, indent) => `${indent}super.onStop()\n${indent}BalanceWidgets.refreshAllAsync(this)`,
    )
  } else {
    const closingClass = /\n}\s*$/
    if (!closingClass.test(activity)) {
      throw new Error(`Could not find MainActivity's closing brace in ${activityPath}`)
    }
    activity = activity.replace(
      closingClass,
      `

  override fun onStop() {
    super.onStop()
    BalanceWidgets.refreshAllAsync(this)
  }
}`,
    )
  }
}
await writeFile(activityPath, activity)

try {
  let worker = await readFile(workerPath, 'utf8')
  // doWork already runs off the UI thread. Complete the redraw before returning
  // success, while WorkManager still keeps the process alive.
  worker = worker.replaceAll('BalanceWidgets.refreshAllAsync(applicationContext)', 'BalanceWidgets.refreshAll(applicationContext)')
  if (!worker.includes('BalanceWidgets.refreshAll(applicationContext)')) {
    const success = /if \(synced == 0 \|\| synced == SITUATE_CHANGED\) \{/
    if (!success.test(worker)) {
      throw new Error(`Could not find the background sync success path in ${workerPath}`)
    }
    worker = worker.replace(success, '$&\n                BalanceWidgets.refreshAll(applicationContext)')
  }
  await writeFile(workerPath, worker)
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

console.log(`Configured Android home-screen widget in ${root}`)
