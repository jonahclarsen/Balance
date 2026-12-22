use std::collections::HashMap;
use std::fs;
#[cfg(target_os = "android")]
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(any(test, target_os = "android"))]
use std::sync::TryLockError;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(not(target_os = "android"))]
use keyring::{Entry, Error as KeyringError};
use rand::{rngs::OsRng, RngCore};
use rusqlite::{backup::Backup, params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tauri::Emitter;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

#[cfg(target_os = "android")]
mod android_context;
#[cfg(target_os = "android")]
mod android_lifecycle;
#[cfg(target_os = "android")]
mod android_updater;
#[cfg(target_os = "android")]
mod android_widget;
mod background_sync_status;
mod backup_browser;
mod database_keys;
#[cfg(not(target_os = "android"))]
mod desktop_recovery_key;
mod freeze_diagnostics;
mod images;
mod list_storage;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod macos_update;
#[cfg(target_os = "macos")]
mod macos_widget;
mod plan_regeneration;
#[cfg(test)]
mod theme_performance;
#[cfg(all(feature = "typing-profile", target_os = "macos"))]
mod typing_profile;
mod voice_transcription;
#[cfg(target_os = "macos")]
mod macos_haptic_drag {
    use std::ffi::c_void;
    use std::sync::Mutex;

    struct DisabledHapticsOverride {
        device: usize,
        actuator: usize,
    }

    static ACTIVE_OVERRIDE: Mutex<Option<DisabledHapticsOverride>> = Mutex::new(None);

    #[link(name = "MultitouchSupport", kind = "framework")]
    unsafe extern "C" {
        fn MTDeviceCreateDefault() -> *const c_void;
        fn MTDeviceGetMTActuator(device: *const c_void) -> *const c_void;
        fn MTActuatorGetSystemActuationsEnabled(actuator: *const c_void) -> std::ffi::c_long;
        fn MTActuatorSetSystemActuationsEnabled(
            actuator: *const c_void,
            enabled: std::ffi::c_long,
        ) -> i32;
        fn MTDeviceRelease(device: *const c_void);
    }

    pub fn begin() -> Result<bool, String> {
        let mut active = ACTIVE_OVERRIDE
            .lock()
            .map_err(|_| "Could not lock the macOS haptic override state".to_string())?;
        if active.is_some() {
            return Ok(false);
        }

        unsafe {
            let device = MTDeviceCreateDefault();
            if device.is_null() {
                return Err("Could not find the default macOS trackpad".to_string());
            }
            let actuator = MTDeviceGetMTActuator(device);
            if actuator.is_null() {
                MTDeviceRelease(device);
                return Err("The default macOS trackpad has no haptic actuator".to_string());
            }

            // Most users leave system haptics enabled. Do not alter their
            // actuator state; the normal AppKit performer already works.
            if MTActuatorGetSystemActuationsEnabled(actuator) != 0 {
                MTDeviceRelease(device);
                return Ok(false);
            }

            let status = MTActuatorSetSystemActuationsEnabled(actuator, 1);
            if status != 0 {
                MTDeviceRelease(device);
                return Err(format!(
                    "Could not enable haptics for the drag (error 0x{:08x})",
                    status as u32
                ));
            }

            *active = Some(DisabledHapticsOverride {
                device: device as usize,
                actuator: actuator as usize,
            });
            Ok(true)
        }
    }

    pub fn end() -> Result<(), String> {
        let active = ACTIVE_OVERRIDE
            .lock()
            .map_err(|_| "Could not lock the macOS haptic override state".to_string())?
            .take();
        let Some(active) = active else {
            return Ok(());
        };

        unsafe {
            let status = MTActuatorSetSystemActuationsEnabled(active.actuator as *const c_void, 0);
            MTDeviceRelease(active.device as *const c_void);
            if status != 0 {
                return Err(format!(
                    "Could not restore disabled macOS haptics (error 0x{:08x})",
                    status as u32
                ));
            }
        }
        Ok(())
    }
}
mod connectivity;
mod fullscreen;
mod situate;
mod state_changes;
mod sync;
mod task_notifications;
mod window_buttons;
// Device appearance validation uses its theme IDs on every platform; only
// Android and macOS render widgets.
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "macos")),
    allow(dead_code)
)]
mod widget;

const APP_DATABASE_FILE: &str = "balance.sqlite3";
const APP_DATA_DIR: &str = "Balance";
#[cfg(not(target_os = "android"))]
const KEYCHAIN_SERVICE: &str = "app.balance.local";
#[cfg(not(target_os = "android"))]
const KEYCHAIN_RAW_ACCOUNT: &str = "database-recovery-key-raw-v1";
#[cfg(not(target_os = "android"))]
const KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT: &str = "database-recovery-key-raw-v1-rotation-pending";
#[cfg(not(target_os = "android"))]
const KEYCHAIN_ARCHIVED_ACCOUNT_PREFIX: &str = "database-recovery-key-archived";
const RECOVERY_KEY_CONFIRMED: &str = "recovery_key_confirmed";
const DATABASE_KEY_FORMAT: &str = "database_key_format";
const EXPORT_DIRECTORY: &str = "export_directory";
const SYNC_PAIRING_CODE: &str = "sync_pairing_code";
const SYNC_RELAY_URL: &str = "sync_relay_url";
const SYNC_COMPACTION_COORDINATOR: &str = "sync_compaction_coordinator";
const DATABASE_MAINTENANCE_LAST_AT: &str = "database_maintenance_last_at";
const DATABASE_MAINTENANCE_LATEST_BACKUP: &str = "database_maintenance_latest_backup";
const DATABASE_MAINTENANCE_PREVIOUS_BACKUP: &str = "database_maintenance_previous_backup";
const DATABASE_DAILY_BACKUP_LAST_DAY: &str = "database_daily_backup_last_day";
const DATABASE_DAILY_BACKUP_LATEST: &str = "database_daily_backup_latest";
const DATABASE_DAILY_BACKUP_RETENTION: usize = 7;
const DATABASE_RECLAIM_MIN_BYTES: u64 = 16 * 1024 * 1024;
const DATABASE_RECLAIM_MIN_PERCENT: u64 = 25;
const HISTORY_RECENT_LIMIT: usize = 200;
const HISTORY_DESTRUCTIVE_RETENTION_MS: i64 = 90 * 24 * 60 * 60 * 1_000;
const HISTORY_RECOVERY_EXTENSION_BYTES: usize = 25 * 1024 * 1024;
const SYNC_CHECKPOINT_OPERATION_LIMIT: i64 = 1_000;
const SYNC_CHECKPOINT_PAYLOAD_BYTES: i64 = 8 * 1024 * 1024;
const SYNC_CHECKPOINT_MAX_AGE_MS: i64 = 30 * 24 * 60 * 60 * 1_000;
const SYNC_LOG_DIRTY_SINCE_MS: &str = "sync_log_dirty_since_ms";
const REPLICATED_PREFERENCES: &str = "replicated_preferences";
const DEVICE_APPEARANCE: &str = "device_appearance";
const DAY_THEME_PREFERENCE_PREFIX: &str = "dayTheme/";
// `goals` and `goalCompletions` belong to the retired Goals feature. The app no
// longer reads or writes them, but their rows stay stored and synced so the
// feature can be restored from an older commit without data loss.
const ENTITY_COLLECTIONS: [&str; 27] = [
    "images",
    "uneditedPlanItems",
    "todayTaskCollapses",
    "templateQuestions",
    "templateItemConditions",
    "templateListExpansions",
    "dayTemplateArchives",
    "taskNotifications",
    "situateRules",
    "goals",
    "goalCompletions",
    "listTemplates",
    "lists",
    "metrics",
    "metricEntries",
    "notes",
    "noteResurfacing",
    "projects",
    "projectCheckIns",
    "projectSortLayouts",
    "projectSorts",
    "projectHistoryNotes",
    "prioritySessions",
    "dayGenerations",
    "ideaBuckets",
    "voiceClips",
    "audio",
];
const DEFAULT_DAILY_REMINDER: &str = "This shouldn't be aspirational";
const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/jonahclarsen/Balance/releases/latest";
const GITHUB_LATEST_RELEASE_URL: &str = "https://github.com/jonahclarsen/Balance/releases/latest";
const MACOS_RELEASE_DMG: &str = "Balance-macos-arm64.dmg";
const MACOS_INSTALLS_UPDATES: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));
const INSTALLS_UPDATES: bool = MACOS_INSTALLS_UPDATES || cfg!(target_os = "android");

#[derive(Clone, Copy)]
enum StartupDatabaseRead {
    RecoveryStatus,
    AppState,
    ExportSettings,
    SyncSettings,
    RelaySync,
}

struct StartupDatabaseConnection {
    database_path: PathBuf,
    recovery_key: String,
    connection: Connection,
    recovery_status_read: bool,
    app_state_read: bool,
    export_settings_read: bool,
    sync_settings_read: bool,
    relay_sync_required: Option<bool>,
    relay_sync_finished: bool,
}

static DATABASE_ACCESS_LOCK: Mutex<()> = Mutex::new(());
static STARTUP_DATABASE_ACCESS_LOCK: Mutex<()> = Mutex::new(());

#[cfg(all(target_os = "macos", not(debug_assertions)))]
pub fn redirect_to_development_app() -> bool {
    unsafe extern "C" {
        fn balance_activate_running_development_app() -> i32;
    }

    // This runs before Tauri or database initialization. The installed app is
    // only a Launch Services handoff when a `tauri dev` process is present.
    unsafe { balance_activate_running_development_app() == 1 }
}

#[cfg(not(all(target_os = "macos", not(debug_assertions))))]
pub fn redirect_to_development_app() -> bool {
    false
}
static STARTUP_DATABASE_CONNECTION: Mutex<Option<StartupDatabaseConnection>> = Mutex::new(None);
#[cfg(not(target_os = "android"))]
static DESKTOP_DATABASE_RECOVERY_KEY: desktop_recovery_key::RecoveryKeyCache =
    desktop_recovery_key::RecoveryKeyCache::new();
#[cfg(target_os = "android")]
static ANDROID_DATABASE_RECOVERY_KEY: Mutex<Option<String>> = Mutex::new(None);
#[cfg(target_os = "android")]
fn cache_android_recovery_key(recovery_key: String) {
    if let Ok(mut cached) = ANDROID_DATABASE_RECOVERY_KEY.lock() {
        *cached = Some(recovery_key);
    }
}
#[cfg(target_os = "macos")]
const BALANCE_PLAN_ITEMS_PASTEBOARD_TYPE: &str = "com.balance.plan-items+json";
#[cfg(target_os = "android")]
const BALANCE_PLAN_ITEMS_CLIPBOARD_ACTION: &str = "app.balance.local.PLAN_ITEMS";
#[cfg(target_os = "android")]
const BALANCE_PLAN_ITEMS_CLIPBOARD_EXTRA: &str = "app.balance.local.PLAN_ITEMS_JSON";
#[cfg(target_os = "android")]
const BALANCE_PLAN_ITEMS_CLIPBOARD_MIME: &str = "application/vnd.app.balance.plan-items+json";
#[cfg(target_os = "macos")]
const PASTE_MATCH_STYLE_MENU_ID: &str = "balance-paste-match-style";
#[cfg(target_os = "macos")]
const PASTE_MATCH_STYLE_EVENT: &str = "balance-paste-match-style";
#[cfg(target_os = "macos")]
const MACOS_ALT_SHORTCUT_EVENT: &str = "balance-macos-alt-shortcut";
const BALANCE_DEEP_LINK_EVENT: &str = "balance-deep-link";
const LOCAL_NETWORK_SYNC_EVENT: &str = "balance-local-network-sync";
#[cfg(target_os = "macos")]
const MAIN_WINDOW_FRAME_DEFAULTS_KEY: &str = "BalanceMainWindowFrameV1";
#[cfg(target_os = "macos")]
static MAIN_WINDOW_FRAME_RESTORED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static PENDING_DEEP_LINKS: Mutex<Vec<String>> = Mutex::new(Vec::new());
#[cfg(all(target_os = "macos", debug_assertions))]
static MACOS_APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[tauri::command]
fn pending_deep_links() -> Vec<String> {
    PENDING_DEEP_LINKS
        .lock()
        .map(|links| links.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn acknowledge_deep_link(url: String) {
    if let Ok(mut links) = PENDING_DEEP_LINKS.lock() {
        links.retain(|pending| pending != &url);
    }
}

#[tauri::command]
async fn has_processed_siri_request(
    app: tauri::AppHandle,
    request_id: String,
) -> Result<bool, String> {
    run_database_task(move || {
        with_database(&app, |connection| {
            siri_request_processed(connection, &request_id)
        })
    })
    .await
}

// A frontend handoff is not proof of persistence. Check the device-local
// receipt before telling the waiting App Intent that its task was saved.
#[tauri::command]
async fn confirm_siri_request_saved(
    app: tauri::AppHandle,
    request_id: String,
) -> Result<(), String> {
    if !has_processed_siri_request(app, request_id.clone()).await? {
        return Err("Siri request has not been saved".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn balance_confirm_siri_request_saved(request: *const std::ffi::c_char);
        }
        let request = std::ffi::CString::new(request_id).map_err(|error| error.to_string())?;
        unsafe { balance_confirm_siri_request_saved(request.as_ptr()) };
    }
    Ok(())
}

fn siri_request_processed(connection: &Connection, request_id: &str) -> Result<bool, String> {
    Ok(metadata_value(connection, &format!("siri_request:{request_id}"))?.is_some())
}

fn deliver_balance_deep_link(app: &tauri::AppHandle, url: String) {
    if situate::open_widget(app, &url) {
        return;
    }
    if !url.starts_with("balance://") {
        return;
    }
    if let Ok(mut links) = PENDING_DEEP_LINKS.lock() {
        if !links.contains(&url) {
            if links.len() >= 32 {
                links.remove(0);
            }
            links.push(url.clone());
        }
    }
    let _ = app.emit(BALANCE_DEEP_LINK_EVENT, url);
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(all(target_os = "macos", debug_assertions))]
extern "C" fn receive_siri_deep_link(url: *const std::ffi::c_char) {
    if url.is_null() {
        return;
    }
    let Ok(url) = unsafe { std::ffi::CStr::from_ptr(url) }.to_str() else {
        return;
    };
    if let Some(app) = MACOS_APP_HANDLE.get() {
        deliver_balance_deep_link(app, url.to_string());
    }
}

#[cfg(all(target_os = "macos", debug_assertions))]
fn install_siri_request_handler(app: &tauri::AppHandle) {
    extern "C" {
        fn balance_install_siri_request_handler(callback: extern "C" fn(*const std::ffi::c_char));
    }

    let _ = MACOS_APP_HANDLE.set(app.clone());
    unsafe { balance_install_siri_request_handler(receive_siri_deep_link) };
}

#[cfg(target_os = "macos")]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct MacosWindowPlacement {
    frame: MacosRect,
    screen: MacosRect,
    screen_name: String,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MacosAltShortcut {
    code: &'static str,
    shift_key: bool,
    repeat: bool,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Deserialize, Serialize)]
struct MacosRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
impl MacosRect {
    fn from_ns_rect(rect: objc2_foundation::NSRect) -> Self {
        Self {
            x: rect.origin.x,
            y: rect.origin.y,
            width: rect.size.width,
            height: rect.size.height,
        }
    }

    fn is_valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width > 0.0
            && self.height > 0.0
    }

    fn approximately_matches(self, other: objc2_foundation::NSRect) -> bool {
        const TOLERANCE: f64 = 1.0;
        (self.x - other.origin.x).abs() <= TOLERANCE
            && (self.y - other.origin.y).abs() <= TOLERANCE
            && (self.width - other.size.width).abs() <= TOLERANCE
            && (self.height - other.size.height).abs() <= TOLERANCE
    }
}

#[cfg(target_os = "macos")]
fn disable_automatic_text_substitutions() {
    use objc2_foundation::{NSString, NSUserDefaults};

    // WebKit gives this app-specific preference precedence over the system-wide
    // NSSpellChecker settings. Set them before the webview is created so text
    // replacements, smart quotes and smart dashes never become enabled in
    // editable elements.
    let defaults = NSUserDefaults::standardUserDefaults();
    for key in [
        "WebAutomaticTextReplacementEnabled",
        "WebAutomaticQuoteSubstitutionEnabled",
        "WebAutomaticDashSubstitutionEnabled",
    ] {
        defaults.setBool_forKey(false, &NSString::from_str(key));
    }
}

#[cfg(not(target_os = "macos"))]
fn disable_automatic_text_substitutions() {}

#[cfg(target_os = "macos")]
fn macos_alt_shortcut_code(key_code: u16, shift_key: bool) -> Option<&'static str> {
    if shift_key && !matches!(key_code, 17 | 30 | 33 | 44) {
        return None;
    }

    match key_code {
        0 => Some("KeyA"),
        1 => Some("KeyS"),
        2 => Some("KeyD"),
        3 => Some("KeyF"),
        5 => Some("KeyG"),
        8 => Some("KeyC"),
        9 => Some("KeyV"),
        11 => Some("KeyB"),
        12 => Some("KeyQ"),
        13 => Some("KeyW"),
        14 => Some("KeyE"),
        15 => Some("KeyR"),
        17 => Some("KeyT"),
        30 => Some("BracketRight"),
        33 => Some("BracketLeft"),
        34 => Some("KeyI"),
        44 => Some("Slash"),
        45 => Some("KeyN"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn install_macos_alt_shortcut_monitor(app: &tauri::App) {
    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags};
    use std::ptr::NonNull;

    let app = app.handle().clone();
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        let event_ptr = event.as_ptr();
        let event = unsafe { event.as_ref() };
        let modifiers = event.modifierFlags();
        if !modifiers.contains(NSEventModifierFlags::Option)
            || modifiers.intersects(NSEventModifierFlags::Control | NSEventModifierFlags::Command)
        {
            return event_ptr;
        }

        let shift_key = modifiers.contains(NSEventModifierFlags::Shift);
        let Some(code) = macos_alt_shortcut_code(event.keyCode(), shift_key) else {
            return event_ptr;
        };
        let main_window_focused = app
            .get_webview_window("main")
            .and_then(|window| window.is_focused().ok())
            .unwrap_or(false);
        if !main_window_focused {
            return event_ptr;
        }

        let shortcut = MacosAltShortcut {
            code,
            shift_key,
            repeat: event.isARepeat(),
        };
        if app.emit(MACOS_ALT_SHORTCUT_EVENT, shortcut).is_ok() {
            // A null monitor result consumes the key before AppKit asks the
            // WKWebView text system to create or update marked text.
            std::ptr::null_mut()
        } else {
            event_ptr
        }
    });

    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
    };
    if let Some(monitor) = monitor {
        // AppKit owns the monitor registration for the process lifetime. Keep
        // its token alive so the local monitor remains installed.
        std::mem::forget(monitor);
    } else {
        eprintln!("Could not install the macOS Option-shortcut monitor");
    }
}

#[cfg(target_os = "macos")]
fn restore_macos_main_window_frame(app: &tauri::App) -> tauri::Result<()> {
    use objc2::MainThreadOnly;
    use objc2_app_kit::{NSScreen, NSWindow};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, NSUserDefaults};

    let window = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WebviewNotFound)?;
    let ns_window = window.ns_window()?.cast::<NSWindow>();

    // Tauri can emit creation-time move/resize events before this setup hook,
    // so keep them from replacing the previous session's placement. AppKit's
    // frame-descriptor restore remaps secondary-display frames onto the main
    // screen; apply the stored native coordinates to the matching NSScreen
    // directly instead.
    unsafe {
        let defaults_key = NSString::from_str(MAIN_WINDOW_FRAME_DEFAULTS_KEY);
        let saved = NSUserDefaults::standardUserDefaults()
            .stringForKey(&defaults_key)
            .and_then(|value| serde_json::from_str::<MacosWindowPlacement>(&value.to_string()).ok())
            .filter(|placement| placement.frame.is_valid() && placement.screen.is_valid());
        if let Some(saved) = saved {
            let ns_window = &*ns_window;
            let screens = NSScreen::screens(ns_window.mtm());
            let target_screen = screens
                .iter()
                .find(|screen| {
                    screen.localizedName().to_string() == saved.screen_name
                        && saved.screen.approximately_matches(screen.frame())
                })
                .or_else(|| {
                    screens
                        .iter()
                        .find(|screen| screen.localizedName().to_string() == saved.screen_name)
                })
                .or_else(|| {
                    screens
                        .iter()
                        .find(|screen| saved.screen.approximately_matches(screen.frame()))
                });

            if let Some(screen) = target_screen {
                let screen_frame = screen.frame();
                let visible_frame = screen.visibleFrame();
                let width = saved.frame.width.min(visible_frame.size.width);
                let height = saved.frame.height.min(visible_frame.size.height);
                let relative_x = saved.frame.x - saved.screen.x;
                let relative_y = saved.frame.y - saved.screen.y;
                let x = (screen_frame.origin.x + relative_x).clamp(
                    visible_frame.origin.x,
                    visible_frame.origin.x + visible_frame.size.width - width,
                );
                let y = (screen_frame.origin.y + relative_y).clamp(
                    visible_frame.origin.y,
                    visible_frame.origin.y + visible_frame.size.height - height,
                );
                ns_window.setFrame_display(
                    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height)),
                    false,
                );
            }
        }
    }
    MAIN_WINDOW_FRAME_RESTORED.store(true, std::sync::atomic::Ordering::Release);
    window.show()
}

#[cfg(target_os = "macos")]
fn save_macos_main_window_frame(window: &tauri::Window) {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::{NSString, NSUserDefaults};

    if window.label() != "main"
        || !MAIN_WINDOW_FRAME_RESTORED.load(std::sync::atomic::Ordering::Acquire)
        || fullscreen::active()
    {
        return;
    }
    let Ok(ns_window) = window.ns_window() else {
        return;
    };

    unsafe {
        let ns_window = &*ns_window.cast::<NSWindow>();
        let Some(screen) = ns_window.screen() else {
            return;
        };
        let placement = MacosWindowPlacement {
            frame: MacosRect::from_ns_rect(ns_window.frame()),
            screen: MacosRect::from_ns_rect(screen.frame()),
            screen_name: screen.localizedName().to_string(),
        };
        let Ok(placement) = serde_json::to_string(&placement) else {
            return;
        };
        let placement = NSString::from_str(&placement);
        let defaults_key = NSString::from_str(MAIN_WINDOW_FRAME_DEFAULTS_KEY);
        NSUserDefaults::standardUserDefaults()
            .setObject_forKey(Some(placement.as_ref()), &defaults_key);
    }
}

#[cfg(target_os = "macos")]
fn install_paste_and_match_style_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::MenuItem;

    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let edit_menu = menu.items()?.into_iter().find_map(|item| {
        let submenu = item.as_submenu()?;
        (submenu.text().ok().as_deref() == Some("Edit")).then(|| submenu.clone())
    });
    let Some(edit_menu) = edit_menu else {
        return Ok(());
    };

    let paste_match_style = MenuItem::with_id(
        app,
        PASTE_MATCH_STYLE_MENU_ID,
        "Paste and Match Style",
        true,
        Some("Cmd+Alt+Shift+V"),
    )?;
    // Default Edit menu: Undo, Redo, separator, Cut, Copy, Paste, Select All.
    edit_menu.insert(&paste_match_style, 6)?;
    app.on_menu_event(|app, event| {
        if event.id() == PASTE_MATCH_STYLE_MENU_ID {
            let _ = app.emit(PASTE_MATCH_STYLE_EVENT, ());
        }
    });

    Ok(())
}

#[cfg(all(target_os = "android", debug_assertions))]
fn is_android_owner_user() -> bool {
    // Android assigns app UIDs as user_id * 100_000 + app_id. Run the embedded
    // database self-test once for the owner installation; CI launches another
    // copy in a managed profile for the real camera pairing test, and repeating
    // the SQLCipher/cr-sqlite self-test there can interfere with its first DB
    // initialization.
    fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|status| {
            status
                .lines()
                .find_map(|line| line.strip_prefix("Uid:"))
                .and_then(|uids| uids.split_whitespace().next())
                .and_then(|uid| uid.parse::<u32>().ok())
        })
        .is_some_and(|uid| uid < 100_000)
}

#[cfg(all(target_os = "android", debug_assertions))]
fn android_startup_profile_state() -> Value {
    let templates = (0..8)
        .map(|template_index| {
            let items = (0..12)
                .map(|item_index| {
                    json!({
                        "id": format!("profile-template-{template_index}-item-{item_index}"),
                        "startMinutes": item_index * 30,
                        "endMinutes": item_index * 30 + 25,
                        "timeHidden": false,
                        "options": [{
                            "id": format!("profile-option-{template_index}-{item_index}"),
                            "text": format!("Template option {template_index}-{item_index}"),
                            "html": format!("Template option {template_index}-{item_index}"),
                            "probability": 1.0
                        }],
                        "children": []
                    })
                })
                .collect::<Vec<_>>();
            json!({
                "id": format!("profile-template-{template_index}"),
                "name": format!("Profile template {template_index}"),
                "items": items,
                "createdAt": "2026-01-01T00:00:00.000Z",
                "updatedAt": "2026-01-01T00:00:00.000Z"
            })
        })
        .collect::<Vec<_>>();
    let plans = (0..45)
        .map(|plan_index| {
            let items = (0..24)
                .map(|item_index| {
                    json!({
                        "id": format!("profile-plan-{plan_index}-item-{item_index}"),
                        "text": format!("Profile task {plan_index}-{item_index}"),
                        "html": format!("Profile task {plan_index}-{item_index}"),
                        "done": item_index % 3 == 0,
                        "startMinutes": item_index * 30,
                        "endMinutes": item_index * 30 + 25,
                        "timeHidden": false,
                        "children": []
                    })
                })
                .collect::<Vec<_>>();
            json!({
                "id": format!("profile-plan-{plan_index}"),
                "date": format!("2026-{:02}-{:02}", 1 + plan_index / 28, 1 + plan_index % 28),
                "title": format!("Profile day {plan_index}"),
                "dailyReminder": "Synthetic profile data only",
                "generatedFromTemplateId": "profile-template-0",
                "createdAt": "2026-01-01T00:00:00.000Z",
                "items": items
            })
        })
        .collect::<Vec<_>>();
    let notes = (0..120)
        .map(|index| {
            json!({
                "id": format!("profile-note-{index}"),
                "title": format!("Profile note {index}"),
                "text": "Synthetic startup profile note content",
                "html": "Synthetic startup profile note content",
                "createdAt": "2026-01-01T00:00:00.000Z",
                "updatedAt": "2026-01-01T00:00:00.000Z"
            })
        })
        .collect::<Vec<_>>();

    json!({
        "schemaVersion": 1,
        "deviceId": "android-startup-profile",
        "localSequence": 0,
        "historyRevision": 0,
        "activePlanDate": "2026-01-01",
        "templates": templates,
        "plans": plans,
        "listTemplates": [],
        "lists": [],
        "metrics": [],
        "metricEntries": [],
        "notes": notes,
        "operations": []
    })
}

#[cfg(all(target_os = "android", debug_assertions))]
fn profile_android_database_startup(scratch_dir: &Path) -> Result<String, String> {
    const ITERATIONS: usize = 7;
    let database_path = scratch_dir.join("balance-android-startup-profile.sqlite3");
    let _ = fs::remove_file(&database_path);
    let recovery_key = generate_recovery_key();

    let result = (|| {
        let mut connection = open_database_at(&database_path, &recovery_key)?;
        replace_app_state(&mut connection, &android_startup_profile_state())?;
        let expected_state = read_app_state_from_database(&connection)?
            .ok_or_else(|| "Android startup profile fixture has no app state".to_string())?;
        drop(connection);

        let mut separate_connections_ms = Vec::with_capacity(ITERATIONS);
        let mut shared_connection_ms = Vec::with_capacity(ITERATIONS);
        let mut state_read_ms = Vec::with_capacity(ITERATIONS);
        let mut current_launch_sequence_ms = Vec::with_capacity(ITERATIONS);
        let mut shared_launch_sequence_ms = Vec::with_capacity(ITERATIONS);

        for iteration in 0..ITERATIONS {
            let measure_separate = || -> Result<u64, String> {
                let started = std::time::Instant::now();
                let connection = open_database_at(&database_path, &recovery_key)?;
                let status = recovery_key_status(&connection, &database_path, None)?;
                if status.database_path != database_path.display().to_string() {
                    return Err(
                        "Android profile recovery status returned the wrong path".to_string()
                    );
                }
                drop(connection);
                let connection = open_database_at(&database_path, &recovery_key)?;
                let state = read_app_state_from_database(&connection)?
                    .ok_or_else(|| "Android profile database lost its app state".to_string())?;
                if state != expected_state {
                    return Err("Separate startup connections changed profile state".to_string());
                }
                Ok(started.elapsed().as_millis() as u64)
            };
            let measure_shared = || -> Result<u64, String> {
                let started = std::time::Instant::now();
                let connection = open_database_at(&database_path, &recovery_key)?;
                let status = recovery_key_status(&connection, &database_path, None)?;
                if status.database_path != database_path.display().to_string() {
                    return Err(
                        "Android profile recovery status returned the wrong path".to_string()
                    );
                }
                let state = read_app_state_from_database(&connection)?
                    .ok_or_else(|| "Android profile database lost its app state".to_string())?;
                if state != expected_state {
                    return Err("Shared startup connection changed profile state".to_string());
                }
                Ok(started.elapsed().as_millis() as u64)
            };

            if iteration % 2 == 0 {
                separate_connections_ms.push(measure_separate()?);
                shared_connection_ms.push(measure_shared()?);
            } else {
                shared_connection_ms.push(measure_shared()?);
                separate_connections_ms.push(measure_separate()?);
            }

            let measure_launch_sequence = |shared: bool| -> Result<u64, String> {
                let started = std::time::Instant::now();
                let connection = open_database_at(&database_path, &recovery_key)?;
                let _ = recovery_key_status(&connection, &database_path, None)?;
                let state = read_app_state_from_database(&connection)?
                    .ok_or_else(|| "Android profile database lost its app state".to_string())?;
                if state != expected_state {
                    return Err("Launch sequence changed profile state".to_string());
                }
                let read_settings = |connection: &Connection| -> Result<(), String> {
                    let _ = metadata_value(connection, EXPORT_DIRECTORY)?;
                    let _ = sync_settings_from_database(connection)?;
                    let _ = sync::is_sync_enabled(connection).map_err(sync::Error::into_string)?;
                    Ok(())
                };
                if shared {
                    read_settings(&connection)?;
                } else {
                    drop(connection);
                    let connection = open_database_at(&database_path, &recovery_key)?;
                    let _ = metadata_value(&connection, EXPORT_DIRECTORY)?;
                    drop(connection);
                    let connection = open_database_at(&database_path, &recovery_key)?;
                    let _ = sync_settings_from_database(&connection)?;
                    drop(connection);
                    let connection = open_database_at(&database_path, &recovery_key)?;
                    let _ = sync::is_sync_enabled(&connection).map_err(sync::Error::into_string)?;
                }
                Ok(started.elapsed().as_millis() as u64)
            };
            if iteration % 2 == 0 {
                current_launch_sequence_ms.push(measure_launch_sequence(false)?);
                shared_launch_sequence_ms.push(measure_launch_sequence(true)?);
            } else {
                shared_launch_sequence_ms.push(measure_launch_sequence(true)?);
                current_launch_sequence_ms.push(measure_launch_sequence(false)?);
            }

            let connection = open_database_at(&database_path, &recovery_key)?;
            let read_started = std::time::Instant::now();
            let state = read_app_state_from_database(&connection)?
                .ok_or_else(|| "Android profile database lost its app state".to_string())?;
            state_read_ms.push(read_started.elapsed().as_millis() as u64);
            if state != expected_state {
                return Err("Profile state-only read changed profile state".to_string());
            }
        }

        let median = |values: &mut Vec<u64>| {
            values.sort_unstable();
            values[values.len() / 2]
        };
        let separate_median = median(&mut separate_connections_ms);
        let shared_median = median(&mut shared_connection_ms);
        let current_launch_median = median(&mut current_launch_sequence_ms);
        let shared_launch_median = median(&mut shared_launch_sequence_ms);
        Ok(json!({
            "fixture": {
                "plans": 45,
                "planItems": 1080,
                "templates": 8,
                "templateItems": 96,
                "notes": 120
            },
            "iterations": ITERATIONS,
            "samplesMs": {
                "currentSeparateConnections": separate_connections_ms,
                "candidateSharedConnection": shared_connection_ms,
                "stateReadOnly": state_read_ms
                ,"candidate1LaunchSequence": current_launch_sequence_ms
                ,"candidate2SharedLaunchSequence": shared_launch_sequence_ms
            },
            "medianMs": {
                "currentSeparateConnections": separate_median,
                "candidateSharedConnection": shared_median,
                "stateReadOnly": median(&mut state_read_ms)
                ,"candidate1LaunchSequence": current_launch_median
                ,"candidate2SharedLaunchSequence": shared_launch_median
            },
            "sharedConnectionImprovementPercent": if separate_median == 0 {
                0.0
            } else {
                100.0 * (separate_median.saturating_sub(shared_median)) as f64
                    / separate_median as f64
            },
            "sharedLaunchSequenceImprovementPercent": if current_launch_median == 0 {
                0.0
            } else {
                100.0 * (current_launch_median.saturating_sub(shared_launch_median)) as f64
                    / current_launch_median as f64
            }
        })
        .to_string())
    })();

    let _ = fs::remove_file(&database_path);
    result
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardContents {
    structured_payload: Option<String>,
    plain_text: Option<String>,
    html: Option<String>,
    image_data_url: Option<String>,
}

#[tauri::command]
fn begin_haptic_drag() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    return macos_haptic_drag::begin();

    #[cfg(not(target_os = "macos"))]
    Ok(false)
}

#[tauri::command]
fn end_haptic_drag() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return macos_haptic_drag::end();

    #[cfg(not(target_os = "macos"))]
    Ok(())
}

#[tauri::command]
fn perform_alignment_haptic() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{
            NSHapticFeedbackManager, NSHapticFeedbackPattern, NSHapticFeedbackPerformanceTime,
            NSHapticFeedbackPerformer,
        };

        // Alignment is AppKit's feedback for dragging to preferred positions,
        // which matches each 15-minute boundary crossed by a time value.
        NSHapticFeedbackManager::defaultPerformer().performFeedbackPattern_performanceTime(
            NSHapticFeedbackPattern::Alignment,
            NSHapticFeedbackPerformanceTime::Now,
        );
        true
    }

    #[cfg(not(target_os = "macos"))]
    false
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn write_balance_clipboard(plain_text: String, structured_payload: String) -> Result<(), String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSString;

    let pasteboard = NSPasteboard::generalPasteboard();
    let plain_text = NSString::from_str(&plain_text);
    let payload = NSString::from_str(&structured_payload);
    let payload_type = NSString::from_str(BALANCE_PLAN_ITEMS_PASTEBOARD_TYPE);

    pasteboard.clearContents();
    if !pasteboard.setString_forType(&plain_text, unsafe { NSPasteboardTypeString })
        || !pasteboard.setString_forType(&payload, &payload_type)
    {
        return Err("Could not write task items to the system pasteboard".to_string());
    }
    Ok(())
}

// Off the main thread: the JNI bridge waits on the activity's thread.
#[cfg(target_os = "android")]
#[tauri::command(async)]
fn write_balance_clipboard(
    app: tauri::AppHandle,
    plain_text: String,
    structured_payload: String,
) -> Result<(), String> {
    android_clipboard::write(&app, plain_text, structured_payload)
}

#[cfg(all(not(target_os = "macos"), not(target_os = "android")))]
#[tauri::command]
fn write_balance_clipboard(_plain_text: String, _structured_payload: String) -> Result<(), String> {
    Err("Structured system clipboard is currently supported on macOS".to_string())
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn write_note_clipboard(plain_text: String, html: String) -> Result<(), String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeHTML, NSPasteboardTypeString};
    use objc2_foundation::NSString;

    let pasteboard = NSPasteboard::generalPasteboard();
    let plain_text = NSString::from_str(&plain_text);
    let html = NSString::from_str(&html);

    pasteboard.clearContents();
    if !pasteboard.setString_forType(&plain_text, unsafe { NSPasteboardTypeString })
        || !pasteboard.setString_forType(&html, unsafe { NSPasteboardTypeHTML })
    {
        return Err("Could not write note contents to the system pasteboard".to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn write_note_clipboard(_plain_text: String, _html: String) -> Result<(), String> {
    Err("Rich note clipboard writing is currently supported on macOS".to_string())
}

#[cfg(target_os = "macos")]
fn read_macos_image_clipboard(pasteboard: &objc2_app_kit::NSPasteboard) -> Option<String> {
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep};
    use objc2_foundation::{NSDictionary, NSString};
    // Prefer original bytes. TIFF is a common macOS clipboard-only representation;
    // turn it into lossless PNG when no web-decodable representation is offered.
    for (uti, mime) in [
        ("public.png", "image/png"),
        ("public.jpeg", "image/jpeg"),
        ("org.webmproject.webp", "image/webp"),
        ("com.compuserve.gif", "image/gif"),
    ] {
        if let Some(data) = pasteboard.dataForType(&NSString::from_str(uti)) {
            return Some(format!(
                "data:{mime};base64,{}",
                data_encoding::BASE64.encode(&data.to_vec())
            ));
        }
    }
    let data = pasteboard.dataForType(&NSString::from_str("public.tiff"))?;
    let bitmap = NSBitmapImageRep::imageRepWithData(&data)?;
    // Empty properties use AppKit's lossless PNG defaults.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(format!(
        "data:image/png;base64,{}",
        data_encoding::BASE64.encode(&png.to_vec())
    ))
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn read_balance_clipboard() -> ClipboardContents {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeHTML, NSPasteboardTypeString};
    use objc2_foundation::NSString;

    let pasteboard = NSPasteboard::generalPasteboard();
    let payload_type = NSString::from_str(BALANCE_PLAN_ITEMS_PASTEBOARD_TYPE);
    ClipboardContents {
        image_data_url: read_macos_image_clipboard(&pasteboard),
        structured_payload: pasteboard
            .stringForType(&payload_type)
            .map(|value| value.to_string()),
        plain_text: pasteboard
            .stringForType(unsafe { NSPasteboardTypeString })
            .map(|value| value.to_string()),
        html: pasteboard
            .stringForType(unsafe { NSPasteboardTypeHTML })
            .map(|value| value.to_string())
            .or_else(|| unsafe {
                extern "C" {
                    fn balance_note_clipboard_html() -> *mut std::ffi::c_char;
                    fn balance_free_note_clipboard_html(pointer: *mut std::ffi::c_char);
                }
                let pointer = balance_note_clipboard_html();
                if pointer.is_null() {
                    return None;
                }
                let html = std::ffi::CStr::from_ptr(pointer)
                    .to_string_lossy()
                    .into_owned();
                balance_free_note_clipboard_html(pointer);
                Some(html)
            }),
    }
}

#[cfg(target_os = "android")]
#[tauri::command(async)]
fn read_balance_clipboard(app: tauri::AppHandle) -> ClipboardContents {
    android_clipboard::read(&app).unwrap_or_else(|error| {
        log::warn!("Could not read the Android clipboard: {error}");
        ClipboardContents {
            image_data_url: None,
            structured_payload: None,
            plain_text: None,
            html: None,
        }
    })
}

#[cfg(all(not(target_os = "macos"), not(target_os = "android")))]
#[tauri::command]
fn read_balance_clipboard() -> ClipboardContents {
    ClipboardContents {
        image_data_url: None,
        structured_payload: None,
        plain_text: None,
        html: None,
    }
}

#[cfg(target_os = "android")]
mod android_clipboard {
    use std::sync::mpsc;

    use jni::objects::{JObject, JString};
    use jni::JNIEnv;
    use tauri::Manager;

    use super::{
        ClipboardContents, BALANCE_PLAN_ITEMS_CLIPBOARD_ACTION, BALANCE_PLAN_ITEMS_CLIPBOARD_EXTRA,
        BALANCE_PLAN_ITEMS_CLIPBOARD_MIME,
    };

    const CLIPBOARD_SERVICE: &str = "clipboard";
    const TEXT_PLAIN_MIME: &str = "text/plain";

    pub fn write(
        app: &tauri::AppHandle,
        plain_text: String,
        structured_payload: String,
    ) -> Result<(), String> {
        with_activity(app, move |env, activity| {
            let clipboard = clipboard_manager(env, activity)?;
            let label = env.new_string("Balance task").map_err(jni_error)?;
            let text = env.new_string(plain_text).map_err(jni_error)?;
            let intent = env
                .new_object("android/content/Intent", "()V", &[])
                .map_err(jni_error)?;
            let action = env
                .new_string(BALANCE_PLAN_ITEMS_CLIPBOARD_ACTION)
                .map_err(jni_error)?;
            env.call_method(
                &intent,
                "setAction",
                "(Ljava/lang/String;)Landroid/content/Intent;",
                &[(&action).into()],
            )
            .map_err(jni_error)?;
            let balance_mime = env
                .new_string(BALANCE_PLAN_ITEMS_CLIPBOARD_MIME)
                .map_err(jni_error)?;
            env.call_method(
                &intent,
                "setType",
                "(Ljava/lang/String;)Landroid/content/Intent;",
                &[(&balance_mime).into()],
            )
            .map_err(jni_error)?;

            let payload_key = env
                .new_string(BALANCE_PLAN_ITEMS_CLIPBOARD_EXTRA)
                .map_err(jni_error)?;
            let payload = env.new_string(structured_payload).map_err(jni_error)?;
            env.call_method(
                &intent,
                "putExtra",
                "(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;",
                &[(&payload_key).into(), (&payload).into()],
            )
            .map_err(jni_error)?;

            // Android ClipData.Item supports alternate representations on one item.
            // Other apps see normal text, while Balance can recover the full tree
            // from the Intent without exposing JSON as a second pasted item.
            let item = env
                .new_object(
                    "android/content/ClipData$Item",
                    "(Ljava/lang/CharSequence;Landroid/content/Intent;Landroid/net/Uri;)V",
                    &[(&text).into(), (&intent).into(), (&JObject::null()).into()],
                )
                .map_err(jni_error)?;
            let empty_mime = env.new_string("").map_err(jni_error)?;
            let mime_types = env
                .new_object_array(2, "java/lang/String", &empty_mime)
                .map_err(jni_error)?;
            let plain_mime = env.new_string(TEXT_PLAIN_MIME).map_err(jni_error)?;
            env.set_object_array_element(&mime_types, 0, &plain_mime)
                .map_err(jni_error)?;
            env.set_object_array_element(&mime_types, 1, &balance_mime)
                .map_err(jni_error)?;

            let clip = env
                .new_object(
                    "android/content/ClipData",
                    "(Ljava/lang/CharSequence;[Ljava/lang/String;Landroid/content/ClipData$Item;)V",
                    &[(&label).into(), (&mime_types).into(), (&item).into()],
                )
                .map_err(jni_error)?;
            env.call_method(
                &clipboard,
                "setPrimaryClip",
                "(Landroid/content/ClipData;)V",
                &[(&clip).into()],
            )
            .map_err(jni_error)?;
            Ok(())
        })
    }

    pub fn read(app: &tauri::AppHandle) -> Result<ClipboardContents, String> {
        with_activity(app, |env, activity| {
            let clipboard = clipboard_manager(env, activity)?;
            let clip = env
                .call_method(
                    &clipboard,
                    "getPrimaryClip",
                    "()Landroid/content/ClipData;",
                    &[],
                )
                .and_then(|value| value.l())
                .map_err(jni_error)?;
            if clip.is_null() {
                return Ok(empty_contents());
            }

            let count = env
                .call_method(&clip, "getItemCount", "()I", &[])
                .and_then(|value| value.i())
                .map_err(jni_error)?;
            if count == 0 {
                return Ok(empty_contents());
            }

            let item = env
                .call_method(
                    &clip,
                    "getItemAt",
                    "(I)Landroid/content/ClipData$Item;",
                    &[0.into()],
                )
                .and_then(|value| value.l())
                .map_err(jni_error)?;
            let plain_text = env
                .call_method(&item, "getText", "()Ljava/lang/CharSequence;", &[])
                .and_then(|value| value.l())
                .map_err(jni_error)
                .and_then(|value| object_to_string(env, value))?;
            let html = env
                .call_method(&item, "getHtmlText", "()Ljava/lang/String;", &[])
                .and_then(|value| value.l())
                .map_err(jni_error)
                .and_then(|value| java_string(env, value))?;
            let structured_payload = structured_payload(env, &item)?;
            let image_data_url = read_image_uri(env, activity, &item)?;

            Ok(ClipboardContents {
                image_data_url,
                structured_payload,
                plain_text,
                html,
            })
        })
    }

    fn read_image_uri(
        env: &mut JNIEnv,
        activity: &JObject,
        item: &JObject,
    ) -> Result<Option<String>, String> {
        let uri = env
            .call_method(item, "getUri", "()Landroid/net/Uri;", &[])
            .and_then(|value| value.l())
            .map_err(jni_error)?;
        if uri.is_null() {
            return Ok(None);
        }
        let resolver = env
            .call_method(
                activity,
                "getContentResolver",
                "()Landroid/content/ContentResolver;",
                &[],
            )
            .and_then(|value| value.l())
            .map_err(jni_error)?;
        let mime = env
            .call_method(
                &resolver,
                "getType",
                "(Landroid/net/Uri;)Ljava/lang/String;",
                &[(&uri).into()],
            )
            .and_then(|value| value.l())
            .map_err(jni_error)
            .and_then(|value| java_string(env, value))?;
        let Some(mime) = mime.filter(|mime| mime.starts_with("image/")) else {
            return Ok(None);
        };
        let stream = env
            .call_method(
                &resolver,
                "openInputStream",
                "(Landroid/net/Uri;)Ljava/io/InputStream;",
                &[(&uri).into()],
            )
            .and_then(|value| value.l())
            .map_err(jni_error)?;
        if stream.is_null() {
            return Ok(None);
        }
        let result = (|| {
            let buffer = env.new_byte_array(64 * 1024).map_err(jni_error)?;
            let mut bytes = Vec::new();
            loop {
                let count = env
                    .call_method(&stream, "read", "([B)I", &[(&buffer).into()])
                    .and_then(|value| value.i())
                    .map_err(jni_error)?;
                if count < 0 {
                    break;
                }
                if bytes.len() + count as usize > 128 * 1024 * 1024 {
                    return Err("This clipboard image exceeds the 128 MiB import limit".into());
                }
                let chunk = env.convert_byte_array(&buffer).map_err(jni_error)?;
                bytes.extend_from_slice(&chunk[..count as usize]);
            }
            Ok(Some(format!(
                "data:{mime};base64,{}",
                data_encoding::BASE64.encode(&bytes)
            )))
        })();
        let _ = env.call_method(&stream, "close", "()V", &[]);
        result
    }

    fn structured_payload(env: &mut JNIEnv, item: &JObject) -> Result<Option<String>, String> {
        let intent = env
            .call_method(item, "getIntent", "()Landroid/content/Intent;", &[])
            .and_then(|value| value.l())
            .map_err(jni_error)?;
        if intent.is_null() {
            return Ok(None);
        }

        let action = env
            .call_method(&intent, "getAction", "()Ljava/lang/String;", &[])
            .and_then(|value| value.l())
            .map_err(jni_error)
            .and_then(|value| java_string(env, value))?;
        if action.as_deref() != Some(BALANCE_PLAN_ITEMS_CLIPBOARD_ACTION) {
            return Ok(None);
        }

        let payload_key = env
            .new_string(BALANCE_PLAN_ITEMS_CLIPBOARD_EXTRA)
            .map_err(jni_error)?;
        let payload = env
            .call_method(
                &intent,
                "getStringExtra",
                "(Ljava/lang/String;)Ljava/lang/String;",
                &[(&payload_key).into()],
            )
            .and_then(|value| value.l())
            .map_err(jni_error)?;
        java_string(env, payload)
    }

    fn clipboard_manager<'local>(
        env: &mut JNIEnv<'local>,
        activity: &JObject,
    ) -> Result<JObject<'local>, String> {
        let service = env.new_string(CLIPBOARD_SERVICE).map_err(jni_error)?;
        env.call_method(
            activity,
            "getSystemService",
            "(Ljava/lang/String;)Ljava/lang/Object;",
            &[(&service).into()],
        )
        .and_then(|value| value.l())
        .map_err(jni_error)
    }

    fn java_string(env: &mut JNIEnv, value: JObject) -> Result<Option<String>, String> {
        if value.is_null() {
            return Ok(None);
        }
        env.get_string(&JString::from(value))
            .map(|value| Some(value.into()))
            .map_err(jni_error)
    }

    fn object_to_string(env: &mut JNIEnv, value: JObject) -> Result<Option<String>, String> {
        if value.is_null() {
            return Ok(None);
        }
        let text = env
            .call_method(&value, "toString", "()Ljava/lang/String;", &[])
            .and_then(|value| value.l())
            .map_err(jni_error)?;
        java_string(env, text)
    }

    fn empty_contents() -> ClipboardContents {
        ClipboardContents {
            image_data_url: None,
            structured_payload: None,
            plain_text: None,
            html: None,
        }
    }

    fn with_activity<T: Send + 'static>(
        app: &tauri::AppHandle,
        operation: impl FnOnce(&mut JNIEnv, &JObject) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let webview = app
            .get_webview_window("main")
            .ok_or_else(|| "The main Android webview is unavailable.".to_string())?;
        let (sender, receiver) = mpsc::sync_channel(1);

        webview
            .with_webview(move |webview| {
                webview.jni_handle().exec(move |env, activity, _webview| {
                    let mut result = operation(env, activity);
                    if env.exception_check().unwrap_or(false) {
                        let _ = env.exception_describe();
                        let _ = env.exception_clear();
                        if result.is_ok() {
                            result =
                                Err("Android clipboard access raised an exception.".to_string());
                        }
                    }
                    let _ = sender.send(result);
                });
            })
            .map_err(|error| format!("Could not access the Android activity: {error}"))?;

        // A suspended or busy activity may never run the closure; never let a
        // clipboard action hang the app waiting for it.
        receiver
            .recv_timeout(std::time::Duration::from_secs(3))
            .map_err(|_| "Android clipboard access timed out.".to_string())?
    }

    fn jni_error(error: jni::errors::Error) -> String {
        error.to_string()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryKeyStatus {
    confirmed: bool,
    recovery_key: Option<String>,
    database_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryKeyRotationResult {
    recovery_key_status: RecoveryKeyStatus,
    archived_key_account: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportSettings {
    export_directory: String,
    default_export_directory: String,
    uses_default_export_directory: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncSettings {
    enabled: bool,
    pairing_code: Option<String>,
    relay_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MacosWidgetSettings {
    hide_content_after_close: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseCompactionResult {
    before_bytes: u64,
    after_bytes: u64,
    reclaimed_bytes: u64,
    operations_removed: i64,
    history_entries_removed: i64,
    backup_path: Option<String>,
    checkpoint_created: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseMaintenanceStatus {
    due: bool,
    last_completed_at: Option<String>,
    checkpoint_coordinator: bool,
    database_bytes: u64,
    reclaimable_bytes: u64,
    reclaimable_percent: u64,
    operation_count: i64,
    operation_bytes: i64,
    checkpoint_recommended: bool,
}

/// With `known_revision`, returns nothing when the workspace has not changed
/// since that revision, so a refresh need not reread and reparse it.
#[tauri::command]
async fn read_app_state(
    app: tauri::AppHandle,
    known_revision: Option<i64>,
) -> Result<Option<String>, String> {
    run_startup_database_task(move || {
        Ok(match read_workspace(&app, known_revision)? {
            WorkspaceRead::Current | WorkspaceRead::Missing => None,
            WorkspaceRead::Snapshot {
                mut state,
                revision,
            } => {
                if let Some(revision) = revision {
                    state["stateRevision"] = revision.into();
                }
                Some(state.to_string())
            }
        })
    })
    .await
}

/// The frontend's workspace read: nothing when the store holds every change
/// since `known_revision`, otherwise only what differs from the snapshot that
/// `known` fingerprints, as raw JSON so the WebView parses it exactly once.
#[tauri::command]
async fn read_app_state_changes(
    app: tauri::AppHandle,
    known: Option<state_changes::KnownState>,
    known_revision: Option<i64>,
) -> Result<Box<serde_json::value::RawValue>, String> {
    let read = run_startup_database_task(move || read_workspace(&app, known_revision)).await?;
    // Fingerprint and serialize after releasing the database lock.
    tauri::async_runtime::spawn_blocking(move || workspace_response(read, known.as_ref()))
        .await
        .map_err(|error| error.to_string())?
}

enum WorkspaceRead {
    /// Nothing changed since the frontend's known revision.
    Current,
    Missing,
    /// `revision` is None when another writer moved it during the read.
    Snapshot {
        state: Value,
        revision: Option<i64>,
    },
}

fn read_workspace(
    app: &tauri::AppHandle,
    known_revision: Option<i64>,
) -> Result<WorkspaceRead, String> {
    let startup = take_startup_database_connection(app, StartupDatabaseRead::AppState)?;
    let result = read_workspace_from(&startup.connection, known_revision);
    if result.is_ok() {
        if let Err(error) = task_notifications::publish(&startup.connection) {
            log::warn!("Could not refresh task notifications: {error}");
        }
        #[cfg(target_os = "macos")]
        if let Err(error) = macos_widget::publish_snapshot(&startup.connection) {
            eprintln!("Could not refresh the macOS widget: {error}");
        }
        finish_startup_database_read(startup, StartupDatabaseRead::AppState, None);
    }
    result
}

fn read_workspace_from(
    connection: &Connection,
    known_revision: Option<i64>,
) -> Result<WorkspaceRead, String> {
    let revision = state_revision(connection)?;
    if known_revision == Some(revision) {
        return Ok(WorkspaceRead::Current);
    }
    let Some(state) = read_frontend_app_state(connection)? else {
        return Ok(WorkspaceRead::Missing);
    };
    // Android startup reads can bypass a background writer's lock. A revision
    // that moved during the read is unknown.
    let revision = (state_revision(connection)? == revision).then_some(revision);
    Ok(WorkspaceRead::Snapshot { state, revision })
}

fn workspace_response(
    read: WorkspaceRead,
    known: Option<&state_changes::KnownState>,
) -> Result<Box<serde_json::value::RawValue>, String> {
    let json = match read {
        WorkspaceRead::Current => r#"{"current":true}"#.to_string(),
        WorkspaceRead::Missing => "null".to_string(),
        WorkspaceRead::Snapshot { state, revision } => {
            return state_changes::response(&state, known, revision)
        }
    };
    serde_json::value::RawValue::from_string(json).map_err(|error| error.to_string())
}

#[tauri::command]
async fn initialize_app_state(app: tauri::AppHandle, state_json: String) -> Result<(), String> {
    run_database_task(move || {
        with_database(&app, |connection| {
            let state = parse_json(&state_json)?;
            replace_app_state(connection, &state)?;
            if let Err(error) = task_notifications::publish(connection) {
                log::warn!("Could not refresh task notifications: {error}");
            }
            #[cfg(target_os = "macos")]
            if let Err(error) = macos_widget::publish_snapshot(connection) {
                eprintln!("Could not refresh the macOS widget: {error}");
            }
            Ok(())
        })
    })
    .await
}

#[tauri::command]
async fn persist_operation(
    app: tauri::AppHandle,
    operation_json: String,
) -> Result<PersistResult, String> {
    #[cfg(all(feature = "typing-profile", target_os = "macos"))]
    let profile_started = std::time::Instant::now();
    let housekeeping_app = app.clone();
    let result = run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = database_recovery_key(&database_path)?;
        let mut connection = open_database_at(&database_path, &recovery_key)?;
        let operation = parse_json(&operation_json)?;
        let previous_revision = state_revision(&connection)?;
        let accepted = persist_operation_once(&mut connection, &operation)?;
        Ok(PersistResult {
            accepted,
            previous_revision,
            revision: state_revision(&connection)?,
        })
    })
    .await?;
    #[cfg(all(feature = "typing-profile", target_os = "macos"))]
    typing_profile::record_persist(profile_started.elapsed());
    schedule_meaningful_database_housekeeping(&housekeeping_app);
    Ok(result)
}

/// CI-only bulk fixture setup for the Android emulator profile. Production
/// builds reject the command, and the profile supplies only generated data.
#[tauri::command]
async fn persist_operations_for_android_ci(
    app: tauri::AppHandle,
    operations_json: String,
    checkpoint_after: Option<bool>,
) -> Result<(), String> {
    if !cfg!(all(target_os = "android", debug_assertions)) {
        return Err("Android CI fixture setup is unavailable in this build.".to_string());
    }
    run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = database_recovery_key(&database_path)?;
        let mut connection = open_database_at(&database_path, &recovery_key)?;
        let operations = parse_json(&operations_json)?;
        let operations = operations
            .as_array()
            .ok_or_else(|| "Android CI operations must be an array.".to_string())?;
        // Keep fixture preparation independent from ordinary local checkpoint
        // maintenance until the profile has uploaded its separate batches.
        set_metadata(&connection, SYNC_COMPACTION_COORDINATOR, "false")?;
        operations
            .iter()
            .try_for_each(|operation| persist_operation_to_database(&mut connection, operation))?;
        #[cfg(all(target_os = "android", debug_assertions))]
        {
            let operation_ids = operations
                .iter()
                .map(|operation| required_string(operation, "id").map(str::to_string))
                .collect::<Result<Vec<_>, _>>()?;
            let pairing_code = sync::read_pairing_code(&connection)
                .map_err(sync::Error::into_string)?
                .ok_or_else(|| "Android CI sync key is missing.".to_string())?;
            let key = sync::crypto::SyncKey::from_pairing_code(&pairing_code)
                .map_err(sync::Error::into_string)?;
            let operations =
                sync::ops_by_id(&connection, &operation_ids).map_err(sync::Error::into_string)?;
            sync::relay_client::stage_android_ci_outbox_batches(&connection, &key, &operations)
                .map_err(sync::Error::into_string)?;
        }
        if checkpoint_after.unwrap_or(false) {
            sync::checkpoint_operation_log_preserving_history(&connection)
                .map_err(sync::Error::into_string)?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn undo_last_operation(
    app: tauri::AppHandle,
    expected_operation_id: Option<String>,
) -> Result<Option<String>, String> {
    let housekeeping_app = app.clone();
    let result = run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = database_recovery_key(&database_path)?;
        let mut connection = open_database_at(&database_path, &recovery_key)?;
        let previous_revision = state_revision(&connection)?;
        let result = undo_last_operation_for_ui(&mut connection, expected_operation_id.as_deref())?;
        with_revisions(&connection, result, previous_revision)
    })
    .await?;
    if result.is_some() {
        schedule_meaningful_database_housekeeping(&housekeeping_app);
    }
    Ok(result)
}

#[tauri::command]
async fn redo_last_operation(
    app: tauri::AppHandle,
    expected_operation_id: Option<String>,
) -> Result<Option<String>, String> {
    let housekeeping_app = app.clone();
    let result = run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = database_recovery_key(&database_path)?;
        let mut connection = open_database_at(&database_path, &recovery_key)?;
        let previous_revision = state_revision(&connection)?;
        let result = redo_last_operation_for_ui(&mut connection, expected_operation_id.as_deref())?;
        with_revisions(&connection, result, previous_revision)
    })
    .await?;
    if result.is_some() {
        schedule_meaningful_database_housekeeping(&housekeeping_app);
    }
    Ok(result)
}

#[tauri::command]
async fn list_recovery_entries(app: tauri::AppHandle) -> Result<String, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        list_recovery_entries_from_database(&connection).map(|value| value.to_string())
    })
    .await
}

#[tauri::command]
async fn search_recovery_history(app: tauri::AppHandle, query: String) -> Result<String, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        search_recovery_history_from_database(&connection, &query, 50)
            .map(|value| value.to_string())
    })
    .await
}

#[tauri::command]
async fn list_metadata(app: tauri::AppHandle) -> Result<String, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        list_metadata_from_database(&connection).map(|value| value.to_string())
    })
    .await
}

#[tauri::command]
async fn inspect_database(app: tauri::AppHandle) -> Result<String, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        inspect_database_from_database(&connection).map(|value| value.to_string())
    })
    .await
}

#[tauri::command]
async fn compact_database(app: tauri::AppHandle) -> Result<DatabaseCompactionResult, String> {
    run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = database_recovery_key(&database_path)?;
        maintain_database_at(&database_path, &recovery_key)
    })
    .await
}

#[tauri::command]
async fn get_database_maintenance_status(
    app: tauri::AppHandle,
) -> Result<DatabaseMaintenanceStatus, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        database_maintenance_status_from_database(&connection, current_timestamp_ms())
    })
    .await
}

#[tauri::command]
async fn get_list_storage_status(
    app: tauri::AppHandle,
) -> Result<list_storage::diagnostics::Status, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        list_storage::diagnostics::read(&connection)
    })
    .await
}

#[tauri::command]
async fn maintain_list_storage(app: tauri::AppHandle) -> Result<list_storage::Maintenance, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        let today = (chrono::Local::now() - chrono::Duration::hours(5)).date_naive();
        list_storage::maintain(&connection, current_timestamp_ms(), today)
    })
    .await
}

#[tauri::command]
async fn run_database_maintenance_if_needed(
    app: tauri::AppHandle,
) -> Result<Option<DatabaseCompactionResult>, String> {
    run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = database_recovery_key(&database_path)?;
        let connection = open_database_at(&database_path, &recovery_key)?;
        let status =
            database_maintenance_status_from_database(&connection, current_timestamp_ms())?;
        drop(connection);
        if !status.due {
            return Ok(None);
        }

        maintain_database_at(&database_path, &recovery_key).map(Some)
    })
    .await
}

#[tauri::command]
async fn complete_database_maintenance_startup(app: tauri::AppHandle) -> Result<(), String> {
    run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let connection = open_database(&app)?;
        complete_database_maintenance_startup_at(&connection, &database_path)
    })
    .await
}

#[tauri::command]
async fn restore_recovery_entry(
    app: tauri::AppHandle,
    history_id: String,
) -> Result<Option<String>, String> {
    let housekeeping_app = app.clone();
    let state = run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = database_recovery_key(&database_path)?;
        let mut connection = open_database_at(&database_path, &recovery_key)?;
        let state = restore_recovery_entry_in_database(&mut connection, &history_id)?;
        Ok(state.map(|value| value.to_string()))
    })
    .await?;
    if state.is_some() {
        schedule_meaningful_database_housekeeping(&housekeeping_app);
    }
    Ok(state)
}

#[tauri::command]
async fn get_recovery_key_status(app: tauri::AppHandle) -> Result<RecoveryKeyStatus, String> {
    run_startup_database_task(move || {
        let startup = take_startup_database_connection(&app, StartupDatabaseRead::RecoveryStatus)?;
        let result = recovery_key_status(
            &startup.connection,
            &startup.database_path,
            Some(startup.recovery_key.clone()),
        );
        if result.is_ok() {
            finish_startup_database_read(startup, StartupDatabaseRead::RecoveryStatus, None);
        }
        result
    })
    .await
}

#[tauri::command]
async fn confirm_recovery_key(app: tauri::AppHandle, recovery_key: String) -> Result<(), String> {
    run_database_task(move || {
        let database_path = app_database_path(&app)?;
        let recovery_key = zeroize::Zeroizing::new(recovery_key);
        let parsed = database_keys::RecoveryKey::parse(&recovery_key)
            .map_err(|_| "Re-enter the complete 256-bit recovery key.".to_string())?;
        let connection = open_database_at(&database_path, parsed.canonical())
            .map_err(|_| "That key does not unlock the live encrypted database.".to_string())?;
        if read_app_state_from_database(&connection)?.is_none() {
            return Err("The database opened but contains no Balance app state.".to_string());
        }
        confirm_recovery_key_in_database(&connection)
    })
    .await
}

#[tauri::command]
async fn rotate_database_recovery_key(
    app: tauri::AppHandle,
) -> Result<RecoveryKeyRotationResult, String> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        return Err("Recovery-key rotation is currently available on desktop only.".to_string());
    }

    #[cfg(not(target_os = "android"))]
    run_database_task(move || {
        let database_path = app_database_path(&app)?;
        if !database_path.exists() {
            return Err("The encrypted Balance database does not exist yet.".to_string());
        }

        let old_key = database_recovery_key(&database_path)?;
        let mut new_key = generate_recovery_key();
        while new_key == old_key {
            new_key = generate_recovery_key();
        }
        let archived_key_account = archived_recovery_key_account();
        let mut key_store = KeychainRecoveryKeyRotationStore;
        // Invalidate before any credential changes: failures can leave pending
        // rotation state that the next read must recover through Keychain.
        DESKTOP_DATABASE_RECOVERY_KEY.clear()?;
        STARTUP_DATABASE_CONNECTION
            .lock()
            .map_err(|_| "Startup database connection is poisoned".to_string())?
            .take();
        rotate_database_key_at(
            &database_path,
            &old_key,
            &new_key,
            &archived_key_account,
            &mut key_store,
        )?;

        let connection = open_database_at(&database_path, &new_key)?;
        DESKTOP_DATABASE_RECOVERY_KEY.get_or_load(&database_path, || Ok(new_key.clone()))?;
        let recovery_key_status = recovery_key_status(&connection, &database_path, Some(new_key))?;
        if recovery_key_status.confirmed || recovery_key_status.recovery_key.is_none() {
            return Err("The rotated recovery key was not prepared for confirmation.".to_string());
        }

        Ok(RecoveryKeyRotationResult {
            recovery_key_status,
            archived_key_account,
        })
    })
    .await
}

/// Re-wrap an existing Android database key after the OS Keystore alias became
/// unavailable. The candidate must first decrypt and verify the intact SQLCipher
/// database; a wrong value never touches the stored wrapped-key file.
#[tauri::command]
async fn recover_database_with_key(
    app: tauri::AppHandle,
    recovery_key: String,
) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, recovery_key);
        return Err("Recovery-key rewrapping is only needed on Android.".to_string());
    }

    #[cfg(target_os = "android")]
    run_database_task(move || {
        let database_path = app_database_path(&app)?;
        if !database_path.exists() {
            return Err(
                "The encrypted Balance database is missing from this installation.".to_string(),
            );
        }
        let recovery_key = zeroize::Zeroizing::new(recovery_key);
        let recovery_key = database_keys::RecoveryKey::parse(&recovery_key)
            .map_err(|_| "Enter the complete 256-bit Balance recovery key.".to_string())?;
        let recovery_key = recovery_key.canonical().to_string();

        let connection = open_database_at(&database_path, &recovery_key)
            .map_err(|_| "That recovery key does not unlock this database.".to_string())?;
        if read_app_state_from_database(&connection)?.is_none() {
            return Err("The database opened but contains no Balance app state.".to_string());
        }
        drop(connection);

        let key_path = raw_recovery_key_path(&database_path);
        let backup_path = key_path.with_extension("enc.previous");
        if key_path.exists() {
            fs::copy(&key_path, &backup_path)
                .map_err(|error| format!("Could not preserve the previous wrapped key: {error}"))?;
        }
        write_wrapped_android_recovery_key(&key_path, &recovery_key)?;
        cache_android_recovery_key(recovery_key);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn save_export_file(
    app: tauri::AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    run_database_task(move || {
        let filename = Path::new(&filename)
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .ok_or_else(|| "Invalid export filename".to_string())?;
        let connection = open_database(&app)?;
        let export_directory = configured_export_directory(&app, &connection)?;
        fs::create_dir_all(&export_directory).map_err(|error| error.to_string())?;

        let export_path = export_directory.join(filename);

        fs::write(&export_path, content).map_err(|error| error.to_string())?;
        Ok(export_path.display().to_string())
    })
    .await
}

#[derive(Serialize)]
struct BuildInfo {
    version: String,
    commit: String,
}

#[tauri::command]
fn build_info(app: tauri::AppHandle) -> BuildInfo {
    BuildInfo {
        version: app.package_info().version.to_string(),
        commit: env!("GIT_COMMIT").to_string(),
    }
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Deserialize)]
struct GitHubReleaseAsset {
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AvailableUpdate {
    version: String,
    url: String,
    /// `install_update` can download and install it in place.
    installable: bool,
}

fn available_update(
    current_version: &semver::Version,
    release: GitHubRelease,
) -> Result<Option<AvailableUpdate>, String> {
    let version_text = release
        .tag_name
        .strip_prefix('v')
        .unwrap_or(&release.tag_name);
    let version = semver::Version::parse(version_text)
        .map_err(|error| format!("GitHub's latest release tag is not a valid version: {error}"))?;

    if version <= *current_version {
        return Ok(None);
    }
    // Nightly releases publish with the APK; the Mac app is attached later.
    if MACOS_INSTALLS_UPDATES
        && !release
            .assets
            .iter()
            .any(|asset| asset.name == MACOS_RELEASE_DMG)
    {
        return Ok(None);
    }

    Ok(Some(AvailableUpdate {
        version: version.to_string(),
        url: GITHUB_LATEST_RELEASE_URL.to_string(),
        installable: INSTALLS_UPDATES,
    }))
}

#[tauri::command]
fn get_macos_widget_settings() -> Result<MacosWidgetSettings, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(MacosWidgetSettings {
            hide_content_after_close: macos_widget::hides_content_after_close(),
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("The macOS widget is only available on macOS".to_string())
    }
}

#[tauri::command]
fn set_macos_widget_hide_content_after_close(enabled: bool) -> Result<MacosWidgetSettings, String> {
    #[cfg(target_os = "macos")]
    {
        macos_widget::set_hides_content_after_close(enabled)?;
        Ok(MacosWidgetSettings {
            hide_content_after_close: macos_widget::hides_content_after_close(),
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = enabled;
        Err("The macOS widget is only available on macOS".to_string())
    }
}

/// Install a release in place: Android hands the APK to its installer; macOS
/// swaps in the notarized app and restarts. `version` comes from
/// `check_for_update`, which only reports releases newer than this build.
#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    version: String,
    on_status: tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    let version = semver::Version::parse(&version).map_err(|error| error.to_string())?;
    #[cfg(target_os = "android")]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(move || {
            android_updater::install(&format!("v{version}"), on_status)
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        tauri::async_runtime::spawn_blocking(move || install_macos_update(&version, &on_status))
            .await
            .map_err(|error| error.to_string())??;
        app.request_restart();
        Ok(())
    }
    #[cfg(not(any(
        target_os = "android",
        all(target_os = "macos", target_arch = "aarch64")
    )))]
    {
        let _ = (app, version, on_status);
        Err("In-app installs aren't available on this platform".to_string())
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn install_macos_update(
    version: &semver::Version,
    on_status: &tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    // Stays set after a successful install, until the restart.
    static INSTALLING: AtomicBool = AtomicBool::new(false);
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Err("An update is already running.".into());
    }
    let result = macos_update::running_bundle().and_then(|bundle| {
        let staging = macos_update::staging_dir(&bundle)?;
        let dmg = staging.join(MACOS_RELEASE_DMG);
        let result = download_release_asset(version, MACOS_RELEASE_DMG, &dmg).and_then(|()| {
            let _ = on_status.send(json!({ "state": "installing", "message": "" }));
            macos_update::install_dmg(&bundle, &dmg, &staging, &version.to_string())
        });
        let _ = fs::remove_dir_all(&staging);
        result
    });
    if result.is_err() {
        INSTALLING.store(false, Ordering::SeqCst);
    }
    result
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn download_release_asset(
    version: &semver::Version,
    name: &str,
    path: &Path,
) -> Result<(), String> {
    let url =
        format!("https://github.com/jonahclarsen/Balance/releases/download/v{version}/{name}");
    let mut response = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15 * 60))
        .user_agent("Balance updater")
        .build()
        .map_err(|error| error.to_string())?
        .get(url)
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .map_err(|error| format!("Could not download the update: {error}"))?;
    let mut file = fs::File::create(path).map_err(|error| error.to_string())?;
    response
        .copy_to(&mut file)
        .map_err(|error| format!("Could not download the update: {error}"))?;
    Ok(())
}

/// Android's last background relay pass, or nothing before the first one.
#[tauri::command(async)]
fn background_sync_status(
    app: tauri::AppHandle,
) -> Result<Option<background_sync_status::BackgroundSyncStatus>, String> {
    let database_path = app_database_path(&app)?;
    Ok(database_path
        .parent()
        .and_then(background_sync_status::read))
}

#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<Option<AvailableUpdate>, String> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }

    let current_version = app.package_info().version.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(10))
            .user_agent(format!("Balance/{current_version}"))
            .build()
            .map_err(|error| error.to_string())?;
        let release = client
            .get(GITHUB_LATEST_RELEASE_API)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .send()
            .and_then(reqwest::blocking::Response::error_for_status)
            .map_err(|error| format!("Could not check GitHub Releases: {error}"))?
            .json::<GitHubRelease>()
            .map_err(|error| format!("Could not read GitHub's latest release: {error}"))?;

        available_update(&current_version, release)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_export_settings(app: tauri::AppHandle) -> Result<ExportSettings, String> {
    run_database_task(move || {
        let startup = take_startup_database_connection(&app, StartupDatabaseRead::ExportSettings)?;
        let result = export_settings(&app, &startup.connection);
        if result.is_ok() {
            finish_startup_database_read(startup, StartupDatabaseRead::ExportSettings, None);
        }
        result
    })
    .await
}

#[tauri::command]
async fn set_export_directory(
    app: tauri::AppHandle,
    directory: String,
) -> Result<ExportSettings, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        let directory = validate_export_directory(&directory)?;
        set_metadata(
            &connection,
            EXPORT_DIRECTORY,
            directory.to_string_lossy().as_ref(),
        )?;
        export_settings(&app, &connection)
    })
    .await
}

#[tauri::command]
async fn reset_export_directory(app: tauri::AppHandle) -> Result<ExportSettings, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        delete_metadata(&connection, EXPORT_DIRECTORY)?;
        export_settings(&app, &connection)
    })
    .await
}

#[tauri::command]
async fn reveal_path_in_file_manager(path: String) -> Result<(), String> {
    run_database_task(move || reveal_path(PathBuf::from(path))).await
}

// Async: on Android a synchronous command holds the WebView's JavaScript
// thread, and the opener waits on Android's UI thread.
#[tauri::command(async)]
fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url = validate_external_url(&url)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

async fn run_database_task<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let _diagnostic = freeze_diagnostics::Span::new(freeze_diagnostics::Operation::Database);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = database_access_guard(freeze_diagnostics::DatabaseUser::App)?;
        task()
    })
    .await
    .map_err(|error| error.to_string())?
}

struct RelayDatabaseGate {
    guard: Option<DatabaseAccess>,
    user: freeze_diagnostics::DatabaseUser,
}

impl RelayDatabaseGate {
    fn acquire(user: freeze_diagnostics::DatabaseUser) -> Result<Self, String> {
        Ok(Self {
            guard: Some(database_access_guard(user)?),
            user,
        })
    }
}

impl sync::relay_client::NetworkDatabaseGate for RelayDatabaseGate {
    fn without_database_lock<T>(
        &mut self,
        task: impl FnOnce() -> sync::Result<T>,
    ) -> sync::Result<T> {
        drop(self.guard.take());
        let result = task();
        self.guard = Some(database_access_guard(self.user).map_err(sync::Error::Codec)?);
        result
    }
}

/// Relay HTTP can spend its entire timeout waiting for an offline network.
/// Keep one database connection for the pass, but cooperatively release the
/// process mutex around transport-only work so saves and undo/redo stay local.
async fn run_foreground_relay_task<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut RelayDatabaseGate) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let mut gate = RelayDatabaseGate::acquire(freeze_diagnostics::DatabaseUser::Relay)?;
        task(&mut gate)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Android can start an overdue WorkManager relay pass before its activity.
/// SQLite permits the launch path's read-only connection while another worker
/// owns the process mutex. Let only the two startup-gating reads bypass a busy
/// mutex so overlapping database work cannot strand the loading screen.
async fn run_startup_database_task<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        // Recovery status and state hydration begin from separate frontend
        // entry points. They may bypass a background relay owner on Android,
        // but must still remain ordered relative to each other so they can
        // safely hand off the cached startup connection.
        let _startup_guard = STARTUP_DATABASE_ACCESS_LOCK
            .lock()
            .map_err(|_| "Startup database access lock is poisoned".to_string())?;
        #[cfg(target_os = "android")]
        let _guard = optional_database_access_guard(&DATABASE_ACCESS_LOCK)?;
        #[cfg(not(target_os = "android"))]
        let _guard = Some(database_access_guard(
            freeze_diagnostics::DatabaseUser::App,
        )?);
        task()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(any(test, target_os = "android"))]
fn optional_database_access_guard(lock: &Mutex<()>) -> Result<Option<MutexGuard<'_, ()>>, String> {
    match lock.try_lock() {
        Ok(guard) => Ok(Some(guard)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Poisoned(_)) => Err("Database access lock is poisoned".to_string()),
    }
}

/// Holds the process database lock. Long waits for it and long holds of it
/// go to the freeze report, naming who waited and who held it.
struct DatabaseAccess {
    _guard: MutexGuard<'static, ()>,
    user: freeze_diagnostics::DatabaseUser,
    acquired: Instant,
}

impl Drop for DatabaseAccess {
    fn drop(&mut self) {
        // Runs before the guard field drops, while this user still holds the lock.
        freeze_diagnostics::database_released(self.user, self.acquired.elapsed());
    }
}

fn database_access_guard(user: freeze_diagnostics::DatabaseUser) -> Result<DatabaseAccess, String> {
    let started = Instant::now();
    let holder = freeze_diagnostics::database_holder();
    let guard = DATABASE_ACCESS_LOCK
        .lock()
        .map_err(|_| "Database access lock is poisoned".to_string())?;
    freeze_diagnostics::database_acquired(user, holder, started.elapsed());
    Ok(DatabaseAccess {
        _guard: guard,
        user,
        acquired: Instant::now(),
    })
}

fn apply_raw_database_key(connection: &Connection, recovery_key: &str) -> Result<(), String> {
    let parsed = database_keys::RecoveryKey::parse(recovery_key)?;
    let raw_key = parsed.raw_sqlcipher_key()?;
    connection
        .pragma_update(None, "key", raw_key.as_str())
        .map_err(|error| error.to_string())
}

fn copy_database_snapshot(
    source: &Connection,
    destination_path: &Path,
    recovery_key: &str,
) -> Result<(), String> {
    if destination_path.exists() {
        fs::remove_file(destination_path).map_err(|error| {
            format!(
                "Could not remove stale compaction file {}: {error}",
                destination_path.display()
            )
        })?;
    }

    let mut destination = Connection::open(destination_path).map_err(|error| error.to_string())?;
    apply_raw_database_key(&destination, recovery_key)?;
    list_storage::register(&destination)?;
    destination
        .query_row("pragma cipher_version", [], |row| row.get::<_, String>(0))
        .map_err(|error| format!("SQLCipher is not available for compaction: {error}"))?;

    let backup = Backup::new(source, &mut destination).map_err(|error| error.to_string())?;
    backup
        .run_to_completion(256, Duration::from_millis(10), None)
        .map_err(|error| error.to_string())?;
    drop(backup);
    set_metadata(
        &destination,
        DATABASE_KEY_FORMAT,
        database_keys::RAW_KEY_FORMAT,
    )?;
    drop(destination);
    Ok(())
}

fn hash_database_field(hasher: &mut Sha256, bytes: &[u8]) {
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(bytes);
}

fn quoted_sql_identifier(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}

/// Hash every schema object and every value in every application table. The
/// physical SQLCipher pages necessarily change when the key changes, so this
/// logical digest is the integrity boundary used to prove a rotated copy still
/// contains all metadata, sync state, undo history, and user data.
fn database_logical_digest(connection: &Connection) -> Result<[u8; 32], String> {
    let schema = connection
        .prepare(
            "select type, name, tbl_name, coalesce(sql, '')
             from sqlite_schema
             where name not like 'sqlite_%'
             order by type, name, tbl_name, sql",
        )
        .and_then(|mut statement| {
            statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(|error| error.to_string())?;

    let mut hasher = Sha256::new();
    for (object_type, name, table_name, sql) in &schema {
        hash_database_field(&mut hasher, object_type.as_bytes());
        hash_database_field(&mut hasher, name.as_bytes());
        hash_database_field(&mut hasher, table_name.as_bytes());
        hash_database_field(&mut hasher, sql.as_bytes());
    }

    for (_, table_name, _, _) in schema.iter().filter(|row| row.0 == "table") {
        let columns = connection
            .prepare("select name from pragma_table_info(?1) order by cid")
            .and_then(|mut statement| {
                statement
                    .query_map(params![table_name], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()
            })
            .map_err(|error| error.to_string())?;
        if columns.is_empty() {
            continue;
        }

        hash_database_field(&mut hasher, table_name.as_bytes());
        for column in &columns {
            hash_database_field(&mut hasher, column.as_bytes());
        }
        let order_by = columns
            .iter()
            .map(|column| quoted_sql_identifier(column))
            .collect::<Vec<_>>()
            .join(", ");
        let query = format!(
            "select * from {} order by {order_by}",
            quoted_sql_identifier(table_name)
        );
        let mut statement = connection
            .prepare(&query)
            .map_err(|error| error.to_string())?;
        let column_count = statement.column_count();
        let mut rows = statement.query([]).map_err(|error| error.to_string())?;
        while let Some(row) = rows.next().map_err(|error| error.to_string())? {
            hasher.update([0xff]);
            for index in 0..column_count {
                use rusqlite::types::ValueRef;
                match row.get_ref(index).map_err(|error| error.to_string())? {
                    ValueRef::Null => hasher.update([0]),
                    ValueRef::Integer(value) => {
                        hasher.update([1]);
                        hasher.update(value.to_le_bytes());
                    }
                    ValueRef::Real(value) => {
                        hasher.update([2]);
                        hasher.update(value.to_bits().to_le_bytes());
                    }
                    ValueRef::Text(value) => {
                        hasher.update([3]);
                        hash_database_field(&mut hasher, value);
                    }
                    ValueRef::Blob(value) => {
                        hasher.update([4]);
                        hash_database_field(&mut hasher, value);
                    }
                }
            }
        }
    }

    Ok(hasher.finalize().into())
}

fn database_key_matches(database_path: &Path, recovery_key: &str) -> bool {
    database_path.exists() && open_database_at(database_path, recovery_key).is_ok()
}

fn key_rotation_paths(database_path: &Path) -> Result<(PathBuf, PathBuf), String> {
    let parent = database_path
        .parent()
        .ok_or_else(|| "Could not resolve database directory".to_string())?;
    Ok((
        parent.join(".balance-key-rotation.sqlite3"),
        parent.join(".balance-key-rotation-original.sqlite3"),
    ))
}

fn sync_file(path: &Path) -> Result<(), String> {
    fs::OpenOptions::new()
        .read(true)
        .open(path)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("Could not make {} durable: {error}", path.display()))
}

#[cfg(unix)]
fn sync_parent_directory(path: &Path) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Could not resolve database directory".to_string())?;
    fs::File::open(parent)
        .and_then(|directory| directory.sync_all())
        .map_err(|error| format!("Could not make {} durable: {error}", parent.display()))
}

#[cfg(not(unix))]
fn sync_parent_directory(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
fn install_rotated_database(working_path: &Path, database_path: &Path) -> Result<(), String> {
    // POSIX rename replaces the destination atomically, so there is never a
    // moment when the live database path is absent.
    fs::rename(working_path, database_path)
        .map_err(|error| format!("Could not install rotated database: {error}"))?;
    sync_parent_directory(database_path)
}

#[cfg(not(unix))]
fn install_rotated_database(working_path: &Path, database_path: &Path) -> Result<(), String> {
    fs::remove_file(database_path)
        .map_err(|error| format!("Could not stage database for key rotation: {error}"))?;
    fs::rename(working_path, database_path)
        .map_err(|error| format!("Could not install rotated database: {error}"))?;
    sync_parent_directory(database_path)
}

fn restore_database_after_failed_rotation(
    rollback_path: &Path,
    database_path: &Path,
) -> Result<(), String> {
    #[cfg(not(unix))]
    if database_path.exists() {
        fs::remove_file(database_path)
            .map_err(|error| format!("Could not remove rejected rotated database: {error}"))?;
    }
    fs::rename(rollback_path, database_path)
        .map_err(|error| format!("Could not restore the original encrypted database: {error}"))?;
    sync_parent_directory(database_path)
}

trait RecoveryKeyRotationStore {
    fn stage(&mut self, old_key: &str, new_key: &str, archive_account: &str) -> Result<(), String>;
    fn commit(&mut self, new_key: &str) -> Result<(), String>;
    fn finish(&mut self) -> Result<(), String>;
    fn abort(&mut self, old_key: &str, archive_account: &str) -> Result<(), String>;
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KeyRotationCheckpoint {
    CandidateCopied,
    CredentialsStaged,
    DatabaseInstalled,
}

fn rotate_database_key_at(
    database_path: &Path,
    old_key: &str,
    new_key: &str,
    archive_account: &str,
    key_store: &mut impl RecoveryKeyRotationStore,
) -> Result<(), String> {
    rotate_database_key_at_with_checkpoint(
        database_path,
        old_key,
        new_key,
        archive_account,
        key_store,
        |_, _| Ok(()),
    )
}

fn rotate_database_key_at_with_checkpoint(
    database_path: &Path,
    old_key: &str,
    new_key: &str,
    archive_account: &str,
    key_store: &mut impl RecoveryKeyRotationStore,
    mut checkpoint: impl FnMut(KeyRotationCheckpoint, &Path) -> Result<(), String>,
) -> Result<(), String> {
    if old_key == new_key {
        return Err("The replacement database key must be different.".to_string());
    }
    let (working_path, rollback_path) = key_rotation_paths(database_path)?;
    if working_path.exists() || rollback_path.exists() {
        return Err(
            "An interrupted database-key rotation must be recovered before starting another."
                .to_string(),
        );
    }

    let mut staged = false;
    let mut installed = false;
    let result = (|| {
        let source = open_database_at(database_path, old_key)?;
        copy_database_snapshot(&source, &working_path, new_key)?;
        checkpoint(KeyRotationCheckpoint::CandidateCopied, &working_path)?;

        source
            .execute_batch("begin immediate")
            .map_err(|error| format!("Could not lock database for key rotation: {error}"))?;
        let expected_state = read_app_state_from_database(&source)?
            .ok_or_else(|| "Database contains no app state to rotate".to_string())?;
        let expected_digest = database_logical_digest(&source)?;

        let candidate = open_database_at(&working_path, new_key)?;
        verify_database_state(&candidate, &expected_state)?;
        if database_logical_digest(&candidate)? != expected_digest {
            return Err("Rotated database copy changed stored data or schema.".to_string());
        }
        set_metadata(&candidate, RECOVERY_KEY_CONFIRMED, "false")?;
        let installed_digest = database_logical_digest(&candidate)?;
        drop(candidate);
        sync_file(&working_path)?;

        source
            .execute_batch("rollback")
            .map_err(|error| format!("Could not release database rotation lock: {error}"))?;
        drop(source);

        key_store.stage(old_key, new_key, archive_account)?;
        staged = true;
        checkpoint(KeyRotationCheckpoint::CredentialsStaged, &working_path)?;

        fs::copy(database_path, &rollback_path).map_err(|error| {
            format!("Could not preserve the original encrypted database for rollback: {error}")
        })?;
        sync_file(&rollback_path)?;
        install_rotated_database(&working_path, database_path)?;
        installed = true;
        checkpoint(KeyRotationCheckpoint::DatabaseInstalled, database_path)?;

        let installed_connection = open_database_at(database_path, new_key)?;
        verify_database_state(&installed_connection, &expected_state)?;
        if database_logical_digest(&installed_connection)? != installed_digest {
            return Err("Installed rotated database changed stored data or schema.".to_string());
        }
        drop(installed_connection);
        if database_key_matches(database_path, old_key) {
            return Err("The previous key still unlocks the rotated database.".to_string());
        }

        key_store.commit(new_key)?;
        if let Err(error) = key_store.finish() {
            eprintln!(
                "Rotated key is active, but its pending credential could not be removed: {error}"
            );
        }
        if rollback_path.exists() {
            fs::remove_file(&rollback_path).map_err(|error| {
                format!("Database key rotated, but rollback cleanup failed: {error}")
            })?;
        }
        Ok(())
    })();

    if let Err(error) = result {
        if installed && rollback_path.exists() {
            if let Err(restore_error) =
                restore_database_after_failed_rotation(&rollback_path, database_path)
            {
                return Err(format!(
                    "{error} The original database remains at {} because automatic restoration failed: {restore_error}",
                    rollback_path.display()
                ));
            }
        }
        if staged {
            if let Err(key_error) = key_store.abort(old_key, archive_account) {
                return Err(format!(
                    "{error} The original database was restored, but credential rollback failed: {key_error}"
                ));
            }
        }
        if working_path.exists() {
            let _ = fs::remove_file(&working_path);
        }
        if rollback_path.exists() {
            let _ = fs::remove_file(&rollback_path);
        }
        return Err(error);
    }

    Ok(())
}

// Housekeeping after a write never changes what the UI shows, yet it costs far
// more than the write itself: notification re-verification, checkpoint and
// backup checks, and the encrypted widget snapshot. Edits are acknowledged
// optimistically so nobody notices, but undo and redo wait for their reply, so
// the housekeeping ran in the middle of every Cmd+Z. Answer first and run it
// in a following database task. Writes that arrive while one task is queued
// share it; a write during the run queues another.
static MEANINGFUL_DATABASE_HOUSEKEEPING_QUEUED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn schedule_meaningful_database_housekeeping(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    if MEANINGFUL_DATABASE_HOUSEKEEPING_QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = run_database_task(move || {
            MEANINGFUL_DATABASE_HOUSEKEEPING_QUEUED.store(false, Ordering::Release);
            let database_path = app_database_path(&app)?;
            let recovery_key = database_recovery_key(&database_path)?;
            let connection = open_database_at(&database_path, &recovery_key)?;
            finish_meaningful_database_write(&connection, &database_path, &recovery_key);
            Ok(())
        })
        .await;
        if let Err(error) = result {
            log::warn!("Deferred database housekeeping did not run: {error}");
        }
    });
}

fn finish_meaningful_database_write(
    connection: &Connection,
    database_path: &Path,
    recovery_key: &str,
) {
    if let Err(error) = task_notifications::publish(connection) {
        log::warn!("Could not update task notifications: {error}");
    }
    if metadata_value(connection, SYNC_LOG_DIRTY_SINCE_MS)
        .ok()
        .flatten()
        .is_none()
    {
        let _ = set_metadata(
            connection,
            SYNC_LOG_DIRTY_SINCE_MS,
            &current_timestamp_ms().to_string(),
        );
    }
    // The state change is already durable. Housekeeping is retried on the next
    // write or foreground sync and must not cause the UI to replay the change.
    let _ = maybe_checkpoint_operation_log(connection);
    if let Err(error) = create_daily_database_backup_if_due(
        connection,
        database_path,
        recovery_key,
        current_timestamp_ms(),
    ) {
        eprintln!("Daily database backup failed; it will be retried: {error}");
    }
    #[cfg(target_os = "macos")]
    if let Err(error) = macos_widget::publish_snapshot(connection) {
        eprintln!("Could not refresh the macOS widget: {error}");
    }
}

fn create_daily_database_backup_if_due(
    source: &Connection,
    database_path: &Path,
    recovery_key: &str,
    now_ms: i64,
) -> Result<Option<PathBuf>, String> {
    const DAY_MS: i64 = 24 * 60 * 60 * 1_000;
    let day = now_ms.div_euclid(DAY_MS);
    let day_string = day.to_string();
    if metadata_value(source, DATABASE_DAILY_BACKUP_LAST_DAY)?.as_deref()
        == Some(day_string.as_str())
    {
        if let Some(path) = metadata_value(source, DATABASE_DAILY_BACKUP_LATEST)? {
            let path = PathBuf::from(path);
            if path.exists() {
                return Ok(Some(path));
            }
        }
    }

    let expected_state = read_app_state_from_database(source)?;
    if expected_state.is_none() {
        return Ok(None);
    }
    let expected_state = expected_state.expect("checked above");
    let expected_operation_count: i64 = source
        .query_row("select count(*) from operations", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    let expected_history_count: i64 = source
        .query_row("select count(*) from history_entries", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    let backup_dir = database_path
        .parent()
        .ok_or_else(|| "Could not resolve database directory".to_string())?
        .join("backups");
    fs::create_dir_all(&backup_dir).map_err(|error| error.to_string())?;
    let final_path = backup_dir.join(format!("balance-daily-{day}-{now_ms}.sqlite3"));
    let temporary_path = backup_dir.join(format!(".balance-daily-{day}-{now_ms}.tmp.sqlite3"));

    let result = (|| {
        copy_database_snapshot(source, &temporary_path, recovery_key)?;
        let backup = open_database_at(&temporary_path, recovery_key)?;
        verify_database_state(&backup, &expected_state)?;
        let operation_count: i64 = backup
            .query_row("select count(*) from operations", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        let history_count: i64 = backup
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        if operation_count != expected_operation_count || history_count != expected_history_count {
            return Err("Daily backup changed operation or recovery history".to_string());
        }
        drop(backup);
        fs::rename(&temporary_path, &final_path).map_err(|error| error.to_string())?;
        set_metadata(source, DATABASE_DAILY_BACKUP_LAST_DAY, &day_string)?;
        set_metadata(
            source,
            DATABASE_DAILY_BACKUP_LATEST,
            &final_path.display().to_string(),
        )?;
        // Keep the old diagnostics field useful while backups transition away
        // from physical compaction.
        set_metadata(
            source,
            DATABASE_MAINTENANCE_LATEST_BACKUP,
            &final_path.display().to_string(),
        )?;

        let mut daily_paths = fs::read_dir(&backup_dir)
            .map_err(|error| error.to_string())?
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| {
                        name.starts_with("balance-daily-") && name.ends_with(".sqlite3")
                    })
            })
            .collect::<Vec<_>>();
        daily_paths.sort();
        let remove_count = daily_paths
            .len()
            .saturating_sub(DATABASE_DAILY_BACKUP_RETENTION);
        for path in daily_paths.into_iter().take(remove_count) {
            if path != final_path {
                fs::remove_file(path).map_err(|error| error.to_string())?;
            }
        }
        Ok(Some(final_path.clone()))
    })();
    if result.is_err() && temporary_path.exists() {
        let _ = fs::remove_file(&temporary_path);
    }
    result
}

fn verify_database_state(connection: &Connection, expected_state: &Value) -> Result<(), String> {
    let integrity_rows = connection
        .prepare("pragma integrity_check")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(|error| error.to_string())?;
    if integrity_rows.as_slice() != ["ok"] {
        return Err(format!(
            "Database failed integrity check: {}",
            integrity_rows.join("; ")
        ));
    }

    let actual_state = read_app_state_from_database(connection)?
        .ok_or_else(|| "Compacted database contains no app state".to_string())?;
    if actual_state != *expected_state {
        return Err("Database state differs from the expected state".to_string());
    }
    Ok(())
}

fn database_checkpoint_coordinator(connection: &Connection) -> Result<bool, String> {
    if !sync::is_sync_enabled(connection).map_err(sync::Error::into_string)? {
        return Ok(true);
    }

    if let Some(value) = metadata_value(connection, SYNC_COMPACTION_COORDINATOR)? {
        return match value.as_str() {
            "true" => Ok(true),
            "false" => Ok(false),
            _ => Err("Invalid sync compaction coordinator metadata".to_string()),
        };
    }

    // Older synced databases predate the explicit role flag. The device that
    // authored the existing full-state baseline is the original sync primary;
    // joining devices retain their own device_id, so this inference is local
    // and deterministic. Persist it before any future checkpoint replaces the
    // baseline author.
    let local_device_id = metadata_value(connection, "device_id")?.unwrap_or_default();
    let baseline_device_id = connection
        .query_row(
            "select device_id
             from operations
             where type = 'replace_full_state'
             order by timestamp, device_id, sequence, id
             limit 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let coordinator = baseline_device_id.as_deref() == Some(local_device_id.as_str());
    set_metadata(
        connection,
        SYNC_COMPACTION_COORDINATOR,
        if coordinator { "true" } else { "false" },
    )?;
    Ok(coordinator)
}

fn database_maintenance_status_from_database(
    connection: &Connection,
    now_ms: i64,
) -> Result<DatabaseMaintenanceStatus, String> {
    let last_completed_at = metadata_value(connection, DATABASE_MAINTENANCE_LAST_AT)?;
    let page_count = pragma_u64(connection, "page_count")?;
    let freelist_count = pragma_u64(connection, "freelist_count")?;
    let page_size = pragma_u64(connection, "page_size")?;
    let database_bytes = page_count.saturating_mul(page_size);
    let reclaimable_bytes = freelist_count.saturating_mul(page_size);
    let reclaimable_percent = if page_count == 0 {
        0
    } else {
        freelist_count.saturating_mul(100) / page_count
    };
    let due = reclaimable_bytes >= DATABASE_RECLAIM_MIN_BYTES
        && reclaimable_percent >= DATABASE_RECLAIM_MIN_PERCENT;
    let (operation_count, operation_bytes) = operation_log_stats(connection)?;
    let dirty_since = metadata_value(connection, SYNC_LOG_DIRTY_SINCE_MS)?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(now_ms);
    let checkpoint_recommended = database_checkpoint_coordinator(connection)?
        && (operation_count >= SYNC_CHECKPOINT_OPERATION_LIMIT
            || operation_bytes >= SYNC_CHECKPOINT_PAYLOAD_BYTES
            || (operation_count > 0
                && now_ms.saturating_sub(dirty_since) >= SYNC_CHECKPOINT_MAX_AGE_MS));

    Ok(DatabaseMaintenanceStatus {
        due,
        last_completed_at,
        checkpoint_coordinator: database_checkpoint_coordinator(connection)?,
        database_bytes,
        reclaimable_bytes,
        reclaimable_percent,
        operation_count,
        operation_bytes,
        checkpoint_recommended,
    })
}

fn pragma_u64(connection: &Connection, pragma: &str) -> Result<u64, String> {
    let value: rusqlite::types::Value = connection
        .query_row(&format!("pragma {pragma}"), [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    match value {
        rusqlite::types::Value::Integer(value) => {
            u64::try_from(value).map_err(|error| error.to_string())
        }
        rusqlite::types::Value::Real(value) if value >= 0.0 => Ok(value as u64),
        rusqlite::types::Value::Text(value) => {
            value.parse::<u64>().map_err(|error| error.to_string())
        }
        other => Err(format!("Unexpected value for pragma {pragma}: {other:?}")),
    }
}

fn managed_database_backup_path(database_path: &Path, candidate: &str) -> Option<PathBuf> {
    let backup_path = PathBuf::from(candidate);
    let expected_parent = database_path.parent()?.join("backups");
    let filename = backup_path.file_name()?.to_str()?;
    (backup_path.parent() == Some(expected_parent.as_path())
        && (filename.starts_with("balance-pre-compact-")
            || filename.starts_with("balance-post-compact-")
            || filename.starts_with("balance-daily-"))
        && filename.ends_with(".sqlite3"))
    .then_some(backup_path)
}

fn complete_database_maintenance_startup_at(
    connection: &Connection,
    database_path: &Path,
) -> Result<(), String> {
    let previous = metadata_value(connection, DATABASE_MAINTENANCE_PREVIOUS_BACKUP)?;
    let latest = metadata_value(connection, DATABASE_MAINTENANCE_LATEST_BACKUP)?;
    if let Some(previous) = previous {
        let previous_path = managed_database_backup_path(database_path, &previous)
            .ok_or_else(|| "Refusing to remove an invalid database backup path".to_string())?;
        let latest_path = latest
            .as_deref()
            .map(|path| {
                managed_database_backup_path(database_path, path).ok_or_else(|| {
                    "Refusing to trust an invalid latest database backup path".to_string()
                })
            })
            .transpose()?;

        if latest.as_deref() != Some(previous.as_str())
            && latest_path.as_ref().is_some_and(|path| path.exists())
        {
            if previous_path.exists() {
                fs::remove_file(&previous_path).map_err(|error| {
                    format!(
                        "Could not remove superseded database backup {}: {error}",
                        previous_path.display()
                    )
                })?;
            }
        } else if previous_path.exists() {
            // If the newest backup was manually removed or never landed, retain
            // and promote the older known-good backup instead of deleting the
            // last recovery copy.
            set_metadata(connection, DATABASE_MAINTENANCE_LATEST_BACKUP, &previous)?;
        } else if let Some(path) = latest_path.filter(|path| path.exists()) {
            set_metadata(
                connection,
                DATABASE_MAINTENANCE_LATEST_BACKUP,
                &path.display().to_string(),
            )?;
        } else {
            delete_metadata(connection, DATABASE_MAINTENANCE_LATEST_BACKUP)?;
        }
        delete_metadata(connection, DATABASE_MAINTENANCE_PREVIOUS_BACKUP)?;
    }
    Ok(())
}

fn compaction_paths(database_path: &Path) -> Result<(PathBuf, PathBuf), String> {
    let parent = database_path
        .parent()
        .ok_or_else(|| "Could not resolve database directory".to_string())?;
    let mut random = [0_u8; 4];
    OsRng.fill_bytes(&mut random);
    let nonce = format!(
        "{}-{}-{}",
        std::process::id(),
        current_timestamp_ms(),
        random
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    );
    let working_path = parent.join(format!(".balance-compacting-{nonce}.sqlite3"));
    let rollback_path = parent.join(format!(".balance-original-{nonce}.sqlite3"));
    Ok((working_path, rollback_path))
}

#[cfg(test)]
fn compact_database_at(
    database_path: &Path,
    recovery_key: &str,
) -> Result<DatabaseCompactionResult, String> {
    maintain_database_at(database_path, recovery_key)
}

#[cfg(test)]
fn vacuum_database_at(
    database_path: &Path,
    recovery_key: &str,
) -> Result<DatabaseCompactionResult, String> {
    maintain_database_at(database_path, recovery_key)
}

fn maintain_database_at(
    database_path: &Path,
    recovery_key: &str,
) -> Result<DatabaseCompactionResult, String> {
    let before_bytes = fs::metadata(database_path)
        .map_err(|error| error.to_string())?
        .len();
    let (working_path, rollback_path) = compaction_paths(database_path)?;

    let result = (|| {
        let source = open_database_at(database_path, recovery_key)?;
        let expected_operation_count: i64 = source
            .query_row("select count(*) from operations", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        let expected_history_count: i64 = source
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;

        copy_database_snapshot(&source, &working_path, recovery_key)?;
        source
            .execute_batch("begin immediate")
            .map_err(|error| format!("Could not lock database for compaction: {error}"))?;
        let expected_state = read_app_state_from_database(&source)?
            .ok_or_else(|| "Database contains no app state to compact".to_string())?;

        let working = open_database_at(&working_path, recovery_key)?;
        let copied_state = read_app_state_from_database(&working)?
            .ok_or_else(|| "Compaction copy contains no app state".to_string())?;
        if copied_state != expected_state {
            return Err(
                "Database changed while its compaction copy was being made; try again".to_string(),
            );
        }
        drop(working);

        let compacted = open_database_at(&working_path, recovery_key)?;
        set_metadata(
            &compacted,
            DATABASE_MAINTENANCE_LAST_AT,
            &current_timestamp(),
        )?;
        compacted
            .execute_batch("vacuum")
            .map_err(|error| format!("Could not vacuum compacted database: {error}"))?;
        verify_database_state(&compacted, &expected_state)?;
        let operation_count: i64 = compacted
            .query_row("select count(*) from operations", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        let history_count: i64 = compacted
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        if operation_count != expected_operation_count || history_count != expected_history_count {
            return Err(format!(
                "Vacuumed database changed logical history: {operation_count} operations, {history_count} history entries"
            ));
        }
        drop(compacted);

        // Re-read while the source write lock is still held. This catches any
        // accidental source-state drift before replacing the live file.
        let locked_state = read_app_state_from_database(&source)?
            .ok_or_else(|| "Live database lost its app state during compaction".to_string())?;
        if locked_state != expected_state {
            return Err("Live database changed during compaction".to_string());
        }
        source
            .execute_batch("rollback")
            .map_err(|error| format!("Could not release compaction lock: {error}"))?;
        drop(source);

        fs::rename(database_path, &rollback_path).map_err(|error| {
            format!(
                "Could not stage original database for rollback at {}: {error}",
                rollback_path.display()
            )
        })?;
        if let Err(error) = fs::rename(&working_path, database_path) {
            let restore = fs::rename(&rollback_path, database_path);
            return Err(match restore {
                Ok(()) => format!(
                    "Could not install compacted database; original was restored: {error}"
                ),
                Err(restore_error) => format!(
                    "Could not install compacted database ({error}) or restore original ({restore_error}). Original remains at {}",
                    rollback_path.display()
                ),
            });
        }

        let installed_check = (|| {
            let installed = open_database_at(database_path, recovery_key)?;
            verify_database_state(&installed, &expected_state)?;
            let operation_count: i64 = installed
                .query_row("select count(*) from operations", [], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            let history_count: i64 = installed
                .query_row("select count(*) from history_entries", [], |row| row.get(0))
                .map_err(|error| error.to_string())?;
            if operation_count != expected_operation_count
                || history_count != expected_history_count
            {
                return Err(format!(
                    "Installed database has unexpected log counts: {operation_count} operations, {history_count} history entries"
                ));
            }
            metadata_value(&installed, DATABASE_MAINTENANCE_LATEST_BACKUP)
        })();
        let latest_backup = match installed_check {
            Ok(path) => path,
            Err(error) => {
                let rejected_path = working_path.with_extension("rejected.sqlite3");
                fs::rename(database_path, &rejected_path).map_err(|reject_error| {
                format!(
                    "{error}; optimized database could not be set aside ({reject_error}). Original remains at {}",
                    rollback_path.display()
                )
            })?;
                fs::rename(&rollback_path, database_path).map_err(|restore_error| {
                    format!(
                        "{error}; original database could not be restored from {}: {restore_error}",
                        rollback_path.display()
                    )
                })?;
                return Err(format!("{error}; original database was restored"));
            }
        };
        let _ = fs::remove_file(&rollback_path);

        let after_bytes = fs::metadata(database_path)
            .map_err(|error| error.to_string())?
            .len();
        Ok(DatabaseCompactionResult {
            before_bytes,
            after_bytes,
            reclaimed_bytes: before_bytes.saturating_sub(after_bytes),
            operations_removed: 0,
            history_entries_removed: 0,
            backup_path: latest_backup,
            checkpoint_created: false,
        })
    })();

    if result.is_err() && working_path.exists() {
        let _ = fs::remove_file(&working_path);
    }
    result
}

/// The workspace snapshot the frontend loads, with its redo availability.
fn read_frontend_app_state(connection: &Connection) -> Result<Option<Value>, String> {
    read_app_state_from_database(connection)?
        .map(|mut value| {
            value["canRedo"] = latest_redoable_history_entry(connection)?.is_some().into();
            Ok(value)
        })
        .transpose()
}

fn read_app_state_from_database(connection: &Connection) -> Result<Option<Value>, String> {
    read_app_state_from_database_with_progress(connection, |_, _| {})
}

fn state_revision(connection: &Connection) -> Result<i64, String> {
    connection
        .query_row(
            "select value from state_revision where singleton = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())
}

fn with_revisions(
    connection: &Connection,
    result: Option<Value>,
    previous_revision: i64,
) -> Result<Option<String>, String> {
    result
        .map(|mut value| {
            value["previousRevision"] = previous_revision.into();
            value["revision"] = state_revision(connection)?.into();
            Ok(value.to_string())
        })
        .transpose()
}

/// A frontend that holds the snapshot at `previousRevision` also holds every
/// change up to `revision` when the only write in between was its own.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PersistResult {
    accepted: bool,
    previous_revision: i64,
    revision: i64,
}

fn read_app_state_from_database_with_progress(
    connection: &Connection,
    mut progress: impl FnMut(u8, &'static str),
) -> Result<Option<Value>, String> {
    progress(25, "Reading workspace settings");
    let device_id = match metadata_value(connection, "device_id")? {
        Some(value) => value,
        None => return Ok(None),
    };
    let local_sequence = metadata_value(connection, "local_sequence")?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0);
    let active_plan_date = metadata_value(connection, "active_plan_date")?.unwrap_or_default();
    let preferences = read_replicated_preferences(connection)?;

    progress(45, "Loading lists, metrics, and notes");
    let lists_metrics_data = read_lists_metrics_data(connection)?;

    progress(60, "Loading templates");
    let templates = read_templates(connection)?;

    progress(75, "Loading plans");
    let plans = read_plans(connection)?;

    progress(90, "Preparing workspace");

    Ok(Some(json!({
        "schemaVersion": 1,
        "deviceId": device_id,
        "localSequence": local_sequence,
        "historyRevision": 0,
        "activePlanDate": active_plan_date,
        "preferences": preferences,
        "templates": templates,
        "plans": plans,
        "listTemplates": lists_metrics_data["listTemplates"].clone(),
        "lists": lists_metrics_data["lists"].clone(),
        "metrics": lists_metrics_data["metrics"].clone(),
        "metricEntries": lists_metrics_data["metricEntries"].clone(),
        "notes": lists_metrics_data["notes"].clone(),
        "images": read_entity_collection(connection, "images")?,
        "uneditedPlanItems": read_entity_collection(connection, "uneditedPlanItems")?,
        "todayTaskCollapses": read_entity_collection(connection, "todayTaskCollapses")?,
        "templateQuestions": read_entity_collection(connection, "templateQuestions")?,
        "templateItemConditions": read_entity_collection(connection, "templateItemConditions")?,
        "noteResurfacing": read_entity_collection(connection, "noteResurfacing")?,
        "templateListExpansions": read_entity_collection(connection, "templateListExpansions")?,
        "dayTemplateArchives": read_entity_collection(connection, "dayTemplateArchives")?,
        "taskNotifications": read_entity_collection(connection, "taskNotifications")?,
        "situateRules": read_entity_collection(connection, "situateRules")?,
        "projects": lists_metrics_data["projects"].clone(),
        "projectCheckIns": lists_metrics_data["projectCheckIns"].clone(),
        "projectSortLayouts": read_entity_collection(connection, "projectSortLayouts")?,
        "projectSorts": read_entity_collection(connection, "projectSorts")?,
        "projectHistoryNotes": read_entity_collection(connection, "projectHistoryNotes")?,
        "prioritySessions": read_entity_collection(connection, "prioritySessions")?,
        "dayGenerations": read_entity_collection(connection, "dayGenerations")?,
        "ideaBuckets": read_entity_collection(connection, "ideaBuckets")?,
        "voiceClips": read_entity_collection(connection, "voiceClips")?,
        "audio": read_entity_collection(connection, "audio")?,
        "operations": [],
    })))
}

fn recovery_key_status(
    connection: &Connection,
    database_path: &Path,
    recovery_key: Option<String>,
) -> Result<RecoveryKeyStatus, String> {
    let confirmed = metadata_value(&connection, RECOVERY_KEY_CONFIRMED)?.as_deref() == Some("true");
    let recovery_key = if confirmed { None } else { recovery_key };

    Ok(RecoveryKeyStatus {
        confirmed,
        recovery_key,
        database_path: database_path.display().to_string(),
    })
}

fn confirm_recovery_key_in_database(connection: &Connection) -> Result<(), String> {
    connection
        .execute(
            "
        insert into metadata (key, value)
        values (?1, 'true')
        on conflict(key) do update set value = excluded.value
      ",
            params![RECOVERY_KEY_CONFIRMED],
        )
        .map_err(|error| error.to_string())?;

    Ok(())
}

fn open_database(app: &tauri::AppHandle) -> Result<Connection, String> {
    let database_path = app_database_path(app)?;
    let parent = database_path
        .parent()
        .ok_or_else(|| "Could not resolve app data directory".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let recovery_key = database_recovery_key(&database_path)?;
    let connection = open_database_at(&database_path, &recovery_key)?;
    // Only cache a key after SQLCipher has proved that it opens the live DB.
    // This keeps Android recovery usable if a wrapped key is stale or corrupt.
    #[cfg(target_os = "android")]
    cache_android_recovery_key(recovery_key);
    Ok(connection)
}

fn take_startup_database_connection(
    app: &tauri::AppHandle,
    read: StartupDatabaseRead,
) -> Result<StartupDatabaseConnection, String> {
    let database_path = app_database_path(app)?;
    let mut cached = STARTUP_DATABASE_CONNECTION
        .lock()
        .map_err(|_| "Startup database connection is poisoned".to_string())?;
    if let Some(startup) = cached.take() {
        let already_read = match read {
            StartupDatabaseRead::RecoveryStatus => startup.recovery_status_read,
            StartupDatabaseRead::AppState => startup.app_state_read,
            StartupDatabaseRead::ExportSettings => startup.export_settings_read,
            StartupDatabaseRead::SyncSettings => startup.sync_settings_read,
            StartupDatabaseRead::RelaySync => startup.relay_sync_finished,
        };
        if startup.database_path == database_path && !already_read {
            return Ok(startup);
        }
        *cached = Some(startup);
    }
    drop(cached);

    let parent = database_path
        .parent()
        .ok_or_else(|| "Could not resolve app data directory".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let recovery_key = database_recovery_key(&database_path)?;
    let connection = open_database_at(&database_path, &recovery_key)?;
    // Cache only after SQLCipher has proved this key opens the live DB.
    #[cfg(target_os = "android")]
    cache_android_recovery_key(recovery_key.clone());
    Ok(StartupDatabaseConnection {
        database_path,
        recovery_key,
        connection,
        recovery_status_read: false,
        app_state_read: false,
        export_settings_read: false,
        sync_settings_read: false,
        relay_sync_required: None,
        relay_sync_finished: false,
    })
}

fn finish_startup_database_read(
    mut startup: StartupDatabaseConnection,
    read: StartupDatabaseRead,
    relay_sync_required: Option<bool>,
) {
    match read {
        StartupDatabaseRead::RecoveryStatus => startup.recovery_status_read = true,
        StartupDatabaseRead::AppState => startup.app_state_read = true,
        StartupDatabaseRead::ExportSettings => startup.export_settings_read = true,
        StartupDatabaseRead::SyncSettings => {
            startup.sync_settings_read = true;
            startup.relay_sync_required = relay_sync_required;
        }
        StartupDatabaseRead::RelaySync => startup.relay_sync_finished = true,
    }
    let relay_finished =
        matches!(startup.relay_sync_required, Some(false)) || startup.relay_sync_finished;
    if startup.recovery_status_read
        && startup.app_state_read
        && startup.export_settings_read
        && startup.sync_settings_read
        && relay_finished
    {
        return;
    }
    if let Ok(mut cached) = STARTUP_DATABASE_CONNECTION.lock() {
        *cached = Some(startup);
    }
}

fn open_database_at(database_path: &Path, recovery_key: &str) -> Result<Connection, String> {
    let connection = Connection::open(database_path).map_err(|error| error.to_string())?;
    apply_raw_database_key(&connection, recovery_key)?;
    connection
        .query_row("pragma cipher_version", [], |row| row.get::<_, String>(0))
        .map_err(|error| format!("SQLCipher is not available: {error}"))?;

    // PRAGMA key is lazy. This encrypted-page read must happen before schema
    // initialization so a wrong key can never turn an existing database into
    // an apparently empty workspace.
    connection
        .query_row("select count(*) from sqlite_schema", [], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(|error| {
            format!("The recovery key did not unlock the encrypted database: {error}")
        })?;
    initialize_database(&connection)?;
    set_metadata(
        &connection,
        DATABASE_KEY_FORMAT,
        database_keys::RAW_KEY_FORMAT,
    )?;
    Ok(connection)
}

/// Create the canonical schema for a new database and ensure current tables
/// exist. This intentionally contains no historical ALTER/backfill routines.
/// Future schema changes need a separately named, fail-closed migration plus a
/// documented fleet-readiness condition for deleting that migration again.
fn initialize_database(connection: &Connection) -> Result<(), String> {
    list_storage::register(connection)?;
    connection
        .execute_batch(
            "
        pragma foreign_keys = on;

        create table if not exists metadata (
          key text primary key,
          value text not null
        );

        create table if not exists templates (
          id text primary key,
          name text not null,
          created_at text not null,
          updated_at text not null,
          position integer not null
        );

        create table if not exists template_items (
          id text primary key,
          template_id text not null references templates(id) on delete cascade,
          parent_id text references template_items(id) on delete cascade,
          start_minutes integer,
          end_minutes integer,
          time_hidden integer,
          position integer not null
        );

        create table if not exists template_options (
          id text primary key,
          item_id text not null references template_items(id) on delete cascade,
          text text not null,
          html text not null,
          probability real not null,
          position integer not null
        );

        create table if not exists plans (
          id text primary key,
          date text not null unique,
          title text not null,
          daily_reminder text not null default 'This shouldn''t be aspirational',
          generated_from_template_id text,
          created_at text not null
        );

        create table if not exists plan_items (
          id text primary key,
          plan_id text not null references plans(id) on delete cascade,
          parent_id text references plan_items(id) on delete cascade,
          position integer not null,
          text text not null,
          html text not null,
          done integer not null,
          start_minutes integer,
          end_minutes integer,
          time_hidden integer
        );

        create table if not exists operations (
          id text primary key,
          device_id text not null,
          sequence integer not null,
          type text not null,
          timestamp text not null,
          payload_json text not null
        );

        create table if not exists history_entries (
          id text primary key,
          operation_id text not null unique,
          device_id text not null,
          sequence integer not null,
          undo_operation_json text not null,
          redo_operation_json text not null,
          undone integer not null default 0,
          created_at_ms integer not null,
          updated_at_ms integer not null
        );

        create table if not exists state_entities (
          collection text not null,
          entity_key text not null,
          position integer not null,
          value_json text not null,
          primary key (collection, entity_key)
        );

        create table if not exists sync_frontiers (
          device_id text primary key,
          sequence integer not null
        );

        create index if not exists idx_template_items_parent on template_items(template_id, parent_id, position);
        create index if not exists idx_template_options_item on template_options(item_id, position);
        create index if not exists idx_plan_items_parent on plan_items(plan_id, parent_id, position);
        -- Cascading deletes and regeneration archive traversal know only the
        -- parent ID. The plan-leading sibling index cannot serve those lookups.
        create index if not exists idx_plan_items_parent_id on plan_items(parent_id);
        create index if not exists idx_operations_sequence on operations(sequence);
        create index if not exists idx_operations_timestamp on operations(timestamp);
        create index if not exists idx_history_entries_undo on history_entries(undone, sequence, updated_at_ms);
        -- Undo asks whether Redo is available after every edit. Its ordering
        -- differs from Undo, and `undone != 0` cannot seek the Undo index.
        create index if not exists idx_history_entries_redo
          on history_entries(updated_at_ms desc, sequence desc, id desc)
          where undone != 0;
        create index if not exists idx_state_entities_order on state_entities(collection, position, entity_key);

        -- Every change to the workspace passes through the operation log, so
        -- this counter moves whenever another writer (sync, a background pass,
        -- a second window) changes what read_app_state would return.
        create table if not exists state_revision (
          singleton integer primary key check (singleton = 1),
          value integer not null
        );
        insert or ignore into state_revision (singleton, value) values (1, 0);
        create trigger if not exists state_revision_operation_insert after insert on operations
          begin update state_revision set value = value + 1; end;
        create trigger if not exists state_revision_operation_update after update on operations
          begin update state_revision set value = value + 1; end;
        create trigger if not exists state_revision_operation_delete after delete on operations
          begin update state_revision set value = value + 1; end;
      ",
        )
        .map_err(|error| error.to_string())?;

    list_storage::initialize(connection)?;
    migrate_siri_request_receipts(connection)?;

    sync::relay_client::ensure_relay_tables(connection).map_err(sync::Error::into_string)?;

    Ok(())
}

// Remove this upgrade once installations predating durable Siri receipts are
// retired. Only request IDs are retained; no spoken text enters metadata.
fn migrate_siri_request_receipts(connection: &Connection) -> Result<(), String> {
    if metadata_value(connection, "siri_receipts_migrated")?.is_some() {
        return Ok(());
    }
    connection
        .execute_batch(
            "
        insert or ignore into metadata (key, value)
        select 'siri_request:' || json_extract(payload_json, '$.requestId'), '1'
        from operations where type = 'add_plan_item_from_siri'
          and json_type(payload_json, '$.requestId') = 'text';
        insert or ignore into metadata (key, value) values ('siri_receipts_migrated', '1');
    ",
        )
        .map_err(|error| error.to_string())
}

fn metadata_value(connection: &Connection, key: &str) -> Result<Option<String>, String> {
    connection
        .query_row(
            "select value from metadata where key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn default_replicated_preferences() -> Value {
    json!({
        "themeId": "iridescent",
        "randomThemeId": "iridescent",
        "randomThemeDate": "",
        "randomThemeStartDate": "",
        "completionCelebrationId": "random",
        "doneTintColor": "",
        "checkboxColor": "",
        "databaseLoadingMessages": [
            "Good things come to those who briefly wait.",
            "Pretend this is an intentional mindfulness exercise.",
            "Fun fact: this message has no fun fact."
        ]
    })
}

fn validate_replicated_preferences(value: &Value) -> Result<Value, String> {
    let mut preferences = value
        .as_object()
        .cloned()
        .ok_or_else(|| "Replicated preferences must be an object".to_string())?;

    let theme_id = required_string(value, "themeId")?;
    let random_theme_id = value
        .get("randomThemeId")
        .and_then(Value::as_str)
        .unwrap_or("iridescent");
    let random_theme_date = value
        .get("randomThemeDate")
        .and_then(Value::as_str)
        .unwrap_or("");
    let random_theme_start_date = value
        .get("randomThemeStartDate")
        .and_then(Value::as_str)
        .unwrap_or("");
    let completion_celebration_id = value
        .get("completionCelebrationId")
        .and_then(Value::as_str)
        .unwrap_or("random");
    let done_tint_color = required_string(value, "doneTintColor")?;
    let checkbox_color = required_string(value, "checkboxColor")?;
    for (name, color) in [
        ("doneTintColor", done_tint_color),
        ("checkboxColor", checkbox_color),
    ] {
        if !color.is_empty()
            && !(color.len() == 7
                && color.starts_with('#')
                && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            return Err(format!("{name} must be empty or a six-digit hex color"));
        }
    }
    let messages = required_array(value, "databaseLoadingMessages")?;
    if !messages.iter().all(Value::is_string) {
        return Err("databaseLoadingMessages must contain only strings".to_string());
    }
    for (key, theme_id) in &preferences {
        let Some(date) = key.strip_prefix(DAY_THEME_PREFERENCE_PREFIX) else {
            continue;
        };
        if !is_iso_calendar_date(date)
            || !theme_id.as_str().is_some_and(|value| {
                !value.is_empty()
                    && value.len() <= 64
                    && value.bytes().all(|byte| {
                        byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'
                    })
            })
        {
            return Err(format!("Invalid replicated day theme: {key}"));
        }
    }

    preferences.insert("themeId".into(), json!(theme_id));
    preferences.insert("randomThemeId".into(), json!(random_theme_id));
    preferences.insert("randomThemeDate".into(), json!(random_theme_date));
    preferences.insert(
        "randomThemeStartDate".into(),
        json!(random_theme_start_date),
    );
    preferences.insert(
        "completionCelebrationId".into(),
        json!(completion_celebration_id),
    );
    preferences.insert("doneTintColor".into(), json!(done_tint_color));
    preferences.insert("checkboxColor".into(), json!(checkbox_color));
    preferences.insert("databaseLoadingMessages".into(), json!(messages));
    Ok(Value::Object(preferences))
}

fn replicated_preferences_from_state(state: &Value) -> Result<Value, String> {
    match state.get("preferences") {
        Some(preferences) => validate_replicated_preferences(preferences),
        None => Ok(default_replicated_preferences()),
    }
}

fn read_replicated_preferences(connection: &Connection) -> Result<Value, String> {
    let Some(raw) = metadata_value(connection, REPLICATED_PREFERENCES)? else {
        return Ok(default_replicated_preferences());
    };
    let preferences = serde_json::from_str::<Value>(&raw)
        .map_err(|error| format!("Could not parse replicated preferences: {error}"))?;
    validate_replicated_preferences(&preferences)
}

fn patch_replicated_preferences(connection: &Connection, patch: &Value) -> Result<(), String> {
    let preferences = {
        #[cfg(test)]
        let _phase = theme_performance::Phase::start("preferenceProcessingMs");
        let patch = patch
            .as_object()
            .ok_or_else(|| "Replicated preference patch must be an object".to_string())?;
        let mut preferences = read_replicated_preferences(connection)?;
        let object = preferences
            .as_object_mut()
            .ok_or_else(|| "Replicated preferences must be an object".to_string())?;
        for (key, value) in patch {
            object.insert(key.clone(), value.clone());
        }
        let preferences = validate_replicated_preferences(&preferences)?;
        preferences.to_string()
    };
    #[cfg(test)]
    let _phase = theme_performance::Phase::start("preferenceSqlWriteMs");
    set_metadata(connection, REPLICATED_PREFERENCES, &preferences)
}

fn is_iso_calendar_date(value: &str) -> bool {
    value.len() == 10
        && value.as_bytes()[4] == b'-'
        && value.as_bytes()[7] == b'-'
        && value
            .bytes()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

fn validate_device_appearance(value: &Value) -> Result<Value, String> {
    let appearance = value
        .as_object()
        .cloned()
        .ok_or_else(|| "Device appearance must be an object".to_string())?;
    let theme_id = required_string(value, "themeId")?;
    if !crate::widget::is_known_theme_selection(theme_id) {
        return Err("Device appearance has an unknown selected theme".to_string());
    }
    let random_start = value
        .get("randomThemeStartDate")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !random_start.is_empty() && !is_iso_calendar_date(random_start) {
        return Err("Device appearance has an invalid Random start date".to_string());
    }
    let system_scheme_start = value
        .get("systemColorSchemeStartDate")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !system_scheme_start.is_empty() && !is_iso_calendar_date(system_scheme_start) {
        return Err("Device appearance has an invalid System appearance start date".to_string());
    }
    Ok(Value::Object(appearance))
}

fn read_device_appearance(connection: &Connection) -> Result<Option<Value>, String> {
    metadata_value(connection, DEVICE_APPEARANCE)?
        .map(|raw| {
            serde_json::from_str::<Value>(&raw)
                .map_err(|error| format!("Could not parse device appearance: {error}"))
                .and_then(|value| validate_device_appearance(&value))
        })
        .transpose()
}

#[tauri::command]
async fn get_device_appearance(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    run_database_task(move || with_database(&app, |connection| read_device_appearance(connection)))
        .await
}

#[tauri::command]
async fn set_device_appearance(app: tauri::AppHandle, appearance: Value) -> Result<(), String> {
    run_database_task(move || {
        with_database(&app, |connection| {
            let appearance = validate_device_appearance(&appearance)?;
            set_metadata(connection, DEVICE_APPEARANCE, &appearance.to_string())?;
            #[cfg(target_os = "macos")]
            if let Err(error) = macos_widget::publish_snapshot(connection) {
                eprintln!("Could not refresh the macOS widget: {error}");
            }
            Ok(())
        })
    })
    .await
}
const LISTS_METRICS_KEYS: [&str; 7] = [
    "listTemplates",
    "lists",
    "metrics",
    "metricEntries",
    "notes",
    "projects",
    "projectCheckIns",
];

fn entity_key(collection: &str, value: &Value, index: usize, occurrence: usize) -> String {
    if collection == "goalCompletions" {
        return format!(
            "{}\u{1f}{}\u{1f}{occurrence}",
            value
                .get("goalId")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            value
                .get("date")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        );
    }
    value
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format!("missing-id-{index}"))
}

fn replace_entity_collection(
    connection: &Connection,
    collection: &str,
    values: &[Value],
) -> Result<(), String> {
    connection
        .execute(
            "delete from state_entities where collection = ?1",
            params![collection],
        )
        .map_err(|error| error.to_string())?;
    let mut occurrences = HashMap::<String, usize>::new();
    for (index, value) in values.iter().enumerate() {
        let occurrence = if collection == "goalCompletions" {
            let base = format!(
                "{}\u{1f}{}",
                value
                    .get("goalId")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                value
                    .get("date")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
            );
            let occurrence = occurrences.entry(base).or_default();
            let current = *occurrence;
            *occurrence += 1;
            current
        } else {
            0
        };
        list_storage::write(
            connection,
            collection,
            &entity_key(collection, value, index, occurrence),
            index as i64,
            value,
        )?;
    }
    Ok(())
}

fn read_entity_collection(connection: &Connection, collection: &str) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "select value_json from state_entities
             where collection = ?1 order by position, entity_key",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![collection], |row| {
            row.get::<_, rusqlite::types::Value>(0)
        })
        .map_err(|error| error.to_string())?;
    let mut values = Vec::new();
    let mut reader = list_storage::Reader::new(connection);
    for row in rows {
        let raw = row.map_err(|error| error.to_string())?;
        values.push(
            reader
                .read(raw)
                .map_err(|error| format!("Could not read {collection} entity: {error}"))?,
        );
    }
    Ok(Value::Array(values))
}

fn replace_state_entities_from_state(connection: &Connection, state: &Value) -> Result<(), String> {
    for collection in ENTITY_COLLECTIONS {
        let values = state
            .get(collection)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if collection == "images" {
            for asset in &values {
                images::validate(asset, required_string(asset, "id")?)?;
            }
        }
        replace_entity_collection(connection, collection, &values)?;
    }
    Ok(())
}

fn read_lists_metrics_data(connection: &Connection) -> Result<Value, String> {
    let mut result = serde_json::Map::new();
    for key in LISTS_METRICS_KEYS {
        result.insert(key.to_string(), read_entity_collection(connection, key)?);
    }
    Ok(Value::Object(result))
}

fn is_lists_metrics_operation(operation_type: &str) -> bool {
    // List, metric, note, and project operations use entity changes; no existing
    // plan/template operation type does.
    operation_type.contains("list")
        || operation_type.contains("metric")
        || operation_type.contains("note")
        || operation_type.contains("project")
}

fn valid_entity_collection(collection: &str) -> bool {
    ENTITY_COLLECTIONS.contains(&collection)
}

fn apply_entity_changes(connection: &Connection, changes: &Value) -> Result<(), String> {
    if changes.get("version").and_then(Value::as_i64) == Some(2) {
        return sync::entities::apply(connection, changes);
    }
    if required_i64(changes, "version")? != 1 {
        return Err("Update required: unsupported entity change version".to_string());
    }
    for item in required_array(changes, "upserts")? {
        let collection = required_string(item, "collection")?;
        if !valid_entity_collection(collection) {
            return Err(format!("Unsupported entity collection: {collection}"));
        }
        if collection == "images" {
            images::validate(
                required_value(item, "value")?,
                required_string(item, "key")?,
            )?;
        }
        list_storage::write(
            connection,
            collection,
            required_string(item, "key")?,
            required_i64(item, "position")?,
            required_value(item, "value")?,
        )?;
    }
    let mut delete = connection
        .prepare("delete from state_entities where collection = ?1 and entity_key = ?2")
        .map_err(|error| error.to_string())?;
    for item in required_array(changes, "deletes")? {
        let collection = required_string(item, "collection")?;
        if !valid_entity_collection(collection) {
            return Err(format!("Unsupported entity collection: {collection}"));
        }
        delete
            .execute(params![collection, required_string(item, "key")?])
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn export_settings(
    app: &tauri::AppHandle,
    connection: &Connection,
) -> Result<ExportSettings, String> {
    let default_export_directory = default_export_directory(app)?;
    let configured_export_directory =
        metadata_value(connection, EXPORT_DIRECTORY)?.filter(|directory| !directory.is_empty());
    let export_directory = configured_export_directory
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| default_export_directory.clone());

    Ok(ExportSettings {
        export_directory: export_directory.display().to_string(),
        default_export_directory: default_export_directory.display().to_string(),
        uses_default_export_directory: configured_export_directory.is_none(),
    })
}

fn configured_export_directory(
    app: &tauri::AppHandle,
    connection: &Connection,
) -> Result<PathBuf, String> {
    let default_export_directory = default_export_directory(app)?;
    let directory = metadata_value(connection, EXPORT_DIRECTORY)?
        .filter(|directory| !directory.is_empty())
        .map(PathBuf::from)
        .unwrap_or(default_export_directory);

    if directory.exists() && !directory.is_dir() {
        return Err(format!(
            "Export destination is not a folder: {}",
            directory.display()
        ));
    }

    Ok(directory)
}

fn default_export_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().download_dir().map_err(|error| error.to_string())
}

fn validate_export_directory(directory: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(directory);

    if !path.is_absolute() {
        return Err("Choose an absolute folder path for exports".to_string());
    }

    let metadata =
        fs::metadata(&path).map_err(|error| format!("Could not read export folder: {error}"))?;
    if !metadata.is_dir() {
        return Err("Export destination must be a folder".to_string());
    }

    Ok(path)
}

fn normalize_sync_relay_url(relay_url: &str) -> Result<String, String> {
    let relay_url = relay_url.trim();
    if relay_url.is_empty() {
        return Ok(String::new());
    }
    if relay_url.chars().any(char::is_whitespace) {
        return Err("Relay URL cannot contain whitespace".to_string());
    }

    let remainder = relay_url
        .strip_prefix("https://")
        .or_else(|| relay_url.strip_prefix("http://"))
        .ok_or_else(|| "Relay URL must start with http:// or https://".to_string())?;
    let remainder = remainder.trim_end_matches('/');
    if remainder.is_empty() {
        return Err("Relay URL must include a host".to_string());
    }

    let scheme = if relay_url.starts_with("https://") {
        "https://"
    } else {
        "http://"
    };
    Ok(format!("{scheme}{remainder}"))
}

fn reveal_path(path: PathBuf) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("Could not find saved export: {}", path.display()));
    }

    #[cfg(target_os = "macos")]
    let status = Command::new("open")
        .arg("-R")
        .arg(&path)
        .status()
        .map_err(|error| error.to_string())?;

    #[cfg(target_os = "windows")]
    let status = Command::new("explorer")
        .arg(format!("/select,{}", path.display()))
        .status()
        .map_err(|error| error.to_string())?;

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let status = {
        let target = if path.is_dir() {
            path
        } else {
            path.parent()
                .map(Path::to_path_buf)
                .ok_or_else(|| "Could not resolve export folder".to_string())?
        };

        Command::new("xdg-open")
            .arg(target)
            .status()
            .map_err(|error| error.to_string())?
    };

    if status.success() {
        Ok(())
    } else {
        Err("Could not open the saved export location".to_string())
    }
}

// Mirrors isURL in src/lib/planner.ts: any app or web link except schemes that
// run code or embed content, and Balance's own internal links.
fn validate_external_url(url: &str) -> Result<&str, String> {
    const OPAQUE_SCHEMES: [&str; 9] = [
        "mailto",
        "tel",
        "sms",
        "facetime",
        "facetime-audio",
        "message",
        "magnet",
        "maps",
        "geo",
    ];
    const BLOCKED_SCHEMES: [&str; 6] =
        ["javascript", "vbscript", "data", "blob", "about", "balance"];

    let url = url.trim();
    let invalid = || Err(format!("Can't open link: {url}"));
    if url.is_empty() || url.chars().any(char::is_control) {
        return invalid();
    }
    let Some((scheme, rest)) = url.split_once(':') else {
        return invalid();
    };
    let mut scheme_chars = scheme.chars();
    let valid_scheme = scheme_chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && scheme_chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    let scheme = scheme.to_ascii_lowercase();
    if !valid_scheme || BLOCKED_SCHEMES.contains(&scheme.as_str()) {
        return invalid();
    }
    let allowed = match rest.strip_prefix("//") {
        Some(target) => !target.is_empty(),
        None => !rest.is_empty() && OPAQUE_SCHEMES.contains(&scheme.as_str()),
    };
    if allowed {
        Ok(url)
    } else {
        invalid()
    }
}

fn replace_app_state(connection: &mut Connection, state: &Value) -> Result<(), String> {
    let tx = connection
        .transaction()
        .map_err(|error| error.to_string())?;

    replace_domain_state(&tx, state)?;
    tx.execute("delete from history_entries", [])
        .map_err(|error| error.to_string())?;
    tx.execute("delete from operations", [])
        .map_err(|error| error.to_string())?;
    // An empty operation log fires no trigger, yet the workspace was replaced.
    tx.execute("update state_revision set value = value + 1", [])
        .map_err(|error| error.to_string())?;

    set_metadata(&tx, "device_id", required_string(state, "deviceId")?)?;
    set_metadata(
        &tx,
        "local_sequence",
        &required_i64(state, "localSequence")?.to_string(),
    )?;
    set_metadata(
        &tx,
        "active_plan_date",
        required_string(state, "activePlanDate")?,
    )?;

    for operation in required_array(state, "operations")? {
        upsert_operation(&tx, operation)?;
    }

    tx.commit().map_err(|error| error.to_string())
}

fn replace_domain_state(connection: &Connection, state: &Value) -> Result<(), String> {
    connection
        .execute_batch(
            "
        delete from plan_items;
        delete from plans;
        delete from template_options;
        delete from template_items;
        delete from templates;
      ",
        )
        .map_err(|error| error.to_string())?;

    for (position, template) in required_array(state, "templates")?.iter().enumerate() {
        insert_template(connection, template, position as i64)?;
    }

    for plan in required_array(state, "plans")? {
        insert_plan(connection, plan)?;
    }

    set_metadata(
        connection,
        REPLICATED_PREFERENCES,
        &replicated_preferences_from_state(state)?.to_string(),
    )?;
    replace_state_entities_from_state(connection, state)?;

    if let Some(active_plan_date) = optional_string(state, "activePlanDate")? {
        set_metadata(connection, "active_plan_date", &active_plan_date)?;
    }

    Ok(())
}

fn persist_operation_to_database(
    connection: &mut Connection,
    operation: &Value,
) -> Result<(), String> {
    persist_operation_once(connection, operation).map(|_| ())
}

// The receipt and task commit together. Receipts are device-local metadata:
// URL delivery is local, and undo/checkpoints must never erase an acceptance.
fn persist_operation_once(connection: &mut Connection, operation: &Value) -> Result<bool, String> {
    let tx = connection
        .transaction()
        .map_err(|error| error.to_string())?;

    let operation_id = required_string(operation, "id")?;
    let operation_type = required_string(operation, "type")?;
    let siri_request = if operation_type == "add_plan_item_from_siri" {
        Some(required_string(
            required_value(operation, "payload")?,
            "requestId",
        )?)
    } else {
        None
    };
    if let Some(request_id) = siri_request {
        if siri_request_processed(&tx, request_id)? {
            return Ok(false);
        }
    }
    if sync::local_operation_is_durable_retry(&tx, operation).map_err(sync::Error::into_string)? {
        return Ok(true);
    }
    let causal_operation = sync::local_operation_with_causal_timestamp(&tx, operation)
        .map_err(sync::Error::into_string)?;
    let operation = &causal_operation;
    if let Some(request_id) = siri_request {
        set_metadata(&tx, &format!("siri_request:{request_id}"), "1")?;
    }
    let existing_history = history_entry_for_operation(&tx, operation_id)?;
    // The UI marks changes undo passes by, such as arriving transcripts.
    let undo_operation = if is_history_operation(operation_type)
        || operation_type == "add_image"
        || is_situate_rules_operation(operation)
        || operation["payload"]["undoable"] == json!(false)
    {
        None
    } else if let Some(existing) = existing_history.as_ref() {
        Some(existing.undo_operation.clone())
    } else {
        build_undo_operation(&tx, operation)?
    };

    if undo_operation.is_some() && existing_history.is_none() {
        tx.execute("delete from history_entries where undone != 0", [])
            .map_err(|error| error.to_string())?;
    }

    {
        #[cfg(test)]
        let _phase = theme_performance::Phase::start("otherSqlWorkMs");
        upsert_operation(&tx, operation)?;
    }
    apply_operation(&tx, operation)?;
    {
        #[cfg(test)]
        let _phase = theme_performance::Phase::start("otherSqlWorkMs");
        set_metadata(&tx, "device_id", required_string(operation, "deviceId")?)?;
        set_metadata(
            &tx,
            "local_sequence",
            &required_i64(operation, "sequence")?.to_string(),
        )?;

        if let Some(undo_operation) = undo_operation {
            upsert_history_entry(&tx, operation, &undo_operation)?;
        }
        prune_history_entries(&tx, current_timestamp_ms())?;
    }

    {
        #[cfg(test)]
        let _phase = theme_performance::Phase::start("commitMs");
        tx.commit().map_err(|error| error.to_string())?;
    }
    #[cfg(test)]
    let _phase = theme_performance::Phase::start("housekeepingMs");
    if metadata_value(connection, SYNC_LOG_DIRTY_SINCE_MS)?.is_none() {
        set_metadata(
            connection,
            SYNC_LOG_DIRTY_SINCE_MS,
            &current_timestamp_ms().to_string(),
        )?;
    }
    // The user edit is already durable. Housekeeping must never turn that
    // successful write into a retry that could reinsert a covered operation.
    let _ = maybe_checkpoint_operation_log(connection);
    Ok(true)
}

fn operation_log_stats(connection: &Connection) -> Result<(i64, i64), String> {
    connection
        .query_row(
            "select count(*), coalesce(sum(length(payload_json)), 0)
             from operations where type != 'replace_full_state'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| error.to_string())
}

/// Whether the coordinator's operation log has grown or aged enough to compact.
fn operation_log_checkpoint_due(connection: &Connection, scale: i64) -> Result<bool, String> {
    if !database_checkpoint_coordinator(connection)? {
        return Ok(false);
    }
    operation_log_due(connection, operation_log_stats(connection)?, scale)
}

fn operation_log_due(
    connection: &Connection,
    (operation_count, payload_bytes): (i64, i64),
    scale: i64,
) -> Result<bool, String> {
    if operation_count == 0 {
        return Ok(false);
    }
    let now_ms = current_timestamp_ms();
    let dirty_since = metadata_value(connection, SYNC_LOG_DIRTY_SINCE_MS)?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(now_ms);
    Ok(operation_count >= SYNC_CHECKPOINT_OPERATION_LIMIT * scale
        || payload_bytes >= SYNC_CHECKPOINT_PAYLOAD_BYTES * scale
        || now_ms.saturating_sub(dirty_since) >= SYNC_CHECKPOINT_MAX_AGE_MS * scale)
}

/// With a relay, the coordinator compacts through it instead (see
/// `sync_relay_once`): a relay checkpoint tells other devices which operations
/// it covers, so they rebuild it locally rather than download the full state.
/// A local checkpoint would replace those operations first and send everyone
/// the whole state. Only a log that grew far past the limits, as when the
/// relay has been unreachable for a long time, is compacted here anyway.
const RELAY_DEFERRED_CHECKPOINT_SCALE: i64 = 4;

fn relay_configured(connection: &Connection) -> Result<bool, String> {
    Ok(
        sync::is_sync_enabled(connection).map_err(sync::Error::into_string)?
            && metadata_value(connection, SYNC_RELAY_URL)?.is_some_and(|value| !value.is_empty()),
    )
}

fn maybe_checkpoint_operation_log(connection: &Connection) -> Result<bool, String> {
    if !database_checkpoint_coordinator(connection)? {
        return Ok(false);
    }
    let stats = operation_log_stats(connection)?;
    if stats.0 == 0 {
        delete_metadata(connection, SYNC_LOG_DIRTY_SINCE_MS)?;
        return Ok(false);
    }
    let scale = if relay_configured(connection)? {
        RELAY_DEFERRED_CHECKPOINT_SCALE
    } else {
        1
    };
    if !operation_log_due(connection, stats, scale)? {
        return Ok(false);
    }

    sync::checkpoint_operation_log_preserving_history(connection)
        .map_err(sync::Error::into_string)?;
    sync::relay_client::prune_obsolete_relay_rows(connection).map_err(sync::Error::into_string)?;
    delete_metadata(connection, SYNC_LOG_DIRTY_SINCE_MS)?;
    Ok(true)
}

#[cfg(test)]
fn undo_last_operation_in_database(connection: &mut Connection) -> Result<Option<Value>, String> {
    let Some(_) = apply_latest_history_entry(connection, HistoryDirection::Undo)? else {
        return Ok(None);
    };
    read_app_state_from_database(connection)
}

#[cfg(test)]
fn redo_last_operation_in_database(connection: &mut Connection) -> Result<Option<Value>, String> {
    let Some(_) = apply_latest_history_entry(connection, HistoryDirection::Redo)? else {
        return Ok(None);
    };
    read_app_state_from_database(connection)
}

#[derive(Clone, Copy)]
enum HistoryDirection {
    Undo,
    Redo,
}

fn apply_latest_history_entry(
    connection: &mut Connection,
    direction: HistoryDirection,
) -> Result<Option<HistoryEntry>, String> {
    let tx = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let history = match direction {
        HistoryDirection::Undo => latest_undoable_history_entry(&tx)?,
        HistoryDirection::Redo => latest_redoable_history_entry(&tx)?,
    };
    let Some(history) = history else {
        return Ok(None);
    };
    replay_history_entry(&tx, &history, direction)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(Some(history))
}

fn replay_history_entry(
    tx: &Connection,
    history: &HistoryEntry,
    direction: HistoryDirection,
) -> Result<(), String> {
    let (operation_type, operation, opposite, undone) = match direction {
        HistoryDirection::Undo => (
            "history_undo",
            &history.undo_operation,
            &history.redo_operation,
            true,
        ),
        HistoryDirection::Redo => (
            "history_redo",
            &history.redo_operation,
            &history.undo_operation,
            false,
        ),
    };
    let replay = sync::entities::history_replay(operation, opposite)?;
    if replay["type"] == "apply_entity_changes"
        && opposite["type"] == "apply_entity_changes"
        && opposite["payload"]["entityChanges"]["version"] == 2
    {
        // Reverse what this replay actually changes. A background edit may have
        // transcribed a recording or purged an idea since the entry was saved.
        let mut inverse = sync::entities::inverse(tx, &replay["payload"]["entityChanges"])?;
        for key in ["upserts", "deletes"] {
            // Image bytes are retained across undo and can travel with the redo.
            let images = required_array(&opposite["payload"]["entityChanges"], key)?
                .iter()
                .filter(|row| row["collection"] == "images")
                .cloned();
            inverse[key].as_array_mut().unwrap().extend(images);
        }
        let sql = match direction {
            HistoryDirection::Undo => "UPDATE history_entries SET redo_operation_json = json_set(redo_operation_json, '$.payload.entityChanges', json(?1)) WHERE id = ?2",
            HistoryDirection::Redo => "UPDATE history_entries SET undo_operation_json = json_set(undo_operation_json, '$.payload.entityChanges', json(?1)) WHERE id = ?2",
        };
        tx.execute(sql, params![inverse.to_string(), history.id])
            .map_err(|error| error.to_string())?;
    }
    append_history_action_operation(tx, operation_type, &history.id, &replay)?;
    apply_operation(tx, &replay)?;
    set_history_undone(tx, &history.id, undone)
}

fn history_result_for_ui(
    connection: &Connection,
    history: &HistoryEntry,
    expected_operation_id: Option<&str>,
) -> Result<Value, String> {
    let state = if expected_operation_id == Some(history.operation_id.as_str()) {
        Value::Null
    } else {
        read_app_state_from_database(connection)?.unwrap_or(Value::Null)
    };
    let local_sequence = metadata_value(connection, "local_sequence")?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0);
    let can_redo = latest_redoable_history_entry(connection)?.is_some();
    Ok(json!({
        "operationId": history.operation_id,
        "operationType": operation_action(&history.redo_operation),
        "localSequence": local_sequence,
        "state": state,
        "canRedo": can_redo,
    }))
}

fn undo_last_operation_for_ui(
    connection: &mut Connection,
    expected_operation_id: Option<&str>,
) -> Result<Option<Value>, String> {
    let Some(history) = apply_latest_history_entry(connection, HistoryDirection::Undo)? else {
        return Ok(None);
    };
    history_result_for_ui(connection, &history, expected_operation_id).map(Some)
}

fn redo_last_operation_for_ui(
    connection: &mut Connection,
    expected_operation_id: Option<&str>,
) -> Result<Option<Value>, String> {
    let Some(history) = apply_latest_history_entry(connection, HistoryDirection::Redo)? else {
        return Ok(None);
    };
    history_result_for_ui(connection, &history, expected_operation_id).map(Some)
}

/// Reverses a specific history entry by id (not just the most recent one), so the
/// Recovery panel can resurrect data from an undo record that was never successfully
/// undone in the UI. Mirrors `undo_last_operation_in_database`.
fn restore_recovery_entry_in_database(
    connection: &mut Connection,
    history_id: &str,
) -> Result<Option<Value>, String> {
    // A missing creation is recovered as a new, independently undoable edit.
    // Reversing its original add would delete the task on a second click, and
    // redoing that old add could overwrite its subsequently saved text.
    if let Some(history) = read_history_entry(connection,
        "select id, operation_id, undo_operation_json, redo_operation_json from history_entries where id = ?1",
        params![history_id])? {
        if let Some(recovery) = plan_regeneration::recover_missing_task(connection, &history.redo_operation)? {
            let device_id = metadata_value(connection, "device_id")?.unwrap_or_else(|| "device_local".into());
            let sequence = metadata_value(connection, "local_sequence")?.and_then(|value| value.parse::<i64>().ok()).unwrap_or(0) + 1;
            persist_operation_to_database(connection, &json!({
                "id": format!("op_{device_id}_{sequence}"), "deviceId": device_id, "sequence": sequence,
                "timestamp": current_timestamp(), "type": "add_plan_item",
                "payload": recovery["payload"],
            }))?;
            return read_app_state_from_database(connection);
        }
        if matches!(history.redo_operation["type"].as_str(), Some("add_plan_item" | "split_plan_item")) {
            return Ok(None);
        }
    }
    let changed = {
        let tx = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let Some(history) = read_history_entry(
            &tx,
            "
              select id, operation_id, undo_operation_json, redo_operation_json
              from history_entries
              where id = ?1
            ",
            params![history_id],
        )?
        else {
            return Ok(None);
        };

        replay_history_entry(&tx, &history, HistoryDirection::Undo)?;
        tx.commit().map_err(|error| error.to_string())?;
        true
    };

    if changed {
        read_app_state_from_database(connection)
    } else {
        Ok(None)
    }
}

/// Returns every metadata key/value, sorted, so the diagnostics view can surface
/// device, session, sync, and maintenance state.
fn list_metadata_from_database(connection: &Connection) -> Result<Value, String> {
    let mut statement = connection
        .prepare("select key, value from metadata order by key")
        .map_err(|error| error.to_string())?;

    let rows = statement
        .query_map([], |row| {
            let key = row.get::<_, String>(0)?;
            let value = if key == SYNC_PAIRING_CODE {
                "[redacted]".to_string()
            } else {
                row.get::<_, String>(1)?
            };
            Ok(json!({
                "key": key,
                "value": value,
            }))
        })
        .map_err(|error| error.to_string())?;

    let mut entries = Vec::new();
    for row in rows {
        entries.push(row.map_err(|error| error.to_string())?);
    }

    Ok(json!({ "entries": entries }))
}

fn inspect_database_from_database(connection: &Connection) -> Result<Value, String> {
    Ok(json!({
        "operations": inspect_operations_from_database(connection, 500)?,
        "historyEntries": inspect_history_entries_from_database(connection, 500)?,
        "plans": read_plans(connection)?,
    }))
}

fn inspect_operations_from_database(connection: &Connection, limit: i64) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "
          select id, device_id, sequence, type, timestamp, payload_json
          from operations
          order by sequence desc, id desc
          limit ?1
        ",
        )
        .map_err(|error| error.to_string())?;

    let rows = statement
        .query_map(params![limit.clamp(1, 1_000)], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "deviceId": row.get::<_, String>(1)?,
                "sequence": row.get::<_, i64>(2)?,
                "type": row.get::<_, String>(3)?,
                "timestamp": row.get::<_, String>(4)?,
                "payloadJson": row.get::<_, String>(5)?,
            }))
        })
        .map_err(|error| error.to_string())?;

    let mut entries = Vec::new();
    for row in rows {
        entries.push(row.map_err(|error| error.to_string())?);
    }

    Ok(json!(entries))
}

fn inspect_history_entries_from_database(
    connection: &Connection,
    limit: i64,
) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "
          select h.id, h.operation_id, h.sequence, h.undone, h.created_at_ms,
                 h.updated_at_ms, h.undo_operation_json, h.redo_operation_json,
                 coalesce(json_extract(h.redo_operation_json, '$.payload.action'), o.type), o.timestamp
          from history_entries h
          left join operations o on o.id = h.operation_id
          order by h.sequence desc, h.updated_at_ms desc, h.id desc
          limit ?1
        ",
        )
        .map_err(|error| error.to_string())?;

    let rows = statement
        .query_map(params![limit.clamp(1, 1_000)], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "operationId": row.get::<_, String>(1)?,
                "sequence": row.get::<_, i64>(2)?,
                "undone": row.get::<_, i64>(3)? != 0,
                "createdAtMs": row.get::<_, i64>(4)?,
                "updatedAtMs": row.get::<_, i64>(5)?,
                "undoJson": row.get::<_, String>(6)?,
                "redoJson": row.get::<_, String>(7)?,
                "operationType": row.get::<_, Option<String>>(8)?,
                "timestamp": row.get::<_, Option<String>>(9)?,
            }))
        })
        .map_err(|error| error.to_string())?;

    let mut entries = Vec::new();
    for row in rows {
        entries.push(row.map_err(|error| error.to_string())?);
    }

    Ok(json!(entries))
}

/// Lists every saved undo record with a human summary, newest first, so a deleted
/// task (and its children, captured in the undo snapshot) can be found and restored.
fn list_recovery_entries_from_database(connection: &Connection) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "
          select h.id, h.operation_id, h.sequence, h.undone, h.created_at_ms,
                 h.undo_operation_json, h.redo_operation_json, coalesce(json_extract(h.redo_operation_json, '$.payload.action'), o.type), o.timestamp
          from history_entries h
          left join operations o on o.id = h.operation_id
          order by h.created_at_ms desc, h.sequence desc
        ",
        )
        .map_err(|error| error.to_string())?;

    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
            ))
        })
        .map_err(|error| error.to_string())?;

    let mut entries = Vec::new();
    for row in rows {
        let (
            id,
            operation_id,
            sequence,
            undone,
            created_at_ms,
            undo_json,
            redo_json,
            mut op_type,
            mut timestamp,
        ) = row.map_err(|error| error.to_string())?;
        let undo_operation = serde_json::from_str::<Value>(&undo_json).unwrap_or(Value::Null);
        if op_type.is_none() || timestamp.is_none() {
            if let Ok(redo_operation) = serde_json::from_str::<Value>(&redo_json) {
                op_type = op_type.or_else(|| Some(operation_action(&redo_operation).to_string()));
                timestamp = timestamp.or_else(|| {
                    redo_operation
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                });
            }
        }
        let redo_operation = serde_json::from_str::<Value>(&redo_json).unwrap_or(Value::Null);
        let recovery = plan_regeneration::recover_missing_task(connection, &redo_operation)?;
        let (restored_item_count, preview) =
            summarize_undo_operation(recovery.as_ref().unwrap_or(&undo_operation));

        entries.push(json!({
            "historyId": id,
            "operationId": operation_id,
            "operationType": op_type,
            "sequence": sequence,
            "undone": undone != 0,
            "createdAtMs": created_at_ms,
            "timestamp": timestamp,
            "restoredItemCount": restored_item_count,
            "preview": preview,
            "undoJson": undo_json,
        }));
    }

    Ok(json!({ "entries": entries }))
}

/// Searches retained undo snapshots for user-authored text without returning or
/// matching opaque ids and raw operation JSON in the normal search interface.
fn search_recovery_history_from_database(
    connection: &Connection,
    query: &str,
    limit: usize,
) -> Result<Value, String> {
    let terms = query
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|term| !term.is_empty())
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Ok(json!({ "entries": [] }));
    }

    let mut statement = connection
        .prepare(
            "
          select h.id, h.created_at_ms, h.undo_operation_json,
                 h.redo_operation_json, coalesce(json_extract(h.redo_operation_json, '$.payload.action'), o.type), o.timestamp
          from history_entries h
          left join operations o on o.id = h.operation_id
          order by h.created_at_ms desc, h.sequence desc
        ",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })
        .map_err(|error| error.to_string())?;

    let mut entries = Vec::new();
    for row in rows {
        let (history_id, created_at_ms, undo_json, redo_json, mut operation_type, mut timestamp) =
            row.map_err(|error| error.to_string())?;
        let Ok(undo_operation) = serde_json::from_str::<Value>(&undo_json) else {
            continue;
        };
        let mut values = Vec::new();
        collect_history_search_values(&undo_operation, &mut values);
        if let Ok(redo_operation) = serde_json::from_str::<Value>(&redo_json) {
            collect_history_search_values(&redo_operation, &mut values);
        }
        let haystack = values.join(" ").to_lowercase();
        if !terms.iter().all(|term| haystack.contains(term)) {
            continue;
        }

        if operation_type.is_none() || timestamp.is_none() {
            if let Ok(redo_operation) = serde_json::from_str::<Value>(&redo_json) {
                operation_type =
                    operation_type.or_else(|| Some(operation_action(&redo_operation).to_string()));
                timestamp = timestamp.or_else(|| {
                    redo_operation
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                });
            }
        }
        let preview = values
            .iter()
            .find(|value| {
                let normalized = value.to_lowercase();
                terms.iter().all(|term| normalized.contains(term))
            })
            .or_else(|| {
                values.iter().find(|value| {
                    let normalized = value.to_lowercase();
                    terms.iter().any(|term| normalized.contains(term))
                })
            })
            .cloned()
            .unwrap_or_default();
        let preview = preview.chars().take(180).collect::<String>();

        entries.push(json!({
            "historyId": history_id,
            "operationType": operation_type,
            "createdAtMs": created_at_ms,
            "timestamp": timestamp,
            "preview": preview,
        }));
        if entries.len() >= limit {
            break;
        }
    }

    Ok(json!({ "entries": entries }))
}

fn collect_history_search_values(value: &Value, values: &mut Vec<String>) {
    match value {
        Value::Array(children) => {
            for child in children {
                collect_history_search_values(child, values);
            }
        }
        Value::Object(object) => {
            for (key, child) in object {
                if matches!(key.as_str(), "text" | "title" | "name" | "dailyReminder") {
                    if let Some(text) = child.as_str() {
                        let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
                        if !compact.is_empty() && !values.contains(&compact) {
                            values.push(compact);
                        }
                    }
                }
                if child.is_array() || child.is_object() {
                    collect_history_search_values(child, values);
                }
            }
        }
        _ => {}
    }
}

/// Walks an undo operation to estimate how many plan items it would re-insert and to
/// grab a short preview of their text, so the Recovery list is identifiable at a glance.
fn summarize_undo_operation(operation: &Value) -> (i64, String) {
    let mut count = 0;
    let mut preview = String::new();
    collect_undo_summary(operation, &mut count, &mut preview);
    if preview.is_empty() {
        let mut values = Vec::new();
        collect_history_search_values(operation, &mut values);
        preview = values
            .into_iter()
            .next()
            .unwrap_or_default()
            .chars()
            .take(80)
            .collect();
    }
    (count, preview)
}

fn collect_undo_summary(operation: &Value, count: &mut i64, preview: &mut String) {
    let operation_type = operation.get("type").and_then(Value::as_str).unwrap_or("");
    let payload = operation.get("payload").unwrap_or(&Value::Null);

    match operation_type {
        "batch" => {
            if let Some(operations) = payload.get("operations").and_then(Value::as_array) {
                for nested in operations {
                    collect_undo_summary(nested, count, preview);
                }
            }
        }
        "insert_plan_item_at" => {
            if let Some(item) = payload.get("item") {
                count_plan_item_subtree(item, count, preview);
            }
        }
        "insert_plan" => {
            if let Some(items) = payload.get("plan").and_then(|plan| plan.get("items")) {
                if let Some(items) = items.as_array() {
                    for item in items {
                        count_plan_item_subtree(item, count, preview);
                    }
                }
            }
        }
        _ => {}
    }
}

fn count_plan_item_subtree(item: &Value, count: &mut i64, preview: &mut String) {
    *count += 1;
    if preview.is_empty() {
        if let Some(text) = item.get("text").and_then(Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                *preview = trimmed.chars().take(80).collect();
            }
        }
    }
    if let Some(children) = item.get("children").and_then(Value::as_array) {
        for child in children {
            count_plan_item_subtree(child, count, preview);
        }
    }
}

fn apply_operation(tx: &Connection, operation: &Value) -> Result<(), String> {
    let operation_type = required_string(operation, "type")?;
    let resolved_payload =
        plan_regeneration::resolve_payload(tx, required_value(operation, "payload")?)?;
    let payload = &resolved_payload;

    let result = match operation_type {
        "batch" => {
            if let Some(replay) = plan_regeneration::legacy_undo_batch(tx, payload)? {
                apply_operation(tx, &replay)?;
                if let Some(changes) = payload.get("entityChanges") {
                    apply_entity_changes(tx, changes)?;
                }
                return Ok(());
            }
            for (index, nested_operation) in
                required_array(payload, "operations")?.iter().enumerate()
            {
                apply_operation(tx, nested_operation).map_err(|error| {
                    let ty = nested_operation
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown");
                    format!("batch operation {} ({ty}) failed: {error}", index + 1)
                })?;
            }
            Ok(())
        }
        "set_active_plan_date" => {
            set_metadata(tx, "active_plan_date", required_string(payload, "date")?)
        }
        "patch_preferences" => patch_replicated_preferences(tx, required_value(payload, "patch")?),
        "insert_plan" => insert_plan(tx, required_value(payload, "plan")?),
        "delete_plan" => {
            plan_regeneration::forget_day(tx, required_string(payload, "planId")?)?;
            tx.execute(
                "delete from plans where id = ?1",
                params![required_string(payload, "planId")?],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        }
        "generate_plan" => plan_regeneration::apply(tx, payload, true),
        "regenerate_plan" => plan_regeneration::apply(tx, payload, false),
        "add_plan_item" => insert_plan_item(
            tx,
            required_string(payload, "planId")?,
            optional_string(payload, "parentId")?.as_deref(),
            required_value(payload, "item")?,
            next_plan_item_position(
                tx,
                required_string(payload, "planId")?,
                optional_string(payload, "parentId")?.as_deref(),
            )?,
        ),
        "add_plan_item_from_siri" => {
            let date = required_string(payload, "date")?;
            let existing_plan_id = tx
                .query_row(
                    "select id from plans where date = ?1",
                    params![date],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;

            if let Some(plan_id) = existing_plan_id {
                let heading = required_value(payload, "heading")?;
                if heading.is_null() {
                    for item_id in required_array(payload, "reactivatedItemIds")? {
                        tx.execute(
                            "update plan_items set done = 0 where id = ?1 and plan_id = ?2",
                            params![
                                item_id
                                    .as_str()
                                    .ok_or_else(|| "Expected string item id".to_string())?,
                                plan_id,
                            ],
                        )
                        .map_err(|error| error.to_string())?;
                    }
                    let heading_id = required_string(payload, "headingId")?;
                    insert_plan_item(
                        tx,
                        &plan_id,
                        Some(heading_id),
                        required_value(payload, "item")?,
                        next_plan_item_position(tx, &plan_id, Some(heading_id))?,
                    )?;
                } else {
                    let parent_id = optional_string(payload, "parentId")?;
                    let mut sibling_ids =
                        plan_item_sibling_ids(tx, &plan_id, parent_id.as_deref())?;
                    let position = required_i64(payload, "position")?
                        .clamp(0, sibling_ids.len() as i64)
                        as usize;
                    insert_plan_item(
                        tx,
                        &plan_id,
                        parent_id.as_deref(),
                        heading,
                        sibling_ids.len() as i64,
                    )?;
                    sibling_ids.insert(position, required_string(heading, "id")?.to_string());
                    rewrite_plan_item_positions(tx, &sibling_ids)?;
                }
            } else {
                insert_plan(tx, required_value(payload, "createdPlan")?)?;
            }
            set_metadata(tx, "active_plan_date", date)
        }
        "patch_plan_item" => patch_plan_item(tx, payload),
        "patch_plan_items_done" => {
            for item_id in required_array(payload, "itemIds")? {
                plan_regeneration::restore_edited(tx, item_id.as_str().ok_or("Expected item id")?)?;
                tx.execute(
                    "update plan_items set done = ?1 where id = ?2",
                    params![
                        if bool_value(payload, "done")? { 1 } else { 0 },
                        item_id
                            .as_str()
                            .ok_or_else(|| "Expected string item id".to_string())?
                    ],
                )
                .map_err(|error| error.to_string())?;
            }
            complete_plan_item_descendants(tx, payload)?;
            complete_plan_item_parents(tx, payload)
        }
        "patch_plan_daily_reminder" => {
            tx.execute(
                "update plans set daily_reminder = ?1 where id = ?2",
                params![
                    required_string(payload, "dailyReminder")?,
                    required_string(payload, "planId")?,
                ],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        }
        "split_plan_item" => split_plan_item_row(tx, payload),
        "undo_split_plan_item" => {
            plan_regeneration::forget_deleted(tx, required_string(payload, "newItemId")?)?;
            tx.execute(
                "delete from plan_items where id = ?1",
                params![required_string(payload, "newItemId")?],
            )
            .map_err(|error| error.to_string())?;
            if plan_item_plan_id_if_exists(tx, required_string(payload, "itemId")?)?.as_deref()
                == Some(required_string(payload, "planId")?)
            {
                for operation in required_array(payload, "operations")? {
                    apply_operation(tx, operation)?;
                }
            }
            Ok(())
        }
        "backspace_plan_item_at_start" => {
            backspace_plan_item_at_start_row(tx, payload)?;
            complete_plan_item_parents(tx, payload)
        }
        "delete_plan_item_preserving_children" => {
            delete_plan_item_preserving_children_row(tx, required_string(payload, "itemId")?)?;
            complete_plan_item_parents(tx, payload)
        }
        "delete_plan_item" => {
            plan_regeneration::forget_deleted(tx, required_string(payload, "itemId")?)?;
            tx.execute(
                "delete from plan_items where id = ?1",
                params![required_string(payload, "itemId")?],
            )
            .map_err(|error| error.to_string())?;
            complete_plan_item_parents(tx, payload)
        }
        "delete_plan_items" => {
            for item_id in required_array(payload, "itemIds")? {
                plan_regeneration::forget_deleted(tx, item_id.as_str().ok_or("Expected item id")?)?;
                tx.execute(
                    "delete from plan_items where id = ?1",
                    params![item_id
                        .as_str()
                        .ok_or_else(|| "Expected string item id".to_string())?],
                )
                .map_err(|error| error.to_string())?;
            }
            complete_plan_item_parents(tx, payload)
        }
        "paste_plan_items" => paste_plan_items_row(
            tx,
            required_string(payload, "planId")?,
            optional_string(payload, "targetId")?.as_deref(),
            required_string(payload, "placement")?,
            required_array(payload, "items")?,
        ),
        "insert_plan_item_at" => insert_plan_item(
            tx,
            required_string(payload, "planId")?,
            optional_string(payload, "parentId")?.as_deref(),
            required_value(payload, "item")?,
            required_i64(payload, "position")?,
        ),
        "move_plan_item" => move_plan_item_row(
            tx,
            required_string(payload, "sourceId")?,
            required_string(payload, "targetId")?,
            required_string(payload, "placement")?,
        ),
        "move_plan_item_to_plan" => move_plan_item_to_plan_row(
            tx,
            required_string(payload, "targetPlanId")?,
            required_string(payload, "itemId")?,
            optional_string(payload, "targetId")?.as_deref(),
            required_string(payload, "placement")?,
            required_value(payload, "item")?,
        ),
        "move_plan_item_within_level" => move_plan_item_within_level_row(
            tx,
            required_string(payload, "itemId")?,
            required_string(payload, "direction")?,
        ),
        "move_plan_items_within_level" => move_plan_items_within_level_row(
            tx,
            required_string(payload, "planId")?,
            required_array(payload, "itemIds")?,
            required_string(payload, "direction")?,
        ),
        "indent_plan_items" => indent_plan_items_row(
            tx,
            required_string(payload, "planId")?,
            required_array(payload, "itemIds")?,
        ),
        "outdent_plan_item" => outdent_plan_item_row(tx, required_string(payload, "itemId")?),
        "outdent_plan_items" => outdent_plan_items_row(
            tx,
            required_string(payload, "planId")?,
            required_array(payload, "itemIds")?,
        ),
        "move_plan_item_to_position" => move_plan_item_to_position_row(
            tx,
            required_string(payload, "itemId")?,
            required_string(payload, "planId")?,
            optional_string(payload, "parentId")?.as_deref(),
            required_i64(payload, "position")?,
        ),
        "add_template" => {
            let position = tx
                .query_row(
                    "select coalesce(max(position), -1) + 1 from templates",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(|error| error.to_string())?;
            insert_template(tx, required_value(payload, "template")?, position)
        }
        "insert_template_at" => insert_template(
            tx,
            required_value(payload, "template")?,
            required_i64(payload, "position")?,
        ),
        "delete_template" => {
            tx.execute(
                "delete from templates where id = ?1",
                params![required_string(payload, "templateId")?],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        }
        "rename_template" => {
            tx.execute(
                "update templates set name = ?1, updated_at = ?2 where id = ?3",
                params![
                    required_string(payload, "name")?,
                    required_string(operation, "timestamp")?,
                    required_string(payload, "templateId")?
                ],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        }
        "move_template" => move_template_row(
            tx,
            required_string(payload, "sourceId")?,
            required_string(payload, "targetId")?,
            required_string(payload, "placement")?,
        ),
        "move_template_to_position" => move_template_to_position_row(
            tx,
            required_string(payload, "templateId")?,
            required_i64(payload, "position")?,
        ),
        "add_template_item" => insert_template_item(
            tx,
            required_string(payload, "templateId")?,
            optional_string(payload, "parentId")?.as_deref(),
            required_value(payload, "item")?,
            next_template_item_position(
                tx,
                required_string(payload, "templateId")?,
                optional_string(payload, "parentId")?.as_deref(),
            )?,
        ),
        "patch_template_item" => patch_template_item(tx, payload),
        "delete_template_item_preserving_children" => {
            delete_template_item_preserving_children_row(tx, required_string(payload, "itemId")?)
        }
        "delete_template_item" => {
            tx.execute(
                "delete from template_items where id = ?1",
                params![required_string(payload, "itemId")?],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        }
        "delete_template_items" => {
            for item_id in required_array(payload, "itemIds")? {
                tx.execute(
                    "delete from template_items where id = ?1",
                    params![item_id
                        .as_str()
                        .ok_or_else(|| "Expected string item id".to_string())?],
                )
                .map_err(|error| error.to_string())?;
            }
            Ok(())
        }
        "paste_template_items" => paste_template_items_row(
            tx,
            required_string(payload, "templateId")?,
            optional_string(payload, "targetId")?.as_deref(),
            required_string(payload, "placement")?,
            required_array(payload, "items")?,
        ),
        "insert_template_item_at" => insert_template_item(
            tx,
            required_string(payload, "templateId")?,
            optional_string(payload, "parentId")?.as_deref(),
            required_value(payload, "item")?,
            required_i64(payload, "position")?,
        ),
        "move_template_item" => move_template_item_row(
            tx,
            required_string(payload, "sourceId")?,
            required_string(payload, "targetId")?,
            required_string(payload, "placement")?,
        ),
        "move_template_item_within_level" => move_template_item_within_level_row(
            tx,
            required_string(payload, "itemId")?,
            required_string(payload, "direction")?,
        ),
        "move_template_items_within_level" => move_template_items_within_level_row(
            tx,
            required_string(payload, "templateId")?,
            required_array(payload, "itemIds")?,
            required_string(payload, "direction")?,
        ),
        "indent_template_items" => indent_template_items_row(
            tx,
            required_string(payload, "templateId")?,
            required_array(payload, "itemIds")?,
        ),
        "outdent_template_item" => {
            outdent_template_item_row(tx, required_string(payload, "itemId")?)
        }
        "outdent_template_items" => outdent_template_items_row(
            tx,
            required_string(payload, "templateId")?,
            required_array(payload, "itemIds")?,
        ),
        "move_template_item_to_position" => move_template_item_to_position_row(
            tx,
            required_string(payload, "itemId")?,
            required_string(payload, "templateId")?,
            optional_string(payload, "parentId")?.as_deref(),
            required_i64(payload, "position")?,
        ),
        "add_template_option" => insert_template_option(
            tx,
            required_string(payload, "itemId")?,
            required_value(payload, "option")?,
            next_template_option_position(tx, required_string(payload, "itemId")?)?,
        ),
        "patch_template_option" => patch_template_option(tx, payload),
        "split_template_item" => split_template_item_row(tx, payload),
        "undo_split_template_item" => {
            tx.execute(
                "delete from template_items where id = ?1",
                params![required_string(payload, "newItemId")?],
            )
            .map_err(|error| error.to_string())?;
            if template_item_template_id_if_exists(tx, required_string(payload, "itemId")?)?
                .as_deref()
                == Some(required_string(payload, "templateId")?)
            {
                for operation in required_array(payload, "operations")? {
                    apply_operation(tx, operation)?;
                }
            }
            Ok(())
        }
        "backspace_template_option_at_start" => backspace_template_option_at_start_row(tx, payload),
        "delete_template_option" => {
            tx.execute(
                "delete from template_options where id = ?1",
                params![required_string(payload, "optionId")?],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        }
        // Written by the retired Goals feature; its entity changes still apply.
        "replace_goal_data" => Ok(()),
        // A full-state snapshot, used by multi-device sync to bootstrap a fresh
        // device (and as the replay baseline). Restores the entire domain state
        // from the payload via the same path as a wholesale state replace, but
        // leaves device-local metadata (device_id, local_sequence) untouched.
        "replace_full_state" => {
            replace_domain_state(tx, required_value(payload, "state")?)?;
            if let Some(entities) = payload.get("replicatedEntities") {
                sync::entities::restore(tx, entities)?;
            }
            Ok(())
        }
        "insert_template_option_at" => insert_template_option(
            tx,
            required_string(payload, "itemId")?,
            required_value(payload, "option")?,
            required_i64(payload, "position")?,
        ),
        "history_undo" | "history_redo" => {
            let nested_operation = required_value(payload, "operation")?;
            apply_operation(tx, nested_operation).map_err(|error| {
                let ty = nested_operation
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                format!("history operation ({ty}) failed: {error}")
            })
        }
        "move_image" => {
            for nested in required_array(payload, "operations")? {
                apply_operation(tx, nested)?;
            }
            Ok(())
        }
        "apply_entity_changes" | "add_image" => Ok(()),
        other if is_lists_metrics_operation(other) => Ok(()),
        other => Err(format!(
            "Update required: unsupported operation type: {other}"
        )),
    };

    result?;
    if let Some(changes) = payload.get("entityChanges") {
        apply_entity_changes(tx, changes)?;
    }
    Ok(())
}

#[derive(Clone)]
struct HistoryEntry {
    id: String,
    operation_id: String,
    undo_operation: Value,
    redo_operation: Value,
}

struct PlanItemSnapshot {
    plan_id: String,
    parent_id: Option<String>,
    position: i64,
    item: Value,
}

struct TemplateItemSnapshot {
    template_id: String,
    parent_id: Option<String>,
    position: i64,
    item: Value,
}

struct TemplateOptionSnapshot {
    item_id: String,
    position: i64,
    option: Value,
}

fn is_history_operation(operation_type: &str) -> bool {
    operation_type == "history_undo" || operation_type == "history_redo"
}

// Undo must never take back a Situate rule or hand back a pass.
fn is_situate_rules_operation(operation: &Value) -> bool {
    let changes = &operation["payload"]["entityChanges"];
    let touches = |list: &str| {
        changes[list].as_array().map(|entries| {
            entries
                .iter()
                .all(|entry| entry["collection"] == "situateRules")
        })
    };
    changes["upserts"]
        .as_array()
        .is_some_and(|upserts| !upserts.is_empty())
        && touches("upserts") == Some(true)
        && touches("deletes").unwrap_or(true)
}

fn current_entity(
    connection: &Connection,
    collection: &str,
    key: &str,
) -> Result<Option<(i64, Value)>, String> {
    connection
        .query_row(
            "select position, value_json from state_entities
             where collection = ?1 and entity_key = ?2",
            params![collection, key],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, rusqlite::types::Value>(1)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?
        .map(|(position, raw)| {
            list_storage::Reader::new(connection)
                .read(raw)
                .map(|value| (position, value))
                .map_err(|error| error.to_string())
        })
        .transpose()
}

fn inverse_entity_changes(connection: &Connection, changes: &Value) -> Result<Value, String> {
    if changes.get("version").and_then(Value::as_i64) == Some(2) {
        return sync::entities::inverse(connection, changes);
    }
    if required_i64(changes, "version")? != 1 {
        return Err("Update required: unsupported entity change version".to_string());
    }
    let mut upserts = Vec::new();
    let mut deletes = Vec::new();
    for item in required_array(changes, "upserts")? {
        let collection = required_string(item, "collection")?;
        // Undo removes an occurrence, never immutable bytes another occurrence
        // or redo entry can still need. Checkpoint collection owns byte deletion.
        if collection == "images" {
            continue;
        }
        let key = required_string(item, "key")?;
        if !valid_entity_collection(collection) {
            return Err(format!("Unsupported entity collection: {collection}"));
        }
        match current_entity(connection, collection, key)? {
            Some((position, value)) => upserts.push(json!({
                "collection": collection,
                "key": key,
                "position": position,
                "value": value,
            })),
            None => deletes.push(json!({ "collection": collection, "key": key })),
        }
    }
    for item in required_array(changes, "deletes")? {
        let collection = required_string(item, "collection")?;
        // Undo removes an occurrence, never immutable bytes another occurrence
        // or redo entry can still need. Checkpoint collection owns byte deletion.
        if collection == "images" {
            continue;
        }
        let key = required_string(item, "key")?;
        if !valid_entity_collection(collection) {
            return Err(format!("Unsupported entity collection: {collection}"));
        }
        if let Some((position, value)) = current_entity(connection, collection, key)? {
            upserts.push(json!({
                "collection": collection,
                "key": key,
                "position": position,
                "value": value,
            }));
        }
    }
    Ok(json!({ "version": 1, "upserts": upserts, "deletes": deletes }))
}

fn build_undo_operation(
    connection: &Connection,
    operation: &Value,
) -> Result<Option<Value>, String> {
    let domain_undo = build_domain_undo_operation(connection, operation)?;
    let payload = required_value(operation, "payload")?;

    let Some(changes) = payload.get("entityChanges") else {
        return Ok(domain_undo);
    };
    let entity_undo = storage_operation(
        "apply_entity_changes",
        json!({ "entityChanges": inverse_entity_changes(connection, changes)? }),
    );

    if let Some(operation) = domain_undo {
        Ok(Some(storage_operation(
            "batch",
            json!({ "operations": [operation, entity_undo] }),
        )))
    } else {
        Ok(Some(entity_undo))
    }
}

// Nested relational operations can depend on each other (a block move places
// each item after the one moved before it), so each undo is captured against
// the state its operation actually saw. The probe runs inside a savepoint that
// is rolled back before the batch is applied for real.
fn build_batch_undo_operation(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let operations = required_array(payload, "operations")?;
    connection
        .execute_batch("SAVEPOINT batch_undo_probe")
        .map_err(|error| error.to_string())?;
    let probe = (|| {
        let mut undo = Vec::new();
        for nested in operations {
            if let Some(operation) = build_domain_undo_operation(connection, nested)? {
                undo.push(operation);
            }
            apply_operation(connection, nested)?;
        }
        undo.reverse();
        Ok::<_, String>(undo)
    })();
    connection
        .execute_batch("ROLLBACK TO batch_undo_probe; RELEASE batch_undo_probe")
        .map_err(|error| error.to_string())?;
    let undo = probe?;
    if undo.is_empty() {
        return Ok(None);
    }
    let mut undo_payload = json!({ "operations": undo });
    if let Some(action) = payload.get("action") {
        undo_payload["action"] = action.clone();
    }
    Ok(Some(storage_operation("batch", undo_payload)))
}

fn build_domain_undo_operation(
    connection: &Connection,
    operation: &Value,
) -> Result<Option<Value>, String> {
    let operation_type = required_string(operation, "type")?;
    let resolved_payload =
        plan_regeneration::resolve_payload(connection, required_value(operation, "payload")?)?;
    let payload = &resolved_payload;

    match operation_type {
        "move_image" => {
            // A move patches two distinct image occurrences. Capture both
            // original fields before applying either edit, then reverse them.
            let mut undo = Vec::new();
            for nested in required_array(payload, "operations")?.iter().rev() {
                if let Some(operation) = build_domain_undo_operation(connection, nested)? {
                    undo.push(operation);
                }
            }
            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": undo }),
            )))
        }
        "batch" => build_batch_undo_operation(connection, payload),
        "add_image" => Ok(None),
        "patch_preferences" => Ok(None),
        "set_active_plan_date" => Ok(Some(storage_operation(
            "set_active_plan_date",
            json!({ "date": metadata_value(connection, "active_plan_date")?.unwrap_or_default() }),
        ))),
        "regenerate_plan" => Ok(Some(plan_regeneration::undo(connection, payload)?)),
        "generate_plan" => Ok(Some(plan_regeneration::legacy_undo(connection, payload)?)),
        "add_plan_item" => Ok(Some(storage_operation(
            "delete_plan_item",
            json!({ "itemId": required_string(required_value(payload, "item")?, "id")? }),
        ))),
        "add_plan_item_from_siri" => {
            let previous_active_date =
                metadata_value(connection, "active_plan_date")?.unwrap_or_default();
            let date = required_string(payload, "date")?;
            let plan_existed = connection
                .query_row("select 1 from plans where date = ?1", params![date], |_| {
                    Ok(())
                })
                .optional()
                .map_err(|error| error.to_string())?
                .is_some();
            let remove_addition = if plan_existed {
                let heading = required_value(payload, "heading")?;
                if heading.is_null() {
                    let mut operations = vec![storage_operation(
                        "delete_plan_item",
                        json!({ "itemId": required_string(required_value(payload, "item")?, "id")? }),
                    )];
                    for item_id in required_array(payload, "reactivatedItemIds")? {
                        operations.push(storage_operation(
                            "patch_plan_item",
                            json!({
                                "itemId": item_id,
                                "patch": { "done": true }
                            }),
                        ));
                    }
                    storage_operation("batch", json!({ "operations": operations }))
                } else {
                    storage_operation(
                        "delete_plan_item",
                        json!({ "itemId": required_string(heading, "id")? }),
                    )
                }
            } else {
                storage_operation(
                    "delete_plan",
                    json!({
                        "planId": required_string(required_value(payload, "createdPlan")?, "id")?
                    }),
                )
            };
            Ok(Some(storage_operation(
                "batch",
                json!({
                    "operations": [
                        remove_addition,
                        storage_operation(
                            "set_active_plan_date",
                            json!({ "date": previous_active_date }),
                        ),
                    ]
                }),
            )))
        }
        "patch_plan_item" => build_plan_item_patch_undo(connection, payload),
        "patch_plan_items_done" => build_patch_plan_items_done_undo(connection, payload),
        "patch_plan_daily_reminder" => {
            let plan_id = required_string(payload, "planId")?;
            let Some(daily_reminder) = read_plan_daily_reminder(connection, plan_id)? else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "patch_plan_daily_reminder",
                json!({ "planId": plan_id, "dailyReminder": daily_reminder }),
            )))
        }
        "split_plan_item" => build_split_plan_item_undo(connection, payload),
        "backspace_plan_item_at_start" => {
            build_backspace_plan_item_at_start_undo(connection, payload)
        }
        "delete_plan_item_preserving_children" => {
            let Some(snapshot) =
                read_plan_item_snapshot(connection, required_string(payload, "itemId")?)?
            else {
                return Ok(None);
            };

            let mut operations = snapshot.item["children"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|child| {
                    Ok(storage_operation(
                        "delete_plan_item",
                        json!({ "itemId": required_string(child, "id")? }),
                    ))
                })
                .collect::<Result<Vec<Value>, String>>()?;
            operations.push(storage_operation(
                "insert_plan_item_at",
                json!({
                    "planId": snapshot.plan_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                    "item": snapshot.item,
                }),
            ));
            append_completed_parent_undo_operations(connection, payload, &mut operations)?;

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        "delete_plan_item" => {
            let Some(snapshot) =
                read_plan_item_snapshot(connection, required_string(payload, "itemId")?)?
            else {
                return Ok(None);
            };

            let mut operations = vec![storage_operation(
                "insert_plan_item_at",
                json!({
                    "planId": snapshot.plan_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                    "item": snapshot.item,
                }),
            )];
            append_completed_parent_undo_operations(connection, payload, &mut operations)?;

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        "delete_plan_items" => build_delete_plan_items_undo(connection, payload),
        "paste_plan_items" => {
            let mut operations = required_array(payload, "items")?
                .iter()
                .map(|item| {
                    Ok(storage_operation(
                        "delete_plan_item",
                        json!({ "itemId": required_string(item, "id")? }),
                    ))
                })
                .collect::<Result<Vec<Value>, String>>()?;

            if required_string(payload, "placement")? == "replace" {
                if let Some(target_id) = optional_string(payload, "targetId")? {
                    if let Some(snapshot) = read_plan_item_snapshot(connection, &target_id)? {
                        operations.push(storage_operation(
                            "insert_plan_item_at",
                            json!({
                                "planId": snapshot.plan_id,
                                "parentId": snapshot.parent_id,
                                "position": snapshot.position,
                                "item": snapshot.item,
                            }),
                        ));
                    }
                }
            }

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        "move_plan_item" => {
            let Some(snapshot) =
                read_plan_item_snapshot(connection, required_string(payload, "sourceId")?)?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "move_plan_item_to_position",
                json!({
                    "itemId": required_string(payload, "sourceId")?,
                    "planId": snapshot.plan_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            )))
        }
        "move_plan_item_to_plan" => {
            let item_id = required_string(payload, "itemId")?;
            let Some(snapshot) = read_plan_item_snapshot(connection, item_id)? else {
                return Ok(None);
            };

            // The item is re-created in the target plan, so undo removes it there
            // and re-inserts the pre-move subtree at its old slot in the old day.
            Ok(Some(storage_operation(
                "batch",
                json!({
                    "operations": [
                        storage_operation("delete_plan_item", json!({ "itemId": item_id })),
                        storage_operation(
                            "insert_plan_item_at",
                            json!({
                                "planId": snapshot.plan_id,
                                "parentId": snapshot.parent_id,
                                "position": snapshot.position,
                                "item": snapshot.item,
                            }),
                        ),
                    ]
                }),
            )))
        }
        "move_plan_item_within_level" => {
            let Some(snapshot) =
                read_plan_item_snapshot(connection, required_string(payload, "itemId")?)?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "move_plan_item_to_position",
                json!({
                    "itemId": required_string(payload, "itemId")?,
                    "planId": snapshot.plan_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            )))
        }
        "move_plan_items_within_level" => {
            build_move_plan_items_within_level_undo(connection, payload)
        }
        "indent_plan_items" => build_move_plan_items_within_level_undo(connection, payload),
        "outdent_plan_item" => build_outdent_plan_item_undo(connection, payload),
        "outdent_plan_items" => build_outdent_plan_items_undo(connection, payload),
        "add_template" => Ok(Some(storage_operation(
            "delete_template",
            json!({
                "templateId": required_string(required_value(payload, "template")?, "id")?
            }),
        ))),
        "delete_template" => {
            let Some((position, template)) =
                read_template_snapshot(connection, required_string(payload, "templateId")?)?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "insert_template_at",
                json!({ "position": position, "template": template }),
            )))
        }
        "rename_template" => {
            let template_id = required_string(payload, "templateId")?;
            let previous = read_template_name_and_updated_at(connection, template_id)?;
            let Some((name, updated_at)) = previous else {
                return Ok(None);
            };

            Ok(Some(storage_operation_with_timestamp(
                "rename_template",
                json!({ "templateId": template_id, "name": name }),
                &updated_at,
            )))
        }
        "move_template" => {
            build_move_template_undo(connection, required_string(payload, "sourceId")?)
        }
        "move_template_to_position" => {
            build_move_template_undo(connection, required_string(payload, "templateId")?)
        }
        "add_template_item" => Ok(Some(storage_operation(
            "delete_template_item",
            json!({ "itemId": required_string(required_value(payload, "item")?, "id")? }),
        ))),
        "patch_template_item" => build_template_item_patch_undo(connection, payload),
        "delete_template_item_preserving_children" => {
            let Some(snapshot) =
                read_template_item_snapshot(connection, required_string(payload, "itemId")?)?
            else {
                return Ok(None);
            };

            let mut operations = snapshot.item["children"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|child| {
                    Ok(storage_operation(
                        "delete_template_item",
                        json!({ "itemId": required_string(child, "id")? }),
                    ))
                })
                .collect::<Result<Vec<Value>, String>>()?;
            operations.push(storage_operation(
                "insert_template_item_at",
                json!({
                    "templateId": snapshot.template_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                    "item": snapshot.item,
                }),
            ));

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        "delete_template_item" => {
            let Some(snapshot) =
                read_template_item_snapshot(connection, required_string(payload, "itemId")?)?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "insert_template_item_at",
                json!({
                    "templateId": snapshot.template_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                    "item": snapshot.item,
                }),
            )))
        }
        "delete_template_items" => build_delete_template_items_undo(connection, payload),
        "paste_template_items" => {
            let mut operations = required_array(payload, "items")?
                .iter()
                .map(|item| {
                    Ok(storage_operation(
                        "delete_template_item",
                        json!({ "itemId": required_string(item, "id")? }),
                    ))
                })
                .collect::<Result<Vec<Value>, String>>()?;

            if required_string(payload, "placement")? == "replace" {
                if let Some(target_id) = optional_string(payload, "targetId")? {
                    if let Some(snapshot) = read_template_item_snapshot(connection, &target_id)? {
                        operations.push(storage_operation(
                            "insert_template_item_at",
                            json!({
                                "templateId": snapshot.template_id,
                                "parentId": snapshot.parent_id,
                                "position": snapshot.position,
                                "item": snapshot.item,
                            }),
                        ));
                    }
                }
            }

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        "move_template_item" => {
            let Some(snapshot) =
                read_template_item_snapshot(connection, required_string(payload, "sourceId")?)?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "move_template_item_to_position",
                json!({
                    "itemId": required_string(payload, "sourceId")?,
                    "templateId": snapshot.template_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            )))
        }
        "move_template_item_within_level" => {
            let Some(snapshot) =
                read_template_item_snapshot(connection, required_string(payload, "itemId")?)?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "move_template_item_to_position",
                json!({
                    "itemId": required_string(payload, "itemId")?,
                    "templateId": snapshot.template_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            )))
        }
        "move_template_items_within_level" => {
            build_move_template_items_within_level_undo(connection, payload)
        }
        "indent_template_items" => build_move_template_items_within_level_undo(connection, payload),
        "outdent_template_item" => build_outdent_template_item_undo(connection, payload),
        "outdent_template_items" => build_outdent_template_items_undo(connection, payload),
        "add_template_option" => Ok(Some(storage_operation(
            "delete_template_option",
            json!({ "optionId": required_string(required_value(payload, "option")?, "id")? }),
        ))),
        "patch_template_option" => build_template_option_patch_undo(connection, payload),
        "split_template_item" => build_split_template_item_undo(connection, payload),
        "backspace_template_option_at_start" => {
            build_backspace_template_option_at_start_undo(connection, payload)
        }
        "delete_template_option" => {
            let Some(snapshot) =
                read_template_option_snapshot(connection, required_string(payload, "optionId")?)?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "insert_template_option_at",
                json!({
                    "itemId": snapshot.item_id,
                    "position": snapshot.position,
                    "option": snapshot.option,
                }),
            )))
        }
        _ => Ok(None),
    }
}

fn build_plan_item_patch_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let item_id = required_string(payload, "itemId")?;
    let patch = required_value(payload, "patch")?;
    let Some((text, html, done, start_minutes, end_minutes, time_hidden)) =
        read_plan_item_fields(connection, item_id)?
    else {
        return Ok(None);
    };

    let mut inverse_patch = Map::new();
    if patch_has_key(patch, "text") {
        inverse_patch.insert("text".into(), json!(text));
    }
    if patch_has_key(patch, "html") {
        inverse_patch.insert("html".into(), json!(html));
    }
    if patch_has_key(patch, "done") {
        inverse_patch.insert("done".into(), json!(done));
    }
    if patch_has_key(patch, "startMinutes") {
        inverse_patch.insert("startMinutes".into(), json!(start_minutes));
    }
    if patch_has_key(patch, "endMinutes") {
        inverse_patch.insert("endMinutes".into(), json!(end_minutes));
    }
    if patch_has_key(patch, "timeHidden") {
        inverse_patch.insert("timeHidden".into(), json!(time_hidden));
    }

    let mut operations = Vec::new();
    if !inverse_patch.is_empty() {
        operations.push(storage_operation(
            "patch_plan_item",
            json!({
                "planId": required_string(payload, "planId")?,
                "itemId": item_id,
                "patch": Value::Object(inverse_patch),
            }),
        ));
    }

    if let Some(descendant_ids) = payload.get("completedDescendantIds") {
        for descendant_id in descendant_ids
            .as_array()
            .ok_or_else(|| "Expected completedDescendantIds array".to_string())?
        {
            let descendant_id = descendant_id
                .as_str()
                .ok_or_else(|| "Expected completed descendant item id".to_string())?;
            let Some((_, _, done, _, _, _)) = read_plan_item_fields(connection, descendant_id)?
            else {
                continue;
            };
            operations.push(storage_operation(
                "patch_plan_item",
                json!({
                    "planId": required_string(payload, "planId")?,
                    "itemId": descendant_id,
                    "patch": { "done": done },
                }),
            ));
        }
    }

    if let Some(parent_ids) = payload.get("completedParentIds") {
        for parent_id in parent_ids
            .as_array()
            .ok_or_else(|| "Expected completedParentIds array".to_string())?
        {
            let parent_id = parent_id
                .as_str()
                .ok_or_else(|| "Expected completed parent item id".to_string())?;
            let Some((_, _, done, _, _, _)) = read_plan_item_fields(connection, parent_id)? else {
                continue;
            };
            operations.push(storage_operation(
                "patch_plan_item",
                json!({
                    "planId": required_string(payload, "planId")?,
                    "itemId": parent_id,
                    "patch": { "done": done },
                }),
            ));
        }
    }

    match operations.len() {
        0 => Ok(None),
        1 => Ok(operations.pop()),
        _ => Ok(Some(storage_operation(
            "batch",
            json!({ "operations": operations }),
        ))),
    }
}

fn build_patch_plan_items_done_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let mut item_ids = required_array(payload, "itemIds")?.to_vec();
    if let Some(descendant_ids) = payload.get("completedDescendantIds") {
        item_ids.extend(
            descendant_ids
                .as_array()
                .ok_or_else(|| "Expected completedDescendantIds array".to_string())?
                .iter()
                .cloned(),
        );
    }
    if let Some(parent_ids) = payload.get("completedParentIds") {
        item_ids.extend(
            parent_ids
                .as_array()
                .ok_or_else(|| "Expected completedParentIds array".to_string())?
                .iter()
                .cloned(),
        );
    }

    let operations = item_ids
        .iter()
        .filter_map(|item_id| item_id.as_str())
        .map(|item_id| {
            let Some((_, _, done, _, _, _)) = read_plan_item_fields(connection, item_id)? else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "patch_plan_item",
                json!({
                    "planId": required_string(payload, "planId")?,
                    "itemId": item_id,
                    "patch": { "done": done },
                }),
            )))
        })
        .collect::<Result<Vec<Option<Value>>, String>>()?
        .into_iter()
        .flatten()
        .collect::<Vec<Value>>();

    if operations.is_empty() {
        return Ok(None);
    }

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_split_plan_item_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let source_id = required_string(payload, "itemId")?;
    if plan_item_plan_id_if_exists(connection, source_id)?.as_deref()
        != Some(required_string(payload, "planId")?)
    {
        return Ok(Some(storage_operation(
            "delete_plan_item",
            json!({
                "itemId": required_string(required_value(payload, "newItem")?, "id")?
            }),
        )));
    }
    let source_snapshot = if optional_bool(payload, "moveChildrenToNewItem")?.unwrap_or(false) {
        read_plan_item_snapshot(connection, source_id)?
    } else {
        None
    };
    let new_item_id = required_string(required_value(payload, "newItem")?, "id")?;
    let mut operations = Vec::new();

    if let Some(patch_undo) = build_plan_item_patch_undo(connection, payload)? {
        operations.push(patch_undo);
    }

    if let Some(snapshot) = source_snapshot {
        if let Some(children) = snapshot.item["children"].as_array() {
            for (position, child) in children.iter().enumerate() {
                operations.push(storage_operation(
                    "insert_plan_item_at",
                    json!({
                        "planId": snapshot.plan_id,
                        "parentId": source_id,
                        "position": position,
                        "item": child,
                    }),
                ));
            }
        }
    }

    Ok(Some(storage_operation(
        "undo_split_plan_item",
        json!({ "planId": required_string(payload, "planId")?, "itemId": source_id,
            "newItemId": new_item_id, "operations": operations }),
    )))
}

fn append_completed_parent_undo_operations(
    connection: &Connection,
    payload: &Value,
    operations: &mut Vec<Value>,
) -> Result<(), String> {
    let Some(parent_ids) = payload.get("completedParentIds") else {
        return Ok(());
    };
    let plan_id = required_string(payload, "planId")?;

    for parent_id in parent_ids
        .as_array()
        .ok_or_else(|| "Expected completedParentIds array".to_string())?
    {
        let parent_id = parent_id
            .as_str()
            .ok_or_else(|| "Expected completed parent item id".to_string())?;
        let Some((_, _, done, _, _, _)) = read_plan_item_fields(connection, parent_id)? else {
            continue;
        };
        operations.push(storage_operation(
            "patch_plan_item",
            json!({
                "planId": plan_id,
                "itemId": parent_id,
                "patch": { "done": done },
            }),
        ));
    }

    Ok(())
}

fn build_backspace_plan_item_at_start_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    match required_string(payload, "action")? {
        "delete_previous" => {
            let Some(snapshot) =
                read_plan_item_snapshot(connection, required_string(payload, "previousId")?)?
            else {
                return Ok(None);
            };

            let mut operations = vec![storage_operation(
                "insert_plan_item_at",
                json!({
                    "planId": snapshot.plan_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                    "item": snapshot.item,
                }),
            )];
            append_completed_parent_undo_operations(connection, payload, &mut operations)?;

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        "merge" => {
            let Some(current_snapshot) =
                read_plan_item_snapshot(connection, required_string(payload, "itemId")?)?
            else {
                return Ok(None);
            };
            let patch_payload = json!({
                "planId": required_string(payload, "planId")?,
                "itemId": required_string(payload, "previousId")?,
                "patch": required_value(payload, "patch")?,
            });
            let mut operations = vec![storage_operation(
                "insert_plan_item_at",
                json!({
                    "planId": current_snapshot.plan_id,
                    "parentId": current_snapshot.parent_id,
                    "position": current_snapshot.position,
                    "item": current_snapshot.item,
                }),
            )];

            if let Some(patch_undo) = build_plan_item_patch_undo(connection, &patch_payload)? {
                operations.push(patch_undo);
            }
            append_completed_parent_undo_operations(connection, payload, &mut operations)?;

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        other => Err(format!("Unsupported backspace action: {other}")),
    }
}

fn build_delete_plan_items_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let mut operations = Vec::new();

    for item_id in required_array(payload, "itemIds")? {
        let Some(item_id) = item_id.as_str() else {
            return Err("Expected string item id".to_string());
        };
        let Some(snapshot) = read_plan_item_snapshot(connection, item_id)? else {
            continue;
        };

        operations.push(storage_operation(
            "insert_plan_item_at",
            json!({
                "planId": snapshot.plan_id,
                "parentId": snapshot.parent_id,
                "position": snapshot.position,
                "item": snapshot.item,
            }),
        ));
    }

    append_completed_parent_undo_operations(connection, payload, &mut operations)?;

    if operations.is_empty() {
        return Ok(None);
    }

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_outdent_plan_item_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let item_id = required_string(payload, "itemId")?;
    let Some(snapshot) = read_plan_item_snapshot(connection, item_id)? else {
        return Ok(None);
    };
    let Some(parent_id) = snapshot.parent_id.clone() else {
        return Ok(None);
    };

    let siblings = plan_item_sibling_ids(connection, &snapshot.plan_id, Some(&parent_id))?;
    let Some(source_index) = siblings.iter().position(|id| id == item_id) else {
        return Ok(None);
    };

    let mut operations = vec![storage_operation(
        "move_plan_item_to_position",
        json!({
            "itemId": item_id,
            "planId": snapshot.plan_id,
            "parentId": snapshot.parent_id,
            "position": snapshot.position,
        }),
    )];

    for (offset, sibling_id) in siblings[source_index + 1..].iter().enumerate() {
        operations.push(storage_operation(
            "move_plan_item_to_position",
            json!({
                "itemId": sibling_id,
                "planId": required_string(payload, "planId")?,
                "parentId": parent_id,
                "position": snapshot.position + 1 + offset as i64,
            }),
        ));
    }

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_outdent_plan_items_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let plan_id = required_string(payload, "planId")?;
    let mut seen: Vec<String> = Vec::new();
    let mut snapshots: Vec<PlanItemSnapshot> = Vec::new();

    // Each outdent promotes a selected root and absorbs the siblings that follow
    // it, so restoring every selected root together with its following siblings
    // back to their original parent and position rebuilds the pre-outdent tree.
    for item_id in required_array(payload, "itemIds")? {
        let Some(item_id) = item_id.as_str() else {
            return Err("Expected string item id".to_string());
        };
        let Some(snapshot) = read_plan_item_snapshot(connection, item_id)? else {
            continue;
        };
        if snapshot.plan_id != plan_id {
            continue;
        }
        let Some(parent_id) = snapshot.parent_id.clone() else {
            continue;
        };

        let siblings = plan_item_sibling_ids(connection, &snapshot.plan_id, Some(&parent_id))?;
        let Some(source_index) = siblings.iter().position(|id| id == item_id) else {
            continue;
        };

        for sibling_id in &siblings[source_index..] {
            if seen.iter().any(|id| id == sibling_id) {
                continue;
            }
            seen.push(sibling_id.clone());

            if let Some(sibling_snapshot) = read_plan_item_snapshot(connection, sibling_id)? {
                snapshots.push(sibling_snapshot);
            }
        }
    }

    if snapshots.is_empty() {
        return Ok(None);
    }

    // Restore parent by parent in ascending position so each sibling lands at its
    // original index as the list is rebuilt.
    snapshots.sort_by(|a, b| {
        a.plan_id
            .cmp(&b.plan_id)
            .then(a.parent_id.cmp(&b.parent_id))
            .then(a.position.cmp(&b.position))
    });

    let operations = snapshots
        .into_iter()
        .map(|snapshot| {
            Ok(storage_operation(
                "move_plan_item_to_position",
                json!({
                    "itemId": required_string(&snapshot.item, "id")?,
                    "planId": snapshot.plan_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            ))
        })
        .collect::<Result<Vec<Value>, String>>()?;

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_move_plan_items_within_level_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let mut snapshots = Vec::new();
    let restore_from_end = optional_string(payload, "direction")?.as_deref() == Some("up");

    for item_id in required_array(payload, "itemIds")? {
        let Some(item_id) = item_id.as_str() else {
            return Err("Expected string item id".to_string());
        };
        let Some(snapshot) = read_plan_item_snapshot(connection, item_id)? else {
            continue;
        };

        snapshots.push(snapshot);
    }

    snapshots.sort_by(|a, b| {
        a.plan_id
            .cmp(&b.plan_id)
            .then(a.parent_id.cmp(&b.parent_id))
            .then_with(|| {
                if restore_from_end {
                    b.position.cmp(&a.position)
                } else {
                    a.position.cmp(&b.position)
                }
            })
    });

    if snapshots.is_empty() {
        return Ok(None);
    }

    let operations = snapshots
        .into_iter()
        .map(|snapshot| {
            Ok(storage_operation(
                "move_plan_item_to_position",
                json!({
                    "itemId": required_string(&snapshot.item, "id")?,
                    "planId": snapshot.plan_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            ))
        })
        .collect::<Result<Vec<Value>, String>>()?;

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_delete_template_items_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let mut operations = Vec::new();

    for item_id in required_array(payload, "itemIds")? {
        let Some(item_id) = item_id.as_str() else {
            return Err("Expected string item id".to_string());
        };
        let Some(snapshot) = read_template_item_snapshot(connection, item_id)? else {
            continue;
        };

        operations.push(storage_operation(
            "insert_template_item_at",
            json!({
                "templateId": snapshot.template_id,
                "parentId": snapshot.parent_id,
                "position": snapshot.position,
                "item": snapshot.item,
            }),
        ));
    }

    if operations.is_empty() {
        return Ok(None);
    }

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_template_item_patch_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let item_id = required_string(payload, "itemId")?;
    let patch = required_value(payload, "patch")?;
    let Some((start_minutes, end_minutes, time_hidden)) =
        read_template_item_fields(connection, item_id)?
    else {
        return Ok(None);
    };

    let mut inverse_patch = Map::new();
    if patch_has_key(patch, "startMinutes") {
        inverse_patch.insert("startMinutes".into(), json!(start_minutes));
    }
    if patch_has_key(patch, "endMinutes") {
        inverse_patch.insert("endMinutes".into(), json!(end_minutes));
    }
    if patch_has_key(patch, "timeHidden") {
        inverse_patch.insert("timeHidden".into(), json!(time_hidden));
    }

    if inverse_patch.is_empty() {
        return Ok(None);
    }

    Ok(Some(storage_operation(
        "patch_template_item",
        json!({
            "templateId": required_string(payload, "templateId")?,
            "itemId": item_id,
            "patch": Value::Object(inverse_patch),
        }),
    )))
}

fn build_move_template_items_within_level_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let mut snapshots = Vec::new();
    let restore_from_end = optional_string(payload, "direction")?.as_deref() == Some("up");

    for item_id in required_array(payload, "itemIds")? {
        let Some(item_id) = item_id.as_str() else {
            return Err("Expected string item id".to_string());
        };
        let Some(snapshot) = read_template_item_snapshot(connection, item_id)? else {
            continue;
        };

        snapshots.push(snapshot);
    }

    snapshots.sort_by(|a, b| {
        a.template_id
            .cmp(&b.template_id)
            .then(a.parent_id.cmp(&b.parent_id))
            .then_with(|| {
                if restore_from_end {
                    b.position.cmp(&a.position)
                } else {
                    a.position.cmp(&b.position)
                }
            })
    });

    if snapshots.is_empty() {
        return Ok(None);
    }

    let operations = snapshots
        .into_iter()
        .map(|snapshot| {
            Ok(storage_operation(
                "move_template_item_to_position",
                json!({
                    "itemId": required_string(&snapshot.item, "id")?,
                    "templateId": snapshot.template_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            ))
        })
        .collect::<Result<Vec<Value>, String>>()?;

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_template_option_patch_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let option_id = required_string(payload, "optionId")?;
    let patch = required_value(payload, "patch")?;
    let Some((text, html, probability)) = read_template_option_fields(connection, option_id)?
    else {
        return Ok(None);
    };

    let mut inverse_patch = Map::new();
    if patch_has_key(patch, "text") {
        inverse_patch.insert("text".into(), json!(text));
    }
    if patch_has_key(patch, "html") {
        inverse_patch.insert("html".into(), json!(html));
    }
    if patch_has_key(patch, "probability") {
        inverse_patch.insert("probability".into(), json!(probability));
    }

    if inverse_patch.is_empty() {
        return Ok(None);
    }

    Ok(Some(storage_operation(
        "patch_template_option",
        json!({
            "templateId": required_string(payload, "templateId")?,
            "itemId": required_string(payload, "itemId")?,
            "optionId": option_id,
            "patch": Value::Object(inverse_patch),
        }),
    )))
}

fn build_split_template_item_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let new_item_id = required_string(required_value(payload, "newItem")?, "id")?;
    let mut operations = Vec::new();

    if let Some(patch_undo) = build_template_option_patch_undo(connection, payload)? {
        operations.push(patch_undo);
    }

    Ok(Some(storage_operation(
        "undo_split_template_item",
        json!({ "templateId": required_string(payload, "templateId")?,
            "itemId": required_string(payload, "itemId")?, "newItemId": new_item_id,
            "operations": operations }),
    )))
}

fn build_backspace_template_option_at_start_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    match required_string(payload, "action")? {
        "delete_previous_item" => {
            let Some(snapshot) = read_template_item_snapshot(
                connection,
                required_string(payload, "previousItemId")?,
            )?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "insert_template_item_at",
                json!({
                    "templateId": snapshot.template_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                    "item": snapshot.item,
                }),
            )))
        }
        "delete_previous_option" => {
            let Some(snapshot) = read_template_option_snapshot(
                connection,
                required_string(payload, "previousOptionId")?,
            )?
            else {
                return Ok(None);
            };

            Ok(Some(storage_operation(
                "insert_template_option_at",
                json!({
                    "itemId": snapshot.item_id,
                    "position": snapshot.position,
                    "option": snapshot.option,
                }),
            )))
        }
        "merge" => {
            let current_item_id = required_string(payload, "itemId")?;
            let current_option_id = required_string(payload, "optionId")?;
            let previous_item_id = required_string(payload, "previousItemId")?;
            let patch_payload = json!({
                "templateId": required_string(payload, "templateId")?,
                "itemId": previous_item_id,
                "optionId": required_string(payload, "previousOptionId")?,
                "patch": required_value(payload, "patch")?,
            });
            let mut operations = Vec::new();

            if current_item_id == previous_item_id {
                let Some(snapshot) = read_template_option_snapshot(connection, current_option_id)?
                else {
                    return Ok(None);
                };
                operations.push(storage_operation(
                    "insert_template_option_at",
                    json!({
                        "itemId": snapshot.item_id,
                        "position": snapshot.position,
                        "option": snapshot.option,
                    }),
                ));
            } else {
                let Some(snapshot) = read_template_item_snapshot(connection, current_item_id)?
                else {
                    return Ok(None);
                };
                operations.push(storage_operation(
                    "insert_template_item_at",
                    json!({
                        "templateId": snapshot.template_id,
                        "parentId": snapshot.parent_id,
                        "position": snapshot.position,
                        "item": snapshot.item,
                    }),
                ));
            }

            if let Some(patch_undo) = build_template_option_patch_undo(connection, &patch_payload)?
            {
                operations.push(patch_undo);
            }

            Ok(Some(storage_operation(
                "batch",
                json!({ "operations": operations }),
            )))
        }
        other => Err(format!("Unsupported template backspace action: {other}")),
    }
}

fn build_outdent_template_item_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let item_id = required_string(payload, "itemId")?;
    let Some(snapshot) = read_template_item_snapshot(connection, item_id)? else {
        return Ok(None);
    };
    let Some(parent_id) = snapshot.parent_id.clone() else {
        return Ok(None);
    };

    let siblings = template_item_sibling_ids(connection, &snapshot.template_id, Some(&parent_id))?;
    let Some(source_index) = siblings.iter().position(|id| id == item_id) else {
        return Ok(None);
    };

    let mut operations = vec![storage_operation(
        "move_template_item_to_position",
        json!({
            "itemId": item_id,
            "templateId": snapshot.template_id,
            "parentId": snapshot.parent_id,
            "position": snapshot.position,
        }),
    )];

    for (offset, sibling_id) in siblings[source_index + 1..].iter().enumerate() {
        operations.push(storage_operation(
            "move_template_item_to_position",
            json!({
                "itemId": sibling_id,
                "templateId": required_string(payload, "templateId")?,
                "parentId": parent_id,
                "position": snapshot.position + 1 + offset as i64,
            }),
        ));
    }

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn build_outdent_template_items_undo(
    connection: &Connection,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let template_id = required_string(payload, "templateId")?;
    let mut seen: Vec<String> = Vec::new();
    let mut snapshots: Vec<TemplateItemSnapshot> = Vec::new();

    for item_id in required_array(payload, "itemIds")? {
        let Some(item_id) = item_id.as_str() else {
            return Err("Expected string item id".to_string());
        };
        let Some(snapshot) = read_template_item_snapshot(connection, item_id)? else {
            continue;
        };
        if snapshot.template_id != template_id {
            continue;
        }
        let Some(parent_id) = snapshot.parent_id.clone() else {
            continue;
        };

        let siblings =
            template_item_sibling_ids(connection, &snapshot.template_id, Some(&parent_id))?;
        let Some(source_index) = siblings.iter().position(|id| id == item_id) else {
            continue;
        };

        for sibling_id in &siblings[source_index..] {
            if seen.iter().any(|id| id == sibling_id) {
                continue;
            }
            seen.push(sibling_id.clone());

            if let Some(sibling_snapshot) = read_template_item_snapshot(connection, sibling_id)? {
                snapshots.push(sibling_snapshot);
            }
        }
    }

    if snapshots.is_empty() {
        return Ok(None);
    }

    snapshots.sort_by(|a, b| {
        a.template_id
            .cmp(&b.template_id)
            .then(a.parent_id.cmp(&b.parent_id))
            .then(a.position.cmp(&b.position))
    });

    let operations = snapshots
        .into_iter()
        .map(|snapshot| {
            Ok(storage_operation(
                "move_template_item_to_position",
                json!({
                    "itemId": required_string(&snapshot.item, "id")?,
                    "templateId": snapshot.template_id,
                    "parentId": snapshot.parent_id,
                    "position": snapshot.position,
                }),
            ))
        })
        .collect::<Result<Vec<Value>, String>>()?;

    Ok(Some(storage_operation(
        "batch",
        json!({ "operations": operations }),
    )))
}

fn storage_operation(operation_type: &str, payload: Value) -> Value {
    storage_operation_with_timestamp(operation_type, payload, &current_timestamp())
}

fn storage_operation_with_timestamp(
    operation_type: &str,
    payload: Value,
    timestamp: &str,
) -> Value {
    json!({
        "id": format!("storage_{}_{}", operation_type, current_timestamp_ms()),
        "deviceId": "storage",
        "sequence": 0,
        "type": operation_type,
        "timestamp": timestamp,
        "payload": payload,
    })
}

fn history_entry_for_operation(
    connection: &Connection,
    operation_id: &str,
) -> Result<Option<HistoryEntry>, String> {
    read_history_entry(
        connection,
        "
          select id, operation_id, undo_operation_json, redo_operation_json
          from history_entries
          where operation_id = ?1
        ",
        params![operation_id],
    )
}

fn latest_undoable_history_entry(connection: &Connection) -> Result<Option<HistoryEntry>, String> {
    read_history_entry(
        connection,
        "
          select id, operation_id, undo_operation_json, redo_operation_json
          from history_entries
          where undone = 0
            and json_extract(redo_operation_json, '$.type') != 'set_active_plan_date'
          order by sequence desc, updated_at_ms desc, id desc
          limit 1
        ",
        [],
    )
}

fn latest_redoable_history_entry(connection: &Connection) -> Result<Option<HistoryEntry>, String> {
    read_history_entry(
        connection,
        "
          select id, operation_id, undo_operation_json, redo_operation_json
          from history_entries
          where undone != 0
            and json_extract(redo_operation_json, '$.type') != 'set_active_plan_date'
          order by updated_at_ms desc, sequence desc, id desc
          limit 1
        ",
        [],
    )
}

fn read_history_entry<P: rusqlite::Params>(
    connection: &Connection,
    sql: &str,
    params: P,
) -> Result<Option<HistoryEntry>, String> {
    connection
        .query_row(sql, params, |row| {
            let undo_json: String = row.get(2)?;
            let redo_json: String = row.get(3)?;
            let undo_operation = serde_json::from_str::<Value>(&undo_json).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    2,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            let redo_operation = serde_json::from_str::<Value>(&redo_json).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    3,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;

            Ok(HistoryEntry {
                id: row.get(0)?,
                operation_id: row.get(1)?,
                undo_operation,
                redo_operation,
            })
        })
        .optional()
        .map_err(|error| error.to_string())
}

fn upsert_history_entry(
    connection: &Connection,
    operation: &Value,
    undo_operation: &Value,
) -> Result<(), String> {
    let now = current_timestamp_ms();
    // Only the local undo record is combined. Authored operation rows remain
    // immutable, and replay uses the existing batch primitive on every client.
    if let Some(group) = operation["payload"]["historyGroup"].as_str() {
        if let Some(previous) = latest_undoable_history_entry(connection)? {
            if previous.redo_operation["payload"]["historyGroup"].as_str() == Some(group)
                && previous.redo_operation["deviceId"] == operation["deviceId"]
                && previous.redo_operation["sequence"].as_i64()
                    == required_i64(operation, "sequence")?.checked_sub(1)
            {
                let undo = history_batch(undo_operation, &previous.undo_operation);
                let mut redo = operation.clone();
                redo["type"] = json!("batch");
                redo["payload"] =
                    history_batch(&previous.redo_operation, operation)["payload"].clone();
                redo["payload"]["historyGroup"] = json!(group);
                redo["payload"]["action"] = json!(operation_action(operation));
                connection
                    .execute(
                        "update history_entries set operation_id = ?1, sequence = ?2,
                     undo_operation_json = ?3, redo_operation_json = ?4, updated_at_ms = ?5
                     where id = ?6",
                        params![
                            required_string(operation, "id")?,
                            required_i64(operation, "sequence")?,
                            undo.to_string(),
                            redo.to_string(),
                            now,
                            previous.id
                        ],
                    )
                    .map_err(|error| error.to_string())?;
                return Ok(());
            }
        }
    }
    connection
        .execute(
            "
        insert into history_entries (
          id, operation_id, device_id, sequence, undo_operation_json, redo_operation_json,
          undone, created_at_ms, updated_at_ms
        )
        values (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7)
        on conflict(operation_id) do update set
          redo_operation_json = excluded.redo_operation_json,
          undone = 0,
          updated_at_ms = excluded.updated_at_ms
      ",
            params![
                format!("hist_{}", required_string(operation, "id")?),
                required_string(operation, "id")?,
                required_string(operation, "deviceId")?,
                required_i64(operation, "sequence")?,
                undo_operation.to_string(),
                operation.to_string(),
                now,
            ],
        )
        .map_err(|error| error.to_string())?;

    Ok(())
}

fn history_batch(first: &Value, second: &Value) -> Value {
    let mut operations = Vec::new();
    for operation in [first, second] {
        if operation["type"] == "batch" && operation["payload"].get("entityChanges").is_none() {
            if let Some(nested) = operation["payload"]["operations"].as_array() {
                operations.extend(nested.iter().cloned());
                continue;
            }
        }
        operations.push(operation.clone());
    }
    storage_operation("batch", json!({ "operations": operations }))
}

fn operation_action(operation: &Value) -> &str {
    let kind = operation
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if kind == "apply_entity_changes" || kind == "batch" {
        operation
            .get("payload")
            .and_then(|payload| payload.get("action"))
            .and_then(Value::as_str)
            .unwrap_or(kind)
    } else {
        kind
    }
}

fn destructive_history_operation(operation: &Value) -> bool {
    let operation_type = operation_action(operation);
    operation_type.starts_with("delete_")
        || operation_type.starts_with("backspace_")
        || operation_type.starts_with("paste_")
        || matches!(
            operation_type,
            "generate_plan" | "regenerate_plan" | "generate_list"
        )
}

fn prune_history_entries(connection: &Connection, now_ms: i64) -> Result<i64, String> {
    let mut statement = connection
        .prepare(
            "select id, undo_operation_json, redo_operation_json, created_at_ms
             from history_entries
             order by updated_at_ms desc, sequence desc, id desc",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    drop(statement);

    let mut extension_bytes = 0usize;
    let mut remove = Vec::new();
    for (index, (id, undo_json, redo_json, created_at_ms)) in rows.into_iter().enumerate() {
        if index < HISTORY_RECENT_LIMIT {
            continue;
        }
        let operation = serde_json::from_str::<Value>(&redo_json).unwrap_or(Value::Null);
        let bytes = undo_json.len().saturating_add(redo_json.len());
        let within_retention =
            now_ms.saturating_sub(created_at_ms) <= HISTORY_DESTRUCTIVE_RETENTION_MS;
        let fits_extension =
            extension_bytes.saturating_add(bytes) <= HISTORY_RECOVERY_EXTENSION_BYTES;
        if destructive_history_operation(&operation) && within_retention && fits_extension {
            extension_bytes = extension_bytes.saturating_add(bytes);
        } else {
            remove.push(id);
        }
    }

    let mut deleted = 0i64;
    let mut delete = connection
        .prepare("delete from history_entries where id = ?1")
        .map_err(|error| error.to_string())?;
    for id in remove {
        deleted += delete
            .execute(params![id])
            .map_err(|error| error.to_string())? as i64;
    }
    Ok(deleted)
}

fn append_history_action_operation(
    connection: &Connection,
    operation_type: &str,
    history_entry_id: &str,
    nested_operation: &Value,
) -> Result<(), String> {
    let device_id =
        metadata_value(connection, "device_id")?.unwrap_or_else(|| "device_local".into());
    let sequence = metadata_value(connection, "local_sequence")?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0)
        + 1;
    let timestamp = current_timestamp();
    let operation = json!({
        "id": format!("op_{}_{}", device_id, sequence),
        "deviceId": device_id,
        "sequence": sequence,
        "type": operation_type,
        "timestamp": timestamp,
        "payload": {
            "historyEntryId": history_entry_id,
            "operation": nested_operation,
        },
    });

    let operation = sync::local_operation_with_causal_timestamp(connection, &operation)
        .map_err(sync::Error::into_string)?;
    upsert_operation(connection, &operation)?;
    set_metadata(
        connection,
        "device_id",
        required_string(&operation, "deviceId")?,
    )?;
    set_metadata(connection, "local_sequence", &sequence.to_string())
}

fn set_history_undone(
    connection: &Connection,
    history_entry_id: &str,
    undone: bool,
) -> Result<(), String> {
    connection
        .execute(
            "
        update history_entries
        set undone = ?1, updated_at_ms = ?2
        where id = ?3
      ",
            params![
                if undone { 1 } else { 0 },
                current_timestamp_ms(),
                history_entry_id
            ],
        )
        .map_err(|error| error.to_string())?;

    Ok(())
}

fn set_metadata(connection: &Connection, key: &str, value: &str) -> Result<(), String> {
    connection
        .execute(
            "
        insert into metadata (key, value)
        values (?1, ?2)
        on conflict(key) do update set value = excluded.value
      ",
            params![key, value],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn delete_metadata(connection: &Connection, key: &str) -> Result<(), String> {
    connection
        .execute("delete from metadata where key = ?1", params![key])
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn upsert_operation(connection: &Connection, operation: &Value) -> Result<(), String> {
    connection
        .execute(
            "
        insert into operations (id, device_id, sequence, type, timestamp, payload_json)
        values (?1, ?2, ?3, ?4, ?5, ?6)
        on conflict(id) do update set
          device_id = excluded.device_id,
          sequence = excluded.sequence,
          type = excluded.type,
          timestamp = excluded.timestamp,
          payload_json = excluded.payload_json
      ",
            params![
                required_string(operation, "id")?,
                required_string(operation, "deviceId")?,
                required_i64(operation, "sequence")?,
                required_string(operation, "type")?,
                required_string(operation, "timestamp")?,
                required_value(operation, "payload")?.to_string()
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn insert_template(connection: &Connection, template: &Value, position: i64) -> Result<(), String> {
    let template_id = required_string(template, "id")?;
    connection
        .execute(
            "
        insert into templates (id, name, created_at, updated_at, position)
        values (?1, ?2, ?3, ?4, ?5)
        on conflict(id) do update set
          name = excluded.name,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          position = excluded.position
      ",
            params![
                template_id,
                required_string(template, "name")?,
                required_string(template, "createdAt")?,
                required_string(template, "updatedAt")?,
                position
            ],
        )
        .map_err(|error| error.to_string())?;

    for (item_position, item) in required_array(template, "items")?.iter().enumerate() {
        insert_template_item(connection, template_id, None, item, item_position as i64)?;
    }

    Ok(())
}

fn move_template_row(
    connection: &Connection,
    source_id: &str,
    target_id: &str,
    placement: &str,
) -> Result<(), String> {
    if source_id == target_id {
        return Ok(());
    }

    let mut ids = template_ids(connection)?;
    let Some(source_index) = ids.iter().position(|id| id == source_id) else {
        return Ok(());
    };
    if !ids.iter().any(|id| id == target_id) {
        return Ok(());
    }

    let source = ids.remove(source_index);
    let target_index = ids
        .iter()
        .position(|id| id == target_id)
        .expect("target checked before source removal");
    let insertion_index = match placement {
        "before" => target_index,
        "after" => target_index + 1,
        _ => return Err(format!("Unsupported template placement: {placement}")),
    };
    ids.insert(insertion_index, source);
    rewrite_template_positions(connection, &ids)
}

fn move_template_to_position_row(
    connection: &Connection,
    template_id: &str,
    position: i64,
) -> Result<(), String> {
    let mut ids = template_ids(connection)?;
    let Some(source_index) = ids.iter().position(|id| id == template_id) else {
        return Ok(());
    };

    let source = ids.remove(source_index);
    let insertion_index = usize::try_from(position).unwrap_or(0).min(ids.len());
    ids.insert(insertion_index, source);
    rewrite_template_positions(connection, &ids)
}

fn template_ids(connection: &Connection) -> Result<Vec<String>, String> {
    let mut statement = connection
        .prepare("select id from templates order by position, id")
        .map_err(|error| error.to_string())?;
    let ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(ids)
}

fn insert_template_item(
    connection: &Connection,
    template_id: &str,
    parent_id: Option<&str>,
    item: &Value,
    position: i64,
) -> Result<(), String> {
    let template_exists = connection
        .query_row(
            "select 1 from templates where id = ?1",
            params![template_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some();
    if !template_exists {
        return Ok(());
    }
    if let Some(parent_id) = parent_id {
        if template_item_template_id_if_exists(connection, parent_id)?.as_deref()
            != Some(template_id)
        {
            return Ok(());
        }
    }

    let item_id = required_string(item, "id")?;
    connection
        .execute(
            "
        insert into template_items (id, template_id, parent_id, start_minutes, end_minutes, time_hidden, position)
        values (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        on conflict(id) do update set
          template_id = excluded.template_id,
          parent_id = excluded.parent_id,
          start_minutes = excluded.start_minutes,
          end_minutes = excluded.end_minutes,
          time_hidden = excluded.time_hidden,
          position = excluded.position
      ",
            params![
                item_id,
                template_id,
                parent_id,
                optional_i64(item, "startMinutes")?,
                optional_i64(item, "endMinutes")?,
                optional_bool(item, "timeHidden")?.map(|value| if value { 1 } else { 0 }),
                position
            ],
        )
        .map_err(|error| error.to_string())?;

    for (option_position, option) in required_array(item, "options")?.iter().enumerate() {
        insert_template_option(connection, item_id, option, option_position as i64)?;
    }

    for (child_position, child) in required_array(item, "children")?.iter().enumerate() {
        insert_template_item(
            connection,
            template_id,
            Some(item_id),
            child,
            child_position as i64,
        )?;
    }

    Ok(())
}

fn insert_template_option(
    connection: &Connection,
    item_id: &str,
    option: &Value,
    position: i64,
) -> Result<(), String> {
    if template_item_template_id_if_exists(connection, item_id)?.is_none() {
        return Ok(());
    }

    let text = required_string(option, "text")?;
    let html = optional_string(option, "html")?.unwrap_or_else(|| text.to_string());

    connection
        .execute(
            "
        insert into template_options (id, item_id, text, html, probability, position)
        values (?1, ?2, ?3, ?4, ?5, ?6)
        on conflict(id) do update set
          item_id = excluded.item_id,
          text = excluded.text,
          html = excluded.html,
          probability = excluded.probability,
          position = excluded.position
      ",
            params![
                required_string(option, "id")?,
                item_id,
                text,
                html,
                number_value(option, "probability")?,
                position
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn insert_plan(connection: &Connection, plan: &Value) -> Result<(), String> {
    let plan_id = required_string(plan, "id")?;
    let daily_reminder = optional_string(plan, "dailyReminder")?
        .unwrap_or_else(|| DEFAULT_DAILY_REMINDER.to_string());
    connection
        .execute(
            "
        insert into plans (id, date, title, daily_reminder, generated_from_template_id, created_at)
        values (?1, ?2, ?3, ?4, ?5, ?6)
        on conflict(id) do update set
          date = excluded.date,
          title = excluded.title,
          daily_reminder = excluded.daily_reminder,
          generated_from_template_id = excluded.generated_from_template_id,
          created_at = excluded.created_at
      ",
            params![
                plan_id,
                required_string(plan, "date")?,
                required_string(plan, "title")?,
                daily_reminder,
                optional_string(plan, "generatedFromTemplateId")?,
                required_string(plan, "createdAt")?,
            ],
        )
        .map_err(|error| error.to_string())?;

    for (position, item) in required_array(plan, "items")?.iter().enumerate() {
        insert_plan_item(connection, plan_id, None, item, position as i64)?;
    }

    Ok(())
}

fn insert_plan_item(
    connection: &Connection,
    plan_id: &str,
    parent_id: Option<&str>,
    item: &Value,
    position: i64,
) -> Result<(), String> {
    let Some(resolved) = plan_regeneration::resolve(connection, plan_id, None)? else {
        return Ok(());
    };
    let plan_id = resolved.as_str();
    let parent_id = match parent_id {
        Some(parent)
            if plan_item_plan_id_if_exists(connection, parent)?.as_deref() == Some(plan_id) =>
        {
            Some(parent)
        }
        _ => None,
    };

    let item_id = required_string(item, "id")?;
    connection
        .execute(
            "
        insert into plan_items (
          id, plan_id, parent_id, position, text, html, done, start_minutes, end_minutes, time_hidden
        )
        values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        on conflict(id) do update set
          plan_id = excluded.plan_id,
          parent_id = excluded.parent_id,
          position = excluded.position,
          text = excluded.text,
          html = excluded.html,
          done = excluded.done,
          start_minutes = excluded.start_minutes,
          end_minutes = excluded.end_minutes,
          time_hidden = excluded.time_hidden
      ",
            params![
                item_id,
                plan_id,
                parent_id,
                position,
                required_string(item, "text")?,
                required_string(item, "html")?,
                if bool_value(item, "done")? { 1 } else { 0 },
                optional_i64(item, "startMinutes")?,
                optional_i64(item, "endMinutes")?,
                optional_bool(item, "timeHidden")?.map(|value| if value { 1 } else { 0 }),
            ],
        )
        .map_err(|error| error.to_string())?;

    for (child_position, child) in required_array(item, "children")?.iter().enumerate() {
        insert_plan_item(
            connection,
            plan_id,
            Some(item_id),
            child,
            child_position as i64,
        )?;
    }

    Ok(())
}

fn patch_plan_item(connection: &Connection, payload: &Value) -> Result<(), String> {
    let item_id = required_string(payload, "itemId")?;
    plan_regeneration::restore_edited(connection, item_id)?;
    connection
        .execute(
            "delete from state_entities where collection = 'uneditedPlanItems' and entity_key = ?1",
            [item_id],
        )
        .map_err(|e| e.to_string())?;
    let patch = required_value(payload, "patch")?;

    if let Some(text) = optional_string(patch, "text")? {
        connection
            .execute(
                "update plan_items set text = ?1 where id = ?2",
                params![text, item_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if let Some(html) = optional_string(patch, "html")? {
        connection
            .execute(
                "update plan_items set html = ?1 where id = ?2",
                params![html, item_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if let Some(done) = optional_bool(patch, "done")? {
        connection
            .execute(
                "update plan_items set done = ?1 where id = ?2",
                params![if done { 1 } else { 0 }, item_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if patch_has_key(patch, "startMinutes") {
        connection
            .execute(
                "update plan_items set start_minutes = ?1 where id = ?2",
                params![optional_i64(patch, "startMinutes")?, item_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if patch_has_key(patch, "endMinutes") {
        connection
            .execute(
                "update plan_items set end_minutes = ?1 where id = ?2",
                params![optional_i64(patch, "endMinutes")?, item_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if patch_has_key(patch, "timeHidden") {
        connection
            .execute(
                "update plan_items set time_hidden = ?1 where id = ?2",
                params![
                    optional_bool(patch, "timeHidden")?.map(|value| if value { 1 } else { 0 }),
                    item_id
                ],
            )
            .map_err(|error| error.to_string())?;
    }

    complete_plan_item_descendants(connection, payload)?;
    complete_plan_item_parents(connection, payload)
}

fn complete_plan_item_descendants(connection: &Connection, payload: &Value) -> Result<(), String> {
    let Some(descendant_ids) = payload.get("completedDescendantIds") else {
        return Ok(());
    };

    for descendant_id in descendant_ids
        .as_array()
        .ok_or_else(|| "Expected completedDescendantIds array".to_string())?
    {
        connection
            .execute(
                "update plan_items set done = 1 where id = ?1",
                params![descendant_id
                    .as_str()
                    .ok_or_else(|| "Expected completed descendant item id".to_string())?],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn complete_plan_item_parents(connection: &Connection, payload: &Value) -> Result<(), String> {
    let Some(parent_ids) = payload.get("completedParentIds") else {
        return Ok(());
    };

    for parent_id in parent_ids
        .as_array()
        .ok_or_else(|| "Expected completedParentIds array".to_string())?
    {
        connection
            .execute(
                "update plan_items set done = 1 where id = ?1",
                params![parent_id
                    .as_str()
                    .ok_or_else(|| "Expected completed parent item id".to_string())?],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn split_plan_item_row(connection: &Connection, payload: &Value) -> Result<(), String> {
    let plan_id = required_string(payload, "planId")?;
    let source_id = required_string(payload, "itemId")?;
    if plan_item_plan_id_if_exists(connection, source_id)?.as_deref() != Some(plan_id) {
        // The anchor determines placement, not whether the independently named
        // new task exists. Protocol 7 makes this replay rule identical on peers.
        return insert_plan_item(
            connection,
            plan_id,
            None,
            required_value(payload, "newItem")?,
            next_plan_item_position(connection, plan_id, None)?,
        );
    }
    let move_children_to_new_item =
        optional_bool(payload, "moveChildrenToNewItem")?.unwrap_or(false);
    let child_ids = if move_children_to_new_item {
        plan_item_sibling_ids(connection, plan_id, Some(source_id))?
    } else {
        Vec::new()
    };

    patch_plan_item(connection, payload)?;

    let new_item = required_value(payload, "newItem")?;
    let new_item_id = required_string(new_item, "id")?;
    let placement = optional_string(payload, "placement")?.unwrap_or_else(|| "after".to_string());

    if placement == "firstChild" {
        let mut children = plan_item_sibling_ids(connection, plan_id, Some(source_id))?;
        children.retain(|id| id != new_item_id);
        children.insert(0, new_item_id.to_string());
        insert_plan_item(connection, plan_id, Some(source_id), new_item, 0)?;
        return rewrite_plan_item_positions(connection, &children);
    }

    let insert_offset = match placement.as_str() {
        "before" => 0,
        "after" => 1,
        other => return Err(format!("Unsupported split placement: {other}")),
    };
    let parent_id = plan_item_parent_id(connection, source_id)?;
    let mut siblings = plan_item_sibling_ids(connection, plan_id, parent_id.as_deref())?;
    let source_index = siblings
        .iter()
        .position(|id| id == source_id)
        .ok_or_else(|| "Split source is not in its sibling list".to_string())?;
    let insert_index = source_index + insert_offset;

    siblings.retain(|id| id != new_item_id);
    siblings.insert(insert_index, new_item_id.to_string());
    insert_plan_item(
        connection,
        plan_id,
        parent_id.as_deref(),
        new_item,
        insert_index as i64,
    )?;

    if move_children_to_new_item {
        for (position, child_id) in child_ids.iter().enumerate() {
            connection
                .execute(
                    "
                    update plan_items
                    set parent_id = ?1, position = ?2
                    where id = ?3
                    ",
                    params![new_item_id, position as i64, child_id],
                )
                .map_err(|error| error.to_string())?;
        }
    }

    rewrite_plan_item_positions(connection, &siblings)
}

fn backspace_plan_item_at_start_row(
    connection: &Connection,
    payload: &Value,
) -> Result<(), String> {
    match required_string(payload, "action")? {
        "delete_previous" => {
            plan_regeneration::forget_deleted(connection, required_string(payload, "previousId")?)?;
            connection
                .execute(
                    "delete from plan_items where id = ?1",
                    params![required_string(payload, "previousId")?],
                )
                .map_err(|error| error.to_string())?;
            Ok(())
        }
        "merge" => {
            let plan_id = required_string(payload, "planId")?;
            let item_id = required_string(payload, "itemId")?;
            let previous_id = required_string(payload, "previousId")?;
            patch_plan_item(
                connection,
                &json!({
                    "planId": plan_id,
                    "itemId": previous_id,
                    "patch": required_value(payload, "patch")?,
                }),
            )?;

            let child_ids = plan_item_sibling_ids(connection, plan_id, Some(item_id))?;
            let next_position = next_plan_item_position(connection, plan_id, Some(previous_id))?;

            for (index, child_id) in child_ids.iter().enumerate() {
                connection
                    .execute(
                        "
                        update plan_items
                        set parent_id = ?1, position = ?2
                        where id = ?3
                        ",
                        params![previous_id, next_position + index as i64, child_id],
                    )
                    .map_err(|error| error.to_string())?;
            }

            plan_regeneration::forget_row(connection, item_id)?;
            connection
                .execute("delete from plan_items where id = ?1", params![item_id])
                .map_err(|error| error.to_string())?;
            Ok(())
        }
        other => Err(format!("Unsupported backspace action: {other}")),
    }
}

fn delete_plan_item_preserving_children_row(
    connection: &Connection,
    item_id: &str,
) -> Result<(), String> {
    plan_regeneration::forget_row(connection, item_id)?;
    let Some(plan_id) = plan_item_plan_id_if_exists(connection, item_id)? else {
        return Ok(());
    };
    let parent_id = plan_item_parent_id(connection, item_id)?;
    let siblings = plan_item_sibling_ids(connection, &plan_id, parent_id.as_deref())?;
    let Some(index) = siblings.iter().position(|id| id == item_id) else {
        return Ok(());
    };
    let child_ids = plan_item_sibling_ids(connection, &plan_id, Some(item_id))?;

    if index > 0 {
        let previous_id = &siblings[index - 1];
        let mut previous_children = plan_item_sibling_ids(connection, &plan_id, Some(previous_id))?;
        let next_position = previous_children.len();

        for (offset, child_id) in child_ids.iter().enumerate() {
            connection
                .execute(
                    "update plan_items set parent_id = ?1, position = ?2 where id = ?3",
                    params![previous_id, (next_position + offset) as i64, child_id],
                )
                .map_err(|error| error.to_string())?;
        }
        previous_children.extend(child_ids);
        rewrite_plan_item_positions(connection, &previous_children)?;

        connection
            .execute("delete from plan_items where id = ?1", params![item_id])
            .map_err(|error| error.to_string())?;
        let remaining_siblings = siblings
            .into_iter()
            .filter(|id| id != item_id)
            .collect::<Vec<_>>();
        return rewrite_plan_item_positions(connection, &remaining_siblings);
    }

    for (position, child_id) in child_ids.iter().enumerate() {
        connection
            .execute(
                "update plan_items set parent_id = ?1, position = ?2 where id = ?3",
                params![parent_id, position as i64, child_id],
            )
            .map_err(|error| error.to_string())?;
    }
    connection
        .execute("delete from plan_items where id = ?1", params![item_id])
        .map_err(|error| error.to_string())?;

    let remaining_siblings = child_ids
        .into_iter()
        .chain(siblings.into_iter().skip(1))
        .collect::<Vec<_>>();
    rewrite_plan_item_positions(connection, &remaining_siblings)
}

fn delete_template_item_preserving_children_row(
    connection: &Connection,
    item_id: &str,
) -> Result<(), String> {
    let Some(template_id) = template_item_template_id_if_exists(connection, item_id)? else {
        return Ok(());
    };
    let parent_id = template_item_parent_id(connection, item_id)?;
    let siblings = template_item_sibling_ids(connection, &template_id, parent_id.as_deref())?;
    let Some(index) = siblings.iter().position(|id| id == item_id) else {
        return Ok(());
    };
    let child_ids = template_item_sibling_ids(connection, &template_id, Some(item_id))?;

    if index > 0 {
        let previous_id = &siblings[index - 1];
        let mut previous_children =
            template_item_sibling_ids(connection, &template_id, Some(previous_id))?;
        let next_position = previous_children.len();

        for (offset, child_id) in child_ids.iter().enumerate() {
            connection
                .execute(
                    "update template_items set parent_id = ?1, position = ?2 where id = ?3",
                    params![previous_id, (next_position + offset) as i64, child_id],
                )
                .map_err(|error| error.to_string())?;
        }
        previous_children.extend(child_ids);
        rewrite_template_item_positions(connection, &previous_children)?;

        connection
            .execute("delete from template_items where id = ?1", params![item_id])
            .map_err(|error| error.to_string())?;
        let remaining_siblings = siblings
            .into_iter()
            .filter(|id| id != item_id)
            .collect::<Vec<_>>();
        return rewrite_template_item_positions(connection, &remaining_siblings);
    }

    for (position, child_id) in child_ids.iter().enumerate() {
        connection
            .execute(
                "update template_items set parent_id = ?1, position = ?2 where id = ?3",
                params![parent_id, position as i64, child_id],
            )
            .map_err(|error| error.to_string())?;
    }
    connection
        .execute("delete from template_items where id = ?1", params![item_id])
        .map_err(|error| error.to_string())?;

    let remaining_siblings = child_ids
        .into_iter()
        .chain(siblings.into_iter().skip(1))
        .collect::<Vec<_>>();
    rewrite_template_item_positions(connection, &remaining_siblings)
}

fn paste_plan_items_row(
    connection: &Connection,
    plan_id: &str,
    target_id: Option<&str>,
    placement: &str,
    items: &[Value],
) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    let target_id = match target_id {
        Some(id) if plan_item_plan_id_if_exists(connection, id)?.as_deref() == Some(plan_id) => {
            Some(id)
        }
        _ => None,
    };

    let parent_id = if placement == "inside" {
        target_id.map(|id| id.to_string())
    } else if let Some(target_id) = target_id {
        plan_item_parent_id(connection, target_id)?
    } else {
        None
    };
    let mut siblings = plan_item_sibling_ids(connection, plan_id, parent_id.as_deref())?;
    let insert_index = if placement == "inside" || target_id.is_none() {
        siblings.len()
    } else {
        let target_id = target_id.unwrap_or_default();
        let target_index = siblings
            .iter()
            .position(|id| id == target_id)
            .ok_or_else(|| "Paste target is not in its sibling list".to_string())?;

        if placement == "before" || placement == "replace" {
            target_index
        } else {
            target_index + 1
        }
    };
    let item_ids = items
        .iter()
        .map(|item| required_string(item, "id").map(|id| id.to_string()))
        .collect::<Result<Vec<String>, String>>()?;

    for item_id in &item_ids {
        siblings.retain(|id| id != item_id);
    }
    if placement == "replace" {
        if let Some(target_id) = target_id {
            siblings.retain(|id| id != target_id);
        }
    }

    for (offset, item_id) in item_ids.iter().enumerate() {
        siblings.insert(insert_index + offset, item_id.clone());
    }

    if placement == "replace" {
        if let Some(target_id) = target_id {
            plan_regeneration::forget_deleted(connection, target_id)?;
            connection
                .execute("delete from plan_items where id = ?1", params![target_id])
                .map_err(|error| error.to_string())?;
        }
    }

    for (offset, item) in items.iter().enumerate() {
        insert_plan_item(
            connection,
            plan_id,
            parent_id.as_deref(),
            item,
            (insert_index + offset) as i64,
        )?;
    }

    rewrite_plan_item_positions(connection, &siblings)
}

fn paste_template_items_row(
    connection: &Connection,
    template_id: &str,
    target_id: Option<&str>,
    placement: &str,
    items: &[Value],
) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    if let Some(target_id) = target_id {
        if template_item_template_id_if_exists(connection, target_id)?.as_deref()
            != Some(template_id)
        {
            return Ok(());
        }
    }

    let parent_id = if placement == "inside" {
        target_id.map(str::to_string)
    } else if let Some(target_id) = target_id {
        template_item_parent_id(connection, target_id)?
    } else {
        None
    };
    let mut siblings = template_item_sibling_ids(connection, template_id, parent_id.as_deref())?;
    let insert_index = if placement == "inside" || target_id.is_none() {
        siblings.len()
    } else {
        let target_id = target_id.unwrap_or_default();
        let target_index = siblings
            .iter()
            .position(|id| id == target_id)
            .ok_or_else(|| "Template paste target is not in its sibling list".to_string())?;

        if placement == "before" || placement == "replace" {
            target_index
        } else {
            target_index + 1
        }
    };
    let item_ids = items
        .iter()
        .map(|item| required_string(item, "id").map(str::to_string))
        .collect::<Result<Vec<String>, String>>()?;

    for item_id in &item_ids {
        siblings.retain(|id| id != item_id);
    }
    if placement == "replace" {
        if let Some(target_id) = target_id {
            siblings.retain(|id| id != target_id);
        }
    }

    for (offset, item_id) in item_ids.iter().enumerate() {
        siblings.insert(insert_index + offset, item_id.clone());
    }

    if placement == "replace" {
        if let Some(target_id) = target_id {
            connection
                .execute(
                    "delete from template_items where id = ?1",
                    params![target_id],
                )
                .map_err(|error| error.to_string())?;
        }
    }

    for (offset, item) in items.iter().enumerate() {
        insert_template_item(
            connection,
            template_id,
            parent_id.as_deref(),
            item,
            (insert_index + offset) as i64,
        )?;
    }

    rewrite_template_item_positions(connection, &siblings)
}

fn patch_template_item(connection: &Connection, payload: &Value) -> Result<(), String> {
    let item_id = required_string(payload, "itemId")?;
    let patch = required_value(payload, "patch")?;

    if patch_has_key(patch, "startMinutes") {
        connection
            .execute(
                "update template_items set start_minutes = ?1 where id = ?2",
                params![optional_i64(patch, "startMinutes")?, item_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if patch_has_key(patch, "endMinutes") {
        connection
            .execute(
                "update template_items set end_minutes = ?1 where id = ?2",
                params![optional_i64(patch, "endMinutes")?, item_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if patch_has_key(patch, "timeHidden") {
        connection
            .execute(
                "update template_items set time_hidden = ?1 where id = ?2",
                params![
                    optional_bool(patch, "timeHidden")?.map(|value| if value { 1 } else { 0 }),
                    item_id
                ],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn patch_template_option(connection: &Connection, payload: &Value) -> Result<(), String> {
    let option_id = required_string(payload, "optionId")?;
    let patch = required_value(payload, "patch")?;

    if let Some(text) = optional_string(patch, "text")? {
        connection
            .execute(
                "update template_options set text = ?1 where id = ?2",
                params![text, option_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if let Some(html) = optional_string(patch, "html")? {
        connection
            .execute(
                "update template_options set html = ?1 where id = ?2",
                params![html, option_id],
            )
            .map_err(|error| error.to_string())?;
    }
    if patch_has_key(patch, "probability") {
        connection
            .execute(
                "update template_options set probability = ?1 where id = ?2",
                params![number_value(patch, "probability")?, option_id],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn backspace_template_option_at_start_row(
    connection: &Connection,
    payload: &Value,
) -> Result<(), String> {
    match required_string(payload, "action")? {
        "delete_previous_item" => {
            connection
                .execute(
                    "delete from template_items where id = ?1",
                    params![required_string(payload, "previousItemId")?],
                )
                .map_err(|error| error.to_string())?;
            Ok(())
        }
        "delete_previous_option" => {
            connection
                .execute(
                    "delete from template_options where id = ?1",
                    params![required_string(payload, "previousOptionId")?],
                )
                .map_err(|error| error.to_string())?;
            Ok(())
        }
        "merge" => {
            let template_id = required_string(payload, "templateId")?;
            let item_id = required_string(payload, "itemId")?;
            let option_id = required_string(payload, "optionId")?;
            let previous_item_id = required_string(payload, "previousItemId")?;
            patch_template_option(
                connection,
                &json!({
                    "templateId": template_id,
                    "itemId": previous_item_id,
                    "optionId": required_string(payload, "previousOptionId")?,
                    "patch": required_value(payload, "patch")?,
                }),
            )?;

            if item_id == previous_item_id {
                connection
                    .execute(
                        "delete from template_options where id = ?1",
                        params![option_id],
                    )
                    .map_err(|error| error.to_string())?;
                return Ok(());
            }

            let child_ids = template_item_sibling_ids(connection, template_id, Some(item_id))?;
            let next_position =
                next_template_item_position(connection, template_id, Some(previous_item_id))?;

            for (index, child_id) in child_ids.iter().enumerate() {
                connection
                    .execute(
                        "
                        update template_items
                        set parent_id = ?1, position = ?2
                        where id = ?3
                        ",
                        params![previous_item_id, next_position + index as i64, child_id],
                    )
                    .map_err(|error| error.to_string())?;
            }

            connection
                .execute("delete from template_items where id = ?1", params![item_id])
                .map_err(|error| error.to_string())?;
            Ok(())
        }
        other => Err(format!("Unsupported template backspace action: {other}")),
    }
}

fn split_template_item_row(connection: &Connection, payload: &Value) -> Result<(), String> {
    let template_id = required_string(payload, "templateId")?;
    let source_id = required_string(payload, "itemId")?;
    if template_item_template_id_if_exists(connection, source_id)?.as_deref() != Some(template_id) {
        return insert_template_item(
            connection,
            template_id,
            None,
            required_value(payload, "newItem")?,
            next_template_item_position(connection, template_id, None)?,
        );
    }
    patch_template_option(connection, payload)?;

    let new_item = required_value(payload, "newItem")?;
    let new_item_id = required_string(new_item, "id")?;
    let placement = optional_string(payload, "placement")?.unwrap_or_else(|| "after".to_string());
    let insert_offset = match placement.as_str() {
        "before" => 0,
        "after" => 1,
        other => return Err(format!("Unsupported split placement: {other}")),
    };
    let parent_id = template_item_parent_id(connection, source_id)?;
    let mut siblings = template_item_sibling_ids(connection, template_id, parent_id.as_deref())?;
    let source_index = siblings
        .iter()
        .position(|id| id == source_id)
        .ok_or_else(|| "Split source is not in its sibling list".to_string())?;
    let insert_index = source_index + insert_offset;

    siblings.retain(|id| id != new_item_id);
    siblings.insert(insert_index, new_item_id.to_string());
    insert_template_item(
        connection,
        template_id,
        parent_id.as_deref(),
        new_item,
        insert_index as i64,
    )?;
    rewrite_template_item_positions(connection, &siblings)
}

fn move_plan_item_row(
    connection: &Connection,
    source_id: &str,
    target_id: &str,
    placement: &str,
) -> Result<(), String> {
    let Some(source_plan_id) = plan_item_plan_id_if_exists(connection, source_id)? else {
        return Ok(());
    };
    if plan_item_plan_id_if_exists(connection, target_id)?.as_deref() != Some(&source_plan_id) {
        return Ok(());
    }

    if placement == "inside" {
        let position = next_plan_item_position(connection, &source_plan_id, Some(target_id))?;
        connection
            .execute(
                "update plan_items set parent_id = ?1, position = ?2 where id = ?3",
                params![target_id, position, source_id],
            )
            .map_err(|error| error.to_string())?;
        return Ok(());
    }

    let target_parent_id = plan_item_parent_id(connection, target_id)?;
    let mut siblings =
        plan_item_sibling_ids(connection, &source_plan_id, target_parent_id.as_deref())?;
    siblings.retain(|id| id != source_id);
    let target_index = siblings
        .iter()
        .position(|id| id == target_id)
        .ok_or_else(|| "Move target is not in its sibling list".to_string())?;
    let insert_index = if placement == "after" {
        target_index + 1
    } else {
        target_index
    };
    siblings.insert(insert_index, source_id.to_string());

    connection
        .execute(
            "update plan_items set parent_id = ?1 where id = ?2",
            params![target_parent_id, source_id],
        )
        .map_err(|error| error.to_string())?;
    rewrite_plan_item_positions(connection, &siblings)
}

/// Moves an item (and everything under it) into a different day's plan.
///
/// Every descendant row carries its own `plan_id`, so re-parenting the top row
/// alone would strand the subtree in the old plan. Instead the subtree is deleted
/// (children cascade) and re-inserted into the target plan from the payload copy,
/// which is exactly what `paste_plan_items_row` already does.
fn move_plan_item_to_plan_row(
    connection: &Connection,
    target_plan_id: &str,
    item_id: &str,
    target_id: Option<&str>,
    placement: &str,
    item: &Value,
) -> Result<(), String> {
    if plan_item_plan_id_if_exists(connection, item_id)?.is_none() {
        return Ok(());
    }
    if let Some(target_id) = target_id {
        if plan_item_plan_id_if_exists(connection, target_id)?.as_deref() != Some(target_plan_id) {
            return Ok(());
        }
    }

    connection
        .execute("delete from plan_items where id = ?1", params![item_id])
        .map_err(|error| error.to_string())?;

    paste_plan_items_row(
        connection,
        target_plan_id,
        target_id,
        placement,
        std::slice::from_ref(item),
    )
}

fn move_plan_item_within_level_row(
    connection: &Connection,
    item_id: &str,
    direction: &str,
) -> Result<(), String> {
    let Some(plan_id) = plan_item_plan_id_if_exists(connection, item_id)? else {
        return Ok(());
    };
    let parent_id = plan_item_parent_id(connection, item_id)?;
    let mut siblings = plan_item_sibling_ids(connection, &plan_id, parent_id.as_deref())?;
    let index = siblings
        .iter()
        .position(|id| id == item_id)
        .ok_or_else(|| "Move source is not in its sibling list".to_string())?;
    let target_index = match direction {
        "up" if index > 0 => index - 1,
        "down" if index + 1 < siblings.len() => index + 1,
        _ => return Ok(()),
    };

    siblings.swap(index, target_index);
    rewrite_plan_item_positions(connection, &siblings)
}

fn move_plan_items_within_level_row(
    connection: &Connection,
    plan_id: &str,
    item_ids: &[Value],
    direction: &str,
) -> Result<(), String> {
    let mut selected_by_parent: HashMap<Option<String>, Vec<String>> = HashMap::new();

    for item_id in item_ids {
        let item_id = item_id
            .as_str()
            .ok_or_else(|| "Expected string item id".to_string())?;
        let Some(item_plan_id) = plan_item_plan_id_if_exists(connection, item_id)? else {
            continue;
        };
        if item_plan_id != plan_id {
            continue;
        }

        let parent_id = plan_item_parent_id(connection, item_id)?;
        selected_by_parent
            .entry(parent_id)
            .or_default()
            .push(item_id.to_string());
    }

    for (parent_id, selected_ids) in selected_by_parent {
        let mut siblings = plan_item_sibling_ids(connection, plan_id, parent_id.as_deref())?;
        let mut changed = false;

        if direction == "up" {
            for index in 1..siblings.len() {
                if selected_ids.contains(&siblings[index])
                    && !selected_ids.contains(&siblings[index - 1])
                {
                    siblings.swap(index - 1, index);
                    changed = true;
                }
            }
        } else {
            for index in (0..siblings.len().saturating_sub(1)).rev() {
                if selected_ids.contains(&siblings[index])
                    && !selected_ids.contains(&siblings[index + 1])
                {
                    siblings.swap(index, index + 1);
                    changed = true;
                }
            }
        }

        if changed {
            rewrite_plan_item_positions(connection, &siblings)?;
        }
    }

    Ok(())
}

fn indent_plan_items_row(
    connection: &Connection,
    plan_id: &str,
    item_ids: &[Value],
) -> Result<(), String> {
    let selected_ids = item_ids
        .iter()
        .map(|item_id| {
            item_id
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| "Expected string item id".to_string())
        })
        .collect::<Result<Vec<String>, String>>()?;
    let mut selected_by_parent: HashMap<Option<String>, Vec<String>> = HashMap::new();

    for item_id in &selected_ids {
        let Some(item_plan_id) = plan_item_plan_id_if_exists(connection, item_id)? else {
            continue;
        };
        if item_plan_id != plan_id {
            continue;
        }

        selected_by_parent
            .entry(plan_item_parent_id(connection, item_id)?)
            .or_default()
            .push(item_id.clone());
    }

    for (parent_id, selected_at_level) in selected_by_parent {
        let siblings = plan_item_sibling_ids(connection, plan_id, parent_id.as_deref())?;
        let mut remaining_siblings = Vec::new();
        let mut target_id: Option<String> = None;
        let mut selected_by_target: HashMap<String, Vec<String>> = HashMap::new();

        for sibling_id in siblings {
            if selected_at_level.contains(&sibling_id) {
                if let Some(target_id) = target_id.as_ref() {
                    selected_by_target
                        .entry(target_id.clone())
                        .or_default()
                        .push(sibling_id);
                } else {
                    remaining_siblings.push(sibling_id);
                }
            } else {
                target_id = Some(sibling_id.clone());
                remaining_siblings.push(sibling_id);
            }
        }

        for (target_id, selected) in selected_by_target {
            let mut children = plan_item_sibling_ids(connection, plan_id, Some(&target_id))?;
            for item_id in selected {
                connection
                    .execute(
                        "update plan_items set parent_id = ?1 where id = ?2",
                        params![target_id, item_id],
                    )
                    .map_err(|error| error.to_string())?;
                children.push(item_id);
            }
            rewrite_plan_item_positions(connection, &children)?;
        }

        rewrite_plan_item_positions(connection, &remaining_siblings)?;
    }

    Ok(())
}

fn outdent_plan_item_row(connection: &Connection, item_id: &str) -> Result<(), String> {
    let Some(plan_id) = plan_item_plan_id_if_exists(connection, item_id)? else {
        return Ok(());
    };
    let Some(parent_id) = plan_item_parent_id(connection, item_id)? else {
        return Ok(());
    };
    let grandparent_id = plan_item_parent_id(connection, &parent_id)?;

    let child_siblings = plan_item_sibling_ids(connection, &plan_id, Some(&parent_id))?;
    let source_index = child_siblings
        .iter()
        .position(|id| id == item_id)
        .ok_or_else(|| "Outdent source is not in its sibling list".to_string())?;
    let remaining_child_siblings = child_siblings[..source_index].to_vec();
    let following_siblings = child_siblings[source_index + 1..].to_vec();

    let mut promoted_child_siblings = plan_item_sibling_ids(connection, &plan_id, Some(item_id))?;
    promoted_child_siblings.extend(following_siblings.iter().cloned());

    let mut grandparent_siblings =
        plan_item_sibling_ids(connection, &plan_id, grandparent_id.as_deref())?;
    grandparent_siblings.retain(|id| id != item_id);
    let parent_index = grandparent_siblings
        .iter()
        .position(|id| id == &parent_id)
        .ok_or_else(|| "Outdent parent is not in its sibling list".to_string())?;
    grandparent_siblings.insert(parent_index + 1, item_id.to_string());

    connection
        .execute(
            "update plan_items set parent_id = ?1 where id = ?2",
            params![grandparent_id, item_id],
        )
        .map_err(|error| error.to_string())?;

    for following_id in following_siblings {
        connection
            .execute(
                "update plan_items set parent_id = ?1 where id = ?2",
                params![item_id, following_id],
            )
            .map_err(|error| error.to_string())?;
    }

    rewrite_plan_item_positions(connection, &remaining_child_siblings)?;
    rewrite_plan_item_positions(connection, &promoted_child_siblings)?;
    rewrite_plan_item_positions(connection, &grandparent_siblings)
}

fn outdent_plan_items_row(
    connection: &Connection,
    plan_id: &str,
    item_ids: &[Value],
) -> Result<(), String> {
    // Mirror the front-end `outdentPlanItems`: the ids arrive in document order,
    // so outdenting each selected root individually from last to first keeps
    // sibling ordering and reuses the same following-sibling absorption that a
    // single outdent applies.
    for item_id in item_ids.iter().rev() {
        let item_id = item_id
            .as_str()
            .ok_or_else(|| "Expected string item id".to_string())?;
        let Some(item_plan_id) = plan_item_plan_id_if_exists(connection, item_id)? else {
            continue;
        };
        if item_plan_id != plan_id {
            continue;
        }

        outdent_plan_item_row(connection, item_id)?;
    }

    Ok(())
}

fn move_plan_item_to_position_row(
    connection: &Connection,
    item_id: &str,
    plan_id: &str,
    parent_id: Option<&str>,
    position: i64,
) -> Result<(), String> {
    let Some(current_plan_id) = plan_item_plan_id_if_exists(connection, item_id)? else {
        return Ok(());
    };
    let target_plan_exists = connection
        .query_row(
            "select 1 from plans where id = ?1",
            params![plan_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some();
    if !target_plan_exists {
        return Ok(());
    }
    if let Some(parent_id) = parent_id {
        if plan_item_plan_id_if_exists(connection, parent_id)?.as_deref() != Some(plan_id) {
            return Ok(());
        }
    }
    let current_parent_id = plan_item_parent_id(connection, item_id)?;
    let mut current_siblings =
        plan_item_sibling_ids(connection, &current_plan_id, current_parent_id.as_deref())?;
    current_siblings.retain(|id| id != item_id);
    rewrite_plan_item_positions(connection, &current_siblings)?;

    let mut target_siblings = plan_item_sibling_ids(connection, plan_id, parent_id)?;
    target_siblings.retain(|id| id != item_id);
    let insert_index = usize::try_from(position)
        .unwrap_or(0)
        .min(target_siblings.len());
    target_siblings.insert(insert_index, item_id.to_string());

    connection
        .execute(
            "update plan_items set plan_id = ?1, parent_id = ?2 where id = ?3",
            params![plan_id, parent_id, item_id],
        )
        .map_err(|error| error.to_string())?;

    rewrite_plan_item_positions(connection, &target_siblings)
}

fn move_template_item_row(
    connection: &Connection,
    source_id: &str,
    target_id: &str,
    placement: &str,
) -> Result<(), String> {
    let Some(source_template_id) = template_item_template_id_if_exists(connection, source_id)?
    else {
        return Ok(());
    };
    if template_item_template_id_if_exists(connection, target_id)?.as_deref()
        != Some(&source_template_id)
    {
        return Ok(());
    }
    if source_id == target_id || template_item_contains(connection, source_id, target_id)? {
        return Ok(());
    }

    if placement == "inside" {
        let position =
            next_template_item_position(connection, &source_template_id, Some(target_id))?;
        connection
            .execute(
                "update template_items set parent_id = ?1, position = ?2 where id = ?3",
                params![target_id, position, source_id],
            )
            .map_err(|error| error.to_string())?;
        return Ok(());
    }

    let target_parent_id = template_item_parent_id(connection, target_id)?;
    let mut siblings =
        template_item_sibling_ids(connection, &source_template_id, target_parent_id.as_deref())?;
    siblings.retain(|id| id != source_id);
    let target_index = siblings
        .iter()
        .position(|id| id == target_id)
        .ok_or_else(|| "Template move target is not in its sibling list".to_string())?;
    let insert_index = if placement == "after" {
        target_index + 1
    } else {
        target_index
    };
    siblings.insert(insert_index, source_id.to_string());

    connection
        .execute(
            "update template_items set parent_id = ?1 where id = ?2",
            params![target_parent_id, source_id],
        )
        .map_err(|error| error.to_string())?;
    rewrite_template_item_positions(connection, &siblings)
}

fn move_template_item_within_level_row(
    connection: &Connection,
    item_id: &str,
    direction: &str,
) -> Result<(), String> {
    let Some(template_id) = template_item_template_id_if_exists(connection, item_id)? else {
        return Ok(());
    };
    let parent_id = template_item_parent_id(connection, item_id)?;
    let mut siblings = template_item_sibling_ids(connection, &template_id, parent_id.as_deref())?;
    let index = siblings
        .iter()
        .position(|id| id == item_id)
        .ok_or_else(|| "Template move source is not in its sibling list".to_string())?;
    let target_index = match direction {
        "up" if index > 0 => index - 1,
        "down" if index + 1 < siblings.len() => index + 1,
        _ => return Ok(()),
    };

    siblings.swap(index, target_index);
    rewrite_template_item_positions(connection, &siblings)
}

fn move_template_items_within_level_row(
    connection: &Connection,
    template_id: &str,
    item_ids: &[Value],
    direction: &str,
) -> Result<(), String> {
    let mut selected_by_parent: HashMap<Option<String>, Vec<String>> = HashMap::new();

    for item_id in item_ids {
        let item_id = item_id
            .as_str()
            .ok_or_else(|| "Expected string item id".to_string())?;
        let Some(item_template_id) = template_item_template_id_if_exists(connection, item_id)?
        else {
            continue;
        };
        if item_template_id != template_id {
            continue;
        }

        let parent_id = template_item_parent_id(connection, item_id)?;
        selected_by_parent
            .entry(parent_id)
            .or_default()
            .push(item_id.to_string());
    }

    for (parent_id, selected_ids) in selected_by_parent {
        let mut siblings =
            template_item_sibling_ids(connection, template_id, parent_id.as_deref())?;
        let mut changed = false;

        if direction == "up" {
            for index in 1..siblings.len() {
                if selected_ids.contains(&siblings[index])
                    && !selected_ids.contains(&siblings[index - 1])
                {
                    siblings.swap(index - 1, index);
                    changed = true;
                }
            }
        } else {
            for index in (0..siblings.len().saturating_sub(1)).rev() {
                if selected_ids.contains(&siblings[index])
                    && !selected_ids.contains(&siblings[index + 1])
                {
                    siblings.swap(index, index + 1);
                    changed = true;
                }
            }
        }

        if changed {
            rewrite_template_item_positions(connection, &siblings)?;
        }
    }

    Ok(())
}

fn indent_template_items_row(
    connection: &Connection,
    template_id: &str,
    item_ids: &[Value],
) -> Result<(), String> {
    let selected_ids = item_ids
        .iter()
        .map(|item_id| {
            item_id
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| "Expected string item id".to_string())
        })
        .collect::<Result<Vec<String>, String>>()?;
    let mut selected_by_parent: HashMap<Option<String>, Vec<String>> = HashMap::new();

    for item_id in &selected_ids {
        let Some(item_template_id) = template_item_template_id_if_exists(connection, item_id)?
        else {
            continue;
        };
        if item_template_id != template_id {
            continue;
        }

        selected_by_parent
            .entry(template_item_parent_id(connection, item_id)?)
            .or_default()
            .push(item_id.clone());
    }

    for (parent_id, selected_at_level) in selected_by_parent {
        let siblings = template_item_sibling_ids(connection, template_id, parent_id.as_deref())?;
        let mut remaining_siblings = Vec::new();
        let mut target_id: Option<String> = None;
        let mut selected_by_target: HashMap<String, Vec<String>> = HashMap::new();

        for sibling_id in siblings {
            if selected_at_level.contains(&sibling_id) {
                if let Some(target_id) = target_id.as_ref() {
                    selected_by_target
                        .entry(target_id.clone())
                        .or_default()
                        .push(sibling_id);
                } else {
                    remaining_siblings.push(sibling_id);
                }
            } else {
                target_id = Some(sibling_id.clone());
                remaining_siblings.push(sibling_id);
            }
        }

        for (target_id, selected) in selected_by_target {
            let mut children =
                template_item_sibling_ids(connection, template_id, Some(&target_id))?;
            for item_id in selected {
                connection
                    .execute(
                        "update template_items set parent_id = ?1 where id = ?2",
                        params![target_id, item_id],
                    )
                    .map_err(|error| error.to_string())?;
                children.push(item_id);
            }
            rewrite_template_item_positions(connection, &children)?;
        }

        rewrite_template_item_positions(connection, &remaining_siblings)?;
    }

    Ok(())
}

fn outdent_template_item_row(connection: &Connection, item_id: &str) -> Result<(), String> {
    let Some(template_id) = template_item_template_id_if_exists(connection, item_id)? else {
        return Ok(());
    };
    let Some(parent_id) = template_item_parent_id(connection, item_id)? else {
        return Ok(());
    };
    let grandparent_id = template_item_parent_id(connection, &parent_id)?;

    let child_siblings = template_item_sibling_ids(connection, &template_id, Some(&parent_id))?;
    let source_index = child_siblings
        .iter()
        .position(|id| id == item_id)
        .ok_or_else(|| "Template outdent source is not in its sibling list".to_string())?;
    let remaining_child_siblings = child_siblings[..source_index].to_vec();
    let following_siblings = child_siblings[source_index + 1..].to_vec();

    let mut promoted_child_siblings =
        template_item_sibling_ids(connection, &template_id, Some(item_id))?;
    promoted_child_siblings.extend(following_siblings.iter().cloned());

    let mut grandparent_siblings =
        template_item_sibling_ids(connection, &template_id, grandparent_id.as_deref())?;
    grandparent_siblings.retain(|id| id != item_id);
    let parent_index = grandparent_siblings
        .iter()
        .position(|id| id == &parent_id)
        .ok_or_else(|| "Template outdent parent is not in its sibling list".to_string())?;
    grandparent_siblings.insert(parent_index + 1, item_id.to_string());

    connection
        .execute(
            "update template_items set parent_id = ?1 where id = ?2",
            params![grandparent_id, item_id],
        )
        .map_err(|error| error.to_string())?;

    for following_id in following_siblings {
        connection
            .execute(
                "update template_items set parent_id = ?1 where id = ?2",
                params![item_id, following_id],
            )
            .map_err(|error| error.to_string())?;
    }

    rewrite_template_item_positions(connection, &remaining_child_siblings)?;
    rewrite_template_item_positions(connection, &promoted_child_siblings)?;
    rewrite_template_item_positions(connection, &grandparent_siblings)
}

fn outdent_template_items_row(
    connection: &Connection,
    template_id: &str,
    item_ids: &[Value],
) -> Result<(), String> {
    // Mirror the front-end `outdentTemplateItems`: process selected roots from
    // last to first so their document order and following siblings are kept.
    for item_id in item_ids.iter().rev() {
        let item_id = item_id
            .as_str()
            .ok_or_else(|| "Expected string item id".to_string())?;
        let Some(item_template_id) = template_item_template_id_if_exists(connection, item_id)?
        else {
            continue;
        };
        if item_template_id != template_id {
            continue;
        }

        outdent_template_item_row(connection, item_id)?;
    }

    Ok(())
}

fn move_template_item_to_position_row(
    connection: &Connection,
    item_id: &str,
    template_id: &str,
    parent_id: Option<&str>,
    position: i64,
) -> Result<(), String> {
    let Some(current_template_id) = template_item_template_id_if_exists(connection, item_id)?
    else {
        return Ok(());
    };
    let target_template_exists = connection
        .query_row(
            "select 1 from templates where id = ?1",
            params![template_id],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .is_some();
    if !target_template_exists {
        return Ok(());
    }
    if let Some(parent_id) = parent_id {
        if template_item_template_id_if_exists(connection, parent_id)?.as_deref()
            != Some(template_id)
        {
            return Ok(());
        }
    }
    let current_parent_id = template_item_parent_id(connection, item_id)?;
    let mut current_siblings = template_item_sibling_ids(
        connection,
        &current_template_id,
        current_parent_id.as_deref(),
    )?;
    current_siblings.retain(|id| id != item_id);
    rewrite_template_item_positions(connection, &current_siblings)?;

    let mut target_siblings = template_item_sibling_ids(connection, template_id, parent_id)?;
    target_siblings.retain(|id| id != item_id);
    let insert_index = usize::try_from(position)
        .unwrap_or(0)
        .min(target_siblings.len());
    target_siblings.insert(insert_index, item_id.to_string());

    connection
        .execute(
            "update template_items set template_id = ?1, parent_id = ?2 where id = ?3",
            params![template_id, parent_id, item_id],
        )
        .map_err(|error| error.to_string())?;

    rewrite_template_item_positions(connection, &target_siblings)
}

fn next_plan_item_position(
    connection: &Connection,
    plan_id: &str,
    parent_id: Option<&str>,
) -> Result<i64, String> {
    let mut statement = if parent_id.is_some() {
        connection
            .prepare("select coalesce(max(position), -1) + 1 from plan_items where plan_id = ?1 and parent_id = ?2")
    } else {
        connection.prepare(
            "select coalesce(max(position), -1) + 1 from plan_items where plan_id = ?1 and parent_id is null",
        )
    }
    .map_err(|error| error.to_string())?;

    if let Some(parent_id) = parent_id {
        statement
            .query_row(params![plan_id, parent_id], |row| row.get(0))
            .map_err(|error| error.to_string())
    } else {
        statement
            .query_row(params![plan_id], |row| row.get(0))
            .map_err(|error| error.to_string())
    }
}

fn next_template_item_position(
    connection: &Connection,
    template_id: &str,
    parent_id: Option<&str>,
) -> Result<i64, String> {
    let mut statement = if parent_id.is_some() {
        connection
            .prepare("select coalesce(max(position), -1) + 1 from template_items where template_id = ?1 and parent_id = ?2")
    } else {
        connection.prepare(
            "select coalesce(max(position), -1) + 1 from template_items where template_id = ?1 and parent_id is null",
        )
    }
    .map_err(|error| error.to_string())?;

    if let Some(parent_id) = parent_id {
        statement
            .query_row(params![template_id, parent_id], |row| row.get(0))
            .map_err(|error| error.to_string())
    } else {
        statement
            .query_row(params![template_id], |row| row.get(0))
            .map_err(|error| error.to_string())
    }
}

fn next_template_option_position(connection: &Connection, item_id: &str) -> Result<i64, String> {
    connection
        .query_row(
            "select coalesce(max(position), -1) + 1 from template_options where item_id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())
}

fn plan_item_plan_id_if_exists(
    connection: &Connection,
    item_id: &str,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "select plan_id from plan_items where id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn plan_item_parent_id(connection: &Connection, item_id: &str) -> Result<Option<String>, String> {
    connection
        .query_row(
            "select parent_id from plan_items where id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())
}

fn plan_item_sibling_ids(
    connection: &Connection,
    plan_id: &str,
    parent_id: Option<&str>,
) -> Result<Vec<String>, String> {
    let mut statement = if parent_id.is_some() {
        connection.prepare(
            "select id from plan_items where plan_id = ?1 and parent_id = ?2 order by position, id",
        )
    } else {
        connection.prepare(
            "select id from plan_items where plan_id = ?1 and parent_id is null order by position, id",
        )
    }
    .map_err(|error| error.to_string())?;

    if let Some(parent_id) = parent_id {
        statement
            .query_map(params![plan_id, parent_id], |row| row.get(0))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<String>, _>>()
            .map_err(|error| error.to_string())
    } else {
        statement
            .query_map(params![plan_id], |row| row.get(0))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<String>, _>>()
            .map_err(|error| error.to_string())
    }
}

fn template_item_template_id_if_exists(
    connection: &Connection,
    item_id: &str,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "select template_id from template_items where id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn template_item_parent_id(
    connection: &Connection,
    item_id: &str,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "select parent_id from template_items where id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())
}

fn template_item_sibling_ids(
    connection: &Connection,
    template_id: &str,
    parent_id: Option<&str>,
) -> Result<Vec<String>, String> {
    let mut statement = if parent_id.is_some() {
        connection.prepare(
            "select id from template_items where template_id = ?1 and parent_id = ?2 order by position, id",
        )
    } else {
        connection.prepare(
            "select id from template_items where template_id = ?1 and parent_id is null order by position, id",
        )
    }
    .map_err(|error| error.to_string())?;

    if let Some(parent_id) = parent_id {
        statement
            .query_map(params![template_id, parent_id], |row| row.get(0))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<String>, _>>()
            .map_err(|error| error.to_string())
    } else {
        statement
            .query_map(params![template_id], |row| row.get(0))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<String>, _>>()
            .map_err(|error| error.to_string())
    }
}

fn template_item_contains(
    connection: &Connection,
    ancestor_id: &str,
    candidate_id: &str,
) -> Result<bool, String> {
    let mut descendants = connection
        .prepare(
            "
          with recursive descendants(id) as (
            select id from template_items where parent_id = ?1
            union all
            select template_items.id
            from template_items
            join descendants on template_items.parent_id = descendants.id
          )
          select 1 from descendants where id = ?2 limit 1
        ",
        )
        .map_err(|error| error.to_string())?;

    descendants
        .query_row(params![ancestor_id, candidate_id], |_| Ok(true))
        .optional()
        .map(|result| result.unwrap_or(false))
        .map_err(|error| error.to_string())
}

fn rewrite_plan_item_positions(connection: &Connection, ids: &[String]) -> Result<(), String> {
    for (position, id) in ids.iter().enumerate() {
        connection
            .execute(
                "update plan_items set position = ?1 where id = ?2",
                params![position as i64, id],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn rewrite_template_positions(connection: &Connection, ids: &[String]) -> Result<(), String> {
    for (position, id) in ids.iter().enumerate() {
        connection
            .execute(
                "update templates set position = ?1 where id = ?2",
                params![position as i64, id],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn rewrite_template_item_positions(connection: &Connection, ids: &[String]) -> Result<(), String> {
    for (position, id) in ids.iter().enumerate() {
        connection
            .execute(
                "update template_items set position = ?1 where id = ?2",
                params![position as i64, id],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

fn read_plan_by_date(connection: &Connection, date: &str) -> Result<Option<Value>, String> {
    let plan_id = connection
        .query_row(
            "select id from plans where date = ?1",
            params![date],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;

    match plan_id {
        Some(plan_id) => read_plan_by_id(connection, &plan_id),
        None => Ok(None),
    }
}

fn read_plan_by_id(connection: &Connection, plan_id: &str) -> Result<Option<Value>, String> {
    let row = connection
        .query_row(
            "
          select id, date, title, daily_reminder, generated_from_template_id, created_at
          from plans
          where id = ?1
        ",
            params![plan_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;

    let Some((id, date, title, daily_reminder, generated_from_template_id, created_at)) = row
    else {
        return Ok(None);
    };

    Ok(Some(json!({
        "id": id,
        "date": date,
        "title": title,
        "dailyReminder": daily_reminder,
        "generatedFromTemplateId": generated_from_template_id,
        "createdAt": created_at,
        "items": read_plan_items(connection, plan_id, None)?,
    })))
}

fn read_plan_daily_reminder(
    connection: &Connection,
    plan_id: &str,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "select daily_reminder from plans where id = ?1",
            params![plan_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn read_plan_item_snapshot(
    connection: &Connection,
    item_id: &str,
) -> Result<Option<PlanItemSnapshot>, String> {
    let row = connection
        .query_row(
            "
          select plan_id, parent_id, position, text, html, done, start_minutes, end_minutes, time_hidden
          from plan_items
          where id = ?1
        ",
            params![item_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, Option<i64>>(7)?,
                    row.get::<_, Option<i64>>(8)?.map(|value| value != 0),
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;

    let Some((
        plan_id,
        parent_id,
        position,
        text,
        html,
        done,
        start_minutes,
        end_minutes,
        time_hidden,
    )) = row
    else {
        return Ok(None);
    };

    Ok(Some(PlanItemSnapshot {
        plan_id: plan_id.clone(),
        parent_id,
        position,
        item: json!({
            "id": item_id,
            "text": text,
            "html": html,
            "done": done != 0,
            "startMinutes": start_minutes,
            "endMinutes": end_minutes,
            "timeHidden": time_hidden,
            "children": read_plan_items(connection, &plan_id, Some(item_id))?,
        }),
    }))
}

fn read_plan_item_fields(
    connection: &Connection,
    item_id: &str,
) -> Result<Option<(String, String, bool, Option<i64>, Option<i64>, Option<bool>)>, String> {
    connection
        .query_row(
            "
          select text, html, done, start_minutes, end_minutes, time_hidden
          from plan_items
          where id = ?1
        ",
            params![item_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)? != 0,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<i64>>(5)?.map(|value| value != 0),
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn read_template_name_and_updated_at(
    connection: &Connection,
    template_id: &str,
) -> Result<Option<(String, String)>, String> {
    connection
        .query_row(
            "select name, updated_at from templates where id = ?1",
            params![template_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn read_template_snapshot(
    connection: &Connection,
    template_id: &str,
) -> Result<Option<(i64, Value)>, String> {
    let row = connection
        .query_row(
            "select name, created_at, updated_at, position from templates where id = ?1",
            params![template_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;

    let Some((name, created_at, updated_at, position)) = row else {
        return Ok(None);
    };

    Ok(Some((
        position,
        json!({
            "id": template_id,
            "name": name,
            "createdAt": created_at,
            "updatedAt": updated_at,
            "items": read_template_items(connection, template_id, None)?,
        }),
    )))
}

fn build_move_template_undo(
    connection: &Connection,
    template_id: &str,
) -> Result<Option<Value>, String> {
    let position = connection
        .query_row(
            "select position from templates where id = ?1",
            params![template_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;

    Ok(position.map(|position| {
        storage_operation(
            "move_template_to_position",
            json!({ "templateId": template_id, "position": position }),
        )
    }))
}

fn read_template_item_snapshot(
    connection: &Connection,
    item_id: &str,
) -> Result<Option<TemplateItemSnapshot>, String> {
    let row = connection
        .query_row(
            "
          select template_id, parent_id, position, start_minutes, end_minutes, time_hidden
          from template_items
          where id = ?1
        ",
            params![item_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<i64>>(5)?.map(|value| value != 0),
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;

    let Some((template_id, parent_id, position, start_minutes, end_minutes, time_hidden)) = row
    else {
        return Ok(None);
    };

    Ok(Some(TemplateItemSnapshot {
        template_id: template_id.clone(),
        parent_id,
        position,
        item: json!({
            "id": item_id,
            "startMinutes": start_minutes,
            "endMinutes": end_minutes,
            "timeHidden": time_hidden,
            "options": read_template_options(connection, item_id)?,
            "children": read_template_items(connection, &template_id, Some(item_id))?,
        }),
    }))
}

fn read_template_item_fields(
    connection: &Connection,
    item_id: &str,
) -> Result<Option<(Option<i64>, Option<i64>, Option<bool>)>, String> {
    connection
        .query_row(
            "select start_minutes, end_minutes, time_hidden from template_items where id = ?1",
            params![item_id],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<i64>>(2)?.map(|value| value != 0),
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn read_template_option_snapshot(
    connection: &Connection,
    option_id: &str,
) -> Result<Option<TemplateOptionSnapshot>, String> {
    let row = connection
        .query_row(
            "
          select item_id, text, html, probability, position
          from template_options
          where id = ?1
        ",
            params![option_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, f64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;

    let Some((item_id, text, html, probability, position)) = row else {
        return Ok(None);
    };

    Ok(Some(TemplateOptionSnapshot {
        item_id,
        position,
        option: json!({
            "id": option_id,
            "text": text,
            "html": html,
            "probability": probability,
        }),
    }))
}

fn read_template_option_fields(
    connection: &Connection,
    option_id: &str,
) -> Result<Option<(String, String, f64)>, String> {
    connection
        .query_row(
            "select text, html, probability from template_options where id = ?1",
            params![option_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, f64>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn current_timestamp_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn current_timestamp() -> String {
    format!("unix-ms-{}", current_timestamp_ms())
}

fn read_templates(connection: &Connection) -> Result<Vec<Value>, String> {
    let mut statement = connection
        .prepare("select id, name, created_at, updated_at from templates order by position, id")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(|error| error.to_string())?;

    rows.map(|row| {
        let (id, name, created_at, updated_at) = row.map_err(|error| error.to_string())?;
        Ok(json!({
            "id": id,
            "name": name,
            "items": read_template_items(connection, &id, None)?,
            "createdAt": created_at,
            "updatedAt": updated_at,
        }))
    })
    .collect()
}

fn read_template_items(
    connection: &Connection,
    template_id: &str,
    parent_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let mut statement = if parent_id.is_some() {
        connection.prepare(
            "
          select id, start_minutes, end_minutes, time_hidden
          from template_items
          where template_id = ?1 and parent_id = ?2
          order by position, id
        ",
        )
    } else {
        connection.prepare(
            "
          select id, start_minutes, end_minutes, time_hidden
          from template_items
          where template_id = ?1 and parent_id is null
          order by position, id
        ",
        )
    }
    .map_err(|error| error.to_string())?;

    let ids = if let Some(parent_id) = parent_id {
        statement
            .query_map(params![template_id, parent_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?.map(|value| value != 0),
                ))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    } else {
        statement
            .query_map(params![template_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?.map(|value| value != 0),
                ))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };

    ids.into_iter()
        .map(|(id, start_minutes, end_minutes, time_hidden)| {
            Ok(json!({
                "id": id,
                "startMinutes": start_minutes,
                "endMinutes": end_minutes,
                "timeHidden": time_hidden,
                "options": read_template_options(connection, &id)?,
                "children": read_template_items(connection, template_id, Some(&id))?,
            }))
        })
        .collect()
}

fn read_template_options(connection: &Connection, item_id: &str) -> Result<Vec<Value>, String> {
    let mut statement = connection
        .prepare(
            "select id, text, html, probability from template_options where item_id = ?1 order by position, id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![item_id], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "text": row.get::<_, String>(1)?,
                "html": row.get::<_, String>(2)?,
                "probability": row.get::<_, f64>(3)?,
            }))
        })
        .map_err(|error| error.to_string())?;

    rows.collect::<Result<Vec<Value>, _>>()
        .map_err(|error| error.to_string())
}

fn read_plans(connection: &Connection) -> Result<Vec<Value>, String> {
    let mut statement = connection
        .prepare(
            "select id, date, title, daily_reminder, generated_from_template_id, created_at from plans order by date desc, id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(|error| error.to_string())?;

    let plans = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    drop(statement);

    // Loading each item's children recursively used to issue one indexed query
    // for every item, including leaves. Undo reads the complete app state, so the
    // query count grew with all historical items. Fetch all rows once, preserve
    // sibling order inside parent buckets, then assemble each plan in memory.
    let mut item_buckets_by_plan = read_plan_item_buckets_by_plan(connection)?;

    plans
        .into_iter()
        .map(
            |(id, date, title, daily_reminder, generated_from_template_id, created_at)| {
                let items = item_buckets_by_plan
                    .remove(&id)
                    .map(|mut buckets| build_plan_item_tree(&mut buckets, None))
                    .unwrap_or_default();
                Ok(json!({
                    "id": id,
                    "date": date,
                    "title": title,
                    "dailyReminder": daily_reminder,
                    "generatedFromTemplateId": generated_from_template_id,
                    "createdAt": created_at,
                    "items": items,
                }))
            },
        )
        .collect()
}

struct StoredPlanItem {
    id: String,
    text: String,
    html: String,
    done: bool,
    start_minutes: Option<i64>,
    end_minutes: Option<i64>,
    time_hidden: Option<bool>,
}

type PlanItemBuckets = HashMap<Option<String>, Vec<StoredPlanItem>>;

fn read_plan_item_buckets_by_plan(
    connection: &Connection,
) -> Result<HashMap<String, PlanItemBuckets>, String> {
    let mut statement = connection
        .prepare(
            "
          select plan_id, parent_id, id, text, html, done, start_minutes, end_minutes, time_hidden
          from plan_items
          order by plan_id, parent_id, position, id
        ",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                StoredPlanItem {
                    id: row.get::<_, String>(2)?,
                    text: row.get::<_, String>(3)?,
                    html: row.get::<_, String>(4)?,
                    done: row.get::<_, i64>(5)? != 0,
                    start_minutes: row.get::<_, Option<i64>>(6)?,
                    end_minutes: row.get::<_, Option<i64>>(7)?,
                    time_hidden: row.get::<_, Option<i64>>(8)?.map(|value| value != 0),
                },
            ))
        })
        .map_err(|error| error.to_string())?;

    let mut item_buckets_by_plan = HashMap::<String, PlanItemBuckets>::new();
    for row in rows {
        let (plan_id, parent_id, item) = row.map_err(|error| error.to_string())?;
        item_buckets_by_plan
            .entry(plan_id)
            .or_default()
            .entry(parent_id)
            .or_default()
            .push(item);
    }
    Ok(item_buckets_by_plan)
}

fn build_plan_item_tree(item_buckets: &mut PlanItemBuckets, parent_id: Option<&str>) -> Vec<Value> {
    let items = item_buckets
        .remove(&parent_id.map(str::to_owned))
        .unwrap_or_default();

    items
        .into_iter()
        .map(|item| {
            let children = build_plan_item_tree(item_buckets, Some(&item.id));
            json!({
                "id": item.id,
                "text": item.text,
                "html": item.html,
                "done": item.done,
                "startMinutes": item.start_minutes,
                "endMinutes": item.end_minutes,
                "timeHidden": item.time_hidden,
                "children": children,
            })
        })
        .collect()
}

fn read_plan_items(
    connection: &Connection,
    plan_id: &str,
    parent_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let mut statement = if parent_id.is_some() {
        connection.prepare(
            "
          select id, text, html, done, start_minutes, end_minutes, time_hidden
          from plan_items
          where plan_id = ?1 and parent_id = ?2
          order by position, id
        ",
        )
    } else {
        connection.prepare(
            "
          select id, text, html, done, start_minutes, end_minutes, time_hidden
          from plan_items
          where plan_id = ?1 and parent_id is null
          order by position, id
        ",
        )
    }
    .map_err(|error| error.to_string())?;

    let rows = if let Some(parent_id) = parent_id {
        statement.query_map(params![plan_id, parent_id], plan_item_from_row)
    } else {
        statement.query_map(params![plan_id], plan_item_from_row)
    }
    .map_err(|error| error.to_string())?;

    rows.map(|row| {
        let mut item = row.map_err(|error| error.to_string())?;
        let item_id = item["id"].as_str().unwrap_or_default().to_string();
        item["children"] = json!(read_plan_items(connection, plan_id, Some(&item_id))?);
        Ok(item)
    })
    .collect()
}

fn plan_item_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>(0)?,
        "text": row.get::<_, String>(1)?,
        "html": row.get::<_, String>(2)?,
        "done": row.get::<_, i64>(3)? != 0,
        "startMinutes": row.get::<_, Option<i64>>(4)?,
        "endMinutes": row.get::<_, Option<i64>>(5)?,
        "timeHidden": row.get::<_, Option<i64>>(6)?.map(|value| value != 0),
        "children": [],
    }))
}

#[cfg(test)]
fn read_operations(connection: &Connection) -> Result<Vec<Value>, String> {
    let mut statement = connection
        .prepare(
            "
          select id, device_id, sequence, type, timestamp, payload_json
          from operations
          order by sequence, id
        ",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            let payload_json: String = row.get(5)?;
            let payload = serde_json::from_str::<Value>(&payload_json).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    5,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;

            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "deviceId": row.get::<_, String>(1)?,
                "sequence": row.get::<_, i64>(2)?,
                "type": row.get::<_, String>(3)?,
                "timestamp": row.get::<_, String>(4)?,
                "payload": payload,
            }))
        })
        .map_err(|error| error.to_string())?;

    rows.collect::<Result<Vec<Value>, _>>()
        .map_err(|error| error.to_string())
}

fn parse_json(raw: &str) -> Result<Value, String> {
    serde_json::from_str(raw).map_err(|error| error.to_string())
}

fn required_value<'a>(value: &'a Value, key: &str) -> Result<&'a Value, String> {
    value
        .get(key)
        .ok_or_else(|| format!("Missing required field: {key}"))
}

fn required_array<'a>(value: &'a Value, key: &str) -> Result<&'a Vec<Value>, String> {
    required_value(value, key)?
        .as_array()
        .ok_or_else(|| format!("Expected array field: {key}"))
}

fn required_string<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    required_value(value, key)?
        .as_str()
        .ok_or_else(|| format!("Expected string field: {key}"))
}

fn optional_string(value: &Value, key: &str) -> Result<Option<String>, String> {
    match value.get(key) {
        Some(Value::Null) | None => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        _ => Err(format!("Expected nullable string field: {key}")),
    }
}

fn required_i64(value: &Value, key: &str) -> Result<i64, String> {
    required_value(value, key)?
        .as_i64()
        .ok_or_else(|| format!("Expected integer field: {key}"))
}

fn optional_i64(value: &Value, key: &str) -> Result<Option<i64>, String> {
    match value.get(key) {
        Some(Value::Null) | None => Ok(None),
        Some(number) => number
            .as_i64()
            .map(Some)
            .ok_or_else(|| format!("Expected nullable integer field: {key}")),
    }
}

fn number_value(value: &Value, key: &str) -> Result<f64, String> {
    required_value(value, key)?
        .as_f64()
        .ok_or_else(|| format!("Expected number field: {key}"))
}

fn bool_value(value: &Value, key: &str) -> Result<bool, String> {
    required_value(value, key)?
        .as_bool()
        .ok_or_else(|| format!("Expected boolean field: {key}"))
}

fn optional_bool(value: &Value, key: &str) -> Result<Option<bool>, String> {
    match value.get(key) {
        Some(Value::Null) | None => Ok(None),
        Some(boolean) => boolean
            .as_bool()
            .map(Some)
            .ok_or_else(|| format!("Expected nullable boolean field: {key}")),
    }
}

fn patch_has_key(value: &Value, key: &str) -> bool {
    value.get(key).is_some()
}

#[cfg(not(target_os = "android"))]
fn keychain_entry(account: &str) -> Result<Entry, String> {
    Entry::new(KEYCHAIN_SERVICE, account).map_err(|error| error.to_string())
}

#[cfg(not(target_os = "android"))]
fn optional_keychain_password(account: &str) -> Result<Option<String>, String> {
    match keychain_entry(account)?.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(not(target_os = "android"))]
fn set_verified_keychain_password(account: &str, password: &str) -> Result<(), String> {
    let entry = keychain_entry(account)?;
    entry
        .set_password(password)
        .map_err(|error| error.to_string())?;
    let stored = entry.get_password().map_err(|error| error.to_string())?;
    if stored != password {
        return Err(format!(
            "The system credential store did not verify {account}."
        ));
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
fn delete_keychain_password_if_present(account: &str) -> Result<(), String> {
    match keychain_entry(account)?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(not(target_os = "android"))]
fn archived_recovery_key_account() -> String {
    let mut random = [0_u8; 3];
    OsRng.fill_bytes(&mut random);
    format!(
        "{KEYCHAIN_ARCHIVED_ACCOUNT_PREFIX}-{}-{}",
        current_timestamp_ms(),
        random
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

#[cfg(not(target_os = "android"))]
struct KeychainRecoveryKeyRotationStore;

#[cfg(not(target_os = "android"))]
impl RecoveryKeyRotationStore for KeychainRecoveryKeyRotationStore {
    fn stage(&mut self, old_key: &str, new_key: &str, archive_account: &str) -> Result<(), String> {
        set_verified_keychain_password(archive_account, old_key)?;
        if let Err(error) =
            set_verified_keychain_password(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT, new_key)
        {
            let _ = delete_keychain_password_if_present(archive_account);
            return Err(format!(
                "Could not stage the replacement recovery key: {error}"
            ));
        }
        Ok(())
    }

    fn commit(&mut self, new_key: &str) -> Result<(), String> {
        set_verified_keychain_password(KEYCHAIN_RAW_ACCOUNT, new_key)
            .map_err(|error| format!("Could not activate the replacement recovery key: {error}"))
    }

    fn finish(&mut self) -> Result<(), String> {
        delete_keychain_password_if_present(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)
    }

    fn abort(&mut self, old_key: &str, archive_account: &str) -> Result<(), String> {
        set_verified_keychain_password(KEYCHAIN_RAW_ACCOUNT, old_key)?;
        delete_keychain_password_if_present(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)?;
        delete_keychain_password_if_present(archive_account)
    }
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Eq, PartialEq)]
enum InterruptedKeyRotationAction {
    NoDatabaseOrRotation,
    KeepActive,
    ActivatePending,
    RestoreActiveRollback,
    InstallPendingWorking,
}

#[cfg(not(target_os = "android"))]
fn interrupted_key_rotation_action(
    database_path: &Path,
    working_path: &Path,
    rollback_path: &Path,
    active_key: Option<&str>,
    pending_key: Option<&str>,
) -> Result<InterruptedKeyRotationAction, String> {
    if let Some(pending_key) = pending_key {
        if database_key_matches(database_path, pending_key) {
            return Ok(InterruptedKeyRotationAction::ActivatePending);
        }
        if active_key.is_some_and(|key| database_key_matches(database_path, key)) {
            return Ok(InterruptedKeyRotationAction::KeepActive);
        }
        if active_key.is_some_and(|key| database_key_matches(rollback_path, key)) {
            return Ok(InterruptedKeyRotationAction::RestoreActiveRollback);
        }
        if !database_path.exists() && database_key_matches(working_path, pending_key) {
            return Ok(InterruptedKeyRotationAction::InstallPendingWorking);
        }
        return Err(
            "An interrupted database-key rotation could not match the database to either retained key. No files or credentials were removed."
                .to_string(),
        );
    }

    if active_key.is_some_and(|key| database_key_matches(database_path, key)) {
        return Ok(InterruptedKeyRotationAction::KeepActive);
    }
    if active_key.is_some_and(|key| database_key_matches(rollback_path, key)) {
        return Ok(InterruptedKeyRotationAction::RestoreActiveRollback);
    }
    if !database_path.exists()
        && active_key.is_none()
        && !working_path.exists()
        && !rollback_path.exists()
    {
        return Ok(InterruptedKeyRotationAction::NoDatabaseOrRotation);
    }
    Err(
        "The active database key does not match the database or its retained rotation copy. No files or credentials were removed."
            .to_string(),
    )
}

#[cfg(not(target_os = "android"))]
fn recover_interrupted_key_rotation(
    database_path: &Path,
    active_key: Option<String>,
) -> Result<Option<String>, String> {
    let pending_key = optional_keychain_password(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)?;
    let (working_path, rollback_path) = key_rotation_paths(database_path)?;
    let action = interrupted_key_rotation_action(
        database_path,
        &working_path,
        &rollback_path,
        active_key.as_deref(),
        pending_key.as_deref(),
    )?;

    let selected_key = match action {
        InterruptedKeyRotationAction::NoDatabaseOrRotation => return Ok(None),
        InterruptedKeyRotationAction::KeepActive => {
            if pending_key.is_some() {
                delete_keychain_password_if_present(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)?;
            }
            active_key
        }
        InterruptedKeyRotationAction::ActivatePending => {
            let pending_key = pending_key.expect("action requires pending key");
            set_verified_keychain_password(KEYCHAIN_RAW_ACCOUNT, &pending_key)?;
            delete_keychain_password_if_present(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)?;
            Some(pending_key)
        }
        InterruptedKeyRotationAction::RestoreActiveRollback => {
            restore_database_after_failed_rotation(&rollback_path, database_path)?;
            if pending_key.is_some() {
                delete_keychain_password_if_present(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)?;
            }
            active_key
        }
        InterruptedKeyRotationAction::InstallPendingWorking => {
            install_rotated_database(&working_path, database_path)?;
            let pending_key = pending_key.expect("action requires pending key");
            set_verified_keychain_password(KEYCHAIN_RAW_ACCOUNT, &pending_key)?;
            delete_keychain_password_if_present(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)?;
            Some(pending_key)
        }
    };

    if working_path.exists() {
        let _ = fs::remove_file(&working_path);
    }
    if rollback_path.exists() {
        let _ = fs::remove_file(&rollback_path);
    }
    Ok(selected_key)
}

#[cfg(not(target_os = "android"))]
fn database_recovery_key(database_path: &PathBuf) -> Result<String, String> {
    DESKTOP_DATABASE_RECOVERY_KEY.get_or_load(database_path, || {
        load_desktop_database_recovery_key(database_path)
    })
}

#[cfg(not(target_os = "android"))]
fn load_desktop_database_recovery_key(database_path: &PathBuf) -> Result<String, String> {
    let active_key = optional_keychain_password(KEYCHAIN_RAW_ACCOUNT)?;
    let (working_path, rollback_path) = key_rotation_paths(database_path)?;
    let has_raw_rotation_state = optional_keychain_password(KEYCHAIN_RAW_ROTATION_PENDING_ACCOUNT)?
        .is_some()
        || working_path.exists()
        || rollback_path.exists();
    if has_raw_rotation_state {
        return recover_interrupted_key_rotation(database_path, active_key)?.ok_or_else(|| {
            "Raw-key rotation state exists without a recoverable credential.".to_string()
        });
    }
    if let Some(active_key) = active_key {
        return Ok(active_key);
    }

    if !database_path.exists() {
        let recovery_key = generate_recovery_key();
        set_verified_keychain_password(KEYCHAIN_RAW_ACCOUNT, &recovery_key)?;
        Ok(recovery_key)
    } else {
        Err(missing_recovery_key_error())
    }
}

// Android has no OS keychain that the `keyring` crate supports. The SQLCipher
// recovery key is generated once, then encrypted with a non-exportable,
// hardware-backed AES-GCM key from the Android Keystore; only the ciphertext is
// written to a file in the app's private internal storage. The plaintext key
// therefore never touches disk.
#[cfg(target_os = "android")]
fn database_recovery_key(database_path: &PathBuf) -> Result<String, String> {
    // Android Keystore access can occasionally take many seconds while the OS
    // is finishing an unlock or restarting its provider. Once it has unlocked
    // this process's database, reuse the plaintext key in memory instead of
    // making every serialized database command repeat that hardware-backed IPC.
    if let Ok(cached) = ANDROID_DATABASE_RECOVERY_KEY.lock() {
        if let Some(recovery_key) = cached.as_ref() {
            return Ok(recovery_key.clone());
        }
    }

    let raw_path = raw_recovery_key_path(database_path);
    if raw_path.exists() {
        return read_android_recovery_key(&raw_path);
    }
    if database_path.exists() {
        return Err(missing_recovery_key_error());
    }

    let recovery_key = generate_recovery_key();
    write_wrapped_android_recovery_key(&raw_path, &recovery_key)?;
    Ok(recovery_key)
}

#[cfg(target_os = "android")]
fn read_android_recovery_key(key_path: &Path) -> Result<String, String> {
    match fs::read(key_path) {
        Ok(blob) => {
            // Android Keystore can briefly be unavailable while the device is
            // finishing an unlock or the provider process is restarting. A
            // transient failure must not make the intact database look empty.
            let mut last_error = None;
            let mut plaintext = None;
            for attempt in 0..3 {
                match android_keystore::unwrap_key(&blob) {
                    Ok(value) => {
                        plaintext = Some(value);
                        break;
                    }
                    Err(error) => {
                        last_error = Some(error);
                        if attempt < 2 {
                            std::thread::sleep(Duration::from_millis(75 * (attempt + 1)));
                        }
                    }
                }
            }
            let plaintext = plaintext.ok_or_else(|| {
                last_error
                    .unwrap_or_else(|| "Android Keystore did not return a recovery key".into())
            })?;
            let recovery_key = String::from_utf8(plaintext)
                .map_err(|error| error.to_string())?
                .trim()
                .to_string();
            if recovery_key.is_empty() {
                Err(missing_recovery_key_error())
            } else {
                Ok(recovery_key)
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(missing_recovery_key_error())
        }
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(target_os = "android")]
fn write_wrapped_android_recovery_key(key_path: &Path, recovery_key: &str) -> Result<(), String> {
    let blob = android_keystore::wrap_key(recovery_key.as_bytes())?;
    let verified = android_keystore::unwrap_key(&blob)?;
    if verified != recovery_key.as_bytes() {
        return Err("Android Keystore could not verify the wrapped recovery key.".to_string());
    }
    if let Some(parent) = key_path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    write_android_recovery_key(key_path, &blob)
}

#[cfg(target_os = "android")]
fn write_android_recovery_key(key_path: &Path, blob: &[u8]) -> Result<(), String> {
    let mut nonce = [0_u8; 4];
    OsRng.fill_bytes(&mut nonce);
    let temp_path = key_path.with_extension(format!(
        "enc.tmp-{}-{}",
        current_timestamp_ms(),
        nonce
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    ));

    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp_path)
            .map_err(|error| error.to_string())?;
        file.write_all(blob).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        fs::rename(&temp_path, key_path).map_err(|error| error.to_string())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

#[cfg(target_os = "android")]
fn raw_recovery_key_path(database_path: &PathBuf) -> PathBuf {
    database_path.with_file_name("balance-recovery-raw-v1.key.enc")
}

// Wraps/unwraps a secret with a hardware-backed AES-256-GCM key stored in the
// Android Keystore. The Keystore key is non-exportable; this code only ever
// hands it plaintext to encrypt or ciphertext to decrypt, over JNI.
#[cfg(target_os = "android")]
mod android_keystore {
    use std::ffi::c_void;
    use std::path::Path;
    use std::sync::OnceLock;

    use jni::objects::{JByteArray, JClass, JObject, JString, JValue};
    use jni::{JNIEnv, JavaVM};

    // Tauri/tao keep the JavaVM in their own private Android glue and don't
    // initialize the `ndk-context` crate, so we capture it ourselves when the
    // JVM loads this library. Keystore calls need only this VM.
    static JAVA_VM: OnceLock<JavaVM> = OnceLock::new();

    #[no_mangle]
    pub extern "system" fn JNI_OnLoad(
        vm: *mut jni::sys::JavaVM,
        _reserved: *mut c_void,
    ) -> jni::sys::jint {
        if let Ok(vm) = unsafe { JavaVM::from_raw(vm) } {
            let _ = JAVA_VM.set(vm);
        }
        jni::sys::JNI_VERSION_1_6
    }

    const KEYSTORE_PROVIDER: &str = "AndroidKeyStore";
    const KEYSTORE_ALIAS: &str = "balance-db-recovery-key";
    const ENCRYPT_MODE: i32 = 1;
    const DECRYPT_MODE: i32 = 2;
    // KeyProperties.PURPOSE_ENCRYPT | PURPOSE_DECRYPT
    const PURPOSE_ENCRYPT_DECRYPT: i32 = 1 | 2;
    const GCM_TAG_BITS: i32 = 128;
    const AES_KEY_BITS: i32 = 256;
    const SYNC_WAKE_LOCK_TIMEOUT_MS: i64 = 10 * 60 * 1000;

    pub fn wrap_key(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        with_env(|env| {
            encrypt(env, plaintext).map_err(|error| format!("Keystore wrap failed: {error}"))
        })
    }

    pub fn unwrap_key(blob: &[u8]) -> Result<Vec<u8>, String> {
        let (iv, ciphertext) = split_blob(blob)?;
        with_env(|env| {
            decrypt(env, iv, ciphertext).map_err(|error| format!("Keystore unwrap failed: {error}"))
        })
    }

    #[no_mangle]
    pub extern "system" fn Java_app_balance_local_BalanceSyncWorker_runNativeSync(
        mut env: JNIEnv,
        _class: JClass,
        app_data_path: JString,
        situate_rules_path: JString,
    ) -> jni::sys::jint {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let path: String = env
                .get_string(&app_data_path)
                .map_err(|error| error.to_string())?
                .into();
            let situate_rules: String = env
                .get_string(&situate_rules_path)
                .map_err(|error| error.to_string())?
                .into();
            let data_dir = Path::new(&path);
            let result = super::run_android_background_sync_at(data_dir, Path::new(&situate_rules));
            if let Some(directory) = super::app_database_path_from_data_dir(data_dir).parent() {
                let recorded = result.as_ref().map(|_| ()).map_err(Clone::clone);
                super::background_sync_status::record(
                    directory,
                    super::current_timestamp_ms(),
                    &recorded,
                );
            }
            result
        }));
        // 2 tells the worker to refresh Situate's notices, alarm and widget.
        match result {
            Ok(Ok(true)) => 2,
            Ok(Ok(false)) => 0,
            Ok(Err(error)) => {
                log::warn!("Android background relay sync will retry: {error}");
                1
            }
            Err(_) => {
                log::warn!("Android background relay sync panicked and will retry");
                1
            }
        }
    }

    // Stored layout: [iv_len: u8][iv][ciphertext+tag].
    fn split_blob(blob: &[u8]) -> Result<(&[u8], &[u8]), String> {
        let (&iv_len, rest) = blob
            .split_first()
            .ok_or_else(|| "The recovery key file is empty.".to_string())?;
        if rest.len() < iv_len as usize {
            return Err("The recovery key file is corrupt.".to_string());
        }
        Ok(rest.split_at(iv_len as usize))
    }

    pub(super) fn save_freeze_report(report: &str) -> Result<&'static str, String> {
        with_env(|env| {
            let result = super::freeze_diagnostics::save_android(env, report);
            match result {
                Ok(1) => Ok("Saved the freeze report in Downloads."),
                Ok(2) => Ok("Report prepared. Choose where to save or share it."),
                _ => {
                    let _ = env.exception_clear();
                    Err("Could not save the freeze report.".to_string())
                }
            }
        })
    }

    pub(super) fn with_env<T>(
        f: impl FnOnce(&mut JNIEnv) -> Result<T, String>,
    ) -> Result<T, String> {
        let vm = JAVA_VM
            .get()
            .ok_or_else(|| "The Java VM was not captured when the library loaded.".to_string())?;
        let mut guard = vm
            .attach_current_thread()
            .map_err(|error| error.to_string())?;
        let result = f(&mut guard);
        let exception = take_pending_exception(&mut guard);
        match (result, exception) {
            (Err(error), Some(exception)) => Err(format!("{error}: {exception}")),
            (Ok(_), Some(exception)) => Err(format!("Android Keystore exception: {exception}")),
            (result, None) => result,
        }
    }

    fn take_pending_exception(env: &mut JNIEnv) -> Option<String> {
        if !env.exception_check().ok()? {
            return None;
        }
        let throwable = env.exception_occurred().ok()?;
        let _ = env.exception_clear();
        let text = env
            .call_method(&throwable, "toString", "()Ljava/lang/String;", &[])
            .and_then(|value| value.l())
            .ok()
            .and_then(|value| env.get_string(&JString::from(value)).ok().map(Into::into));
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
        }
        text
    }

    fn encrypt(env: &mut JNIEnv, plaintext: &[u8]) -> Result<Vec<u8>, jni::errors::Error> {
        let key = get_or_create_key(env)?;
        let cipher = new_cipher(env)?;
        env.call_method(
            &cipher,
            "init",
            "(ILjava/security/Key;)V",
            &[ENCRYPT_MODE.into(), (&key).into()],
        )?;

        let iv_obj = env.call_method(&cipher, "getIV", "()[B", &[])?.l()?;
        let iv = env.convert_byte_array(JByteArray::from(iv_obj))?;
        let input = env.byte_array_from_slice(plaintext)?;
        let ciphertext_obj = env
            .call_method(&cipher, "doFinal", "([B)[B", &[(&input).into()])?
            .l()?;
        let ciphertext = env.convert_byte_array(JByteArray::from(ciphertext_obj))?;

        let mut blob = Vec::with_capacity(1 + iv.len() + ciphertext.len());
        blob.push(iv.len() as u8);
        blob.extend_from_slice(&iv);
        blob.extend_from_slice(&ciphertext);
        Ok(blob)
    }

    fn decrypt(
        env: &mut JNIEnv,
        iv: &[u8],
        ciphertext: &[u8],
    ) -> Result<Vec<u8>, jni::errors::Error> {
        // Decryption must never create a replacement alias. A newly generated
        // key cannot open the existing blob and hides the real recovery issue.
        let key = get_existing_key(env)?;
        let cipher = new_cipher(env)?;

        let iv_arr = env.byte_array_from_slice(iv)?;
        let gcm_spec = env.new_object(
            "javax/crypto/spec/GCMParameterSpec",
            "(I[B)V",
            &[GCM_TAG_BITS.into(), (&iv_arr).into()],
        )?;
        env.call_method(
            &cipher,
            "init",
            "(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V",
            &[DECRYPT_MODE.into(), (&key).into(), (&gcm_spec).into()],
        )?;

        let input = env.byte_array_from_slice(ciphertext)?;
        let plaintext_obj = env
            .call_method(&cipher, "doFinal", "([B)[B", &[(&input).into()])?
            .l()?;
        env.convert_byte_array(JByteArray::from(plaintext_obj))
    }

    fn new_cipher<'local>(env: &mut JNIEnv<'local>) -> Result<JObject<'local>, jni::errors::Error> {
        let transformation = env.new_string("AES/GCM/NoPadding")?;
        env.call_static_method(
            "javax/crypto/Cipher",
            "getInstance",
            "(Ljava/lang/String;)Ljavax/crypto/Cipher;",
            &[(&transformation).into()],
        )?
        .l()
    }

    fn get_or_create_key<'local>(
        env: &mut JNIEnv<'local>,
    ) -> Result<JObject<'local>, jni::errors::Error> {
        let alias = env.new_string(KEYSTORE_ALIAS)?;
        let provider = env.new_string(KEYSTORE_PROVIDER)?;

        let key_store = env
            .call_static_method(
                "java/security/KeyStore",
                "getInstance",
                "(Ljava/lang/String;)Ljava/security/KeyStore;",
                &[(&provider).into()],
            )?
            .l()?;
        env.call_method(
            &key_store,
            "load",
            "(Ljava/security/KeyStore$LoadStoreParameter;)V",
            &[(&JObject::null()).into()],
        )?;

        let exists = env
            .call_method(
                &key_store,
                "containsAlias",
                "(Ljava/lang/String;)Z",
                &[(&alias).into()],
            )?
            .z()?;
        if exists {
            return env
                .call_method(
                    &key_store,
                    "getKey",
                    "(Ljava/lang/String;[C)Ljava/security/Key;",
                    &[(&alias).into(), (&JObject::null()).into()],
                )?
                .l();
        }

        let generator = env
            .call_static_method(
                "javax/crypto/KeyGenerator",
                "getInstance",
                "(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;",
                &[(&env.new_string("AES")?).into(), (&provider).into()],
            )?
            .l()?;

        let builder = env.new_object(
            "android/security/keystore/KeyGenParameterSpec$Builder",
            "(Ljava/lang/String;I)V",
            &[(&alias).into(), PURPOSE_ENCRYPT_DECRYPT.into()],
        )?;
        let block_modes = string_array(env, "GCM")?;
        env.call_method(
            &builder,
            "setBlockModes",
            "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;",
            &[(&block_modes).into()],
        )?;
        let paddings = string_array(env, "NoPadding")?;
        env.call_method(
            &builder,
            "setEncryptionPaddings",
            "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;",
            &[(&paddings).into()],
        )?;
        env.call_method(
            &builder,
            "setKeySize",
            "(I)Landroid/security/keystore/KeyGenParameterSpec$Builder;",
            &[AES_KEY_BITS.into()],
        )?;
        let spec = env
            .call_method(
                &builder,
                "build",
                "()Landroid/security/keystore/KeyGenParameterSpec;",
                &[],
            )?
            .l()?;

        env.call_method(
            &generator,
            "init",
            "(Ljava/security/spec/AlgorithmParameterSpec;)V",
            &[(&spec).into()],
        )?;
        env.call_method(&generator, "generateKey", "()Ljavax/crypto/SecretKey;", &[])?
            .l()
    }

    fn get_existing_key<'local>(
        env: &mut JNIEnv<'local>,
    ) -> Result<JObject<'local>, jni::errors::Error> {
        let alias = env.new_string(KEYSTORE_ALIAS)?;
        let provider = env.new_string(KEYSTORE_PROVIDER)?;
        let key_store = env
            .call_static_method(
                "java/security/KeyStore",
                "getInstance",
                "(Ljava/lang/String;)Ljava/security/KeyStore;",
                &[(&provider).into()],
            )?
            .l()?;
        env.call_method(
            &key_store,
            "load",
            "(Ljava/security/KeyStore$LoadStoreParameter;)V",
            &[(&JObject::null()).into()],
        )?;
        env.call_method(
            &key_store,
            "getKey",
            "(Ljava/lang/String;[C)Ljava/security/Key;",
            &[(&alias).into(), (&JObject::null()).into()],
        )?
        .l()
    }

    fn string_array<'local>(
        env: &mut JNIEnv<'local>,
        value: &str,
    ) -> Result<JObject<'local>, jni::errors::Error> {
        let element = env.new_string(value)?;
        let array = env.new_object_array(1, "java/lang/String", &element)?;
        Ok(array.into())
    }
}

#[cfg(target_os = "android")]
/// Returns whether the synced Situate rules changed what this device enforces.
fn run_android_background_sync_at(data_dir: &Path, situate_rules: &Path) -> Result<bool, String> {
    let _diagnostic = freeze_diagnostics::Span::new(freeze_diagnostics::Operation::BackgroundRelay);
    // WorkManager cancellation cannot interrupt a JNI call already waiting on
    // HTTP. Reuse the foreground gate so resumed local saves stay available.
    let mut gate = RelayDatabaseGate::acquire(freeze_diagnostics::DatabaseUser::BackgroundRelay)?;
    let database_path = app_database_path_from_data_dir(data_dir);
    if !database_path.exists() {
        return Ok(false);
    }
    let recovery_key = database_recovery_key(&database_path)?;
    let connection = open_database_at(&database_path, &recovery_key)?;
    cache_android_recovery_key(recovery_key.clone());
    if !sync::is_sync_enabled(&connection).map_err(sync::Error::into_string)? {
        return Ok(false);
    }
    let Some(relay_url) =
        metadata_value(&connection, SYNC_RELAY_URL)?.filter(|value| !value.is_empty())
    else {
        return Ok(false);
    };
    let Some(pairing_code) =
        sync::read_pairing_code(&connection).map_err(sync::Error::into_string)?
    else {
        return Ok(false);
    };
    let key = sync::crypto::SyncKey::from_pairing_code(&pairing_code)
        .map_err(sync::Error::into_string)?;
    // Background work is capped by Android. Apply ordinary incremental batches
    // here; potentially large checkpoint promotion waits for the foreground.
    sync::relay_client::sync_once_with_network_gate(
        &connection,
        &relay_url,
        &key,
        sync::relay_client::SyncOptions::background()
            .with_download_cache(sync_download_cache_dir(data_dir)),
        &mut gate,
    )
    .map_err(sync::Error::into_string)?;
    task_notifications::publish(&connection)?;
    // Without the WebView, nothing else brings other devices' mode changes to
    // blocking until Balance is opened. A failure here waits for the foreground.
    let remote = read_entity_collection(&connection, "situateRules")?
        .as_array()
        .and_then(|rules| rules.first().cloned());
    match situate::adopt_background_sync(data_dir, situate_rules, remote) {
        Ok(changed) => Ok(changed),
        Err(error) => {
            log::warn!("Could not apply synced Situate rules in the background: {error}");
            Ok(false)
        }
    }
}

fn missing_recovery_key_error() -> String {
    "The encrypted Balance database exists, but its recovery key is not in this keychain."
        .to_string()
}

fn generate_recovery_key() -> String {
    database_keys::RecoveryKey::generate()
        .canonical()
        .to_string()
}

fn app_database_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .data_dir()
        .map(|directory| directory.join(APP_DATA_DIR).join(APP_DATABASE_FILE))
        .map_err(|error| error.to_string())
}

#[cfg(any(test, target_os = "android"))]
fn app_database_path_from_data_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(APP_DATA_DIR).join(APP_DATABASE_FILE)
}

// ---------------------------------------------------------------------------
// Multi-device sync command surface (see src/sync).
// ---------------------------------------------------------------------------

/// Open the encrypted DB and run `task`. Sync replicates the `operations` log
/// as ordinary rows, so a writing connection needs nothing beyond the normal
/// open path whether or not sync is enabled.
fn with_database<T>(
    app: &tauri::AppHandle,
    task: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut connection = open_database(app)?;
    task(&mut connection)
}

/// Write a timestamped JSON backup of the current state into the app data dir,
/// so enabling sync (which rewrites the operation log) can never lose data.
fn backup_state_before_sync(app: &tauri::AppHandle, connection: &Connection) -> Result<(), String> {
    let Some(state) = read_app_state_from_database(connection)? else {
        return Ok(()); // nothing to back up yet
    };
    let dir = app_database_path(app)?
        .parent()
        .ok_or_else(|| "no data dir".to_string())?
        .join("backups");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let stamp = current_timestamp().replace([':', '.'], "-");
    let path = dir.join(format!("pre-sync-{stamp}.json"));
    fs::write(
        &path,
        serde_json::to_vec_pretty(&state).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn sync_settings_from_database(connection: &Connection) -> Result<SyncSettings, String> {
    Ok(SyncSettings {
        enabled: sync::is_sync_enabled(connection).map_err(sync::Error::into_string)?,
        pairing_code: sync::read_pairing_code(connection).map_err(sync::Error::into_string)?,
        relay_url: metadata_value(connection, SYNC_RELAY_URL)?.unwrap_or_default(),
    })
}

/// Device-local sync configuration. This metadata lives in the encrypted DB but
/// is not part of the replicated `operations` CRR, so dev and production share
/// it on one device without sending it to peers.
#[tauri::command]
async fn get_sync_settings(app: tauri::AppHandle) -> Result<SyncSettings, String> {
    run_database_task(move || {
        let startup = take_startup_database_connection(&app, StartupDatabaseRead::SyncSettings)?;
        let result = sync_settings_from_database(&startup.connection);
        if let Ok(settings) = &result {
            let relay_required = settings.enabled
                && settings.pairing_code.is_some()
                && !settings.relay_url.is_empty();
            finish_startup_database_read(
                startup,
                StartupDatabaseRead::SyncSettings,
                Some(relay_required),
            );
        }
        result
    })
    .await
}

#[tauri::command]
async fn set_sync_relay_url(
    app: tauri::AppHandle,
    relay_url: String,
) -> Result<SyncSettings, String> {
    run_database_task(move || {
        let connection = open_database(&app)?;
        let relay_url = normalize_sync_relay_url(&relay_url)?;
        if relay_url.is_empty() {
            delete_metadata(&connection, SYNC_RELAY_URL)?;
        } else {
            set_metadata(&connection, SYNC_RELAY_URL, &relay_url)?;
        }
        sync_settings_from_database(&connection)
    })
    .await
}

/// Generate a fresh account sync key and return its QR/pairing code. The new
/// device scans this; both devices then share the same end-to-end key.
#[tauri::command]
async fn sync_new_pairing_code() -> Result<String, String> {
    Ok(sync::crypto::SyncKey::generate().to_pairing_code())
}

/// Trim and fully validate a pairing code before sync setup touches the
/// database. Checking only the prefix is unsafe: enabling a joiner clears its
/// local materialized state in preparation for bootstrap, so a malformed key
/// must be rejected before that work begins.
fn normalize_sync_pairing_code(pairing_code: &str) -> Result<String, String> {
    let pairing_code = pairing_code.trim();
    sync::crypto::SyncKey::from_pairing_code(pairing_code).map_err(sync::Error::into_string)?;
    Ok(pairing_code.to_string())
}

/// Enable sync as the **primary** device: keep this device's data as the shared
/// baseline (snapshots it into the synced operation log). Backs up first. The
/// pairing code is stored in the encrypted DB for automatic sync.
#[tauri::command]
async fn sync_enable_primary(
    app: tauri::AppHandle,
    pairing_code: String,
    relay_url: Option<String>,
) -> Result<SyncSettings, String> {
    let pairing_code = normalize_sync_pairing_code(&pairing_code)?;
    let relay_url = relay_url
        .map(|url| normalize_sync_relay_url(&url))
        .transpose()?;
    run_database_task(move || {
        sync::lan_service::forget_key();
        let connection = open_database(&app)?;
        backup_state_before_sync(&app, &connection)?;
        sync::enable_primary(&connection).map_err(sync::Error::into_string)?;
        sync::store_pairing_code(&connection, &pairing_code).map_err(sync::Error::into_string)?;
        set_metadata(&connection, SYNC_COMPACTION_COORDINATOR, "true")?;
        // Save the endpoint under the same database guard as the key, so an
        // automatic pass cannot observe a half-configured setup.
        if let Some(url) = relay_url {
            set_metadata(&connection, SYNC_RELAY_URL, &url)?;
        }
        sync_settings_from_database(&connection)
    })
    .await
}

/// Enable sync as a **joining** device: adopt the primary's data, clearing this
/// device's local data (which is backed up first).
#[tauri::command]
async fn sync_enable_joiner(
    app: tauri::AppHandle,
    pairing_code: String,
    relay_url: Option<String>,
) -> Result<SyncSettings, String> {
    let pairing_code = normalize_sync_pairing_code(&pairing_code)?;
    let relay_url = relay_url
        .map(|url| normalize_sync_relay_url(&url))
        .transpose()?;
    run_database_task(move || {
        sync::lan_service::forget_key();
        let connection = open_database(&app)?;
        backup_state_before_sync(&app, &connection)?;
        sync::enable_joiner(&connection).map_err(sync::Error::into_string)?;
        sync::store_pairing_code(&connection, &pairing_code).map_err(sync::Error::into_string)?;
        set_metadata(&connection, SYNC_COMPACTION_COORDINATOR, "false")?;
        // Save the endpoint under the same database guard as the key, so an
        // automatic pass cannot observe a half-configured setup.
        if let Some(url) = relay_url {
            set_metadata(&connection, SYNC_RELAY_URL, &url)?;
        }
        sync_settings_from_database(&connection)
    })
    .await
}

const SYNC_PROGRESS_EVENT: &str = "balance-sync-progress";

/// Chunks of interrupted relay downloads (ciphertext only), shared by the
/// foreground app and Android's background worker.
fn sync_download_cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(APP_DATA_DIR).join("sync-download-cache")
}

fn sync_progress_sink(app: &tauri::AppHandle) -> sync::relay_client::ProgressSink {
    let app = app.clone();
    std::sync::Arc::new(move |progress| {
        let _ = app.emit(SYNC_PROGRESS_EVENT, progress);
    })
}

/// Perform one complete incremental relay pass. All automatic and manual
/// triggers share this command so retries, cursors, outbox durability, and
/// checkpoint races have exactly one implementation.
#[tauri::command]
async fn sync_relay_once(
    app: tauri::AppHandle,
    reason: String,
) -> Result<sync::relay_client::SyncPassResult, String> {
    let _diagnostic = freeze_diagnostics::Span::new(freeze_diagnostics::Operation::ForegroundRelay);
    let _ = reason;
    if connectivity::get_sync_network_offline(app.clone()).await == Some(true) {
        return Err(connectivity::OFFLINE.to_string());
    }
    run_foreground_relay_task(move |gate| {
        let startup = take_startup_database_connection(&app, StartupDatabaseRead::RelaySync)?;
        let result = (|| {
            let connection = &startup.connection;
            if !sync::is_sync_enabled(connection).map_err(sync::Error::into_string)? {
                return Err("Sync is not enabled on this device.".to_string());
            }
            let relay_url = metadata_value(connection, SYNC_RELAY_URL)?
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "Set a relay server URL first.".to_string())?;
            let pairing_code = sync::read_pairing_code(connection)
                .map_err(sync::Error::into_string)?
                .ok_or_else(|| "This device's sync key is missing.".to_string())?;
            let key = sync::crypto::SyncKey::from_pairing_code(&pairing_code)
                .map_err(sync::Error::into_string)?;
            maybe_checkpoint_operation_log(connection)?;
            let force_checkpoint = operation_log_checkpoint_due(connection, 1)?;
            // Relay checkpoint commits use the generation epoch/sequence as a
            // compare-and-swap guard, so any foreground device that has pulled
            // the complete manifest can compact safely. Keeping this restricted
            // to the original database coordinator allowed an offline Mac to
            // strand active phones at the generation limit.
            let mut options = sync::relay_client::SyncOptions::foreground(true)
                .forcing_checkpoint(force_checkpoint)
                .with_progress(sync_progress_sink(&app));
            if let Ok(data_dir) = app.path().data_dir() {
                options = options.with_download_cache(sync_download_cache_dir(&data_dir));
            }
            let pass = sync::relay_client::sync_once_with_network_gate(
                connection, &relay_url, &key, options, gate,
            )
            .map_err(sync::Error::into_string)?;
            if pass.checkpoint_committed {
                delete_metadata(connection, SYNC_LOG_DIRTY_SINCE_MS)?;
            }
            Ok(pass)
        })();
        // Polls run every few seconds while devices are active and hold the
        // database lock that undo and saves wait on. Local writes already
        // republish through their own housekeeping, so only incoming changes
        // need the projections refreshed here.
        let state_changed = result
            .as_ref()
            .is_ok_and(|pass| pass.state_changed || pass.checkpoint_committed);
        #[cfg(target_os = "macos")]
        if state_changed || (result.is_ok() && !macos_widget::published_snapshot_is_current()) {
            if let Err(error) = macos_widget::publish_snapshot(&startup.connection) {
                eprintln!("Could not refresh the macOS widget: {error}");
            }
        }
        if state_changed {
            if let Err(error) = task_notifications::publish(&startup.connection) {
                log::warn!("Could not refresh task notifications after sync: {error}");
            }
        }
        finish_startup_database_read(startup, StartupDatabaseRead::RelaySync, None);
        result
    })
    .await
}

/// Sync directly with paired devices on the same local network. The exchange
/// takes the database guard per phase and never across socket I/O, so it is
/// not wrapped in `run_database_task`.
#[tauri::command]
async fn sync_local_network_once(
    app: tauri::AppHandle,
) -> Result<sync::lan_service::PassResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Passes run every few seconds; only the first opens the database, so
        // polling with nobody nearby never competes with undo and saves.
        if !sync::lan_service::has_key() {
            // Install under the guard: changing the pairing forgets the key
            // under the same guard, so an older key can never be installed
            // after the new one was stored.
            let _guard = database_access_guard(freeze_diagnostics::DatabaseUser::LocalNetwork)?;
            let connection = open_database(&app)?;
            if !sync::is_sync_enabled(&connection).map_err(sync::Error::into_string)? {
                return Ok(sync::lan_service::PassResult::default());
            }
            let Some(pairing_code) =
                sync::read_pairing_code(&connection).map_err(sync::Error::into_string)?
            else {
                return Ok(sync::lan_service::PassResult::default());
            };
            let key = sync::crypto::SyncKey::from_pairing_code(&pairing_code)
                .map_err(sync::Error::into_string)?;
            sync::lan_service::ensure(&app, &key).map_err(sync::Error::into_string)?;
        }
        let result = sync::lan_service::sync_nearby();
        if result.state_changed {
            refresh_projections_after_sync(&app);
        }
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// A nearby device delivered operations to this one while it was serving.
fn after_local_network_merge(app: &tauri::AppHandle) {
    refresh_projections_after_sync(app);
    let _ = app.emit(LOCAL_NETWORK_SYNC_EVENT, ());
}

fn refresh_projections_after_sync(app: &tauri::AppHandle) {
    let refreshed = (|| -> Result<(), String> {
        let _guard = database_access_guard(freeze_diagnostics::DatabaseUser::LocalNetwork)?;
        let connection = open_database(app)?;
        #[cfg(target_os = "macos")]
        if let Err(error) = macos_widget::publish_snapshot(&connection) {
            eprintln!("Could not refresh the macOS widget: {error}");
        }
        task_notifications::publish(&connection)
    })();
    if let Err(error) = refreshed {
        log::warn!("Could not refresh widgets and notifications after local sync: {error}");
    }
}

/// Export only one-way, account-keyed tokens and structural sync metadata.
/// Raw strings from the encrypted database, the pairing code, relay URL, and
/// recovery key never enter the returned JSON.
#[tauri::command]
async fn sync_anonymous_diagnostics(
    app: tauri::AppHandle,
    frontend_state_json: String,
    rendered_plan_json: String,
    nearby_dates: Vec<String>,
) -> Result<String, String> {
    let version = app.package_info().version.to_string();
    run_database_task(move || {
        let frontend_state = serde_json::from_str::<Value>(&frontend_state_json)
            .map_err(|error| format!("Could not read the current app state: {error}"))?;
        let rendered_plan = serde_json::from_str::<Value>(&rendered_plan_json)
            .map_err(|error| format!("Could not read the rendered planner snapshot: {error}"))?;
        let connection = open_database(&app)?;
        if !sync::is_sync_enabled(&connection).map_err(sync::Error::into_string)? {
            return Err("Sync is not enabled on this device.".to_string());
        }
        let pairing_code = sync::read_pairing_code(&connection)
            .map_err(sync::Error::into_string)?
            .ok_or_else(|| "This device's sync key is missing.".to_string())?;
        let key = sync::crypto::SyncKey::from_pairing_code(&pairing_code)
            .map_err(sync::Error::into_string)?;
        sync::diagnostics::anonymous_sync_trace(
            &connection,
            &key,
            &version,
            std::env::consts::OS,
            Some(frontend_state),
            Some(rendered_plan),
            &nearby_dates,
        )
        .and_then(|trace| {
            serde_json::to_string_pretty(&trace)
                .map_err(|error| sync::Error::Codec(error.to_string()))
        })
        .map_err(sync::Error::into_string)
    })
    .await
}

// These commands use neither the database lock nor planner state. A blocked
// database worker must not prevent exporting the retained freeze report.
#[tauri::command]
fn record_freeze_diagnostic(event: freeze_diagnostics::WebEvent) {
    freeze_diagnostics::record(event.into());
}

#[tauri::command]
async fn export_freeze_diagnostics() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(freeze_diagnostics::export)
        .await
        .map_err(|_| "Could not prepare freeze diagnostics.".to_string())?
}

#[tauri::command]
async fn save_freeze_diagnostics(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let report = freeze_diagnostics::export()?;
        #[cfg(target_os = "android")]
        {
            let _ = app;
            android_keystore::save_freeze_report(&report).map(str::to_string)
        }
        #[cfg(not(target_os = "android"))]
        {
            let directory = app
                .path()
                .download_dir()
                .map_err(|_| "Downloads folder is unavailable.".to_string())?;
            fs::create_dir_all(&directory)
                .map_err(|_| "Could not create the report folder.".to_string())?;
            fs::write(directory.join("balance-freeze-report.json"), report)
                .map_err(|_| "Could not save the freeze report.".to_string())?;
            Ok("Saved balance-freeze-report.json in Downloads.".to_string())
        }
    })
    .await
    .map_err(|_| "Could not export freeze diagnostics.".to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    disable_automatic_text_substitutions();

    // Register every plugin on the builder so Tauri initializes the complete
    // plugin store before the runtime reaches Ready and starts setup. Registering
    // a mobile plugin through AppHandle::plugin during setup holds Tauri's
    // PluginStore mutex while synchronously dispatching initialization to the
    // Android UI thread. WebView navigation on that thread also reads the plugin
    // store, creating a lock inversion that leaves the app on a blank window.
    let mut builder = tauri::Builder::default();

    if cfg!(debug_assertions) {
        builder = builder.plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .build(),
        );
    }

    #[cfg(all(feature = "typing-profile", target_os = "macos"))]
    {
        builder = builder.plugin(typing_profile::plugin());
    }

    builder = builder.plugin(tauri_plugin_dialog::init()).plugin(
        tauri_plugin_opener::Builder::new()
            .open_js_links_on_click(false)
            .build(),
    );

    #[cfg(mobile)]
    {
        builder = builder
            .plugin(tauri_plugin_barcode_scanner::init())
            .plugin(tauri_plugin_haptics::init());
    }

    let app = builder
        .setup(|app| {
            situate::start(app.handle().clone());
            if let Ok(directory) = app.path().app_data_dir() {
                freeze_diagnostics::start(
                    directory.join("freeze-diagnostics"),
                    app.package_info().version.to_string(),
                    env!("GIT_COMMIT").to_string(),
                );
            }
            #[cfg(target_os = "macos")]
            {
                let _ = connectivity::offline(app.handle());
                restore_macos_main_window_frame(app)?;
                fullscreen::install(app)?;
                install_paste_and_match_style_menu(app)?;
                install_macos_alt_shortcut_monitor(app);
                #[cfg(debug_assertions)]
                install_siri_request_handler(app.handle());
            }

            // On Android debug builds, run the real two-database pairing and
            // transport flow on-device. CI greps logcat for the marker below.
            // Complete it during setup so its independent SQLCipher connections
            // cannot race the frontend's first open of the real app database.
            #[cfg(all(target_os = "android", debug_assertions))]
            {
                if is_android_owner_user() {
                    let handle = app.handle();
                    let outcome = (|| -> Result<Option<sync::SyncSelftestProfile>, String> {
                        let scratch = app_database_path(handle)?
                            .parent()
                            .ok_or("no data dir")?
                            .to_path_buf();
                        let profile_marker = scratch.join("large-sync-profile-complete");
                        if profile_marker.exists() {
                            return Ok(None);
                        }
                        let profile = sync::selftest(&scratch).map_err(sync::Error::into_string)?;
                        fs::write(&profile_marker, b"complete")
                            .map_err(|error| error.to_string())?;
                        Ok(Some(profile))
                    })();
                    match outcome {
                        Ok(Some(profile)) => {
                            let profile = serde_json::to_string(&profile)
                                .unwrap_or_else(|error| format!("{{\"error\":\"{error}\"}}"));
                            log::info!("BALANCE_SYNC_E2E_PROFILE: {profile}");
                            eprintln!("BALANCE_SYNC_E2E_PROFILE: {profile}");
                            log::info!("BALANCE_SYNC_E2E: OK");
                            eprintln!("BALANCE_SYNC_E2E: OK");
                        }
                        Ok(None) => {}
                        Err(e) => {
                            log::error!("BALANCE_SYNC_E2E: FAIL {e}");
                            eprintln!("BALANCE_SYNC_E2E: FAIL {e}");
                        }
                    }

                    let profile = (|| -> Result<Option<String>, String> {
                        let scratch = app_database_path(handle)?
                            .parent()
                            .ok_or("no data dir")?
                            .to_path_buf();
                        let profile_marker = scratch.join("android-startup-profile-complete");
                        if profile_marker.exists() {
                            return Ok(None);
                        }
                        let profile = profile_android_database_startup(&scratch)?;
                        fs::write(&profile_marker, profile.as_bytes())
                            .map_err(|error| error.to_string())?;
                        Ok(Some(profile))
                    })();
                    match profile {
                        Ok(Some(profile)) => {
                            log::info!("BALANCE_ANDROID_STARTUP_PROFILE: {profile}");
                            eprintln!("BALANCE_ANDROID_STARTUP_PROFILE: {profile}");
                        }
                        Ok(None) => {}
                        Err(error) => {
                            log::error!("BALANCE_ANDROID_STARTUP_PROFILE_FAIL: {error}");
                            eprintln!("BALANCE_ANDROID_STARTUP_PROFILE_FAIL: {error}");
                        }
                    }
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && situate::active() {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            #[cfg(target_os = "macos")]
            if matches!(
                event,
                tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::ScaleFactorChanged { .. }
            ) {
                save_macos_main_window_frame(window);
            }

            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(all(feature = "typing-profile", target_os = "macos"))]
            typing_profile::typing_profile_type,
            #[cfg(all(feature = "typing-profile", target_os = "macos"))]
            typing_profile::typing_profile_take_persists,
            #[cfg(all(feature = "typing-profile", target_os = "macos"))]
            typing_profile::typing_profile_finish,
            voice_transcription::transcribe_voice_clips,
            situate::situate_load,
            window_buttons::set_native_window_buttons_hidden,
            fullscreen::toggle_window_fullscreen,
            fullscreen::window_fullscreen,
            situate::situate_save,
            situate::situate_permissions,
            situate::situate_notifications,
            situate::situate_extension,
            situate::situate_app_names,
            read_app_state,
            read_app_state_changes,
            pending_deep_links,
            acknowledge_deep_link,
            has_processed_siri_request,
            confirm_siri_request_saved,
            get_device_appearance,
            set_device_appearance,
            initialize_app_state,
            persist_operation,
            persist_operations_for_android_ci,
            undo_last_operation,
            redo_last_operation,
            list_recovery_entries,
            backup_browser::list_database_backups,
            backup_browser::read_database_backup,
            search_recovery_history,
            list_metadata,
            inspect_database,
            compact_database,
            get_database_maintenance_status,
            maintain_list_storage,
            get_list_storage_status,
            run_database_maintenance_if_needed,
            complete_database_maintenance_startup,
            restore_recovery_entry,
            get_recovery_key_status,
            confirm_recovery_key,
            rotate_database_recovery_key,
            recover_database_with_key,
            build_info,
            get_macos_widget_settings,
            set_macos_widget_hide_content_after_close,
            check_for_update,
            background_sync_status,
            install_update,
            save_export_file,
            get_export_settings,
            set_export_directory,
            reset_export_directory,
            reveal_path_in_file_manager,
            open_external_url,
            begin_haptic_drag,
            end_haptic_drag,
            perform_alignment_haptic,
            write_balance_clipboard,
            write_note_clipboard,
            read_balance_clipboard,
            get_sync_settings,
            set_sync_relay_url,
            sync_new_pairing_code,
            sync_enable_primary,
            sync_enable_joiner,
            sync_relay_once,
            sync_local_network_once,
            connectivity::get_sync_network_offline,
            sync_anonymous_diagnostics,
            record_freeze_diagnostic,
            export_freeze_diagnostics,
            save_freeze_diagnostics,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        #[cfg(target_os = "android")]
        if let tauri::RunEvent::ExitRequested { code: None, .. } = &event {
            // Ordinary Home/pause and explicit exits (which carry a code) keep
            // their existing handling. Only last-activity destruction ends here.
            android_lifecycle::exit_after_last_activity();
        }

        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            for url in urls {
                deliver_balance_deep_link(app_handle, url.to_string());
            }
        }

        #[cfg(target_os = "macos")]
        if matches!(event, tauri::RunEvent::Exit) {
            if let Err(error) = macos_haptic_drag::end() {
                eprintln!("Could not restore macOS haptics during shutdown: {error}");
            }
            if macos_widget::hides_content_after_close() {
                if let Err(error) = macos_widget::schedule_snapshot_expiration() {
                    eprintln!("Could not expire macOS widget content after shutdown: {error}");
                }
            }
        }

        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_browser_reads_deleted_content_without_changing_any_files() {
        let database = TestDatabaseAt::new("backup-browser-read-only");
        let key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &key).unwrap();
        replace_app_state(&mut connection, &test_state("Before accidental deletion")).unwrap();
        set_metadata(
            &connection,
            "private_test_metadata",
            "synthetic-private-value",
        )
        .unwrap();
        let expected = read_app_state_from_database(&connection).unwrap().unwrap();
        let backup = create_daily_database_backup_if_due(
            &connection,
            &database.path,
            &key,
            1_800_000_000_000,
        )
        .unwrap()
        .unwrap();
        replace_app_state(&mut connection, &test_state("After deletion")).unwrap();
        drop(connection);
        let live_bytes = fs::read(&database.path).unwrap();
        let backup_bytes = fs::read(&backup).unwrap();
        let directory_entries = || {
            let mut names = fs::read_dir(backup.parent().unwrap())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<Vec<_>>();
            names.sort();
            names
        };
        let before_names = directory_entries();
        let filename = backup.file_name().unwrap().to_str().unwrap();
        let content = backup_browser::read_at(&database.path, filename, &key).unwrap();
        assert_eq!(content["plans"], expected["plans"]);
        assert_eq!(content["templates"], expected["templates"]);
        assert_eq!(
            content
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect::<std::collections::BTreeSet<_>>(),
            [
                "plans",
                "templates",
                "listTemplates",
                "lists",
                "metrics",
                "metricEntries",
                "notes",
                "projects",
                "projectCheckIns"
            ]
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>()
        );
        assert!(!content.to_string().contains("synthetic-private-value"));
        assert!(!backup_bytes
            .windows(b"Before accidental deletion".len())
            .any(|bytes| bytes == b"Before accidental deletion"));
        assert_eq!(fs::read(&database.path).unwrap(), live_bytes);
        assert_eq!(fs::read(&backup).unwrap(), backup_bytes);
        assert_eq!(directory_entries(), before_names);

        assert!(
            backup_browser::read_at(&database.path, filename, &generate_recovery_key()).is_err()
        );
        // An old key remains usable without changing the live database key.
        assert!(backup_browser::read_at(&database.path, filename, &key).is_ok());
        assert_eq!(fs::read(&backup).unwrap(), backup_bytes);
    }

    #[test]
    fn backup_browser_lists_only_final_files_and_rejects_unsafe_paths() {
        let database = TestDatabaseAt::new("backup-browser-paths");
        assert!(backup_browser::list_at(&database.path).unwrap().is_empty());
        let directory = database.directory.join("backups");
        fs::create_dir(&directory).unwrap();
        for name in [
            "balance-daily-1-100.sqlite3",
            "balance-pre-compact-200.sqlite3",
            "balance-post-compact-300.sqlite3",
            ".balance-daily-1-400.tmp.sqlite3",
            "unrelated.sqlite3",
        ] {
            fs::write(directory.join(name), b"synthetic damaged file").unwrap();
        }
        let entries =
            serde_json::to_value(backup_browser::list_at(&database.path).unwrap()).unwrap();
        assert_eq!(entries.as_array().unwrap().len(), 3);
        assert_eq!(entries[0]["createdAtMs"], 300);
        assert_eq!(entries[2]["createdAtMs"], 100);
        let key = generate_recovery_key();
        for name in [
            "../balance.sqlite3",
            "/tmp/balance-daily-1-100.sqlite3",
            "..\\balance-daily-1-100.sqlite3",
            ".balance-daily-1-400.tmp.sqlite3",
            "balance-daily-1-999.sqlite3",
            "balance-daily-1-100.sqlite3",
        ] {
            assert!(
                backup_browser::read_at(&database.path, name, &key).is_err(),
                "{name}"
            );
        }
        #[cfg(unix)]
        {
            let linked_name = "balance-daily-1-500.sqlite3";
            std::os::unix::fs::symlink(
                directory.join("balance-daily-1-100.sqlite3"),
                directory.join(linked_name),
            )
            .unwrap();
            assert!(backup_browser::read_at(&database.path, linked_name, &key).is_err());
            assert_eq!(backup_browser::list_at(&database.path).unwrap().len(), 3);
            fs::rename(&directory, database.directory.join("original-backups")).unwrap();
            std::os::unix::fs::symlink(database.directory.join("original-backups"), &directory)
                .unwrap();
            assert!(backup_browser::list_at(&database.path).is_err());
            assert!(
                backup_browser::read_at(&database.path, "balance-daily-1-100.sqlite3", &key)
                    .is_err()
            );
        }
    }

    #[test]
    fn backup_browser_does_not_initialize_unsupported_schemas() {
        let database = TestDatabaseAt::new("backup-browser-unsupported");
        let directory = database.directory.join("backups");
        fs::create_dir(&directory).unwrap();
        let filename = "balance-daily-1-100.sqlite3";
        let path = directory.join(filename);
        let key = generate_recovery_key();
        let connection = Connection::open(&path).unwrap();
        apply_raw_database_key(&connection, &key).unwrap();
        connection
            .execute_batch(
                "create table unsupported (value text); insert into unsupported values ('synthetic');",
            )
            .unwrap();
        drop(connection);
        let before = fs::read(&path).unwrap();
        assert!(backup_browser::read_at(&database.path, filename, &key)
            .unwrap_err()
            .contains("unsupported schema"));
        assert_eq!(fs::read(&path).unwrap(), before);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_option_shortcuts_map_physical_keys_before_webkit() {
        for (key_code, code) in [
            (0, "KeyA"),
            (1, "KeyS"),
            (2, "KeyD"),
            (3, "KeyF"),
            (5, "KeyG"),
            (8, "KeyC"),
            (9, "KeyV"),
            (11, "KeyB"),
            (12, "KeyQ"),
            (13, "KeyW"),
            (14, "KeyE"),
            (15, "KeyR"),
            (17, "KeyT"),
            (30, "BracketRight"),
            (33, "BracketLeft"),
            (34, "KeyI"),
            (44, "Slash"),
            (45, "KeyN"),
        ] {
            assert_eq!(macos_alt_shortcut_code(key_code, false), Some(code));
        }

        for (key_code, code) in [
            (17, "KeyT"),
            (30, "BracketRight"),
            (33, "BracketLeft"),
            (44, "Slash"),
        ] {
            assert_eq!(macos_alt_shortcut_code(key_code, true), Some(code));
        }
        assert_eq!(macos_alt_shortcut_code(34, true), None);
        assert_eq!(macos_alt_shortcut_code(45, true), None);
        assert_eq!(macos_alt_shortcut_code(99, false), None);
    }

    #[derive(Default)]
    struct TestRecoveryKeyStore {
        active: Option<String>,
        pending: Option<String>,
        archived: HashMap<String, String>,
        fail_commit: bool,
    }

    impl TestRecoveryKeyStore {
        fn with_active(active: &str) -> Self {
            Self {
                active: Some(active.to_string()),
                ..Self::default()
            }
        }
    }

    impl RecoveryKeyRotationStore for TestRecoveryKeyStore {
        fn stage(
            &mut self,
            old_key: &str,
            new_key: &str,
            archive_account: &str,
        ) -> Result<(), String> {
            self.archived
                .insert(archive_account.to_string(), old_key.to_string());
            self.pending = Some(new_key.to_string());
            Ok(())
        }

        fn commit(&mut self, new_key: &str) -> Result<(), String> {
            if self.fail_commit {
                return Err("simulated active credential failure".to_string());
            }
            self.active = Some(new_key.to_string());
            Ok(())
        }

        fn finish(&mut self) -> Result<(), String> {
            self.pending = None;
            Ok(())
        }

        fn abort(&mut self, old_key: &str, archive_account: &str) -> Result<(), String> {
            self.active = Some(old_key.to_string());
            self.pending = None;
            self.archived.remove(archive_account);
            Ok(())
        }
    }

    fn release(tag_name: &str) -> GitHubRelease {
        GitHubRelease {
            tag_name: tag_name.to_string(),
            assets: vec![GitHubReleaseAsset {
                name: MACOS_RELEASE_DMG.to_string(),
            }],
        }
    }

    #[test]
    fn release_check_only_returns_strictly_newer_versions() {
        let current = semver::Version::parse("0.4.4").unwrap();

        let newer = available_update(&current, release("v0.5.0"))
            .unwrap()
            .unwrap();
        assert_eq!(newer.version, "0.5.0");
        assert_eq!(newer.url, GITHUB_LATEST_RELEASE_URL);

        for tag_name in ["v0.4.4", "v0.4.3"] {
            assert!(available_update(&current, release(tag_name))
                .unwrap()
                .is_none());
        }
    }

    #[test]
    fn mac_release_check_waits_for_the_mac_app() {
        let current = semver::Version::parse("0.4.4").unwrap();
        let without_mac_app = GitHubRelease {
            tag_name: "v0.5.0".to_string(),
            assets: Vec::new(),
        };
        let update = available_update(&current, without_mac_app).unwrap();
        assert_eq!(update.is_none(), MACOS_INSTALLS_UPDATES);
    }

    #[test]
    fn release_check_rejects_non_version_tags() {
        let current = semver::Version::parse("0.4.4").unwrap();
        let result = available_update(&current, release("latest"));

        assert!(result.is_err());
    }

    #[test]
    fn every_frontend_operation_has_persistence_and_undo_support() {
        let frontend_source = include_str!("../../src/lib/store.ts");
        let mut operation_types = std::collections::BTreeSet::new();
        let mut remaining = frontend_source;

        while let Some(commit_index) = remaining.find("commit(") {
            remaining = &remaining[commit_index + "commit(".len()..];
            let argument = remaining.trim_start();
            let Some(quoted) = argument.strip_prefix('\'') else {
                continue;
            };
            let Some(quote_index) = quoted.find('\'') else {
                continue;
            };
            operation_types.insert(&quoted[..quote_index]);
            remaining = &quoted[quote_index + 1..];
        }

        assert!(!operation_types.is_empty());

        let backend_source = include_str!("lib.rs");
        let apply_source = backend_source
            .split_once("fn apply_operation(")
            .expect("apply_operation must exist")
            .1
            .split_once("\n#[derive(Clone)]")
            .expect("apply_operation end marker must exist")
            .0;
        let undo_source = backend_source
            .split_once("fn build_domain_undo_operation(")
            .expect("build_domain_undo_operation must exist")
            .1
            .split_once("\nfn build_plan_item_patch_undo(")
            .expect("build_domain_undo_operation end marker must exist")
            .0;

        for operation_type in operation_types {
            if is_lists_metrics_operation(operation_type) {
                continue;
            }

            let match_arm = format!("\"{operation_type}\" =>");
            assert!(
                apply_source.contains(&match_arm),
                "Frontend operation {operation_type:?} has no apply_operation handler"
            );
            assert!(
                undo_source.contains(&match_arm),
                "Frontend operation {operation_type:?} has no undo handler"
            );
        }
    }

    #[test]
    fn siri_queue_retains_unacknowledged_urls_only() {
        let first = "balance://add?text=Synthetic&request=queue-first".to_string();
        let second = "balance://add?text=Synthetic&request=queue-second".to_string();
        PENDING_DEEP_LINKS
            .lock()
            .unwrap()
            .extend([first.clone(), second.clone()]);
        assert_eq!(pending_deep_links(), vec![first.clone(), second.clone()]);
        assert_eq!(pending_deep_links(), vec![first.clone(), second.clone()]);
        acknowledge_deep_link(first);
        assert_eq!(pending_deep_links(), vec![second.clone()]);
        acknowledge_deep_link(second);
        assert!(pending_deep_links().is_empty());
    }

    #[test]
    fn siri_receipt_is_atomic_and_survives_restart_undo_and_compaction() {
        let key = generate_recovery_key();
        let database = TestDatabase::new("siri-durable-receipt");
        let mut connection = open_database_at(&database.path, &key).unwrap();
        let state = test_state("Synthetic original day");
        replace_app_state(&mut connection, &state).unwrap();
        set_metadata(&connection, "sync_enabled", "true").unwrap();
        let mut plan = state["plans"][0].clone();
        plan["id"] = json!("siri-next-plan");
        plan["date"] = json!("2026-05-22");
        plan["items"][0]["id"] = json!("siri-synthetic-item");
        let mut operation = json!({
            "id": "op_device_test_2", "deviceId": "device_test", "sequence": 2,
            "type": "add_plan_item_from_siri", "timestamp": "2026-05-21T12:00:00Z",
            "payload": {
                "requestId": "durable-request", "date": "2026-05-22",
                "createdPlan": plan, "item": plan["items"][0], "heading": null,
                "headingId": "unused", "parentId": null, "position": 0,
                "reactivatedItemIds": []
            }
        });
        let mut invalid = operation.clone();
        invalid["payload"]["createdPlan"] = Value::Null;
        assert!(persist_operation_once(&mut connection, &invalid).is_err());
        assert!(!siri_request_processed(&connection, "durable-request").unwrap());
        assert!(persist_operation_once(&mut connection, &operation).unwrap());
        let added = read_app_state_from_database(&connection).unwrap().unwrap();
        assert!(added["operations"].as_array().unwrap().is_empty());
        drop(connection);
        let mut connection = open_database_at(&database.path, &key).unwrap();
        // Even a new operation ID and target date cannot replay this request.
        operation["id"] = json!("op_device_test_3");
        operation["sequence"] = json!(3);
        operation["payload"]["date"] = json!("2026-05-23");
        assert!(!persist_operation_once(&mut connection, &operation).unwrap());
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap(),
            added
        );
        undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert!(siri_request_processed(&connection, "durable-request").unwrap());
        assert!(!persist_operation_once(&mut connection, &operation).unwrap());
        redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
        assert!(siri_request_processed(&connection, "durable-request").unwrap());
        assert!(!persist_operation_once(&mut connection, &operation).unwrap());
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap()["plans"],
            added["plans"]
        );
    }

    #[test]
    fn siri_receipt_upgrade_preserves_existing_request_ids() {
        let key = generate_recovery_key();
        let database = TestDatabase::new("siri-receipt-upgrade");
        let mut connection = open_database_at(&database.path, &key).unwrap();
        replace_app_state(&mut connection, &test_state("Synthetic legacy state")).unwrap();
        upsert_operation(
            &connection,
            &json!({
                "id": "legacy-siri", "deviceId": "device_test", "sequence": 2,
                "type": "add_plan_item_from_siri", "timestamp": "2026-05-21T12:00:00Z",
                "payload": { "requestId": "legacy-request", "text": "Synthetic text" }
            }),
        )
        .unwrap();
        delete_metadata(&connection, "siri_receipts_migrated").unwrap();
        drop(connection);
        let connection = open_database_at(&database.path, &key).unwrap();
        assert!(siri_request_processed(&connection, "legacy-request").unwrap());
        assert_eq!(
            metadata_value(&connection, "siri_request:legacy-request")
                .unwrap()
                .as_deref(),
            Some("1")
        );
        sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
        assert!(siri_request_processed(&connection, "legacy-request").unwrap());
    }

    #[test]
    fn siri_add_persists_and_undoes_with_or_without_a_plan() {
        let recovery_key = generate_recovery_key();
        let siri_item = json!({
            "id": "plan_item_siri",
            "text": "Call Frank",
            "html": "Call Frank",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": []
        });
        let siri_heading = json!({
            "id": "plan_item_siri_heading",
            "text": "reminders from siri:",
            "html": "reminders from siri:",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": [siri_item.clone()]
        });

        let existing_database = TestDatabase::new("siri-existing-plan");
        let mut existing_connection =
            open_database_at(&existing_database.path, &recovery_key).unwrap();
        replace_app_state(&mut existing_connection, &test_state("Existing plan")).unwrap();
        persist_operation_to_database(
            &mut existing_connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "add_plan_item_from_siri",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "date": "2026-05-21",
                    "requestId": "request-existing",
                    "createdPlan": null,
                    "item": siri_item.clone(),
                    "heading": siri_heading.clone(),
                    "headingId": "plan_item_siri_heading",
                    "parentId": null,
                    "position": 0,
                    "reactivatedItemIds": []
                }
            }),
        )
        .unwrap();
        let added = read_app_state_from_database(&existing_connection)
            .unwrap()
            .unwrap();
        assert_eq!(added["plans"][0]["items"].as_array().unwrap().len(), 2);
        assert_eq!(
            added["plans"][0]["items"][0]["text"],
            "reminders from siri:"
        );
        assert_eq!(
            added["plans"][0]["items"][0]["children"][0]["text"],
            "Call Frank"
        );
        assert_eq!(added["plans"][0]["items"][1]["text"], "Wake up");
        let undone = undo_last_operation_in_database(&mut existing_connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["plans"][0]["items"].as_array().unwrap().len(), 1);

        let empty_database = TestDatabase::new("siri-empty-day");
        let mut empty_state = test_state("Removed plan");
        empty_state["plans"] = json!([]);
        let mut empty_connection = open_database_at(&empty_database.path, &recovery_key).unwrap();
        replace_app_state(&mut empty_connection, &empty_state).unwrap();
        persist_operation_to_database(
            &mut empty_connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "add_plan_item_from_siri",
                "timestamp": "2026-05-22T00:01:00Z",
                "payload": {
                    "date": "2026-05-22",
                    "requestId": "request-empty",
                    "createdPlan": {
                        "id": "plan_siri",
                        "date": "2026-05-22",
                        "title": "Friday, May 22",
                        "dailyReminder": "This shouldn't be aspirational",
                        "generatedFromTemplateId": null,
                        "createdAt": "2026-05-22T00:01:00Z",
                        "items": [siri_heading.clone()]
                    },
                    "item": siri_item,
                    "heading": siri_heading,
                    "headingId": "plan_item_siri_heading",
                    "parentId": null,
                    "position": 0,
                    "reactivatedItemIds": []
                }
            }),
        )
        .unwrap();
        let created = read_app_state_from_database(&empty_connection)
            .unwrap()
            .unwrap();
        assert_eq!(created["activePlanDate"], "2026-05-22");
        assert_eq!(
            created["plans"][0]["items"][0]["text"],
            "reminders from siri:"
        );
        assert_eq!(
            created["plans"][0]["items"][0]["children"][0]["text"],
            "Call Frank"
        );
        let undone = undo_last_operation_in_database(&mut empty_connection)
            .unwrap()
            .unwrap();
        assert!(undone["plans"].as_array().unwrap().is_empty());
        assert_eq!(undone["activePlanDate"], "2026-05-21");
        let redone = redo_last_operation_in_database(&mut empty_connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            redone["plans"][0]["items"][0]["children"][0]["text"],
            "Call Frank"
        );
    }

    #[test]
    fn siri_add_reuses_and_reactivates_an_existing_heading() {
        let recovery_key = generate_recovery_key();
        let database = TestDatabase::new("siri-existing-heading");
        let mut state = test_state("Existing heading");
        state["plans"][0]["items"] = json!([{
            "id": "plan_item_parent",
            "text": "Completed group",
            "html": "Completed group",
            "done": true,
            "startMinutes": null,
            "endMinutes": null,
            "children": [{
                "id": "plan_item_siri_heading",
                "text": "reminders from siri:",
                "html": "reminders from siri:",
                "done": true,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }]
        }]);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "add_plan_item_from_siri",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "date": "2026-05-21",
                    "requestId": "request-existing-heading",
                    "createdPlan": null,
                    "item": {
                        "id": "plan_item_siri",
                        "text": "  Preserve my spacing  ",
                        "html": "  Preserve my spacing  ",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    },
                    "heading": null,
                    "headingId": "plan_item_siri_heading",
                    "parentId": "plan_item_parent",
                    "position": -1,
                    "reactivatedItemIds": ["plan_item_parent", "plan_item_siri_heading"]
                }
            }),
        )
        .unwrap();

        let added = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(added["plans"][0]["items"][0]["done"], false);
        assert_eq!(added["plans"][0]["items"][0]["children"][0]["done"], false);
        assert_eq!(
            added["plans"][0]["items"][0]["children"][0]["children"][0]["text"],
            "  Preserve my spacing  "
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["plans"][0]["items"][0]["done"], true);
        assert_eq!(undone["plans"][0]["items"][0]["children"][0]["done"], true);
        assert!(undone["plans"][0]["items"][0]["children"][0]["children"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn encrypted_database_round_trips_state_after_reopen() {
        let database = TestDatabase::new("round-trip");
        let recovery_key = generate_recovery_key();
        let state = test_state("Private day");

        {
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &state).unwrap();
        }

        let connection = open_database_at(&database.path, &recovery_key).unwrap();
        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(saved["plans"][0]["title"], "Private day");
        assert_eq!(
            saved["plans"][0]["dailyReminder"],
            "This shouldn't be aspirational"
        );
        assert_eq!(
            saved["templates"][0]["items"][0]["options"][0]["text"],
            "Wake up"
        );
    }

    #[test]
    fn finalized_sync_artifacts_are_inert_after_upgrade() {
        let database = TestDatabase::new("finalized-sync-upgrade");
        let recovery_key = generate_recovery_key();
        let initial = test_state("Finalized sync upgrade");
        let expected = {
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &initial).unwrap();
            sync::enable_primary(&connection).unwrap();
            let expected = read_app_state_from_database(&connection).unwrap().unwrap();
            connection
                .execute_batch(
                    "create table sync_tombstones (id text primary key);
                     create table sync_legacy_cleanup_guard (id text primary key);
                     insert into metadata (key, value)
                     values ('legacy_sync_cleanup_finalized', 'true');",
                )
                .unwrap();
            expected
        };

        let connection = open_database_at(&database.path, &recovery_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap(),
            expected
        );
        sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
        assert_eq!(sync::local_op_ids(&connection).unwrap().len(), 1);
        assert_eq!(
            connection
                .query_row("select count(*) from sync_tombstones", [], |row| row
                    .get::<_, i64>(0),)
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row(
                    "select count(*) from sync_legacy_cleanup_guard",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            0
        );
    }

    #[test]
    fn new_databases_do_not_create_retired_sync_storage() {
        let database = TestDatabase::new("current-sync-schema");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Current schema")).unwrap();
        sync::enable_primary(&connection).unwrap();

        let retired_tables: i64 = connection
            .query_row(
                "select count(*) from sqlite_master
                 where type = 'table'
                   and name in ('sync_tombstones', 'sync_legacy_cleanup_guard')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let retired_metadata: i64 = connection
            .query_row(
                "select count(*) from metadata
                 where key in ('goal_data', 'lists_metrics_data',
                               'legacy_sync_cleanup_staged', 'legacy_sync_cleanup_finalized')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retired_tables, 0);
        assert_eq!(retired_metadata, 0);
    }

    #[test]
    fn optional_database_guard_yields_to_an_active_owner() {
        let lock = Mutex::new(());
        let active = lock.lock().unwrap();
        assert!(optional_database_access_guard(&lock).unwrap().is_none());
        drop(active);
        assert!(optional_database_access_guard(&lock).unwrap().is_some());
    }

    #[test]
    fn startup_connection_is_dropped_after_launch_reads_finish() {
        let database = TestDatabase::new("startup-connection-lifetime");
        let recovery_key = generate_recovery_key();
        let connection = open_database_at(&database.path, &recovery_key).unwrap();
        let startup = StartupDatabaseConnection {
            database_path: database.path.clone(),
            recovery_key,
            connection,
            recovery_status_read: false,
            app_state_read: false,
            export_settings_read: false,
            sync_settings_read: false,
            relay_sync_required: None,
            relay_sync_finished: false,
        };

        finish_startup_database_read(startup, StartupDatabaseRead::AppState, None);
        let startup = STARTUP_DATABASE_CONNECTION.lock().unwrap().take().unwrap();
        assert!(startup.app_state_read);
        assert!(!startup.recovery_status_read);

        finish_startup_database_read(startup, StartupDatabaseRead::RecoveryStatus, None);
        let startup = STARTUP_DATABASE_CONNECTION.lock().unwrap().take().unwrap();
        finish_startup_database_read(startup, StartupDatabaseRead::ExportSettings, None);
        let startup = STARTUP_DATABASE_CONNECTION.lock().unwrap().take().unwrap();
        finish_startup_database_read(startup, StartupDatabaseRead::SyncSettings, Some(false));
        assert!(STARTUP_DATABASE_CONNECTION.lock().unwrap().is_none());
    }

    fn generated_rotation_database(name: &str) -> (TestDatabaseAt, String, Value) {
        let database = TestDatabaseAt::new(name);
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Rotation preserves every field 🛡️");
        state["notes"] = json!([{
            "id": "rotation-note",
            "title": "Binary-safe values",
            "createdAt": "created",
            "updatedAt": "updated",
            "items": [{
                "id": "rotation-note-item",
                "text": "Unicode, commas, and null-like text: null",
                "html": "<strong>Unicode 🛡️</strong>",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "kind": "text",
                "children": []
            }]
        }]);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();
        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "rotation-operation",
                "deviceId": "rotation-device",
                "sequence": 41,
                "type": "set_active_plan_date",
                "timestamp": "2026-08-12T12:00:00Z",
                "payload": { "date": "2026-08-11" }
            }),
        )
        .unwrap();
        set_metadata(
            &connection,
            "rotation-extra-metadata",
            "Preserve values outside the rendered app state",
        )
        .unwrap();
        let expected = read_app_state_from_database(&connection).unwrap().unwrap();
        drop(connection);
        (database, recovery_key, expected)
    }

    fn assert_no_key_rotation_files(database_path: &Path) {
        let (working_path, rollback_path) = key_rotation_paths(database_path).unwrap();
        assert!(!working_path.exists());
        assert!(!rollback_path.exists());
    }

    #[test]
    fn key_rotation_preserves_all_data_and_archives_the_old_key() {
        let (database, old_key, expected_state) =
            generated_rotation_database("key-rotation-success");
        let backup_path = database.directory.join("old-key-backup.sqlite3");
        let source = open_database_at(&database.path, &old_key).unwrap();
        copy_database_snapshot(&source, &backup_path, &old_key).unwrap();
        let expected_operation_count: i64 = source
            .query_row("select count(*) from operations", [], |row| row.get(0))
            .unwrap();
        let expected_history_count: i64 = source
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .unwrap();
        drop(source);

        let new_key = generate_recovery_key();
        let archive_account = "database-recovery-key-archived-test";
        let mut key_store = TestRecoveryKeyStore::with_active(&old_key);
        rotate_database_key_at(
            &database.path,
            &old_key,
            &new_key,
            archive_account,
            &mut key_store,
        )
        .unwrap();

        assert_eq!(key_store.active.as_deref(), Some(new_key.as_str()));
        assert_eq!(key_store.pending, None);
        assert_eq!(
            key_store.archived.get(archive_account),
            Some(&old_key),
            "the old key must remain available for pre-rotation backups"
        );
        assert!(!database_key_matches(&database.path, &old_key));
        assert!(database_key_matches(&database.path, &new_key));

        let rotated = open_database_at(&database.path, &new_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&rotated).unwrap().unwrap(),
            expected_state
        );
        assert_eq!(
            rotated
                .query_row::<i64, _, _>("select count(*) from operations", [], |row| row.get(0))
                .unwrap(),
            expected_operation_count
        );
        assert_eq!(
            rotated
                .query_row::<i64, _, _>("select count(*) from history_entries", [], |row| {
                    row.get(0)
                })
                .unwrap(),
            expected_history_count
        );
        assert_eq!(
            metadata_value(&rotated, RECOVERY_KEY_CONFIRMED).unwrap(),
            Some("false".to_string())
        );
        drop(rotated);

        let old_backup = open_database_at(&backup_path, &old_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&old_backup).unwrap().unwrap(),
            expected_state
        );
        assert_no_key_rotation_files(&database.path);
    }

    #[test]
    fn key_rotation_rejects_a_corrupted_candidate_before_touching_credentials() {
        let (database, old_key, expected_state) =
            generated_rotation_database("key-rotation-corrupt-candidate");
        let new_key = generate_recovery_key();
        let archive_account = "database-recovery-key-archived-corrupt";
        let mut key_store = TestRecoveryKeyStore::with_active(&old_key);

        let error = rotate_database_key_at_with_checkpoint(
            &database.path,
            &old_key,
            &new_key,
            archive_account,
            &mut key_store,
            |checkpoint, path| {
                if checkpoint == KeyRotationCheckpoint::CandidateCopied {
                    let candidate = open_database_at(path, &new_key)?;
                    candidate
                        .execute(
                            "update metadata set value = 'corrupted' where key = 'rotation-extra-metadata'",
                            [],
                        )
                        .map_err(|error| error.to_string())?;
                }
                Ok(())
            },
        )
        .unwrap_err();

        assert!(error.contains("changed stored data"));
        assert_eq!(key_store.active.as_deref(), Some(old_key.as_str()));
        assert_eq!(key_store.pending, None);
        assert!(key_store.archived.is_empty());
        let original = open_database_at(&database.path, &old_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&original).unwrap().unwrap(),
            expected_state
        );
        assert_no_key_rotation_files(&database.path);
    }

    #[test]
    fn key_rotation_rolls_back_database_and_credentials_after_install_failure() {
        let (database, old_key, expected_state) =
            generated_rotation_database("key-rotation-install-rollback");
        let new_key = generate_recovery_key();
        let archive_account = "database-recovery-key-archived-rollback";
        let mut key_store = TestRecoveryKeyStore::with_active(&old_key);

        let error = rotate_database_key_at_with_checkpoint(
            &database.path,
            &old_key,
            &new_key,
            archive_account,
            &mut key_store,
            |checkpoint, _| {
                if checkpoint == KeyRotationCheckpoint::DatabaseInstalled {
                    return Err("simulated interruption after database installation".to_string());
                }
                Ok(())
            },
        )
        .unwrap_err();

        assert!(error.contains("simulated interruption"));
        assert_eq!(key_store.active.as_deref(), Some(old_key.as_str()));
        assert_eq!(key_store.pending, None);
        assert!(key_store.archived.is_empty());
        assert!(database_key_matches(&database.path, &old_key));
        assert!(!database_key_matches(&database.path, &new_key));
        let restored = open_database_at(&database.path, &old_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&restored).unwrap().unwrap(),
            expected_state
        );
        assert_no_key_rotation_files(&database.path);
    }

    #[test]
    fn key_rotation_restores_original_when_active_credential_update_fails() {
        let (database, old_key, expected_state) =
            generated_rotation_database("key-rotation-credential-rollback");
        let new_key = generate_recovery_key();
        let archive_account = "database-recovery-key-archived-credential-failure";
        let mut key_store = TestRecoveryKeyStore {
            fail_commit: true,
            ..TestRecoveryKeyStore::with_active(&old_key)
        };

        let error = rotate_database_key_at(
            &database.path,
            &old_key,
            &new_key,
            archive_account,
            &mut key_store,
        )
        .unwrap_err();

        assert!(error.contains("simulated active credential failure"));
        assert_eq!(key_store.active.as_deref(), Some(old_key.as_str()));
        assert_eq!(key_store.pending, None);
        assert!(key_store.archived.is_empty());
        assert!(database_key_matches(&database.path, &old_key));
        assert!(!database_key_matches(&database.path, &new_key));
        let restored = open_database_at(&database.path, &old_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&restored).unwrap().unwrap(),
            expected_state
        );
        assert_no_key_rotation_files(&database.path);
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn interrupted_rotation_selects_pending_key_for_an_installed_rotated_database() {
        let (database, old_key, _) = generated_rotation_database("key-rotation-crash-commit");
        let new_key = generate_recovery_key();
        let (working_path, rollback_path) = key_rotation_paths(&database.path).unwrap();
        let source = open_database_at(&database.path, &old_key).unwrap();
        copy_database_snapshot(&source, &working_path, &new_key).unwrap();
        copy_database_snapshot(&source, &rollback_path, &old_key).unwrap();
        drop(source);
        install_rotated_database(&working_path, &database.path).unwrap();

        assert_eq!(
            interrupted_key_rotation_action(
                &database.path,
                &working_path,
                &rollback_path,
                Some(&old_key),
                Some(&new_key),
            )
            .unwrap(),
            InterruptedKeyRotationAction::ActivatePending
        );
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn interrupted_rotation_prefers_intact_active_database_before_install() {
        let (database, old_key, _) = generated_rotation_database("key-rotation-crash-stage");
        let new_key = generate_recovery_key();
        let (working_path, rollback_path) = key_rotation_paths(&database.path).unwrap();
        let source = open_database_at(&database.path, &old_key).unwrap();
        copy_database_snapshot(&source, &working_path, &new_key).unwrap();
        copy_database_snapshot(&source, &rollback_path, &old_key).unwrap();
        drop(source);

        assert_eq!(
            interrupted_key_rotation_action(
                &database.path,
                &working_path,
                &rollback_path,
                Some(&old_key),
                Some(&new_key),
            )
            .unwrap(),
            InterruptedKeyRotationAction::KeepActive
        );
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn interrupted_rotation_restores_only_a_rollback_matching_the_active_key() {
        let (database, old_key, _) = generated_rotation_database("key-rotation-crash-restore");
        let wrong_key = generate_recovery_key();
        let (working_path, rollback_path) = key_rotation_paths(&database.path).unwrap();
        let source = open_database_at(&database.path, &old_key).unwrap();
        copy_database_snapshot(&source, &rollback_path, &old_key).unwrap();
        drop(source);
        fs::remove_file(&database.path).unwrap();

        assert_eq!(
            interrupted_key_rotation_action(
                &database.path,
                &working_path,
                &rollback_path,
                Some(&old_key),
                None,
            )
            .unwrap(),
            InterruptedKeyRotationAction::RestoreActiveRollback
        );
        assert!(interrupted_key_rotation_action(
            &database.path,
            &working_path,
            &rollback_path,
            Some(&wrong_key),
            None,
        )
        .is_err());
        assert!(
            rollback_path.exists(),
            "an unmatched rollback is never deleted"
        );
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn interrupted_rotation_can_finish_installing_a_verified_pending_copy() {
        let (database, old_key, _) = generated_rotation_database("key-rotation-crash-rename");
        let new_key = generate_recovery_key();
        let (working_path, rollback_path) = key_rotation_paths(&database.path).unwrap();
        let source = open_database_at(&database.path, &old_key).unwrap();
        copy_database_snapshot(&source, &working_path, &new_key).unwrap();
        drop(source);
        fs::remove_file(&database.path).unwrap();

        assert_eq!(
            interrupted_key_rotation_action(
                &database.path,
                &working_path,
                &rollback_path,
                Some(&old_key),
                Some(&new_key),
            )
            .unwrap(),
            InterruptedKeyRotationAction::InstallPendingWorking
        );
    }

    #[test]
    fn database_load_progress_reports_ordered_workspace_stages() {
        let database = TestDatabase::new("load-progress");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Progress day")).unwrap();

        let mut reported = Vec::new();
        let loaded = read_app_state_from_database_with_progress(&connection, |percent, stage| {
            reported.push((percent, stage))
        })
        .unwrap()
        .unwrap();

        assert_eq!(loaded["plans"][0]["title"], "Progress day");
        assert_eq!(
            reported,
            [
                (25, "Reading workspace settings"),
                (45, "Loading lists, metrics, and notes"),
                (60, "Loading templates"),
                (75, "Loading plans"),
                (90, "Preparing workspace"),
            ]
        );
        assert!(reported.windows(2).all(|pair| pair[0].0 < pair[1].0));
    }

    #[test]
    fn project_check_ins_persist_and_round_trip_undo_redo() {
        let database = TestDatabase::new("project-check-ins");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Synthetic projects");
        state["projects"] =
            json!([{"id": "project-test", "name": "Synthetic garden", "archived": false}]);
        state["projectCheckIns"] = json!([]);
        replace_app_state(&mut connection, &state).unwrap();
        let entry = json!({"id": "checkin-test", "projectId": "project-test", "progress": 35, "heart": 80, "createdAt": "2026-09-07T12:00:00Z"});
        let operation = json!({
            "id": "project-checkin-op", "deviceId": "device_test", "sequence": 2,
            "type": "check_in_project", "timestamp": "2026-09-07T12:00:00Z",
            "payload": {"projectId": "project-test", "entityChanges": {
                "version": 1, "upserts": [{"collection": "projectCheckIns", "key": "checkin-test", "position": 0, "value": entry}], "deletes": []
            }}
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let loaded = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(loaded["projects"], state["projects"]);
        assert_eq!(loaded["projectCheckIns"], json!([entry]));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["projectCheckIns"], json!([]));
        assert_eq!(undone["projects"], state["projects"]);
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["projectCheckIns"], json!([entry]));
    }

    #[test]
    fn template_questions_persist_and_round_trip_undo_redo() {
        let database = TestDatabase::new("template-questions");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let state = test_state("Synthetic template questions");
        replace_app_state(&mut connection, &state).unwrap();
        let question = json!({"id": "template_item_test", "question": "Ban laptop this morning?"});
        let operation = json!({
            "id": "template-question-op", "deviceId": "device_test", "sequence": 2,
            "type": "apply_entity_changes", "timestamp": "2026-09-30T08:00:00Z",
            "payload": {"action": "set_template_item_question", "itemId": "template_item_test", "entityChanges": {
                "version": 2, "deletes": [], "upserts": [{"collection": "templateQuestions", "key": "template_item_test",
                    "position": 0, "value": question, "patches": [sync::entities::diff(&Value::Null, &question)]}]
            }}
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let loaded = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(loaded["templateQuestions"], json!([question]));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["templateQuestions"], json!([]));
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["templateQuestions"], json!([question]));
    }

    #[test]
    fn incremental_reads_track_real_database_operations() {
        use state_changes::test_support::{apply, known_from_full, parse};
        let database = TestDatabase::new("incremental-reads");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Synthetic incremental day")).unwrap();
        let read = |connection: &Connection| read_frontend_app_state(connection).unwrap().unwrap();
        let initial = read(&connection);
        let full = parse(&state_changes::response(&initial, None, None).unwrap());
        // The frontend's first read is byte-identical to the legacy command.
        assert_eq!(
            serde_json::to_string(&full["state"]).unwrap(),
            initial.to_string()
        );
        let mut known = known_from_full(&full);
        let mut held = initial;

        let mut plan = held["plans"][0].clone();
        plan["id"] = json!("incremental-next-plan");
        plan["date"] = json!("2026-05-22");
        plan["items"][0]["id"] = json!("incremental-item");
        let note = json!({"id": "incremental-note", "title": "Synthetic note", "items": []});
        let operations = [
            json!({"id": "op_device_test_2", "deviceId": "device_test", "sequence": 2,
                "type": "add_plan_item_from_siri", "timestamp": "2026-05-21T12:00:00Z",
                "payload": {"requestId": "incremental-request", "date": "2026-05-22", "createdPlan": plan,
                    "item": plan["items"][0], "heading": null, "headingId": "unused", "parentId": null,
                    "position": 0, "reactivatedItemIds": []}}),
            json!({"id": "op_device_test_3", "deviceId": "device_test", "sequence": 3,
                "type": "apply_entity_changes", "timestamp": "2026-05-21T12:01:00Z",
                "payload": {"action": "create_note", "entityChanges": {"version": 2, "deletes": [], "upserts": [
                    {"collection": "notes", "key": "incremental-note", "position": 0, "value": note,
                        "patches": [sync::entities::diff(&Value::Null, &note)]}]}}}),
        ];
        let mut steps: Vec<Box<dyn Fn(&mut Connection)>> = Vec::new();
        for operation in operations {
            steps.push(Box::new(move |connection| {
                persist_operation_to_database(connection, &operation).unwrap();
            }));
        }
        steps.push(Box::new(|connection| {
            undo_last_operation_in_database(connection)
                .unwrap()
                .unwrap();
        }));
        steps.push(Box::new(|connection| {
            redo_last_operation_in_database(connection)
                .unwrap()
                .unwrap();
        }));
        steps.push(Box::new(|connection| {
            sync::checkpoint_operation_log_preserving_history(connection).unwrap();
        }));
        for step in steps {
            step(&mut connection);
            let expected = read(&connection);
            let changes = parse(&state_changes::response(&expected, Some(&known), None).unwrap());
            let (merged, merged_known) = apply(&held, &known, &changes["changes"]);
            assert_eq!(merged, expected);
            held = merged;
            known = merged_known;
        }
        // An unchanged database resends no records.
        let unchanged =
            parse(&state_changes::response(&read(&connection), Some(&known), None).unwrap());
        assert_eq!(unchanged["changes"]["collections"], json!({}));
        assert_eq!(unchanged["changes"]["valueHashes"], json!({}));
        // A store that holds the current revision is told so without a read;
        // any write moves the revision and returns only the changed records.
        let revision = state_revision(&connection).unwrap();
        let current = parse(
            &workspace_response(
                read_workspace_from(&connection, Some(revision)).unwrap(),
                Some(&known),
            )
            .unwrap(),
        );
        assert_eq!(current, json!({"current": true}));
        let edit = json!({"id": "op_device_test_9", "deviceId": "device_test", "sequence": 9,
            "type": "patch_plan_item", "timestamp": "2026-05-21T12:05:00Z",
            "payload": {"planId": "plan_today", "itemId": "plan_item_wake", "patch": {"text": "Synthetic revision edit"}}});
        persist_operation_to_database(&mut connection, &edit).unwrap();
        let changed = parse(
            &workspace_response(
                read_workspace_from(&connection, Some(revision)).unwrap(),
                Some(&known),
            )
            .unwrap(),
        );
        assert_eq!(
            changed["revision"],
            json!(state_revision(&connection).unwrap())
        );
        assert_eq!(
            changed["changes"]["collections"]["plans"]["records"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn template_item_conditions_persist_and_round_trip_undo_redo() {
        let database = TestDatabase::new("template-item-conditions");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let state = test_state("Synthetic template conditions");
        replace_app_state(&mut connection, &state).unwrap();
        let condition = json!({"id": "template_item_test", "noActiveProject": true});
        let operation = json!({
            "id": "template-condition-op", "deviceId": "device_test", "sequence": 2,
            "type": "apply_entity_changes", "timestamp": "2026-10-21T08:00:00Z",
            "payload": {"action": "set_template_item_no_active_project", "itemId": "template_item_test", "entityChanges": {
                "version": 2, "deletes": [], "upserts": [{"collection": "templateItemConditions", "key": "template_item_test",
                    "position": 0, "value": condition, "patches": [sync::entities::diff(&Value::Null, &condition)]}]
            }}
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let loaded = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(loaded["templateItemConditions"], json!([condition]));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["templateItemConditions"], json!([]));
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["templateItemConditions"], json!([condition]));
    }

    #[test]
    fn day_template_archives_persist_and_round_trip_undo_redo() {
        let database = TestDatabase::new("day-template-archives");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let state = test_state("Synthetic day template archives");
        replace_app_state(&mut connection, &state).unwrap();
        let archive = json!({"id": "template_default", "archivedAt": "2026-12-17T08:00:00Z"});
        let operation = json!({
            "id": "template-archive-op", "deviceId": "device_test", "sequence": 2,
            "type": "apply_entity_changes", "timestamp": "2026-12-17T08:00:00Z",
            "payload": {"action": "archive_day_template", "templateId": "template_default", "entityChanges": {
                "version": 2, "deletes": [], "upserts": [{"collection": "dayTemplateArchives", "key": "template_default",
                    "position": 0, "value": archive, "patches": [sync::entities::diff(&Value::Null, &archive)]}]
            }}
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let loaded = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(loaded["dayTemplateArchives"], json!([archive]));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["dayTemplateArchives"], json!([]));
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["dayTemplateArchives"], json!([archive]));
    }

    #[test]
    fn note_resurfacing_persists_and_round_trips_undo_redo() {
        let database = TestDatabase::new("note-resurfacing");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let state = test_state("Synthetic note resurfacing");
        replace_app_state(&mut connection, &state).unwrap();
        let record =
            json!({"id": "note_test", "days": 91, "last": "2026-11-05", "next": "2027-02-01"});
        let operation = json!({
            "id": "note-resurfacing-op", "deviceId": "device_test", "sequence": 2,
            "type": "apply_entity_changes", "timestamp": "2026-11-05T08:00:00Z",
            "payload": {"action": "set_note_resurfacing", "noteId": "note_test", "entityChanges": {
                "version": 2, "deletes": [], "upserts": [{"collection": "noteResurfacing", "key": "note_test",
                    "position": 0, "value": record, "patches": [sync::entities::diff(&Value::Null, &record)]}]
            }}
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let loaded = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(loaded["noteResurfacing"], json!([record]));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["noteResurfacing"], json!([]));
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["noteResurfacing"], json!([record]));
    }

    #[test]
    fn ideas_persist_and_round_trip_undo_redo() {
        let database = TestDatabase::new("ideas");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let state = test_state("Synthetic ideas");
        replace_app_state(&mut connection, &state).unwrap();
        let group = json!({"id": "bucket_proposition", "kind": "proposition", "items": [
            {"id": "idea_test", "text": "Synthetic idea", "html": "Synthetic idea", "done": false,
             "startMinutes": null, "endMinutes": null, "children": [], "bucketedAt": "2026-10-08T08:00:00Z"}
        ]});
        let operation = json!({
            "id": "ideas-op", "deviceId": "device_test", "sequence": 2,
            "type": "apply_entity_changes", "timestamp": "2026-10-08T08:00:00Z",
            "payload": {"action": "add_idea", "kind": "proposition", "itemId": "idea_test", "entityChanges": {
                "version": 2, "deletes": [], "upserts": [{"collection": "ideaBuckets", "key": "bucket_proposition",
                    "position": 0, "value": group, "patches": [sync::entities::diff(&Value::Null, &group)]}]
            }}
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let loaded = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(loaded["ideaBuckets"], json!([group]));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["ideaBuckets"], json!([]));
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["ideaBuckets"], json!([group]));
    }

    #[test]
    fn situate_rules_persist_without_joining_undo() {
        let database = TestDatabase::new("situate-rules");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Synthetic Situate")).unwrap();
        let group = json!({"id": "bucket_proposition", "kind": "proposition", "items": []});
        let idea = json!({
            "id": "situate-idea-op", "deviceId": "device_test", "sequence": 2,
            "type": "apply_entity_changes", "timestamp": "2026-11-04T08:00:00Z",
            "payload": {"action": "add_idea", "entityChanges": {
                "version": 2, "deletes": [], "upserts": [{"collection": "ideaBuckets", "key": "bucket_proposition",
                    "position": 0, "value": group, "patches": [sync::entities::diff(&Value::Null, &group)]}]
            }}
        });
        persist_operation_to_database(&mut connection, &idea).unwrap();
        let rules = json!({"id": "rules", "modes": [{"id": "dolo", "description": "Synthetic description"}]});
        let operation = json!({
            "id": "situate-op", "deviceId": "device_test", "sequence": 3,
            "type": "apply_entity_changes", "timestamp": "2026-11-04T08:01:00Z",
            "payload": {"action": "sync_situate_rules", "entityChanges": {
                "version": 2, "deletes": [], "upserts": [{"collection": "situateRules", "key": "rules",
                    "position": 0, "value": rules, "patches": [sync::entities::diff(&Value::Null, &rules)]}]
            }}
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let loaded = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(loaded["situateRules"], json!([rules]));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["ideaBuckets"], json!([]));
        assert_eq!(undone["situateRules"], json!([rules]));
    }

    #[test]
    fn voice_clips_persist_and_leave_with_their_idea() {
        let database = TestDatabase::new("voice-clips");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Synthetic voice clips")).unwrap();
        let idea = json!({"id": "idea_voice", "text": "", "html": "", "done": false,
            "startMinutes": null, "endMinutes": null, "children": [], "bucketedAt": "2026-10-27T08:00:00Z"});
        let proposition =
            json!({"id": "bucket_proposition", "kind": "proposition", "items": [idea]});
        let clip = json!({"id": "voice_test", "ideaId": "idea_voice", "dataURL": "data:audio/webm;codecs=opus;base64,GkXfow==",
            "durationMs": 1200, "peaks": [0, 128, 255], "createdAt": "2026-10-27T08:00:00Z"});
        let add = json!({
            "id": "voice-op-1", "deviceId": "device_test", "sequence": 2,
            "type": "apply_entity_changes", "timestamp": "2026-10-27T08:00:00Z",
            "payload": {"action": "add_voice_idea", "entityChanges": {"version": 2, "deletes": [], "upserts": [
                {"collection": "ideaBuckets", "key": "bucket_proposition", "position": 0, "value": proposition,
                 "patches": [sync::entities::diff(&Value::Null, &proposition)]},
                {"collection": "voiceClips", "key": "voice_test", "position": 0, "value": clip,
                 "patches": [sync::entities::diff(&Value::Null, &clip)]},
            ]}}
        });
        persist_operation_to_database(&mut connection, &add).unwrap();
        let empty = json!({"id": "bucket_proposition", "kind": "proposition", "items": []});
        let trash = json!({"id": "bucket_trash", "kind": "trash", "items": [idea]});
        let sort = json!({
            "id": "voice-op-2", "deviceId": "device_test", "sequence": 3,
            "type": "apply_entity_changes", "timestamp": "2026-10-27T08:01:00Z",
            "payload": {"action": "move_idea", "entityChanges": {"version": 2,
                "deletes": [{"collection": "voiceClips", "key": "voice_test"}],
                "upserts": [
                    {"collection": "ideaBuckets", "key": "bucket_proposition", "position": null, "value": empty,
                     "patches": [sync::entities::diff(&proposition, &empty)]},
                    {"collection": "ideaBuckets", "key": "bucket_trash", "position": 1, "value": trash,
                     "patches": [sync::entities::diff(&Value::Null, &trash)]},
                ]}}
        });
        persist_operation_to_database(&mut connection, &sort).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap()["voiceClips"],
            json!([])
        );
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["voiceClips"], json!([clip]));
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["voiceClips"], json!([]));
    }

    #[test]
    fn operations_marked_not_undoable_are_passed_by_undo() {
        let database = TestDatabase::new("synthetic-not-undoable");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Synthetic transcripts")).unwrap();
        let clip = json!({"id": "voice_test", "ideaId": "idea_voice", "dataURL": "data:audio/webm;base64,",
            "durationMs": 1200, "peaks": [0], "createdAt": "2026-10-27T08:00:00Z"});
        let transcribed = json!({"id": "voice_test", "ideaId": "idea_voice", "dataURL": "data:audio/webm;base64,",
            "durationMs": 1200, "peaks": [0], "createdAt": "2026-10-27T08:00:00Z",
            "transcript": {"text": "Synthetic", "words": [], "model": "test", "transcribedAt": "2026-10-27T08:01:00Z"}});
        let operation = |id: &str, sequence: i64, payload: Value| {
            json!({
                "id": id, "deviceId": "device_test", "sequence": sequence,
                "type": "apply_entity_changes", "timestamp": "2026-10-27T08:00:00Z", "payload": payload,
            })
        };
        persist_operation_to_database(&mut connection, &operation("voice-op-1", 2, json!({"action": "add_voice_idea",
            "entityChanges": {"version": 2, "deletes": [], "upserts": [{"collection": "voiceClips", "key": "voice_test",
                "position": 0, "value": clip, "patches": [sync::entities::diff(&Value::Null, &clip)]}]}}))).unwrap();
        persist_operation_to_database(&mut connection, &operation("voice-op-2", 3, json!({"action": "transcribe_voice_idea",
            "undoable": false, "entityChanges": {"version": 2, "deletes": [], "upserts": [{"collection": "voiceClips",
                "key": "voice_test", "position": null, "value": transcribed, "patches": [sync::entities::diff(&clip, &transcribed)]}]}}))).unwrap();
        // Undo passes the transcript by and removes the recording.
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["voiceClips"], json!([]));
        assert!(undo_last_operation_in_database(&mut connection)
            .unwrap()
            .is_none());
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["voiceClips"], json!([transcribed]));
    }

    #[test]
    fn task_notifications_persist_cancel_and_round_trip_undo_redo() {
        let database = TestDatabase::new("synthetic-task-notifications");
        let key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &key).unwrap();
        let mut state = test_state("Synthetic sunset tasks");
        let record = json!({"id":"sunset-test", "sourceKind":"plan", "sourceId":"synthetic-plan-alias", "itemId":"plan_item_wake", "at":2000000000000i64, "text":"Walk 6:51 PM", "futureField":true});
        state["taskNotifications"] = json!([record]);
        replace_app_state(&mut connection, &state).unwrap();
        plan_regeneration::alias(&connection, "synthetic-plan-alias", "2026-05-21").unwrap();
        assert_eq!(
            task_notifications::pending(&connection, 1000)
                .unwrap()
                .len(),
            1
        );
        assert!(task_notifications::pending(&connection, 2000000000000)
            .unwrap()
            .is_empty());
        let operation = json!({"id":"op_notification_delete", "deviceId":"device_test", "sequence":2,
            "type":"delete_plan_item", "timestamp":"2026-10-01T12:00:00Z",
            "payload":{"planId":"plan_today", "itemId":"plan_item_wake"}});
        persist_operation_to_database(&mut connection, &operation).unwrap();
        assert!(task_notifications::pending(&connection, 1000)
            .unwrap()
            .is_empty());
        undo_last_operation_in_database(&mut connection).unwrap();
        assert_eq!(
            task_notifications::pending(&connection, 1000)
                .unwrap()
                .len(),
            1
        );
        redo_last_operation_in_database(&mut connection).unwrap();
        assert!(task_notifications::pending(&connection, 1000)
            .unwrap()
            .is_empty());
        sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
        drop(connection);
        let connection = open_database_at(&database.path, &key).unwrap();
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap()["taskNotifications"],
            json!([record])
        );
        assert!(task_notifications::pending(&connection, 1000)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn entity_delta_is_small_replayable_and_round_trips_undo_redo() {
        let database = TestDatabase::new("entity-delta-undo");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Entity delta");
        let untouched = "UNTOUCHED-SENTINEL-".repeat(20_000);
        state["notes"] = json!([
            { "id": "note-edited", "title": "Before", "items": [], "createdAt": "c", "updatedAt": "u" },
            { "id": "note-untouched", "title": untouched, "items": [], "createdAt": "c", "updatedAt": "u" }
        ]);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();
        let operation = json!({
            "id": "entity-delta-op", "deviceId": "device_test", "sequence": 2,
            "type": "rename_note", "timestamp": "2026-08-12T12:00:00Z",
            "payload": {
                "noteId": "note-edited", "title": "After",
                "entityChanges": {
                    "version": 1,
                    "upserts": [{
                        "collection": "notes", "key": "note-edited", "position": 0,
                        "value": { "id": "note-edited", "title": "After", "items": [], "createdAt": "c", "updatedAt": "v" }
                    }],
                    "deletes": []
                }
            }
        });
        persist_operation_to_database(&mut connection, &operation).unwrap();
        let payload: String = connection
            .query_row(
                "select payload_json from operations where id = 'entity-delta-op'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!payload.contains("listsMetricsData"));
        assert!(!payload.contains("UNTOUCHED-SENTINEL"));
        assert!(payload.len() < 1_000);
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap()["notes"][0]["title"],
            "After"
        );

        let history: (String, String) = connection
            .query_row("select undo_operation_json, redo_operation_json from history_entries where operation_id = 'entity-delta-op'", [], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        assert!(!history.0.contains("UNTOUCHED-SENTINEL"));
        assert!(!history.1.contains("UNTOUCHED-SENTINEL"));
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["notes"][0]["title"], "Before");
        assert_eq!(undone["notes"][1]["title"], untouched);
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["notes"][0]["title"], "After");
        assert_eq!(redone["notes"][1]["title"], untouched);
    }

    #[test]
    fn history_keeps_two_hundred_recent_actions_and_extended_destructive_recovery() {
        let database = TestDatabase::new("bounded-history");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Bound history")).unwrap();
        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "old-destructive", "deviceId": "device_test", "sequence": 2,
                "type": "delete_plan_item", "timestamp": "2026-08-12T00:00:00Z",
                "payload": { "planId": "plan_today", "itemId": "plan_item_wake" }
            }),
        )
        .unwrap();
        for sequence in 3..=207 {
            persist_operation_to_database(
                &mut connection,
                &json!({
                    "id": format!("recent-{sequence}"), "deviceId": "device_test", "sequence": sequence,
                    "type": "set_active_plan_date", "timestamp": "2026-08-12T00:01:00Z",
                    "payload": { "date": format!("2026-08-{:02}", sequence % 28 + 1) }
                }),
            )
            .unwrap();
        }
        let count: i64 = connection
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, HISTORY_RECENT_LIMIT as i64 + 1);
        assert_eq!(
            connection
                .query_row(
                    "select count(*) from history_entries where operation_id = 'old-destructive'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            1
        );

        connection
            .execute(
                "update history_entries set created_at_ms = ?1 where operation_id = 'old-destructive'",
                params![current_timestamp_ms() - HISTORY_DESTRUCTIVE_RETENTION_MS - 1],
            )
            .unwrap();
        prune_history_entries(&connection, current_timestamp_ms()).unwrap();
        assert_eq!(
            connection
                .query_row("select count(*) from history_entries", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            HISTORY_RECENT_LIMIT as i64
        );
    }

    #[test]
    fn vacuum_atomically_replaces_database_without_changing_log_or_history() {
        let database = TestDatabase::new("compact-atomic");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Compact me")).unwrap();
        set_metadata(&connection, EXPORT_DIRECTORY, "/tmp/balance-exports").unwrap();
        set_metadata(&connection, RECOVERY_KEY_CONFIRMED, "true").unwrap();

        let large_text = "repeated-list-state-".repeat(2_000);
        for sequence in 2..=32 {
            persist_operation_to_database(
                &mut connection,
                &json!({
                    "id": format!("op_compact_{sequence}"),
                    "deviceId": "device_test",
                    "sequence": sequence,
                    "type": "set_active_plan_date",
                    "timestamp": format!("2026-07-29T10:{:02}:00Z", sequence - 2),
                    "payload": {
                        "date": "2026-07-30",
                        "padding": format!("{large_text}{sequence}")
                    }
                }),
            )
            .unwrap();
        }
        let before_state = read_app_state_from_database(&connection).unwrap().unwrap();
        let before_operations: i64 = connection
            .query_row("select count(*) from operations", [], |row| row.get(0))
            .unwrap();
        let before_history: i64 = connection
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .unwrap();
        set_metadata(&connection, "vacuum-test-padding", &"x".repeat(2_000_000)).unwrap();
        delete_metadata(&connection, "vacuum-test-padding").unwrap();
        drop(connection);

        let result = compact_database_at(&database.path, &recovery_key).unwrap();
        assert!(!result.checkpoint_created);
        assert_eq!(result.operations_removed, 0);
        assert_eq!(result.history_entries_removed, 0);
        assert_eq!(result.backup_path, None);
        assert!(result.after_bytes < result.before_bytes);
        assert!(result.reclaimed_bytes > 1_000_000);
        assert_eq!(
            result.reclaimed_bytes,
            result.before_bytes - result.after_bytes
        );
        let compacted = open_database_at(&database.path, &recovery_key).unwrap();
        verify_database_state(&compacted, &before_state).unwrap();
        assert_eq!(
            compacted
                .query_row("select count(*) from operations", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            before_operations
        );
        assert_eq!(
            compacted
                .query_row("select count(*) from history_entries", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            before_history
        );
        assert_eq!(
            metadata_value(&compacted, EXPORT_DIRECTORY)
                .unwrap()
                .as_deref(),
            Some("/tmp/balance-exports")
        );
        assert_eq!(
            metadata_value(&compacted, RECOVERY_KEY_CONFIRMED)
                .unwrap()
                .as_deref(),
            Some("true")
        );
        drop(compacted);
    }

    #[test]
    fn operation_threshold_checkpoints_log_and_preserves_undo_history() {
        let database = TestDatabase::new("compact-synced");
        let recovery_key = generate_recovery_key();
        let pairing_code = sync::crypto::SyncKey::generate().to_pairing_code();
        let expected_state = {
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &test_state("Synced compact")).unwrap();
            sync::enable_primary(&connection).unwrap();
            sync::store_pairing_code(&connection, &pairing_code).unwrap();
            set_metadata(&connection, SYNC_RELAY_URL, "https://relay.example.com").unwrap();
            persist_operation_to_database(
                &mut connection,
                &json!({
                    "id": "op_synced_before_compact",
                    "deviceId": "device_test",
                    "sequence": 2,
                    "type": "set_active_plan_date",
                    "timestamp": "2026-07-29T11:00:00Z",
                    "payload": { "date": "2026-07-30" }
                }),
            )
            .unwrap();
            let state = read_app_state_from_database(&connection).unwrap().unwrap();
            let ids = sync::local_op_ids(&connection).unwrap();
            assert_eq!(ids.len(), 2);
            state
        };

        let mut compacted = open_database_at(&database.path, &recovery_key).unwrap();
        let add_operations = |range: std::ops::RangeInclusive<i64>| {
            for sequence in range {
                upsert_operation(
                    &compacted,
                    &json!({
                        "id": format!("op_threshold_{sequence}"),
                        "deviceId": "device_test",
                        "sequence": sequence,
                        "type": "set_active_plan_date",
                        "timestamp": format!("2026-07-29T12:{:02}:00Z", sequence % 60),
                        "payload": { "date": "2026-07-30" }
                    }),
                )
                .unwrap();
            }
        };
        add_operations(1..=1);
        add_operations(3..=1_000);
        // With a relay, the next relay pass compacts instead, so other devices
        // can rebuild the checkpoint rather than download it.
        assert!(!maybe_checkpoint_operation_log(&compacted).unwrap());
        assert!(operation_log_checkpoint_due(&compacted, 1).unwrap());
        // Far past the limits (the relay unreachable for long), it compacts here.
        add_operations(1_001..=4_000);
        assert!(maybe_checkpoint_operation_log(&compacted).unwrap());
        assert!(sync::is_sync_enabled(&compacted).unwrap());
        assert_eq!(
            sync::read_pairing_code(&compacted).unwrap().as_deref(),
            Some(pairing_code.as_str())
        );
        assert_eq!(
            metadata_value(&compacted, SYNC_RELAY_URL)
                .unwrap()
                .as_deref(),
            Some("https://relay.example.com")
        );
        assert_eq!(
            read_app_state_from_database(&compacted).unwrap().unwrap(),
            expected_state
        );

        // The compacted log is one checkpoint with a per-device frontier, so a
        // peer holding old history collapses without an ever-growing id list.
        let checkpoint_ids = sync::local_op_ids(&compacted).unwrap();
        assert_eq!(checkpoint_ids.len(), 1);
        let checkpoint = sync::ops_by_id(&compacted, &checkpoint_ids).unwrap()[0].clone();
        let payload: Value = serde_json::from_str(&checkpoint.payload_json).unwrap();
        assert_eq!(payload["frontiers"]["device_test"], 4_000);
        assert!(payload.get("legacyReplaces").is_none());
        assert!(payload.get("replaces").is_none());
        assert_eq!(
            compacted
                .query_row("select count(*) from history_entries", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1,
            "checkpointing is independent from undo retention"
        );
        assert_eq!(
            sync::merge_ops(&compacted, std::slice::from_ref(&checkpoint)).unwrap(),
            0,
            "the checkpoint is already present"
        );

        // Writes made after compaction still replicate normally.
        persist_operation_to_database(
            &mut compacted,
            &json!({
                "id": "op_synced_after_compact",
                "deviceId": "device_test",
                "sequence": 4001,
                "type": "set_active_plan_date",
                "timestamp": "2026-07-29T11:01:00Z",
                "payload": { "date": "2026-07-31" }
            }),
        )
        .unwrap();
        assert_eq!(
            read_app_state_from_database(&compacted).unwrap().unwrap()["activePlanDate"],
            "2026-07-31"
        );
        let after = sync::local_op_ids(&compacted).unwrap();
        assert!(
            after.contains(&"op_synced_after_compact".to_string()),
            "post-compaction writes are offered to peers"
        );
        drop(compacted);
    }

    #[test]
    fn daily_backup_failure_leaves_synced_database_byte_for_byte_unchanged() {
        let directory = std::env::temp_dir().join(format!(
            "balance-compact-failure-{}-{}",
            std::process::id(),
            generate_recovery_key().replace('-', "")
        ));
        fs::create_dir_all(&directory).unwrap();
        let database = TestDatabaseAt {
            path: directory.join("balance.sqlite3"),
            directory,
        };
        let recovery_key = generate_recovery_key();
        {
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &test_state("Do not change")).unwrap();
            sync::enable_primary(&connection).unwrap();
            persist_operation_to_database(
                &mut connection,
                &json!({
                    "id": "op_keep",
                    "deviceId": "device_test",
                    "sequence": 2,
                    "type": "set_active_plan_date",
                    "timestamp": "2026-07-29T12:00:00Z",
                    "payload": { "date": "2026-08-01" }
                }),
            )
            .unwrap();
        }
        let bytes_before = fs::read(&database.path).unwrap();
        let state_before = {
            let connection = open_database_at(&database.path, &recovery_key).unwrap();
            read_app_state_from_database(&connection).unwrap().unwrap()
        };

        fs::write(database.directory.join("backups"), b"not a directory").unwrap();

        let connection = open_database_at(&database.path, &recovery_key).unwrap();
        let error = create_daily_database_backup_if_due(
            &connection,
            &database.path,
            &recovery_key,
            2_000_000_000_000,
        )
        .unwrap_err();
        assert!(!error.is_empty());
        assert_eq!(fs::read(&database.path).unwrap(), bytes_before);
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap(),
            state_before
        );
        assert_eq!(
            connection
                .query_row("select count(*) from operations", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
    }

    #[test]
    fn physical_maintenance_is_due_only_for_material_reclaimable_space() {
        let database = TestDatabase::new("maintenance-schedule");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Threshold maintenance")).unwrap();
        let now = 2_000_000_000_000_i64;

        let first = database_maintenance_status_from_database(&connection, now).unwrap();
        assert!(!first.due);
        assert!(first.checkpoint_coordinator);
        assert_eq!(first.last_completed_at, None);

        set_metadata(
            &connection,
            "reclaim-threshold-padding",
            &"x".repeat(20 * 1024 * 1024),
        )
        .unwrap();
        delete_metadata(&connection, "reclaim-threshold-padding").unwrap();
        let reclaimable = database_maintenance_status_from_database(&connection, now).unwrap();
        assert!(reclaimable.due);
        assert!(reclaimable.reclaimable_bytes >= DATABASE_RECLAIM_MIN_BYTES);
        assert!(reclaimable.reclaimable_percent >= DATABASE_RECLAIM_MIN_PERCENT);
    }

    #[test]
    fn synced_joiner_vacuum_preserves_history_without_creating_a_competing_checkpoint() {
        let primary_database = TestDatabase::new("maintenance-primary");
        let joiner_database = TestDatabase::new("maintenance-joiner");
        let primary_key = generate_recovery_key();
        let joiner_key = generate_recovery_key();

        let mut primary_state = test_state("Shared state");
        primary_state["deviceId"] = json!("device-primary");
        let mut joiner_state = test_state("Will be replaced");
        joiner_state["deviceId"] = json!("device-joiner");

        let primary = {
            let mut connection = open_database_at(&primary_database.path, &primary_key).unwrap();
            replace_app_state(&mut connection, &primary_state).unwrap();
            sync::enable_primary(&connection).unwrap();
            connection
        };
        let mut joiner = {
            let mut connection = open_database_at(&joiner_database.path, &joiner_key).unwrap();
            replace_app_state(&mut connection, &joiner_state).unwrap();
            sync::enable_joiner(&connection).unwrap();
            sync::merge_and_rematerialize(&connection, sync::all_ops(&primary).unwrap()).unwrap();
            connection
        };

        assert!(database_checkpoint_coordinator(&primary).unwrap());
        assert!(!database_checkpoint_coordinator(&joiner).unwrap());
        persist_operation_to_database(
            &mut joiner,
            &json!({
                "id": "joiner-operation-before-vacuum",
                "deviceId": "device-joiner",
                "sequence": 2,
                "type": "set_active_plan_date",
                "timestamp": "2026-07-29T15:00:00Z",
                "payload": { "date": "2026-07-30" }
            }),
        )
        .unwrap();
        let state_before = read_app_state_from_database(&joiner).unwrap().unwrap();
        let operation_rows_before = {
            let mut statement = joiner
                .prepare(
                    "select id, device_id, sequence, type, timestamp, payload_json
                     from operations order by id",
                )
                .unwrap();
            statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                    ))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        let history_count_before: i64 = joiner
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .unwrap();
        assert_eq!(history_count_before, 1);

        // Create free pages so the test proves a physical vacuum can reclaim
        // space without modifying the replicated operation log.
        set_metadata(&joiner, "maintenance-test-padding", &"x".repeat(500_000)).unwrap();
        delete_metadata(&joiner, "maintenance-test-padding").unwrap();
        drop(primary);
        drop(joiner);

        let result = vacuum_database_at(&joiner_database.path, &joiner_key).unwrap();
        assert!(!result.checkpoint_created);
        assert_eq!(result.operations_removed, 0);
        assert_eq!(result.history_entries_removed, 0);
        assert!(result.after_bytes < result.before_bytes);

        let maintained = open_database_at(&joiner_database.path, &joiner_key).unwrap();
        assert_eq!(
            read_app_state_from_database(&maintained).unwrap().unwrap(),
            state_before
        );
        let operation_rows_after = {
            let mut statement = maintained
                .prepare(
                    "select id, device_id, sequence, type, timestamp, payload_json
                     from operations order by id",
                )
                .unwrap();
            statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                    ))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(operation_rows_after, operation_rows_before);
        assert_eq!(
            maintained
                .query_row("select count(*) from history_entries", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            history_count_before
        );
        assert!(!database_checkpoint_coordinator(&maintained).unwrap());
        drop(maintained);
    }

    #[test]
    fn daily_backup_runs_once_per_day_and_is_independent_from_vacuum() {
        let database = TestDatabaseAt::new("daily-backup-schedule");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Daily backup")).unwrap();
        let day_ms = 24 * 60 * 60 * 1_000_i64;

        let first = create_daily_database_backup_if_due(
            &connection,
            &database.path,
            &recovery_key,
            100 * day_ms,
        )
        .unwrap()
        .unwrap();
        let same_day = create_daily_database_backup_if_due(
            &connection,
            &database.path,
            &recovery_key,
            100 * day_ms + 1,
        )
        .unwrap()
        .unwrap();
        assert_eq!(same_day, first);

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "daily-backup-change",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "set_active_plan_date",
                "timestamp": "2026-08-01T00:00:00Z",
                "payload": { "date": "2026-08-01" }
            }),
        )
        .unwrap();
        let expected = read_app_state_from_database(&connection).unwrap().unwrap();
        let second = create_daily_database_backup_if_due(
            &connection,
            &database.path,
            &recovery_key,
            101 * day_ms,
        )
        .unwrap()
        .unwrap();
        assert_ne!(second, first);
        assert!(first.exists() && second.exists());
        assert_eq!(
            metadata_value(&connection, DATABASE_DAILY_BACKUP_LATEST).unwrap(),
            Some(second.display().to_string())
        );
        let backup = open_database_at(&second, &recovery_key).unwrap();
        verify_database_state(&backup, &expected).unwrap();
    }

    #[test]
    fn daily_backup_retains_the_latest_seven_verified_copies() {
        let database = TestDatabaseAt::new("daily-backup-retention");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Backup retention")).unwrap();
        let day_ms = 24 * 60 * 60 * 1_000_i64;
        let mut latest = PathBuf::new();
        for day in 100..109 {
            set_metadata(
                &connection,
                "active_plan_date",
                &format!("2026-08-{:02}", day - 99),
            )
            .unwrap();
            latest = create_daily_database_backup_if_due(
                &connection,
                &database.path,
                &recovery_key,
                day * day_ms,
            )
            .unwrap()
            .unwrap();
        }
        let backups = fs::read_dir(database.path.parent().unwrap().join("backups"))
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("balance-daily-"))
            })
            .collect::<Vec<_>>();
        assert_eq!(backups.len(), DATABASE_DAILY_BACKUP_RETENTION);
        assert!(latest.exists());
        let expected = read_app_state_from_database(&connection).unwrap().unwrap();
        let backup = open_database_at(&latest, &recovery_key).unwrap();
        verify_database_state(&backup, &expected).unwrap();
    }

    #[test]
    fn day_templates_can_be_added_deleted_and_undone() {
        let database = TestDatabase::new("day-template-lifecycle");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Template lifecycle")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "add_template",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "template": {
                        "id": "template_weekend",
                        "name": "Weekend",
                        "createdAt": "2026-05-21T00:01:00Z",
                        "updatedAt": "2026-05-21T00:01:00Z",
                        "items": []
                    }
                }
            }),
        )
        .unwrap();

        let added = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(added["templates"].as_array().unwrap().len(), 2);
        assert_eq!(added["templates"][1]["name"], "Weekend");

        let undone_add = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone_add["templates"].as_array().unwrap().len(), 1);

        let redone_add = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone_add["templates"][1]["name"], "Weekend");

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_5",
                "deviceId": "device_test",
                "sequence": 5,
                "type": "delete_template",
                "timestamp": "2026-05-21T00:02:00Z",
                "payload": { "templateId": "template_default" }
            }),
        )
        .unwrap();

        let deleted = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(deleted["templates"].as_array().unwrap().len(), 1);
        assert_eq!(deleted["templates"][0]["id"], "template_weekend");

        let undone_delete = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone_delete["templates"].as_array().unwrap().len(), 2);
        assert_eq!(undone_delete["templates"][0]["id"], "template_default");
        assert_eq!(undone_delete["templates"][1]["id"], "template_weekend");
    }

    #[test]
    fn day_templates_can_be_reordered_and_undone() {
        let database = TestDatabase::new("day-template-reorder");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Template reorder");
        state["templates"].as_array_mut().unwrap().extend([
            json!({
                "id": "template_weekday",
                "name": "Weekday",
                "createdAt": "2026-05-21T00:01:00Z",
                "updatedAt": "2026-05-21T00:01:00Z",
                "items": []
            }),
            json!({
                "id": "template_weekend",
                "name": "Weekend",
                "createdAt": "2026-05-21T00:02:00Z",
                "updatedAt": "2026-05-21T00:02:00Z",
                "items": []
            }),
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "move_template",
                "timestamp": "2026-05-21T00:03:00Z",
                "payload": {
                    "sourceId": "template_default",
                    "targetId": "template_weekend",
                    "placement": "after"
                }
            }),
        )
        .unwrap();

        let reordered = read_app_state_from_database(&connection).unwrap().unwrap();
        let reordered_ids = reordered["templates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|template| template["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            reordered_ids,
            ["template_weekday", "template_weekend", "template_default"]
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let undone_ids = undone["templates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|template| template["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            undone_ids,
            ["template_default", "template_weekday", "template_weekend"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let redone_ids = redone["templates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|template| template["id"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            redone_ids,
            ["template_weekday", "template_weekend", "template_default"]
        );
    }

    #[test]
    fn encrypted_database_does_not_store_state_as_plaintext() {
        let database = TestDatabase::new("encrypted-bytes");
        let recovery_key = generate_recovery_key();
        let state = test_state("therapy appointment");
        let plaintext = b"therapy appointment";

        {
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &state).unwrap();
        }

        let database_bytes = fs::read(&database.path).unwrap();
        assert!(!database_bytes
            .windows(plaintext.len())
            .any(|window| window == plaintext));
    }

    #[test]
    fn encrypted_database_rejects_wrong_key() {
        let database = TestDatabase::new("wrong-key");
        let recovery_key = generate_recovery_key();
        let wrong_key = generate_recovery_key();

        {
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &test_state("Wrong key check")).unwrap();
        }

        let error = open_database_at(&database.path, &wrong_key).unwrap_err();
        assert!(
            error.contains("file is not a database") || error.contains("SQL logic error"),
            "{error}"
        );
    }

    #[test]
    fn state_revision_moves_with_every_workspace_change_but_not_reads() {
        let database = TestDatabase::new("state-revision");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let empty = state_revision(&connection).unwrap();
        replace_app_state(&mut connection, &test_state("Revision test")).unwrap();
        let replaced = state_revision(&connection).unwrap();
        assert!(
            replaced > empty,
            "replacing the workspace must invalidate every snapshot"
        );

        let edit = json!({
            "id": "op_device_test_2", "deviceId": "device_test", "sequence": 2,
            "type": "patch_plan_item", "timestamp": "2026-05-21T00:01:00Z",
            "payload": {"planId": "plan_today", "itemId": "plan_item_wake", "patch": {"text": "Synthetic edit", "html": "Synthetic edit"}}
        });
        assert!(persist_operation_once(&mut connection, &edit).unwrap());
        let edited = state_revision(&connection).unwrap();
        assert!(edited > replaced);
        read_app_state_from_database(&connection).unwrap().unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        assert_eq!(
            state_revision(&connection).unwrap(),
            edited,
            "opening and reading are not changes"
        );

        undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let undone = state_revision(&connection).unwrap();
        assert!(undone > edited);
        sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
        assert!(state_revision(&connection).unwrap() > undone);
    }

    #[test]
    fn operation_persistence_updates_only_targeted_rows_and_operation_log() {
        let database = TestDatabase::new("operation-persistence");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Operation test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "patch": {
                        "text": "Wake up slowly",
                        "html": "<strong>Wake up slowly</strong>"
                    }
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(saved["plans"][0]["items"][0]["text"], "Wake up slowly");
        assert_eq!(
            saved["plans"][0]["items"][0]["html"],
            "<strong>Wake up slowly</strong>"
        );
        assert_eq!(saved["operations"].as_array().unwrap().len(), 0);
        assert_eq!(read_operations(&connection).unwrap().len(), 2);
        assert_eq!(history_entry_count(&connection), 1);
        assert_eq!(saved["localSequence"], 2);
    }

    #[test]
    fn completing_a_child_persists_and_undoes_completed_parents() {
        let database = TestDatabase::new("complete-plan-item-parents");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Parent completion test");
        state["plans"][0]["items"] = json!([{
            "id": "grandparent",
            "text": "Grandparent",
            "html": "Grandparent",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": [{
                "id": "parent",
                "text": "Parent",
                "html": "Parent",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [
                    {
                        "id": "finished_child",
                        "text": "Finished child",
                        "html": "Finished child",
                        "done": true,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    },
                    {
                        "id": "final_child",
                        "text": "Final child",
                        "html": "Final child",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                ]
            }]
        }]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "final_child",
                    "patch": { "done": true },
                    "completedParentIds": ["parent", "grandparent"]
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        let grandparent = &saved["plans"][0]["items"][0];
        assert_eq!(grandparent["done"], true);
        assert_eq!(grandparent["children"][0]["done"], true);
        assert_eq!(grandparent["children"][0]["children"][1]["done"], true);

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let grandparent = &undone["plans"][0]["items"][0];
        assert_eq!(grandparent["done"], false);
        assert_eq!(grandparent["children"][0]["done"], false);
        assert_eq!(grandparent["children"][0]["children"][1]["done"], false);

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let grandparent = &redone["plans"][0]["items"][0];
        assert_eq!(grandparent["done"], true);
        assert_eq!(grandparent["children"][0]["done"], true);
        assert_eq!(grandparent["children"][0]["children"][1]["done"], true);
    }

    #[test]
    fn deleting_unfinished_children_persists_and_undoes_completed_parents() {
        let database = TestDatabase::new("delete-completes-plan-item-parents");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Deletion parent completion test");
        state["plans"][0]["items"] = json!([{
            "id": "parent",
            "text": "Parent",
            "html": "Parent",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": [{
                "id": "child-a",
                "text": "Child A",
                "html": "Child A",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }, {
                "id": "child-b",
                "text": "Child B",
                "html": "Child B",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }]
        }]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "delete_plan_items",
                "timestamp": "2026-08-27T18:00:00.000Z",
                "payload": {
                    "planId": "plan_today",
                    "itemIds": ["child-a", "child-b"],
                    "completedParentIds": ["parent"]
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(saved["plans"][0]["items"][0]["done"], true);
        assert_eq!(saved["plans"][0]["items"][0]["children"], json!([]));

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["plans"][0]["items"][0]["done"], false);
        assert_eq!(
            undone["plans"][0]["items"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            2
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["plans"][0]["items"][0]["done"], true);
        assert_eq!(redone["plans"][0]["items"][0]["children"], json!([]));
    }

    #[test]
    fn older_delete_operations_without_parent_completion_metadata_still_replay() {
        let database = TestDatabase::new("legacy-delete-without-parent-completion");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Older deletion replay test");
        state["plans"][0]["items"] = json!([{
            "id": "parent",
            "text": "Parent",
            "html": "Parent",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": [{
                "id": "child",
                "text": "Child",
                "html": "Child",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }]
        }]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "delete_plan_item",
                "timestamp": "2026-08-26T18:00:00.000Z",
                "payload": { "planId": "plan_today", "itemId": "child" }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(saved["plans"][0]["items"][0]["done"], false);
        assert_eq!(saved["plans"][0]["items"][0]["children"], json!([]));
    }

    #[test]
    fn completing_a_parent_persists_and_undoes_completed_descendants() {
        let database = TestDatabase::new("complete-plan-item-descendants");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Descendant completion test");
        state["plans"][0]["items"] = json!([{
            "id": "parent",
            "text": "Parent",
            "html": "Parent",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": [{
                "id": "child",
                "text": "Child",
                "html": "Child",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [{
                    "id": "grandchild",
                    "text": "Grandchild",
                    "html": "Grandchild",
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }]
            }]
        }]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "parent",
                    "patch": { "done": true },
                    "completedParentIds": [],
                    "completedDescendantIds": ["child", "grandchild"]
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        let parent = &saved["plans"][0]["items"][0];
        assert_eq!(parent["done"], true);
        assert_eq!(parent["children"][0]["done"], true);
        assert_eq!(parent["children"][0]["children"][0]["done"], true);

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let parent = &undone["plans"][0]["items"][0];
        assert_eq!(parent["done"], false);
        assert_eq!(parent["children"][0]["done"], false);
        assert_eq!(parent["children"][0]["children"][0]["done"], false);

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let parent = &redone["plans"][0]["items"][0];
        assert_eq!(parent["done"], true);
        assert_eq!(parent["children"][0]["done"], true);
        assert_eq!(parent["children"][0]["children"][0]["done"], true);
    }

    #[test]
    fn plan_daily_reminder_persists_and_undoes() {
        let database = TestDatabase::new("plan-daily-reminder");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Reminder test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_plan_daily_reminder",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "dailyReminder": "Keep this concrete"
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(saved["plans"][0]["dailyReminder"], "Keep this concrete");

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            undone["plans"][0]["dailyReminder"],
            "This shouldn't be aspirational"
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["plans"][0]["dailyReminder"], "Keep this concrete");
    }

    #[test]
    fn operation_persistence_can_upsert_merged_text_operations() {
        let database = TestDatabase::new("operation-upsert");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Operation test")).unwrap();

        for text in ["Draft", "Draft final"] {
            persist_operation_to_database(
                &mut connection,
                &json!({
                    "id": "op_device_test_2",
                    "deviceId": "device_test",
                    "sequence": 2,
                    "type": "patch_plan_item",
                    "timestamp": "2026-05-21T00:01:00Z",
                    "payload": {
                        "planId": "plan_today",
                        "itemId": "plan_item_wake",
                        "patch": {
                            "text": text,
                            "html": text
                        }
                    }
                }),
            )
            .unwrap();
        }

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(saved["plans"][0]["items"][0]["text"], "Draft final");
        assert_eq!(saved["operations"].as_array().unwrap().len(), 0);
        assert_eq!(read_operations(&connection).unwrap().len(), 2);
        assert_eq!(history_entry_count(&connection), 1);
    }

    #[test]
    fn split_plan_item_persists_and_undoes_as_one_operation() {
        let database = TestDatabase::new("split-plan-item");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Split test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "split_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "patch": {
                        "text": "Wake",
                        "html": "Wake"
                    },
                    "newItem": {
                        "id": "plan_item_split",
                        "text": " up",
                        "html": " up",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&saved),
            ["plan_item_wake", "plan_item_split"]
        );
        assert_eq!(saved["plans"][0]["items"][0]["text"], "Wake");
        assert_eq!(saved["plans"][0]["items"][1]["text"], " up");
        assert_eq!(history_entry_count(&connection), 1);

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&undone), ["plan_item_wake"]);
        assert_eq!(undone["plans"][0]["items"][0]["text"], "Wake up");

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            ["plan_item_wake", "plan_item_split"]
        );
        assert_eq!(redone["plans"][0]["items"][0]["text"], "Wake");
        assert_eq!(redone["plans"][0]["items"][1]["text"], " up");
    }

    #[test]
    fn delete_plan_item_preserving_children_reparents_to_previous_sibling_and_undoes() {
        let database = TestDatabase::new("delete-plan-item-preserve-depth");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Preserve children test");
        state["plans"][0]["items"][0]["children"] = json!([
            {
                "id": "plan_item_previous",
                "text": "Previous",
                "html": "Previous",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            },
            {
                "id": "plan_item_deleted",
                "text": "Delete me",
                "html": "Delete me",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [{
                    "id": "plan_item_preserved",
                    "text": "Preserved",
                    "html": "Preserved",
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }]
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "delete_plan_item_preserving_children",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": { "planId": "plan_today", "itemId": "plan_item_deleted" }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        let root_children = saved["plans"][0]["items"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(root_children.len(), 1);
        assert_eq!(root_children[0]["id"], "plan_item_previous");
        assert_eq!(root_children[0]["children"][0]["id"], "plan_item_preserved");

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let root_children = undone["plans"][0]["items"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(root_children.len(), 2);
        assert_eq!(root_children[0]["id"], "plan_item_previous");
        assert_eq!(root_children[1]["id"], "plan_item_deleted");
        assert_eq!(root_children[1]["children"][0]["id"], "plan_item_preserved");

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            redone["plans"][0]["items"][0]["children"][0]["children"][0]["id"],
            "plan_item_preserved"
        );
    }

    #[test]
    fn delete_first_plan_item_preserving_children_promotes_them_one_level() {
        let database = TestDatabase::new("delete-plan-item-clamp-depth");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Clamp child depth test");
        state["plans"][0]["items"][0]["children"] = json!([
            {
                "id": "plan_item_deleted",
                "text": "Delete me",
                "html": "Delete me",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [{
                    "id": "plan_item_preserved",
                    "text": "Preserved",
                    "html": "Preserved",
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }]
            },
            {
                "id": "plan_item_later",
                "text": "Later",
                "html": "Later",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "delete_plan_item_preserving_children",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": { "planId": "plan_today", "itemId": "plan_item_deleted" }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        let root_children = saved["plans"][0]["items"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(root_children.len(), 2);
        assert_eq!(root_children[0]["id"], "plan_item_preserved");
        assert_eq!(root_children[1]["id"], "plan_item_later");
    }

    #[test]
    fn split_plan_item_can_insert_blank_item_before_source() {
        let database = TestDatabase::new("split-plan-item-before");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Split before test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "split_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "patch": {
                        "text": "Wake up",
                        "html": "Wake up"
                    },
                    "newItem": {
                        "id": "plan_item_blank",
                        "text": "",
                        "html": "",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    },
                    "placement": "before"
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&saved),
            ["plan_item_blank", "plan_item_wake"]
        );
        assert_eq!(saved["plans"][0]["items"][0]["text"], "");
        assert_eq!(saved["plans"][0]["items"][1]["text"], "Wake up");

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&undone), ["plan_item_wake"]);

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            ["plan_item_blank", "plan_item_wake"]
        );
        assert_eq!(redone["plans"][0]["items"][1]["text"], "Wake up");
    }

    #[test]
    fn split_plan_item_can_move_children_to_new_item() {
        let database = TestDatabase::new("split-plan-item-move-children");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Split children test");
        state["plans"][0]["items"][0]["children"] = json!([
            {
                "id": "plan_item_child",
                "text": "Stretch",
                "html": "Stretch",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "split_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "patch": {
                        "text": "Wake",
                        "html": "Wake"
                    },
                    "newItem": {
                        "id": "plan_item_split",
                        "text": " up",
                        "html": " up",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    },
                    "moveChildrenToNewItem": true
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&saved),
            ["plan_item_wake", "plan_item_split"]
        );
        assert_eq!(saved["plans"][0]["items"][0]["children"], json!([]));
        assert_eq!(
            saved["plans"][0]["items"][1]["children"][0]["id"],
            "plan_item_child"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&undone), ["plan_item_wake"]);
        assert_eq!(undone["plans"][0]["items"][0]["text"], "Wake up");
        assert_eq!(
            undone["plans"][0]["items"][0]["children"][0]["id"],
            "plan_item_child"
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            ["plan_item_wake", "plan_item_split"]
        );
        assert_eq!(
            redone["plans"][0]["items"][1]["children"][0]["id"],
            "plan_item_child"
        );
    }

    #[test]
    fn backspace_plan_item_at_start_deletes_empty_previous_item() {
        let database = TestDatabase::new("backspace-delete-previous");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Backspace delete test");
        state["plans"][0]["items"] = json!([
            {
                "id": "plan_item_blank",
                "text": "",
                "html": "",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            },
            {
                "id": "plan_item_wake",
                "text": "Wake up",
                "html": "Wake up",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "backspace_plan_item_at_start",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "previousId": "plan_item_blank",
                    "action": "delete_previous"
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(top_plan_item_ids(&saved), ["plan_item_wake"]);

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&undone),
            ["plan_item_blank", "plan_item_wake"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&redone), ["plan_item_wake"]);
    }

    #[test]
    fn backspace_plan_item_at_start_merges_current_item_into_previous_item() {
        let database = TestDatabase::new("backspace-merge-current");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Backspace merge test");
        state["plans"][0]["items"] = json!([
            {
                "id": "plan_item_wake",
                "text": "Wake up",
                "html": "Wake up",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            },
            {
                "id": "plan_item_move",
                "text": "Move",
                "html": "Move",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [
                    {
                        "id": "plan_item_child",
                        "text": "Stretch",
                        "html": "Stretch",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                ]
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "backspace_plan_item_at_start",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_move",
                    "previousId": "plan_item_wake",
                    "action": "merge",
                    "patch": {
                        "text": "Wake upMove",
                        "html": "Wake upMove"
                    }
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(top_plan_item_ids(&saved), ["plan_item_wake"]);
        assert_eq!(saved["plans"][0]["items"][0]["text"], "Wake upMove");
        assert_eq!(
            saved["plans"][0]["items"][0]["children"][0]["id"],
            "plan_item_child"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&undone),
            ["plan_item_wake", "plan_item_move"]
        );
        assert_eq!(undone["plans"][0]["items"][0]["text"], "Wake up");
        assert_eq!(
            undone["plans"][0]["items"][1]["children"][0]["id"],
            "plan_item_child"
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&redone), ["plan_item_wake"]);
        assert_eq!(redone["plans"][0]["items"][0]["text"], "Wake upMove");
        assert_eq!(
            redone["plans"][0]["items"][0]["children"][0]["id"],
            "plan_item_child"
        );
    }

    #[test]
    fn paste_plan_items_can_replace_target_item() {
        let database = TestDatabase::new("paste-replace-target");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Paste replace test");
        state["plans"][0]["items"] = json!([
            {
                "id": "plan_item_blank",
                "text": "",
                "html": "",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            },
            {
                "id": "plan_item_wake",
                "text": "Wake up",
                "html": "Wake up",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "paste_plan_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "targetId": "plan_item_blank",
                    "placement": "replace",
                    "items": [
                        {
                            "id": "plan_item_pasted_one",
                            "text": "Pasted one",
                            "html": "Pasted one",
                            "done": false,
                            "startMinutes": null,
                            "endMinutes": null,
                            "children": []
                        },
                        {
                            "id": "plan_item_pasted_two",
                            "text": "Pasted two",
                            "html": "Pasted two",
                            "done": false,
                            "startMinutes": null,
                            "endMinutes": null,
                            "children": []
                        }
                    ]
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&saved),
            [
                "plan_item_pasted_one",
                "plan_item_pasted_two",
                "plan_item_wake"
            ]
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&undone),
            ["plan_item_blank", "plan_item_wake"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            [
                "plan_item_pasted_one",
                "plan_item_pasted_two",
                "plan_item_wake"
            ]
        );
    }

    #[test]
    fn move_plan_item_to_plan_carries_the_subtree_across_days() {
        let database = TestDatabase::new("move-plan-item-across-days");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Cross-day move test");
        state["plans"][0]["items"] = json!([
            {
                "id": "plan_item_wake",
                "text": "Wake up",
                "html": "Wake up",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            },
            {
                "id": "plan_item_errands",
                "text": "Errands",
                "html": "Errands",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [
                    {
                        "id": "plan_item_groceries",
                        "text": "Groceries",
                        "html": "Groceries",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                ]
            }
        ]);
        state["plans"].as_array_mut().unwrap().push(json!({
            "id": "plan_tomorrow",
            "date": "2026-05-22",
            "title": "Tomorrow",
            "dailyReminder": "This shouldn't be aspirational",
            "generatedFromTemplateId": "template_default",
            "createdAt": "2026-05-21T00:00:00Z",
            "items": [
                {
                    "id": "plan_item_rest",
                    "text": "Rest",
                    "html": "Rest",
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }
            ]
        }));
        replace_app_state(&mut connection, &state).unwrap();

        let move_operation = json!({
            "id": "op_device_test_2",
            "deviceId": "device_test",
            "sequence": 2,
            "type": "move_plan_item_to_plan",
            "timestamp": "2026-05-21T00:01:00Z",
            "payload": {
                "sourcePlanId": "plan_today",
                "targetPlanId": "plan_tomorrow",
                "itemId": "plan_item_errands",
                "targetId": "plan_item_rest",
                "placement": "before",
                "item": {
                    "id": "plan_item_errands",
                    "text": "Errands",
                    "html": "Errands",
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": [
                        {
                            "id": "plan_item_groceries",
                            "text": "Groceries",
                            "html": "Groceries",
                            "done": false,
                            "startMinutes": null,
                            "endMinutes": null,
                            "children": []
                        }
                    ]
                }
            }
        });
        persist_operation_to_database(&mut connection, &move_operation).unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            plan_item_ids_for_plan(&saved, "plan_today"),
            ["plan_item_wake"]
        );
        assert_eq!(
            plan_item_ids_for_plan(&saved, "plan_tomorrow"),
            ["plan_item_errands", "plan_item_rest"]
        );
        // The child must travel with its parent: a descendant left behind in the
        // old plan would silently vanish from both days.
        assert_eq!(
            plan_by_id(&saved, "plan_tomorrow")["items"][0]["children"][0]["id"],
            "plan_item_groceries"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            plan_item_ids_for_plan(&undone, "plan_today"),
            ["plan_item_wake", "plan_item_errands"]
        );
        assert_eq!(
            plan_by_id(&undone, "plan_today")["items"][1]["children"][0]["id"],
            "plan_item_groceries"
        );
        assert_eq!(
            plan_item_ids_for_plan(&undone, "plan_tomorrow"),
            ["plan_item_rest"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            plan_item_ids_for_plan(&redone, "plan_today"),
            ["plan_item_wake"]
        );
        assert_eq!(
            plan_item_ids_for_plan(&redone, "plan_tomorrow"),
            ["plan_item_errands", "plan_item_rest"]
        );
    }

    #[test]
    fn undo_and_redo_use_inverse_operations_not_full_state_snapshots() {
        let database = TestDatabase::new("operation-history");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("History test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "patch": {
                        "text": "Draft final",
                        "html": "<em>Draft final</em>"
                    }
                }
            }),
        )
        .unwrap();

        let undo_json: String = connection
            .query_row(
                "select undo_operation_json from history_entries where operation_id = ?1",
                params!["op_device_test_2"],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!undo_json.contains("\"plans\""));
        assert!(!undo_json.contains("\"templates\""));
        assert!(!undo_json.contains("\"schemaVersion\""));

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(undone["plans"][0]["items"][0]["text"], "Wake up");
        assert_eq!(undone["operations"].as_array().unwrap().len(), 0);
        assert_eq!(undone["localSequence"], 3);

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["plans"][0]["items"][0]["text"], "Draft final");
        assert_eq!(
            redone["plans"][0]["items"][0]["html"],
            "<em>Draft final</em>"
        );
        assert_eq!(redone["operations"].as_array().unwrap().len(), 0);
        assert_eq!(redone["localSequence"], 4);
        assert_eq!(read_operations(&connection).unwrap().len(), 4);
    }

    #[test]
    fn history_skips_legacy_day_navigation() {
        let database = TestDatabase::new("history-local-navigation");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Navigation history")).unwrap();
        for (sequence, operation_type, payload) in [
            (
                2,
                "patch_plan_item",
                json!({
                    "planId": "plan_today", "itemId": "plan_item_wake",
                    "patch": { "text": "Edited task", "html": "Edited task" }
                }),
            ),
            (3, "set_active_plan_date", json!({ "date": "2026-05-22" })),
        ] {
            persist_operation_to_database(
                &mut connection,
                &json!({
                    "id": format!("op_device_test_{sequence}"), "deviceId": "device_test",
                    "sequence": sequence, "type": operation_type,
                    "timestamp": "2026-05-21T00:01:00Z", "payload": payload
                }),
            )
            .unwrap();
        }
        let undo = undo_last_operation_for_ui(&mut connection, None)
            .unwrap()
            .unwrap();
        assert_eq!(undo["operationId"], "op_device_test_2");
        assert_eq!(undo["state"]["plans"][0]["items"][0]["text"], "Wake up");
        assert!(undo_last_operation_for_ui(&mut connection, None)
            .unwrap()
            .is_none());
        let redo = redo_last_operation_for_ui(&mut connection, None)
            .unwrap()
            .unwrap();
        assert_eq!(redo["state"]["plans"][0]["items"][0]["text"], "Edited task");
        assert!(redo_last_operation_for_ui(&mut connection, None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn note_typing_history_survives_flush_retry_checkpoint_and_reopen() {
        let database = TestDatabase::new("note-typing-history");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Note history");
        let mut note = json!({"id": "note_test", "title": "Synthetic note",
            "createdAt": "2026-05-21T00:00:00Z", "updatedAt": "2026-05-21T00:00:00Z",
            "items": [{"id": "note_item", "kind": "paragraph", "text": "", "html": "", "done": false, "children": []}]});
        state["notes"] = json!([note]);
        replace_app_state(&mut connection, &state).unwrap();
        let mut authored = Vec::new();
        for (sequence, text, group) in [
            (2, "a", "typing"),
            (3, "ab", "typing"),
            (4, "abc", "typing"),
            (5, "abc pasted", "paste"),
        ] {
            let before = note.clone();
            note["items"][0]["text"] = json!(text);
            note["items"][0]["html"] = json!(text);
            let operation = json!({"id": format!("op_device_test_{sequence}"), "deviceId": "device_test",
                "sequence": sequence, "type": "apply_entity_changes", "timestamp": "2026-05-21T00:01:00Z",
                "payload": {"action": "patch_note_item", "historyGroup": group,
                    "entityChanges": {"version": 2, "deletes": [], "upserts": [{"collection": "notes", "key": "note_test",
                        "position": null, "value": note, "patches": [sync::entities::diff(&before, &note)]}]}}});
            persist_operation_to_database(&mut connection, &operation).unwrap();
            // A lost acknowledgement retries an immutable row, never another history fragment.
            persist_operation_to_database(&mut connection, &operation).unwrap();
            authored.push(operation);
        }
        let retained = read_operations(&connection).unwrap();
        for operation in &authored {
            let saved = retained
                .iter()
                .find(|saved| saved["id"] == operation["id"])
                .unwrap();
            assert_eq!(saved["payload"], operation["payload"]);
        }
        assert_eq!(
            inspect_history_entries_from_database(&connection, 100)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            2
        );
        // Model a field supplied by a newer client after the edits were authored.
        note["items"][0]["futureColor"] = json!("blue");
        replace_entity_collection(&connection, "notes", &[note.clone()]).unwrap();
        sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
        drop(connection);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let pasted = undo_last_operation_for_ui(&mut connection, Some("op_device_test_5"))
            .unwrap()
            .unwrap();
        assert!(pasted["state"].is_null());
        assert_eq!(
            current_entity(&connection, "notes", "note_test")
                .unwrap()
                .unwrap()
                .1["items"][0]["text"],
            "abc"
        );
        let typing = undo_last_operation_for_ui(&mut connection, Some("op_device_test_4"))
            .unwrap()
            .unwrap();
        assert!(typing["state"].is_null());
        assert_eq!(typing["operationType"], "patch_note_item");
        let undone = current_entity(&connection, "notes", "note_test")
            .unwrap()
            .unwrap()
            .1;
        assert_eq!(undone["items"][0]["text"], "");
        assert_eq!(undone["items"][0]["futureColor"], "blue");
        // An empty frontend cache reads the grouped result correctly after restart too.
        let redone = redo_last_operation_for_ui(&mut connection, None)
            .unwrap()
            .unwrap();
        assert_eq!(redone["state"]["notes"][0]["items"][0]["text"], "abc");
        redo_last_operation_for_ui(&mut connection, Some("op_device_test_5"))
            .unwrap()
            .unwrap();
        assert_eq!(
            current_entity(&connection, "notes", "note_test")
                .unwrap()
                .unwrap()
                .1,
            note
        );
    }

    #[test]
    fn native_history_snapshots_match_existing_encrypted_database_state() {
        let database = TestDatabase::new("native-history-snapshot");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Snapshot history")).unwrap();

        let first_operation = json!({
            "id": "op_device_test_2",
            "deviceId": "device_test",
            "sequence": 2,
            "type": "patch_plan_item",
            "timestamp": "2026-05-21T00:01:00Z",
            "payload": {
                "planId": "plan_today",
                "itemId": "plan_item_wake",
                "patch": { "text": "Changed once", "html": "Changed once" }
            }
        });
        persist_operation_to_database(&mut connection, &first_operation).unwrap();

        let undo = undo_last_operation_for_ui(&mut connection, Some("op_device_test_2"))
            .unwrap()
            .unwrap();
        assert_eq!(undo["operationId"], "op_device_test_2");
        assert_eq!(undo["operationType"], "patch_plan_item");
        assert_eq!(undo["localSequence"], 3);
        assert!(undo["state"].is_null());
        assert_eq!(undo["canRedo"], true);
        let stored = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(stored["plans"][0]["items"][0]["text"], "Wake up");

        let redo = redo_last_operation_for_ui(&mut connection, Some("op_device_test_2"))
            .unwrap()
            .unwrap();
        assert_eq!(redo["operationId"], "op_device_test_2");
        assert_eq!(redo["localSequence"], 4);
        assert!(redo["state"].is_null());
        assert_eq!(redo["canRedo"], false);
        let stored = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(stored["plans"][0]["items"][0]["text"], "Changed once");

        let second_operation = json!({
            "id": "op_device_test_5",
            "deviceId": "device_test",
            "sequence": 5,
            "type": "patch_plan_item",
            "timestamp": "2026-05-21T00:02:00Z",
            "payload": {
                "planId": "plan_today",
                "itemId": "plan_item_wake",
                "patch": { "text": "Changed twice", "html": "Changed twice" }
            }
        });
        persist_operation_to_database(&mut connection, &second_operation).unwrap();

        // A stale in-memory entry must never be trusted. The database still
        // performs the correct undo and returns its complete authoritative state.
        let fallback = undo_last_operation_for_ui(&mut connection, Some("stale-operation"))
            .unwrap()
            .unwrap();
        assert_eq!(fallback["operationId"], "op_device_test_5");
        assert_eq!(fallback["operationType"], "patch_plan_item");
        assert_eq!(fallback["localSequence"], 6);
        assert_eq!(
            fallback["state"]["plans"][0]["items"][0]["text"],
            "Changed once"
        );

        let integrity: String = connection
            .query_row("pragma integrity_check", [], |row| row.get(0))
            .unwrap();
        assert_eq!(integrity, "ok");
        let mut foreign_key_check = connection.prepare("pragma foreign_key_check").unwrap();
        let foreign_key_errors = foreign_key_check
            .query_map([], |_| Ok(()))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .len();
        drop(foreign_key_check);
        assert_eq!(foreign_key_errors, 0);
        assert_eq!(history_entry_count(&connection), 2);
        drop(connection);

        let reopened = open_database_at(&database.path, &recovery_key).unwrap();
        let reopened_state = read_app_state_from_database(&reopened).unwrap().unwrap();
        assert_eq!(reopened_state, fallback["state"]);
        assert_eq!(history_entry_count(&reopened), 2);
        assert_eq!(read_operations(&reopened).unwrap().len(), 6);
    }

    #[test]
    fn undo_and_redo_restore_item_movement_positions() {
        let database = TestDatabase::new("movement-history");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Move test");
        state["plans"][0]["items"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id": "plan_item_second",
                "text": "Second item",
                "html": "Second item",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }));

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "move_plan_item_within_level",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "direction": "down"
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&moved),
            ["plan_item_second", "plan_item_wake"]
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&undone),
            ["plan_item_wake", "plan_item_second"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            ["plan_item_second", "plan_item_wake"]
        );
    }

    #[test]
    fn batched_block_moves_undo_and_redo_in_sequence() {
        let database = TestDatabase::new("block-move-history");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Block move test");
        for id in ["plan_item_second", "plan_item_third", "plan_item_fourth"] {
            state["plans"][0]["items"]
                .as_array_mut()
                .unwrap()
                .push(json!({
                    "id": id,
                    "text": id,
                    "html": id,
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }));
        }

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        // Dropping a two-item selection after the last item: the first lands at
        // the target and the second follows it. A pre-state undo of the second
        // move would restore it to the wrong index.
        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "batch",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "action": "move_plan_items",
                    "operations": [
                        { "type": "move_plan_item", "payload": {
                            "planId": "plan_today", "sourceId": "plan_item_wake",
                            "targetId": "plan_item_fourth", "placement": "after" } },
                        { "type": "move_plan_item", "payload": {
                            "planId": "plan_today", "sourceId": "plan_item_second",
                            "targetId": "plan_item_wake", "placement": "after" } }
                    ]
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&moved),
            [
                "plan_item_third",
                "plan_item_fourth",
                "plan_item_wake",
                "plan_item_second"
            ]
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&undone),
            [
                "plan_item_wake",
                "plan_item_second",
                "plan_item_third",
                "plan_item_fourth"
            ]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            [
                "plan_item_third",
                "plan_item_fourth",
                "plan_item_wake",
                "plan_item_second"
            ]
        );
    }

    #[test]
    fn indent_plan_items_persists_and_undoes() {
        let database = TestDatabase::new("plan-indent");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Plan indent test");
        state["plans"][0]["items"].as_array_mut().unwrap().extend([
            json!({
                "id": "plan_item_second",
                "text": "Second item",
                "html": "Second item",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }),
            json!({
                "id": "plan_item_third",
                "text": "Third item",
                "html": "Third item",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }),
        ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "indent_plan_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemIds": ["plan_item_second", "plan_item_third"]
                }
            }),
        )
        .unwrap();

        let indented = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(top_plan_item_ids(&indented), ["plan_item_wake"]);
        assert_eq!(
            indented["plans"][0]["items"][0]["children"][0]["id"],
            "plan_item_second"
        );
        assert_eq!(
            indented["plans"][0]["items"][0]["children"][1]["id"],
            "plan_item_third"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&undone),
            ["plan_item_wake", "plan_item_second", "plan_item_third"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&redone), ["plan_item_wake"]);
        assert_eq!(
            redone["plans"][0]["items"][0]["children"][0]["id"],
            "plan_item_second"
        );
        assert_eq!(
            redone["plans"][0]["items"][0]["children"][1]["id"],
            "plan_item_third"
        );
    }

    #[test]
    fn outdent_plan_item_promotes_following_siblings_under_it() {
        let database = TestDatabase::new("plan-outdent");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Plan outdent test");
        state["plans"][0]["items"][0]["children"] = json!([
            {
                "id": "plan_item_first",
                "text": "First child",
                "html": "First child",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            },
            {
                "id": "plan_item_second",
                "text": "Second child",
                "html": "Second child",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }
        ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "outdent_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_first"
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&moved),
            ["plan_item_wake", "plan_item_first"]
        );
        assert_eq!(
            moved["plans"][0]["items"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            moved["plans"][0]["items"][1]["children"][0]["id"],
            "plan_item_second"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&undone), ["plan_item_wake"]);
        assert_eq!(
            undone["plans"][0]["items"][0]["children"][0]["id"],
            "plan_item_first"
        );
        assert_eq!(
            undone["plans"][0]["items"][0]["children"][1]["id"],
            "plan_item_second"
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            ["plan_item_wake", "plan_item_first"]
        );
        assert_eq!(
            redone["plans"][0]["items"][1]["children"][0]["id"],
            "plan_item_second"
        );
    }

    #[test]
    fn outdent_plan_items_persists_and_undoes() {
        let database = TestDatabase::new("plan-outdent-multi");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Plan multi outdent test");
        // Wake has two selected children (each with their own child) plus an
        // unselected trailing sibling.
        state["plans"][0]["items"][0]["children"] = json!([
            {
                "id": "plan_item_alpha",
                "text": "Alpha",
                "html": "Alpha",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [
                    {
                        "id": "plan_item_a1",
                        "text": "A1",
                        "html": "A1",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                ]
            },
            {
                "id": "plan_item_beta",
                "text": "Beta",
                "html": "Beta",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [
                    {
                        "id": "plan_item_b1",
                        "text": "B1",
                        "html": "B1",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                ]
            },
            {
                "id": "plan_item_gamma",
                "text": "Gamma",
                "html": "Gamma",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }
        ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        // This previously failed with "Unsupported operation type: outdent_plan_items".
        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "outdent_plan_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemIds": ["plan_item_alpha", "plan_item_beta"]
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_plan_item_ids(&moved),
            ["plan_item_wake", "plan_item_alpha", "plan_item_beta"]
        );
        // Both selected items are promoted; like a single outdent, Gamma is
        // absorbed under the trailing promoted sibling (Beta) rather than dropped
        // or duplicated, matching the front-end tree.
        assert_eq!(
            moved["plans"][0]["items"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            moved["plans"][0]["items"][1]["children"][0]["id"],
            "plan_item_a1"
        );
        let beta_children = moved["plans"][0]["items"][2]["children"]
            .as_array()
            .unwrap();
        assert_eq!(beta_children.len(), 2);
        assert_eq!(beta_children[0]["id"], "plan_item_b1");
        assert_eq!(beta_children[1]["id"], "plan_item_gamma");

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&undone), ["plan_item_wake"]);
        let restored_children = undone["plans"][0]["items"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(restored_children.len(), 3);
        assert_eq!(restored_children[0]["id"], "plan_item_alpha");
        assert_eq!(restored_children[1]["id"], "plan_item_beta");
        assert_eq!(restored_children[2]["id"], "plan_item_gamma");
        assert_eq!(restored_children[0]["children"][0]["id"], "plan_item_a1");
        assert_eq!(restored_children[1]["children"][0]["id"], "plan_item_b1");

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_plan_item_ids(&redone),
            ["plan_item_wake", "plan_item_alpha", "plan_item_beta"]
        );
        assert_eq!(
            redone["plans"][0]["items"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            redone["plans"][0]["items"][2]["children"][1]["id"],
            "plan_item_gamma"
        );
    }

    #[test]
    fn template_option_html_persists_and_undoes() {
        let database = TestDatabase::new("template-option-html");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Template HTML test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_template_option",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_wake",
                    "optionId": "template_option_wake",
                    "patch": {
                        "text": "Wake up formatted",
                        "html": "<strong>Wake up formatted</strong>"
                    }
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            saved["templates"][0]["items"][0]["options"][0]["html"],
            "<strong>Wake up formatted</strong>"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            undone["templates"][0]["items"][0]["options"][0]["html"],
            "Wake up"
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            redone["templates"][0]["items"][0]["options"][0]["html"],
            "<strong>Wake up formatted</strong>"
        );
    }

    #[test]
    fn backspace_template_option_merge_persists_children_and_undoes() {
        let database = TestDatabase::new("backspace-template-option-merge");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Template backspace test");
        state["templates"][0]["items"] = json!([
            {
                "id": "template_item_first",
                "options": [{
                    "id": "template_option_first",
                    "text": "First",
                    "html": "<strong>First</strong>",
                    "probability": 100
                }],
                "children": []
            },
            {
                "id": "template_item_second",
                "options": [{
                    "id": "template_option_second",
                    "text": "Second",
                    "html": "<em>Second</em>",
                    "probability": 100
                }],
                "children": [{
                    "id": "template_item_child",
                    "options": [{
                        "id": "template_option_child",
                        "text": "Child",
                        "html": "Child",
                        "probability": 100
                    }],
                    "children": []
                }]
            }
        ]);
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "backspace_template_option_at_start",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_second",
                    "optionId": "template_option_second",
                    "action": "merge",
                    "previousItemId": "template_item_first",
                    "previousOptionId": "template_option_first",
                    "patch": {
                        "text": "FirstSecond",
                        "html": "<strong>First</strong><em>Second</em>"
                    }
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        let saved_items = saved["templates"][0]["items"].as_array().unwrap();
        assert_eq!(saved_items.len(), 1);
        assert_eq!(saved_items[0]["options"][0]["text"], "FirstSecond");
        assert_eq!(saved_items[0]["children"][0]["id"], "template_item_child");

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let undone_items = undone["templates"][0]["items"].as_array().unwrap();
        assert_eq!(undone_items.len(), 2);
        assert_eq!(undone_items[0]["options"][0]["text"], "First");
        assert_eq!(undone_items[1]["options"][0]["text"], "Second");
        assert_eq!(undone_items[1]["children"][0]["id"], "template_item_child");

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        let redone_items = redone["templates"][0]["items"].as_array().unwrap();
        assert_eq!(redone_items.len(), 1);
        assert_eq!(redone_items[0]["options"][0]["text"], "FirstSecond");
        assert_eq!(redone_items[0]["children"][0]["id"], "template_item_child");
    }

    #[test]
    fn template_item_time_persists_and_undoes() {
        let database = TestDatabase::new("template-item-time");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Template time test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_template_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_wake",
                    "patch": {
                        "startMinutes": 540,
                        "endMinutes": 600
                    }
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(saved["templates"][0]["items"][0]["startMinutes"], 540);
        assert_eq!(saved["templates"][0]["items"][0]["endMinutes"], 600);

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            undone["templates"][0]["items"][0]["startMinutes"],
            Value::Null
        );
        assert_eq!(
            undone["templates"][0]["items"][0]["endMinutes"],
            Value::Null
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(redone["templates"][0]["items"][0]["startMinutes"], 540);
        assert_eq!(redone["templates"][0]["items"][0]["endMinutes"], 600);

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_3",
                "deviceId": "device_test",
                "sequence": 3,
                "type": "patch_template_item",
                "timestamp": "2026-05-21T00:02:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_wake",
                    "patch": { "timeHidden": true }
                }
            }),
        )
        .unwrap();

        let hidden = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(hidden["templates"][0]["items"][0]["startMinutes"], 540);
        assert_eq!(hidden["templates"][0]["items"][0]["endMinutes"], 600);
        assert_eq!(hidden["templates"][0]["items"][0]["timeHidden"], true);

        let visible_again = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            visible_again["templates"][0]["items"][0]["timeHidden"],
            Value::Null
        );
        assert_eq!(
            visible_again["templates"][0]["items"][0]["startMinutes"],
            540
        );
        assert_eq!(visible_again["templates"][0]["items"][0]["endMinutes"], 600);

        let hidden_again = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(hidden_again["templates"][0]["items"][0]["timeHidden"], true);
        assert_eq!(
            hidden_again["templates"][0]["items"][0]["startMinutes"],
            540
        );
        assert_eq!(hidden_again["templates"][0]["items"][0]["endMinutes"], 600);
    }

    #[test]
    fn split_template_item_persists_and_undoes_as_one_operation() {
        let database = TestDatabase::new("split-template-item");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut initial = test_state("Template split test");
        initial["templates"][0]["items"][0]["options"][0]["probability"] = json!(65);
        replace_app_state(&mut connection, &initial).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "split_template_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_wake",
                    "optionId": "template_option_wake",
                    "patch": {
                        "text": "Wake",
                        "html": "Wake"
                    },
                    "newItem": {
                        "id": "template_item_split",
                        "startMinutes": null,
                        "endMinutes": null,
                        "options": [
                            {
                                "id": "template_option_split",
                                "text": " up",
                                "html": " up",
                                "probability": 65
                            }
                        ],
                        "children": []
                    }
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&saved),
            ["template_item_wake", "template_item_split"]
        );
        assert_eq!(
            saved["templates"][0]["items"][0]["options"][0]["text"],
            "Wake"
        );
        assert_eq!(
            saved["templates"][0]["items"][1]["options"][0]["text"],
            " up"
        );

        for item in saved["templates"][0]["items"].as_array().unwrap() {
            assert_eq!(item["options"][0]["probability"], 65.0);
        }
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_template_item_ids(&undone), ["template_item_wake"]);
        assert_eq!(
            undone["templates"][0]["items"][0]["options"][0]["text"],
            "Wake up"
        );

        assert_eq!(
            undone["templates"][0]["items"][0]["options"][0]["probability"],
            65.0
        );
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            ["template_item_wake", "template_item_split"]
        );
        assert_eq!(
            redone["templates"][0]["items"][0]["options"][0]["text"],
            "Wake"
        );
        for item in redone["templates"][0]["items"].as_array().unwrap() {
            assert_eq!(item["options"][0]["probability"], 65.0);
        }
    }

    #[test]
    fn splitting_a_template_option_keeps_its_order_through_undo_and_redo() {
        let database = TestDatabase::new("split-template-option");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut initial = test_state("Template option split test");
        let option = |id: &str, text: &str, probability: f64| json!({ "id": id, "text": text, "html": text, "probability": probability });
        initial["templates"][0]["items"][0]["options"] = json!([
            option("walk", "Walk", 50.0),
            option("run", "Run fast", 30.0),
            option("swim", "Swim", 20.0)
        ]);
        replace_app_state(&mut connection, &initial).unwrap();
        let target = |extra: Value| {
            let mut payload =
                json!({ "templateId": "template_default", "itemId": "template_item_wake" });
            payload
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            payload
        };

        persist_operation_to_database(&mut connection, &json!({
            "id": "op_device_test_2", "deviceId": "device_test", "sequence": 2,
            "type": "batch", "timestamp": "2026-05-21T00:01:00Z",
            "payload": { "action": "split_template_option", "operations": [
                { "type": "patch_template_option", "payload": target(json!({ "optionId": "run", "patch": { "text": "Run", "html": "Run" } })) },
                { "type": "delete_template_option", "payload": target(json!({ "optionId": "swim" })) },
                { "type": "add_template_option", "payload": target(json!({ "option": option("fast", "fast", 0.0) })) },
                { "type": "add_template_option", "payload": target(json!({ "option": option("swim", "Swim", 20.0) })) }
            ] }
        })).unwrap();

        let split = json!([
            option("walk", "Walk", 50.0),
            option("run", "Run", 30.0),
            option("fast", "fast", 0.0),
            option("swim", "Swim", 20.0)
        ]);
        let options = |state: &Value| state["templates"][0]["items"][0]["options"].clone();
        assert_eq!(
            options(&read_app_state_from_database(&connection).unwrap().unwrap()),
            split
        );
        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(options(&undone), options(&initial));
        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(options(&redone), split);
    }

    #[test]
    fn template_split_preserves_probability_after_anchor_deletion_and_undo() {
        for deleted_before_split in [false, true] {
            let database = TestDatabase::new("split-template-anchor");
            let key = generate_recovery_key();
            let mut connection = open_database_at(&database.path, &key).unwrap();
            let mut initial = test_state("Synthetic split template");
            initial["operations"] = json!([]);
            initial["localSequence"] = json!(0);
            initial["templates"][0]["items"][0]["options"][0]["probability"] = json!(65);
            replace_app_state(&mut connection, &initial).unwrap();
            sync::enable_primary(&connection).unwrap();
            let deletion = sync::Op {
                id: "peer-delete-anchor".into(),
                device_id: "peer".into(),
                sequence: 1,
                op_type: "delete_template_item".into(),
                timestamp: if deleted_before_split {
                    "2026-09-09T10:00:00Z"
                } else {
                    "2026-09-09T12:00:00Z"
                }
                .into(),
                payload_json:
                    json!({"templateId":"template_default", "itemId":"template_item_wake"})
                        .to_string(),
            };
            if deleted_before_split {
                sync::merge_and_rematerialize(&connection, vec![deletion.clone()]).unwrap();
            }
            persist_operation_to_database(&mut connection, &json!({
                "id":"template-split", "deviceId":"device_test", "sequence":1,
                "timestamp":"2026-09-09T11:00:00Z", "type":"split_template_item",
                "payload":{"templateId":"template_default", "itemId":"template_item_wake", "optionId":"template_option_wake",
                    "patch":{"text":"Wake", "html":"Wake"}, "placement":"after",
                    "newItem":{"id":"new-template-task", "options":[{"id":"new-option", "text":" up", "html":" up", "probability":65}], "children":[]}}
            })).unwrap();
            if !deleted_before_split {
                sync::merge_and_rematerialize(&connection, vec![deletion]).unwrap();
            }
            let read = |conn: &Connection| {
                read_app_state_from_database(conn).unwrap().unwrap()["templates"][0]["items"]
                    .clone()
            };
            assert_eq!(read(&connection)[0]["options"][0]["probability"], 65.0);
            undo_last_operation_in_database(&mut connection)
                .unwrap()
                .unwrap();
            assert_eq!(
                read(&connection),
                json!([]),
                "undo must not resurrect the deleted anchor"
            );
            redo_last_operation_in_database(&mut connection)
                .unwrap()
                .unwrap();
            assert_eq!(read(&connection)[0]["options"][0]["probability"], 65.0);
            sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
            drop(connection);
            let reopened = open_database_at(&database.path, &key).unwrap();
            assert_eq!(read(&reopened)[0]["options"][0]["probability"], 65.0);
        }
    }

    #[test]
    fn split_template_item_can_insert_blank_item_before_source() {
        let database = TestDatabase::new("split-template-item-before");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Template split before test")).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "split_template_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_wake",
                    "optionId": "template_option_wake",
                    "patch": {
                        "text": "Wake up",
                        "html": "Wake up"
                    },
                    "newItem": {
                        "id": "template_item_blank",
                        "startMinutes": null,
                        "endMinutes": null,
                        "options": [
                            {
                                "id": "template_option_blank",
                                "text": "",
                                "html": "",
                                "probability": 100
                            }
                        ],
                        "children": []
                    },
                    "placement": "before"
                }
            }),
        )
        .unwrap();

        let saved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&saved),
            ["template_item_blank", "template_item_wake"]
        );
        assert_eq!(saved["templates"][0]["items"][0]["options"][0]["text"], "");
        assert_eq!(
            saved["templates"][0]["items"][1]["options"][0]["text"],
            "Wake up"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_template_item_ids(&undone), ["template_item_wake"]);

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            ["template_item_blank", "template_item_wake"]
        );
        assert_eq!(
            redone["templates"][0]["items"][1]["options"][0]["text"],
            "Wake up"
        );
    }

    #[test]
    fn template_item_movement_persists_and_undoes() {
        let database = TestDatabase::new("template-movement");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Template movement test");
        state["templates"][0]["items"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id": "template_item_second",
                "options": [
                    {
                        "id": "template_option_second",
                        "text": "Second template item",
                        "html": "Second template item",
                        "probability": 100
                    }
                ],
                "children": []
            }));

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "move_template_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "sourceId": "template_item_wake",
                    "targetId": "template_item_second",
                    "placement": "after"
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&moved),
            ["template_item_second", "template_item_wake"]
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&undone),
            ["template_item_wake", "template_item_second"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            ["template_item_second", "template_item_wake"]
        );
    }

    #[test]
    fn indent_template_items_persists_and_undoes() {
        let database = TestDatabase::new("template-indent-multi");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Template multi indent test");
        state["templates"][0]["items"]
            .as_array_mut()
            .unwrap()
            .extend([
                json!({
                    "id": "template_item_second",
                    "startMinutes": null,
                    "endMinutes": null,
                    "options": [{
                        "id": "template_option_second",
                        "text": "Second item",
                        "html": "Second item",
                        "probability": 100
                    }],
                    "children": []
                }),
                json!({
                    "id": "template_item_third",
                    "startMinutes": null,
                    "endMinutes": null,
                    "options": [{
                        "id": "template_option_third",
                        "text": "Third item",
                        "html": "Third item",
                        "probability": 100
                    }],
                    "children": []
                }),
            ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "indent_template_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemIds": ["template_item_second", "template_item_third"]
                }
            }),
        )
        .unwrap();

        let indented = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(top_template_item_ids(&indented), ["template_item_wake"]);
        assert_eq!(
            indented["templates"][0]["items"][0]["children"][0]["id"],
            "template_item_second"
        );
        assert_eq!(
            indented["templates"][0]["items"][0]["children"][1]["id"],
            "template_item_third"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&undone),
            [
                "template_item_wake",
                "template_item_second",
                "template_item_third"
            ]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_template_item_ids(&redone), ["template_item_wake"]);
        assert_eq!(
            redone["templates"][0]["items"][0]["children"][0]["id"],
            "template_item_second"
        );
        assert_eq!(
            redone["templates"][0]["items"][0]["children"][1]["id"],
            "template_item_third"
        );
    }

    #[test]
    fn outdent_template_item_promotes_following_siblings_under_it() {
        let database = TestDatabase::new("template-outdent");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Template outdent test");
        state["templates"][0]["items"][0]["children"] = json!([
            {
                "id": "template_item_first",
                "startMinutes": null,
                "endMinutes": null,
                "options": [
                    {
                        "id": "template_option_first",
                        "text": "First child",
                        "html": "First child",
                        "probability": 100
                    }
                ],
                "children": []
            },
            {
                "id": "template_item_second",
                "startMinutes": null,
                "endMinutes": null,
                "options": [
                    {
                        "id": "template_option_second",
                        "text": "Second child",
                        "html": "Second child",
                        "probability": 100
                    }
                ],
                "children": []
            }
        ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "outdent_template_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_first"
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&moved),
            ["template_item_wake", "template_item_first"]
        );
        assert_eq!(
            moved["templates"][0]["items"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            moved["templates"][0]["items"][1]["children"][0]["id"],
            "template_item_second"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_template_item_ids(&undone), ["template_item_wake"]);
        assert_eq!(
            undone["templates"][0]["items"][0]["children"][0]["id"],
            "template_item_first"
        );
        assert_eq!(
            undone["templates"][0]["items"][0]["children"][1]["id"],
            "template_item_second"
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            ["template_item_wake", "template_item_first"]
        );
        assert_eq!(
            redone["templates"][0]["items"][1]["children"][0]["id"],
            "template_item_second"
        );
    }

    #[test]
    fn outdent_template_items_persists_and_undoes() {
        let database = TestDatabase::new("template-outdent-multi");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Template multi outdent test");
        state["templates"][0]["items"][0]["children"] = json!([
            {
                "id": "template_item_alpha",
                "startMinutes": null,
                "endMinutes": null,
                "options": [{
                    "id": "template_option_alpha",
                    "text": "Alpha",
                    "html": "Alpha",
                    "probability": 100
                }],
                "children": [{
                    "id": "template_item_a1",
                    "startMinutes": null,
                    "endMinutes": null,
                    "options": [{
                        "id": "template_option_a1",
                        "text": "A1",
                        "html": "A1",
                        "probability": 100
                    }],
                    "children": []
                }]
            },
            {
                "id": "template_item_beta",
                "startMinutes": null,
                "endMinutes": null,
                "options": [{
                    "id": "template_option_beta",
                    "text": "Beta",
                    "html": "Beta",
                    "probability": 100
                }],
                "children": [{
                    "id": "template_item_b1",
                    "startMinutes": null,
                    "endMinutes": null,
                    "options": [{
                        "id": "template_option_b1",
                        "text": "B1",
                        "html": "B1",
                        "probability": 100
                    }],
                    "children": []
                }]
            },
            {
                "id": "template_item_gamma",
                "startMinutes": null,
                "endMinutes": null,
                "options": [{
                    "id": "template_option_gamma",
                    "text": "Gamma",
                    "html": "Gamma",
                    "probability": 100
                }],
                "children": []
            }
        ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "outdent_template_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemIds": ["template_item_alpha", "template_item_beta"]
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&moved),
            [
                "template_item_wake",
                "template_item_alpha",
                "template_item_beta"
            ]
        );
        assert_eq!(
            moved["templates"][0]["items"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            moved["templates"][0]["items"][1]["children"][0]["id"],
            "template_item_a1"
        );
        let beta_children = moved["templates"][0]["items"][2]["children"]
            .as_array()
            .unwrap();
        assert_eq!(beta_children.len(), 2);
        assert_eq!(beta_children[0]["id"], "template_item_b1");
        assert_eq!(beta_children[1]["id"], "template_item_gamma");

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_template_item_ids(&undone), ["template_item_wake"]);
        let restored_children = undone["templates"][0]["items"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(restored_children.len(), 3);
        assert_eq!(restored_children[0]["id"], "template_item_alpha");
        assert_eq!(restored_children[1]["id"], "template_item_beta");
        assert_eq!(restored_children[2]["id"], "template_item_gamma");

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            [
                "template_item_wake",
                "template_item_alpha",
                "template_item_beta"
            ]
        );
        assert_eq!(
            redone["templates"][0]["items"][2]["children"][1]["id"],
            "template_item_gamma"
        );
    }

    #[test]
    fn template_item_within_level_movement_persists_and_undoes() {
        let database = TestDatabase::new("template-within-level-movement");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Template within level movement test");
        state["templates"][0]["items"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id": "template_item_second",
                "options": [
                    {
                        "id": "template_option_second",
                        "text": "Second template item",
                        "html": "Second template item",
                        "probability": 100
                    }
                ],
                "children": []
            }));

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "move_template_item_within_level",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemId": "template_item_wake",
                    "direction": "down"
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&moved),
            ["template_item_second", "template_item_wake"]
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&undone),
            ["template_item_wake", "template_item_second"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            ["template_item_second", "template_item_wake"]
        );
    }

    #[test]
    fn delete_template_items_persists_and_undoes() {
        let database = TestDatabase::new("delete-template-items");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Delete template items test");
        state["templates"][0]["items"]
            .as_array_mut()
            .unwrap()
            .extend([
                test_template_item("template_item_second", "Second"),
                test_template_item("template_item_third", "Third"),
            ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "delete_template_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemIds": ["template_item_wake", "template_item_second"]
                }
            }),
        )
        .unwrap();

        let deleted = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(top_template_item_ids(&deleted), ["template_item_third"]);

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&undone),
            [
                "template_item_wake",
                "template_item_second",
                "template_item_third"
            ]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(top_template_item_ids(&redone), ["template_item_third"]);
    }

    #[test]
    fn paste_template_items_persists_and_undoes() {
        let database = TestDatabase::new("paste-template-items");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Paste template items test");
        state["templates"][0]["items"]
            .as_array_mut()
            .unwrap()
            .push(test_template_item("template_item_second", "Second"));

        let mut pasted_item = test_template_item("template_item_pasted", "Pasted");
        pasted_item["children"] = json!([test_template_item(
            "template_item_pasted_child",
            "Pasted child"
        )]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "paste_template_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "targetId": "template_item_wake",
                    "placement": "after",
                    "items": [pasted_item]
                }
            }),
        )
        .unwrap();

        let pasted = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&pasted),
            [
                "template_item_wake",
                "template_item_pasted",
                "template_item_second"
            ]
        );
        assert_eq!(
            pasted["templates"][0]["items"][1]["children"][0]["id"],
            "template_item_pasted_child"
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&undone),
            ["template_item_wake", "template_item_second"]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            [
                "template_item_wake",
                "template_item_pasted",
                "template_item_second"
            ]
        );
    }

    #[test]
    fn move_template_items_within_level_persists_and_undoes() {
        let database = TestDatabase::new("move-template-items-within-level");
        let recovery_key = generate_recovery_key();
        let mut state = test_state("Move template items test");
        state["templates"][0]["items"]
            .as_array_mut()
            .unwrap()
            .extend([
                test_template_item("template_item_second", "Second"),
                test_template_item("template_item_third", "Third"),
                test_template_item("template_item_fourth", "Fourth"),
            ]);

        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "move_template_items_within_level",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemIds": ["template_item_second", "template_item_third"],
                    "direction": "up"
                }
            }),
        )
        .unwrap();

        let moved = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&moved),
            [
                "template_item_second",
                "template_item_third",
                "template_item_wake",
                "template_item_fourth"
            ]
        );

        let undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&undone),
            [
                "template_item_wake",
                "template_item_second",
                "template_item_third",
                "template_item_fourth"
            ]
        );

        let redone = redo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&redone),
            [
                "template_item_second",
                "template_item_third",
                "template_item_wake",
                "template_item_fourth"
            ]
        );

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_3",
                "deviceId": "device_test",
                "sequence": 3,
                "type": "move_template_items_within_level",
                "timestamp": "2026-05-21T00:02:00Z",
                "payload": {
                    "templateId": "template_default",
                    "itemIds": ["template_item_second", "template_item_third"],
                    "direction": "down"
                }
            }),
        )
        .unwrap();

        let moved_down = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(
            top_template_item_ids(&moved_down),
            [
                "template_item_wake",
                "template_item_second",
                "template_item_third",
                "template_item_fourth"
            ]
        );

        let down_undone = undo_last_operation_in_database(&mut connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            top_template_item_ids(&down_undone),
            [
                "template_item_second",
                "template_item_third",
                "template_item_wake",
                "template_item_fourth"
            ]
        );
    }

    #[test]
    fn generated_recovery_key_uses_grouped_base32_format() {
        let recovery_key = generate_recovery_key();
        let groups = recovery_key.split('-').collect::<Vec<_>>();

        assert_eq!(groups.len(), 13);
        assert!(groups.iter().all(|group| group.len() == 4));
        assert!(recovery_key
            .chars()
            .all(|character| character == '-' || matches!(character, 'A'..='Z' | '2'..='7')));
    }
    #[test]
    fn external_url_validation_allows_app_links_but_not_script_schemes() {
        assert_eq!(
            validate_external_url(" https://example.com/path ").unwrap(),
            "https://example.com/path"
        );
        assert_eq!(
            validate_external_url("http://example.com").unwrap(),
            "http://example.com"
        );
        assert_eq!(
            validate_external_url("slack://channel?team=T1&id=C1").unwrap(),
            "slack://channel?team=T1&id=C1"
        );
        assert_eq!(
            validate_external_url("obsidian://open?vault=Notes").unwrap(),
            "obsidian://open?vault=Notes"
        );
        assert_eq!(
            validate_external_url("mailto:someone@example.com").unwrap(),
            "mailto:someone@example.com"
        );
        assert!(validate_external_url("ftp://example.com").is_ok());
        assert!(validate_external_url("note:something").is_err());
        assert!(validate_external_url("slack://").is_err());
        assert!(validate_external_url("balance://note/abc").is_err());
        assert!(validate_external_url("data:text/html,hi").is_err());
        assert!(validate_external_url("JavaScript://%0aalert(1)").is_err());
        assert!(validate_external_url("https://example.com\topen").is_err());
        assert_eq!(
            validate_external_url(" file:///tmp/Balance%20test.pdf ").unwrap(),
            "file:///tmp/Balance%20test.pdf"
        );
        assert_eq!(
            validate_external_url("FILE:///tmp/Balance-test.pdf").unwrap(),
            "FILE:///tmp/Balance-test.pdf"
        );
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("https://example.com\nopen").is_err());
        assert!(validate_external_url("file:///tmp/test\nopen").is_err());
    }

    #[test]
    fn database_access_lock_serializes_atomic_maintenance_and_sync() {
        let guard = database_access_guard(freeze_diagnostics::DatabaseUser::App).unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let waiter = std::thread::spawn(move || {
            let _guard = database_access_guard(freeze_diagnostics::DatabaseUser::App).unwrap();
            sender.send(()).unwrap();
        });

        assert!(
            receiver.recv_timeout(Duration::from_millis(50)).is_err(),
            "second database task must wait while maintenance owns the lock"
        );
        drop(guard);
        receiver
            .recv_timeout(Duration::from_secs(1))
            .expect("waiting database task should continue after maintenance");
        waiter.join().unwrap();
    }

    #[test]
    fn foreground_relay_network_wait_yields_database_access() {
        let mut relay_gate =
            RelayDatabaseGate::acquire(freeze_diagnostics::DatabaseUser::Relay).unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let waiter = std::thread::spawn(move || {
            let _guard = database_access_guard(freeze_diagnostics::DatabaseUser::App).unwrap();
            sender.send(()).unwrap();
        });

        <RelayDatabaseGate as sync::relay_client::NetworkDatabaseGate>::without_database_lock(
            &mut relay_gate,
            || {
                receiver
                    .recv_timeout(Duration::from_secs(1))
                    .expect("local database work should continue during relay network waits");
                Ok(())
            },
        )
        .unwrap();
        waiter.join().unwrap();
        assert!(relay_gate.guard.is_some());
    }

    #[test]
    fn failed_relay_network_wait_reacquires_database_access() {
        let mut relay_gate =
            RelayDatabaseGate::acquire(freeze_diagnostics::DatabaseUser::Relay).unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let waiter = std::thread::spawn(move || {
            let _guard = database_access_guard(freeze_diagnostics::DatabaseUser::App).unwrap();
            sender.send(()).unwrap();
        });
        let result =
            <RelayDatabaseGate as sync::relay_client::NetworkDatabaseGate>::without_database_lock(
                &mut relay_gate,
                || {
                    receiver
                        .recv_timeout(Duration::from_secs(1))
                        .expect("local saves must proceed during failed network waits");
                    Err::<(), _>(sync::Error::Codec("synthetic network loss".into()))
                },
            );
        assert!(result.is_err());
        waiter.join().unwrap();
        assert!(
            relay_gate.guard.is_some(),
            "database access must be serialized again after failure"
        );
    }

    #[test]
    fn sync_relay_url_validation_normalizes_safe_urls() {
        assert_eq!(
            normalize_sync_relay_url(" https://relay.example.com/ ").unwrap(),
            "https://relay.example.com"
        );
        assert_eq!(
            normalize_sync_relay_url("http://127.0.0.1:8787///").unwrap(),
            "http://127.0.0.1:8787"
        );
        assert_eq!(normalize_sync_relay_url("  ").unwrap(), "");
        assert!(normalize_sync_relay_url("relay.example.com").is_err());
        assert!(normalize_sync_relay_url("https://").is_err());
        assert!(normalize_sync_relay_url("https://relay.example.com/path with space").is_err());
    }

    #[test]
    fn pairing_code_is_fully_validated_before_sync_setup() {
        let code = sync::crypto::SyncKey::generate().to_pairing_code();
        assert_eq!(
            normalize_sync_pairing_code(&format!("  {code}\n")).unwrap(),
            code
        );
        assert!(normalize_sync_pairing_code("BALSYNC1:not-a-real-key").is_err());
        assert!(normalize_sync_pairing_code("not-a-code").is_err());
    }

    #[test]
    fn metadata_diagnostics_redact_the_sync_pairing_secret() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO metadata VALUES ('sync_pairing_code', 'BALSYNC1:secret');
                 INSERT INTO metadata VALUES ('sync_relay_url', 'https://relay.example.com');",
            )
            .unwrap();

        let listed = list_metadata_from_database(&connection).unwrap();
        assert_eq!(listed["entries"][0]["key"], SYNC_PAIRING_CODE);
        assert_eq!(listed["entries"][0]["value"], "[redacted]");
        assert_eq!(listed["entries"][1]["value"], "https://relay.example.com");
    }

    #[test]
    fn recovery_confirmation_hides_key_from_status() {
        let database = TestDatabase::new("recovery-confirmed");
        let recovery_key = generate_recovery_key();
        let connection = open_database_at(&database.path, &recovery_key).unwrap();

        let status =
            recovery_key_status(&connection, &database.path, Some(recovery_key.clone())).unwrap();
        assert!(!status.confirmed);
        assert_eq!(status.recovery_key, Some(recovery_key));

        confirm_recovery_key_in_database(&connection).unwrap();

        let status =
            recovery_key_status(&connection, &database.path, Some("hidden".into())).unwrap();
        assert!(status.confirmed);
        assert_eq!(status.recovery_key, None);
    }

    #[test]
    fn missing_key_for_existing_database_uses_clear_error() {
        assert_eq!(
            missing_recovery_key_error(),
            "The encrypted Balance database exists, but its recovery key is not in this keychain."
        );
    }

    #[test]
    fn database_path_uses_human_readable_application_support_folder() {
        assert_eq!(
            app_database_path_from_data_dir(Path::new(
                "/Users/example/Library/Application Support"
            )),
            PathBuf::from("/Users/example/Library/Application Support/Balance/balance.sqlite3")
        );
    }

    #[test]
    fn stale_plan_tree_moves_are_noops_but_independent_creations_survive() {
        let database = TestDatabase::new("stale-sync-operations");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(&mut connection, &test_state("Stale sync operations")).unwrap();
        let before = read_app_state_from_database(&connection).unwrap();

        let stale_item = json!({
            "id": "stale_new_item",
            "text": "Stale",
            "html": "Stale",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": []
        });
        let operations = [
            json!({
                "type": "outdent_plan_items",
                "payload": { "planId": "plan_today", "itemIds": ["missing_item"] }
            }),
            json!({
                "type": "move_plan_item",
                "payload": {
                    "sourceId": "missing_item",
                    "targetId": "plan_item_wake",
                    "placement": "after"
                }
            }),
            json!({
                "type": "paste_plan_items",
                "payload": {
                    "planId": "plan_today",
                    "targetId": "missing_item",
                    "placement": "after",
                    "items": [stale_item]
                }
            }),
            json!({
                "type": "history_undo",
                "payload": {
                    "operation": {
                        "type": "batch",
                        "payload": {
                            "operations": [{
                                "type": "insert_plan_item_at",
                                "payload": {
                                    "planId": "plan_today",
                                    "parentId": "missing_parent",
                                    "position": 0,
                                    "item": stale_item
                                }
                            }, {
                                "type": "move_plan_item_to_position",
                                "payload": {
                                    "itemId": "missing_item",
                                    "planId": "plan_today",
                                    "parentId": null,
                                    "position": 0
                                }
                            }]
                        }
                    }
                }
            }),
        ];

        let tx = connection.transaction().unwrap();
        for operation in &operations {
            apply_operation(&tx, operation).unwrap();
        }
        tx.commit().unwrap();

        let mut after = read_app_state_from_database(&connection).unwrap().unwrap();
        let items = after["plans"][0]["items"].as_array_mut().unwrap();
        assert_eq!(
            items
                .iter()
                .filter(|item| item["id"] == "stale_new_item")
                .count(),
            1
        );
        items.retain(|item| item["id"] != "stale_new_item");
        assert_eq!(Some(after), before);
    }

    #[test]
    fn stale_template_tree_operations_are_noops_during_sync_replay() {
        let database = TestDatabase::new("stale-template-sync-operations");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        replace_app_state(
            &mut connection,
            &test_state("Stale template sync operations"),
        )
        .unwrap();
        let before = read_app_state_from_database(&connection).unwrap();

        let stale_item = json!({
            "id": "stale_template_item",
            "startMinutes": null,
            "endMinutes": null,
            "options": [{
                "id": "stale_template_option",
                "text": "Stale",
                "html": "Stale",
                "probability": 1.0
            }],
            "children": []
        });
        let operations = [
            json!({
                "type": "outdent_template_items",
                "payload": {
                    "templateId": "template_default",
                    "itemIds": ["missing_template_item"]
                }
            }),
            json!({
                "type": "move_template_item",
                "payload": {
                    "sourceId": "missing_template_item",
                    "targetId": "template_item_wake",
                    "placement": "after"
                }
            }),
            json!({
                "type": "paste_template_items",
                "payload": {
                    "templateId": "template_default",
                    "targetId": "missing_template_item",
                    "placement": "after",
                    "items": [stale_item]
                }
            }),
            json!({
                "type": "history_undo",
                "payload": {
                    "operation": {
                        "type": "batch",
                        "payload": {
                            "operations": [{
                                "type": "insert_template_item_at",
                                "payload": {
                                    "templateId": "template_default",
                                    "parentId": "missing_template_parent",
                                    "position": 0,
                                    "item": stale_item
                                }
                            }, {
                                "type": "insert_template_option_at",
                                "payload": {
                                    "itemId": "missing_template_item",
                                    "position": 0,
                                    "option": stale_item["options"][0]
                                }
                            }, {
                                "type": "move_template_item_to_position",
                                "payload": {
                                    "itemId": "missing_template_item",
                                    "templateId": "template_default",
                                    "parentId": null,
                                    "position": 0
                                }
                            }]
                        }
                    }
                }
            }),
        ];

        let tx = connection.transaction().unwrap();
        for operation in &operations {
            apply_operation(&tx, operation).unwrap();
        }
        tx.commit().unwrap();

        assert_eq!(read_app_state_from_database(&connection).unwrap(), before);
    }

    fn history_entry_count(connection: &Connection) -> i64 {
        connection
            .query_row("select count(*) from history_entries", [], |row| row.get(0))
            .unwrap()
    }

    fn top_plan_item_ids(state: &Value) -> Vec<String> {
        state["plans"][0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_string())
            .collect()
    }

    fn plan_by_id<'a>(state: &'a Value, plan_id: &str) -> &'a Value {
        state["plans"]
            .as_array()
            .unwrap()
            .iter()
            .find(|plan| plan["id"] == plan_id)
            .unwrap_or_else(|| panic!("plan {plan_id} should exist"))
    }

    fn plan_item_ids_for_plan(state: &Value, plan_id: &str) -> Vec<String> {
        plan_by_id(state, plan_id)["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_string())
            .collect()
    }

    fn top_template_item_ids(state: &Value) -> Vec<String> {
        state["templates"][0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_string())
            .collect()
    }

    fn test_template_item(id: &str, text: &str) -> Value {
        json!({
            "id": id,
            "startMinutes": null,
            "endMinutes": null,
            "options": [{
                "id": format!("option_{id}"),
                "text": text,
                "html": text,
                "probability": 100
            }],
            "children": []
        })
    }

    struct TestDatabase {
        path: PathBuf,
    }

    impl TestDatabase {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "balance-{name}-{}-{}.sqlite3",
                std::process::id(),
                generate_recovery_key().replace('-', "")
            ));

            let _ = fs::remove_file(&path);
            Self { path }
        }
    }

    impl Drop for TestDatabase {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }

    #[test]
    fn bulk_plan_reader_matches_recursive_tree_loading() {
        let database = TestDatabase::new("bulk-plan-reader");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Bulk plan reader");
        state["plans"] = json!([
            {
                "id": "plan_today",
                "date": "2026-05-21",
                "title": "Today",
                "dailyReminder": "",
                "generatedFromTemplateId": null,
                "createdAt": "2026-05-21T00:00:00Z",
                "items": [
                    {
                        "id": "today_root_a",
                        "text": "Root A",
                        "html": "Root A",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": [
                            {
                                "id": "today_child_a",
                                "text": "Child A",
                                "html": "Child A",
                                "done": true,
                                "startMinutes": 540,
                                "endMinutes": 600,
                                "children": [{
                                    "id": "today_grandchild",
                                    "text": "Grandchild",
                                    "html": "<strong>Grandchild</strong>",
                                    "done": false,
                                    "startMinutes": null,
                                    "endMinutes": null,
                                    "children": []
                                }]
                            },
                            {
                                "id": "today_child_b",
                                "text": "Child B",
                                "html": "Child B",
                                "done": false,
                                "startMinutes": null,
                                "endMinutes": null,
                                "children": []
                            }
                        ]
                    },
                    {
                        "id": "today_root_b",
                        "text": "Root B",
                        "html": "Root B",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                ]
            },
            {
                "id": "plan_yesterday",
                "date": "2026-05-20",
                "title": "Yesterday",
                "dailyReminder": "",
                "generatedFromTemplateId": null,
                "createdAt": "2026-05-20T00:00:00Z",
                "items": [{
                    "id": "yesterday_root",
                    "text": "Yesterday root",
                    "html": "Yesterday root",
                    "done": true,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }]
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        // These references satisfy SQLite's foreign keys but are corrupt at the
        // domain level. Match the recursive reader: do not cross plan boundaries
        // and do not make parent cycles reachable from a plan root.
        connection
            .execute(
                "insert into plan_items (
                    id, plan_id, parent_id, position, text, html, done, start_minutes, end_minutes
                 ) values (?1, ?2, ?3, 0, ?4, ?4, 0, null, null)",
                params![
                    "cross_plan_item",
                    "plan_yesterday",
                    "today_root_a",
                    "Cross-plan item"
                ],
            )
            .unwrap();
        connection
            .execute(
                "insert into plan_items (
                    id, plan_id, parent_id, position, text, html, done, start_minutes, end_minutes
                 ) values ('cycle_a', 'plan_yesterday', null, 1, 'Cycle A', 'Cycle A', 0, null, null)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "insert into plan_items (
                    id, plan_id, parent_id, position, text, html, done, start_minutes, end_minutes
                 ) values ('cycle_b', 'plan_yesterday', 'cycle_a', 0, 'Cycle B', 'Cycle B', 0, null, null)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "update plan_items set parent_id = 'cycle_b' where id = 'cycle_a'",
                [],
            )
            .unwrap();

        let expected_today = read_plan_items(&connection, "plan_today", None).unwrap();
        let expected_yesterday = read_plan_items(&connection, "plan_yesterday", None).unwrap();
        let loaded = read_plans(&connection).unwrap();
        let today = loaded
            .iter()
            .find(|plan| plan["id"] == "plan_today")
            .unwrap();
        let yesterday = loaded
            .iter()
            .find(|plan| plan["id"] == "plan_yesterday")
            .unwrap();

        assert_eq!(today["items"], json!(expected_today));
        assert_eq!(yesterday["items"], json!(expected_yesterday));
        assert_eq!(today["items"][0]["children"][0]["id"], "today_child_a");
        assert_eq!(today["items"][0]["children"][1]["id"], "today_child_b");
        let loaded_json = Value::Array(loaded).to_string();
        assert!(!loaded_json.contains("cross_plan_item"));
        assert!(!loaded_json.contains("cycle_a"));
        assert!(!loaded_json.contains("cycle_b"));
    }

    /// A test database that owns its whole directory, for tests that need to
    /// manipulate the sibling `backups/` path without affecting other tests.
    struct TestDatabaseAt {
        path: PathBuf,
        directory: PathBuf,
    }

    impl TestDatabaseAt {
        fn new(name: &str) -> Self {
            let directory = std::env::temp_dir().join(format!(
                "balance-{name}-{}-{}",
                std::process::id(),
                generate_recovery_key().replace('-', "")
            ));
            fs::create_dir_all(&directory).unwrap();
            Self {
                path: directory.join("balance.sqlite3"),
                directory,
            }
        }
    }

    impl Drop for TestDatabaseAt {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }

    /// Opt-in CI profile for the two new persistence paths. It uses a generated
    /// encrypted database and test-only key; it never opens an installed Balance
    /// database. Repeated day-theme observations are separately covered in the
    /// browser profile because they must become zero writes before reaching Rust.
    #[test]
    #[ignore = "performance profile; run explicitly with --ignored --nocapture"]
    fn theme_state_performance_profile() {
        run_theme_state_performance_profile(false);
    }

    // The CI wrapper must retain real encrypted-fixture timings and cargo's
    // failure status when an assertion fails. Never run in the normal suite.
    #[test]
    #[ignore = "intentional failure probe; invoked and checked by theme-performance CI"]
    fn theme_state_performance_failure_diagnostics() {
        run_theme_state_performance_profile(true);
    }

    fn run_theme_state_performance_profile(force_failure: bool) {
        // p95 of 60 tolerates three runner-stall samples; 30 failed on two.
        const SAMPLE_COUNT: usize = 60;
        const HISTORICAL_DAY_COUNT: usize = 3_264;
        let database = TestDatabase::new("theme-state-performance");
        let recovery_key = generate_recovery_key();
        {
            let mut state = test_state("Synthetic theme profile");
            let mut preferences = default_replicated_preferences();
            let preference_object = preferences.as_object_mut().unwrap();
            for index in 0..HISTORICAL_DAY_COUNT {
                let year = 2_000 + index / 336;
                let month = index / 28 % 12 + 1;
                let day = index % 28 + 1;
                preference_object.insert(
                    format!("{DAY_THEME_PREFERENCE_PREFIX}{year:04}-{month:02}-{day:02}"),
                    json!(if index % 2 == 0 { "graphite" } else { "pink" }),
                );
            }
            state["preferences"] = preferences;
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &state).unwrap();
        }

        let appearance = json!({
            "version": 1,
            "themeId": "graphite",
            "randomThemeStartDate": "",
            "doneTintColor": "",
            "checkboxColor": ""
        });
        let mut appearance_open_ms = Vec::with_capacity(SAMPLE_COUNT);
        let mut appearance_write_ms = Vec::with_capacity(SAMPLE_COUNT);
        for _ in 0..SAMPLE_COUNT {
            let open_started = std::time::Instant::now();
            let connection = open_database_at(&database.path, &recovery_key).unwrap();
            appearance_open_ms.push(open_started.elapsed().as_secs_f64() * 1_000.0);
            let write_started = std::time::Instant::now();
            let validated = validate_device_appearance(&appearance).unwrap();
            set_metadata(&connection, DEVICE_APPEARANCE, &validated.to_string()).unwrap();
            appearance_write_ms.push(write_started.elapsed().as_secs_f64() * 1_000.0);
        }

        let mut day_theme_open_ms = Vec::with_capacity(SAMPLE_COUNT);
        let mut day_theme_persist_ms = Vec::with_capacity(SAMPLE_COUNT);
        let mut day_theme_samples = Vec::with_capacity(SAMPLE_COUNT);
        let mut operation_bytes = 0;
        for index in 0..SAMPLE_COUNT {
            let sequence = index + 2;
            let date = format!("2026-09-{:02}", index + 1);
            let operation = json!({
                "id": format!("op_device_test_{sequence}"),
                "deviceId": "device_test",
                "sequence": sequence,
                "type": "patch_preferences",
                "timestamp": format!("2026-09-{:02}T12:00:00Z", index + 1),
                "payload": {
                    "patch": { (format!("{DAY_THEME_PREFERENCE_PREFIX}{date}")): "graphite" }
                }
            });
            operation_bytes = operation.to_string().len();
            let open_started = std::time::Instant::now();
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            day_theme_open_ms.push(open_started.elapsed().as_secs_f64() * 1_000.0);
            let persist_started = std::time::Instant::now();
            let (result, phases) = theme_performance::capture(|| {
                persist_operation_to_database(&mut connection, &operation)
            });
            let persist_ms = persist_started.elapsed().as_secs_f64() * 1_000.0;
            result.unwrap();
            day_theme_persist_ms.push(persist_ms);
            // Phases cover named sections; setup and instrumentation overhead
            // remain included in the complete persistOperationMs measurement.
            day_theme_samples.push(json!({
                "sample": index + 1,
                "openMs": day_theme_open_ms[index],
                "persistOperationMs": persist_ms,
                "phases": phases,
            }));
        }

        let stats = |samples: &[f64]| {
            let mut sorted = samples.to_vec();
            sorted.sort_by(f64::total_cmp);
            let percentile = |fraction: f64| {
                let index = ((sorted.len() - 1) as f64 * fraction).ceil() as usize;
                sorted[index]
            };
            json!({
                "medianMs": percentile(0.50),
                "p95Ms": percentile(0.95),
                "maxMs": sorted[sorted.len() - 1],
            })
        };
        let profile = json!({
            "samples": SAMPLE_COUNT,
            "historicalDayThemes": HISTORICAL_DAY_COUNT,
            "deviceAppearance": {
                "open": stats(&appearance_open_ms),
                "encryptedMetadataWrite": stats(&appearance_write_ms),
                "openSamplesMs": appearance_open_ms,
                "encryptedMetadataWriteSamplesMs": appearance_write_ms,
                "debounceMs": 250,
                "networkOperations": 0,
            },
            "dayTheme": {
                "open": stats(&day_theme_open_ms),
                "persistOperation": stats(&day_theme_persist_ms),
                "sampleTimings": day_theme_samples,
                "operationBytes": operation_bytes,
                "localPersistDebounceMs": 500,
                "networkDebounceMs": 2_000,
            }
        });
        // Emit before every gate so failed runs retain the measurements too.
        eprintln!("THEME_NATIVE_PERF {profile}");
        assert!(
            !force_failure,
            "intentional theme profile diagnostic failure"
        );
        assert!(
            profile["deviceAppearance"]["encryptedMetadataWrite"]["p95Ms"]
                .as_f64()
                .unwrap()
                < 25.0
        );
        assert!(
            profile["dayTheme"]["persistOperation"]["p95Ms"]
                .as_f64()
                .unwrap()
                < 50.0
        );
    }

    /// Opt-in profile for the complete native undo path. This deliberately uses a
    /// disk-backed encrypted database and a few thousand historical plan items so
    /// it measures the same open -> persist -> open -> undo -> full-state-read work
    /// performed by the Tauri commands, without touching the user's real database.
    ///
    /// Run with:
    ///   pnpm test:undo-performance
    #[test]
    #[ignore = "performance profile; run explicitly with --ignored --nocapture"]
    fn undo_performance_profile() {
        let plan_count = undo_performance_size("BALANCE_UNDO_PERF_PLANS", 180);
        let items_per_plan = undo_performance_size("BALANCE_UNDO_PERF_ITEMS_PER_PLAN", 25);
        let target_plan_index = plan_count - 1;
        let target_item_index = items_per_plan - 1;
        let original_target_text = format!("Plan {target_plan_index} item {target_item_index}");

        let database = TestDatabase::new("undo-performance");
        let recovery_key = generate_recovery_key();
        let state = undo_performance_state(plan_count, items_per_plan);

        let setup_started = std::time::Instant::now();
        {
            let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
            replace_app_state(&mut connection, &state).unwrap();
        }
        let setup_ms = setup_started.elapsed().as_secs_f64() * 1_000.0;

        let read_open_started = std::time::Instant::now();
        let read_connection = open_database_at(&database.path, &recovery_key).unwrap();
        let read_open_ms = read_open_started.elapsed().as_secs_f64() * 1_000.0;
        let read_started = std::time::Instant::now();
        let loaded = read_app_state_from_database(&read_connection)
            .unwrap()
            .unwrap();
        let read_ms = read_started.elapsed().as_secs_f64() * 1_000.0;
        let state_bytes = loaded.to_string().len();
        drop(read_connection);

        let plan_operation = json!({
            "id": "op_device_perf_2",
            "deviceId": "device_perf",
            "sequence": 2,
            "type": "patch_plan_item",
            "timestamp": "2026-07-30T12:00:00Z",
            "payload": {
                "planId": format!("plan_{target_plan_index}"),
                "itemId": format!("plan_{target_plan_index}_item_{target_item_index}"),
                "patch": {
                    "text": "Linked task",
                    "html": "<a href=\"https://example.com\" target=\"_blank\" rel=\"noreferrer\">Linked task</a>"
                }
            }
        });
        let plan_profile =
            profile_native_undo(&database.path, &recovery_key, &plan_operation, |undone| {
                assert_eq!(
                    undone["plans"][0]["items"][target_item_index]["text"],
                    original_target_text
                );
            });
        let mut plan_snapshot_operation = plan_operation.clone();
        plan_snapshot_operation["id"] = json!("op_device_perf_4");
        plan_snapshot_operation["sequence"] = json!(4);
        let plan_snapshot_profile = profile_native_snapshot_undo(
            &database.path,
            &recovery_key,
            &plan_snapshot_operation,
            |undone| {
                assert_eq!(
                    undone["plans"][0]["items"][target_item_index]["text"],
                    original_target_text
                );
            },
        );

        let database_bytes = fs::metadata(&database.path).unwrap().len();
        eprintln!(
            "UNDO_PERF backend {}",
            json!({
                "plans": plan_count,
                "items": plan_count * items_per_plan,
                "stateBytes": state_bytes,
                "databaseBytes": database_bytes,
                "setupMs": setup_ms,
                "baselineOpenMs": read_open_ms,
                "baselineFullStateReadMs": read_ms,
                "planText": plan_profile,
                "planTextSnapshot": plan_snapshot_profile,
            })
        );
    }

    #[test]
    #[ignore = "synthetic paste profile; run explicitly with --ignored --nocapture"]
    fn paste_undo_performance_profile() {
        let database = TestDatabase::new("paste-undo-performance");
        let key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &key).unwrap();
        let plans = undo_performance_size("BALANCE_UNDO_PERF_PLANS", 1500);
        let items = undo_performance_size("BALANCE_UNDO_PERF_ITEMS_PER_PLAN", 60);
        let mut state = undo_performance_state(plans, items);
        let date = chrono::Local::now().format("%Y-%m-%d").to_string();
        state["plans"][plans - 1]["date"] = json!(date);
        state["activePlanDate"] = json!(date);
        replace_app_state(&mut connection, &state).unwrap();
        let plan_id = format!("plan_{}", plans - 1);
        let before = read_plans(&connection).unwrap();
        let mut profiles = Vec::new();
        // Compare the old schema with the upgraded schema in the same encrypted
        // fixture and binary. No installed database or widget/keychain access.
        connection
            .execute_batch("drop index idx_plan_items_parent_id")
            .unwrap();
        for indexed in [false, true] {
            if indexed {
                drop(connection);
                let started = std::time::Instant::now();
                connection = open_database_at(&database.path, &key).unwrap();
                eprintln!(
                    "PASTE_UNDO_PERF indexUpgradeOpenMs={}",
                    started.elapsed().as_secs_f64() * 1000.0
                );
                assert_eq!(read_plans(&connection).unwrap(), before);
            }
            for (placement, child_count) in [("after", 0), ("replace", 0), ("replace", 10)] {
                let item = |id: String| {
                    json!({"id": id, "text": "Synthetic pasted task",
                    "html": "<b>Synthetic pasted task</b>", "done": false,
                    "startMinutes": 600, "endMinutes": 630, "children": []})
                };
                let mut pasted = item("pasted".into());
                pasted["children"] = json!((0..child_count)
                    .map(|i| item(format!("pasted_child_{i}")))
                    .collect::<Vec<_>>());
                let sequence = metadata_value(&connection, "local_sequence")
                    .unwrap()
                    .unwrap()
                    .parse::<i64>()
                    .unwrap()
                    + 1;
                let operation_id = format!("op_device_perf_{sequence}");
                let operation = json!({
                    "id": operation_id, "deviceId": "device_perf", "sequence": sequence,
                    "type": "paste_plan_items", "timestamp": current_timestamp(),
                    "payload": {"planId": plan_id, "targetId": format!("{plan_id}_item_0"),
                        "placement": placement, "items": [pasted]}
                });
                persist_operation_to_database(&mut connection, &operation).unwrap();
                let after = read_plans(&connection).unwrap();
                let mut samples = Vec::new();
                for _ in 0..5 {
                    let started = std::time::Instant::now();
                    let undone = undo_last_operation_for_ui(&mut connection, Some(&operation_id))
                        .unwrap()
                        .unwrap();
                    let undo_ms = started.elapsed().as_secs_f64() * 1000.0;
                    assert!(undone["state"].is_null());
                    assert_eq!(read_plans(&connection).unwrap(), before);
                    let started = std::time::Instant::now();
                    let redone = redo_last_operation_for_ui(&mut connection, Some(&operation_id))
                        .unwrap()
                        .unwrap();
                    let redo_ms = started.elapsed().as_secs_f64() * 1000.0;
                    assert!(redone["state"].is_null());
                    assert_eq!(read_plans(&connection).unwrap(), after);
                    samples.push(json!({"undoMs": undo_ms, "redoMs": redo_ms}));
                }
                undo_last_operation_for_ui(&mut connection, Some(&operation_id))
                    .unwrap()
                    .unwrap();
                profiles.push(json!({"indexed": indexed, "placement": placement, "children": child_count, "samples": samples}));
            }
        }
        eprintln!(
            "PASTE_UNDO_PERF {}",
            json!({"plans": plans, "items": plans * items, "profiles": profiles})
        );
    }

    #[test]
    fn existing_database_gains_redo_index_without_changing_history() {
        let database = TestDatabase::new("redo-index-upgrade");
        let key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &key).unwrap();
        replace_app_state(&mut connection, &test_state("Synthetic redo index")).unwrap();
        for (id, sequence, updated, undone, kind) in [
            ("applied", 50, 900, 0, "patch_plan_item"),
            ("older", 10, 100, 1, "patch_plan_item"),
            ("a", 20, 200, 1, "patch_plan_item"),
            ("b", 20, 200, 1, "patch_plan_item"),
            ("navigation", 30, 300, 1, "set_active_plan_date"),
        ] {
            let operation = json!({"type": kind, "payload": {}}).to_string();
            connection.execute("insert into history_entries
                (id, operation_id, device_id, sequence, undo_operation_json, redo_operation_json, undone, created_at_ms, updated_at_ms)
                values (?1, ?1, 'device_test', ?2, ?3, ?3, ?4, 0, ?5)",
                params![id, sequence, operation, undone, updated]).unwrap();
        }
        connection
            .execute_batch("drop index idx_history_entries_redo")
            .unwrap();
        let before = read_app_state_from_database(&connection).unwrap();
        let history_before = list_history_entries(&connection);
        assert_eq!(
            latest_redoable_history_entry(&connection)
                .unwrap()
                .unwrap()
                .id,
            "b"
        );
        drop(connection);
        let connection = open_database_at(&database.path, &key).unwrap();
        assert_eq!(read_app_state_from_database(&connection).unwrap(), before);
        assert_eq!(list_history_entries(&connection), history_before);
        assert_eq!(
            latest_redoable_history_entry(&connection)
                .unwrap()
                .unwrap()
                .id,
            "b"
        );
        connection
            .execute("update history_entries set undone = 0 where id = 'b'", [])
            .unwrap();
        assert_eq!(
            latest_redoable_history_entry(&connection)
                .unwrap()
                .unwrap()
                .id,
            "a"
        );
        connection
            .execute(
                "update history_entries set undone = 0 where id in ('a', 'older')",
                [],
            )
            .unwrap();
        assert!(latest_redoable_history_entry(&connection)
            .unwrap()
            .is_none());
        let mut statement = connection.prepare("explain query plan
            select id, operation_id, undo_operation_json, redo_operation_json from history_entries
            where undone != 0 and json_extract(redo_operation_json, '$.type') != 'set_active_plan_date'
            order by updated_at_ms desc, sequence desc, id desc limit 1").unwrap();
        let details = statement
            .query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .join(" ");
        assert!(details.contains("idx_history_entries_redo"), "{details}");
        assert!(!details.contains("TEMP B-TREE"), "{details}");

        fn list_history_entries(connection: &Connection) -> Vec<String> {
            let mut statement = connection
                .prepare(
                    "select json_array(id, operation_id, sequence,
                undo_operation_json, redo_operation_json, undone, created_at_ms, updated_at_ms)
                from history_entries order by id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            rows
        }
    }

    #[test]
    fn existing_database_gains_parent_lookup_index_without_changing_tasks() {
        let database = TestDatabase::new("parent-index-upgrade");
        let key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &key).unwrap();
        replace_app_state(&mut connection, &test_state("Synthetic index upgrade")).unwrap();
        connection
            .execute_batch("drop index idx_plan_items_parent_id")
            .unwrap();
        let before = read_app_state_from_database(&connection).unwrap();
        drop(connection);
        let connection = open_database_at(&database.path, &key).unwrap();
        assert_eq!(read_app_state_from_database(&connection).unwrap(), before);
        let mut statement = connection
            .prepare("explain query plan select id from plan_items where parent_id = ?1")
            .unwrap();
        let details = statement
            .query_map(["plan_item_wake"], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .join(" ");
        assert!(
            details.contains("SEARCH") && details.contains("idx_plan_items_parent_id"),
            "{details}"
        );
    }

    fn undo_performance_size(variable: &str, default: usize) -> usize {
        std::env::var(variable)
            .ok()
            .and_then(|value| value.parse().ok())
            .filter(|value| *value > 0)
            .unwrap_or(default)
    }

    fn profile_native_undo(
        database_path: &Path,
        recovery_key: &str,
        operation: &Value,
        assert_undone: impl FnOnce(&Value),
    ) -> Value {
        let persist_open_started = std::time::Instant::now();
        let mut persist_connection = open_database_at(database_path, recovery_key).unwrap();
        let persist_open_ms = persist_open_started.elapsed().as_secs_f64() * 1_000.0;
        let persist_started = std::time::Instant::now();
        persist_operation_to_database(&mut persist_connection, operation).unwrap();
        let persist_ms = persist_started.elapsed().as_secs_f64() * 1_000.0;
        drop(persist_connection);

        let undo_open_started = std::time::Instant::now();
        let mut undo_connection = open_database_at(database_path, recovery_key).unwrap();
        let undo_open_ms = undo_open_started.elapsed().as_secs_f64() * 1_000.0;
        let undo_started = std::time::Instant::now();
        let undone = undo_last_operation_in_database(&mut undo_connection)
            .unwrap()
            .unwrap();
        let undo_ms = undo_started.elapsed().as_secs_f64() * 1_000.0;
        assert_undone(&undone);

        json!({
            "persistOpenMs": persist_open_ms,
            "persistMs": persist_ms,
            "undoOpenMs": undo_open_ms,
            "undoAndFullStateReadMs": undo_ms,
        })
    }

    fn profile_native_snapshot_undo(
        database_path: &Path,
        recovery_key: &str,
        operation: &Value,
        assert_undone: impl FnOnce(&Value),
    ) -> Value {
        let persist_open_started = std::time::Instant::now();
        let mut persist_connection = open_database_at(database_path, recovery_key).unwrap();
        let persist_open_ms = persist_open_started.elapsed().as_secs_f64() * 1_000.0;
        let persist_started = std::time::Instant::now();
        persist_operation_to_database(&mut persist_connection, operation).unwrap();
        let persist_ms = persist_started.elapsed().as_secs_f64() * 1_000.0;
        drop(persist_connection);

        let undo_open_started = std::time::Instant::now();
        let mut undo_connection = open_database_at(database_path, recovery_key).unwrap();
        let undo_open_ms = undo_open_started.elapsed().as_secs_f64() * 1_000.0;
        let undo_started = std::time::Instant::now();
        let result = undo_last_operation_for_ui(&mut undo_connection, operation["id"].as_str())
            .unwrap()
            .unwrap();
        let undo_ms = undo_started.elapsed().as_secs_f64() * 1_000.0;
        assert!(result["state"].is_null());
        assert_eq!(result["operationId"], operation["id"]);
        let result_bytes = result.to_string().len();

        // The response deliberately omits the full workspace, but the encrypted
        // database remains authoritative. Verify the complete materialized state
        // after timing so a fast response cannot hide an incorrect undo.
        let undone = read_app_state_from_database(&undo_connection)
            .unwrap()
            .unwrap();
        assert_undone(&undone);

        json!({
            "persistOpenMs": persist_open_ms,
            "persistMs": persist_ms,
            "undoOpenMs": undo_open_ms,
            "undoSnapshotResponseMs": undo_ms,
            "responseBytes": result_bytes,
        })
    }

    fn undo_performance_state(plan_count: usize, items_per_plan: usize) -> Value {
        let plans = (0..plan_count)
            .map(|plan_index| {
                let date = undo_performance_date(plan_index);
                let items = (0..items_per_plan)
                    .map(|item_index| {
                        let text = format!("Plan {plan_index} item {item_index}");
                        json!({
                            "id": format!("plan_{plan_index}_item_{item_index}"),
                            "text": text,
                            "html": text,
                            "done": item_index % 3 == 0,
                            "startMinutes": null,
                            "endMinutes": null,
                            "children": []
                        })
                    })
                    .collect::<Vec<_>>();
                json!({
                    "id": format!("plan_{plan_index}"),
                    "date": date,
                    "title": format!("Plan {plan_index}"),
                    "dailyReminder": "",
                    "generatedFromTemplateId": null,
                    "createdAt": "2026-01-01T00:00:00Z",
                    "items": items
                })
            })
            .collect::<Vec<_>>();
        json!({
            "schemaVersion": 1,
            "deviceId": "device_perf",
            "localSequence": 1,
            "historyRevision": 0,
            "activePlanDate": "2026-06-12",
            "templates": [],
            "plans": plans,
            "listTemplates": [],
            "lists": [],
            "metrics": [],
            "metricEntries": [],
            "operations": []
        })
    }

    fn undo_performance_date(index: usize) -> String {
        const DAYS_PER_TEST_YEAR: usize = 12 * 28;
        let year = 2020 + index / DAYS_PER_TEST_YEAR;
        let day_of_year = index % DAYS_PER_TEST_YEAR;
        let month = day_of_year / 28 + 1;
        let day = day_of_year % 28 + 1;
        format!("{year}-{month:02}-{day:02}")
    }

    /// Reproduces the reported data loss: pasting onto an empty-titled parent that still
    /// has children sends `placement: "replace"`, which deletes the parent and cascade-deletes
    /// its children. Verifies the recovery panel can find and fully restore the subtree.
    #[test]
    fn recovery_entry_restores_paste_replaced_parent_with_children() {
        let database = TestDatabase::new("recovery-paste-replace");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();

        let mut state = test_state("Recovery test");
        // An empty-titled parent carrying important children.
        state["plans"][0]["items"] = json!([
            {
                "id": "plan_item_parent",
                "text": "",
                "html": "",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": [
                    {
                        "id": "plan_item_child_a",
                        "text": "Important child A",
                        "html": "Important child A",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    },
                    {
                        "id": "plan_item_child_b",
                        "text": "Important child B",
                        "html": "Important child B",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                ]
            }
        ]);
        replace_app_state(&mut connection, &state).unwrap();

        // The buggy paste: replace the empty-titled parent with a pasted item.
        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "paste_plan_items",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "targetId": "plan_item_parent",
                    "placement": "replace",
                    "items": [
                        {
                            "id": "plan_item_pasted",
                            "text": "Pasted task",
                            "html": "Pasted task",
                            "done": false,
                            "startMinutes": null,
                            "endMinutes": null,
                            "children": []
                        }
                    ]
                }
            }),
        )
        .unwrap();

        // The parent and both children are gone; only the pasted item remains.
        let after_paste = read_app_state_from_database(&connection).unwrap().unwrap();
        assert_eq!(top_plan_item_ids(&after_paste), ["plan_item_pasted"]);

        // The recovery list surfaces the undo snapshot with the full subtree (3 items).
        let listed = list_recovery_entries_from_database(&connection).unwrap();
        let entries = listed["entries"].as_array().unwrap();
        let entry = entries
            .iter()
            .find(|entry| entry["operationType"] == "paste_plan_items")
            .expect("paste entry should be recoverable");
        assert_eq!(entry["restoredItemCount"], 3);
        assert_eq!(entry["preview"], "Important child A");
        let history_id = entry["historyId"].as_str().unwrap().to_string();

        let search =
            search_recovery_history_from_database(&connection, "important child b", 50).unwrap();
        let matches = search["entries"].as_array().unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0]["historyId"], history_id);
        assert_eq!(matches[0]["preview"], "Important child B");
        assert!(
            search_recovery_history_from_database(&connection, "plan_item_child_b", 50).unwrap()
                ["entries"]
                .as_array()
                .unwrap()
                .is_empty()
        );

        // Restoring reverses the paste: parent and children come back, pasted item removed.
        let restored = restore_recovery_entry_in_database(&mut connection, &history_id)
            .unwrap()
            .unwrap();
        assert_eq!(top_plan_item_ids(&restored), ["plan_item_parent"]);
        let children = restored["plans"][0]["items"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(children.len(), 2);
        assert_eq!(children[0]["text"], "Important child A");
        assert_eq!(children[1]["text"], "Important child B");
    }

    #[test]
    fn recovery_history_search_finds_earlier_task_text() {
        let database = TestDatabase::new("recovery-search-earlier-text");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("History search");
        state["plans"][0]["items"][0]["text"] = json!("Original cobalt wording");
        state["plans"][0]["items"][0]["html"] = json!("Original cobalt wording");
        replace_app_state(&mut connection, &state).unwrap();

        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "op_device_test_2",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "patch_plan_item",
                "timestamp": "2026-05-21T00:01:00Z",
                "payload": {
                    "planId": "plan_today",
                    "itemId": "plan_item_wake",
                    "patch": {
                        "text": "Updated wording",
                        "html": "Updated wording"
                    }
                }
            }),
        )
        .unwrap();

        let search =
            search_recovery_history_from_database(&connection, "cobalt wording", 50).unwrap();
        let matches = search["entries"].as_array().unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0]["operationType"], "patch_plan_item");
        assert_eq!(matches[0]["preview"], "Original cobalt wording");

        let listed = list_recovery_entries_from_database(&connection).unwrap();
        assert_eq!(listed["entries"][0]["preview"], "Original cobalt wording");
    }

    #[test]
    fn anonymous_history_recovers_cut_paste_and_restore_after_checkpoint() {
        let database = TestDatabase::new("anonymous-history-after-checkpoint");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Synthetic today");
        state["plans"].as_array_mut().unwrap().push(json!({
            "id": "plan_yesterday",
            "date": "2026-05-20",
            "title": "Synthetic yesterday",
            "dailyReminder": "",
            "generatedFromTemplateId": null,
            "createdAt": "2026-05-20T00:00:00Z",
            "items": [{
                "id": "original_moved_task",
                "text": "Synthetic private moved text",
                "html": "Synthetic private moved text",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }]
        }));
        replace_app_state(&mut connection, &state).unwrap();

        let operation = |id: &str, sequence: i64, operation_type: &str, payload: Value| {
            json!({
                "id": id,
                "deviceId": "device_test",
                "sequence": sequence,
                "type": operation_type,
                "timestamp": format!("2026-05-21T00:00:0{sequence}Z"),
                "payload": payload,
            })
        };
        persist_operation_to_database(
            &mut connection,
            &operation(
                "cut-operation",
                2,
                "delete_plan_items",
                json!({
                    "planId": "plan_yesterday",
                    "itemIds": ["original_moved_task"],
                    "completedParentIds": []
                }),
            ),
        )
        .unwrap();
        persist_operation_to_database(
            &mut connection,
            &operation(
                "paste-operation",
                3,
                "paste_plan_items",
                json!({
                    "planId": "plan_today",
                    "targetId": "plan_item_wake",
                    "placement": "after",
                    "items": [{
                        "id": "pasted_moved_task",
                        "text": "Synthetic private moved text",
                        "html": "Synthetic private moved text",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }]
                }),
            ),
        )
        .unwrap();
        persist_operation_to_database(
            &mut connection,
            &operation(
                "restore-operation",
                4,
                "paste_plan_items",
                json!({
                    "planId": "plan_yesterday",
                    "targetId": null,
                    "placement": "after",
                    "items": [{
                        "id": "original_moved_task",
                        "text": "Synthetic private moved text",
                        "html": "Synthetic private moved text",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }]
                }),
            ),
        )
        .unwrap();

        sync::checkpoint_operation_log_preserving_history(&connection).unwrap();
        assert_eq!(sync::local_op_ids(&connection).unwrap().len(), 1);

        let key = sync::crypto::SyncKey::from_bytes([25; 32]);
        let current_state = read_app_state_from_database(&connection).unwrap().unwrap();
        let nearby_dates = ["2026-05-21", "2026-05-20"].map(String::from);
        let trace = sync::diagnostics::anonymous_sync_trace(
            &connection,
            &key,
            "test",
            "test-os",
            Some(current_state),
            None,
            &nearby_dates,
        )
        .unwrap();
        let entries = trace["retainedPlanHistory"]["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["type"], "delete_plan_items");
        assert_eq!(entries[1]["type"], "paste_plan_items");
        assert_eq!(entries[2]["type"], "paste_plan_items");

        let nearby = trace["nearbyPlanStructure"]["database"]["items"]
            .as_array()
            .unwrap();
        let today = nearby
            .iter()
            .find(|item| item["dayOffset"] == 0 && item["path"] == json!([1]))
            .unwrap();
        let yesterday = nearby.iter().find(|item| item["dayOffset"] == -1).unwrap();
        assert_ne!(today["itemId"], yesterday["itemId"]);
        assert_eq!(today["textToken"], yesterday["textToken"]);
        assert_eq!(
            entries[0]["redo"]["payload"]["itemIds"][0],
            yesterday["itemId"]
        );
        assert_eq!(
            entries[1]["redo"]["payload"]["items"][0]["id"],
            today["itemId"]
        );
        assert_eq!(
            entries[2]["redo"]["payload"]["items"][0]["id"],
            yesterday["itemId"]
        );
        let serialized = serde_json::to_string(&trace).unwrap();
        for private in [
            "Synthetic private moved text",
            "original_moved_task",
            "pasted_moved_task",
        ] {
            assert!(!serialized.contains(private), "trace leaked {private:?}");
        }
    }

    #[test]
    fn anonymous_sync_trace_preserves_structure_without_database_strings() {
        let database = TestDatabase::new("anonymous-sync-trace");
        let recovery_key = generate_recovery_key();
        let mut connection = open_database_at(&database.path, &recovery_key).unwrap();
        let mut state = test_state("Canary private plan title");
        state["plans"][0]["items"][0]["text"] = json!("Canary private task text");
        state["plans"][0]["items"][0]["html"] = json!("<b>Canary private task text</b>");
        replace_app_state(&mut connection, &state).unwrap();
        sync::enable_primary(&connection).unwrap();
        persist_operation_to_database(
            &mut connection,
            &json!({
                "id": "canary-operation-id",
                "deviceId": "device_test",
                "sequence": 2,
                "type": "add_plan_item",
                "timestamp": "2026-05-21T00:01:00.500Z",
                "payload": {
                    "planId": "plan_today",
                    "parentId": null,
                    "item": {
                        "id": "canary-private-item-id",
                        "text": "Canary second private task",
                        "html": "Canary second private task",
                        "done": false,
                        "startMinutes": 615,
                        "endMinutes": 645,
                        "children": []
                    },
                    "dynamic:2026-05-21": "Canary dynamic field value"
                }
            }),
        )
        .unwrap();
        sync::relay_client::ensure_relay_tables(&connection).unwrap();
        connection
            .execute(
                "UPDATE sync_relay_state SET epoch = ?1, cursor = 9, last_error = ?2 WHERE singleton = 1",
                params![
                    "canary-private-relay-epoch",
                    "Canary private relay error https://private.example/path"
                ],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO sync_relay_known_ops (op_id) VALUES (?1)",
                params!["canary-operation-id"],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO sync_relay_known_ops (op_id) VALUES (?1)",
                params!["canary-historical-known-operation-id"],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO sync_relay_outbox (batch_id, epoch, ciphertext, op_ids_json)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    "canary-private-batch",
                    "canary-private-relay-epoch",
                    vec![1_u8, 2, 3],
                    r#"["canary-operation-id","canary-historical-known-operation-id"]"#
                ],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO sync_relay_quarantine (blob_id, error, recorded_at_ms) VALUES (?1, ?2, ?3)",
                params!["canary-private-blob", "Canary private quarantine error", current_timestamp_ms()],
            )
            .unwrap();

        let key = sync::crypto::SyncKey::from_bytes([23; 32]);
        let state_before_trace = read_app_state_from_database(&connection).unwrap().unwrap();
        let operation_ids_before_trace = sync::local_op_ids(&connection).unwrap();
        let total_changes_before_trace = connection.total_changes();
        let schema_version_before_trace: i64 = connection
            .query_row("PRAGMA schema_version", [], |row| row.get(0))
            .unwrap();
        let mut frontend_state = state.clone();
        frontend_state["plans"][0]["items"][0]["text"] = json!("Canary frontend-only task text");
        frontend_state["activePlanDate"] = json!("2026-05-20");
        let nearby_dates = ["2026-05-21", "2026-05-20"].map(String::from);
        let rendered_plan = json!({
            "capturedAtMs": current_timestamp_ms() - 25,
            "mobileLayout": false,
            "documentVisible": true,
            "ignoredPrivateText": "Canary rendered private task text",
            "panes": [{
                "paneIndex": 0,
                "comparisonPane": false,
                "date": "2026-05-21",
                "rows": [{
                    "rowIndex": 0,
                    "itemId": "plan_item_wake",
                    "planId": "plan_today",
                    "depth": 0,
                    "checkboxCount": 1,
                    "checkboxChecked": true,
                    "checkboxDefaultChecked": false,
                    "checkedAttributePresent": false,
                    "checkboxIndeterminate": false,
                    "rowDoneClass": false,
                    "editorDoneClass": true,
                    "ignoredPrivateText": "Canary rendered row text"
                }]
            }]
        });
        let trace = sync::diagnostics::anonymous_sync_trace(
            &connection,
            &key,
            "test",
            "test-os",
            Some(frontend_state),
            Some(rendered_plan),
            &nearby_dates,
        )
        .unwrap();
        let serialized = serde_json::to_string_pretty(&trace).unwrap();

        for secret in [
            "Canary private plan title",
            "Canary private task text",
            "Canary second private task",
            "Canary dynamic field value",
            "2026-05-20",
            "2026-05-21",
            "device_test",
            "plan_today",
            "canary-operation-id",
            "canary-historical-known-operation-id",
            "canary-private-batch",
            "canary-private-relay-epoch",
            "private.example",
            "Canary private quarantine error",
            "Canary frontend-only task text",
            "Canary rendered private task text",
            "Canary rendered row text",
        ] {
            assert!(!serialized.contains(secret), "trace leaked {secret:?}");
        }
        assert_eq!(trace["privacy"]["rawUserDataStringsIncluded"], false);
        let add_operation = trace["operations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|operation| operation["type"] == "add_plan_item")
            .unwrap();
        assert!(add_operation["elapsedMs"].is_number());
        assert_eq!(add_operation["payload"]["item"]["startMinutes"], 615);
        assert!(add_operation["payload"]
            .as_object()
            .unwrap()
            .keys()
            .any(|key| key.starts_with("field_")));
        assert_eq!(trace["relay"]["cursor"], 9);
        assert_eq!(
            trace["relay"]["knownRecentOperationIds"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(trace["relay"].get("knownOperationIds").is_none());
        assert_eq!(trace["relay"]["outbox"].as_array().unwrap().len(), 1);
        assert_eq!(
            trace["relay"]["outbox"][0]["operationIds"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(trace["relay"]["outbox"][0]["containsOtherOperations"], true);
        assert_eq!(trace["relay"]["quarantine"].as_array().unwrap().len(), 1);
        assert_eq!(trace["frontend"]["matchesDatabase"], false);
        assert!(trace.get("materializedState").is_none());
        assert!(trace["frontend"].get("state").is_none());
        assert_eq!(trace["window"]["maximumOperations"], 300);
        assert_eq!(trace["window"]["truncated"], false);
        assert_eq!(
            trace["retainedPlanHistory"]["source"],
            "encrypted-undo-history"
        );
        assert_eq!(trace["retainedPlanHistory"]["scope"], "today-and-yesterday");
        assert_eq!(
            trace["retainedPlanHistory"]["survivesSyncCheckpoints"],
            true
        );
        assert_eq!(trace["retainedPlanHistory"]["includedEntries"], 1);
        assert_eq!(
            trace["retainedPlanHistory"]["entries"][0]["type"],
            "add_plan_item"
        );
        assert_eq!(
            trace["retainedPlanHistory"]["entries"][0]["redo"]["payload"]["item"]["text"],
            trace["nearbyPlanStructure"]["database"]["items"][1]["textToken"]
        );
        assert_eq!(trace["nearbyPlanStructure"]["comparisonComplete"], true);
        assert_eq!(trace["nearbyPlanStructure"]["matchesDatabase"], false);
        assert_eq!(trace["renderedPlan"]["available"], true);
        assert_eq!(trace["renderedPlan"]["includedItems"], 1);
        assert_eq!(trace["renderedPlan"]["panes"][0]["dayOffset"], 0);
        assert_eq!(
            trace["renderedPlan"]["summary"]["checkboxDatabaseDoneMismatches"],
            1
        );
        assert_eq!(
            trace["renderedPlan"]["summary"]["rowClassDatabaseDoneMismatches"],
            0
        );
        assert_eq!(trace["renderedPlan"]["summary"]["duplicateRenderedIds"], 0);
        assert_eq!(
            trace["renderedPlan"]["panes"][0]["rows"][0]["database"]["resolvedDone"],
            false
        );
        assert_eq!(
            trace["renderedPlan"]["panes"][0]["rows"][0]["checkboxMatchesDatabase"],
            false
        );
        assert_eq!(
            trace["renderedPlan"]["panes"][0]["rows"][0]["rowClassMatchesDatabase"],
            true
        );
        assert_eq!(
            trace["nearbyPlanStructure"]["database"]["activeDayOffset"],
            0
        );
        assert_eq!(
            trace["nearbyPlanStructure"]["frontend"]["activeDayOffset"],
            -1
        );
        assert_eq!(
            trace["nearbyPlanStructure"]["database"]["items"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            trace["nearbyPlanStructure"]["database"]["items"][0]["dayOffset"],
            0
        );
        assert_ne!(
            trace["nearbyPlanStructure"]["database"]["items"][0]["textToken"],
            trace["nearbyPlanStructure"]["frontend"]["items"][0]["textToken"]
        );
        assert!(trace["recentIdentifierPresence"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["databaseOccurrences"] == 1 && entry["frontendOccurrences"] == 1));
        assert_ne!(
            trace["frontend"]["stateToken"],
            trace["materializedStateToken"]
        );
        assert_eq!(
            read_app_state_from_database(&connection).unwrap().unwrap(),
            state_before_trace,
            "exporting diagnostics must not change materialized app data"
        );
        assert_eq!(
            sync::local_op_ids(&connection).unwrap(),
            operation_ids_before_trace,
            "exporting diagnostics must not change the operation log"
        );
        assert_eq!(
            connection.total_changes(),
            total_changes_before_trace,
            "exporting diagnostics must not write database rows"
        );
        assert_eq!(
            connection
                .query_row("PRAGMA schema_version", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            schema_version_before_trace,
            "exporting diagnostics must not alter the database schema"
        );

        let repeated = sync::diagnostics::anonymous_sync_trace(
            &connection,
            &key,
            "test",
            "test-os",
            None,
            None,
            &nearby_dates,
        )
        .unwrap();
        assert_eq!(trace["accountToken"], repeated["accountToken"]);
        assert_eq!(
            trace["materializedStateToken"],
            repeated["materializedStateToken"]
        );
        let other_key = sync::crypto::SyncKey::from_bytes([24; 32]);
        let other = sync::diagnostics::anonymous_sync_trace(
            &connection,
            &other_key,
            "test",
            "test-os",
            None,
            None,
            &nearby_dates,
        )
        .unwrap();
        assert_ne!(trace["accountToken"], other["accountToken"]);
        assert_ne!(trace["device"]["id"], other["device"]["id"]);
    }

    fn test_state(plan_title: &str) -> Value {
        json!({
            "schemaVersion": 1,
            "deviceId": "device_test",
            "localSequence": 1,
            "historyRevision": 0,
            "activePlanDate": "2026-05-21",
            "templates": [
                {
                    "id": "template_default",
                    "name": "Default day",
                    "createdAt": "2026-05-21T00:00:00Z",
                    "updatedAt": "2026-05-21T00:00:00Z",
                    "items": [
                        {
                            "id": "template_item_wake",
                            "options": [
                                {
                                    "id": "template_option_wake",
                                    "text": "Wake up",
                                    "html": "Wake up",
                                    "probability": 100
                                }
                            ],
                            "children": []
                        }
                    ]
                }
            ],
            "plans": [
                {
                    "id": "plan_today",
                    "date": "2026-05-21",
                    "title": plan_title,
                    "dailyReminder": "This shouldn't be aspirational",
                    "generatedFromTemplateId": "template_default",
                    "createdAt": "2026-05-21T00:00:00Z",
                    "items": [
                        {
                            "id": "plan_item_wake",
                            "text": "Wake up",
                            "html": "Wake up",
                            "done": false,
                            "startMinutes": null,
                            "endMinutes": null,
                            "children": []
                        }
                    ]
                }
            ],
            "operations": [
                {
                    "id": "op_device_test_1",
                    "deviceId": "device_test",
                    "sequence": 1,
                    "type": "generate_plan",
                    "timestamp": "2026-05-21T00:00:00Z",
                    "payload": {}
                }
            ]
        })
    }
}
