//! Multi-device sync for Balance.
//!
//! The database stays a normal SQLCipher-encrypted file (see `open_database_at`
//! in the crate root). The only replicated table is `operations`: an append-only
//! log of immutable rows with globally-unique TEXT ids, a canonical total order
//! of `(timestamp, device_id, sequence)`, and a deterministic materializer
//! (`apply_operation`, driven by [`rematerialize`]).
//!
//! Globally unique operation ids make repeated delivery idempotent, and between
//! checkpoints they make direct local-network reconciliation an id-set diff.
//! A checkpoint adds a compact per-device sequence frontier so an offline peer
//! cannot resurrect removed history. No native SQLite extension is involved.
//!
//! Compaction (checkpointing) is the one operation that *removes* ops. The
//! resulting `replace_full_state` baseline carries the highest sequence covered
//! for each device.
//!
//! These are free functions over `&Connection` so they compose with the app's
//! existing connection lifecycle rather than owning their own.
#![allow(dead_code)]

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::path::Path;

use rand::RngCore;
use rusqlite::types::Value;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use sha2::{Digest, Sha256};

pub mod crypto;
pub mod diagnostics;
pub mod entities;
pub mod lan;
pub mod lan_service;
#[cfg(test)]
pub mod relay;
pub mod relay_assets;
pub mod relay_client;

/// Wire-protocol version. Bump only for incompatible framing/semantics changes.
// v6 stores generic record patches and checkpoints every collection. Older
// writers cannot safely compact this state; v4/v5 remain readable for upgrades.
// v7 preserves split-created tasks when their placement anchor moved/deleted.
// Older replay engines must stop before applying or checkpointing v7 edits.
pub const PROTOCOL_VERSION: u32 = 8;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub enum Error {
    Sqlite(rusqlite::Error),
    Crypto(String),
    Codec(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Sqlite(e) => write!(f, "sqlite: {e}"),
            Error::Crypto(e) => write!(f, "crypto: {e}"),
            Error::Codec(e) => write!(f, "codec: {e}"),
        }
    }
}
impl std::error::Error for Error {}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Error::Sqlite(e)
    }
}
impl Error {
    pub fn into_string(self) -> String {
        self.to_string()
    }
}

/// One row of the replicated `operations` log, exactly as it is stored.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Op {
    pub id: String,
    pub device_id: String,
    pub sequence: i64,
    #[serde(rename = "type")]
    pub op_type: String,
    pub timestamp: String,
    pub payload_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct InventoryItem {
    pub id: String,
    pub device_id: String,
    pub sequence: i64,
    /// Present only for the full-state checkpoint, so a peer can tell whether
    /// it would win before asking for the whole state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct SyncInventory {
    pub items: Vec<InventoryItem>,
    pub frontiers: HashMap<String, i64>,
}

/// The database side of a direct exchange. The transport calls these between
/// socket reads and writes; each implementation decides how it gets a
/// connection (a borrowed one in tests, a freshly opened and globally guarded
/// one in the app) so that **no lock and no connection is held across socket
/// I/O**.
pub trait SyncStore {
    /// Current post-checkpoint operations plus compact covered frontiers.
    fn inventory(&self) -> Result<SyncInventory>;
    /// `(ops the peer is missing, ids this device wants from the peer)`.
    fn diff(&self, peer: &SyncInventory) -> Result<(Vec<Op>, Vec<String>)>;
    /// Full rows for the requested ids; ids this device lacks are skipped.
    fn ops_by_id(&self, ids: &[String]) -> Result<Vec<Op>>;
    /// Merge received ops, rematerializing state if anything was inserted.
    /// Returns the number of ops actually inserted.
    fn merge(&self, ops: Vec<Op>) -> Result<usize>;
}

/// [`SyncStore`] over an already-open connection (tests and [`selftest`]).
pub struct ConnectionStore<'a>(pub &'a Connection);

impl SyncStore for ConnectionStore<'_> {
    fn inventory(&self) -> Result<SyncInventory> {
        sync_inventory(self.0)
    }

    fn diff(&self, peer: &SyncInventory) -> Result<(Vec<Op>, Vec<String>)> {
        diff_against(self.0, peer)
    }

    fn ops_by_id(&self, ids: &[String]) -> Result<Vec<Op>> {
        ops_by_id(self.0, ids)
    }

    fn merge(&self, ops: Vec<Op>) -> Result<usize> {
        merge_and_rematerialize(self.0, ops)
    }
}

// ---------------------------------------------------------------------------
// Op-log reads
// ---------------------------------------------------------------------------

/// Ensure the compact per-device checkpoint frontiers table exists.
pub fn ensure_sync_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "create table if not exists sync_frontiers (
           device_id text primary key,
           sequence integer not null
         );",
    )?;
    Ok(())
}

pub fn sync_frontiers(conn: &Connection) -> Result<HashMap<String, i64>> {
    ensure_sync_tables(conn)?;
    let mut stmt = conn.prepare("SELECT device_id, sequence FROM sync_frontiers")?;
    let frontiers = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    Ok(frontiers)
}

fn row_to_op(row: &rusqlite::Row<'_>) -> rusqlite::Result<Op> {
    Ok(Op {
        id: row.get(0)?,
        device_id: row.get(1)?,
        sequence: row.get(2)?,
        op_type: row.get(3)?,
        timestamp: row.get(4)?,
        payload_json: row.get(5)?,
    })
}

const SELECT_OPS: &str = "SELECT id, device_id, sequence, type, timestamp, payload_json \
     FROM operations ORDER BY timestamp, device_id, sequence, id";

/// Ids of every op held locally.
pub fn local_op_ids(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT id FROM operations ORDER BY timestamp, device_id, sequence, id")?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(ids)
}

/// Every op held locally, in canonical order.
pub fn all_ops(conn: &Connection) -> Result<Vec<Op>> {
    let mut stmt = conn.prepare(SELECT_OPS)?;
    let ops = stmt
        .query_map([], row_to_op)?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(ops)
}

fn contains_retired_snapshot_field(value: &JsonValue) -> bool {
    match value {
        JsonValue::Object(object) => {
            object.contains_key("goalData")
                || object.contains_key("listsMetricsData")
                || object
                    .iter()
                    .filter(|(key, _)| {
                        !matches!(
                            key.as_str(),
                            "entityChanges" | "replicatedEntities" | "state"
                        )
                    })
                    .any(|(_, value)| contains_retired_snapshot_field(value))
        }
        JsonValue::Array(values) => values.iter().any(contains_retired_snapshot_field),
        _ => false,
    }
}

fn validate_storage_payload(payload: &JsonValue) -> Result<()> {
    if let Some(changes) = payload.get("entityChanges") {
        match changes.get("version").and_then(JsonValue::as_i64) {
            Some(1) => (), // Existing immutable operation/history format.
            Some(2) => entities::validate(changes).map_err(Error::Codec)?,
            _ => {
                return Err(Error::Codec(
                    "Update required: unsupported entity change version".into(),
                ))
            }
        }
    }
    if let Some(snapshot) = payload.get("replicatedEntities") {
        entities::validate(snapshot).map_err(Error::Codec)?;
    }
    if let Some(operations) = payload.get("operations").and_then(JsonValue::as_array) {
        for operation in operations {
            if let Some(nested) = operation.get("payload") {
                validate_storage_payload(nested)?;
            }
        }
    }
    if let Some(nested) = payload
        .get("operation")
        .and_then(|operation| operation.get("payload"))
    {
        validate_storage_payload(nested)?;
    }
    Ok(())
}

fn validate_current_operation(op: &Op) -> Result<JsonValue> {
    let payload: JsonValue = serde_json::from_str(&op.payload_json)
        .map_err(|error| Error::Codec(format!("invalid operation payload: {error}")))?;
    validate_storage_payload(&payload)?;
    if contains_retired_snapshot_field(&payload) {
        return Err(Error::Codec(
            "operation contains retired full-state entity fields".into(),
        ));
    }
    if op.op_type == "replace_full_state" {
        let generation = payload
            .get("generation")
            .and_then(JsonValue::as_i64)
            .ok_or_else(|| Error::Codec("checkpoint is missing its generation".into()))?;
        if generation < 1 || !payload.get("frontiers").is_some_and(JsonValue::is_object) {
            return Err(Error::Codec(
                "checkpoint does not use current frontier metadata".into(),
            ));
        }
        if payload.get("replaces").is_some() || payload.get("legacyReplaces").is_some() {
            return Err(Error::Codec(
                "checkpoint contains retired replacement-id metadata".into(),
            ));
        }
    }
    Ok(payload)
}

/// Full rows for `ids` in canonical order; unknown ids are skipped.
pub fn ops_by_id(conn: &Connection, ids: &[String]) -> Result<Vec<Op>> {
    let unique: Vec<&String> = {
        let mut seen = HashSet::new();
        ids.iter().filter(|id| seen.insert(id.as_str())).collect()
    };
    let mut ops = Vec::with_capacity(unique.len());
    // Stay well below SQLite's bound-parameter limit.
    for chunk in unique.chunks(500) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let mut stmt = conn.prepare(&format!(
            "SELECT id, device_id, sequence, type, timestamp, payload_json \
             FROM operations WHERE id IN ({placeholders})"
        ))?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(chunk.iter()), row_to_op)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        ops.extend(rows);
    }
    ops.sort_by(compare_canonical);
    Ok(ops)
}

