//! Enforcement never opens the planner database. Only rules and temporary grants live
//! here; the main window carries them across devices (src/lib/situate/sync.ts).
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use tauri::{Emitter, Manager};
static LOCK: Mutex<()> = Mutex::new(());
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static DIRECTORY: OnceLock<PathBuf> = OnceLock::new();
fn path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("situate/rules.json"))
}
fn read(path: &Path) -> Result<Option<Value>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > 2_000_000 {
        return Err("Invalid Situate rules file".into());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map(Some)
        .map_err(|e| e.to_string())
}
fn write(path: &Path, value: &Value) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing Situate directory")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    let temporary = parent.join(format!(".situate-{}.tmp", rand::random::<u64>()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(&serde_json::to_vec(value).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        fs::rename(&temporary, path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}
fn number(v: &Value) -> i64 {
    v.as_i64()
        .or_else(|| v.as_f64().map(|v| v as i64))
        .unwrap_or(0)
}
/// Apps whose blocked notifications forward no sign-in codes unless turned on.
/// Mirrors `NO_CODES_BY_DEFAULT` in src/lib/situate/core.ts.
const NO_CODES_BY_DEFAULT: [&str; 2] = ["com.discord", "org.thoughtcrime.securesms"];
fn public_target(target: &Value) -> Value {
    let codes = target["codes"].as_bool().unwrap_or_else(|| {
        !target["value"]
            .as_str()
            .is_some_and(|v| NO_CODES_BY_DEFAULT.contains(&v))
    });
    json!({"id":target["id"],"kind":target["kind"],"value":target["value"],"category":target["category"],"codes":codes})
}
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
/// How far ahead `changeAt` looks. Widgets show changes within the hour, so
/// they also need to know when one enters that hour.
const CHANGE_HORIZON_MS: i64 = 24 * 60 * 60_000;
/// How long after a block is due the desktop feed counts as stale. Balance rewrites
/// the feed within seconds, so integrations see staleness only when it isn't running.
const STALE_GRACE_MS: i64 = 10_000;
/// Modes that newer Balance versions removed. Older devices can still sync them.
const RETIRED_MODES: [&str; 2] = ["no-active-project", "high-friction-project"];
fn active_projects_override(doc: &Value, id: &str) -> Option<(i64, i64)> {
    let start = number(&doc["manual"][id]);
    (id == "active-projects" && start > 0).then(|| (start, start.saturating_add(60 * 60_000)))
}

