package app.balance.local

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.view.View
import android.widget.FrameLayout
import android.widget.RemoteViews
import java.io.File
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Draws the real widget with synthetic plans, one sheet per appearance. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w900dp-h1200dp-xhdpi")
class WidgetPreviewTest {
    private val themes = listOf(
        "iridescent", "violet", "forest", "ocean", "orange", "earth", "crimson", "banana", "pink",
        "midnight", "graphite", "windows98", "system1", "windowsxp", "windowsvista", "wiisports",
    )
    private val plan = BalanceWidgetSnapshot(
        "2026-10-14", true, false, "Wednesday", "This shouldn’t be aspirational", 7, 16,
        listOf(
            "Practice piano", "Admin and email", "Reply to Sam about Saturday", "Groceries",
            "Oats", "Book the train to Montreal before the fares go up again on Friday", "Dinner with Priya",
            "Stretch", "Read",
        ),
        listOf(0, 0, 1, 0, 1, 0, 0, 0, 0),
        listOf("", "2pm–3pm", "", "", "", "", "6:30pm–8:15pm", "", ""),
        "iridescent",
        listOf(BalanceWidgetProject("piano", "Learn piano", "#7B5BD6", null), BalanceWidgetProject("garden", "Garden", "#2F8F5B", null)),
    )

    private data class Sample(val name: String, val snapshot: BalanceWidgetSnapshot, val width: Int, val height: Int, val modes: Boolean = true)

    @Test fun light() = sheets("light")

    @Test @Config(qualifiers = "+night") fun dark() = sheets("dark")

    private fun sheets(appearance: String) {
        sheet("themes-$appearance", themes.map { Sample(it, plan.copy(themeId = it), 340, 380) }, 4)
        val empty = plan.copy(title = "", reminder = "", done = 0, total = 0, items = emptyList(), activeProjects = emptyList())
        sheet(
            "states-$appearance",
            listOf(
                Sample("typical", plan, 340, 380),
                Sample("tall", plan, 340, 560),
                Sample("short", plan, 340, 180),
                Sample("narrow", plan, 180, 300),
                Sample("no extras", plan.copy(reminder = "", activeProjects = emptyList()), 340, 300, false),
                Sample("long title", plan.copy(title = "A slow Wednesday with plenty of room to breathe"), 340, 380, false),
                Sample("all done", plan.copy(done = 16, items = emptyList()), 340, 240, false),
                Sample("no tasks", plan.copy(done = 0, total = 0, items = emptyList()), 340, 240, false),
                Sample("no plan", empty.copy(hasPlan = false), 340, 180, false),
                Sample("unavailable", empty.copy(hasPlan = false, unavailable = true), 340, 180, false),
                Sample("retro all done", plan.copy(done = 16, items = emptyList(), themeId = "windowsxp"), 340, 240, false),
                Sample("retro no plan", empty.copy(hasPlan = false, themeId = "wiisports"), 340, 180, false),
            ),
            4,
        )
    }

    private fun sheet(name: String, samples: List<Sample>, columns: Int) {
        val context = RuntimeEnvironment.getApplication()
        val density = context.resources.displayMetrics.density
        fun px(dp: Int) = (dp * density).toInt()
        val rows = samples.chunked(columns)
        val cellWidth = px(364)
        val heights = rows.map { row -> px(row.maxOf { it.height } + 36) }
        val sheet = Bitmap.createBitmap(cellWidth * columns, heights.sum(), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(sheet)
        canvas.drawColor(if (name.endsWith("dark")) Color.rgb(38, 52, 66) else Color.rgb(150, 172, 188))
        val label = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; textSize = 13 * density }
        var top = 0
        rows.forEachIndexed { rowIndex, row ->
            row.forEachIndexed { column, sample ->
                val left = column * cellWidth + px(12)
                canvas.drawText(sample.name, left.toFloat(), top + 18 * density, label)
                canvas.save()
                canvas.translate(left.toFloat(), (top + px(26)).toFloat())
                val view = widget(context, sample)
                view.measure(exactly(px(sample.width)), exactly(px(sample.height)))
                view.layout(0, 0, px(sample.width), px(sample.height))
                canvas.clipRect(0, 0, px(sample.width), px(sample.height))
                view.draw(canvas)
                canvas.restore()
            }
            top += heights[rowIndex]
        }
        val output = File("build/previews/$name.png").apply { parentFile!!.mkdirs() }
        output.outputStream().use { sheet.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun exactly(size: Int) = View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY)

    private fun widget(context: Context, sample: Sample): View {
        val soon = System.currentTimeMillis() + 12 * 60_000L
        BalanceSituate.modes = JSONObject(
            if (sample.modes) {
                """{"modes":[{"id":"dolo","name":"Dolo","color":"#D9663F","active":true},{"id":"focus","name":"Focus","color":"#2F7FA8","active":false,"changeAt":$soon}]}"""
            } else {
                """{"modes":[]}"""
            },
        )
        val render = BalanceWidgets::class.java.getDeclaredMethod("renderHome", Context::class.java, BalanceWidgetSnapshot::class.java).apply { isAccessible = true }
        val views = render.invoke(BalanceWidgets, context, sample.snapshot) as RemoteViews
        return views.apply(context, FrameLayout(context))
    }
}