pub fn sync_inventory(conn: &Connection) -> Result<SyncInventory> {
    let checkpoint = current_checkpoint(conn)?;
    let mut stmt = conn.prepare("SELECT id, device_id, sequence, type FROM operations")?;
    let items = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?
        .into_iter()
        .map(|(id, device_id, sequence, op_type)| {
            let generation = (op_type == "replace_full_state").then(|| {
                checkpoint
                    .as_ref()
                    .filter(|(_, current)| *current == id)
                    .map_or(0, |(generation, _)| *generation)
            });
            InventoryItem {
                id,
                device_id,
                sequence,
                generation,
            }
        })
        .collect();
    Ok(SyncInventory {
        items,
        frontiers: sync_frontiers(conn)?,
    })
}

/// The responder's half of reconciliation: what the peer is missing, and what
/// this device wants back. Checkpoint frontiers suppress compacted operations,
/// and a checkpoint moves only toward the side where it would win, so two
/// peers never resend a losing full state on every pass.
pub fn diff_against(conn: &Connection, peer: &SyncInventory) -> Result<(Vec<Op>, Vec<String>)> {
    let mine = sync_inventory(conn)?;
    let mine_ids: HashSet<&str> = mine.items.iter().map(|item| item.id.as_str()).collect();
    let peer_ids: HashSet<&str> = peer.items.iter().map(|item| item.id.as_str()).collect();
    let checkpoint_of = |inventory: &SyncInventory| {
        inventory
            .items
            .iter()
            .filter_map(|item| {
                item.generation
                    .map(|generation| (generation, item.id.clone()))
            })
            .max()
    };
    let my_checkpoint = checkpoint_of(&mine);
    let peer_checkpoint = checkpoint_of(peer);
    let covered = |frontiers: &HashMap<String, i64>, item: &InventoryItem| {
        frontiers
            .get(&item.device_id)
            .is_some_and(|sequence| item.sequence <= *sequence)
    };

    let want = peer
        .items
        .iter()
        .filter(|item| !mine_ids.contains(item.id.as_str()))
        .filter(|item| match item.generation {
            Some(generation) => my_checkpoint
                .as_ref()
                .map_or(true, |current| (generation, item.id.clone()) > *current),
            None => !covered(&mine.frontiers, item),
        })
        .map(|item| item.id.clone())
        .collect::<Vec<_>>();

    let send = mine
        .items
        .iter()
        .filter(|item| !peer_ids.contains(item.id.as_str()))
        .filter(|item| match item.generation {
            Some(generation) => peer_checkpoint
                .as_ref()
                .map_or(true, |theirs| (generation, item.id.clone()) > *theirs),
            None => !covered(&peer.frontiers, item),
        })
        .map(|item| item.id.clone())
        .collect::<Vec<_>>();

    Ok((ops_by_id(conn, &send)?, want))
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

fn checkpoint_frontiers(op: &Op) -> std::collections::HashMap<String, i64> {
    if op.op_type != "replace_full_state" {
        return Default::default();
    }
    serde_json::from_str::<JsonValue>(&op.payload_json)
        .ok()
        .and_then(|payload| payload.get("frontiers").cloned())
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

fn checkpoint_generation(op: &Op) -> i64 {
    if op.op_type != "replace_full_state" {
        return -1;
    }
    serde_json::from_str::<JsonValue>(&op.payload_json)
        .ok()
        .and_then(|payload| payload.get("generation").and_then(JsonValue::as_i64))
        .unwrap_or(0)
}

/// The id of the checkpoint this device's log starts from.
pub(crate) fn current_checkpoint_id(conn: &Connection) -> Result<Option<String>> {
    Ok(current_checkpoint(conn)?.map(|(_, id)| id))
}

fn current_checkpoint(conn: &Connection) -> Result<Option<(i64, String)>> {
    let mut stmt = conn.prepare(
        "SELECT id, payload_json FROM operations WHERE type = 'replace_full_state' ORDER BY id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut current = None;
    for (id, payload) in rows {
        let value: JsonValue = serde_json::from_str(&payload)
            .map_err(|error| Error::Codec(format!("invalid checkpoint payload: {error}")))?;
        let generation = value
            .get("generation")
            .and_then(JsonValue::as_i64)
            .filter(|generation| *generation >= 1)
            .ok_or_else(|| Error::Codec("checkpoint is missing its current generation".into()))?;
        let candidate = (generation, id);
        if match current.as_ref() {
            None => true,
            Some(prior) => candidate > *prior,
        } {
            current = Some(candidate);
        }
    }
    Ok(current)
}

/// Insert every op this device does not already have, honoring checkpoint
/// frontiers in one transaction.
/// Returns how many ops were inserted; the caller rematerializes iff `> 0`.
pub fn merge_ops(conn: &Connection, ops: &[Op]) -> Result<usize> {
    ensure_sync_tables(conn)?;
    let tx = conn.unchecked_transaction()?;
    let inserted = merge_ops_uncommitted(&tx, ops)?;
    tx.commit()?;
    Ok(inserted.len())
}

fn merge_ops_uncommitted(conn: &Connection, ops: &[Op]) -> Result<Vec<Op>> {
    for op in ops {
        validate_current_operation(op)?;
    }
    let mut inserted = Vec::new();
    {
        let mut existing: HashSet<String> = {
            let mut stmt = conn.prepare("SELECT id FROM operations")?;
            let ids = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<_, _>>()?;
            ids
        };
        let mut frontiers: std::collections::HashMap<String, i64> = {
            let mut stmt = conn.prepare("SELECT device_id, sequence FROM sync_frontiers")?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })?
                .collect::<std::result::Result<_, _>>()?;
            rows
        };
        let active_checkpoint = current_checkpoint(conn)?;

        let mut insert = conn.prepare(
            "INSERT INTO operations (id, device_id, sequence, type, timestamp, payload_json) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?;
        let mut delete_frontier_history =
            conn.prepare("DELETE FROM history_entries WHERE device_id = ?1 AND sequence <= ?2")?;
        let mut upsert_frontier = conn.prepare(
            "INSERT INTO sync_frontiers (device_id, sequence) VALUES (?1, ?2)
             ON CONFLICT(device_id) DO UPDATE SET sequence = max(sequence, excluded.sequence)",
        )?;

        // Select exactly one checkpoint before considering ordinary ops. This
        // prevents a losing checkpoint in the same batch from contributing a
        // frontier and makes the result independent of wire order.
        let incoming_checkpoint = ops
            .iter()
            .filter(|op| op.op_type == "replace_full_state" && !existing.contains(&op.id))
            .max_by_key(|op| (checkpoint_generation(op), op.id.clone()))
            .filter(|op| {
                let candidate = (checkpoint_generation(op), op.id.clone());
                active_checkpoint
                    .as_ref()
                    .map_or(true, |current| candidate > *current)
            });

        if let Some(checkpoint) = incoming_checkpoint {
            conn.execute(
                "DELETE FROM operations WHERE type = 'replace_full_state'",
                [],
            )?;
            insert.execute(params![
                checkpoint.id,
                checkpoint.device_id,
                checkpoint.sequence,
                checkpoint.op_type,
                checkpoint.timestamp,
                checkpoint.payload_json,
            ])?;
            existing.insert(checkpoint.id.clone());
            inserted.push(checkpoint.clone());

            for (device_id, sequence) in checkpoint_frontiers(checkpoint) {
                upsert_frontier.execute(params![device_id, sequence])?;
                frontiers
                    .entry(device_id)
                    .and_modify(|current| *current = (*current).max(sequence))
                    .or_insert(sequence);
            }
        }

        for op in ops.iter().filter(|op| op.op_type != "replace_full_state") {
            if existing.contains(&op.id) {
                continue;
            }
            if frontiers
                .get(&op.device_id)
                .is_some_and(|covered| op.sequence <= *covered)
            {
                continue;
            }
            insert.execute(params![
                op.id,
                op.device_id,
                op.sequence,
                op.op_type,
                op.timestamp,
                op.payload_json,
            ])?;
            existing.insert(op.id.clone());
            inserted.push(op.clone());
        }
        for (device_id, sequence) in &frontiers {
            // Undo/recovery rows are device-local, but they can otherwise
            // survive forever after their replicated operations have been
            // replaced. Persisted frontiers prove these sequences are already
            // represented by an accepted full-state baseline. Consulting the
            // merged frontiers also heals history left by older app versions.
            delete_frontier_history.execute(params![device_id, sequence])?;
            conn.execute(
                "DELETE FROM operations WHERE type != 'replace_full_state' AND device_id = ?1 AND sequence <= ?2",
                params![device_id, sequence],
            )?;
        }
    }
    Ok(inserted)
}

/// [`merge_ops`] plus the state rebuild every caller needs when anything landed.
pub fn merge_and_rematerialize(conn: &Connection, ops: Vec<Op>) -> Result<usize> {
    ensure_sync_tables(conn)?;
    let tx = conn.unchecked_transaction()?;
    let last_existing = last_operation_canonical(&tx)?;
    let mut inserted = merge_ops_uncommitted(&tx, &ops)?;
    let inserted_count = inserted.len();
    if inserted_count > 0
        && inserted.iter().all(|op| op.op_type != "replace_full_state")
        && last_existing.as_ref().map_or(true, |last| {
            inserted
                .iter()
                .all(|op| compare_canonical(op, last) == Ordering::Greater)
        })
    {
        // Ordinary operations created after everything already materialized can
        // be applied directly in canonical order. Rebuilding a large checkpoint
        // for every tiny relay batch made two remote task edits repeatedly erase
        // and reinsert the entire workspace. Checkpoints and out-of-order history
        // still take the full replay path below.
        inserted.sort_by(compare_canonical);
        for op in &inserted {
            let operation = op_value(op)?;
            crate::apply_operation(&tx, &operation).map_err(|error| {
                Error::Codec(format!(
                    "could not apply appended synced operation {} ({}, {}): {error}",
                    op.sequence, op.op_type, op.id
                ))
            })?;
        }
    } else if inserted_count > 0 {
        rematerialize_uncommitted(&tx)?;
    }
    tx.commit()?;
    Ok(inserted_count)
}

fn compare_canonical(left: &Op, right: &Op) -> Ordering {
    left.timestamp
        .cmp(&right.timestamp)
        .then_with(|| left.device_id.cmp(&right.device_id))
        .then_with(|| left.sequence.cmp(&right.sequence))
        .then_with(|| left.id.cmp(&right.id))
}

/// An acknowledged local edit is immutable, including after checkpointing.
pub(crate) fn local_operation_is_durable_retry(
    conn: &Connection,
    operation: &JsonValue,
) -> Result<bool> {
    if !is_sync_enabled(conn)? {
        return Ok(false);
    }
    let device_id = crate::required_string(operation, "deviceId").map_err(Error::Codec)?;
    let sequence = crate::required_i64(operation, "sequence").map_err(Error::Codec)?;
    let covered: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sync_frontiers WHERE device_id = ?1 AND sequence >= ?2)",
        params![device_id, sequence],
        |row| row.get(0),
    )?;
    if covered {
        // A checkpoint can compact a durable edit before its caller retries.
        // Its frontier is the durable acknowledgement after the row is gone.
        return Ok(true);
    }
    let id = crate::required_string(operation, "id").map_err(Error::Codec)?;
    let existing = conn.query_row(
        "SELECT id, device_id, sequence, type, timestamp, payload_json FROM operations WHERE id = ?1",
        [id], row_to_op,
    ).optional()?;
    let Some(existing) = existing else {
        return Ok(false);
    };
    let durable = op_value(&existing)?;
    if ["deviceId", "sequence", "type", "payload"]
        .iter()
        .any(|field| durable[*field] != operation[*field])
    {
        return Err(Error::Codec(
            "cannot change an already persisted sync operation; use a new operation id".into(),
        ));
    }
    // The IPC timestamp can differ from the causal timestamp assigned when the
    // operation became durable. Equal content is nevertheless the same write.
    Ok(true)
}

