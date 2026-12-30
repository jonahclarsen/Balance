package app.balance.local

import android.app.Activity
import android.content.Context
import org.json.JSONObject

// Stand-ins for the parts of the app the generated widget code calls.
class MainActivity : Activity()

object BalanceSituate {
    var modes = JSONObject("""{"modes":[]}""")

    fun status(@Suppress("UNUSED_PARAMETER") context: Context): JSONObject = modes
}
