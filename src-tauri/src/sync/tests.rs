//! Integration tests for op-log sync against the **real** Balance database
//! layer: the app's own `open_database_at` (SQLCipher), `replace_app_state`, and
//! `persist_operation_to_database`. These prove that two devices converge by
//! replicating the operation log and rebuilding state through the existing
//! materializer — without ever restructuring the user's real data tables, and
//! without any native extension.

use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::crypto::SyncKey;
use super::*;
use crate::{
    metadata_value, open_database_at, persist_operation_to_database, read_app_state_from_database,
    replace_app_state, set_metadata,
};

/// Counts of relay checkpoints rebuilt locally, downloaded, or mismatched.
fn rebuild_stats(conn: &Connection) -> Value {
    metadata_value(conn, "sync_checkpoint_rebuilds")
        .unwrap()
        .map(|value| serde_json::from_str(&value).unwrap())
        .unwrap_or_else(|| json!({}))
}

/// A unique scratch DB path that cleans up on drop.
struct Scratch {
    path: PathBuf,
}
impl Scratch {
    fn new(tag: &str) -> Self {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "balance-sync-{tag}-{}-{}.sqlite3",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        Scratch { path }
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

struct ReferenceRelay {
    child: Child,
    url: String,
}

impl ReferenceRelay {
    fn start() -> Self {
        Self::start_with(&[])
    }

    fn start_with_delay(response_delay_ms: u64) -> Self {
        Self::start_with(&[(
            "BALANCE_RELAY_RESPONSE_DELAY_MS",
            &response_delay_ms.to_string(),
        )])
    }

    /// A relay with its debug routes on, for tests that count requests.
    fn debug() -> Self {
        Self::start_with(&[("BALANCE_RELAY_DEBUG", "1")])
    }

    /// A relay from before assets, checkpoint headers and previous batches.
    fn legacy() -> Self {
        Self::start_with(&[("BALANCE_RELAY_DEBUG", "1"), ("BALANCE_RELAY_LEGACY", "1")])
    }

    fn start_with(env: &[(&str, &str)]) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let project = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf();
        let secret = "balance_rust_client_test_1234";
        let mut child = Command::new("node")
            .arg(project.join("scripts/relay-server.mjs"))
            .arg(port.to_string())
            .env("BALANCE_RELAY_SECRET", secret)
            .envs(env.iter().copied())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("start the Node reference relay");
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .expect("wait for relay startup");
        assert!(line.contains("Balance relay listening"), "{line}");
        Self {
            child,
            url: format!("http://127.0.0.1:{port}/{secret}"),
        }
    }

    fn debug_request(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Value {
        let client = reqwest::blocking::Client::new();
        let mut request = client.request(method, format!("{}/debug/{path}", self.url));
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().unwrap();
        assert!(
            response.status().is_success(),
            "debug {path}: {}",
            response.status()
        );
        response.json().unwrap()
    }

    /// `METHOD /path` for each relay request since the last clear, without
    /// the secret prefix.
    fn requests(&self) -> Vec<String> {
        self.debug_request(reqwest::Method::GET, "requests", None)
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                format!(
                    "{} {}",
                    entry["method"].as_str().unwrap(),
                    entry["path"].as_str().unwrap()
                )
            })
            .collect()
    }

    /// Chunks in the current relay checkpoint.
    fn checkpoint_chunks(&self) -> usize {
        let manifest: Value =
            reqwest::blocking::get(format!("{}/v3/manifest?epoch=&after=0", self.url))
                .unwrap()
                .json()
                .unwrap();
        manifest["checkpoint"]["chunks"].as_u64().unwrap() as usize
    }

    fn clear_requests(&self) {
        self.debug_request(reqwest::Method::POST, "requests/clear", None);
    }

    fn downloads_of(&self, kind: &str) -> usize {
        self.requests()
            .iter()
            .filter(|request| request.starts_with(&format!("GET /v3/{kind}/")))
            .count()
    }

    /// Let `after` more blob or asset chunk downloads succeed, then fail the
    /// rest until called again with `None`.
    fn fail_downloads_after(&self, after: Option<usize>) {
        self.debug_request(
            reqwest::Method::POST,
            "fail-downloads",
            Some(json!({ "after": after })),
        );
    }

    fn expire_previous(&self) {
        self.debug_request(reqwest::Method::POST, "expire-previous", None);
    }

    fn delete_asset(&self, token: &str) {
        self.debug_request(
            reqwest::Method::POST,
            "delete-asset",
            Some(json!({ "token": token })),
        );
    }

    /// `(token, ciphertext bytes, complete)` for each asset the relay holds.
    fn assets(&self) -> Vec<(String, u64, bool)> {
        self.debug_request(reqwest::Method::GET, "assets", None)
            .as_array()
            .unwrap()
            .iter()
            .map(|asset| {
                (
                    asset["token"].as_str().unwrap().to_string(),
                    asset["bytes"].as_u64().unwrap(),
                    asset["complete"].as_bool().unwrap(),
                )
            })
            .collect()
    }
}