/// Local edits are applied immediately, so their durable order must follow all
/// operations the device has already observed. Wall clocks (including equal
/// milliseconds on different devices) cannot supply that causal guarantee.
pub(crate) fn local_operation_with_causal_timestamp(
    conn: &Connection,
    operation: &JsonValue,
) -> Result<JsonValue> {
    let mut operation = operation.clone();
    if !is_sync_enabled(conn)? {
        return Ok(operation);
    }
    let id = crate::required_string(&operation, "id").map_err(Error::Codec)?;
    let prior: Option<String> = conn
        .query_row(
            "SELECT timestamp FROM operations WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(timestamp) = prior {
        // Retrying a durable write must not move it past later operations.
        operation["timestamp"] = json!(timestamp);
        return Ok(operation);
    }
    let timestamp = crate::required_string(&operation, "timestamp").map_err(Error::Codec)?;
    let latest: Option<String> = conn.query_row(
        "SELECT max(timestamp) FROM operations WHERE type != 'replace_full_state'",
        [],
        |row| row.get(0),
    )?;
    if let Some(last) = latest {
        if timestamp <= last.as_str() {
            operation["timestamp"] = json!(timestamp_after(&last));
        }
    }
    Ok(operation)
}

/// Replay orders timestamps as opaque strings, including the `unix-ms-...`
/// format produced by native history actions. Never rewrite observed rows or
/// reject a new edit merely because older accepted text is not RFC3339.
fn timestamp_after(last: &str) -> String {
    if let Ok(observed) = chrono::DateTime::parse_from_rfc3339(last) {
        // A timestamp without fractional seconds needs the whole-second step
        // because its trailing Z sorts after a decimal point.
        for step in [
            chrono::Duration::milliseconds(1),
            chrono::Duration::seconds(1),
        ] {
            if let Some(next) = observed.checked_add_signed(step) {
                let candidate = next.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                if candidate.as_str() > last {
                    return candidate;
                }
            }
        }
    }
    if let Some(next) = last
        .strip_prefix("unix-ms-")
        .and_then(|value| value.parse::<u64>().ok())
        .and_then(|value| value.checked_add(1))
    {
        let candidate = format!("unix-ms-{next}");
        if candidate.as_str() > last {
            return candidate;
        }
    }
    // Preserve ordering even for opaque legacy values, numeric-width changes,
    // and overflow. A fixed-width suffix avoids growing the string per edit.
    if let Some((prefix, counter)) = last.rsplit_once('~') {
        if counter.len() == 16 {
            if let Some(next) = u64::from_str_radix(counter, 16)
                .ok()
                .and_then(|n| n.checked_add(1))
            {
                let candidate = format!("{prefix}~{next:016x}");
                if candidate.as_str() > last {
                    return candidate;
                }
            }
        }
    }
    format!("{last}~0000000000000000")
}

fn last_operation_canonical(conn: &Connection) -> Result<Option<Op>> {
    conn.query_row(
        "SELECT id, device_id, sequence, type, timestamp, payload_json
         FROM operations
         ORDER BY timestamp DESC, device_id DESC, sequence DESC, id DESC
         LIMIT 1",
        [],
        row_to_op,
    )
    .optional()
    .map_err(Error::from)
}

fn escape(identifier: &str) -> String {
    identifier.replace('"', "\"\"")
}

// ---------------------------------------------------------------------------
// Enable / pairing metadata
// ---------------------------------------------------------------------------

/// Whether sync has been enabled on this database.
pub fn is_sync_enabled(conn: &Connection) -> Result<bool> {
    let enabled: Option<String> = conn
        .query_row(
            "SELECT value FROM metadata WHERE key = 'sync_enabled'",
            [],
            |r| r.get(0),
        )
        .ok();
    Ok(enabled.as_deref() == Some("true"))
}

fn mark_enabled(conn: &Connection) -> Result<()> {
    conn.execute(
        "INSERT INTO metadata (key, value) VALUES ('sync_enabled','true') \
         ON CONFLICT(key) DO UPDATE SET value='true'",
        [],
    )?;
    Ok(())
}

/// Persist the pairing code (the E2E key) in the encrypted DB for automatic sync.
pub fn store_pairing_code(conn: &Connection, pairing_code: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO metadata (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![crate::SYNC_PAIRING_CODE, pairing_code],
    )?;
    Ok(())
}

/// Read the stored pairing code, if sync has been enabled on this device.
pub fn read_pairing_code(conn: &Connection) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT value FROM metadata WHERE key = ?1",
            params![crate::SYNC_PAIRING_CODE],
            |r| r.get::<_, String>(0),
        )
        .ok())
}

/// Enable sync on the device that holds the canonical data ("Set up sync").
/// Snapshot the current state into a single baseline op and reset the log to
/// just that snapshot. The real data tables are not touched.
pub fn enable_primary(conn: &Connection) -> Result<()> {
    ensure_sync_tables(conn)?;
    conn.execute("DELETE FROM sync_frontiers", [])?;
    checkpoint_operation_log_preserving_history(conn)?;
    mark_enabled(conn)?;
    Ok(())
}

/// Enable sync on a device that will adopt another's data ("Pair with another
/// device"). Clear local domain state and the op log (the caller takes a backup
/// first), then wait to receive the primary's baseline via sync + merge.
pub fn enable_joiner(conn: &Connection) -> Result<()> {
    ensure_sync_tables(conn)?;
    {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "DELETE FROM operations; DELETE FROM history_entries;
             DELETE FROM sync_frontiers;
             DELETE FROM plan_items; DELETE FROM plans;
             DELETE FROM template_options; DELETE FROM template_items; DELETE FROM templates;
             DELETE FROM state_entities;
             DELETE FROM metadata WHERE key = 'replicated_preferences';",
        )?;
        tx.commit()?;
    }
    mark_enabled(conn)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Checkpoints (threshold-driven, coordinator device only)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CheckpointStats {
    pub operations_removed: i64,
    pub history_entries_removed: i64,
}

fn random_id() -> String {
    let mut b = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut b);
    hex(&b)
}

