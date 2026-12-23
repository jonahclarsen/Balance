package app.balance.local

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Installs a GitHub release through Android's package installer. A small patch
 * against the installed APK is tried first, then the full APK.
 */
object BalanceUpdater {
    private const val LOG_TAG = "BalanceUpdater"
    private const val RELEASE_DOWNLOAD = "https://github.com/jonahclarsen/Balance/releases/download/"
    private const val APK_NAME = "balance-arm64.apk"
    private val TAG_PATTERN = Regex("^v\\d+\\.\\d+\\.\\d+$")

    init { System.loadLibrary("balance_lib") }
    @JvmStatic external fun nativeRegister()
    @JvmStatic external fun nativeStatus(state: String, message: String)
    /** Rebuilds a release APK in [output]. Returns an empty string on success. */
    @JvmStatic external fun nativeApplyPatch(installed: String, patch: String, output: String): String
    private val busy = AtomicBoolean(false)

    @Volatile private var context: Context? = null

    fun attach(activity: Context) {
        context = activity.applicationContext
        nativeRegister()
        // CI only: exercise the real installer with this disposable debug APK.
        val marker = File(activity.filesDir, "updater-ci-selftest")
        if (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 && marker.delete()) {
            Thread {
                Thread.sleep(10_000)
                val result = installApk(activity.applicationContext, null)
                if (result.isNotEmpty()) Log.e(LOG_TAG, "BALANCE_UPDATE_E2E: FAIL $result")
            }.start()
        }
    }

    /** Called on a Rust blocking worker. Returns an empty string once Android has the APK. */
    // Rust calls this by name through JNI; R8 cannot see that reference.
    @androidx.annotation.Keep
    @JvmStatic fun install(tag: String): String {
        val app = context ?: return "Balance is still starting. Try again in a moment."
        if (!TAG_PATTERN.matches(tag)) return "GitHub's latest release has an unexpected version."
        return installApk(app, tag)
    }

    private fun installApk(app: Context, tag: String?): String {
        if (!busy.compareAndSet(false, true)) return "An update is already running."
        val installer = app.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // Android 12+ permits eligible self-updates without a confirmation sheet.
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val sessionId = try {
            installer.createSession(params)
        } catch (error: Throwable) {
            Log.w(LOG_TAG, "Could not create an install session", error)
            busy.set(false)
            return "Android would not start the update."
        }
        val patched = File(app.cacheDir, "update.apk")
        try {
            installer.openSession(sessionId).use { session ->
                val write = { input: InputStream, length: Long ->
                    session.openWrite(APK_NAME, 0, length).use { output ->
                        input.copyTo(output, 64 * 1024)
                        session.fsync(output)
                    }
                }
                if (buildFromPatch(app, tag, patched)) {
                    patched.inputStream().use { write(it, patched.length()) }
                } else {
                    // The self-test exists to prove the patch path, so it has no fallback.
                    checkNotNull(tag) { "The self-test patch did not apply." }
                    download(tag, APK_NAME, write)
                }
                // A successful install can end this process before `finally` runs.
                patched.delete()
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                val status = PendingIntent.getBroadcast(
                    app,
                    sessionId,
                    Intent(app, BalanceUpdateReceiver::class.java).putExtra("selfTest", tag == null),
                    flags,
                )
                nativeStatus("installing", "")
                session.commit(status.intentSender)
            }
            return ""
        } catch (error: Throwable) {
            busy.set(false)
            Log.w(LOG_TAG, "Could not download the update", error)
            try { installer.abandonSession(sessionId) } catch (_: Throwable) {}
            return "Could not download the update. Check your connection and try again."
        } finally {
            patched.delete()
        }
    }

    /** False when the full APK is needed: no patch from this version, or it failed. */
    private fun buildFromPatch(app: Context, tag: String?, output: File): Boolean {
        val patch = if (tag == null) File(app.filesDir, "updater-ci.patch") else File(app.cacheDir, "update.patch")
        return try {
            if (tag != null) {
                val installed = app.packageManager.getPackageInfo(app.packageName, 0).versionName
                download(tag, "$APK_NAME.from-$installed.patch") { input, _ ->
                    patch.outputStream().use { input.copyTo(it) }
                }
            }
            val error = nativeApplyPatch(app.applicationInfo.sourceDir, patch.path, output.path)
            check(error.isEmpty()) { error }
            true
        } catch (error: Throwable) {
            Log.i(LOG_TAG, "No usable update patch; downloading the full APK", error)
            false
        } finally {
            patch.delete()
        }
    }

    private fun download(tag: String, asset: String, write: (InputStream, Long) -> Unit) {
        val connection = URL("$RELEASE_DOWNLOAD$tag/$asset").openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        try {
            check(connection.responseCode == HttpURLConnection.HTTP_OK) {
                "GitHub returned ${connection.responseCode} for $asset."
            }
            connection.inputStream.use { write(it, connection.contentLengthLong) }
        } finally {
            connection.disconnect()
        }
    }

    fun finished(message: String = "") {
        busy.set(false)
        nativeStatus("idle", message)
    }
}

class BalanceUpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                // Android's own sheet: allow installs from Balance once, then "Update".
                if (intent.getBooleanExtra("selfTest", false)) Log.e("BalanceUpdater", "BALANCE_UPDATE_E2E: FAIL confirmation required")
                try {
                    checkNotNull(confirm) { "Android did not provide an installation confirmation." }
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (error: Exception) {
                    BalanceUpdater.finished("Could not open Android’s installer. Try again.")
                    Log.w("BalanceUpdater", "Could not open installation confirmation", error)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                if (intent.getBooleanExtra("selfTest", false)) Log.i("BalanceUpdater", "BALANCE_UPDATE_E2E: OK installed")
                // Android replaces and closes the old process. Installer callbacks
                // cannot start activities from the background; the next launch
                // opens the updated app normally.
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> BalanceUpdater.finished()
            else -> {
                val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "unknown error"
                BalanceUpdater.finished("Balance update failed: $message")
                Log.w("BalanceUpdater", "Update failed: $message")
                Handler(Looper.getMainLooper()).post {
                    Toast.makeText(context.applicationContext, "Balance update failed: $message", Toast.LENGTH_LONG).show()
                }
            }
        }
    }
}