pub(crate) fn status(doc: &Value, platform: &str, now: i64) -> Value {
    let mut current = evaluate(doc, platform, now);
    // `changeAt` is when each mode next turns on or off, as in the app's `nextChange`.
    let list = |key: &str| doc[key].as_array().cloned().unwrap_or_default();
    let (epochs, windows, grants) = (list("epochs"), list("windows"), list("grants"));
    let mut later: Vec<(i64, Value)> = Vec::new();
    for mode in current["modes"].as_array_mut().into_iter().flatten() {
        let id = mode["id"].clone();
        let mut times: Vec<i64> = epochs
            .iter()
            .flat_map(|e| [number(&e["at"]), number(&e["end"])])
            .chain(
                windows
                    .iter()
                    .filter(|w| w["mode"] == id)
                    .flat_map(|w| [number(&w["at"]), number(&w["end"])]),
            )
            .chain(
                grants
                    .iter()
                    .filter(|g| g["mode"] == id)
                    .map(|g| number(&g["until"])),
            )
            .chain(
                active_projects_override(doc, id.as_str().unwrap_or(""))
                    .into_iter()
                    .flat_map(|(at, end)| [at, end]),
            )
            .filter(|&t| t > now && t <= now + CHANGE_HORIZON_MS)
            .collect();
        times.sort_unstable();
        times.dedup();
        let change = times.into_iter().find(|&t| {
            let index = match later.iter().position(|(at, _)| *at == t) {
                Some(index) => index,
                None => {
                    later.push((t, evaluate(doc, platform, t)));
                    later.len() - 1
                }
            };
            let modes = later[index].1["modes"].as_array();
            modes
                .and_then(|ms| ms.iter().find(|m| m["id"] == id))
                .is_some_and(|m| m["active"] != mode["active"])
        });
        mode["changeAt"] = json!(change);
    }
    current
}
fn evaluate(doc: &Value, platform: &str, now: i64) -> Value {
    let epochs = doc["epochs"].as_array();
    let epoch = epochs.and_then(|es| {
        es.iter()
            .find(|e| number(&e["at"]) <= now && now < number(&e["end"]))
    });
    let at = epoch
        .map(|e| number(&e["at"]))
        .unwrap_or(number(&doc["generatedAt"]));
    let end = epoch.map(|e| number(&e["end"])).unwrap_or(now + 60_000);
    let grants = doc["grants"].as_array().cloned().unwrap_or_default();
    // On desktop, integrations block everything once refreshAt passes, so it covers
    // only times that can start a block, never heads-ups or reminders. On Android
    // it schedules a device wakeup, so it reports every real future rule boundary.
    let android = platform == "android";
    let mut refresh = if android && epoch.is_none() {
        epochs
            .into_iter()
            .flatten()
            .map(|e| number(&e["at"]))
            .filter(|&at| at > now)
            .min()
            .unwrap_or(MAX_SAFE_INTEGER)
    } else {
        end
    };
    let mut modes = Vec::new();
    let mut ai_blocked = false;
    let mut countdown = Value::Null;
    for mode in doc["modes"].as_array().into_iter().flatten() {
        if !mode["platforms"]
            .as_array()
            .is_some_and(|ps| ps.iter().any(|p| p == platform))
        {
            continue;
        }
        let id = mode["id"].as_str().unwrap_or("");
        if RETIRED_MODES.contains(&id) {
            continue;
        }
        // Reminder modes block nothing and can have an extra manual window.
        if mode["reminder"].is_object() {
            let mut active = false;
            if let Some((start, stop)) = active_projects_override(doc, id) {
                active = start <= now && now < stop;
                if android && stop > now {
                    refresh = refresh.min(if start > now { start } else { stop });
                }
            }
            for window in doc["windows"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|w| w["mode"] == id)
            {
                let (start, stop) = (number(&window["at"]), number(&window["end"]));
                active |= start <= now && now < stop;
                if android && stop > now {
                    refresh = refresh.min(if start > now { start } else { stop });
                }
            }
            modes.push(json!({"id":id,"name":mode["name"],"description":mode["description"],"color":mode["color"],"active":active,"reminder":true,"targets":[],"allTargets":[]}));
            continue;
        }
        let scheduled = mode["scheduled"] == true;
        let evening_only = scheduled && mode["eveningOnly"] == true;
        let night = epoch.is_some_and(|e| e["phase"] == "night");
        // An evening-only mode turned on by hand stays on only until the next morning.
        let manual = number(&doc["manual"][id]);
        let manual = if evening_only && manual < at {
            0
        } else {
            manual
        };
        let activation = if scheduled && (night || !evening_only) {
            at
        } else {
            0
        }
        .max(manual);
        let enabled = activation > 0;
        let target_of = |g: &Value| g["target"].as_str().unwrap_or("").to_string();
        let allowed = |target: &str| {
            grants.iter().find(|g| {
                g["mode"] == id
                    && (target_of(g).is_empty() || target_of(g) == target)
                    && number(&g["epoch"]) >= activation
                    && number(&g["until"]) > now
            })
        };
        for grant in &grants {
            let until = number(&grant["until"]);
            if until > now && (!android || grant["mode"] == id) {
                refresh = refresh.min(until);
            }
        }
        let active = enabled && allowed("").is_none();
        // The heads-up whose time before this mode comes back on has been reached.
        let mut soon = Value::Null;
        if !active {
            let pass = allowed("").map(|g| number(&g["until"]));
            let back_on = match pass {
                Some(until) if until < MAX_SAFE_INTEGER && (until < end || !scheduled) => {
                    Some(until)
                }
                _ if scheduled => epochs
                    .into_iter()
                    .flatten()
                    .find(|e| number(&e["at"]) > now && (!evening_only || e["phase"] == "night"))
                    .map(|e| number(&e["at"])),
                _ => None,
            };
            if let Some(on) = back_on {
                let mut reached = None;
                for minutes in mode["headsUp"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_i64)
                {
                    let notice = on - minutes * 60_000;
                    if now >= notice {
                        reached = Some(reached.map_or(minutes, |r: i64| r.min(minutes)));
                    } else if android {
                        refresh = refresh.min(notice);
                    }
                }
                soon = json!(reached);
            }
        }
        let mut targets = Vec::new();
        for target in mode["targets"].as_array().into_iter().flatten() {
            if enabled && allowed(target["id"].as_str().unwrap_or("")).is_none() {
                targets.push(public_target(target));
            }
        }
        if id == "touch-grass" {
            ai_blocked = active;
            if enabled && epoch.is_some_and(|e| e["phase"] == "night") {
                if let Some(g) = allowed("") {
                    countdown = g["until"].clone();
                }
            }
        }
        modes.push(json!({"id":id,"name":mode["name"],"description":mode["description"],"color":mode["color"],"active":active,"soon":soon,"targets":targets,"allTargets":mode["targets"].as_array().into_iter().flatten().map(public_target).collect::<Vec<_>>()}));
    }
    let refresh_at = if android {
        (refresh < MAX_SAFE_INTEGER).then_some(refresh)
    } else {
        Some(refresh + STALE_GRACE_MS)
    };
    json!({"version":1,"modes":modes,"aiBlocked":ai_blocked,"countdownUntil":countdown,"refreshAt":refresh_at,"enabled":true,"quizUrl":"balance://situate?mode=touch-grass"})
}
// Async: on Android a synchronous command holds the WebView's JavaScript
// thread until it returns, and these touch files and the Android bridge.
#[tauri::command(async)]
pub(crate) fn situate_load(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    read(&path(&app)?)
}
#[tauri::command(async)]
pub(crate) fn situate_save(
    app: tauri::AppHandle,
    document: Value,
    expected_revision: i64,
) -> Result<(), String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    let path = path(&app)?;
    let old = read(&path)?;
    if old.as_ref().map(|d| number(&d["revision"])).unwrap_or(0) != expected_revision {
        return Err("Situate changed in another window. Reopen Balance before editing.".into());
    }
    if document["version"] != 1
        || number(&document["revision"]) != expected_revision + 1
        || serde_json::to_vec(&document)
            .map_err(|e| e.to_string())?
            .len()
            > 2_000_000
    {
        return Err("Invalid Situate rules".into());
    }
    // Hand Android the rules first: if enforcement can't take them, the save
    // fails whole instead of leaving the stored revision ahead of the window.
    #[cfg(target_os = "android")]
    android::call("refresh", &json!({"document": document}).to_string())?;
    write(&path, &document)?;
    let _ = app.emit("situate-rules-changed", document["revision"].clone());
    Ok(())
}
#[tauri::command(async)]
pub(crate) fn situate_permissions(action: String) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        return android::call("permissions", &action);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = action;
        Err("Unsupported setup action".into())
    }
}
#[tauri::command]
pub(crate) async fn situate_notifications(action: String, query: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            serde_json::from_str(&android::call(&action, &query.to_string())?)
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (action, query);
        Err("Notification history is Android-only".into())
    }
}
/// Installed app names for bundle IDs; IDs without an installed app are left out.
#[tauri::command(async)]
pub(crate) fn situate_app_names(ids: Vec<String>) -> std::collections::HashMap<String, String> {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn balance_situate_app_name(raw: *const std::ffi::c_char) -> *mut std::ffi::c_char;
            fn balance_situate_free(pointer: *mut std::ffi::c_char);
        }
        ids.into_iter()
            .take(500)
            .filter_map(|id| {
                let raw = std::ffi::CString::new(id.as_str()).ok()?;
                let pointer = unsafe { balance_situate_app_name(raw.as_ptr()) };
                if pointer.is_null() {
                    return None;
                }
                let name = unsafe { std::ffi::CStr::from_ptr(pointer) }
                    .to_string_lossy()
                    .into_owned();
                unsafe { balance_situate_free(pointer) };
                Some((id, name))
            })
            .collect()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = ids;
        Default::default()
    }
}
const EXTENSION_ID: &str = "ffookcmhbhdhicpdijnanfjifepgkkon";
const EXTENSION_FILES: [(&str, &[u8]); 11] = [
    (
        "manifest.json",
        include_bytes!("../../integrations/situate/chrome/manifest.json"),
    ),
    (
        "background.js",
        include_bytes!("../../integrations/situate/chrome/background.js"),
    ),
    (
        "content.js",
        include_bytes!("../../integrations/situate/chrome/content.js"),
    ),
    (
        "discord.js",
        include_bytes!("../../integrations/situate/chrome/discord.js"),
    ),
    (
        "policy.js",
        include_bytes!("../../integrations/situate/chrome/policy.js"),
    ),
    (
        "popup.html",
        include_bytes!("../../integrations/situate/chrome/popup.html"),
    ),
    (
        "popup.js",
        include_bytes!("../../integrations/situate/chrome/popup.js"),
    ),
    (
        "icons/icon-16.png",
        include_bytes!("../../integrations/situate/chrome/icons/icon-16.png"),
    ),
    (
        "icons/icon-32.png",
        include_bytes!("../../integrations/situate/chrome/icons/icon-32.png"),
    ),
    (
        "icons/icon-48.png",
        include_bytes!("../../integrations/situate/chrome/icons/icon-48.png"),
    ),
    (
        "icons/icon-128.png",
        include_bytes!("../../integrations/situate/chrome/icons/icon-128.png"),
    ),
];
const NATIVE_HOST: &str = include_str!("../../integrations/situate/native-host.py");
const SYNC_FRANK: &str = include_str!("../../integrations/situate/sync-frank.py");
/// Browsers that load the Situate extension, with their macOS profile roots.
fn browsers(home: &Path) -> [(&'static str, &'static str, PathBuf, &'static str); 2] {
    let support = home.join("Library/Application Support");
    [
        (
            "chrome",
            "Chrome",
            support.join("Google/Chrome"),
            "com.google.Chrome",
        ),
        (
            "brave",
            "Brave",
            support.join("BraveSoftware/Brave-Browser"),
            "com.brave.Browser",
        ),
    ]
}
/// Looks up only the Situate extension's entry in each profile's preferences.
fn extension_loaded(root: &Path) -> bool {
    let Ok(entries) = fs::read_dir(root) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        (name == "Default" || name.starts_with("Profile "))
            && ["Secure Preferences", "Preferences"].iter().any(|file| {
                fs::read(entry.path().join(file))
                    .ok()
                    .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
                    .is_some_and(|prefs| {
                        let entry = &prefs["extensions"]["settings"][EXTENSION_ID];
                        entry.is_object()
                            && entry["disable_reasons"]
                                .as_array()
                                .is_none_or(|reasons| reasons.is_empty())
                            && entry["state"] != 0
                    })
            })
    })
}
#[tauri::command(async)]
pub(crate) fn situate_extension(app: tauri::AppHandle, action: String) -> Result<Value, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let root = home.join(".local/share/balance-situate");
    let folder = root.join("extension");
    // Opens the browser's extensions page, which pages and links cannot do.
    #[cfg(target_os = "macos")]
    if let Some((_, _, _, bundle)) = browsers(&home)
        .into_iter()
        .find(|(id, ..)| action == format!("open-{id}"))
    {
        // Brave ignores brave:// links from other apps but maps chrome:// to its own pages.
        std::process::Command::new("open")
            .args(["-b", bundle, "chrome://extensions"])
            .status()
            .map_err(|e| e.to_string())?;
    }
    // Keep an installed copy current so a browser reload picks up new rules.
    let stale = EXTENSION_FILES
        .iter()
        .any(|(name, contents)| fs::read(folder.join(name)).ok().as_deref() != Some(*contents))
        || [
            ("native-host.py", NATIVE_HOST),
            ("sync-frank.py", SYNC_FRANK),
        ]
        .iter()
        .any(|(name, contents)| {
            fs::read(root.join(name)).ok().as_deref() != Some(contents.as_bytes())
        });
    if action == "install" || (folder.exists() && stale) {
        for (name, contents) in EXTENSION_FILES {
            write_file(&folder.join(name), contents, 0o600)?;
        }
        let host = root.join("native-host.py");
        write_file(&host, NATIVE_HOST.as_bytes(), 0o700)?;
        write_file(&root.join("sync-frank.py"), SYNC_FRANK.as_bytes(), 0o700)?;
        let manifest = json!({"name":"app.balance.situate","description":"Read-only Balance Situate status","path":host,"type":"stdio","allowed_origins":[format!("chrome-extension://{EXTENSION_ID}/")]});
        for (_, _, browser, _) in browsers(&home) {
            if browser.exists() {
                write_file(
                    &browser.join("NativeMessagingHosts/app.balance.situate.json"),
                    format!("{manifest:#}\n").as_bytes(),
                    0o600,
                )?;
            }
        }
    }
    let list: Vec<Value> = browsers(&home)
        .into_iter()
        .filter(|(_, _, browser, _)| browser.exists())
        .map(|(id, name, browser, _)| json!({"id":id,"name":name,"extension":extension_loaded(&browser),"host":browser.join("NativeMessagingHosts/app.balance.situate.json").exists()}))
        .collect();
    Ok(json!({"browsers":list,"folder":folder}))
}
fn write_file(path: &Path, contents: &[u8], mode: u32) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("Missing directory")?).map_err(|e| e.to_string())?;
    fs::write(path, contents).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    Ok(())
}
pub(crate) fn open_widget(app: &tauri::AppHandle, raw: &str) -> bool {
    #[cfg(not(target_os = "android"))]
    {
        let Ok(url) = tauri::Url::parse(raw) else {
            return false;
        };
        if url.host_str() != Some("situate")
            || !url.query_pairs().any(|(k, v)| k == "widget" && v == "1")
        {
            return false;
        }
        // An off mode turns on through the main window, as in the sidebar; only a quiz needs this one.
        let platform = if cfg!(target_os = "macos") {
            "mac"
        } else {
            "windows"
        };
        let doc = path(app).ok().and_then(|p| {
            let _guard = LOCK.lock().ok()?;
            read(&p).ok().flatten()
        });
        if doc.is_some_and(|doc| link_turns_on(&doc, platform, crate::current_timestamp_ms(), &url))
        {
            return false;
        }
        if let Some(window) = app.get_webview_window("situate") {
            let _ = window.emit("situate-widget", raw);
            let _ = window.show();
            let _ = window.set_focus();
        } else {
            let query: String = url.query().unwrap_or("").into();
            let builder = tauri::WebviewWindowBuilder::new(
                app,
                "situate",
                tauri::WebviewUrl::App(format!("situate.html?{query}").into()),
            )
            .title("Situate")
            .inner_size(440.0, 540.0)
            .min_inner_size(320.0, 400.0);
            // The page draws its own close button, so keep only the native frame.
            #[cfg(target_os = "macos")]
            let builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true);
            #[cfg(target_os = "macos")]
            if let Ok(window) = builder.build() {
                let _ = window
                    .clone()
                    .run_on_main_thread(move || crate::window_buttons::set_hidden(&window, true));
            }
            #[cfg(not(target_os = "macos"))]
            let _ = builder.decorations(false).build();
        }
        return true;
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, raw);
        false
    }
}
/// Whether a widget link names a mode that is off, so it turns the mode on instead of asking the quiz.
/// Mirrors `situateDeepLink` in src/lib/situate/store.ts.
#[cfg(any(test, not(target_os = "android")))]
fn link_turns_on(doc: &Value, platform: &str, now: i64, url: &tauri::Url) -> bool {
    let param = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    let Some(id) = param("mode") else {
        return false;
    };
    if param("target").is_some_and(|target| !target.is_empty()) {
        return false;
    }
    evaluate(doc, platform, now)["modes"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|mode| mode["id"] == id.as_str())
        .is_some_and(|mode| mode["active"] == false && mode["reminder"] != true)
}
pub(crate) fn start(app: tauri::AppHandle) {
    let _ = APP.set(app.clone());
    let Ok(path) = path(&app) else {
        return;
    };
    let _ = DIRECTORY.set(path.clone());
    #[cfg(not(target_os = "android"))]
    std::thread::spawn(move || {
        let mut last = Value::Null;
        #[cfg(target_os = "macos")]
        let mut revision = None;
        loop {
            let current = (|| {
                let _guard = LOCK.lock().ok()?;
                read(&path).ok().flatten()
            })();
            if let Some(doc) = current {
                #[cfg(target_os = "macos")]
                // Saves bump the revision; only schedule and pass changes announce a mode.
                let saved =
                    revision.replace(doc["revision"].clone()).as_ref() != Some(&doc["revision"]);
                let current = status(
                    &doc,
                    if cfg!(target_os = "macos") {
                        "mac"
                    } else {
                        "windows"
                    },
                    crate::current_timestamp_ms(),
                );
                if current != last {
                    if let Ok(home) = app.path().home_dir() {
                        let _ = write(
                            &home.join(".local/share/balance-situate/status.json"),
                            &current,
                        );
                    }
                    #[cfg(target_os = "macos")]
                    {
                        publish_mac(&current, !saved);
                        if crate::macos_widget::published_snapshot_is_current() {
                            if let Ok(_guard) = crate::database_access_guard(
                                crate::freeze_diagnostics::DatabaseUser::Situate,
                            ) {
                                let _ = crate::with_database(&app, |connection| {
                                    crate::macos_widget::publish_snapshot(connection)
                                });
                            }
                        }
                    }
                    let _ = app.emit("situate-status", &current);
                    last = current;
                }
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    });
    #[cfg(target_os = "android")]
    let _ = app;
}
pub(crate) fn widget_modes() -> Vec<Value> {
    DIRECTORY
        .get()
        .and_then(|p| read(p).ok().flatten())
        .map(|doc| {
            let current = status(
                &doc,
                if cfg!(target_os = "android") {
                    "android"
                } else {
                    "mac"
                },
                crate::current_timestamp_ms(),
            );
            current["modes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|m| json!({"id":m["id"],"name":m["name"],"color":m["color"],"active":m["active"],"changeAt":m["changeAt"]}))
                .collect()
        })
        .unwrap_or_default()
}
/// Situate keeps Balance running in the background once it has rules.
pub(crate) fn active() -> bool {
    DIRECTORY
        .get()
        .and_then(|p| read(p).ok().flatten())
        .is_some()
}
#[cfg(any(test, target_os = "android"))]
/// The replicated fields of a document, as `sharedRules` in src/lib/situate/sharing.ts.
fn shared_rules(doc: &Value) -> Value {
    let mut rules = doc["syncBase"].as_object().cloned().unwrap_or_default();
    rules.insert("id".into(), json!("rules"));
    for key in ["settings", "accessQuiz", "modes", "manual"] {
        match doc.get(key) {
            Some(value) => rules.insert(key.into(), value.clone()),
            None => rules.remove(key),
        };
    }
    if let Some(zone) = doc.get("sunsetZone") {
        rules.insert("sunsetZone".into(), zone.clone());
    }
    let grants = doc["grants"].as_array().into_iter().flatten().map(|grant| {
        let mut grant = grant.clone();
        let id = format!(
            "{}|{}",
            grant["mode"].as_str().unwrap_or(""),
            grant["target"].as_str().unwrap_or("")
        );
        if let Some(fields) = grant.as_object_mut() {
            fields.insert("id".into(), json!(id));
        }
        grant
    });
    rules.insert("grants".into(), Value::Array(grants.collect()));
    Value::Object(rules)
}
#[cfg(any(test, target_os = "android"))]
fn reminders(rules: &Value) -> serde_json::Map<String, Value> {
    rules["modes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|mode| {
            !mode["reminder"].is_null()
                && !RETIRED_MODES.contains(&mode["id"].as_str().unwrap_or(""))
        })
        .map(|mode| {
            (
                mode["id"].as_str().unwrap_or("").to_string(),
                mode["reminder"].clone(),
            )
        })
        .collect()
}
#[cfg(any(test, target_os = "android"))]
/// The rules a phone takes from the replicated record without its WebView, or
/// None when nothing new applies or unpublished local edits need a merge.
/// Schedule and reminder changes need their times regenerated, so they keep their
/// old values here and in `syncBase`, and the window still sees them as new.
pub(crate) fn adopt_remote_rules(doc: &Value, remote: &Value) -> Option<Value> {
    let base = doc.get("syncBase").filter(|base| base.is_object())?;
    if &shared_rules(doc) != base || !remote["modes"].is_array() || !remote["grants"].is_array() {
        return None;
    }
    let mut taken = remote.as_object()?.clone();
    let mut held = vec!["settings", "sunsetZone"];
    if reminders(remote) != reminders(doc) {
        held.push("modes");
    }
    for key in held {
        match base.get(key) {
            Some(value) => taken.insert(key.into(), value.clone()),
            None => taken.remove(key),
        };
    }
    let taken = Value::Object(taken);
    if &taken == base {
        return None;
    }
    let mut next = doc.clone();
    for key in ["accessQuiz", "modes", "manual"] {
        next[key] = taken[key].clone();
    }
    // Expired passes stay until the window prunes them: dropping one here would
    // read as an unpublished local edit and hold back every later change.
    next["grants"] = taken["grants"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|grant| {
            let mut grant = grant.clone();
            if let Some(fields) = grant.as_object_mut() {
                fields.remove("id");
            }
            grant
        })
        .collect();
    next["syncBase"] = taken;
    next["revision"] = json!(number(&doc["revision"]) + 1);
    Some(next)
}
/// Android's background sync hands blocking the rules it just received, so a
/// mode switched on another device takes effect without opening Balance.
#[cfg(target_os = "android")]
pub(crate) fn adopt_background_sync(
    data_dir: &Path,
    enforcement: &Path,
    remote: Option<Value>,
) -> Result<bool, String> {
    let Some(remote) = remote else {
        return Ok(false);
    };
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    let path = DIRECTORY
        .get()
        .cloned()
        .unwrap_or_else(|| data_dir.join("situate/rules.json"));
    let Some(doc) = read(&path)? else {
        return Ok(false);
    };
    let Some(next) = adopt_remote_rules(&doc, &remote) else {
        return Ok(false);
    };
    // Enforcement first, as in situate_save.
    write(enforcement, &next)?;
    write(&path, &next)?;
    if let Some(app) = APP.get() {
        let _ = app.emit("situate-rules-changed", next["revision"].clone());
    }
    Ok(true)
}
#[cfg(target_os = "macos")]
fn publish_mac(value: &Value, announce: bool) {
    extern "C" {
        fn balance_situate_update(raw: *const std::ffi::c_char, announce: bool);
    }
    if let Ok(raw) = std::ffi::CString::new(value.to_string()) {
        unsafe {
            balance_situate_update(raw.as_ptr(), announce);
        }
    }
}
#[cfg(target_os = "android")]
mod android {
    use jni::{
        objects::{GlobalRef, JClass, JObject, JString},
        JNIEnv, JavaVM,
    };
    use std::sync::OnceLock;
    struct Bridge {
        vm: JavaVM,
        class: GlobalRef,
        context: GlobalRef,
    }
    static BRIDGE: OnceLock<Bridge> = OnceLock::new();
    #[no_mangle]
    pub extern "system" fn Java_app_balance_local_BalanceSituate_nativeInitialize(
        env: JNIEnv,
        class: JClass,
        context: JObject,
    ) {
        let bridge = (|| -> jni::errors::Result<Bridge> {
            Ok(Bridge {
                vm: env.get_java_vm()?,
                class: env.new_global_ref(class)?,
                context: env.new_global_ref(context)?,
            })
        })();
        if let Ok(b) = bridge {
            let _ = BRIDGE.set(b);
        }
    }
    #[no_mangle]
    pub extern "system" fn Java_app_balance_local_BalanceSituate_nativeStatus(
        mut env: JNIEnv,
        _class: JClass,
        document: JString,
        now: jni::sys::jlong,
    ) -> jni::sys::jstring {
        let result = (|| -> Result<String, String> {
            let raw: String = env.get_string(&document).map_err(|e| e.to_string())?.into();
            let value: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            Ok(super::status(&value, "android", now).to_string())
        })()
        .unwrap_or_else(|_| "{}".into());
        env.new_string(result)
            .map(|s| s.into_raw())
            .unwrap_or(std::ptr::null_mut())
    }
    #[no_mangle]
    pub extern "system" fn Java_app_balance_local_BalanceSituate_nativeDeepLink(
        mut env: JNIEnv,
        _class: JClass,
        url: JString,
    ) {
        if let Ok(url) = env.get_string(&url) {
            let raw: String = url.into();
            if raw.len() <= 4096 && raw.starts_with("balance://") {
                if let Some(app) = super::APP.get() {
                    crate::deliver_balance_deep_link(app, raw);
                } else if let Ok(mut links) = crate::PENDING_DEEP_LINKS.lock() {
                    if links.len() < 32 && !links.contains(&raw) {
                        links.push(raw);
                    }
                }
            }
        }
    }
    pub(super) fn call(action: &str, query: &str) -> Result<String, String> {
        let b = BRIDGE
            .get()
            .ok_or("Situate Android bridge is unavailable")?;
        let mut env = b.vm.attach_current_thread().map_err(|e| e.to_string())?;
        let result = (|| -> jni::errors::Result<String> {
            let action = env.new_string(action)?;
            let query = env.new_string(query)?;
            let class = JClass::from(env.new_local_ref(b.class.as_obj())?);
            let value = env.call_static_method(class,"call","(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;", &[b.context.as_obj().into(),(&action).into(),(&query).into()])?.l()?;
            Ok(env.get_string(&JString::from(value))?.into())
        })();
        if env.exception_check().unwrap_or(true) {
            let _ = env.exception_clear();
        }
        result.map_err(|e| e.to_string())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_policy_matches_frontend_fixtures() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/situate-policy.json")).unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let actual = status(
                &fixture["documents"][case["document"].as_u64().unwrap() as usize],
                case["platform"].as_str().unwrap(),
                number(&case["now"]),
            );
            let modes: Vec<Value> = actual["modes"].as_array().unwrap().iter().map(|m| json!({"id":m["id"],"active":m["active"],"soon":m["soon"],"targets":m["targets"].as_array().unwrap().iter().map(|t|t["id"].clone()).collect::<Vec<_>>()})).collect();
            assert_eq!(json!(modes), case["expected"]);
        }
    }
    #[test]
    fn widget_links_turn_on_only_off_modes() {
        let mut doc = fixture();
        doc["modes"].as_array_mut().unwrap().push(json!({"id":"active-projects","name":"Active projects","platforms":["mac"],"reminder":{"from":60,"until":120}}));
        let turns_on = |doc: &Value, now: i64, link: &str| {
            link_turns_on(doc, "mac", now, &tauri::Url::parse(link).unwrap())
        };
        doc["modes"][0]["scheduled"] = json!(false);
        assert!(turns_on(
            &doc,
            50,
            "balance://situate?mode=touch-grass&widget=1"
        ));
        doc["manual"] = json!({"touch-grass": 40});
        assert!(!turns_on(
            &doc,
            50,
            "balance://situate?mode=touch-grass&widget=1"
        ));
        doc["manual"] = json!({});
        assert!(!turns_on(
            &doc,
            50,
            "balance://situate?mode=touch-grass&target=yt&widget=1"
        ));
        assert!(!turns_on(
            &doc,
            50,
            "balance://situate?mode=active-projects&widget=1"
        ));
        assert!(!turns_on(
            &doc,
            50,
            "balance://situate?mode=missing&widget=1"
        ));
        assert!(!turns_on(&doc, 50, "balance://situate?widget=1"));
    }
    #[test]
    fn discord_and_signal_codes_are_off_unless_turned_on() {
        let t = |v: Value| public_target(&v)["codes"].clone();
        assert_eq!(t(json!({"kind":"app","value":"com.discord"})), json!(false));
        assert_eq!(
            t(json!({"kind":"app","value":"com.discord","codes":true})),
            json!(true)
        );
        assert_eq!(
            t(json!({"kind":"app","value":"org.thoughtcrime.securesms"})),
            json!(false)
        );
        assert_eq!(
            t(json!({"kind":"app","value":"org.thoughtcrime.securesms","codes":true})),
            json!(true)
        );
        assert_eq!(t(json!({"kind":"app","value":"com.whatsapp"})), json!(true));
        assert_eq!(
            t(json!({"kind":"app","value":"com.whatsapp","codes":false})),
            json!(false)
        );
    }
    fn fixture() -> Value {
        json!({"generatedAt":1,"epochs":[{"at":100,"end":1000,"phase":"night"}],"modes":[{"id":"touch-grass","name":"Touch grass","platforms":["mac"],"scheduled":true,"targets":[{"id":"yt","kind":"domain","value":"youtube.com"}]}],"manual":{},"grants":[]})
    }
    fn synced_doc() -> Value {
        let mut d = fixture();
        d["settings"] = json!({"wakeMinutes": 420});
        d["accessQuiz"] = json!([]);
        d["grants"] = json!([{"mode":"touch-grass","target":"","epoch":100,"until":5000}]);
        d["revision"] = json!(7);
        d["syncBase"] = shared_rules(&d);
        d
    }
    #[test]
    fn background_sync_adopts_remote_mode_changes() {
        let doc = synced_doc();
        let mut remote = doc["syncBase"].clone();
        remote["manual"] = json!({"touch-grass": 200});
        remote["grants"] = json!([
            {"id":"touch-grass|","mode":"touch-grass","target":"","epoch":100,"until":5000},
            {"id":"touch-grass|yt","mode":"touch-grass","target":"yt","epoch":100,"until":50}
        ]);
        let next = adopt_remote_rules(&doc, &remote).unwrap();
        assert_eq!(next["manual"], json!({"touch-grass": 200}));
        assert_eq!(next["syncBase"], remote);
        assert_eq!(next["revision"], json!(8));
        assert_eq!(next["epochs"], doc["epochs"]);
        // The expired pass it just took must not read as a local edit that blocks the next change.
        remote["manual"] = json!({"touch-grass": 300});
        assert_eq!(
            adopt_remote_rules(&next, &remote).unwrap()["manual"],
            json!({"touch-grass": 300})
        );
    }
    #[test]
    fn background_sync_leaves_merges_to_the_window() {
        let doc = synced_doc();
        assert!(adopt_remote_rules(&doc, &doc["syncBase"]).is_none());
        let mut remote = doc["syncBase"].clone();
        remote["manual"] = json!({"touch-grass": 200});
        let mut edited = doc.clone();
        edited["manual"] = json!({"touch-grass": 300});
        assert!(adopt_remote_rules(&edited, &remote).is_none());
        let mut unsynced = doc.clone();
        unsynced.as_object_mut().unwrap().remove("syncBase");
        assert!(adopt_remote_rules(&unsynced, &remote).is_none());
    }
    #[test]
    fn background_sync_takes_mode_changes_alongside_a_schedule_change() {
        let mut doc = synced_doc();
        doc["sunsetZone"] = json!("America/Vancouver");
        doc["syncBase"] = shared_rules(&doc);
        let mut remote = doc["syncBase"].clone();
        remote["settings"] = json!({"wakeMinutes": 480});
        remote["sunsetZone"] = json!("America/Toronto");
        // The schedule alone waits for the window to regenerate its times.
        assert!(adopt_remote_rules(&doc, &remote).is_none());
        remote["modes"][0]["reminder"] = json!({"from": 60, "until": 120});
        assert!(adopt_remote_rules(&doc, &remote).is_none());
        remote["manual"] = json!({"touch-grass": 200});
        let next = adopt_remote_rules(&doc, &remote).unwrap();
        assert_eq!(next["manual"], json!({"touch-grass": 200}));
        for key in ["settings", "sunsetZone", "modes"] {
            assert_eq!(next[key], doc[key]);
            // Still unlike the record, so the window takes the new schedule.
            assert_eq!(next["syncBase"][key], doc["syncBase"][key]);
        }
        remote["manual"] = json!({"touch-grass": 300});
        assert_eq!(
            adopt_remote_rules(&next, &remote).unwrap()["manual"],
            json!({"touch-grass": 300})
        );
    }
    #[test]
    fn retired_modes_from_older_devices_stay_hidden() {
        let mut d = fixture();
        d["modes"].as_array_mut().unwrap().push(json!({"id":"high-friction-project","name":"High-Friction Project","platforms":["mac"],"reminder":{"from":0,"until":60},"targets":[]}));
        d["windows"] = json!([{"mode":"high-friction-project","at":100,"end":1000}]);
        let ids: Vec<Value> = status(&d, "mac", 200)["modes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].clone())
            .collect();
        assert_eq!(ids, [json!("touch-grass")]);
        let doc = synced_doc();
        let mut remote = doc["syncBase"].clone();
        remote["modes"]
            .as_array_mut()
            .unwrap()
            .push(d["modes"][1].clone());
        assert!(adopt_remote_rules(&doc, &remote).is_some());
    }
    #[test]
    fn grants_expire_and_never_expose_private_fields() {
        let mut d = fixture();
        d["secretPlanner"] = json!("not public");
        d["settings"] = json!({"latitude":1});
        assert_eq!(status(&d, "mac", 200)["aiBlocked"], true);
        d["grants"] = json!([{"mode":"touch-grass","target":"","epoch":100,"until":500}]);
        let s = status(&d, "mac", 200);
        assert_eq!(s["aiBlocked"], false);
        assert_eq!(s["countdownUntil"], 500);
        assert!(s.get("secretPlanner").is_none());
        assert!(s.get("settings").is_none());
        assert_eq!(status(&d, "mac", 500)["aiBlocked"], true);
        assert_eq!(status(&d, "android", 200)["modes"], json!([]));
    }
    #[test]
    fn evening_only_mode_wakes_android_for_heads_ups() {
        let mut d = fixture();
        d["epochs"] = json!([{"at":0,"end":3_600_000,"phase":"day"},{"at":3_600_000,"end":7_200_000,"phase":"night"}]);
        d["modes"][0]["eveningOnly"] = json!(true);
        d["modes"][0]["headsUp"] = json!([15, 5]);
        d["modes"][0]["platforms"] = json!(["android"]);
        let s = status(&d, "android", 60_000);
        assert_eq!(
            (
                s["aiBlocked"].clone(),
                s["modes"][0]["soon"].clone(),
                s["refreshAt"].clone()
            ),
            (json!(false), Value::Null, json!(2_700_000))
        );
        assert_eq!(status(&d, "android", 2_700_000)["modes"][0]["soon"], 15);
        assert_eq!(status(&d, "android", 3_400_000)["modes"][0]["soon"], 5);
        assert_eq!(status(&d, "android", 3_600_000)["aiBlocked"], true);
    }
    #[test]
    fn desktop_feed_goes_stale_only_after_a_block_is_due() {
        let mut d = fixture();
        d["epochs"] = json!([{"at":0,"end":3_600_000,"phase":"day"},{"at":3_600_000,"end":7_200_000,"phase":"night"}]);
        d["modes"][0]["eveningOnly"] = json!(true);
        d["modes"][0]["headsUp"] = json!([15, 5]);
        d["modes"].as_array_mut().unwrap().push(json!({"id":"active-projects","name":"Active Projects","platforms":["mac"],"reminder":{"from":0,"until":60}}));
        d["windows"] = json!([{"mode":"active-projects","at":0,"end":1_000_000}]);
        // Neither the reminder's end nor the 15- and 5-minute heads-ups count.
        for now in [60_000, 2_700_000, 3_300_000] {
            assert_eq!(
                status(&d, "mac", now)["refreshAt"],
                3_600_000 + STALE_GRACE_MS
            );
        }
        // A pass ending starts a block.
        d["grants"] =
            json!([{"mode":"touch-grass","target":"","epoch":3_600_000,"until":5_000_000}]);
        assert_eq!(
            status(&d, "mac", 3_700_000)["refreshAt"],
            5_000_000 + STALE_GRACE_MS
        );
    }
    #[test]
    fn android_does_not_poll_when_no_rule_transition_is_due() {
        let mut d = fixture();
        d["modes"][0]["platforms"] = json!(["mac", "android"]);
        d["modes"][0]["scheduled"] = json!(false);
        d["epochs"] = json!([{"at":100,"end":300,"phase":"day"}]);
        d["grants"] = json!([{"mode":"touch-grass","epoch":100,"until":MAX_SAFE_INTEGER}]);
        assert_eq!(status(&d, "android", 400)["refreshAt"], Value::Null);
        assert_eq!(status(&d, "mac", 400)["refreshAt"], 70_400);
        d["epochs"] = json!([{"at":500,"end":1_000,"phase":"night"}]);
        d["grants"][0]["until"] = json!(800);
        assert_eq!(status(&d, "android", 400)["refreshAt"], 500);
        assert_eq!(status(&d, "android", 600)["refreshAt"], 800);
        assert_eq!(status(&d, "android", 1_000)["refreshAt"], Value::Null);
    }
    #[test]
    fn change_at_is_the_next_flip() {
        let mut d = fixture();
        d["epochs"] = json!([{"at":0,"end":3_600_000,"phase":"day"},{"at":3_600_000,"end":7_200_000,"phase":"night"}]);
        d["modes"][0]["eveningOnly"] = json!(true);
        // Off by day, on at evening, and a pass ends early.
        assert_eq!(status(&d, "mac", 60_000)["modes"][0]["changeAt"], 3_600_000);
        d["grants"] =
            json!([{"mode":"touch-grass","target":"","epoch":3_600_000,"until":5_000_000}]);
        assert_eq!(
            status(&d, "mac", 3_700_000)["modes"][0]["changeAt"],
            5_000_000
        );
        assert_eq!(
            status(&d, "mac", 5_000_000)["modes"][0]["changeAt"],
            7_200_000
        );
        assert_eq!(
            status(&d, "mac", 7_200_000)["modes"][0]["changeAt"],
            Value::Null
        );
    }
    #[test]
    fn target_grant_never_unlocks_mode_and_manual_reactivation_revokes_pass() {
        let mut d = fixture();
        d["grants"] = json!([{"mode":"touch-grass","target":"yt","epoch":100,"until":500}]);
        let s = status(&d, "mac", 200);
        assert_eq!(s["aiBlocked"], true);
        assert_eq!(s["modes"][0]["targets"], json!([]));
        d["manual"] = json!({"touch-grass":201});
        assert_eq!(
            status(&d, "mac", 202)["modes"][0]["targets"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
}