/// Build a `replace_full_state` baseline op from an already-read state,
/// timestamped so it always sorts first in a canonical replay.
///
/// Version frontiers compact the known log in O(device-count) metadata.
fn snapshot_state_op(conn: &Connection, state: &JsonValue) -> Result<JsonValue> {
    let device_id = crate::metadata_value(conn, "device_id")
        .map_err(Error::Codec)?
        .unwrap_or_default();
    ensure_sync_tables(conn)?;
    let mut frontiers = sync_frontiers(conn)?;
    let current_ops = all_ops(conn)?;
    for operation in &current_ops {
        validate_current_operation(operation)?;
    }
    let mut sequences_by_device: HashMap<String, Vec<i64>> = HashMap::new();
    for op in current_ops
        .iter()
        .filter(|op| op.op_type != "replace_full_state")
    {
        sequences_by_device
            .entry(op.device_id.clone())
            .or_default()
            .push(op.sequence);
    }
    for values in sequences_by_device.values_mut() {
        values.sort_unstable();
    }
    for (device_id, values) in sequences_by_device {
        let Some(first) = values.first().copied() else {
            continue;
        };
        let prior = frontiers.get(&device_id).copied();
        let mut contiguous = prior.unwrap_or(if first == 0 { -1 } else { 0 });
        for sequence in values {
            if sequence <= contiguous {
                continue;
            }
            if sequence != contiguous + 1 {
                break;
            }
            contiguous = sequence;
        }
        if prior.is_some() || contiguous >= first {
            frontiers.insert(device_id, contiguous);
        }
    }
    let uncovered = current_ops
        .iter()
        .filter(|op| {
            op.op_type != "replace_full_state"
                && !frontiers
                    .get(&op.device_id)
                    .is_some_and(|covered| op.sequence <= *covered)
        })
        .count();
    if uncovered != 0 {
        return Err(Error::Codec(format!(
            "cannot checkpoint while {uncovered} operation(s) are separated by sequence gaps"
        )));
    }
    let generation = current_checkpoint(conn)?
        .map(|value| value.0 + 1)
        .unwrap_or(1);
    Ok(json!({
        "id": random_id(),
        "deviceId": device_id,
        "sequence": 0,
        "timestamp": CHECKPOINT_TIMESTAMP,
        "type": "replace_full_state",
        "payload": checkpoint_payload(conn, state, generation, &frontiers)?,
    }))
}

/// Sorts before any real ISO-8601 timestamp, so a checkpoint is the replay
/// baseline.
pub(crate) const CHECKPOINT_TIMESTAMP: &str = "0000-00-00T00:00:00.000Z";

/// Relational state and opaque entity rows are replayed together. Frontier
/// metadata is consulted only by reconciliation.
fn checkpoint_payload(
    conn: &Connection,
    state: &JsonValue,
    generation: i64,
    frontiers: &HashMap<String, i64>,
) -> Result<JsonValue> {
    let mut replicated_entities = entities::snapshot(conn).map_err(Error::Codec)?;
    // Image collection is the one deliberate checkpoint GC. Keep its canonical
    // rows aligned with the retained assets in the supplied state.
    if let Some(upserts) = replicated_entities["upserts"].as_array_mut() {
        upserts.retain(|row| {
            row["collection"] != "images"
                || state["images"]
                    .as_array()
                    .is_some_and(|assets| assets.iter().any(|asset| asset["id"] == row["key"]))
        });
    }
    let mut relational_state = state.clone();
    if let Some(object) = relational_state.as_object_mut() {
        for collection in crate::ENTITY_COLLECTIONS {
            object.remove(collection);
        }
    }
    Ok(json!({
        "state": relational_state,
        "replicatedEntities": replicated_entities,
        "generation": generation,
        "frontiers": frontiers
    }))
}

// ---------------------------------------------------------------------------
// Checkpoint fingerprints and local rebuilds
// ---------------------------------------------------------------------------

/// Device-specific values a checkpoint's state carries from its author. A
/// rebuilding device takes them from the blueprint rather than its own
/// metadata; everything else must come out identical.
const AUTHOR_STATE_FIELDS: [&str; 4] = [
    "deviceId",
    "localSequence",
    "historyRevision",
    "activePlanDate",
];

/// Write `value` as JSON with object keys sorted at every level, so equal
/// values always produce equal text whatever order their maps were built in.
fn write_canonical(value: &JsonValue, out: &mut String) {
    match value {
        JsonValue::Object(map) => {
            out.push('{');
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&JsonValue::String(key.clone()).to_string());
                out.push(':');
                write_canonical(&map[key], out);
            }
            out.push('}');
        }
        JsonValue::Array(values) => {
            out.push('[');
            for (index, value) in values.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_canonical(value, out);
            }
            out.push(']');
        }
        other => out.push_str(&other.to_string()),
    }
}

/// A keyed fingerprint of a checkpoint payload. Only devices holding the sync
/// key can compute or check it; the relay learns nothing from it.
pub(crate) fn checkpoint_digest(key: &crypto::SyncKey, payload: &JsonValue) -> String {
    use hmac::{Hmac, Mac};
    let mut canonical = String::new();
    write_canonical(payload, &mut canonical);
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC accepts any key");
    mac.update(b"balance-checkpoint-digest-v1\0");
    mac.update(canonical.as_bytes());
    hex(&mac.finalize().into_bytes())
}

/// Everything about a checkpoint except its bulk: enough for a device that
/// already holds the same operations to rebuild it and prove it got it right.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointBlueprint {
    pub id: String,
    pub device_id: String,
    pub generation: i64,
    pub frontiers: HashMap<String, i64>,
    pub digest: String,
    /// The author's values for [`AUTHOR_STATE_FIELDS`].
    pub author_state: serde_json::Map<String, JsonValue>,
    pub retained_images: Vec<String>,
    /// The checkpoint the author's log started from. Only a device on that
    /// same checkpoint replays to the same state.
    pub base: Option<String>,
}

