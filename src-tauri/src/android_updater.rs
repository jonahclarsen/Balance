//! One-tap Android updates: Kotlin downloads a patch or the whole release APK
//! and hands the APK to PackageInstaller.
use std::fs::File;
use std::sync::{Mutex, OnceLock};
use tauri::ipc::Channel;

use jni::objects::{GlobalRef, JClass, JString};
use jni::JNIEnv;

static STATUS_CHANNEL: Mutex<Option<Channel<serde_json::Value>>> = Mutex::new(None);

#[no_mangle]
pub extern "system" fn Java_app_balance_local_BalanceUpdater_nativeStatus(
    mut env: JNIEnv,
    _class: JClass,
    state: JString,
    message: JString,
) {
    let (Ok(state), Ok(message)) = (env.get_string(&state), env.get_string(&message)) else {
        return;
    };
    let state: String = state.into();
    let message: String = message.into();
    let mut channel = STATUS_CHANNEL
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let Some(channel) = channel.as_ref() {
        let _ = channel.send(serde_json::json!({ "state": state, "message": message }));
    }
    if state == "idle" {
        *channel = None;
    }
}

/// Rebuilds the release APK from the installed one. Returns an error message, or
/// an empty string on success.
#[no_mangle]
pub extern "system" fn Java_app_balance_local_BalanceUpdater_nativeApplyPatch<'a>(
    mut env: JNIEnv<'a>,
    _class: JClass<'a>,
    installed: JString<'a>,
    patch: JString<'a>,
    output: JString<'a>,
) -> JString<'a> {
    let result = [&installed, &patch, &output]
        .map(|path| env.get_string(path).map(String::from))
        .into_iter()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
        .and_then(|paths| {
            apply_patch(&paths[0], &paths[1], &paths[2]).map_err(|error| error.to_string())
        });
    env.new_string(result.err().unwrap_or_default())
        .unwrap_or_default()
}

fn apply_patch(installed: &str, patch: &str, output: &str) -> std::io::Result<()> {
    update_patch::apply(
        &mut File::open(installed)?,
        File::open(patch)?,
        &mut File::create(output)?,
    )
}

static UPDATER_CLASS: OnceLock<GlobalRef> = OnceLock::new();

#[no_mangle]
pub extern "system" fn Java_app_balance_local_BalanceUpdater_nativeRegister(
    env: JNIEnv,
    class: JClass,
) {
    // Keep the class Java handed us; an attached Rust thread cannot find app
    // classes through the system class loader.
    if UPDATER_CLASS.get().is_none() {
        if let Ok(class) = env.new_global_ref(class) {
            let _ = UPDATER_CLASS.set(class);
        }
    }
}

/// Blocks while the APK downloads, then returns once Android's installer has it.
pub fn install(tag: &str, on_status: Channel<serde_json::Value>) -> Result<(), String> {
    {
        let mut channel = STATUS_CHANNEL
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if channel.is_some() {
            return Err("An update is already running.".into());
        }
        *channel = Some(on_status);
    }
    let result = start_install(tag);
    if result.is_err() {
        *STATUS_CHANNEL
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = None;
    }
    result
}

fn start_install(tag: &str) -> Result<(), String> {
    let class = UPDATER_CLASS
        .get()
        .ok_or_else(|| "Balance is still starting. Try again in a moment.".to_string())?;
    let message = super::android_keystore::with_env(|env| {
        let class = JClass::from(
            env.new_local_ref(class.as_obj())
                .map_err(|error| error.to_string())?,
        );
        let tag = env.new_string(tag).map_err(|error| error.to_string())?;
        let result = env
            .call_static_method(
                class,
                "install",
                "(Ljava/lang/String;)Ljava/lang/String;",
                &[(&tag).into()],
            )
            .and_then(|value| value.l())
            .map_err(|error| error.to_string())?;
        env.get_string(&JString::from(result))
            .map(String::from)
            .map_err(|error| error.to_string())
    })?;
    if message.is_empty() {
        Ok(())
    } else {
        Err(message)
    }
}