impl Drop for ReferenceRelay {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A minimal but complete app state (the shape `read_app_state_from_database`
/// produces and `replace_app_state` consumes).
fn state(device_id: &str, notes: Value) -> Value {
    json!({
        "schemaVersion": 1,
        "deviceId": device_id,
        "localSequence": 0,
        "historyRevision": 0,
        "activePlanDate": "2026-06-23",
        "templates": [],
        "plans": [],
        "listTemplates": [],
        "lists": [],
        "metrics": [],
        "metricEntries": [],
        "notes": notes,
        "operations": [],
    })
}

fn large_workspace_state(device_id: &str) -> Value {
    const FIXTURE_PLANS: usize = 365;
    const ITEMS_PER_PLAN: usize = 20;
    let plans = (0..FIXTURE_PLANS)
        .map(|plan_index| {
            let items = (0..ITEMS_PER_PLAN)
                .map(|item_index| {
                    json!({
                        "id": format!("relay-fixture-item-{plan_index}-{item_index}"),
                        "text": format!("Synthetic existing task {plan_index}-{item_index}"),
                        "html": format!("Synthetic existing task {plan_index}-{item_index}"),
                        "done": item_index % 3 == 0,
                        "startMinutes": Value::Null,
                        "endMinutes": Value::Null,
                        "children": [],
                    })
                })
                .collect::<Vec<_>>();
            let year = 2025 + plan_index / (12 * 28);
            let day_of_year = plan_index % (12 * 28);
            json!({
                "id": format!("relay-fixture-plan-{plan_index}"),
                "date": format!("{year}-{:02}-{:02}", day_of_year / 28 + 1, day_of_year % 28 + 1),
                "title": format!("Synthetic day {plan_index}"),
                "dailyReminder": "Synthetic fixture",
                "createdAt": "2025-01-01T00:00:00.000Z",
                "items": items,
            })
        })
        .collect::<Vec<_>>();
    let mut fixture = state(device_id, json!([]));
    fixture["plans"] = Value::Array(plans);
    fixture
}

/// Open a real encrypted DB seeded with `initial`.
fn open_seeded(path: &std::path::Path, key: &str, initial: &Value) -> Connection {
    let key = test_database_key(key);
    let mut conn = open_database_at(path, &key).expect("open encrypted real schema");
    replace_app_state(&mut conn, initial).expect("seed state");
    conn
}

fn test_database_key(label: &str) -> String {
    use sha2::{Digest, Sha256};
    let encoded = data_encoding::BASE32_NOPAD.encode(&Sha256::digest(label.as_bytes()));
    crate::database_keys::RecoveryKey::parse(&encoded)
        .unwrap()
        .canonical()
        .to_string()
}

/// Just the user-visible domain (excludes device-local fields like deviceId).
fn domain(state: &Value) -> Value {
    json!({
        "preferences": state["preferences"],
        "templates": state["templates"],
        "plans": state["plans"],
        "listTemplates": state["listTemplates"],
        "lists": state["lists"],
        "metrics": state["metrics"],
        "metricEntries": state["metricEntries"],
        "notes": state["notes"],
        "activePlanDate": state["activePlanDate"],
    })
}

/// The tables whose materialized contents must match once two devices converge.
const MATERIALIZED_TABLES: [&str; 6] = [
    "templates",
    "template_items",
    "template_options",
    "plans",
    "plan_items",
    "state_entities",
];

/// Synthetic databases plus merge counts for engine convergence tests.
#[derive(Clone)]
struct TestStore {
    connection: Arc<Mutex<Connection>>,
    merged: Arc<AtomicUsize>,
}

impl TestStore {
    fn new(connection: Connection) -> Self {
        TestStore {
            connection: Arc::new(Mutex::new(connection)),
            merged: Arc::new(AtomicUsize::new(0)),
        }
    }

    /// Ops merged into this device since the last [`TestStore::reset_merged`].
    fn merged(&self) -> usize {
        self.merged.load(Ordering::SeqCst)
    }

    fn reset_merged(&self) {
        self.merged.store(0, Ordering::SeqCst);
    }

    fn read<T>(&self, task: impl FnOnce(&Connection) -> T) -> T {
        task(&self.connection.lock().unwrap())
    }

    fn write<T>(&self, task: impl FnOnce(&mut Connection) -> T) -> T {
        task(&mut self.connection.lock().unwrap())
    }

    fn state(&self) -> Value {
        self.read(|conn| read_app_state_from_database(conn).unwrap().unwrap())
    }

    fn operation_ids(&self) -> Vec<String> {
        self.read(|conn| local_op_ids(conn).unwrap())
    }
}

impl TestStore {
    fn merge(&self, ops: Vec<Op>) -> Result<usize> {
        let inserted = self.read(|conn| merge_and_rematerialize(conn, ops))?;
        self.merged.fetch_add(inserted, Ordering::SeqCst);
        Ok(inserted)
    }
}

impl SyncStore for TestStore {
    fn inventory(&self) -> Result<SyncInventory> {
        self.read(sync_inventory)
    }

    fn diff(&self, peer: &SyncInventory) -> Result<(Vec<Op>, Vec<String>)> {
        self.read(|conn| diff_against(conn, peer))
    }

    fn ops_by_id(&self, ids: &[String]) -> Result<Vec<Op>> {
        self.read(|conn| ops_by_id(conn, ids))
    }

    fn merge(&self, ops: Vec<Op>) -> Result<usize> {
        TestStore::merge(self, ops)
    }
}

/// One direct exchange over the real authenticated local transport.
fn lan_exchange(initiator: &TestStore, responder: &TestStore, keys: &lan::LanKeys) -> lan::Outcome {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    std::thread::scope(|scope| {
        let served = scope.spawn(|| {
            let (stream, _) = listener.accept().unwrap();
            lan::serve(stream, keys, responder)
        });
        let outcome = lan::sync_with(address, keys, initiator).unwrap();
        assert_eq!(served.join().unwrap().unwrap(), outcome.delivered);
        outcome
    })
}

/// Exercise encrypted operation replication independently of network transport.
/// HTTP behavior is covered by the reference-relay tests below.
fn exchange(a: &TestStore, b: &TestStore, key: &SyncKey) {
    let sealed = |store: &TestStore| {
        key.seal(&serde_json::to_vec(&store.read(|conn| all_ops(conn).unwrap())).unwrap())
            .unwrap()
    };
    let from_a = sealed(a);
    let from_b = sealed(b);
    a.merge(serde_json::from_slice(&key.open(&from_b).unwrap()).unwrap())
        .unwrap();
    b.merge(serde_json::from_slice(&key.open(&from_a).unwrap()).unwrap())
        .unwrap();
}

fn set_active_plan_date_op(
    id: &str,
    device_id: &str,
    sequence: i64,
    at: &str,
    date: &str,
) -> Value {
    json!({
        "id": id,
        "deviceId": device_id,
        "sequence": sequence,
        "timestamp": at,
        "type": "set_active_plan_date",
        "payload": { "date": date },
    })
}

fn patch_preferences_op(id: &str, device_id: &str, sequence: i64, at: &str, patch: Value) -> Value {
    json!({
        "id": id,
        "deviceId": device_id,
        "sequence": sequence,
        "type": "patch_preferences",
        "timestamp": at,
        "payload": { "patch": patch },
    })
}

fn cut_paste_state(device_id: &str) -> Value {
    let mut fixture = state(device_id, json!([]));
    fixture["activePlanDate"] = json!("2026-08-27");
    fixture["plans"] = json!([{
        "id": "cut-paste-plan",
        "date": "2026-08-27",
        "title": "Thursday",
        "dailyReminder": "",
        "generatedFromTemplateId": null,
        "createdAt": "2026-08-27T08:00:00.000Z",
        "items": [{
            "id": "morning-block",
            "text": "Morning",
            "html": "Morning",
            "done": false,
            "startMinutes": 540,
            "endMinutes": 600,
            "children": [{
                "id": "original-task-a",
                "text": "Synthetic moved task A",
                "html": "Synthetic moved task A",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }, {
                "id": "original-task-b",
                "text": "Synthetic moved task B",
                "html": "Synthetic moved task B",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }]
        }, {
            "id": "evening-block",
            "text": "Evening",
            "html": "Evening",
            "done": false,
            "startMinutes": 1020,
            "endMinutes": 1080,
            "children": []
        }]
    }]);
    fixture
}

fn cut_tasks_operation() -> Value {
    json!({
        "id": "desktop-cut-operation",
        "deviceId": "desktop",
        "sequence": 1,
        "type": "delete_plan_items",
        "timestamp": "2026-08-27T18:00:00.000Z",
        "payload": {
            "planId": "cut-paste-plan",
            "itemIds": ["original-task-a", "original-task-b"],
            "completedParentIds": ["morning-block"]
        }
    })
}

fn paste_tasks_operation() -> Value {
    json!({
        "id": "desktop-paste-operation",
        "deviceId": "desktop",
        "sequence": 2,
        "type": "paste_plan_items",
        "timestamp": "2026-08-27T18:00:01.000Z",
        "payload": {
            "planId": "cut-paste-plan",
            "targetId": "evening-block",
            "placement": "inside",
            "items": [{
                "id": "pasted-task-a",
                "text": "Synthetic moved task A",
                "html": "Synthetic moved task A",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }, {
                "id": "pasted-task-b",
                "text": "Synthetic moved task B",
                "html": "Synthetic moved task B",
                "done": false,
                "startMinutes": null,
                "endMinutes": null,
                "children": []
            }]
        }
    })
}

fn cross_day_cut_paste_state(device_id: &str) -> Value {
    let mut fixture = cut_paste_state(device_id);
    fixture["plans"][0]["items"][0]["children"]
        .as_array_mut()
        .expect("source children")
        .push(json!({
            "id": "original-task-c",
            "text": "Synthetic moved task C",
            "html": "Synthetic moved task C",
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": []
        }));
    fixture["plans"].as_array_mut().expect("plans").push(json!({
        "id": "tomorrow-plan",
        "date": "2026-08-28",
        "title": "Friday",
        "dailyReminder": "",
        "generatedFromTemplateId": null,
        "createdAt": "2026-08-27T08:00:00.000Z",
        "items": [{
            "id": "tomorrow-anchor",
            "text": "Tomorrow anchor",
            "html": "Tomorrow anchor",
            "done": true,
            "startMinutes": null,
            "endMinutes": null,
            "children": []
        }]
    }));
    fixture
}

fn cross_day_cut_operation() -> Value {
    json!({
        "id": "desktop-cross-day-cut-operation",
        "deviceId": "desktop",
        "sequence": 1,
        "type": "delete_plan_items",
        "timestamp": "2026-08-27T18:00:00.000Z",
        "payload": {
            "planId": "cut-paste-plan",
            "itemIds": ["original-task-a", "original-task-b", "original-task-c"],
            "completedParentIds": ["morning-block"]
        }
    })
}

fn cross_day_paste_operation() -> Value {
    let item = |suffix: &str| {
        json!({
            "id": format!("cross-day-pasted-task-{suffix}"),
            "text": format!("Synthetic moved task {}", suffix.to_uppercase()),
            "html": format!("Synthetic moved task {}", suffix.to_uppercase()),
            "done": false,
            "startMinutes": null,
            "endMinutes": null,
            "children": []
        })
    };
    json!({
        "id": "desktop-cross-day-paste-operation",
        "deviceId": "desktop",
        "sequence": 2,
        "type": "paste_plan_items",
        "timestamp": "2026-08-27T18:00:01.000Z",
        "payload": {
            "planId": "tomorrow-plan",
            "targetId": "tomorrow-anchor",
            "placement": "after",
            "items": [item("a"), item("b"), item("c")]
        }
    })
}

fn plan_item_ids(items: &Value, ids: &mut Vec<String>) {
    for item in items.as_array().expect("plan items") {
        ids.push(item["id"].as_str().expect("plan item id").to_string());
        plan_item_ids(&item["children"], ids);
    }
}

#[test]
fn the_v3_http_client_bootstraps_then_sends_only_incremental_operations() {
    let relay = ReferenceRelay::start();
    let sa = Scratch::new("http-a");
    let sb = Scratch::new("http-b");
    let mut a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let key = SyncKey::generate();

    let bootstrap = relay_client::sync_once(
        &a,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert!(bootstrap.checkpoint_committed);
    let joined = relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert!(joined.state_changed);
    assert_eq!(
        domain(&read_app_state_from_database(&a).unwrap().unwrap()),
        domain(&read_app_state_from_database(&b).unwrap().unwrap())
    );

    persist_operation_to_database(
        &mut a,
        &set_active_plan_date_op(
            "http-increment",
            "device-A",
            1,
            "2026-08-01T12:00:00Z",
            "2027-08-01",
        ),
    )
    .unwrap();
    let pushed = relay_client::sync_once(
        &a,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(pushed.pushed_operations, 1);
    assert!(!pushed.checkpoint_committed);

    let pulled = relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(pulled.pulled_operations, 1);
    assert_eq!(
        read_app_state_from_database(&b).unwrap().unwrap()["activePlanDate"],
        "2027-08-01",
    );
    let redundant = relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(redundant.pulled_operations, 0);
    assert_eq!(redundant.pushed_operations, 0);
}

#[test]
fn android_relay_catchup_does_not_duplicate_tasks_cut_and_pasted_on_desktop() {
    let relay = ReferenceRelay::start();
    let desktop_scratch = Scratch::new("cut-paste-relay-desktop");
    let android_scratch = Scratch::new("cut-paste-relay-android");
    let mut desktop = open_seeded(
        &desktop_scratch.path,
        "cut-paste-desktop-key",
        &cut_paste_state("desktop"),
    );
    let android = open_seeded(
        &android_scratch.path,
        "cut-paste-android-key",
        &state("android", json!([])),
    );
    enable_primary(&desktop).unwrap();
    enable_joiner(&android).unwrap();
    let key = SyncKey::generate();

    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    relay_client::sync_once(
        &android,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();

    // Force the cut and paste through separate relay passes, which is the most
    // failure-prone form of the reported action. The delayed Android replica
    // receives both only after the desktop has uploaded the second batch.
    persist_operation_to_database(&mut desktop, &cut_tasks_operation()).unwrap();
    let cut_push = relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(cut_push.pushed_operations, 1);

    persist_operation_to_database(&mut desktop, &paste_tasks_operation()).unwrap();
    let paste_push = relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(paste_push.pushed_operations, 1);

    drop(android);
    let android = open_database_at(
        &android_scratch.path,
        &test_database_key("cut-paste-android-key"),
    )
    .unwrap();
    let caught_up = relay_client::sync_once(
        &android,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(caught_up.pulled_operations, 2);

    let android_state = read_app_state_from_database(&android).unwrap().unwrap();
    let mut ids = Vec::new();
    plan_item_ids(&android_state["plans"][0]["items"], &mut ids);
    assert!(!ids.iter().any(|id| id.starts_with("original-task-")));
    assert!(ids.contains(&"pasted-task-a".to_string()));
    assert!(ids.contains(&"pasted-task-b".to_string()));
    assert_eq!(
        android_state["plans"][0]["items"][0]["done"],
        true,
        "cutting the unfinished children completed their now-empty parent in the live desktop state; replay must preserve that state change",
    );

    // A second app restart and a reverse-direction sync must be a no-op. This
    // catches stale Android state being uploaded back to the desktop later.
    drop(android);
    let android = open_database_at(
        &android_scratch.path,
        &test_database_key("cut-paste-android-key"),
    )
    .unwrap();
    let redundant = relay_client::sync_once(
        &android,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(redundant.pulled_operations, 0);
    assert_eq!(redundant.pushed_operations, 0);
    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(
        domain(&read_app_state_from_database(&desktop).unwrap().unwrap()),
        domain(&read_app_state_from_database(&android).unwrap().unwrap())
    );
}

#[test]
fn delayed_replica_does_not_restore_tasks_cut_and_pasted_to_another_day() {
    let relay = ReferenceRelay::start();
    let desktop_scratch = Scratch::new("cross-day-cut-paste-relay-desktop");
    let replica_scratch = Scratch::new("cross-day-cut-paste-relay-replica");
    let mut desktop = open_seeded(
        &desktop_scratch.path,
        "cross-day-cut-paste-desktop-key",
        &cross_day_cut_paste_state("desktop"),
    );
    let replica = open_seeded(
        &replica_scratch.path,
        "cross-day-cut-paste-replica-key",
        &state("replica", json!([])),
    );
    enable_primary(&desktop).unwrap();
    enable_joiner(&replica).unwrap();
    let key = SyncKey::generate();

    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    relay_client::sync_once(
        &replica,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();

    persist_operation_to_database(&mut desktop, &cross_day_cut_operation()).unwrap();
    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    persist_operation_to_database(&mut desktop, &cross_day_paste_operation()).unwrap();
    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();

    drop(replica);
    let replica = open_database_at(
        &replica_scratch.path,
        &test_database_key("cross-day-cut-paste-replica-key"),
    )
    .unwrap();
    let caught_up = relay_client::sync_once(
        &replica,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(caught_up.pulled_operations, 2);

    for connection in [&desktop, &replica] {
        let state = read_app_state_from_database(connection).unwrap().unwrap();
        let source = state["plans"]
            .as_array()
            .unwrap()
            .iter()
            .find(|plan| plan["id"] == "cut-paste-plan")
            .unwrap();
        let target = state["plans"]
            .as_array()
            .unwrap()
            .iter()
            .find(|plan| plan["id"] == "tomorrow-plan")
            .unwrap();
        let mut source_ids = Vec::new();
        let mut target_ids = Vec::new();
        plan_item_ids(&source["items"], &mut source_ids);
        plan_item_ids(&target["items"], &mut target_ids);
        assert!(!source_ids.iter().any(|id| id.starts_with("original-task-")));
        assert_eq!(
            target_ids
                .iter()
                .filter(|id| id.starts_with("cross-day-pasted-task-"))
                .count(),
            3
        );
        assert_eq!(source["items"][0]["done"], true);
    }

    drop(replica);
    let replica = open_database_at(
        &replica_scratch.path,
        &test_database_key("cross-day-cut-paste-replica-key"),
    )
    .unwrap();
    let restarted = relay_client::sync_once(
        &replica,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(restarted.pulled_operations, 0);
    assert_eq!(restarted.pushed_operations, 0);
    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(
        domain(&read_app_state_from_database(&desktop).unwrap().unwrap()),
        domain(&read_app_state_from_database(&replica).unwrap().unwrap())
    );
}

#[test]
fn task_typed_on_android_before_initial_catchup_survives_the_baseline_replay() {
    let primary_scratch = Scratch::new("pre-catchup-primary");
    let android_scratch = Scratch::new("pre-catchup-android");
    let primary = open_seeded(
        &primary_scratch.path,
        "pre-catchup-primary-key",
        &cut_paste_state("desktop"),
    );
    let mut android = open_seeded(
        &android_scratch.path,
        "pre-catchup-android-key",
        &state("android", json!([])),
    );
    enable_primary(&primary).unwrap();
    enable_joiner(&android).unwrap();

    // The plan is not materialized on the joining database yet, so the native
    // write is initially a no-op in the domain tables. Its durable operation
    // must still replay after the incoming baseline and create the task.
    persist_operation_to_database(
        &mut android,
        &json!({
            "id": "android-pre-catchup-add",
            "deviceId": "android",
            "sequence": 1,
            "type": "add_plan_item",
            "timestamp": "2026-08-27T17:59:59.000Z",
            "payload": {
                "planId": "cut-paste-plan",
                "parentId": null,
                "item": {
                    "id": "android-pre-catchup-task",
                    "text": "Typed before catch-up finished",
                    "html": "Typed before catch-up finished",
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }
            }
        }),
    )
    .unwrap();
    assert!(
        read_app_state_from_database(&android).unwrap().unwrap()["plans"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let primary = TestStore::new(primary);
    let android = TestStore::new(android);
    exchange(&android, &primary, &SyncKey::generate());

    for device in [&primary, &android] {
        let state = device.state();
        let mut ids = Vec::new();
        plan_item_ids(&state["plans"][0]["items"], &mut ids);
        assert!(ids.contains(&"android-pre-catchup-task".to_string()));
    }
    assert_eq!(domain(&primary.state()), domain(&android.state()));
}

#[test]
fn delayed_relay_requests_preserve_edits_written_during_cut_paste_catchup() {
    let relay = ReferenceRelay::start_with_delay(120);
    let desktop_scratch = Scratch::new("delayed-cut-paste-desktop");
    let android_scratch = Scratch::new("delayed-cut-paste-android");
    let mut desktop = open_seeded(
        &desktop_scratch.path,
        "delayed-cut-paste-desktop-key",
        &cut_paste_state("desktop"),
    );
    let android = open_seeded(
        &android_scratch.path,
        "delayed-cut-paste-android-key",
        &state("android", json!([])),
    );
    enable_primary(&desktop).unwrap();
    enable_joiner(&android).unwrap();
    let key = SyncKey::generate();

    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    relay_client::sync_once(
        &android,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    drop(android);

    persist_operation_to_database(&mut desktop, &cut_tasks_operation()).unwrap();
    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();

    // Start Android's catch-up and deliberately write through another real
    // SQLCipher connection while its first delayed manifest is in flight. This
    // is the native equivalent of typing before the sync indicator finishes.
    let android_path = android_scratch.path.clone();
    let android_database_key = test_database_key("delayed-cut-paste-android-key");
    let android_sync_path = android_path.clone();
    let android_sync_key = android_database_key.clone();
    let relay_url = relay.url.clone();
    let sync_key = key.clone();
    let android_sync = std::thread::spawn(move || {
        let connection = open_database_at(&android_sync_path, &android_sync_key).unwrap();
        relay_client::sync_once(
            &connection,
            &relay_url,
            &sync_key,
            relay_client::SyncOptions::foreground(true),
        )
        .unwrap()
    });
    std::thread::sleep(Duration::from_millis(30));
    let mut android_writer = open_database_at(&android_path, &android_database_key).unwrap();
    persist_operation_to_database(
        &mut android_writer,
        &json!({
            "id": "android-inflight-add-operation",
            "deviceId": "android",
            "sequence": 1,
            "type": "add_plan_item",
            "timestamp": "2026-08-27T18:00:00.500Z",
            "payload": {
                "planId": "cut-paste-plan",
                "parentId": null,
                "item": {
                    "id": "android-inflight-task",
                    "text": "Synthetic task typed during delayed catch-up",
                    "html": "Synthetic task typed during delayed catch-up",
                    "done": false,
                    "startMinutes": null,
                    "endMinutes": null,
                    "children": []
                }
            }
        }),
    )
    .unwrap();
    drop(android_writer);

    // The paste begins on the desktop while Android's original request is
    // still delayed. The exact response interleaving is intentionally left to
    // the real HTTP server; repeated passes below must converge from either
    // ordering.
    persist_operation_to_database(&mut desktop, &paste_tasks_operation()).unwrap();
    relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    android_sync.join().unwrap();

    // Restart Android, then alternate foreground passes to model later app
    // opens and prove that neither an old location nor the in-flight edit can
    // disappear or be uploaded back as stale state.
    for _ in 0..3 {
        let android = open_database_at(&android_path, &android_database_key).unwrap();
        relay_client::sync_once(
            &android,
            &relay.url,
            &key,
            relay_client::SyncOptions::foreground(true),
        )
        .unwrap();
        drop(android);
        relay_client::sync_once(
            &desktop,
            &relay.url,
            &key,
            relay_client::SyncOptions::foreground(true),
        )
        .unwrap();
    }

    let android = open_database_at(&android_path, &android_database_key).unwrap();
    let desktop_state = read_app_state_from_database(&desktop).unwrap().unwrap();
    let android_state = read_app_state_from_database(&android).unwrap().unwrap();
    for state in [&desktop_state, &android_state] {
        let mut ids = Vec::new();
        plan_item_ids(&state["plans"][0]["items"], &mut ids);
        assert!(!ids.iter().any(|id| id.starts_with("original-task-")));
        assert!(ids.contains(&"pasted-task-a".to_string()));
        assert!(ids.contains(&"pasted-task-b".to_string()));
        assert!(ids.contains(&"android-inflight-task".to_string()));
    }
    assert_eq!(domain(&desktop_state), domain(&android_state));
    assert_eq!(
        local_op_ids(&desktop).unwrap(),
        local_op_ids(&android).unwrap()
    );
}

#[test]
#[ignore = "large synthetic relay performance profile run explicitly in CI"]
fn a_large_workspace_receives_two_long_duration_tasks_over_the_relay() {
    let relay = ReferenceRelay::start();
    let desktop_scratch = Scratch::new("large-relay-desktop");
    let android_scratch = Scratch::new("large-relay-android");
    let total_started = std::time::Instant::now();
    let desktop = open_seeded(
        &desktop_scratch.path,
        "large-relay-desktop-key",
        &large_workspace_state("desktop-device"),
    );
    let mut android = open_seeded(
        &android_scratch.path,
        "large-relay-android-key",
        &state("android-device", json!([])),
    );
    enable_primary(&desktop).unwrap();
    enable_joiner(&android).unwrap();
    let seeded_ms = total_started.elapsed().as_millis();
    let key = SyncKey::generate();

    let bootstrap_started = std::time::Instant::now();
    let desktop_bootstrap = relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert!(desktop_bootstrap.checkpoint_committed);
    let android_bootstrap = relay_client::sync_once(
        &android,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert!(android_bootstrap.state_changed);
    let bootstrap_ms = bootstrap_started.elapsed().as_millis();

    for (sequence, (id, text, start_minutes, end_minutes)) in [
        (
            "relay-long-task-1",
            "Synthetic twelve-hour task",
            0,
            12 * 60,
        ),
        (
            "relay-long-task-2",
            "Synthetic almost-all-day task",
            12 * 60,
            36 * 60 - 1,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        persist_operation_to_database(
            &mut android,
            &json!({
                "id": format!("relay-long-task-op-{sequence}"),
                "deviceId": "android-device",
                "sequence": sequence + 1,
                "timestamp": format!("2026-08-15T12:00:0{sequence}.000Z"),
                "type": "add_plan_item",
                "payload": {
                    "planId": "relay-fixture-plan-0",
                    "parentId": Value::Null,
                    "item": {
                        "id": id,
                        "text": text,
                        "html": text,
                        "done": false,
                        "startMinutes": start_minutes,
                        "endMinutes": end_minutes,
                        "children": [],
                    }
                }
            }),
        )
        .unwrap();
    }

    let push_started = std::time::Instant::now();
    let pushed = relay_client::sync_once(
        &android,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    let android_push_ms = push_started.elapsed().as_millis();
    assert_eq!(pushed.pushed_operations, 2);

    let pull_started = std::time::Instant::now();
    let pulled = relay_client::sync_once(
        &desktop,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    let desktop_pull_ms = pull_started.elapsed().as_millis();
    assert_eq!(pulled.pulled_operations, 2);
    assert!(pulled.state_changed);

    let desktop_state = read_app_state_from_database(&desktop).unwrap().unwrap();
    let target_items = desktop_state["plans"]
        .as_array()
        .and_then(|plans| {
            plans
                .iter()
                .find(|plan| plan["id"] == "relay-fixture-plan-0")
        })
        .and_then(|plan| plan["items"].as_array())
        .unwrap();
    assert!(target_items
        .iter()
        .any(|item| item["id"] == "relay-long-task-1"));
    assert!(target_items
        .iter()
        .any(|item| item["id"] == "relay-long-task-2"));
    assert!(
        desktop_pull_ms.saturating_mul(10) < bootstrap_ms,
        "two appended relay tasks took {desktop_pull_ms} ms after a {bootstrap_ms} ms full bootstrap"
    );

    eprintln!(
        "BALANCE_RELAY_LARGE_TASK_PROFILE: {}",
        json!({
            "fixturePlans": 365,
            "fixturePlanItems": 7300,
            "seedAndCheckpointMs": seeded_ms,
            "bootstrapMs": bootstrap_ms,
            "androidPushMs": android_push_ms,
            "desktopPullMs": desktop_pull_ms,
            "totalMs": total_started.elapsed().as_millis(),
        })
    );
}

#[test]
fn a_large_relay_bootstrap_finishes_in_background_and_foreground() {
    let relay = ReferenceRelay::start();
    let sa = Scratch::new("large-http-a");
    let sb = Scratch::new("large-http-b");

    // Synthetic, high-entropy text keeps the encrypted checkpoint above the
    // Android background budget after compression without touching user data.
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut random_state = 0x1234_5678_9abc_def0_u64;
    let large_title = (0..10 * 1024 * 1024)
        .map(|_| {
            random_state ^= random_state << 13;
            random_state ^= random_state >> 7;
            random_state ^= random_state << 17;
            alphabet[(random_state as usize) & 63] as char
        })
        .collect::<String>();
    let mut primary_state = state("device-A", json!([]));
    primary_state["notes"] = json!([{
        "id": "large-note",
        "title": large_title,
        "items": [],
        "createdAt": "created",
        "updatedAt": "updated"
    }]);

    let a = open_seeded(&sa.path, "key-a", &primary_state);
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let key = SyncKey::generate();

    let uploaded = relay_client::sync_once(
        &a,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert!(uploaded.checkpoint_committed);

    let background = relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::background(),
    )
    .unwrap();
    assert!(background.pulled_operations > 0);
    assert_eq!(
        domain(&read_app_state_from_database(&b).unwrap().unwrap()),
        domain(&read_app_state_from_database(&a).unwrap().unwrap())
    );

    // Foreground status permits both large downloads and safe compare-and-swap
    // relay compaction, regardless of which device originally created the room.
    let joined = relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(joined.pulled_operations, 0);
    assert_eq!(
        domain(&read_app_state_from_database(&a).unwrap().unwrap()),
        domain(&read_app_state_from_database(&b).unwrap().unwrap())
    );
}

#[test]
fn background_sync_advances_through_more_than_one_pass_of_small_batches() {
    let relay = ReferenceRelay::start();
    let primary_scratch = Scratch::new("background-prefix-primary");
    let joiner_scratch = Scratch::new("background-prefix-joiner");
    let mut primary = open_seeded(
        &primary_scratch.path,
        "background-prefix-primary-key",
        &state("device-A", json!([])),
    );
    let mut joiner = open_seeded(
        &joiner_scratch.path,
        "background-prefix-joiner-key",
        &state("device-B", json!([])),
    );
    enable_primary(&primary).unwrap();
    enable_joiner(&joiner).unwrap();
    let key = SyncKey::generate();

    relay_client::sync_once(
        &primary,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    for sequence in 1..=70 {
        persist_operation_to_database(
            &mut primary,
            &set_active_plan_date_op(
                &format!("background-prefix-op-{sequence}"),
                "device-A",
                sequence,
                &format!("2026-08-17T01:{:02}:00.000Z", sequence % 60),
                &format!("2026-09-{:02}", sequence % 28 + 1),
            ),
        )
        .unwrap();
        relay_client::sync_once(
            &primary,
            &relay.url,
            &key,
            relay_client::SyncOptions::foreground(true),
        )
        .unwrap();
    }

    // A newer local edit makes every delayed remote batch out of order. The
    // background path must merge its bounded prefix together rather than
    // rebuilding the database once per batch.
    persist_operation_to_database(
        &mut joiner,
        &set_active_plan_date_op(
            "background-prefix-joiner-op",
            "device-B",
            1,
            "2026-12-31T23:59:00.000Z",
            "2026-12-31",
        ),
    )
    .unwrap();

    let first = relay_client::sync_once(
        &joiner,
        &relay.url,
        &key,
        relay_client::SyncOptions::background(),
    )
    .unwrap();
    assert_eq!(first.pulled_operations, 64);

    let second = relay_client::sync_once(
        &joiner,
        &relay.url,
        &key,
        relay_client::SyncOptions::background(),
    )
    .unwrap();
    assert_eq!(second.pulled_operations, 7);

    relay_client::sync_once(
        &primary,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert_eq!(
        domain(&read_app_state_from_database(&primary).unwrap().unwrap()),
        domain(&read_app_state_from_database(&joiner).unwrap().unwrap())
    );
}

/// One operation far larger than a relay batch: travels as an asset when the
/// relay supports them, or is promoted to a checkpoint on an older relay.
fn send_one_oversized_operation(relay: &ReferenceRelay) -> (relay_client::SyncPassResult, String) {
    let sa = Scratch::new("large-joiner-a");
    let sb = Scratch::new("large-joiner-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let mut b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let key = SyncKey::generate();

    relay_client::sync_once(
        &a,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();

    let mut random = vec![0_u8; 800 * 1024];
    rand::rngs::OsRng.fill_bytes(&mut random);
    let large_value = hex(&random);
    persist_operation_to_database(
        &mut b,
        &set_active_plan_date_op(
            "large-joiner-operation",
            "device-B",
            1,
            "2026-08-14T12:00:00Z",
            &large_value,
        ),
    )
    .unwrap();

    let sent = relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();

    let received = relay_client::sync_once(
        &a,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert!(received.state_changed);
    assert_eq!(
        read_app_state_from_database(&a).unwrap().unwrap()["activePlanDate"],
        large_value,
    );
    (sent, large_value)
}

#[test]
fn one_oversized_operation_travels_as_an_asset_without_a_checkpoint() {
    let relay = ReferenceRelay::debug();
    let (sent, _) = send_one_oversized_operation(&relay);
    assert!(!sent.checkpoint_committed);
    assert_eq!(sent.pushed_operations, 1);
    let assets = relay.assets();
    assert_eq!(assets.len(), 1, "{assets:?}");
    assert!(assets[0].2);
}

#[test]
fn a_foreground_joiner_promotes_one_oversized_operation_on_an_older_relay() {
    let relay = ReferenceRelay::legacy();
    let (sent, _) = send_one_oversized_operation(&relay);
    assert!(sent.checkpoint_committed);
    assert!(relay.assets().is_empty());
}

#[test]
fn a_foreground_joiner_compacts_an_accumulated_generation() {
    let relay = ReferenceRelay::start();
    let sa = Scratch::new("generation-uploader");
    let sb = Scratch::new("generation-compactor");
    let mut a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let key = SyncKey::generate();

    relay_client::sync_once(
        &a,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();

    // Model the original coordinator being unavailable for compaction while
    // another device steadily fills the relay generation with valid deltas.
    // The relay begins recommending compaction at 128 batches.
    for sequence in 1..=128 {
        let date = format!("generation-value-{sequence}");
        persist_operation_to_database(
            &mut a,
            &set_active_plan_date_op(
                &format!("generation-op-{sequence}"),
                "device-A",
                sequence,
                "2026-08-14T12:00:00Z",
                &date,
            ),
        )
        .unwrap();
        relay_client::sync_once(
            &a,
            &relay.url,
            &key,
            relay_client::SyncOptions::foreground(false),
        )
        .unwrap();
    }

    let compacted = relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap();
    assert!(compacted.checkpoint_committed);
    assert_eq!(compacted.pulled_operations, 128);
    assert_eq!(
        read_app_state_from_database(&b).unwrap().unwrap()["activePlanDate"],
        "generation-value-128",
    );
}

// ---------------------------------------------------------------------------
// 1. First sync over a real socket
// ---------------------------------------------------------------------------

#[test]
fn first_sync_converges_and_the_joiner_keeps_its_own_device_id() {
    let sa = Scratch::new("prim");
    let sb = Scratch::new("join");

    // Primary (Mac) has real data; joiner (phone) has its own different data.
    let a = open_seeded(
        &sa.path,
        "key-a",
        &state("device-A", json!([{ "id": "n1", "title": "Read" }])),
    );
    let b = open_seeded(
        &sb.path,
        "key-b",
        &state("device-B", json!([{ "id": "nx", "title": "PhoneJunk" }])),
    );
    enable_primary(&a).expect("enable primary");
    enable_joiner(&b).expect("enable joiner");

    let a = TestStore::new(a);
    let b = TestStore::new(b);

    // The joiner's local data is cleared, ready to adopt the primary's.
    assert_eq!(b.state()["notes"], json!([]), "joiner cleared its own data");

    exchange(&b, &a, &SyncKey::generate());

    assert_eq!(
        domain(&a.state()),
        domain(&b.state()),
        "joiner adopted the primary's state"
    );
    assert_eq!(b.state()["notes"], json!([{ "id": "n1", "title": "Read" }]));
    assert_eq!(
        a.read(|conn| state_hash(conn, &MATERIALIZED_TABLES).unwrap()),
        b.read(|conn| state_hash(conn, &MATERIALIZED_TABLES).unwrap()),
        "materialized tables are byte-identical"
    );
    // Device identity stays local — the joiner keeps its own deviceId.
    assert_eq!(b.state()["deviceId"], "device-B");
    assert_eq!(a.operation_ids(), b.operation_ids());

    // The real tables were never restructured: plan_items still has the integer
    // `position` column (no `position_key`), proving the app schema is intact.
    let columns: Vec<String> = b.read(|conn| {
        let mut stmt = conn.prepare("PRAGMA table_info(plan_items)").unwrap();
        let names = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        names
    });
    assert!(
        columns.iter().any(|column| column == "position"),
        "integer position column preserved"
    );
    assert!(
        !columns.iter().any(|column| column == "position_key"),
        "no destructive migration happened"
    );
}

#[test]
fn project_check_ins_converge_between_devices() {
    let sa = Scratch::new("projects-a");
    let sb = Scratch::new("projects-b");
    let mut initial = state("device-A", json!([]));
    initial["projects"] = json!([{"id": "project-test", "name": "Synthetic garden"}]);
    initial["projectCheckIns"] = json!([]);
    let a = open_seeded(&sa.path, "key-a", &initial);
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let entry = json!({"id": "checkin-test", "projectId": "project-test", "progress": 35, "heart": 80, "createdAt": "2026-09-07T12:00:00Z"});
    let mut connection = open_database_at(&sa.path, &test_database_key("key-a")).unwrap();
    persist_operation_to_database(&mut connection, &json!({
        "id": "project-checkin-op", "deviceId": "device-A", "sequence": 1,
        "type": "check_in_project", "timestamp": "2026-09-07T12:00:00Z",
        "payload": {"projectId": "project-test", "entityChanges": {
            "version": 1, "upserts": [{"collection": "projectCheckIns", "key": "checkin-test", "position": 0, "value": entry}], "deletes": []
        }}
    })).unwrap();
    drop(connection);
    let a = TestStore::new(open_database_at(&sa.path, &test_database_key("key-a")).unwrap());
    let b = TestStore::new(b);
    exchange(&b, &a, &SyncKey::generate());
    assert_eq!(b.state()["projects"], initial["projects"]);
    assert_eq!(b.state()["projectCheckIns"], json!([entry]));
}

#[test]
fn v4_entity_delta_converges_without_replicating_unrelated_entities() {
    let sa = Scratch::new("entity-delta-a");
    let sb = Scratch::new("entity-delta-b");
    let sentinel = "UNRELATED-SYNC-SENTINEL-".repeat(4_000);
    let mut primary_state = state("device-A", json!([]));
    primary_state["notes"] = json!([
        { "id": "edited", "title": "Before", "items": [], "createdAt": "c", "updatedAt": "u" },
        { "id": "unrelated", "title": sentinel, "items": [], "createdAt": "c", "updatedAt": "u" }
    ]);
    let a = open_seeded(&sa.path, "key-a", &primary_state);
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let mut operation_connection = open_database_at(&sa.path, &test_database_key("key-a")).unwrap();
    persist_operation_to_database(
        &mut operation_connection,
        &json!({
            "id": "v4-note-delta", "deviceId": "device-A", "sequence": 1,
            "type": "rename_note", "timestamp": "2026-08-12T12:00:00Z",
            "payload": {
                "noteId": "edited", "title": "After",
                "entityChanges": {
                    "version": 1,
                    "upserts": [{
                        "collection": "notes", "key": "edited", "position": 0,
                        "value": { "id": "edited", "title": "After", "items": [], "createdAt": "c", "updatedAt": "v" }
                    }],
                    "deletes": []
                }
            }
        }),
    )
    .unwrap();
    let payload: String = operation_connection
        .query_row(
            "select payload_json from operations where id = 'v4-note-delta'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!payload.contains("UNRELATED-SYNC-SENTINEL"));
    drop(operation_connection);

    let a = TestStore::new(open_database_at(&sa.path, &test_database_key("key-a")).unwrap());
    let b = TestStore::new(b);
    exchange(&b, &a, &SyncKey::generate());
    assert_eq!(domain(&a.state()), domain(&b.state()));
    assert_eq!(b.state()["notes"][0]["title"], "After");
    assert_eq!(b.state()["notes"][1]["title"], sentinel);
}

#[test]
fn archived_list_item_and_deletion_day_converge() {
    let sa = Scratch::new("list-archive-a");
    let sb = Scratch::new("list-archive-b");
    let active_item = json!({
        "id": "list-item-milk",
        "text": "Milk",
        "html": "Milk",
        "probability": 100,
        "children": []
    });
    let mut primary_state = state("device-A", json!([]));
    primary_state["listTemplates"] = json!([{
        "id": "list-template-groceries",
        "name": "Groceries",
        "maxExpectedWords": 0,
        "items": [active_item.clone()],
        "archivedItems": [],
        "createdAt": "2026-08-19T12:00:00Z",
        "updatedAt": "2026-08-19T12:00:00Z"
    }]);

    let a = open_seeded(&sa.path, "key-a", &primary_state);
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();

    let archived_template = json!({
        "id": "list-template-groceries",
        "name": "Groceries",
        "maxExpectedWords": 0,
        "items": [],
        "archivedItems": [{
            "id": "archived-list-item-milk",
            "item": active_item,
            "parentId": Value::Null,
            "position": 0,
            "archivedAt": "2026-08-20T06:30:00Z",
            "archivedDate": "2026-08-19"
        }],
        "createdAt": "2026-08-19T12:00:00Z",
        "updatedAt": "2026-08-20T06:30:00Z"
    });
    let mut operation_connection = open_database_at(&sa.path, &test_database_key("key-a")).unwrap();
    persist_operation_to_database(
        &mut operation_connection,
        &json!({
            "id": "archive-list-item", "deviceId": "device-A", "sequence": 1,
            "type": "delete_list_template_item", "timestamp": "2026-08-20T06:30:00Z",
            "payload": {
                "templateId": "list-template-groceries",
                "itemId": "list-item-milk",
                "entityChanges": {
                    "version": 1,
                    "upserts": [{
                        "collection": "listTemplates",
                        "key": "list-template-groceries",
                        "position": 0,
                        "value": archived_template
                    }],
                    "deletes": []
                }
            }
        }),
    )
    .unwrap();
    drop(operation_connection);

    let a = TestStore::new(open_database_at(&sa.path, &test_database_key("key-a")).unwrap());
    let b = TestStore::new(b);
    exchange(&b, &a, &SyncKey::generate());

    assert_eq!(domain(&a.state()), domain(&b.state()));
    assert_eq!(
        b.state()["listTemplates"][0]["archivedItems"][0]["archivedDate"],
        "2026-08-19"
    );
    assert_eq!(
        b.state()["listTemplates"][0]["archivedItems"][0]["item"]["text"],
        "Milk"
    );
}

// ---------------------------------------------------------------------------
// 2. Re-sync is a no-op
// ---------------------------------------------------------------------------

#[test]
fn a_second_sync_with_no_new_operations_merges_nothing() {
    let sa = Scratch::new("idem-a");
    let sb = Scratch::new("idem-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let key = SyncKey::generate();

    exchange(&b, &a, &key);
    assert_eq!(b.merged(), 1, "joiner adopts the primary's baseline op");
    assert_eq!(a.merged(), 0);

    a.reset_merged();
    b.reset_merged();
    exchange(&b, &a, &key);
    assert_eq!(a.merged(), 0, "nothing new to insert");
    assert_eq!(b.merged(), 0, "nothing new to insert");
    assert_eq!(a.operation_ids(), b.operation_ids());
}

// ---------------------------------------------------------------------------
// 3. Edits made on both sides between syncs
// ---------------------------------------------------------------------------

#[test]
fn operations_created_on_both_devices_between_syncs_all_propagate() {
    let sa = Scratch::new("both-a");
    let sb = Scratch::new("both-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let key = SyncKey::generate();

    exchange(&b, &a, &key);

    // Each device edits independently while offline from the other.
    a.write(|conn| {
        persist_operation_to_database(
            conn,
            &set_active_plan_date_op(
                "op-a-1",
                "device-A",
                1,
                "2026-06-23T12:00:00.000Z",
                "2027-01-01",
            ),
        )
        .unwrap()
    });
    b.write(|conn| {
        persist_operation_to_database(
            conn,
            &set_active_plan_date_op(
                "op-b-1",
                "device-B",
                1,
                "2026-06-23T13:00:00.000Z",
                "2028-02-02",
            ),
        )
        .unwrap()
    });

    a.reset_merged();
    b.reset_merged();
    exchange(&a, &b, &key);

    assert_eq!(a.merged(), 1, "A receives B's op");
    assert_eq!(b.merged(), 1, "B receives A's op");
    assert_eq!(a.operation_ids(), b.operation_ids());
    // Both converge on the later edit — canonical order is by timestamp.
    assert_eq!(a.state()["activePlanDate"], "2028-02-02");
    assert_eq!(domain(&a.state()), domain(&b.state()));

    // A third sync changes nothing.
    a.reset_merged();
    b.reset_merged();
    exchange(&b, &a, &key);
    assert_eq!((a.merged(), b.merged()), (0, 0));
}

#[test]
fn task_created_on_phone_while_today_catches_up_survives_replay() {
    let sa = Scratch::new("today-catchup-a");
    let sb = Scratch::new("today-catchup-b");
    let mut initial = state("device-A", json!([]));
    initial["activePlanDate"] = json!("2026-08-20");
    initial["plans"] = json!([{
        "id": "today-plan",
        "date": "2026-08-20",
        "title": "Thursday",
        "dailyReminder": "",
        "generatedFromTemplateId": null,
        "createdAt": "2026-08-20T08:00:00Z",
        "items": []
    }]);
    let a = open_seeded(&sa.path, "key-a", &initial);
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let key = SyncKey::generate();
    exchange(&b, &a, &key);

    for sequence in 1..=12 {
        a.write(|conn| {
            persist_operation_to_database(
                conn,
                &json!({
                    "id": format!("desktop-catchup-op-{sequence}"),
                    "deviceId": "device-A",
                    "sequence": sequence,
                    "type": "add_plan_item",
                    "timestamp": format!("2026-08-20T08:00:{sequence:02}Z"),
                    "payload": {
                        "planId": "today-plan",
                        "parentId": null,
                        "item": {
                            "id": format!("desktop-catchup-task-{sequence}"),
                            "text": format!("Desktop backlog {sequence}"),
                            "html": format!("Desktop backlog {sequence}"),
                            "done": false,
                            "startMinutes": null,
                            "endMinutes": null,
                            "children": []
                        }
                    }
                }),
            )
            .unwrap()
        });
    }
    b.write(|conn| {
        persist_operation_to_database(
            conn,
            &json!({
                "id": "phone-during-catchup-op",
                "deviceId": "device-B",
                "sequence": 1,
                "type": "add_plan_item",
                "timestamp": "2026-08-20T08:00:06.500Z",
                "payload": {
                    "planId": "today-plan",
                    "parentId": null,
                    "item": {
                        "id": "phone-during-catchup-task",
                        "text": "Typed during catch-up",
                        "html": "Typed during catch-up",
                        "done": false,
                        "startMinutes": null,
                        "endMinutes": null,
                        "children": []
                    }
                }
            }),
        )
        .unwrap()
    });

    exchange(&b, &a, &key);

    for device in [&a, &b] {
        let state = device.state();
        let items = state["plans"][0]["items"].as_array().unwrap();
        assert_eq!(items.len(), 13);
        assert!(items
            .iter()
            .any(|item| item["id"] == "phone-during-catchup-task"));
    }
    assert_eq!(domain(&a.state()), domain(&b.state()));
}

#[test]
fn replicated_preferences_converge_and_survive_a_checkpoint() {
    let sa = Scratch::new("preferences-a");
    let sb = Scratch::new("preferences-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let key = SyncKey::generate();

    exchange(&b, &a, &key);
    a.write(|connection| {
        persist_operation_to_database(
            connection,
            &patch_preferences_op(
                "preferences-a-1",
                "device-A",
                1,
                "2026-08-15T12:00:00.000Z",
                json!({
                    "themeId": "midnight",
                    "completionCelebrationId": "deadline-goose",
                    "doneTintColor": "#123456",
                    "checkboxColor": "#abcdef",
                    "databaseLoadingMessages": ["One", "Two"],
                    "futurePreference": { "enabled": true }
                }),
            ),
        )
        .unwrap()
    });
    exchange(&b, &a, &key);

    let expected = json!({
        "themeId": "midnight",
        "randomThemeId": "iridescent",
        "randomThemeDate": "",
        "randomThemeStartDate": "",
        "completionCelebrationId": "deadline-goose",
        "doneTintColor": "#123456",
        "checkboxColor": "#abcdef",
        "databaseLoadingMessages": ["One", "Two"],
        "futurePreference": { "enabled": true }
    });
    assert_eq!(a.state()["preferences"], expected);
    assert_eq!(b.state()["preferences"], expected);

    a.read(|connection| checkpoint_operation_log(connection).unwrap());
    exchange(&b, &a, &key);
    assert_eq!(b.state()["preferences"], expected);
}

#[test]
fn daily_theme_registers_converge_independently_and_survive_a_checkpoint() {
    let sa = Scratch::new("day-themes-a");
    let sb = Scratch::new("day-themes-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let key = SyncKey::generate();

    exchange(&b, &a, &key);
    a.write(|connection| {
        persist_operation_to_database(
            connection,
            &patch_preferences_op(
                "day-theme-a-1",
                "device-A",
                1,
                "2026-08-24T20:00:00.000Z",
                json!({ "dayTheme/2026-08-24": "graphite" }),
            ),
        )
        .unwrap();
        persist_operation_to_database(
            connection,
            &patch_preferences_op(
                "day-theme-a-2",
                "device-A",
                2,
                "2026-08-25T20:00:00.000Z",
                json!({ "dayTheme/2026-08-25": "ocean" }),
            ),
        )
        .unwrap();
    });
    b.write(|connection| {
        persist_operation_to_database(
            connection,
            &patch_preferences_op(
                "day-theme-b-1",
                "device-B",
                1,
                "2026-08-24T21:00:00.000Z",
                json!({ "dayTheme/2026-08-24": "pink" }),
            ),
        )
        .unwrap();
        // Unknown IDs can be themes introduced by a newer app or retired
        // themes preserved for history. Older peers must relay them verbatim.
        persist_operation_to_database(
            connection,
            &patch_preferences_op(
                "day-theme-b-2",
                "device-B",
                2,
                "2026-08-26T21:00:00.000Z",
                json!({ "dayTheme/2026-08-26": "retired-theme" }),
            ),
        )
        .unwrap();
    });

    exchange(&a, &b, &key);
    for device in [&a, &b] {
        let state = device.state();
        assert_eq!(state["preferences"]["dayTheme/2026-08-24"], "pink");
        assert_eq!(state["preferences"]["dayTheme/2026-08-25"], "ocean");
        assert_eq!(state["preferences"]["dayTheme/2026-08-26"], "retired-theme");
    }

    a.read(|connection| checkpoint_operation_log(connection).unwrap());
    exchange(&b, &a, &key);
    assert_eq!(b.state()["preferences"]["dayTheme/2026-08-24"], "pink");
    assert_eq!(b.state()["preferences"]["dayTheme/2026-08-25"], "ocean");
    assert_eq!(
        b.state()["preferences"]["dayTheme/2026-08-26"],
        "retired-theme"
    );
}

#[test]
fn device_appearance_metadata_does_not_cross_the_sync_boundary() {
    let sa = Scratch::new("device-appearance-a");
    let sb = Scratch::new("device-appearance-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let key = SyncKey::generate();

    a.write(|connection| {
        set_metadata(connection, "device_appearance", r#"{"themeId":"graphite"}"#).unwrap()
    });
    b.write(|connection| {
        set_metadata(connection, "device_appearance", r#"{"themeId":"pink"}"#).unwrap()
    });
    exchange(&a, &b, &key);
    exchange(&b, &a, &key);

    assert_eq!(
        a.read(|connection| metadata_value(connection, "device_appearance").unwrap()),
        Some(r#"{"themeId":"graphite"}"#.to_string())
    );
    assert_eq!(
        b.read(|connection| metadata_value(connection, "device_appearance").unwrap()),
        Some(r#"{"themeId":"pink"}"#.to_string())
    );
}

// ---------------------------------------------------------------------------
// 4. Checkpoint propagation
// ---------------------------------------------------------------------------

#[test]
fn a_checkpoint_replaces_the_peers_old_operations_with_a_compact_frontier() {
    let sa = Scratch::new("ckpt-a");
    let sb = Scratch::new("ckpt-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let key = SyncKey::generate();

    exchange(&b, &a, &key);
    a.write(|conn| {
        persist_operation_to_database(
            conn,
            &set_active_plan_date_op(
                "op-a-1",
                "device-A",
                1,
                "2026-06-23T12:00:00.000Z",
                "2027-01-01",
            ),
        )
        .unwrap()
    });
    exchange(&b, &a, &key);
    let shared_ids = a.operation_ids();
    assert_eq!(shared_ids.len(), 2);
    assert_eq!(shared_ids, b.operation_ids());

    // The coordinator compacts: the whole log collapses into one checkpoint.
    let expected_state = a.state();
    a.read(|conn| checkpoint_operation_log(conn).unwrap());
    let checkpoint_ids = a.operation_ids();
    assert_eq!(checkpoint_ids.len(), 1, "log is now one baseline op");
    assert_eq!(a.state(), expected_state, "compaction preserves state");

    let checkpoint = a.read(|conn| ops_by_id(conn, &checkpoint_ids).unwrap())[0].clone();
    let payload = serde_json::from_str::<Value>(&checkpoint.payload_json).unwrap();
    assert_eq!(payload["frontiers"]["device-A"], 1);
    assert!(payload.get("legacyReplaces").is_none());
    assert!(payload.get("replaces").is_none());

    // The peer still holds the pre-checkpoint log; syncing must collapse it.
    a.reset_merged();
    b.reset_merged();
    exchange(&b, &a, &key);

    assert_eq!(
        a.merged(),
        0,
        "the stale ops are covered by the checkpoint, never re-added"
    );
    assert_eq!(b.merged(), 1, "the peer accepts only the checkpoint");
    assert_eq!(b.operation_ids(), checkpoint_ids);
    assert_eq!(domain(&a.state()), domain(&b.state()));
    assert_eq!(b.state()["activePlanDate"], "2027-01-01");

    // A third sync must not resurrect anything.
    a.reset_merged();
    b.reset_merged();
    exchange(&a, &b, &key);
    assert_eq!((a.merged(), b.merged()), (0, 0));
    assert_eq!(a.operation_ids(), checkpoint_ids);
    assert_eq!(b.operation_ids(), checkpoint_ids);
}

#[test]
fn an_incoming_checkpoint_prunes_only_the_local_history_it_covers() {
    let sa = Scratch::new("checkpoint-history-a");
    let sb = Scratch::new("checkpoint-history-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let mut b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    merge_and_rematerialize(&b, all_ops(&a).unwrap()).unwrap();

    persist_operation_to_database(
        &mut b,
        &set_active_plan_date_op(
            "op-b-1",
            "device-B",
            1,
            "2026-06-23T12:00:00.000Z",
            "2027-01-01",
        ),
    )
    .unwrap();
    merge_and_rematerialize(&a, all_ops(&b).unwrap()).unwrap();
    checkpoint_operation_log(&a).unwrap();
    let checkpoint = all_ops(&a).unwrap().into_iter().next().unwrap();

    // This edit was made after the coordinator's snapshot and must retain both
    // its replicated operation and its local undo entry.
    persist_operation_to_database(
        &mut b,
        &set_active_plan_date_op(
            "op-b-2",
            "device-B",
            2,
            "2026-06-23T12:01:00.000Z",
            "2027-01-02",
        ),
    )
    .unwrap();
    assert_eq!(merge_and_rematerialize(&b, vec![checkpoint]).unwrap(), 1);

    let operation_ids = local_op_ids(&b).unwrap();
    assert!(!operation_ids.contains(&"op-b-1".to_string()));
    assert!(operation_ids.contains(&"op-b-2".to_string()));
    let history: Vec<(String, i64)> = b
        .prepare("SELECT operation_id, sequence FROM history_entries ORDER BY sequence")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap();
    assert_eq!(history, vec![("op-b-2".to_string(), 2)]);
    assert_eq!(
        read_app_state_from_database(&b).unwrap().unwrap()["activePlanDate"],
        "2027-01-02"
    );
}

// ---------------------------------------------------------------------------
// 5. Stale peer re-offering frontier-covered operations
// ---------------------------------------------------------------------------

#[test]
fn frontier_covered_operations_are_not_re_accepted() {
    let scratch = Scratch::new("stale");
    let mut conn = open_seeded(&scratch.path, "key", &state("device-A", json!([])));
    enable_primary(&conn).unwrap();
    persist_operation_to_database(
        &mut conn,
        &set_active_plan_date_op(
            "op-doomed",
            "device-A",
            1,
            "2026-06-23T12:00:00.000Z",
            "2027-01-01",
        ),
    )
    .unwrap();

    let stale_ops = all_ops(&conn).unwrap();
    let expected_state = read_app_state_from_database(&conn).unwrap().unwrap();

    checkpoint_operation_log(&conn).unwrap();

    // Compacted operations received again must not resurrect old state.
    assert_eq!(merge_ops(&conn, &stale_ops).unwrap(), 0);
    assert_eq!(local_op_ids(&conn).unwrap().len(), 1);
    rematerialize(&conn).unwrap();
    assert_eq!(
        read_app_state_from_database(&conn).unwrap().unwrap(),
        expected_state,
        "compacted history cannot be resurrected"
    );
}

#[test]
fn a_checkpoint_refuses_to_compact_across_a_sequence_gap() {
    let scratch = Scratch::new("frontier-gap");
    let connection = open_seeded(&scratch.path, "key", &state("device-A", json!([])));
    enable_primary(&connection).unwrap();
    let sparse = Op {
        id: "device-b-sequence-2".into(),
        device_id: "device-B".into(),
        sequence: 2,
        op_type: "set_active_plan_date".into(),
        timestamp: "2026-08-01T12:00:00Z".into(),
        payload_json: json!({ "date": "2028-01-01" }).to_string(),
    };
    assert_eq!(
        merge_and_rematerialize(&connection, vec![sparse.clone()]).unwrap(),
        1
    );

    let state_before = read_app_state_from_database(&connection).unwrap().unwrap();
    let ids_before = local_op_ids(&connection).unwrap();
    let error = checkpoint_operation_log(&connection).unwrap_err();
    assert!(error.to_string().contains("sequence gaps"));
    assert_eq!(local_op_ids(&connection).unwrap(), ids_before);
    assert_eq!(
        read_app_state_from_database(&connection).unwrap().unwrap(),
        state_before
    );
}

#[test]
fn retired_checkpoint_and_snapshot_payloads_fail_closed() {
    let scratch = Scratch::new("retired-payloads");
    let connection = open_seeded(&scratch.path, "key", &state("device-A", json!([])));
    enable_primary(&connection).unwrap();
    let state_before = read_app_state_from_database(&connection).unwrap().unwrap();
    let ids_before = local_op_ids(&connection).unwrap();

    let retired_checkpoint = Op {
        id: "retired-checkpoint".into(),
        device_id: "device-B".into(),
        sequence: 0,
        op_type: "replace_full_state".into(),
        timestamp: "0000-00-00T00:00:00.000Z".into(),
        payload_json: json!({
            "state": state("device-B", json!([])),
            "replaces": ["old-operation"]
        })
        .to_string(),
    };
    assert!(merge_and_rematerialize(&connection, vec![retired_checkpoint]).is_err());

    let retired_snapshot = Op {
        id: "retired-snapshot".into(),
        device_id: "device-B".into(),
        sequence: 1,
        op_type: "replace_goal_data".into(),
        timestamp: "2026-08-16T00:00:00.000Z".into(),
        payload_json: json!({
            "goalData": { "goals": [], "goalCompletions": [] }
        })
        .to_string(),
    };
    assert!(merge_and_rematerialize(&connection, vec![retired_snapshot]).is_err());

    assert_eq!(local_op_ids(&connection).unwrap(), ids_before);
    assert_eq!(
        read_app_state_from_database(&connection).unwrap().unwrap(),
        state_before
    );
}

// ---------------------------------------------------------------------------
// Checkpoint mechanics (independent of the wire protocol)
// ---------------------------------------------------------------------------

#[test]
fn checkpoint_replays_exact_state_and_clears_accumulated_history() {
    let scratch = Scratch::new("checkpoint-state");
    let initial = json!({
        "schemaVersion": 1,
        "deviceId": "device-A",
        "localSequence": 0,
        "historyRevision": 0,
        "activePlanDate": "2026-07-29",
        "templates": [{
            "id": "template-1",
            "name": "Morning",
            "createdAt": "2026-07-29T08:00:00Z",
            "updatedAt": "2026-07-29T08:00:00Z",
            "items": [{
                "id": "template-item-1",
                "startMinutes": 480,
                "endMinutes": 510,
                "options": [{
                    "id": "template-option-1",
                    "text": "Breakfast",
                    "html": "<strong>Breakfast</strong>",
                    "probability": 100
                }],
                "children": []
            }]
        }],
        "plans": [{
            "id": "plan-1",
            "date": "2026-07-29",
            "title": "Tuesday",
            "dailyReminder": "Be kind",
            "generatedFromTemplateId": "template-1",
            "createdAt": "2026-07-29T08:00:00Z",
            "items": [{
                "id": "plan-item-1",
                "text": "Breakfast",
                "html": "<strong>Breakfast</strong>",
                "done": false,
                "startMinutes": 480,
                "endMinutes": 510,
                "children": []
            }]
        }],
        // Rows of the retired Goals feature stay stored for a later restore.
        "goals": [{ "id": "goal-1", "name": "Eat well" }],
        "goalCompletions": [{ "goalId": "goal-1", "date": "2026-07-29", "completed": true }],
        "listTemplates": [{
            "id": "list-template-1",
            "name": "Groceries",
            "createdAt": "2026-07-29T08:00:00Z",
            "updatedAt": "2026-07-29T08:00:00Z",
            "items": []
        }],
        "lists": [{
            "id": "list-1",
            "listTemplateId": "list-template-1",
            "date": "2026-07-29",
            "title": "Groceries",
            "createdAt": "2026-07-29T08:00:00Z",
            "updatedAt": "2026-07-29T08:00:00Z",
            "items": []
        }],
        "metrics": [{
            "id": "metric-1",
            "name": "Energy",
            "createdAt": "2026-07-29T08:00:00Z",
            "updatedAt": "2026-07-29T08:00:00Z",
            "questions": []
        }],
        "metricEntries": [{
            "id": "metric-entry-1",
            "metricId": "metric-1",
            "date": "2026-07-29",
            "createdAt": "2026-07-29T08:00:00Z",
            "updatedAt": "2026-07-29T08:00:00Z",
            "answers": []
        }],
        "operations": [],
    });
    let mut connection = open_seeded(&scratch.path, "key", &initial);
    enable_primary(&connection).unwrap();

    persist_operation_to_database(
        &mut connection,
        &json!({
            "id": "op-a-1",
            "deviceId": "device-A",
            "sequence": 1,
            "timestamp": "2026-07-29T09:00:00Z",
            "type": "patch_plan_item",
            "payload": {
                "planId": "plan-1",
                "itemId": "plan-item-1",
                "patch": { "done": true }
            }
        }),
    )
    .unwrap();
    persist_operation_to_database(
        &mut connection,
        &set_active_plan_date_op(
            "op-a-2",
            "device-A",
            2,
            "2026-07-29T09:01:00Z",
            "2026-07-30",
        ),
    )
    .unwrap();

    let before = read_app_state_from_database(&connection).unwrap().unwrap();
    let operations_before: i64 = connection
        .query_row("SELECT count(*) FROM operations", [], |row| row.get(0))
        .unwrap();
    let history_before: i64 = connection
        .query_row("SELECT count(*) FROM history_entries", [], |row| row.get(0))
        .unwrap();
    assert_eq!(operations_before, 3);
    assert_eq!(history_before, 2);

    let stats = checkpoint_operation_log(&connection).unwrap();
    assert_eq!(
        stats,
        CheckpointStats {
            operations_removed: 2,
            history_entries_removed: 2,
        }
    );
    assert_eq!(
        read_app_state_from_database(&connection).unwrap().unwrap(),
        before,
        "checkpoint replay must preserve every app-state field"
    );
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM operations", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        connection
            .query_row("SELECT type FROM operations", [], |row| row
                .get::<_, String>(0))
            .unwrap(),
        "replace_full_state"
    );
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM history_entries", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );

    rematerialize(&connection).unwrap();
    assert_eq!(
        read_app_state_from_database(&connection).unwrap().unwrap(),
        before,
        "a later sync replay must also reconstruct the same state"
    );
    assert_eq!(
        crate::read_entity_collection(&connection, "goals").unwrap(),
        json!([{ "id": "goal-1", "name": "Eat well" }]),
        "retired goal rows survive checkpoints and replay"
    );
    assert_eq!(
        crate::read_entity_collection(&connection, "goalCompletions").unwrap(),
        json!([{ "goalId": "goal-1", "date": "2026-07-29", "completed": true }]),
    );
}

#[test]
fn relay_generation_checkpoint_preserves_local_undo_history() {
    let scratch = Scratch::new("relay-checkpoint-history");
    let mut connection = open_seeded(&scratch.path, "key", &state("device-A", json!([])));
    enable_primary(&connection).unwrap();
    persist_operation_to_database(
        &mut connection,
        &set_active_plan_date_op(
            "op-with-undo",
            "device-A",
            1,
            "2026-08-01T12:00:00Z",
            "2028-08-01",
        ),
    )
    .unwrap();
    let history_before: i64 = connection
        .query_row("SELECT count(*) FROM history_entries", [], |row| row.get(0))
        .unwrap();
    assert_eq!(history_before, 1);

    let stats = checkpoint_operation_log_preserving_history(&connection).unwrap();
    assert_eq!(stats.history_entries_removed, 0);
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM history_entries", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        history_before,
    );
}

#[test]
fn checkpoint_mismatch_rolls_back_log_history_and_state() {
    let scratch = Scratch::new("checkpoint-rollback");
    let mut connection = open_seeded(
        &scratch.path,
        "key",
        &state("device-A", json!([{ "id": "note-1", "title": "Keep me" }])),
    );
    enable_primary(&connection).unwrap();
    persist_operation_to_database(
        &mut connection,
        &set_active_plan_date_op(
            "op-a-1",
            "device-A",
            1,
            "2026-07-29T09:00:00Z",
            "2026-08-01",
        ),
    )
    .unwrap();

    let before_state = read_app_state_from_database(&connection).unwrap().unwrap();
    let before_operations: Vec<(String, String)> = {
        let mut statement = connection
            .prepare("SELECT id, payload_json FROM operations ORDER BY id")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        rows
    };
    let before_history: i64 = connection
        .query_row("SELECT count(*) FROM history_entries", [], |row| row.get(0))
        .unwrap();

    let mut invalid_snapshot = snapshot_state_op(&connection, &before_state).unwrap();
    invalid_snapshot["payload"]["state"]["activePlanDate"] = json!("2099-01-01");
    let error = install_checkpoint(&connection, &before_state, &invalid_snapshot).unwrap_err();
    assert!(error
        .to_string()
        .contains("did not exactly reproduce the current app state"));

    assert_eq!(
        read_app_state_from_database(&connection).unwrap().unwrap(),
        before_state
    );
    let after_operations: Vec<(String, String)> = {
        let mut statement = connection
            .prepare("SELECT id, payload_json FROM operations ORDER BY id")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        rows
    };
    assert_eq!(after_operations, before_operations);
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM history_entries", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        before_history
    );
}

#[test]
fn a_malformed_incoming_batch_rolls_back_both_log_and_materialized_state() {
    let scratch = Scratch::new("atomic-merge");
    let connection = open_seeded(&scratch.path, "key", &state("device-A", json!([])));
    enable_primary(&connection).unwrap();
    let before_state = read_app_state_from_database(&connection).unwrap().unwrap();
    let before_ids = local_op_ids(&connection).unwrap();

    let malformed = Op {
        id: "malformed-op".into(),
        device_id: "device-B".into(),
        sequence: 1,
        op_type: "set_active_plan_date".into(),
        timestamp: "2026-08-01T12:00:00Z".into(),
        payload_json: "{not valid json".into(),
    };
    assert!(merge_and_rematerialize(&connection, vec![malformed]).is_err());

    assert_eq!(local_op_ids(&connection).unwrap(), before_ids);
    assert_eq!(
        read_app_state_from_database(&connection).unwrap().unwrap(),
        before_state,
        "a failed materialization must not leave a partially inserted op",
    );
}

// ---------------------------------------------------------------------------
// Crypto + relay + the on-device self-test
// ---------------------------------------------------------------------------

#[test]
fn selftest_round_trips_two_real_databases() {
    // The same routine the Android debug build runs on-device.
    let profile = selftest(&std::env::temp_dir()).expect("sync self-test must converge");
    eprintln!("large-workspace long-task sync profile: {profile:?}");
}

#[test]
fn desktop_generated_notifications_reach_android_after_sync_and_checkpoint() {
    let json = notification_selftest_fixture(&std::env::temp_dir(), 2000000000000).unwrap();
    let records: JsonValue = serde_json::from_str(&json).unwrap();
    assert_eq!(records[0]["id"], "synthetic-notification-ci");
    assert_eq!(records[0]["text"], "Synthetic walk 6:51 PM");
    assert_eq!(records[0]["at"], 2000000000000i64);
}

#[test]
fn pairing_code_round_trips_and_rejects_corruption() {
    let key = SyncKey::generate();
    let code = key.to_pairing_code();
    assert!(code.starts_with("BALSYNC1:"));

    let restored = SyncKey::from_pairing_code(&code).unwrap();
    assert_eq!(key.as_bytes(), restored.as_bytes());

    let sealed = key.seal(b"{\"v\":2,\"ops\":[]}").unwrap();
    assert_eq!(restored.open(&sealed).unwrap(), b"{\"v\":2,\"ops\":[]}");
    assert!(SyncKey::generate().open(&sealed).is_err());

    let mut corrupt: Vec<char> = code.chars().collect();
    let last = corrupt.len() - 1;
    corrupt[last] = if corrupt[last] == 'A' { 'B' } else { 'A' };
    let corrupt: String = corrupt.into_iter().collect();
    assert!(SyncKey::from_pairing_code(&corrupt).is_err());
    assert!(SyncKey::from_pairing_code("not-a-code").is_err());
}

#[test]
fn a_relay_only_ever_holds_ciphertext_and_never_echoes_a_device_its_own_push() {
    let key = SyncKey::generate();
    let relay = relay::Relay::new();
    let plaintext = br#"{"v":2,"ops":[]}"#;
    relay.push("device-A", key.seal(plaintext).unwrap());

    assert!(relay.pull_for("device-A").is_empty());
    let pulled = relay.pull_for("device-B");
    assert_eq!(pulled.len(), 1);
    assert_eq!(key.open(&pulled[0].ciphertext).unwrap(), plaintext);

    for blob in relay.stored_blobs() {
        assert!(
            !blob.windows(4).any(|window| window == b"\"ops"),
            "the relay must never see plaintext"
        );
    }
}

/// A later action must win over an observed edit despite wall-clock skew.
#[test]
fn causal_completion_edits_converge_across_clock_skew_and_equal_timestamps() {
    use rand::seq::SliceRandom;
    use rand::{rngs::StdRng, Rng, SeedableRng};
    let mut random = StdRng::seed_from_u64(0x5eed_c10c);
    for case in 0..32 {
        let sa = Scratch::new("causal-completion-desktop");
        let sb = Scratch::new("causal-completion-phone");
        let mut desktop = open_seeded(&sa.path, "clock-a", &cut_paste_state("zz-desktop"));
        let mut phone = open_seeded(&sb.path, "clock-b", &state("aa-phone", json!([])));
        enable_primary(&desktop).unwrap();
        enable_joiner(&phone).unwrap();
        merge_and_rematerialize(&phone, all_ops(&desktop).unwrap()).unwrap();
        let completion = |id: &str, device: &str, timestamp: String, done| {
            json!({
                "id": id, "deviceId": device, "sequence": 1,
                "type": "patch_plan_item", "timestamp": timestamp,
                "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": done}}
            })
        };
        persist_operation_to_database(
            &mut desktop,
            &completion(
                "desktop-unchecks",
                "zz-desktop",
                "2026-09-05T12:00:00.000Z".into(),
                false,
            ),
        )
        .unwrap();
        merge_and_rematerialize(&phone, all_ops(&desktop).unwrap()).unwrap();
        // Equal milliseconds, one millisecond, and seeded skew up to ten minutes.
        let skew_ms = match case {
            0 => 0,
            1 => 1,
            _ => random.gen_range(1..600_000),
        };
        let timestamp = (chrono::DateTime::parse_from_rfc3339("2026-09-05T12:00:00.000Z").unwrap()
            - chrono::Duration::milliseconds(skew_ms))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let edit = completion("phone-checks", "aa-phone", timestamp, true);
        persist_operation_to_database(&mut phone, &edit).unwrap();
        let before_retry = all_ops(&phone).unwrap();
        persist_operation_to_database(&mut phone, &edit).unwrap();
        assert_eq!(
            all_ops(&phone)
                .unwrap()
                .iter()
                .map(|op| (&op.id, &op.timestamp))
                .collect::<Vec<_>>(),
            before_retry
                .iter()
                .map(|op| (&op.id, &op.timestamp))
                .collect::<Vec<_>>()
        );
        for round in 0..3 {
            let mut from_phone = all_ops(&phone).unwrap();
            let mut from_desktop = all_ops(&desktop).unwrap();
            from_phone.shuffle(&mut random);
            from_desktop.shuffle(&mut random);
            merge_and_rematerialize(&desktop, from_phone).unwrap();
            merge_and_rematerialize(&phone, from_desktop).unwrap();
            assert_eq!(
                local_op_ids(&desktop).unwrap(),
                local_op_ids(&phone).unwrap()
            );
            let a = read_app_state_from_database(&desktop).unwrap().unwrap();
            let b = read_app_state_from_database(&phone).unwrap().unwrap();
            assert_eq!(
                domain(&a),
                domain(&b),
                "case {case}, skew {skew_ms} ms, successful sync round {round}"
            );
            assert_eq!(
                a["plans"][0]["items"][0]["children"][0]["done"], true,
                "the causally later phone completion must survive"
            );
        }
    }
}

#[test]
fn seeded_completion_delivery_schedules_match_full_replay() {
    use rand::{rngs::StdRng, seq::SliceRandom, Rng, SeedableRng};
    for seed in 0..16_u64 {
        let mut rng = StdRng::seed_from_u64(0xd311_0000 + seed);
        let paths = [
            Scratch::new("schedule-desktop"),
            Scratch::new("schedule-phone"),
        ];
        let mut devices = [
            open_seeded(&paths[0].path, "schedule-a", &cut_paste_state("desktop")),
            open_seeded(&paths[1].path, "schedule-b", &state("phone", json!([]))),
        ];
        enable_primary(&devices[0]).unwrap();
        enable_joiner(&devices[1]).unwrap();
        merge_and_rematerialize(&devices[1], all_ops(&devices[0]).unwrap()).unwrap();
        let mut sequences = [0, 0];
        for step in 0..48 {
            let writer = rng.gen_range(0..2);
            sequences[writer] += 1;
            let clock = chrono::DateTime::parse_from_rfc3339("2026-09-05T12:00:00.000Z").unwrap()
                + chrono::Duration::milliseconds(rng.gen_range(-300_000..300_000));
            persist_operation_to_database(&mut devices[writer], &json!({
                "id": format!("schedule-{seed}-{writer}-{}", sequences[writer]),
                "deviceId": if writer == 0 { "desktop" } else { "phone" },
                "sequence": sequences[writer], "type": "patch_plan_item",
                "timestamp": clock.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                "payload": {"planId": "cut-paste-plan", "itemId": if rng.gen_bool(0.5) { "original-task-a" } else { "original-task-b" },
                    "patch": {"done": rng.gen_bool(0.5)}}
            })).unwrap();
            // Seeded partitions, delayed subsets, reordering, and retransmission.
            if rng.gen_bool(0.6) {
                let source = rng.gen_range(0..2);
                let mut batch = all_ops(&devices[source]).unwrap();
                batch.shuffle(&mut rng);
                batch.truncate(rng.gen_range(0..=batch.len()));
                merge_and_rematerialize(&devices[1 - source], batch.clone()).unwrap();
                if rng.gen_bool(0.5) {
                    merge_and_rematerialize(&devices[1 - source], batch).unwrap();
                }
            }
            if step % 12 == 11 {
                let a = all_ops(&devices[0]).unwrap();
                let b = all_ops(&devices[1]).unwrap();
                merge_and_rematerialize(&devices[0], b).unwrap();
                merge_and_rematerialize(&devices[1], a).unwrap();
                let expected = domain(&read_app_state_from_database(&devices[0]).unwrap().unwrap());
                for device in &devices {
                    assert_eq!(
                        domain(&read_app_state_from_database(device).unwrap().unwrap()),
                        expected,
                        "seed {seed}, step {step}"
                    );
                    rematerialize(device).unwrap();
                    assert_eq!(
                        domain(&read_app_state_from_database(device).unwrap().unwrap()),
                        expected,
                        "full replay seed {seed}, step {step}"
                    );
                }
                checkpoint_operation_log(&devices[0]).unwrap();
                merge_and_rematerialize(&devices[1], all_ops(&devices[0]).unwrap()).unwrap();
                assert_eq!(
                    domain(&read_app_state_from_database(&devices[1]).unwrap().unwrap()),
                    expected
                );
            }
        }
    }
}

#[test]
fn native_undo_redo_follow_the_observed_causal_clock() {
    let path = Scratch::new("history-causal-clock");
    let mut db = open_seeded(&path.path, "history-clock", &cut_paste_state("phone"));
    enable_primary(&db).unwrap();
    persist_operation_to_database(&mut db, &json!({
        "id": "future-completion", "deviceId": "phone", "sequence": 1,
        "timestamp": "2099-01-01T00:00:00.000Z", "type": "patch_plan_item",
        "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": true}}
    })).unwrap();
    for undo in [true, false] {
        let prior = all_ops(&db)
            .unwrap()
            .into_iter()
            .map(|op| op.timestamp)
            .max()
            .unwrap();
        if undo {
            crate::undo_last_operation_in_database(&mut db)
                .unwrap()
                .unwrap();
        } else {
            crate::redo_last_operation_in_database(&mut db)
                .unwrap()
                .unwrap();
        }
        let last = all_ops(&db)
            .unwrap()
            .into_iter()
            .filter(|op| op.sequence > 1)
            .max_by_key(|op| op.sequence)
            .unwrap();
        assert!(
            last.timestamp > prior,
            "native history action must follow the future observed clock"
        );
        let expected = domain(&read_app_state_from_database(&db).unwrap().unwrap());
        rematerialize(&db).unwrap();
        assert_eq!(
            domain(&read_app_state_from_database(&db).unwrap().unwrap()),
            expected
        );
    }
}

#[test]
fn retrying_an_older_local_completion_cannot_reapply_it_after_a_newer_edit() {
    let path = Scratch::new("interleaved-completion-retry");
    let mut db = open_seeded(&path.path, "retry-clock", &cut_paste_state("phone"));
    enable_primary(&db).unwrap();
    let first = json!({
        "id": "first-completion", "deviceId": "phone", "sequence": 1,
        "timestamp": "2026-09-05T12:00:00.000Z", "type": "patch_plan_item",
        "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": true}}
    });
    let mut second = first.clone();
    second["id"] = json!("second-completion");
    second["sequence"] = json!(2);
    second["payload"]["patch"]["done"] = json!(false);
    persist_operation_to_database(&mut db, &first).unwrap();
    persist_operation_to_database(&mut db, &second).unwrap();
    let expected = read_app_state_from_database(&db).unwrap().unwrap();
    persist_operation_to_database(&mut db, &first).unwrap();
    assert_eq!(
        read_app_state_from_database(&db).unwrap().unwrap(),
        expected
    );
    rematerialize(&db).unwrap();
    assert_eq!(
        domain(&read_app_state_from_database(&db).unwrap().unwrap()),
        domain(&expected)
    );
}

#[test]
fn synced_operation_id_reuse_rejects_changed_content_without_mutation() {
    let path = Scratch::new("immutable-sync-operation");
    let mut db = open_seeded(&path.path, "immutable-clock", &cut_paste_state("phone"));
    enable_primary(&db).unwrap();
    let mut edit = json!({
        "id": "immutable-completion", "deviceId": "phone", "sequence": 1,
        "timestamp": "2026-09-05T12:00:00.000Z", "type": "patch_plan_item",
        "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": true}}
    });
    persist_operation_to_database(&mut db, &edit).unwrap();
    let before = read_app_state_from_database(&db).unwrap().unwrap();
    edit["payload"]["patch"]["done"] = json!(false);
    let error = persist_operation_to_database(&mut db, &edit).unwrap_err();
    assert!(error.contains("new operation id"), "{error}");
    assert_eq!(read_app_state_from_database(&db).unwrap().unwrap(), before);
}

#[test]
fn causal_timestamps_sort_after_legacy_precision_and_timezone_offsets() {
    for observed in [
        "2026-09-05T12:00:00Z",
        "2026-09-05T12:00:00.999999Z",
        "2026-09-05T12:00:00.000+02:00",
        "2026-09-05T12:00:00.000-07:00",
        "unix-ms-1788609600000",
        "unix-ms-9",
        "unix-ms-18446744073709551615",
        "previously-accepted-opaque-timestamp",
        "opaque~ffffffffffffffff",
    ] {
        let path = Scratch::new("legacy-causal-clock");
        let mut db = open_seeded(&path.path, "legacy-clock", &cut_paste_state("phone"));
        enable_primary(&db).unwrap();
        for (sequence, timestamp, done) in
            [(1, observed, false), (2, "2026-09-05T11:59:59.000Z", true)]
        {
            persist_operation_to_database(&mut db, &json!({
                "id": format!("legacy-{sequence}"), "deviceId": "phone", "sequence": sequence,
                "timestamp": timestamp, "type": "patch_plan_item",
                "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": done}}
            })).unwrap();
        }
        let later = all_ops(&db)
            .unwrap()
            .into_iter()
            .find(|op| op.sequence == 2)
            .unwrap();
        assert!(
            later.timestamp.as_str() > observed,
            "{} must sort after {observed}",
            later.timestamp
        );
        let expected = domain(&read_app_state_from_database(&db).unwrap().unwrap());
        rematerialize(&db).unwrap();
        assert_eq!(
            domain(&read_app_state_from_database(&db).unwrap().unwrap()),
            expected
        );
    }
}

#[test]
fn phone_edits_after_native_undo_persist_and_converge() {
    let a = Scratch::new("native-clock-desktop");
    let b = Scratch::new("native-clock-phone");
    let mut desktop = open_seeded(&a.path, "native-clock-a", &cut_paste_state("desktop"));
    let mut phone = open_seeded(&b.path, "native-clock-b", &state("phone", json!([])));
    enable_primary(&desktop).unwrap();
    enable_joiner(&phone).unwrap();
    persist_operation_to_database(&mut desktop, &json!({
        "id": "desktop-check", "deviceId": "desktop", "sequence": 1,
        "timestamp": "2026-09-05T12:00:00.000Z", "type": "patch_plan_item",
        "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": true}}
    })).unwrap();
    crate::undo_last_operation_in_database(&mut desktop)
        .unwrap()
        .unwrap();
    let native = all_ops(&desktop)
        .unwrap()
        .into_iter()
        .find(|op| op.sequence == 2)
        .unwrap();
    assert!(native.timestamp.starts_with("unix-ms-"));
    merge_and_rematerialize(&phone, all_ops(&desktop).unwrap()).unwrap();
    let edit = json!({
        "id": "phone-check-after-native-undo", "deviceId": "phone", "sequence": 1,
        "timestamp": "2026-09-05T12:00:00.001Z", "type": "patch_plan_item",
        "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": true}}
    });
    persist_operation_to_database(&mut phone, &edit).unwrap();
    persist_operation_to_database(&mut phone, &edit).unwrap();
    merge_and_rematerialize(&desktop, all_ops(&phone).unwrap()).unwrap();
    let expected = domain(&read_app_state_from_database(&phone).unwrap().unwrap());
    assert_eq!(
        expected["plans"][0]["items"][0]["children"][0]["done"],
        true
    );
    for device in [&desktop, &phone] {
        assert_eq!(
            domain(&read_app_state_from_database(device).unwrap().unwrap()),
            expected
        );
        rematerialize(device).unwrap();
        assert_eq!(
            domain(&read_app_state_from_database(device).unwrap().unwrap()),
            expected
        );
    }
}

#[test]
fn opaque_clock_successors_stay_ordered_and_bounded() {
    for seed in [
        "unix-ms-9",
        "unix-ms-18446744073709551615",
        "not-a-date",
        "opaque~ffffffffffffffff",
        "2099-invalid",
        "時刻",
    ] {
        let mut last = timestamp_after(seed);
        assert!(last.as_str() > seed);
        let length = last.len();
        for _ in 0..1024 {
            let next = timestamp_after(&last);
            assert!(next > last);
            assert_eq!(
                next.len(),
                length,
                "repeated edits must not grow the clock indefinitely"
            );
            last = next;
        }
    }
}

#[test]
fn a_local_retry_after_checkpoint_does_not_resurrect_a_covered_edit() {
    let path = Scratch::new("checkpoint-local-retry");
    let mut db = open_seeded(&path.path, "checkpoint-retry", &cut_paste_state("phone"));
    enable_primary(&db).unwrap();
    let mut old = Value::Null;
    for sequence in 1..=2 {
        let edit = json!({
            "id": format!("covered-{sequence}"), "deviceId": "phone", "sequence": sequence,
            "timestamp": "2026-09-05T12:00:00.000Z", "type": "patch_plan_item",
            "payload": {"planId": "cut-paste-plan", "itemId": "original-task-a", "patch": {"done": sequence == 1}}
        });
        persist_operation_to_database(&mut db, &edit).unwrap();
        if sequence == 1 {
            old = edit;
        }
    }
    checkpoint_operation_log(&db).unwrap();
    let before = read_app_state_from_database(&db).unwrap().unwrap();
    let ids = local_op_ids(&db).unwrap();
    persist_operation_to_database(&mut db, &old).unwrap();
    assert_eq!(read_app_state_from_database(&db).unwrap().unwrap(), before);
    assert_eq!(local_op_ids(&db).unwrap(), ids);
}

fn image_fixture() -> Value {
    use sha2::{Digest, Sha256};
    let bytes = b"synthetic image fixture bytes";
    json!({ "id": data_encoding::HEXLOWER.encode(&Sha256::digest(bytes)),
        "dataURL": format!("data:image/png;base64,{}", data_encoding::BASE64.encode(bytes)),
        "width": 64, "height": 32, "bytes": bytes.len() })
}

fn image_note(id: &str, asset: &Value) -> Value {
    json!({ "id": id, "title": "Synthetic illustrated note", "items": [{
        "id": format!("{id}-item"), "text": "", "html": format!("<img data-balance-image=\"{}\" width=\"64\" height=\"32\">", asset["id"].as_str().unwrap()),
        "children": [], "kind": "paragraph", "done": false
    }] })
}

fn image_note_operation(device: &str, sequence: i64, note: Option<Value>) -> Value {
    let changes = match note {
        Some(note) => {
            json!({ "version": 1, "upserts": [{ "collection": "notes", "key": note["id"], "position": 0, "value": note }], "deletes": [] })
        }
        None => {
            json!({ "version": 1, "upserts": [], "deletes": [{ "collection": "notes", "key": "original" }] })
        }
    };
    json!({ "id": format!("op_{device}_{sequence}"), "deviceId": device, "sequence": sequence,
        "timestamp": crate::current_timestamp(), "type": "apply_entity_changes", "payload": { "entityChanges": changes } })
}

#[test]
fn images_survive_history_and_are_collected_on_all_synced_devices_after_the_last_reference() {
    let a_path = Scratch::new("image-collection-a");
    let b_path = Scratch::new("image-collection-b");
    let asset = image_fixture();
    let mut initial = state("A", json!([]));
    initial["images"] = json!([asset.clone()]);
    initial["notes"] = json!([image_note("original", &asset)]);
    let mut a = open_seeded(&a_path.path, "image-test-a", &initial);
    let b = open_seeded(&b_path.path, "image-test-b", &state("B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    merge_and_rematerialize(&b, all_ops(&a).unwrap()).unwrap();
    assert_eq!(
        read_app_state_from_database(&b).unwrap().unwrap()["images"],
        json!([asset.clone()])
    );
    let next = metadata_value(&a, "local_sequence")
        .unwrap()
        .unwrap()
        .parse::<i64>()
        .unwrap()
        + 1;
    persist_operation_to_database(&mut a, &image_note_operation("A", next, None)).unwrap();
    checkpoint_operation_log_preserving_history(&a).unwrap();
    assert_eq!(
        read_app_state_from_database(&a).unwrap().unwrap()["images"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "undo still references the image"
    );
    checkpoint_operation_log(&a).unwrap();
    assert_eq!(
        read_app_state_from_database(&a).unwrap().unwrap()["images"],
        json!([])
    );
    merge_and_rematerialize(&b, all_ops(&a).unwrap()).unwrap();
    assert_eq!(
        read_app_state_from_database(&b).unwrap().unwrap()["images"],
        json!([])
    );
    assert!(!all_ops(&a)
        .unwrap()
        .iter()
        .any(|op| op.payload_json.contains(asset["dataURL"].as_str().unwrap())));
}

#[test]
fn an_offline_image_reference_survives_a_remote_collection_checkpoint_and_resyncs_its_bytes() {
    let a_path = Scratch::new("image-offline-a");
    let b_path = Scratch::new("image-offline-b");
    let asset = image_fixture();
    let mut initial = state("A", json!([]));
    initial["images"] = json!([asset.clone()]);
    initial["notes"] = json!([image_note("original", &asset)]);
    let mut a = open_seeded(&a_path.path, "image-test-a", &initial);
    let mut b = open_seeded(&b_path.path, "image-test-b", &state("B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    merge_and_rematerialize(&b, all_ops(&a).unwrap()).unwrap();
    persist_operation_to_database(
        &mut b,
        &image_note_operation("B", 1, Some(image_note("offline-copy", &asset))),
    )
    .unwrap();
    let next = metadata_value(&a, "local_sequence")
        .unwrap()
        .unwrap()
        .parse::<i64>()
        .unwrap()
        + 1;
    persist_operation_to_database(&mut a, &image_note_operation("A", next, None)).unwrap();
    checkpoint_operation_log(&a).unwrap();
    merge_and_rematerialize(&b, all_ops(&a).unwrap()).unwrap();
    let b_state = read_app_state_from_database(&b).unwrap().unwrap();
    assert_eq!(b_state["images"], json!([asset.clone()]));
    assert_eq!(b_state["notes"][0]["id"], "offline-copy");
    merge_and_rematerialize(&a, all_ops(&b).unwrap()).unwrap();
    assert_eq!(
        read_app_state_from_database(&a).unwrap().unwrap()["images"],
        b_state["images"]
    );
    checkpoint_operation_log_preserving_history(&a).unwrap();
    assert_eq!(
        read_app_state_from_database(&a).unwrap().unwrap()["images"],
        b_state["images"]
    );
}

#[test]
fn corrupted_image_bytes_are_rejected_without_mutating_state() {
    let path = Scratch::new("image-integrity");
    let mut conn = open_seeded(&path.path, "image-integrity", &state("A", json!([])));
    let mut asset = image_fixture();
    asset["dataURL"] = json!("data:image/png;base64,AAAA");
    let operation = json!({ "id": "op_A_1", "deviceId": "A", "sequence": 1, "timestamp": crate::current_timestamp(), "type": "add_image", "payload": {
        "entityChanges": { "version": 1, "upserts": [{ "collection": "images", "key": asset["id"], "position": 0, "value": asset }], "deletes": [] }
    } });
    assert!(persist_operation_to_database(&mut conn, &operation)
        .unwrap_err()
        .contains("does not match"));
    assert_eq!(
        read_app_state_from_database(&conn).unwrap().unwrap()["images"],
        json!([])
    );
}

#[test]
fn first_image_reference_and_bytes_are_atomic_and_undo_retains_redo_bytes() {
    let path = Scratch::new("image-atomic");
    let mut conn = open_seeded(&path.path, "image-atomic", &state("A", json!([])));
    let asset = image_fixture();
    let mut operation = image_note_operation("A", 1, Some(image_note("original", &asset)));
    operation["payload"]["entityChanges"]["upserts"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "collection": "images", "key": asset["id"], "position": 0, "value": asset }));
    persist_operation_to_database(&mut conn, &operation).unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    crate::undo_last_operation_in_database(&mut conn).unwrap();
    let undone = read_app_state_from_database(&conn).unwrap().unwrap();
    assert_eq!(undone["notes"], json!([]));
    assert_eq!(undone["images"].as_array().unwrap().len(), 1);
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    assert_eq!(
        read_app_state_from_database(&conn).unwrap().unwrap()["images"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn legacy_history_preserves_fields_added_by_a_future_peer() {
    let scratch = Scratch::new("legacy-history-future-fields");
    let mut conn = open_seeded(
        &scratch.path,
        "legacy-history-test",
        &state("old-editor", json!([])),
    );
    enable_primary(&conn).unwrap();
    for (sequence, title) in [(1, "Before"), (2, "After")] {
        persist_operation_to_database(&mut conn, &json!({
            "id": format!("legacy-note-{sequence}"), "deviceId": "old-editor", "sequence": sequence,
            "type": "patch_note", "timestamp": format!("2026-09-08T12:00:0{sequence}Z"),
            "payload": {"entityChanges": {"version": 1, "upserts": [{"collection": "notes", "key": "n", "position": 0,
                "value": {"id": "n", "title": title, "items": []}}], "deletes": []}}
        })).unwrap();
    }
    let payload = json!({"action": "future_note_link", "entityChanges": {"version": 2, "upserts": [{
        "collection": "notes", "key": "n", "position": null, "value": {"id": "n"},
        "patches": [{"kind": "object", "fields": {"futureLink": {"kind": "replace", "value": "future-project"}}, "remove": []}]
    }], "deletes": []}});
    merge_and_rematerialize(
        &conn,
        vec![Op {
            id: "future-note-link".into(),
            device_id: "future-writer".into(),
            sequence: 1,
            op_type: "apply_entity_changes".into(),
            timestamp: "2099-01-01T00:00:00Z".into(),
            payload_json: payload.to_string(),
        }],
    )
    .unwrap();
    crate::undo_last_operation_in_database(&mut conn)
        .unwrap()
        .unwrap();
    let note = crate::current_entity(&conn, "notes", "n")
        .unwrap()
        .unwrap()
        .1;
    assert_eq!(note["title"], "Before");
    assert_eq!(note["futureLink"], "future-project");
    crate::redo_last_operation_in_database(&mut conn)
        .unwrap()
        .unwrap();
    let expected = entities::snapshot(&conn).unwrap();
    assert_eq!(
        crate::current_entity(&conn, "notes", "n")
            .unwrap()
            .unwrap()
            .1["title"],
        "After"
    );
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    rematerialize(&conn).unwrap();
    assert_eq!(entities::snapshot(&conn).unwrap(), expected);
}

#[test]
fn unknown_collection_survives_checkpoint_reopen_and_a_failed_batch_rolls_back() {
    let scratch = Scratch::new("unknown-collections");
    let mut conn = open_seeded(
        &scratch.path,
        "unknown-test",
        &state("foundation", json!([])),
    );
    enable_primary(&conn).unwrap();
    let value = json!({"id": "future-row", "goalData": {"arbitraryFutureField": true}, "nested": {"unknown": 42}});
    let payload = json!({"action": "future_operation_name", "entityChanges": {"version": 2, "upserts": [{
        "collection": "futureFeatureRecords", "key": "future-row", "position": 17, "value": value, "patches": []
    }], "deletes": []}});
    persist_operation_to_database(
        &mut conn,
        &json!({"id": "future-record", "deviceId": "foundation", "sequence": 1,
        "type": "apply_entity_changes", "timestamp": "2026-09-08T12:00:01Z", "payload": payload}),
    )
    .unwrap();
    let before = entities::snapshot(&conn).unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    drop(conn);
    let conn = open_database_at(&scratch.path, &test_database_key("unknown-test")).unwrap();
    rematerialize(&conn).unwrap();
    assert_eq!(entities::snapshot(&conn).unwrap(), before);
    let before_ops = all_ops(&conn).unwrap();
    let valid = Op { id: "valid-part".into(), device_id: "peer".into(), sequence: 1, op_type: "apply_entity_changes".into(),
        timestamp: "2099-01-01T00:00:00Z".into(), payload_json: json!({"entityChanges": {"version": 2, "upserts": [], "deletes": [{"collection": "futureFeatureRecords", "key": "future-row"}]}}).to_string() };
    let covered_unsupported = Op {
        id: "covered-unsupported".into(),
        device_id: "foundation".into(),
        sequence: 1,
        payload_json: json!({"entityChanges": {"version": 77, "upserts": [], "deletes": []}})
            .to_string(),
        ..valid.clone()
    };
    assert!(merge_and_rematerialize(&conn, vec![covered_unsupported])
        .unwrap_err()
        .to_string()
        .contains("Update required"));
    let invalid = Op { id: "invalid-part".into(), sequence: 2, payload_json: json!({"entityChanges": {"version": 2,
        "upserts": [{"collection": "futureFeatureRecords", "key": "bad-row", "position": 0, "value": {"id": "bad-row"},
            "patches": [{"kind": "records", "entries": {}, "remove": []}]}], "deletes": []}}).to_string(), ..valid.clone() };
    assert!(merge_and_rematerialize(&conn, vec![valid, invalid])
        .unwrap_err()
        .to_string()
        .contains("Update required"));
    assert_eq!(entities::snapshot(&conn).unwrap(), before);
    assert_eq!(all_ops(&conn).unwrap(), before_ops);
}

#[test]
fn split_creation_survives_anchor_conflicts_undo_checkpoint_and_later_deletion() {
    for deleted in [false, true] {
        for (placement, transfer_children) in
            [("after", false), ("before", true), ("firstChild", false)]
        {
            let sa = Scratch::new("split-anchor-primary");
            let sb = Scratch::new("split-anchor-phone");
            let item = |id: &str, text: &str| {
                json!({
                    "id": id, "text": text, "html": text, "done": false,
                    "startMinutes": null, "endMinutes": null, "children": [],
                })
            };
            let mut anchor = item("anchor", "Original anchor");
            anchor["children"] = json!([item("child", "Existing child")]);
            let mut initial = state("desktop", json!([]));
            initial["plans"] = json!([
                {"id":"day", "date":"2026-09-09", "title":"Synthetic day", "dailyReminder":"",
                 "createdAt":"2026-09-09T00:00:00Z", "items":[anchor]},
                {"id":"other-day", "date":"2026-09-10", "title":"Synthetic tomorrow", "dailyReminder":"",
                 "createdAt":"2026-09-09T00:00:00Z", "items":[]}
            ]);
            let desktop = open_seeded(&sa.path, "split-desktop-key", &initial);
            let phone = open_seeded(&sb.path, "split-phone-key", &state("phone", json!([])));
            enable_primary(&desktop).unwrap();
            enable_joiner(&phone).unwrap();
            let desktop = TestStore::new(desktop);
            let phone = TestStore::new(phone);
            let key = SyncKey::generate();
            exchange(&phone, &desktop, &key);
            let mut moved = anchor.clone();
            moved["text"] = json!("Remote anchor");
            moved["html"] = json!("Remote anchor");
            desktop.write(|conn| {
                persist_operation_to_database(conn, &json!({
                "id":"remote-change", "deviceId":"desktop", "sequence":1,
                "timestamp":"2026-09-09T10:00:00Z",
                "type": if deleted {"delete_plan_item"} else {"move_plan_item_to_plan"},
                "payload": if deleted { json!({"planId":"day", "itemId":"anchor"}) } else {
                    json!({"sourcePlanId":"day", "targetPlanId":"other-day", "itemId":"anchor",
                        "targetId":null, "placement":"after", "item":moved})
                }
            })).unwrap()
            });
            phone.write(|conn| persist_operation_to_database(conn, &json!({
                "id":"phone-split", "deviceId":"phone", "sequence":1,
                "timestamp":"2026-09-09T11:00:00Z", "type":"split_plan_item",
                "payload":{"planId":"day", "itemId":"anchor", "patch":{"text":"Left", "html":"Left"},
                    "newItem":item("new-task", "Right"), "placement":placement,
                    "moveChildrenToNewItem":transfer_children}
            })).unwrap());
            let verify = |store: &TestStore, expected: bool| {
                let current = store.state();
                let day = current["plans"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|p| p["id"] == "day")
                    .unwrap();
                let mut ids = Vec::new();
                for plan in current["plans"].as_array().unwrap() {
                    plan_item_ids(&plan["items"], &mut ids);
                }
                assert_eq!(
                    ids.iter().filter(|id| id.as_str() == "new-task").count(),
                    if expected { 1 } else { 0 }
                );
                if expected {
                    assert_eq!(day["items"][0]["text"], "Right");
                }
                if !deleted {
                    let other = current["plans"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|p| p["id"] == "other-day")
                        .unwrap();
                    assert_eq!(
                        other["items"][0]["text"], "Remote anchor",
                        "undo must not overwrite the moved anchor"
                    );
                    assert_eq!(other["items"][0]["children"][0]["id"], "child");
                }
            };
            for _ in 0..3 {
                exchange(&phone, &desktop, &key);
            }
            verify(&phone, true);
            verify(&desktop, true);
            phone.write(|conn| {
                crate::undo_last_operation_in_database(conn)
                    .unwrap()
                    .unwrap();
            });
            exchange(&desktop, &phone, &key);
            verify(&phone, false);
            verify(&desktop, false);
            phone.write(|conn| {
                crate::redo_last_operation_in_database(conn)
                    .unwrap()
                    .unwrap();
            });
            exchange(&phone, &desktop, &key);
            verify(&phone, true);
            verify(&desktop, true);
            desktop.read(|conn| {
                checkpoint_operation_log_preserving_history(conn).unwrap();
            });
            exchange(&desktop, &phone, &key);
            verify(&phone, true);
            assert_eq!(domain(&phone.state()), domain(&desktop.state()));
            let reopened =
                crate::open_database_at(&sb.path, &test_database_key("split-phone-key")).unwrap();
            assert_eq!(
                domain(&read_app_state_from_database(&reopened).unwrap().unwrap()),
                domain(&phone.state())
            );
            drop(reopened);
            desktop.write(|conn| {
                persist_operation_to_database(
                    conn,
                    &json!({
                        "id":"delete-new-task", "deviceId":"desktop", "sequence":2,
                        "timestamp":"2026-09-09T12:00:00Z", "type":"delete_plan_item",
                        "payload":{"planId":"day", "itemId":"new-task"}
                    }),
                )
                .unwrap()
            });
            for _ in 0..3 {
                exchange(&phone, &desktop, &key);
            }
            verify(&phone, false);
            verify(&desktop, false);
        }
    }
}

fn regeneration_item(id: &str) -> Value {
    json!({"id":id,"text":id,"html":id,"done":false,"startMinutes":null,"endMinutes":null,"children":[]})
}
fn regeneration_state(device: &str) -> Value {
    let mut initial = state(device, json!([]));
    initial["plans"] = json!([{"id":"original-day","date":"2026-09-09","title":"Synthetic day","dailyReminder":"",
        "createdAt":"2026-09-09T00:00:00Z","items":[regeneration_item("template-task")]}]);
    initial["uneditedPlanItems"] = json!([{"id":"template-task"}]);
    initial
}
fn regeneration_operation(legacy: bool) -> Value {
    json!({"id":"desktop-regenerate","deviceId":"desktop","sequence":1,"timestamp":"2026-09-09T11:00:00Z",
        "type":if legacy {"generate_plan"} else {"regenerate_plan"},"payload":{
            "date":"2026-09-09","replaceExisting":true,"requireUntouched":true,"replaceItems":[regeneration_item("template-task")],
            "generatedPlan":{"id":if legacy {"replacement-day"} else {"original-day"},"date":"2026-09-09","title":"Regenerated day",
                "dailyReminder":"","createdAt":"2026-09-09T11:00:00Z","items":[regeneration_item("fresh-task")]}}})
}

#[test]
fn regeneration_insert_positions_put_new_rows_above_kept_rows() {
    let scratch = Scratch::new("regeneration-top");
    let mut desktop = open_seeded(
        &scratch.path,
        "regeneration-test",
        &regeneration_state("desktop"),
    );
    enable_primary(&desktop).unwrap();
    persist_operation_to_database(&mut desktop, &json!({"id":"desktop-regenerate","deviceId":"desktop","sequence":1,
        "timestamp":"2026-09-09T11:00:00Z","type":"regenerate_plan","payload":{
            "date":"2026-09-09","replaceExisting":true,"requireUntouched":true,"replaceItems":[],
            "insertPositions":{"top-task":0},
            "generatedPlan":{"id":"original-day","date":"2026-09-09","title":"Regenerated day","dailyReminder":"",
                "createdAt":"2026-09-09T11:00:00Z","items":[regeneration_item("top-task"),regeneration_item("fresh-task")]}}})).unwrap();
    let order = |conn: &Connection| -> Vec<String> {
        read_app_state_from_database(conn).unwrap().unwrap()["plans"][0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap().to_string())
            .collect()
    };
    let expected = ["top-task", "template-task", "fresh-task"];
    assert_eq!(order(&desktop), expected);
    rematerialize(&desktop).unwrap();
    assert_eq!(order(&desktop), expected);
}

#[test]
fn regeneration_preserves_offline_creation_and_edits_in_both_orders() {
    for legacy in [false, true] {
        for before in [false, true] {
            for method in ["add", "child", "split", "paste", "edit"] {
                let sa = Scratch::new("regeneration-desktop");
                let sb = Scratch::new("regeneration-phone");
                let mut desktop = open_seeded(
                    &sa.path,
                    "regeneration-test",
                    &regeneration_state("desktop"),
                );
                let mut phone =
                    open_seeded(&sb.path, "regeneration-test", &state("phone", json!([])));
                enable_primary(&desktop).unwrap();
                enable_joiner(&phone).unwrap();
                merge_and_rematerialize(&phone, all_ops(&desktop).unwrap()).unwrap();
                persist_operation_to_database(&mut desktop, &regeneration_operation(legacy))
                    .unwrap();
                let (ty, payload) = match method {
                    "add" | "child" => (
                        "add_plan_item",
                        json!({"planId":"original-day","parentId":if method == "child" {json!("template-task")} else {Value::Null},"item":regeneration_item("offline-task")}),
                    ),
                    "split" => (
                        "split_plan_item",
                        json!({"planId":"original-day","itemId":"template-task","patch":{"text":"Edited anchor"},"newItem":regeneration_item("offline-task"),"placement":"after"}),
                    ),
                    "paste" => (
                        "paste_plan_items",
                        json!({"planId":"original-day","targetId":"template-task","placement":"after","items":[regeneration_item("offline-task")]}),
                    ),
                    _ => (
                        "patch_plan_item",
                        json!({"planId":"original-day","itemId":"template-task","patch":{"text":"Offline edit","html":"Offline edit"}}),
                    ),
                };
                persist_operation_to_database(&mut phone, &json!({"id":"phone-edit","deviceId":"phone","sequence":1,
                    "timestamp": if before {"2026-09-09T10:00:00Z"} else {"2026-09-09T12:00:00Z"},"type":ty,"payload":payload})).unwrap();
                for _ in 0..2 {
                    merge_and_rematerialize(&phone, all_ops(&desktop).unwrap()).unwrap();
                    merge_and_rematerialize(&desktop, all_ops(&phone).unwrap()).unwrap();
                }
                let verify = |conn: &Connection| {
                    let current = read_app_state_from_database(conn).unwrap().unwrap();
                    assert_eq!(current["plans"].as_array().unwrap().len(), 1);
                    let plan = &current["plans"][0];
                    assert_eq!(plan["id"], "original-day");
                    let target = if method == "edit" {
                        "template-task"
                    } else {
                        "offline-task"
                    };
                    let item = crate::read_plan_item_snapshot(conn, target)
                        .unwrap()
                        .unwrap_or_else(|| panic!("{legacy} {before} {method}: missing {target}"));
                    assert_eq!(item.plan_id, "original-day");
                    if method == "edit" {
                        assert_eq!(item.item["text"], "Offline edit");
                    }
                };
                verify(&desktop);
                verify(&phone);
                checkpoint_operation_log_preserving_history(&desktop).unwrap();
                merge_and_rematerialize(&phone, all_ops(&desktop).unwrap()).unwrap();
                rematerialize(&phone).unwrap();
                verify(&phone);
                let reopened =
                    open_database_at(&sb.path, &test_database_key("regeneration-test")).unwrap();
                verify(&reopened);
                assert_eq!(
                    domain(&read_app_state_from_database(&desktop).unwrap().unwrap()),
                    domain(&read_app_state_from_database(&phone).unwrap().unwrap())
                );
            }
        }
    }
}

#[test]
fn regeneration_aliases_survive_checkpoint_and_date_context_handles_old_checkpoints() {
    let scratch = Scratch::new("regeneration-aliases");
    let mut conn = open_seeded(
        &scratch.path,
        "regeneration-test",
        &regeneration_state("desktop"),
    );
    enable_primary(&conn).unwrap();
    persist_operation_to_database(&mut conn, &regeneration_operation(true)).unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    for (index, id) in ["replacement-day", "pre-upgrade-day"].iter().enumerate() {
        persist_operation_to_database(&mut conn, &json!({"id":format!("late-{index}"),"deviceId":"phone","sequence":index+1,
            "timestamp":"2099-01-01T00:00:00Z","type":"add_plan_item","payload":{"planId":id,"planDate":"2026-09-09",
            "parentId":null,"item":regeneration_item(&format!("late-{index}"))}})).unwrap();
    }
    rematerialize(&conn).unwrap();
    assert_eq!(
        crate::read_plan_item_snapshot(&conn, "late-0")
            .unwrap()
            .unwrap()
            .plan_id,
        "original-day"
    );
    assert_eq!(
        crate::read_plan_item_snapshot(&conn, "late-1")
            .unwrap()
            .unwrap()
            .plan_id,
        "original-day"
    );
}

#[test]
fn regeneration_undo_and_explicit_deletion_preserve_independent_work() {
    let scratch = Scratch::new("regeneration-undo");
    let mut conn = open_seeded(
        &scratch.path,
        "regeneration-test",
        &regeneration_state("desktop"),
    );
    enable_primary(&conn).unwrap();
    persist_operation_to_database(&mut conn, &regeneration_operation(false)).unwrap();
    merge_and_rematerialize(&conn, vec![Op {id:"offline-add".into(),device_id:"phone".into(),sequence:1,
        timestamp:"2026-09-09T12:00:00Z".into(),op_type:"add_plan_item".into(),payload_json:json!({"planId":"original-day","parentId":null,"item":regeneration_item("offline-task")}).to_string()}]).unwrap();
    crate::undo_last_operation_in_database(&mut conn)
        .unwrap()
        .unwrap();
    assert!(crate::read_plan_item_snapshot(&conn, "offline-task")
        .unwrap()
        .is_some());
    assert!(crate::read_plan_item_snapshot(&conn, "template-task")
        .unwrap()
        .is_some());
    assert!(crate::read_plan_item_snapshot(&conn, "fresh-task")
        .unwrap()
        .is_none());
    crate::redo_last_operation_in_database(&mut conn)
        .unwrap()
        .unwrap();
    assert!(crate::read_plan_item_snapshot(&conn, "offline-task")
        .unwrap()
        .is_some());
    assert!(crate::read_plan_item_snapshot(&conn, "fresh-task")
        .unwrap()
        .is_some());
    for (seq, ty, payload) in [
        (4, "delete_plan_item", json!({"itemId":"template-task"})),
        (
            5,
            "patch_plan_item",
            json!({"itemId":"template-task","patch":{"text":"Stale edit after explicit deletion"}}),
        ),
        (6, "delete_plan_item", json!({"itemId":"offline-task"})),
    ] {
        persist_operation_to_database(
            &mut conn,
            &json!({"id":format!("delete-{seq}"),"deviceId":"desktop","sequence":seq,
            "timestamp":format!("2099-01-01T00:00:{seq}Z"),"type":ty,"payload":payload}),
        )
        .unwrap();
    }
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    rematerialize(&conn).unwrap();
    assert!(crate::read_plan_item_snapshot(&conn, "template-task")
        .unwrap()
        .is_none());
    assert!(crate::read_plan_item_snapshot(&conn, "offline-task")
        .unwrap()
        .is_none());
}

#[test]
fn regeneration_recovery_restores_saved_text_without_replacing_the_current_day() {
    let scratch = Scratch::new("regeneration-recovery");
    let mut conn = open_seeded(
        &scratch.path,
        "regeneration-test",
        &regeneration_state("phone"),
    );
    enable_primary(&conn).unwrap();
    let creation = json!({"id":"phone-add","deviceId":"phone","sequence":1,"timestamp":"2026-09-09T10:00:00Z",
        "type":"add_plan_item","payload":{"planId":"original-day","planDate":"2026-09-09","parentId":null,"item":regeneration_item("lost-task")}});
    persist_operation_to_database(&mut conn, &creation).unwrap();
    persist_operation_to_database(&mut conn, &json!({"id":"phone-save","deviceId":"phone","sequence":2,"timestamp":"2026-09-09T10:01:00Z",
        "type":"patch_plan_item","payload":{"planId":"original-day","itemId":"lost-task","patch":{"text":"Synthetic final saved text","html":"<b>Synthetic final saved text</b>"}}})).unwrap();
    // Model the materialized output of a pre-fix replacement, then compact it.
    // Retained local history is the only remaining copy of this task.
    conn.execute("delete from plans where id = 'original-day'", [])
        .unwrap();
    crate::insert_plan(&conn, &json!({"id":"old-client-replacement","date":"2026-09-09","title":"Current day","dailyReminder":"",
        "createdAt":"2026-09-09T11:00:00Z","items":[regeneration_item("current-task")]})).unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    let entries = crate::list_recovery_entries_from_database(&conn).unwrap();
    let entry = entries["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["operationId"] == "phone-add")
        .unwrap();
    assert_eq!(entry["restoredItemCount"], 1);
    assert_eq!(entry["preview"], "Synthetic final saved text");
    crate::restore_recovery_entry_in_database(&mut conn, entry["historyId"].as_str().unwrap())
        .unwrap();
    let restored = crate::read_plan_item_snapshot(&conn, "lost-task")
        .unwrap()
        .unwrap();
    assert_eq!(restored.plan_id, "old-client-replacement");
    assert_eq!(restored.item["text"], "Synthetic final saved text");
    assert!(crate::restore_recovery_entry_in_database(
        &mut conn,
        entry["historyId"].as_str().unwrap()
    )
    .unwrap()
    .is_none());
    crate::undo_last_operation_in_database(&mut conn)
        .unwrap()
        .unwrap();
    assert!(crate::read_plan_item_snapshot(&conn, "lost-task")
        .unwrap()
        .is_none());
    crate::redo_last_operation_in_database(&mut conn)
        .unwrap()
        .unwrap();
    assert_eq!(
        crate::read_plan_item_snapshot(&conn, "lost-task")
            .unwrap()
            .unwrap()
            .item,
        restored.item
    );
    assert!(crate::read_plan_item_snapshot(&conn, "current-task")
        .unwrap()
        .is_some());
    rematerialize(&conn).unwrap();
    assert_eq!(
        crate::read_plan_item_snapshot(&conn, "lost-task")
            .unwrap()
            .unwrap()
            .item,
        restored.item
    );
}

#[test]
fn regeneration_edit_and_alias_survive_repeated_replacement_before_offline_sync() {
    let scratch = Scratch::new("regeneration-repeated");
    let mut conn = open_seeded(
        &scratch.path,
        "regeneration-test",
        &regeneration_state("desktop"),
    );
    enable_primary(&conn).unwrap();
    persist_operation_to_database(&mut conn, &regeneration_operation(true)).unwrap();
    let mut second = regeneration_operation(false);
    second["id"] = json!("regenerate-again");
    second["sequence"] = json!(2);
    second["timestamp"] = json!("2026-09-09T12:00:00Z");
    second["payload"]["replaceItems"] = json!([regeneration_item("fresh-task")]);
    second["payload"]["requireUntouched"] = json!(false);
    second["payload"]["generatedPlan"]["items"] = json!([regeneration_item("second-fresh-task")]);
    persist_operation_to_database(&mut conn, &second).unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    for (sequence, ty, payload) in [
        (
            1,
            "patch_plan_item",
            json!({"planId":"replacement-day","itemId":"template-task","patch":{"text":"Late saved edit"}}),
        ),
        (
            2,
            "add_plan_item",
            json!({"planId":"replacement-day","parentId":"fresh-task","item":regeneration_item("late-child")}),
        ),
    ] {
        persist_operation_to_database(
            &mut conn,
            &json!({"id":format!("late-{sequence}"),"deviceId":"phone","sequence":sequence,
            "timestamp":"2099-01-01T00:00:00Z","type":ty,"payload":payload}),
        )
        .unwrap();
    }
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    rematerialize(&conn).unwrap();
    assert_eq!(
        crate::read_plan_item_snapshot(&conn, "template-task")
            .unwrap()
            .unwrap()
            .item["text"],
        "Late saved edit"
    );
    assert_eq!(
        crate::read_plan_item_snapshot(&conn, "late-child")
            .unwrap()
            .unwrap()
            .parent_id,
        None
    );
}

#[test]
fn regeneration_legacy_undo_merges_the_previous_day_without_deleting_offline_work() {
    let scratch = Scratch::new("regeneration-legacy-undo");
    let mut conn = open_seeded(
        &scratch.path,
        "regeneration-test",
        &regeneration_state("desktop"),
    );
    enable_primary(&conn).unwrap();
    persist_operation_to_database(&mut conn, &regeneration_operation(true)).unwrap();
    persist_operation_to_database(&mut conn, &json!({"id":"add-after-legacy","deviceId":"desktop","sequence":2,
        "timestamp":"2026-09-09T12:00:00Z","type":"add_plan_item","payload":{"planId":"replacement-day","parentId":null,"item":regeneration_item("offline-task")}})).unwrap();
    let previous = regeneration_state("desktop")["plans"][0].clone();
    persist_operation_to_database(&mut conn, &json!({"id":"old-history-undo","deviceId":"desktop","sequence":3,
        "timestamp":"2026-09-09T13:00:00Z","type":"history_undo","payload":{"operation":{"type":"batch","payload":{"operations":[
            {"type":"delete_plan","payload":{"planId":"replacement-day"}},
            {"type":"insert_plan","payload":{"plan":previous}},
            {"type":"set_active_plan_date","payload":{"date":"2026-09-09"}}
        ]}}}})).unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    rematerialize(&conn).unwrap();
    assert!(crate::read_plan_item_snapshot(&conn, "offline-task")
        .unwrap()
        .is_some());
    assert!(crate::read_plan_item_snapshot(&conn, "template-task")
        .unwrap()
        .is_some());
    assert_eq!(crate::read_plans(&conn).unwrap().len(), 1);
}

#[test]
fn regeneration_preserves_future_fields_in_native_checkpoint_records() {
    let scratch = Scratch::new("regeneration-future-records");
    let mut conn = open_seeded(
        &scratch.path,
        "regeneration-test",
        &regeneration_state("desktop"),
    );
    enable_primary(&conn).unwrap();
    let tx = conn.transaction().unwrap();
    crate::apply_entity_changes(&tx, &json!({"version":2,"deletes":[],"upserts":[
        {"collection":"planDateAliases","key":"original-day","position":0,"patches":[],
            "value":{"id":"original-day","date":"2026-09-09","futureRouting":{"enabled":true}}},
        {"collection":"regeneratedPlanItems","key":"template-task","position":0,"patches":[],
            "value":{"id":"template-task","date":"2026-09-09","item":{"futureTaskField":9},"futureRetention":{"enabled":true}}}
    ]})).unwrap();
    tx.commit().unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    let mut generation = regeneration_operation(false);
    generation["sequence"] = json!(
        metadata_value(&conn, "local_sequence")
            .unwrap()
            .unwrap()
            .parse::<i64>()
            .unwrap()
            + 1
    );
    persist_operation_to_database(&mut conn, &generation).unwrap();
    checkpoint_operation_log_preserving_history(&conn).unwrap();
    rematerialize(&conn).unwrap();
    assert_eq!(
        crate::current_entity(&conn, "planDateAliases", "original-day")
            .unwrap()
            .unwrap()
            .1["futureRouting"]["enabled"],
        true
    );
    let archived = crate::current_entity(&conn, "regeneratedPlanItems", "template-task")
        .unwrap()
        .unwrap()
        .1;
    assert_eq!(archived["futureRetention"]["enabled"], true);
    assert_eq!(archived["item"]["futureTaskField"], 9);
}

include!("../../../tests/ci/history-persistence-driver.rs");

#[test]
fn nearby_devices_converge_over_the_authenticated_local_transport() {
    let sa = Scratch::new("lan-a");
    let sb = Scratch::new("lan-b");
    let a = open_seeded(
        &sa.path,
        "key-a",
        &state("device-A", json!([{ "id": "n1", "title": "Read" }])),
    );
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let keys = lan::LanKeys::derive(&SyncKey::generate());

    let first = lan_exchange(&b, &a, &keys);
    assert_eq!(first.received, 1, "the joiner receives the baseline");
    assert_eq!(b.state()["notes"], json!([{ "id": "n1", "title": "Read" }]));
    assert_eq!(
        a.read(|conn| state_hash(conn, &MATERIALIZED_TABLES).unwrap()),
        b.read(|conn| state_hash(conn, &MATERIALIZED_TABLES).unwrap()),
    );

    a.write(|conn| {
        persist_operation_to_database(
            conn,
            &set_active_plan_date_op(
                "op-a-1",
                "device-A",
                1,
                "2026-06-23T12:00:00.000Z",
                "2027-01-01",
            ),
        )
        .unwrap()
    });
    b.write(|conn| {
        persist_operation_to_database(
            conn,
            &set_active_plan_date_op(
                "op-b-1",
                "device-B",
                1,
                "2026-06-23T13:00:00.000Z",
                "2028-02-02",
            ),
        )
        .unwrap()
    });
    assert_eq!(
        lan_exchange(&a, &b, &keys),
        lan::Outcome {
            received: 1,
            delivered: 1
        }
    );
    assert_eq!(a.operation_ids(), b.operation_ids());
    assert_eq!(a.state()["activePlanDate"], "2028-02-02");
    assert_eq!(domain(&a.state()), domain(&b.state()));

    assert_eq!(lan_exchange(&b, &a, &keys), lan::Outcome::default());
}

#[test]
fn local_sync_moves_only_a_winning_checkpoint_and_then_goes_quiet() {
    let sa = Scratch::new("lan-ckpt-a");
    let sb = Scratch::new("lan-ckpt-b");
    let a = open_seeded(&sa.path, "key-a", &state("device-A", json!([])));
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let keys = lan::LanKeys::derive(&SyncKey::generate());
    lan_exchange(&b, &a, &keys);

    for (round, date) in [(1, "2027-01-01"), (2, "2027-02-02")] {
        a.write(|conn| {
            persist_operation_to_database(
                conn,
                &set_active_plan_date_op(
                    &format!("op-a-{round}"),
                    "device-A",
                    round,
                    &format!("2026-06-23T12:0{round}:00.000Z"),
                    date,
                ),
            )
            .unwrap()
        });
        a.read(|conn| checkpoint_operation_log(conn).unwrap());
        let checkpoint = a.operation_ids();
        assert_eq!(checkpoint.len(), 1);

        // Either side may start the pass; only the newer checkpoint moves.
        let outcome = if round == 1 {
            lan_exchange(&b, &a, &keys)
        } else {
            lan_exchange(&a, &b, &keys)
        };
        assert_eq!(outcome.received + outcome.delivered, 1, "round {round}");
        assert_eq!(b.operation_ids(), checkpoint);
        assert_eq!(b.state()["activePlanDate"], date);
        assert_eq!(domain(&a.state()), domain(&b.state()));

        assert_eq!(lan_exchange(&a, &b, &keys), lan::Outcome::default());
        assert_eq!(lan_exchange(&b, &a, &keys), lan::Outcome::default());
    }

    // A peer still holding an older checkpoint never asks for or resends it.
    let stale = b.read(sync_inventory).unwrap();
    let older = SyncInventory {
        items: vec![InventoryItem {
            id: "older-checkpoint".into(),
            device_id: "device-A".into(),
            sequence: 0,
            generation: Some(1),
        }],
        frontiers: stale.frontiers.clone(),
    };
    let (send, want) = a.read(|conn| diff_against(conn, &older)).unwrap();
    assert!(want.is_empty(), "a losing checkpoint is never requested");
    assert_eq!(send.len(), 1, "the newer checkpoint is offered");
    let (send, want) = a.read(|conn| diff_against(conn, &stale)).unwrap();
    assert!(send.is_empty() && want.is_empty());
}

/// Uses real multicast on the host, so CI runs it as its own step.
#[test]
#[ignore = "needs multicast networking; run with --ignored"]
fn paired_devices_on_one_network_discover_each_other_and_sync() {
    use std::time::Instant;

    let sa = Scratch::new("mdns-a");
    let sb = Scratch::new("mdns-b");
    let a = open_seeded(
        &sa.path,
        "key-a",
        &state("device-A", json!([{ "id": "n1", "title": "Read" }])),
    );
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let a = TestStore::new(a);
    let b = TestStore::new(b);
    let keys = lan::LanKeys::derive(&SyncKey::generate());
    let stranger = lan::LanKeys::derive(&SyncKey::generate());

    let listener = TcpListener::bind("0.0.0.0:0").unwrap();
    let a_port = listener.local_addr().unwrap().port();
    let a_discovery = lan_service::Discovery::start(a_port);
    a_discovery.advertise(&keys.discovery_tag(a_discovery.salt()));
    let b_discovery = lan_service::Discovery::start(
        TcpListener::bind("0.0.0.0:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port(),
    );
    b_discovery.advertise(&keys.discovery_tag(b_discovery.salt()));
    let other = lan_service::Discovery::start(1);
    other.advertise(&stranger.discovery_tag(other.salt()));

    let deadline = Instant::now() + Duration::from_secs(30);
    let addresses = loop {
        let due = b_discovery.due(&keys);
        if b_discovery.advertised_devices() >= 2 && !due.is_empty() {
            assert_eq!(due.len(), 1, "a device with another key is not a peer");
            break due.into_iter().next().unwrap().1;
        }
        assert!(
            Instant::now() < deadline,
            "nearby devices were not discovered: saw {} Balance devices, {} paired",
            b_discovery.advertised_devices(),
            due.len(),
        );
        std::thread::sleep(Duration::from_millis(200));
    };
    assert!(addresses.iter().all(|address| address.port() == a_port));

    std::thread::scope(|scope| {
        let served = scope.spawn(|| {
            let (stream, _) = listener.accept().unwrap();
            lan::serve(stream, &keys, &a)
        });
        let outcome = addresses
            .iter()
            .find_map(|address| lan::sync_with(*address, &keys, &b).ok())
            .expect("sync with the discovered device");
        assert_eq!(outcome.received, 1);
        served.join().unwrap().unwrap();
    });
    assert_eq!(b.state()["notes"], json!([{ "id": "n1", "title": "Read" }]));
}

// ---------------------------------------------------------------------------
// Efficient relay checkpoints: assets, rebuilt checkpoints, resumable downloads
// ---------------------------------------------------------------------------

/// Deterministic high-entropy text, so compression cannot shrink fixtures.
fn noise(len: usize, seed: u64) -> String {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut state = seed | 1;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            alphabet[(state as usize) & 63] as char
        })
        .collect()
}

fn foreground_sync(
    conn: &Connection,
    relay: &ReferenceRelay,
    key: &SyncKey,
) -> relay_client::SyncPassResult {
    relay_client::sync_once(
        conn,
        &relay.url,
        key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap()
}

fn force_compaction(
    conn: &Connection,
    relay: &ReferenceRelay,
    key: &SyncKey,
) -> relay_client::SyncPassResult {
    relay_client::sync_once(
        conn,
        &relay.url,
        key,
        relay_client::SyncOptions::foreground(true).forcing_checkpoint(true),
    )
    .unwrap()
}

fn stat(conn: &Connection, name: &str) -> i64 {
    rebuild_stats(conn)[name].as_i64().unwrap_or(0)
}

fn assert_converged(a: &Connection, b: &Connection) {
    assert_eq!(
        domain(&read_app_state_from_database(a).unwrap().unwrap()),
        domain(&read_app_state_from_database(b).unwrap().unwrap())
    );
}

fn theme_op(id: &str, device: &str, sequence: i64, theme: &str) -> Value {
    patch_preferences_op(
        id,
        device,
        sequence,
        &format!("2026-08-20T10:{:02}:00.000Z", sequence % 60),
        json!({ "themeId": theme }),
    )
}

/// Two devices on one relay, both caught up.
struct Pair {
    relay: ReferenceRelay,
    key: SyncKey,
    a: Connection,
    b: Connection,
    _scratch: (Scratch, Scratch),
}

fn synced_pair(tag: &str, relay: ReferenceRelay, primary: Value) -> Pair {
    let sa = Scratch::new(&format!("{tag}-a"));
    let sb = Scratch::new(&format!("{tag}-b"));
    let a = open_seeded(&sa.path, "key-a", &primary);
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let key = SyncKey::generate();
    foreground_sync(&a, &relay, &key);
    foreground_sync(&b, &relay, &key);
    foreground_sync(&a, &relay, &key);
    assert_converged(&a, &b);
    Pair {
        relay,
        key,
        a,
        b,
        _scratch: (sa, sb),
    }
}

#[test]
fn a_caught_up_device_rebuilds_a_new_checkpoint_instead_of_downloading_it() {
    let mut pair = synced_pair(
        "rebuild-idle",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    for sequence in 1..=5 {
        persist_operation_to_database(
            &mut pair.a,
            &theme_op(
                &format!("idle-{sequence}"),
                "device-A",
                sequence,
                &format!("theme-{sequence}"),
            ),
        )
        .unwrap();
        foreground_sync(&pair.a, &pair.relay, &pair.key);
    }
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_converged(&pair.a, &pair.b);
    let rebuilt_before = stat(&pair.b, "rebuilt");

    assert!(force_compaction(&pair.a, &pair.relay, &pair.key).checkpoint_committed);
    pair.relay.clear_requests();
    let pulled = foreground_sync(&pair.b, &pair.relay, &pair.key);

    assert_eq!(
        pair.relay.downloads_of("blobs"),
        0,
        "{:?}",
        pair.relay.requests()
    );
    assert_eq!(stat(&pair.b, "rebuilt"), rebuilt_before + 1);
    assert_eq!(stat(&pair.b, "mismatched"), 0);
    assert!(pulled.pulled_operations > 0);
    assert_converged(&pair.a, &pair.b);

    // Both devices keep exchanging edits on the new generation.
    persist_operation_to_database(
        &mut pair.b,
        &theme_op("after-rebuild-b", "device-B", 1, "from-b"),
    )
    .unwrap();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    persist_operation_to_database(
        &mut pair.a,
        &theme_op("after-rebuild-a", "device-A", 6, "from-a"),
    )
    .unwrap();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_converged(&pair.a, &pair.b);
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["preferences"]["themeId"],
        "from-a"
    );
}

#[test]
fn operations_the_author_had_not_sent_reach_devices_that_rebuild() {
    let mut pair = synced_pair(
        "rebuild-tail",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    // Edits made offline: the compaction pass covers them before they are sent.
    persist_operation_to_database(&mut pair.a, &theme_op("tail-1", "device-A", 1, "tail-one"))
        .unwrap();
    persist_operation_to_database(&mut pair.a, &theme_op("tail-2", "device-A", 2, "tail-two"))
        .unwrap();
    let compacted = force_compaction(&pair.a, &pair.relay, &pair.key);
    assert!(compacted.checkpoint_committed);
    assert_eq!(compacted.pushed_operations, 0);

    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_eq!(
        pair.relay.downloads_of("blobs"),
        0,
        "{:?}",
        pair.relay.requests()
    );
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["preferences"]["themeId"],
        "tail-two"
    );
    assert_converged(&pair.a, &pair.b);
}

#[test]
fn a_device_on_the_previous_generation_finishes_its_batches_then_rebuilds() {
    let mut pair = synced_pair(
        "rebuild-previous",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    persist_operation_to_database(
        &mut pair.a,
        &theme_op("previous-1", "device-A", 1, "sent-before"),
    )
    .unwrap();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    persist_operation_to_database(
        &mut pair.a,
        &theme_op("previous-2", "device-A", 2, "unsent"),
    )
    .unwrap();
    assert!(force_compaction(&pair.a, &pair.relay, &pair.key).checkpoint_committed);

    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    // Only the previous generation's one batch; the checkpoint is rebuilt.
    assert_eq!(
        pair.relay.downloads_of("blobs"),
        1,
        "{:?}",
        pair.relay.requests()
    );
    assert_eq!(stat(&pair.b, "mismatched"), 0);
    assert_converged(&pair.a, &pair.b);
}

#[test]
fn a_device_downloads_the_checkpoint_once_the_previous_generation_is_gone() {
    let mut pair = synced_pair(
        "rebuild-expired",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    persist_operation_to_database(
        &mut pair.a,
        &theme_op("expired-1", "device-A", 1, "sent-before"),
    )
    .unwrap();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    assert!(force_compaction(&pair.a, &pair.relay, &pair.key).checkpoint_committed);
    pair.relay.expire_previous();
    let downloaded_before = stat(&pair.b, "downloaded");

    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_eq!(
        pair.relay.downloads_of("blobs"),
        1,
        "{:?}",
        pair.relay.requests()
    );
    assert_eq!(stat(&pair.b, "downloaded"), downloaded_before + 1);
    assert_eq!(stat(&pair.b, "mismatched"), 0);
    assert_converged(&pair.a, &pair.b);
}

#[test]
fn a_rebuild_that_misses_its_fingerprint_downloads_and_heals_the_drift() {
    let mut pair = synced_pair(
        "rebuild-drift",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    persist_operation_to_database(&mut pair.a, &theme_op("drift-1", "device-A", 1, "author"))
        .unwrap();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    // Corrupt the receiver's copy of one operation, as a storage or replay
    // bug might; its rebuilt checkpoint can no longer match the author's.
    let tampered = pair
        .b
        .execute(
            "UPDATE operations SET payload_json = ?1 WHERE id = 'drift-1'",
            [json!({ "patch": { "themeId": "drifted" } }).to_string()],
        )
        .unwrap();
    assert_eq!(tampered, 1);
    crate::sync::rematerialize(&pair.b).unwrap();
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["preferences"]["themeId"],
        "drifted"
    );

    assert!(force_compaction(&pair.a, &pair.relay, &pair.key).checkpoint_committed);
    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);

    assert_eq!(stat(&pair.b, "mismatched"), 1);
    assert!(rebuild_stats(&pair.b)["lastMismatchAtMs"].as_i64().unwrap() > 0);
    assert_eq!(
        pair.relay.downloads_of("blobs"),
        1,
        "{:?}",
        pair.relay.requests()
    );
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["preferences"]["themeId"],
        "author"
    );
    assert_converged(&pair.a, &pair.b);
}

#[test]
fn a_large_string_is_uploaded_once_and_downloaded_once_per_device() {
    let mut pair = synced_pair(
        "assets-once",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    let image = format!("data:image/png;base64,{}", noise(200 * 1024, 7));
    persist_operation_to_database(
        &mut pair.a,
        &set_active_plan_date_op("image-1", "device-A", 1, "2026-08-20T10:00:00Z", &image),
    )
    .unwrap();
    pair.relay.clear_requests();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    let assets = pair.relay.assets();
    assert_eq!(assets.len(), 1, "{assets:?}");
    let uploads = |relay: &ReferenceRelay| {
        relay
            .requests()
            .iter()
            .filter(|request| request.starts_with("PUT /v3/assets/"))
            .count()
    };
    let chunks = assets[0].1.div_ceil(96 * 1024) as usize;
    assert_eq!(uploads(&pair.relay), chunks);

    // The same string again: nothing new to upload.
    persist_operation_to_database(
        &mut pair.a,
        &set_active_plan_date_op(
            "image-2",
            "device-A",
            2,
            "2026-08-20T10:01:00Z",
            "2026-08-21",
        ),
    )
    .unwrap();
    persist_operation_to_database(
        &mut pair.a,
        &set_active_plan_date_op("image-3", "device-A", 3, "2026-08-20T10:02:00Z", &image),
    )
    .unwrap();
    pair.relay.clear_requests();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    assert_eq!(uploads(&pair.relay), 0);
    assert_eq!(pair.relay.assets().len(), 1);

    // The other device fetches it once, though two operations carry it.
    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_eq!(
        pair.relay.downloads_of("assets"),
        chunks,
        "{:?}",
        pair.relay.requests()
    );
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["activePlanDate"],
        image
    );

    // A device already holding the string never fetches it again.
    persist_operation_to_database(
        &mut pair.a,
        &set_active_plan_date_op(
            "image-4",
            "device-A",
            4,
            "2026-08-20T10:03:00Z",
            "2026-08-22",
        ),
    )
    .unwrap();
    persist_operation_to_database(
        &mut pair.a,
        &set_active_plan_date_op("image-5", "device-A", 5, "2026-08-20T10:04:00Z", &image),
    )
    .unwrap();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_eq!(
        pair.relay.downloads_of("assets"),
        0,
        "{:?}",
        pair.relay.requests()
    );
    assert_converged(&pair.a, &pair.b);
}

#[test]
fn a_new_device_receives_checkpointed_large_strings_as_assets() {
    let relay = ReferenceRelay::debug();
    let image = noise(300 * 1024, 11);
    let mut primary = state("device-A", json!([]));
    primary["notes"] = json!([{ "id": "note-image", "title": image, "items": [], "createdAt": "c", "updatedAt": "u" }]);
    let pair = synced_pair("assets-checkpoint", relay, primary);
    assert_eq!(pair.relay.assets().len(), 1);
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["notes"][0]["title"],
        image
    );
}

#[test]
fn a_missing_asset_holds_the_cursor_until_a_checkpoint_restores_it() {
    let mut pair = synced_pair(
        "assets-missing",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    let image = noise(40 * 1024, 13);
    persist_operation_to_database(
        &mut pair.a,
        &set_active_plan_date_op("lost-image", "device-A", 1, "2026-08-20T10:00:00Z", &image),
    )
    .unwrap();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    let token = pair.relay.assets()[0].0.clone();
    pair.relay.delete_asset(&token);

    let cursor = |conn: &Connection| -> i64 {
        conn.query_row("SELECT cursor FROM sync_relay_state", [], |row| row.get(0))
            .unwrap()
    };
    let before = cursor(&pair.b);
    let error = relay_client::sync_once(
        &pair.b,
        &pair.relay.url,
        &pair.key,
        relay_client::SyncOptions::foreground(true),
    )
    .unwrap_err();
    assert!(error.to_string().contains("asset"), "{error}");
    assert_eq!(
        cursor(&pair.b),
        before,
        "never acknowledge past a batch missing its asset"
    );
    let quarantined: i64 = pair
        .b
        .query_row("SELECT count(*) FROM sync_relay_quarantine", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(quarantined, 1);

    // The author's next compaction uploads every asset its checkpoint needs.
    assert!(force_compaction(&pair.a, &pair.relay, &pair.key).checkpoint_committed);
    assert_eq!(pair.relay.assets().len(), 1);
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["activePlanDate"],
        image
    );
    assert_converged(&pair.a, &pair.b);
}

/// A primary whose checkpoint body spans several relay chunks: many notes,
/// each below the asset threshold.
fn multi_chunk_primary() -> Value {
    let mut primary = state("device-A", json!([]));
    primary["notes"] = (0..60)
        .map(|index| json!({ "id": format!("note-{index}"), "title": noise(10 * 1024, index + 100), "items": [], "createdAt": "c", "updatedAt": "u" }))
        .collect::<Vec<_>>()
        .into();
    primary
}

fn cached_chunks(directory: &std::path::Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(directory).into_iter().flatten().flatten() {
        if entry.path().is_dir() {
            found.extend(cached_chunks(&entry.path()));
        } else if entry
            .path()
            .extension()
            .is_some_and(|extension| extension == "chunk")
        {
            found.push(entry.path());
        }
    }
    found
}

#[test]
fn an_interrupted_checkpoint_download_resumes_and_a_corrupt_cache_heals() {
    for corrupt in [false, true] {
        let relay = ReferenceRelay::debug();
        let sa = Scratch::new("resume-a");
        let sb = Scratch::new("resume-b");
        let a = open_seeded(&sa.path, "key-a", &multi_chunk_primary());
        let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
        enable_primary(&a).unwrap();
        enable_joiner(&b).unwrap();
        let key = SyncKey::generate();
        assert!(foreground_sync(&a, &relay, &key).checkpoint_committed);
        let cache = std::env::temp_dir().join(format!(
            "balance-resume-{}-{corrupt}-{}",
            std::process::id(),
            noise(8, corrupt as u64 + 3)
        ));
        let options =
            || relay_client::SyncOptions::foreground(true).with_download_cache(cache.clone());

        relay.fail_downloads_after(Some(2));
        assert!(relay_client::sync_once(&b, &relay.url, &key, options()).is_err());
        assert_eq!(cached_chunks(&cache).len(), 2);
        relay.fail_downloads_after(None);
        relay.clear_requests();
        if corrupt {
            for chunk in cached_chunks(&cache) {
                let length = std::fs::metadata(&chunk).unwrap().len() as usize;
                std::fs::write(&chunk, vec![7_u8; length]).unwrap();
            }
        }
        relay_client::sync_once(&b, &relay.url, &key, options()).unwrap();
        let chunks = relay.checkpoint_chunks();
        assert!(chunks >= 3, "the fixture must span several chunks");
        // Chunks 0 and 1 come from the cache. Bad cached chunks fail the
        // whole blob, which is then fetched once more from scratch.
        let expected = if corrupt {
            chunks - 2 + chunks
        } else {
            chunks - 2
        };
        assert_eq!(
            relay.downloads_of("blobs"),
            expected,
            "{:?}",
            relay.requests()
        );
        assert_converged(&a, &b);
        assert!(
            cached_chunks(&cache).is_empty(),
            "the cache is cleared after use"
        );
        let _ = std::fs::remove_dir_all(&cache);
    }
}

#[test]
fn a_large_download_reports_progress_up_to_its_full_size() {
    let relay = ReferenceRelay::debug();
    let sa = Scratch::new("progress-a");
    let sb = Scratch::new("progress-b");
    let mut primary = multi_chunk_primary();
    primary["notes"][0]["title"] = json!(noise(400 * 1024, 21));
    let a = open_seeded(&sa.path, "key-a", &primary);
    let b = open_seeded(&sb.path, "key-b", &state("device-B", json!([])));
    enable_primary(&a).unwrap();
    enable_joiner(&b).unwrap();
    let key = SyncKey::generate();
    foreground_sync(&a, &relay, &key);

    let events = Arc::new(Mutex::new(Vec::<relay_client::DownloadProgress>::new()));
    let sink = {
        let events = events.clone();
        Arc::new(move |progress| events.lock().unwrap().push(progress))
            as relay_client::ProgressSink
    };
    relay_client::sync_once(
        &b,
        &relay.url,
        &key,
        relay_client::SyncOptions::foreground(true).with_progress(sink),
    )
    .unwrap();
    assert_converged(&a, &b);

    let events = events.lock().unwrap();
    assert!(events.len() >= 2, "{events:?}");
    assert!(
        events
            .windows(2)
            .all(|pair| pair[0].received_bytes <= pair[1].received_bytes),
        "{events:?}"
    );
    assert!(
        events
            .iter()
            .all(|event| event.received_bytes <= event.expected_bytes),
        "{events:?}"
    );
    let last = events.last().unwrap();
    assert_eq!(
        last.received_bytes, last.expected_bytes,
        "the last report is complete"
    );
    // The body spans several chunks and the large title is an asset of its own.
    assert!(last.received_bytes > 3 * 96 * 1024, "{last:?}");
}

#[test]
fn a_checkpoint_whose_header_would_be_too_large_is_simply_downloaded() {
    let mut pair = synced_pair(
        "header-too-large",
        ReferenceRelay::debug(),
        state("device-A", json!([])),
    );
    // Many unsent mid-sized edits: too much to describe in a manifest header.
    for sequence in 1..=30 {
        persist_operation_to_database(
            &mut pair.a,
            &patch_preferences_op(
                &format!("bulky-{sequence}"),
                "device-A",
                sequence,
                &format!("2026-08-20T11:{sequence:02}:00.000Z"),
                json!({ format!("futureBulk{sequence}"): noise(12 * 1024, sequence as u64 + 40) }),
            ),
        )
        .unwrap();
    }
    assert!(force_compaction(&pair.a, &pair.relay, &pair.key).checkpoint_committed);
    let downloaded_before = stat(&pair.b, "downloaded");
    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_eq!(
        pair.relay.downloads_of("blobs"),
        pair.relay.checkpoint_chunks()
    );
    // Without a header there was nothing to try, so nothing is counted.
    assert_eq!(stat(&pair.b, "downloaded"), downloaded_before);
    assert_converged(&pair.a, &pair.b);
}

#[test]
fn devices_converge_through_compactions_on_a_relay_without_new_features() {
    let mut pair = synced_pair(
        "legacy-compaction",
        ReferenceRelay::legacy(),
        state("device-A", json!([])),
    );
    persist_operation_to_database(&mut pair.a, &theme_op("legacy-1", "device-A", 1, "before"))
        .unwrap();
    foreground_sync(&pair.a, &pair.relay, &pair.key);
    persist_operation_to_database(&mut pair.a, &theme_op("legacy-2", "device-A", 2, "unsent"))
        .unwrap();
    assert!(force_compaction(&pair.a, &pair.relay, &pair.key).checkpoint_committed);
    pair.relay.clear_requests();
    foreground_sync(&pair.b, &pair.relay, &pair.key);
    assert_eq!(
        pair.relay.downloads_of("blobs"),
        1,
        "{:?}",
        pair.relay.requests()
    );
    assert_eq!(stat(&pair.b, "rebuilt"), 0);
    assert_eq!(
        read_app_state_from_database(&pair.b).unwrap().unwrap()["preferences"]["themeId"],
        "unsent"
    );
    assert_converged(&pair.a, &pair.b);
}