impl CheckpointBlueprint {
    /// Describe an installed checkpoint operation.
    pub(crate) fn describe(key: &crypto::SyncKey, op: &Op) -> Result<Self> {
        let payload: JsonValue = serde_json::from_str(&op.payload_json)
            .map_err(|error| Error::Codec(format!("invalid checkpoint payload: {error}")))?;
        let author_state = AUTHOR_STATE_FIELDS
            .iter()
            .filter_map(|field| {
                payload["state"]
                    .get(*field)
                    .map(|value| (field.to_string(), value.clone()))
            })
            .collect();
        let retained_images = payload["replicatedEntities"]["upserts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|row| row["collection"] == "images")
            .filter_map(|row| row["key"].as_str().map(str::to_string))
            .collect();
        Ok(Self {
            id: op.id.clone(),
            device_id: op.device_id.clone(),
            generation: checkpoint_generation(op),
            frontiers: checkpoint_frontiers(op),
            digest: checkpoint_digest(key, &payload),
            author_state,
            retained_images,
            base: None,
        })
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Rebuild {
    /// The rebuilt checkpoint is provably identical to the author's.
    Matched(Op),
    /// This device lacks operations the checkpoint covers (or covers more),
    /// so it never attempted a comparison.
    Unavailable(String),
    /// The device has the covered operations but its rebuilt state differs.
    /// It must take the author's copy.
    Mismatched,
}

/// Rebuild the checkpoint described by `blueprint` from this device's own
/// operations plus `tail` (operations the author had not yet sent), inside a
/// transaction that is always rolled back. Nothing on this device changes.
pub(crate) fn rebuild_checkpoint(
    conn: &Connection,
    key: &crypto::SyncKey,
    blueprint: &CheckpointBlueprint,
    tail: &[Op],
) -> Result<Rebuild> {
    ensure_sync_tables(conn)?;
    let tx = conn.unchecked_transaction()?;
    let result = rebuild_checkpoint_uncommitted(&tx, key, blueprint, tail);
    drop(tx);
    result
}

fn rebuild_checkpoint_uncommitted(
    tx: &rusqlite::Transaction<'_>,
    key: &crypto::SyncKey,
    blueprint: &CheckpointBlueprint,
    tail: &[Op],
) -> Result<Rebuild> {
    let local_frontiers = sync_frontiers(tx)?;
    for (device, covered) in &local_frontiers {
        if blueprint
            .frontiers
            .get(device)
            .is_none_or(|target| target < covered)
        {
            return Ok(Rebuild::Unavailable(
                "this device's checkpoint covers operations the new one does not".into(),
            ));
        }
    }
    let base = current_checkpoint(tx)?;
    if base
        .as_ref()
        .is_some_and(|(generation, _)| *generation >= blueprint.generation)
    {
        return Ok(Rebuild::Unavailable(
            "this device already has a newer checkpoint".into(),
        ));
    }
    if base.map(|(_, id)| id) != blueprint.base {
        return Ok(Rebuild::Unavailable(
            "this device started from a different checkpoint".into(),
        ));
    }
    {
        let mut insert = tx.prepare(
            "INSERT OR IGNORE INTO operations (id, device_id, sequence, type, timestamp, payload_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?;
        for op in tail {
            if op.op_type == "replace_full_state" {
                return Ok(Rebuild::Unavailable(
                    "unsent operations include a checkpoint".into(),
                ));
            }
            validate_current_operation(op)?;
            insert.execute(params![
                op.id,
                op.device_id,
                op.sequence,
                op.op_type,
                op.timestamp,
                op.payload_json
            ])?;
        }
    }

    let covers = |op: &Op| {
        blueprint
            .frontiers
            .get(&op.device_id)
            .is_some_and(|target| op.sequence <= *target)
    };
    let ops = all_ops(tx)?;
    let mut sequences: HashMap<&str, HashSet<i64>> = HashMap::new();
    for op in ops
        .iter()
        .filter(|op| op.op_type != "replace_full_state" && covers(op))
    {
        sequences
            .entry(op.device_id.as_str())
            .or_default()
            .insert(op.sequence);
    }
    for (device, target) in &blueprint.frontiers {
        let present = sequences.get(device.as_str());
        let first = match local_frontiers.get(device) {
            Some(covered) => covered + 1,
            None if present.is_some_and(|set| set.contains(&0)) => 0,
            None => 1,
        };
        if (first..=*target).any(|sequence| !present.is_some_and(|set| set.contains(&sequence))) {
            return Ok(Rebuild::Unavailable(format!(
                "operations {first}..={target} from one device are not all here"
            )));
        }
    }
    {
        let mut remove = tx.prepare("DELETE FROM operations WHERE id = ?1")?;
        for op in ops
            .iter()
            .filter(|op| op.op_type != "replace_full_state" && !covers(op))
        {
            remove.execute(params![op.id])?;
        }
    }
    replay_uncommitted(tx, false)?;

    let mut state = crate::read_app_state_from_database(tx)
        .map_err(Error::Codec)?
        .ok_or_else(|| Error::Codec("rebuilt checkpoint has no app state".into()))?;
    for field in AUTHOR_STATE_FIELDS {
        match blueprint.author_state.get(field) {
            Some(value) => state[field] = value.clone(),
            None => {
                if let Some(object) = state.as_object_mut() {
                    object.remove(field);
                }
            }
        }
    }
    let retained: HashSet<&str> = blueprint
        .retained_images
        .iter()
        .map(String::as_str)
        .collect();
    if let Some(images) = state["images"].as_array_mut() {
        images.retain(|asset| asset["id"].as_str().is_some_and(|id| retained.contains(id)));
        if images.len() != retained.len() {
            return Ok(Rebuild::Unavailable(
                "an image the checkpoint keeps is not here".into(),
            ));
        }
    } else if !retained.is_empty() {
        return Ok(Rebuild::Unavailable(
            "an image the checkpoint keeps is not here".into(),
        ));
    }
    let payload = checkpoint_payload(tx, &state, blueprint.generation, &blueprint.frontiers)?;
    if checkpoint_digest(key, &payload) != blueprint.digest {
        return Ok(Rebuild::Mismatched);
    }
    Ok(Rebuild::Matched(Op {
        id: blueprint.id.clone(),
        device_id: blueprint.device_id.clone(),
        sequence: 0,
        op_type: "replace_full_state".into(),
        timestamp: CHECKPOINT_TIMESTAMP.into(),
        payload_json: payload.to_string(),
    }))
}

/// Replace the operation log with one full-state checkpoint and prove, inside
/// the same transaction, that replaying only that checkpoint reconstructs the
/// exact app state that existed before compaction. Any mismatch rolls back the
/// log, history, frontiers, and materialized tables together.
fn install_checkpoint(
    conn: &Connection,
    expected_state: &JsonValue,
    snapshot: &JsonValue,
) -> Result<CheckpointStats> {
    install_checkpoint_with_history_policy(conn, expected_state, snapshot, true)
}

fn install_checkpoint_with_history_policy(
    conn: &Connection,
    expected_state: &JsonValue,
    snapshot: &JsonValue,
    clear_history: bool,
) -> Result<CheckpointStats> {
    ensure_sync_tables(conn)?;
    let operation_count: i64 =
        conn.query_row("SELECT count(*) FROM operations", [], |row| row.get(0))?;
    let history_count: i64 =
        conn.query_row("SELECT count(*) FROM history_entries", [], |row| row.get(0))?;
    let frontiers: std::collections::HashMap<String, i64> = snapshot
        .get("payload")
        .and_then(|payload| payload.get("frontiers"))
        .cloned()
        .ok_or_else(|| Error::Codec("checkpoint is missing frontiers".into()))
        .and_then(|value| {
            serde_json::from_value(value)
                .map_err(|error| Error::Codec(format!("invalid checkpoint frontiers: {error}")))
        })?;

    let tx = conn.unchecked_transaction()?;
    if clear_history {
        tx.execute("DELETE FROM history_entries", [])?;
    }
    tx.execute("DELETE FROM operations", [])?;
    crate::upsert_operation(&tx, snapshot).map_err(Error::Codec)?;
    crate::apply_operation(&tx, snapshot).map_err(Error::Codec)?;
    {
        let mut upsert = tx.prepare(
            "INSERT INTO sync_frontiers (device_id, sequence) VALUES (?1, ?2)
             ON CONFLICT(device_id) DO UPDATE SET sequence = max(sequence, excluded.sequence)",
        )?;
        for (device_id, sequence) in frontiers {
            upsert.execute(params![device_id, sequence])?;
        }
    }

    if let Some(expected_entities) = snapshot
        .get("payload")
        .and_then(|p| p.get("replicatedEntities"))
    {
        if entities::snapshot(&tx).map_err(Error::Codec)? != *expected_entities {
            return Err(Error::Codec(
                "checkpoint would discard replicated records".into(),
            ));
        }
    }
    let replayed_state = crate::read_app_state_from_database(&tx)
        .map_err(Error::Codec)?
        .ok_or_else(|| Error::Codec("checkpoint replay produced no app state".into()))?;
    if replayed_state != *expected_state {
        return Err(Error::Codec(
            "checkpoint replay did not exactly reproduce the current app state".into(),
        ));
    }

    tx.commit()?;
    Ok(CheckpointStats {
        operations_removed: operation_count.saturating_sub(1),
        history_entries_removed: if clear_history { history_count } else { 0 },
    })
}

/// Collapse all replay history into one verified `replace_full_state` baseline.
pub fn checkpoint_operation_log(conn: &Connection) -> Result<CheckpointStats> {
    let mut state = crate::read_app_state_from_database(conn)
        .map_err(Error::Codec)?
        .ok_or_else(|| Error::Codec("database has no app state to checkpoint".into()))?;
    crate::images::collect_for_checkpoint(conn, &mut state, false).map_err(Error::Codec)?;
    let snapshot = snapshot_state_op(conn, &state)?;
    install_checkpoint(conn, &state, &snapshot)
}

/// Compact replicated operations for a relay generation without silently
/// discarding the user's local undo/recovery history. Physical database
/// maintenance is intentionally independent from this logical compaction.
pub(crate) fn checkpoint_operation_log_preserving_history(
    conn: &Connection,
) -> Result<CheckpointStats> {
    let mut state = crate::read_app_state_from_database(conn)
        .map_err(Error::Codec)?
        .ok_or_else(|| Error::Codec("database has no app state to checkpoint".into()))?;
    crate::images::collect_for_checkpoint(conn, &mut state, true).map_err(Error::Codec)?;
    let snapshot = snapshot_state_op(conn, &state)?;
    install_checkpoint_with_history_policy(conn, &state, &snapshot, false)
}

// ---------------------------------------------------------------------------
// Rematerialization
// ---------------------------------------------------------------------------

/// Reconstruct the op `Value`s from the `operations` rows in canonical order
/// (timestamp, device_id, sequence) — the deterministic total order every device
/// agrees on.
fn read_operations_canonical(conn: &Connection) -> Result<Vec<JsonValue>> {
    let mut stmt = conn.prepare(
        "SELECT id, device_id, sequence, type, timestamp, payload_json FROM operations \
         ORDER BY timestamp, device_id, sequence, id",
    )?;
    let rows = stmt
        .query_map([], row_to_op)?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut ops = Vec::with_capacity(rows.len());
    for op in rows {
        ops.push(op_value(&op)?);
    }
    Ok(ops)
}

fn op_value(op: &Op) -> Result<JsonValue> {
    let payload: JsonValue =
        serde_json::from_str(&op.payload_json).map_err(|e| Error::Codec(e.to_string()))?;
    Ok(json!({
        "id": op.id,
        "deviceId": op.device_id,
        "sequence": op.sequence,
        "type": op.op_type,
        "timestamp": op.timestamp,
        "payload": payload,
    }))
}

/// Rebuild the materialized domain tables by replaying every operation in
/// canonical order through the app's existing `apply_operation`. Called after a
/// sync merge so all devices converge to identical state.
pub fn rematerialize(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    rematerialize_uncommitted(&tx)?;
    tx.commit()?;
    Ok(())
}

fn rematerialize_uncommitted(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    replay_uncommitted(tx, true)
}

/// Rebuild the materialized tables from the log. `restore_images` republishes
/// image bytes that local work still references after a remote collection;
/// a throwaway checkpoint rebuild must not create such operations.
fn replay_uncommitted(tx: &rusqlite::Transaction<'_>, restore_images: bool) -> Result<()> {
    let ops = read_operations_canonical(tx)?;
    let previous_images = crate::read_entity_collection(tx, "images").map_err(Error::Codec)?;
    tx.execute_batch(
        "DELETE FROM plan_items; DELETE FROM plans;
         DELETE FROM template_options; DELETE FROM template_items; DELETE FROM templates;
         DELETE FROM state_entities;
         DELETE FROM metadata WHERE key = 'replicated_preferences';",
    )?;
    for (index, op) in ops.iter().enumerate() {
        crate::apply_operation(tx, op).map_err(|error| {
            let id = op
                .get("id")
                .and_then(JsonValue::as_str)
                .unwrap_or("unknown");
            let ty = op
                .get("type")
                .and_then(JsonValue::as_str)
                .unwrap_or("unknown");
            Error::Codec(format!(
                "could not replay synced operation {} ({ty}, {id}): {error}",
                index + 1
            ))
        })?;
    }
    if restore_images {
        crate::images::restore_offline_references(tx, &previous_images).map_err(Error::Codec)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Convergence hashing (test/diagnostic helper)
// ---------------------------------------------------------------------------

/// Deterministic hash of the materialized contents of `tables`, for asserting
/// two devices converged (state, not history).
pub fn state_hash(conn: &Connection, tables: &[&str]) -> Result<String> {
    let mut hasher = Sha256::new();
    for table in tables {
        hasher.update(b"T:");
        hasher.update(table.as_bytes());
        let cols = column_names(conn, table)?;
        let col_list = cols
            .iter()
            .map(|c| format!("\"{c}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let select = format!("SELECT {col_list} FROM \"{table}\" ORDER BY {col_list}");
        let mut stmt = conn.prepare(&select)?;
        let ncols = cols.len();
        let mut rows = stmt.query([])?;
        let mut reader = crate::list_storage::Reader::new(conn);
        while let Some(row) = rows.next()? {
            hasher.update(b"R");
            for i in 0..ncols {
                let mut value = row.get::<_, Value>(i)?;
                if *table == "state_entities" && cols[i] == "value_json" {
                    value = Value::Text(reader.read(value).map_err(Error::Codec)?.to_string());
                }
                hash_value(&mut hasher, &value);
            }
        }
    }
    Ok(hex(&hasher.finalize()))
}

fn column_names(conn: &Connection, table: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info(\"{table}\")"))?;
    let names = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(names)
}

fn hash_value(hasher: &mut Sha256, v: &Value) {
    match v {
        Value::Null => hasher.update([0u8]),
        Value::Integer(i) => {
            hasher.update([1u8]);
            hasher.update(i.to_le_bytes());
        }
        Value::Real(r) => {
            hasher.update([2u8]);
            hasher.update(r.to_le_bytes());
        }
        Value::Text(t) => {
            hasher.update([3u8]);
            hasher.update((t.len() as u64).to_le_bytes());
            hasher.update(t.as_bytes());
        }
        Value::Blob(b) => {
            hasher.update([4u8]);
            hasher.update((b.len() as u64).to_le_bytes());
            hasher.update(b);
        }
    }
}

pub fn hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

// ---------------------------------------------------------------------------
// Self-test (also runs on-device in the Android debug APK)
// ---------------------------------------------------------------------------

/// Exercise the real app sync path against two throwaway encrypted Balance
/// databases. This is intentionally broader than an engine smoke test: it uses
/// the production schema and materializer, creates and parses the pairing code,
/// enables a primary and joiner, persists the key on both sides, exchanges the
/// encrypted operation log through a synthetic exchange, and verifies that data
/// appears on the joining device. CI runs this inside the Android APK so
/// SQLCipher, pairing, and the bootstrap path are covered together, then repeats
/// one exchange over the real authenticated local transport on loopback. HTTP
/// relay transport is exercised separately against the reference server in CI.
/// Cleans up after itself.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSelftestProfile {
    fixture_plans: usize,
    fixture_plan_items: usize,
    seed_and_checkpoint_ms: u128,
    bootstrap_ms: u128,
    long_task_persist_ms: u128,
    long_task_incremental_sync_ms: u128,
    local_network_sync_ms: u128,
}

fn exchange_fixture_operations(
    a: &Connection,
    b: &Connection,
    key: &crypto::SyncKey,
) -> Result<()> {
    let encode = |conn, recipient| -> Result<Vec<u8>> {
        let known: HashSet<String> = local_op_ids(recipient)?.into_iter().collect();
        let missing: Vec<Op> = all_ops(conn)?
            .into_iter()
            .filter(|op| !known.contains(&op.id))
            .collect();
        let bytes = serde_json::to_vec(&missing).map_err(|e| Error::Codec(e.to_string()))?;
        key.seal(&bytes)
    };
    let decode = |sealed: &[u8]| -> Result<Vec<Op>> {
        serde_json::from_slice(&key.open(sealed)?).map_err(|e| Error::Codec(e.to_string()))
    };
    let from_a = encode(a, b)?;
    let from_b = encode(b, a)?;
    merge_and_rematerialize(a, decode(&from_b)?)?;
    merge_and_rematerialize(b, decode(&from_a)?)?;
    Ok(())
}

// The Android debug notification test uses two fresh encrypted databases and
// the same generation operation and E2EE merge as desktop-to-phone sync.
#[cfg(any(test, all(target_os = "android", debug_assertions)))]
pub(crate) fn notification_selftest_fixture(scratch_dir: &Path, at: i64) -> Result<String> {
    std::fs::create_dir_all(scratch_dir).map_err(|e| Error::Codec(e.to_string()))?;
    let directory = scratch_dir.join(format!("synthetic-notification-sync-{}", random_id()));
    std::fs::create_dir(&directory).map_err(|e| Error::Codec(e.to_string()))?;
    let result = (|| -> Result<String> {
        let mut desktop = crate::open_database_at(
            &directory.join("desktop.sqlite3"),
            &crate::generate_recovery_key(),
        )
        .map_err(Error::Codec)?;
        let mut android = crate::open_database_at(
            &directory.join("android.sqlite3"),
            &crate::generate_recovery_key(),
        )
        .map_err(Error::Codec)?;
        for (connection, device) in [
            (&mut desktop, "synthetic-desktop"),
            (&mut android, "synthetic-android"),
        ] {
            crate::replace_app_state(connection, &json!({"schemaVersion":1, "deviceId":device,
                "localSequence":0, "historyRevision":0, "activePlanDate":"2026-10-01",
                "plans":[], "templates":[], "operations":[],
                "lists":[], "listTemplates":[], "notes":[], "metrics":[], "metricEntries":[], "taskNotifications":[]
            })).map_err(Error::Codec)?;
        }
        enable_primary(&desktop)?;
        enable_joiner(&android)?;
        let key = crypto::SyncKey::generate();
        exchange_fixture_operations(&desktop, &android, &key)?;
        let mut previous = json!([]);
        for (index, id) in ["synthetic-notification-old", "synthetic-notification-ci"]
            .iter()
            .enumerate()
        {
            let item = json!({"id":format!("{id}-item"), "text":"Synthetic walk 6:51 PM", "html":"Synthetic walk 6:51 PM",
                "done":false, "startMinutes":null, "endMinutes":null, "children":[]});
            let record = json!({"id":id, "sourceKind":"plan", "sourceId":"synthetic-desktop-day",
                "itemId":item["id"], "at":at, "text":item["text"]});
            crate::persist_operation_to_database(&mut desktop, &json!({
                "id":format!("synthetic-generation-{index}"), "deviceId":"synthetic-desktop", "sequence":index+1,
                "timestamp":format!("2026-10-01T12:00:0{index}Z"), "type":"regenerate_plan",
                "payload":{"date":"2026-10-01", "replaceExisting":index>0, "activePlanDate":"",
                    "generatedPlan":{"id":"synthetic-desktop-day", "date":"2026-10-01", "title":"Synthetic day",
                        "dailyReminder":"", "createdAt":"2026-10-01T12:00:00Z", "generatedFromTemplateId":null, "items":[item]},
                    "replaceItems":previous, "entityChanges":{"version":2,
                        "deletes":if index>0 { json!([{"collection":"taskNotifications", "key":"synthetic-notification-old"}]) } else {json!([])},
                        "upserts":[{"collection":"taskNotifications", "key":id, "position":0,
                            "value":record, "patches":[entities::diff(&JsonValue::Null, &record)]}]}}
            })).map_err(Error::Codec)?;
            exchange_fixture_operations(&desktop, &android, &key)?;
            let pending = crate::task_notifications::pending(&android, 0).map_err(Error::Codec)?;
            if serde_json::to_value(pending).map_err(|e| Error::Codec(e.to_string()))?
                != json!([record])
            {
                return Err(Error::Codec(
                    "desktop generation/regeneration did not replace the Android schedule".into(),
                ));
            }
            previous = json!([item]);
        }
        // Checkpoint bootstrap must carry reminders to a freshly paired phone too.
        enable_joiner(&android)?;
        checkpoint_operation_log_preserving_history(&desktop)?;
        exchange_fixture_operations(&desktop, &android, &key)?;
        let pending = crate::task_notifications::pending(&android, 0).map_err(Error::Codec)?;
        if pending.len() != 1 {
            return Err(Error::Codec(
                "notification lost during Android checkpoint bootstrap".into(),
            ));
        }
        serde_json::to_string(&pending).map_err(|e| Error::Codec(e.to_string()))
    })();
    let _ = std::fs::remove_dir_all(&directory);
    result
}

/// One Noise-authenticated exchange over a real TCP socket between freshly
/// opened connections, the same way two devices meet on a local network.
fn local_network_exchange(
    a_path: &Path,
    a_key: &str,
    b_path: &Path,
    b_key: &str,
    key: &crypto::SyncKey,
) -> Result<lan::Outcome> {
    let keys = lan::LanKeys::derive(key);
    let listener =
        std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| Error::Codec(e.to_string()))?;
    let address = listener
        .local_addr()
        .map_err(|e| Error::Codec(e.to_string()))?;
    std::thread::scope(|scope| {
        let served = scope.spawn(|| -> Result<usize> {
            let (stream, _) = listener.accept().map_err(|e| Error::Codec(e.to_string()))?;
            let connection = crate::open_database_at(a_path, a_key).map_err(Error::Codec)?;
            lan::serve(stream, &keys, &ConnectionStore(&connection))
        });
        let connection = crate::open_database_at(b_path, b_key).map_err(Error::Codec)?;
        let outcome = lan::sync_with(address, &keys, &ConnectionStore(&connection));
        served
            .join()
            .map_err(|_| Error::Codec("local network responder panicked".into()))??;
        outcome
    })
}

pub fn selftest(scratch_dir: &Path) -> Result<SyncSelftestProfile> {
    // The self-test may run before the main database has created this directory.
    std::fs::create_dir_all(scratch_dir).map_err(|e| Error::Codec(e.to_string()))?;
    let run_id = random_id();
    let a_path = scratch_dir.join(format!("balance-sync-selftest-{run_id}-a.sqlite3"));
    let b_path = scratch_dir.join(format!("balance-sync-selftest-{run_id}-b.sqlite3"));
    let _ = std::fs::remove_file(&a_path);
    let _ = std::fs::remove_file(&b_path);

    let result = (|| -> Result<SyncSelftestProfile> {
        const FIXTURE_PLANS: usize = 365;
        const ITEMS_PER_PLAN: usize = 20;
        let fixture_plan_items = FIXTURE_PLANS * ITEMS_PER_PLAN;
        let plans = (0..FIXTURE_PLANS)
            .map(|plan_index| {
                let items = (0..ITEMS_PER_PLAN)
                    .map(|item_index| {
                        json!({
                            "id": format!("fixture-item-{plan_index}-{item_index}"),
                            "text": format!("Synthetic existing task {plan_index}-{item_index}"),
                            "html": format!("Synthetic existing task {plan_index}-{item_index}"),
                            "done": item_index % 3 == 0,
                            "startMinutes": JsonValue::Null,
                            "endMinutes": JsonValue::Null,
                            "children": [],
                        })
            })
            .collect::<Vec<_>>();
                let year = 2025 + plan_index / (12 * 28);
                let day_of_year = plan_index % (12 * 28);
                json!({
                    "id": format!("fixture-plan-{plan_index}"),
                    "date": format!("{year}-{:02}-{:02}", day_of_year / 28 + 1, day_of_year % 28 + 1),
                    "title": format!("Synthetic day {plan_index}"),
                    "dailyReminder": "Synthetic fixture",
                    "createdAt": "2025-01-01T00:00:00.000Z",
                    "items": items,
                })
            })
            .collect::<Vec<_>>();
        let target_plan_id = "fixture-plan-0";
        let app_state = |device_id: &str, notes: JsonValue, plans: JsonValue| {
            json!({
                "schemaVersion": 1,
                "deviceId": device_id,
                "localSequence": 0,
                "historyRevision": 0,
                "activePlanDate": "2026-07-14",
                "templates": [],
                "plans": plans,
                "listTemplates": [],
                "lists": [],
                "metrics": [],
                "metricEntries": [],
                "notes": notes,
                "operations": [],
            })
        };

        let seed_started = std::time::Instant::now();
        let primary_recovery_key = crate::generate_recovery_key();
        let joiner_recovery_key = crate::generate_recovery_key();
        let mut primary =
            crate::open_database_at(&a_path, &primary_recovery_key).map_err(Error::Codec)?;
        let mut joiner =
            crate::open_database_at(&b_path, &joiner_recovery_key).map_err(Error::Codec)?;
        crate::replace_app_state(
            &mut primary,
            &app_state(
                "selftest-primary",
                json!([{ "id": "ci-sync-note", "title": "Android E2E sync reached the joiner" }]),
                JsonValue::Array(plans),
            ),
        )
        .map_err(Error::Codec)?;
        crate::replace_app_state(
            &mut joiner,
            &app_state(
                "selftest-joiner",
                json!([{ "id": "joiner-only", "title": "Must be replaced" }]),
                json!([]),
            ),
        )
        .map_err(Error::Codec)?;

        let generated_key = crypto::SyncKey::generate();
        let pairing_code = generated_key.to_pairing_code();
        let primary_sync_key = crypto::SyncKey::from_pairing_code(&pairing_code)?;
        let joiner_sync_key = crypto::SyncKey::from_pairing_code(&pairing_code)?;
        if primary_sync_key.as_bytes() != joiner_sync_key.as_bytes() {
            return Err(Error::Crypto("pairing code produced different keys".into()));
        }

        enable_primary(&primary)?;
        store_pairing_code(&primary, &pairing_code)?;
        enable_joiner(&joiner)?;
        store_pairing_code(&joiner, &pairing_code)?;
        let seed_and_checkpoint_ms = seed_started.elapsed().as_millis();

        let cleared = crate::read_app_state_from_database(&joiner)
            .map_err(Error::Codec)?
            .ok_or_else(|| Error::Codec("joiner state missing after pairing".into()))?;
        if cleared["notes"] != json!([]) {
            return Err(Error::Codec(
                "joiner was not cleared before bootstrap".into(),
            ));
        }

        // A user can type while the first Android foreground sync is still
        // fetching the primary's baseline. The target plan is not materialized
        // yet, but the durable operation must replay immediately after the
        // checkpoint instead of disappearing.
        crate::persist_operation_to_database(
            &mut joiner,
            &json!({
                "id": "ci-pre-bootstrap-task-op",
                "deviceId": "selftest-joiner",
                "sequence": 1,
                "timestamp": "2026-07-14T11:59:59.000Z",
                "type": "add_plan_item",
                "payload": {
                    "planId": target_plan_id,
                    "parentId": JsonValue::Null,
                    "item": {
                        "id": "ci-pre-bootstrap-task",
                        "text": "Synthetic task typed before initial sync",
                        "html": "Synthetic task typed before initial sync",
                        "done": false,
                        "startMinutes": JsonValue::Null,
                        "endMinutes": JsonValue::Null,
                        "children": [],
                    }
                }
            }),
        )
        .map_err(Error::Codec)?;

        let bootstrap_started = std::time::Instant::now();
        exchange_fixture_operations(&primary, &joiner, &joiner_sync_key)?;
        let bootstrap_ms = bootstrap_started.elapsed().as_millis();

        let joined_state = crate::read_app_state_from_database(&joiner)
            .map_err(Error::Codec)?
            .ok_or_else(|| Error::Codec("joiner state missing after sync".into()))?;
        if joined_state["notes"]
            != json!([{ "id": "ci-sync-note", "title": "Android E2E sync reached the joiner" }])
        {
            return Err(Error::Codec(
                "paired joiner did not receive the primary's user data".into(),
            ));
        }
        if joined_state["deviceId"] != "selftest-joiner" {
            return Err(Error::Codec(
                "sync overwrote the joiner's device identity".into(),
            ));
        }
        if read_pairing_code(&joiner)?.as_deref() != Some(pairing_code.as_str()) {
            return Err(Error::Crypto(
                "joiner did not persist its pairing key".into(),
            ));
        }
        let pre_bootstrap_task_survived = joined_state["plans"]
            .as_array()
            .and_then(|plans| plans.iter().find(|plan| plan["id"] == target_plan_id))
            .and_then(|plan| plan["items"].as_array())
            .is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item["id"] == "ci-pre-bootstrap-task")
            });
        if !pre_bootstrap_task_survived {
            return Err(Error::Codec(
                "task typed before Android bootstrap disappeared during baseline replay".into(),
            ));
        }

        // Reproduce the reported direction after bootstrap: the joining
        // (Android-like) database adds two long-duration tasks, then the
        // existing primary (desktop-like) database receives them while already
        // holding a realistically large workspace checkpoint.
        let persist_started = std::time::Instant::now();
        for (sequence, (id, text, start_minutes, end_minutes)) in [
            ("ci-long-task-1", "Synthetic twelve-hour task", 0, 12 * 60),
            (
                "ci-long-task-2",
                "Synthetic almost-all-day task",
                12 * 60,
                36 * 60 - 1,
            ),
        ]
        .into_iter()
        .enumerate()
        {
            crate::persist_operation_to_database(
                &mut joiner,
                &json!({
                    "id": format!("ci-long-task-op-{sequence}"),
                    "deviceId": "selftest-joiner",
                    "sequence": sequence + 2,
                    "timestamp": format!("2026-07-14T12:00:0{sequence}.000Z"),
                    "type": "add_plan_item",
                    "payload": {
                        "planId": target_plan_id,
                        "parentId": JsonValue::Null,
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
            .map_err(Error::Codec)?;
        }
        let long_task_persist_ms = persist_started.elapsed().as_millis();

        let incremental_started = std::time::Instant::now();
        let primary =
            crate::open_database_at(&a_path, &primary_recovery_key).map_err(Error::Codec)?;
        exchange_fixture_operations(&primary, &joiner, &joiner_sync_key)?;
        let long_task_incremental_sync_ms = incremental_started.elapsed().as_millis();

        let primary =
            crate::open_database_at(&a_path, &primary_recovery_key).map_err(Error::Codec)?;
        let primary_state = crate::read_app_state_from_database(&primary)
            .map_err(Error::Codec)?
            .ok_or_else(|| Error::Codec("primary state missing after incremental sync".into()))?;
        let synced_items = primary_state["plans"]
            .as_array()
            .and_then(|plans| plans.iter().find(|plan| plan["id"] == target_plan_id))
            .and_then(|plan| plan["items"].as_array())
            .ok_or_else(|| Error::Codec("target plan missing after incremental sync".into()))?;
        for id in ["ci-long-task-1", "ci-long-task-2"] {
            if !synced_items.iter().any(|item| item["id"] == id) {
                return Err(Error::Codec(format!(
                    "primary did not receive long-duration task {id}"
                )));
            }
        }
        // Timings remain in the returned profile for performance analysis.
        // Setup speed and runner load must not determine sync correctness.

        // Reproduce the reported desktop-to-Android cut/paste direction after
        // both devices were already in sync. Use separate immutable operations,
        // then restart the Android-like database and sync back to prove the old
        // task ids cannot reappear on either side.
        let mut primary = primary;
        crate::persist_operation_to_database(
            &mut primary,
            &json!({
                "id": "ci-desktop-cut-op",
                "deviceId": "selftest-primary",
                "sequence": 1,
                "timestamp": "2026-07-14T12:01:00.000Z",
                "type": "delete_plan_items",
                "payload": {
                    "planId": target_plan_id,
                    "itemIds": ["fixture-item-0-0", "fixture-item-0-1"],
                    "completedParentIds": [],
                }
            }),
        )
        .map_err(Error::Codec)?;
        crate::persist_operation_to_database(
            &mut primary,
            &json!({
                "id": "ci-desktop-paste-op",
                "deviceId": "selftest-primary",
                "sequence": 2,
                "timestamp": "2026-07-14T12:01:01.000Z",
                "type": "paste_plan_items",
                "payload": {
                    "planId": target_plan_id,
                    "targetId": "fixture-item-0-19",
                    "placement": "after",
                    "items": [{
                        "id": "ci-pasted-task-0",
                        "text": "Synthetic existing task 0-0",
                        "html": "Synthetic existing task 0-0",
                        "done": true,
                        "startMinutes": JsonValue::Null,
                        "endMinutes": JsonValue::Null,
                        "children": [],
                    }, {
                        "id": "ci-pasted-task-1",
                        "text": "Synthetic existing task 0-1",
                        "html": "Synthetic existing task 0-1",
                        "done": false,
                        "startMinutes": JsonValue::Null,
                        "endMinutes": JsonValue::Null,
                        "children": [],
                    }]
                }
            }),
        )
        .map_err(Error::Codec)?;

        exchange_fixture_operations(&primary, &joiner, &joiner_sync_key)?;

        drop(joiner);
        let joiner =
            crate::open_database_at(&b_path, &joiner_recovery_key).map_err(Error::Codec)?;
        let primary =
            crate::open_database_at(&a_path, &primary_recovery_key).map_err(Error::Codec)?;
        for (label, connection) in [("primary", &primary), ("Android joiner", &joiner)] {
            let state = crate::read_app_state_from_database(connection)
                .map_err(Error::Codec)?
                .ok_or_else(|| Error::Codec(format!("{label} state missing after cut/paste")))?;
            let items = state["plans"]
                .as_array()
                .and_then(|plans| plans.iter().find(|plan| plan["id"] == target_plan_id))
                .and_then(|plan| plan["items"].as_array())
                .ok_or_else(|| {
                    Error::Codec(format!("{label} target plan missing after cut/paste"))
                })?;
            if items.iter().any(|item| {
                matches!(
                    item["id"].as_str(),
                    Some("fixture-item-0-0" | "fixture-item-0-1")
                )
            }) || !["ci-pasted-task-0", "ci-pasted-task-1"]
                .iter()
                .all(|id| items.iter().any(|item| item["id"] == *id))
            {
                return Err(Error::Codec(format!(
                    "{label} duplicated or lost tasks after desktop cut/paste"
                )));
            }
        }

        exchange_fixture_operations(&primary, &joiner, &joiner_sync_key)?;

        drop(joiner);
        let joiner =
            crate::open_database_at(&b_path, &joiner_recovery_key).map_err(Error::Codec)?;
        let primary =
            crate::open_database_at(&a_path, &primary_recovery_key).map_err(Error::Codec)?;
        let materialized_tables = [
            "templates",
            "template_items",
            "template_options",
            "plans",
            "plan_items",
            "state_entities",
        ];
        if state_hash(&primary, &materialized_tables)? != state_hash(&joiner, &materialized_tables)?
        {
            return Err(Error::Codec(
                "Android restart uploaded stale cut/paste state back to the primary".into(),
            ));
        }

        // Runs inside the Android emulator too: feature-blind record handling
        // must preserve unknown nested fields through editing and compaction.
        let mut primary = primary;
        let mut joiner = joiner;
        let write_record = |conn: &mut Connection,
                            action: &str,
                            patches: JsonValue|
         -> Result<()> {
            let device = crate::metadata_value(conn, "device_id")
                .map_err(Error::Codec)?
                .unwrap();
            let sequence = crate::metadata_value(conn, "local_sequence")
                .map_err(Error::Codec)?
                .and_then(|value| value.parse::<i64>().ok())
                .unwrap_or(0)
                + 1;
            crate::persist_operation_to_database(conn, &json!({
                "id": format!("{device}-compat-{sequence}"), "deviceId": device, "sequence": sequence,
                "timestamp": crate::current_timestamp(), "type": "apply_entity_changes",
                "payload": {"action": action, "entityChanges": {"version": 2, "upserts": [{
                    "collection": "futureSmokeRecords", "key": "future", "position": 0,
                    "value": {"id": "future", "done": false, "unknown": {"kept": 42}}, "patches": patches
                }], "deletes": []}}
            })).map_err(Error::Codec)
        };
        write_record(&mut primary, "future_feature_create", json!([]))?;
        exchange_fixture_operations(&primary, &joiner, &joiner_sync_key)?;
        write_record(
            &mut joiner,
            "old_feature_edit",
            json!([{
                "kind": "object", "fields": {"done": {"kind": "replace", "value": true}}, "remove": []
            }]),
        )?;
        checkpoint_operation_log_preserving_history(&joiner)?;
        exchange_fixture_operations(&primary, &joiner, &joiner_sync_key)?;
        for conn in [&primary, &joiner] {
            let record = crate::current_entity(conn, "futureSmokeRecords", "future")
                .map_err(Error::Codec)?
                .ok_or_else(|| {
                    Error::Codec("Android compatibility fixture lost its opaque record".into())
                })?
                .1;
            if record["done"] != true || record["unknown"]["kept"] != 42 {
                return Err(Error::Codec(
                    "Android compatibility fixture lost a changed or unknown field".into(),
                ));
            }
        }

        crate::persist_operation_to_database(
            &mut primary,
            &json!({
                "id": "ci-local-network-op",
                "deviceId": "selftest-primary",
                "sequence": 1_000_000,
                "timestamp": "2026-07-14T13:00:00.000Z",
                "type": "set_active_plan_date",
                "payload": { "date": "2026-08-01" },
            }),
        )
        .map_err(Error::Codec)?;
        let local_network_started = std::time::Instant::now();
        let outcome = local_network_exchange(
            &a_path,
            &primary_recovery_key,
            &b_path,
            &joiner_recovery_key,
            &joiner_sync_key,
        )?;
        let local_network_sync_ms = local_network_started.elapsed().as_millis();
        if outcome.received != 1 {
            return Err(Error::Codec(format!(
                "local network exchange received {} operations instead of 1",
                outcome.received
            )));
        }
        let joined_state = crate::read_app_state_from_database(&joiner)
            .map_err(Error::Codec)?
            .ok_or_else(|| Error::Codec("joiner state missing after local network sync".into()))?;
        if joined_state["activePlanDate"] != "2026-08-01" {
            return Err(Error::Codec(
                "the local network exchange did not reach the joiner's state".into(),
            ));
        }

        Ok(SyncSelftestProfile {
            fixture_plans: FIXTURE_PLANS,
            fixture_plan_items,
            seed_and_checkpoint_ms,
            bootstrap_ms,
            long_task_persist_ms,
            long_task_incremental_sync_ms,
            local_network_sync_ms,
        })
    })();

    let _ = std::fs::remove_file(&a_path);
    let _ = std::fs::remove_file(&b_path);
    result
}

#[cfg(test)]
mod tests;
