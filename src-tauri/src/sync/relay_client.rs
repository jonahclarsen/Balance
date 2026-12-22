//! Incremental HTTP relay client shared by the foreground app and Android's
//! background worker. The relay sees only stable opaque routing tokens and
//! compressed XChaCha20-Poly1305 ciphertext.
//!
//! Three things keep a device that was away from downloading everything again:
//! large strings (images) travel once as content-addressed assets
//! ([`super::relay_assets`]); a new checkpoint carries a small sealed header that
//! lets a device holding the same operations rebuild it locally and prove the
//! result with a keyed fingerprint; and a device still on the previous
//! generation first finishes that generation's batches. Large downloads resume
//! from a cache of already-received chunks.

use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use hmac::{Hmac, Mac};
use rand::RngCore;
use reqwest::blocking::{Client, Response};
use reqwest::StatusCode;
use rusqlite::{params, Connection};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::crypto::SyncKey;
use super::relay_assets::{self, External};
use super::{
    all_ops, checkpoint_operation_log_preserving_history, merge_and_rematerialize,
    CheckpointBlueprint, Error, Op, Rebuild, Result, PROTOCOL_VERSION,
};

const MAX_BATCH_CIPHERTEXT: usize = 512 * 1024;
const TARGET_BATCH_PLAINTEXT: usize = 256 * 1024;
const CHECKPOINT_CHUNK_BYTES: usize = 96 * 1024;
const BACKGROUND_MAX_DOWNLOAD_CHUNKS: usize = 64;
const PARALLEL_BATCH_DOWNLOADS: usize = 8;
const RELAY_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const FOREGROUND_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const BACKGROUND_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// Envelopes whose operations had large literals moved into relay assets.
/// The operations themselves follow protocol 8; an older reader refuses the
/// envelope ("Update required") instead of applying stripped operations.
const ASSET_ENVELOPE_VERSION: u32 = 9;
const MAX_ASSETS_PER_BATCH: usize = 64;
const MAX_ASSET_QUERY: usize = 1_000;
/// Headers ride in the manifest; a larger one is simply left out.
const MAX_HEADER_CIPHERTEXT: usize = 64 * 1024;
const CHECKPOINT_HEADER_VERSION: u32 = 1;
const DOWNLOAD_CACHE_MAX_AGE: Duration = Duration::from_secs(3 * 24 * 60 * 60);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);
const CHECKPOINT_REBUILD_STATS: &str = "sync_checkpoint_rebuilds";

/// App sync temporarily gives up the process-wide database mutex
/// during HTTP and payload encoding/decoding. Database work on the relay
/// connection remains serialized, so local edits and history commands do not
/// wait for transport or compression work.
pub(crate) trait NetworkDatabaseGate {
    fn without_database_lock<T>(&mut self, task: impl FnOnce() -> Result<T>) -> Result<T>;
}

struct ContinuousDatabaseAccess;

impl NetworkDatabaseGate for ContinuousDatabaseAccess {
    fn without_database_lock<T>(&mut self, task: impl FnOnce() -> Result<T>) -> Result<T> {
        task()
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub received_bytes: u64,
    pub expected_bytes: u64,
}

pub type ProgressSink = Arc<dyn Fn(DownloadProgress) + Send + Sync>;

#[derive(Clone)]
pub struct SyncOptions {
    /// Foreground passes may finish large downloads while the app is open.
    pub foreground: bool,
    /// This pass may replace relay history with a compare-and-swap checkpoint.
    pub allow_checkpoint: bool,
    /// Compact even if the relay does not ask, because the local log is due.
    pub force_checkpoint: bool,
    /// Directory for chunks of interrupted downloads.
    pub download_cache: Option<PathBuf>,
    pub progress: Option<ProgressSink>,
}

impl std::fmt::Debug for SyncOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SyncOptions")
            .field("foreground", &self.foreground)
            .field("allow_checkpoint", &self.allow_checkpoint)
            .field("force_checkpoint", &self.force_checkpoint)
            .field("download_cache", &self.download_cache)
            .finish_non_exhaustive()
    }
}

impl SyncOptions {
    pub fn background() -> Self {
        Self {
            foreground: false,
            allow_checkpoint: false,
            force_checkpoint: false,
            download_cache: None,
            progress: None,
        }
    }

    pub fn foreground(allow_checkpoint: bool) -> Self {
        Self {
            foreground: true,
            allow_checkpoint,
            ..Self::background()
        }
    }

    pub fn with_download_cache(mut self, directory: PathBuf) -> Self {
        self.download_cache = Some(directory);
        self
    }

    pub fn with_progress(mut self, sink: ProgressSink) -> Self {
        self.progress = Some(sink);
        self
    }

    pub fn forcing_checkpoint(mut self, force: bool) -> Self {
        self.force_checkpoint = force;
        self
    }
}

/// Each mode keeps one client for the life of the process. Dropping a
/// blocking client's last handle waits for its DNS lookups, which can outlast
/// the request timeout on a stalled network, and a pass ends holding the
/// database lock, so local saves would wait on DNS.
fn relay_http_client(options: &SyncOptions) -> Result<Client> {
    static FOREGROUND: OnceLock<Client> = OnceLock::new();
    static BACKGROUND: OnceLock<Client> = OnceLock::new();
    let (shared, request_timeout) = if options.foreground {
        (&FOREGROUND, FOREGROUND_REQUEST_TIMEOUT)
    } else {
        (&BACKGROUND, BACKGROUND_REQUEST_TIMEOUT)
    };
    if let Some(client) = shared.get() {
        return Ok(client.clone());
    }
    let client = relay_http_client_with_timeouts(RELAY_CONNECT_TIMEOUT, request_timeout)?;
    Ok(shared.get_or_init(|| client).clone())
}

fn relay_http_client_with_timeouts(
    connect_timeout: Duration,
    request_timeout: Duration,
) -> Result<Client> {
    Client::builder()
        .connect_timeout(connect_timeout)
        .timeout(request_timeout)
        .build()
        .map_err(|error| Error::Codec(error.to_string()))
}

fn random_token() -> String {
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    super::hex(&bytes)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncPassResult {
    pub pulled_operations: usize,
    pub pushed_operations: usize,
    pub state_changed: bool,
    pub checkpoint_committed: bool,
    pub epoch: String,
    pub latest_sequence: i64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    epoch: String,
    latest_sequence: i64,
    checkpoint: Option<BlobDescriptor>,
    batches: Vec<BatchDescriptor>,
    compact_recommended: bool,
    /// The generation a lagging device is still on, while the relay keeps it.
    #[serde(default)]
    previous: Option<PreviousGeneration>,
    #[serde(default)]
    features: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviousGeneration {
    epoch: String,
    batches: Vec<BatchDescriptor>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlobDescriptor {
    id: String,
    chunks: usize,
    /// Base64 sealed [`CheckpointHeader`].
    #[serde(default)]
    header: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchDescriptor {
    id: String,
    sequence: i64,
    chunks: usize,
}

#[derive(Debug, Clone, Copy, Default)]
struct Features {
    assets: bool,
    headers: bool,
}

impl Features {
    fn of(manifest: &Manifest) -> Self {
        let has = |name: &str| manifest.features.iter().any(|feature| feature == name);
        Self {
            assets: has("assets"),
            headers: has("checkpointHeaders"),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct RelayEnvelope {
    v: u32,
    epoch: String,
    ops: Vec<Op>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    externals: Vec<External>,
}

impl RelayEnvelope {
    fn new(epoch: &str, ops: Vec<Op>, externals: Vec<External>) -> Self {
        Self {
            v: if externals.is_empty() {
                PROTOCOL_VERSION
            } else {
                ASSET_ENVELOPE_VERSION
            },
            epoch: epoch.to_string(),
            ops,
            externals,
        }
    }
}

/// Operations from a relay envelope whose large literals may still be assets.
#[derive(Debug, Default)]
struct Decoded {
    ops: Vec<Op>,
    externals: Vec<External>,
}

/// What a device needs to rebuild a checkpoint instead of downloading it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckpointHeader {
    v: u32,
    /// The generation this checkpoint starts; binds the header to it.
    epoch: String,
    /// The generation and sequence the author had applied when compacting.
    based_on_epoch: String,
    based_on_sequence: i64,
    blueprint: CheckpointBlueprint,
    /// Covered operations the author had not sent to the relay yet.
    tail: Vec<Op>,
    #[serde(default)]
    externals: Vec<External>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckpointStart<'a> {
    upload_id: &'a str,
    expected_epoch: &'a str,
    expected_latest_sequence: i64,
    new_epoch: &'a str,
    chunks: usize,
    byte_length: usize,
    #[serde(skip_serializing_if = "<[String]>::is_empty")]
    assets: &'a [String],
    #[serde(skip_serializing_if = "Option::is_none")]
    header: Option<&'a str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckpointCommit<'a> {
    upload_id: &'a str,
    expected_epoch: &'a str,
    expected_latest_sequence: i64,
    new_epoch: &'a str,
}

pub fn ensure_relay_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS sync_relay_state (
           singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
           epoch TEXT NOT NULL DEFAULT '',
           cursor INTEGER NOT NULL DEFAULT 0,
           last_success_ms INTEGER,
           last_error TEXT
         );
         INSERT OR IGNORE INTO sync_relay_state (singleton) VALUES (1);
         CREATE TABLE IF NOT EXISTS sync_relay_known_ops (
           op_id TEXT PRIMARY KEY
         );
         CREATE TABLE IF NOT EXISTS sync_relay_outbox (
           batch_id TEXT PRIMARY KEY,
           epoch TEXT NOT NULL,
           ciphertext BLOB NOT NULL,
           op_ids_json TEXT NOT NULL,
           assets_json TEXT NOT NULL DEFAULT '[]'
         );
         CREATE TABLE IF NOT EXISTS sync_relay_quarantine (
           blob_id TEXT PRIMARY KEY,
           error TEXT NOT NULL,
           recorded_at_ms INTEGER NOT NULL
         );",
    )?;
    let has_assets: bool = conn.query_row(
        "SELECT count(*) > 0 FROM pragma_table_info('sync_relay_outbox') WHERE name = 'assets_json'",
        [],
        |row| row.get(0),
    )?;
    if !has_assets {
        conn.execute(
            "ALTER TABLE sync_relay_outbox ADD COLUMN assets_json TEXT NOT NULL DEFAULT '[]'",
            [],
        )?;
    }
    Ok(())
}

/// Remove relay delivery bookkeeping for operations that a checkpoint has
/// already replaced. Known ids matter only while the corresponding local
/// operation can be offered. A queued batch with no remaining live operation
/// can likewise be discarded because the checkpoint carries its resulting
/// state.
pub(crate) fn prune_obsolete_relay_rows(conn: &Connection) -> Result<(usize, usize)> {
    let has_tables: bool = conn.query_row(
        "SELECT count(*) = 2 FROM sqlite_master
         WHERE type = 'table' AND name IN ('sync_relay_known_ops', 'sync_relay_outbox')",
        [],
        |row| row.get(0),
    )?;
    if !has_tables {
        return Ok((0, 0));
    }

    let known_removed = conn.execute(
        "DELETE FROM sync_relay_known_ops
         WHERE NOT EXISTS (
           SELECT 1 FROM operations WHERE operations.id = sync_relay_known_ops.op_id
         )",
        [],
    )?;
    let live_ids = super::local_op_ids(conn)?
        .into_iter()
        .collect::<HashSet<_>>();
    let stale_batches = {
        let mut statement = conn.prepare("SELECT batch_id, op_ids_json FROM sync_relay_outbox")?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows.into_iter()
            .filter_map(|(batch_id, ids_json)| {
                let ids = serde_json::from_str::<Vec<String>>(&ids_json).ok()?;
                ids.iter()
                    .all(|id| !live_ids.contains(id))
                    .then_some(batch_id)
            })
            .collect::<Vec<_>>()
    };
    let mut outbox_removed = 0;
    for batch_id in stale_batches {
        outbox_removed += conn.execute(
            "DELETE FROM sync_relay_outbox WHERE batch_id = ?1",
            params![batch_id],
        )?;
    }
    Ok((known_removed, outbox_removed))
}

pub fn device_token(key: &SyncKey, device_id: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC accepts any key");
    mac.update(b"balance-relay-device-v3\0");
    mac.update(device_id.as_bytes());
    super::hex(&mac.finalize().into_bytes()[..16])
}

fn seal<T: Serialize>(key: &SyncKey, payload: &T) -> Result<Vec<u8>> {
    let json = serde_json::to_vec(payload).map_err(|error| Error::Codec(error.to_string()))?;
    let compressed = zstd::stream::encode_all(Cursor::new(json), 3)
        .map_err(|error| Error::Codec(format!("compression: {error}")))?;
    key.seal(&compressed)
}

fn open<T: DeserializeOwned>(key: &SyncKey, ciphertext: &[u8]) -> Result<T> {
    let compressed = key.open(ciphertext)?;
    let json = zstd::stream::decode_all(Cursor::new(compressed))
        .map_err(|error| Error::Codec(format!("decompression: {error}")))?;
    serde_json::from_slice(&json).map_err(|error| Error::Codec(error.to_string()))
}

fn response_error(response: Response) -> Error {
    let status = response.status();
    let body = response.text().unwrap_or_default();
    Error::Codec(format!("relay {status}: {body}"))
}

fn get_json<T: DeserializeOwned>(
    client: &Client,
    url: &str,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<T> {
    gate.without_database_lock(|| {
        let response = client
            .get(url)
            .send()
            .map_err(|error| Error::Codec(format!("relay request: {error}")))?;
        if !response.status().is_success() {
            return Err(response_error(response));
        }
        response
            .json()
            .map_err(|error| Error::Codec(format!("relay response: {error}")))
    })
}

fn manifest(
    client: &Client,
    base: &str,
    epoch: &str,
    after: i64,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<Manifest> {
    get_json(
        client,
        &format!("{base}/v3/manifest?epoch={epoch}&after={after}"),
        gate,
    )
}

#[derive(Debug)]
struct DownloadBudget {
    remaining_chunks: Option<usize>,
    /// Whether this pass already admitted one item larger than its budget.
    admitted_oversized: bool,
}

impl DownloadBudget {
    fn for_options(options: &SyncOptions) -> Self {
        Self {
            remaining_chunks: (!options.foreground).then_some(BACKGROUND_MAX_DOWNLOAD_CHUNKS),
            admitted_oversized: false,
        }
    }

    fn unlimited() -> Self {
        Self {
            remaining_chunks: None,
            admitted_oversized: false,
        }
    }

    fn reserve(&mut self, chunks: usize) -> bool {
        let Some(remaining) = self.remaining_chunks.as_mut() else {
            return true;
        };
        if chunks > *remaining {
            // Checkpoints and assets are indivisible. Permit one that could
            // never fit per background pass, so a big image can never leave a
            // device permanently stuck behind the ordinary delta budget.
            if !self.admitted_oversized && chunks > BACKGROUND_MAX_DOWNLOAD_CHUNKS {
                self.admitted_oversized = true;
                *remaining = 0;
                return true;
            }
            return false;
        }
        *remaining -= chunks;
        true
    }
}

const LARGE_PENDING_SYNC: &str =
    "the pending sync is large and will finish next time Balance is open";

/// Bytes received against bytes planned for this pass, reported to the UI.
struct Progress {
    received: AtomicU64,
    expected: AtomicU64,
    sink: Option<ProgressSink>,
    last_report: Mutex<Option<Instant>>,
}

impl Progress {
    fn new(sink: Option<ProgressSink>) -> Self {
        Self {
            received: AtomicU64::new(0),
            expected: AtomicU64::new(0),
            sink,
            last_report: Mutex::new(None),
        }
    }

    fn expect(&self, bytes: u64) {
        self.expected.fetch_add(bytes, Ordering::Relaxed);
    }

    /// Count one downloaded chunk. Blobs are expected as whole chunks; the
    /// last one is usually short, so it also settles the expectation.
    fn receive_chunk(&self, length: usize, last: bool) {
        if last {
            let shortfall = CHECKPOINT_CHUNK_BYTES.saturating_sub(length) as u64;
            let _ = self
                .expected
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |value| {
                    Some(value.saturating_sub(shortfall))
                });
        }
        self.receive(length as u64);
    }

    fn receive(&self, bytes: u64) {
        let received = self.received.fetch_add(bytes, Ordering::Relaxed) + bytes;
        let Some(sink) = &self.sink else {
            return;
        };
        let expected = self.expected.load(Ordering::Relaxed).max(received);
        let mut last = self
            .last_report
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if received < expected && last.is_some_and(|at| at.elapsed() < PROGRESS_INTERVAL) {
            return;
        }
        *last = Some(Instant::now());
        drop(last);
        sink(DownloadProgress {
            received_bytes: received,
            expected_bytes: expected,
        });
    }
}

/// Chunks of large downloads, kept until the whole blob decrypts so a pass
/// interrupted by a timeout or by quitting resumes where it stopped. The
/// files hold relay ciphertext only. A blob that fails to decrypt or verify
/// discards its cached chunks and downloads once more from scratch, so a bad
/// chunk can never stick.
#[derive(Debug, Clone)]
struct DownloadCache {
    root: PathBuf,
}

impl DownloadCache {
    fn directory(&self, base: &str, kind: &str, id: &str) -> PathBuf {
        let mut hash = Sha256::new();
        for part in [base, kind, id] {
            hash.update(part.as_bytes());
            hash.update([0]);
        }
        self.root.join(&super::hex(&hash.finalize())[..32])
    }

    fn read(directory: &Path, index: usize) -> Option<Vec<u8>> {
        std::fs::read(directory.join(format!("{index}.chunk"))).ok()
    }

    fn write(directory: &Path, index: usize, bytes: &[u8]) {
        // A cache failure only costs a later re-download.
        let _ = (|| -> std::io::Result<()> {
            std::fs::create_dir_all(directory)?;
            let partial = directory.join(format!("{index}.partial"));
            std::fs::write(&partial, bytes)?;
            std::fs::rename(partial, directory.join(format!("{index}.chunk")))
        })();
    }

    fn discard(directory: &Path) {
        let _ = std::fs::remove_dir_all(directory);
    }

    fn prune(&self) {
        let Ok(entries) = std::fs::read_dir(&self.root) else {
            return;
        };
        for entry in entries.flatten() {
            let stale = entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .ok()
                .and_then(|modified| SystemTime::now().duration_since(modified).ok())
                .is_none_or(|age| age > DOWNLOAD_CACHE_MAX_AGE);
            if stale {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// One pass's view of the relay.
struct Transport<'a> {
    client: Client,
    base: &'a str,
    key: &'a SyncKey,
    features: Features,
    cache: Option<DownloadCache>,
    progress: Arc<Progress>,
}

impl<'a> Transport<'a> {
    fn new(client: Client, base: &'a str, key: &'a SyncKey, options: &SyncOptions) -> Self {
        Self {
            client,
            base,
            key,
            features: Features::default(),
            cache: options
                .download_cache
                .clone()
                .map(|root| DownloadCache { root }),
            progress: Arc::new(Progress::new(options.progress.clone())),
        }
    }

    /// Download `chunks` chunks of `/v3/{kind}/{id}`. Multi-chunk downloads
    /// reuse and extend the resume cache; returns whether it used any chunk.
    fn download(&self, kind: &str, id: &str, chunks: usize) -> Result<(Vec<u8>, bool)> {
        let directory = self
            .cache
            .as_ref()
            .filter(|_| chunks > 1)
            .map(|cache| cache.directory(self.base, kind, id));
        let mut bytes = Vec::new();
        let mut cached = false;
        for index in 0..chunks {
            let last = index + 1 == chunks;
            if let Some(chunk) = directory
                .as_deref()
                .and_then(|dir| DownloadCache::read(dir, index))
            {
                if last || chunk.len() == CHECKPOINT_CHUNK_BYTES {
                    cached = true;
                    self.progress.receive_chunk(chunk.len(), last);
                    bytes.extend_from_slice(&chunk);
                    continue;
                }
            }
            let response = self
                .client
                .get(format!("{}/v3/{kind}/{id}/{index}", self.base))
                .send()
                .map_err(|error| Error::Codec(format!("relay download: {error}")))?;
            if !response.status().is_success() {
                return Err(response_error(response));
            }
            let chunk = response
                .bytes()
                .map_err(|error| Error::Codec(format!("relay download: {error}")))?;
            if let Some(dir) = &directory {
                DownloadCache::write(dir, index, &chunk);
            }
            self.progress.receive_chunk(chunk.len(), last);
            bytes.extend_from_slice(&chunk);
        }
        Ok((bytes, cached))
    }

    /// Download and decode a blob. A failure after using cached chunks gets
    /// one fresh download, so corrupt or mismatched cache files heal.
    fn download_verified<T>(
        &self,
        kind: &str,
        id: &str,
        chunks: usize,
        verify: impl Fn(&[u8]) -> Result<T>,
    ) -> Result<T> {
        let directory = self
            .cache
            .as_ref()
            .map(|cache| cache.directory(self.base, kind, id));
        let (bytes, cached) = self.download(kind, id, chunks)?;
        let mut result = verify(&bytes);
        if result.is_err() && cached {
            if let Some(dir) = &directory {
                DownloadCache::discard(dir);
            }
            self.progress
                .expect((chunks * CHECKPOINT_CHUNK_BYTES) as u64);
            let (fresh, _) = self.download(kind, id, chunks)?;
            result = verify(&fresh);
        }
        if let Some(dir) = &directory {
            DownloadCache::discard(dir);
        }
        result
    }

    fn post_json<T: DeserializeOwned>(&self, path: &str, body: &impl Serialize) -> Result<T> {
        let response = self
            .client
            .post(format!("{}{path}", self.base))
            .json(body)
            .send()
            .map_err(|error| Error::Codec(format!("relay request: {error}")))?;
        if !response.status().is_success() {
            return Err(response_error(response));
        }
        response
            .json()
            .map_err(|error| Error::Codec(format!("relay response: {error}")))
    }

    /// Which of `tokens` the relay lacks, and the ciphertext size of each
    /// one it holds.
    fn query_assets(&self, tokens: &[String]) -> Result<(Vec<String>, HashMap<String, u64>)> {
        #[derive(Deserialize)]
        struct Answer {
            missing: Vec<String>,
            #[serde(default)]
            sizes: HashMap<String, u64>,
        }
        let mut missing = Vec::new();
        let mut sizes = HashMap::new();
        for group in tokens.chunks(MAX_ASSET_QUERY) {
            let answer: Answer =
                self.post_json("/v3/assets/query", &serde_json::json!({ "tokens": group }))?;
            missing.extend(answer.missing);
            sizes.extend(answer.sizes);
        }
        Ok((missing, sizes))
    }

    fn upload_asset(&self, token: &str, ciphertext: &[u8]) -> Result<()> {
        let chunks = ciphertext.len().div_ceil(CHECKPOINT_CHUNK_BYTES);
        let upload = random_token();
        for (index, chunk) in ciphertext.chunks(CHECKPOINT_CHUNK_BYTES).enumerate() {
            let response = self
                .client
                .put(format!("{}/v3/assets/{token}/{index}", self.base))
                .header("content-type", "application/octet-stream")
                .header("x-balance-asset-chunks", chunks.to_string())
                .header("x-balance-asset-bytes", ciphertext.len().to_string())
                .header("x-balance-asset-upload", &upload)
                .body(chunk.to_vec())
                .send()
                .map_err(|error| Error::Codec(format!("relay asset upload: {error}")))?;
            if !response.status().is_success() {
                return Err(response_error(response));
            }
            #[derive(Deserialize)]
            struct Uploaded {
                #[serde(default)]
                duplicate: bool,
            }
            // Another device finished the same asset first.
            if response
                .json::<Uploaded>()
                .is_ok_and(|uploaded| uploaded.duplicate)
            {
                break;
            }
        }
        Ok(())
    }

    /// Fetch one asset, verifying it is the literal its token names.
    fn fetch_asset(&self, token: &str, bytes: u64) -> Result<String> {
        let chunks = (bytes as usize).div_ceil(CHECKPOINT_CHUNK_BYTES).max(1);
        self.download_verified("assets", token, chunks, |ciphertext| {
            relay_assets::open_asset(self.key, token, ciphertext)
        })
    }
}

fn relay_state(conn: &Connection) -> Result<(String, i64)> {
    ensure_relay_tables(conn)?;
    Ok(conn.query_row(
        "SELECT epoch, cursor FROM sync_relay_state WHERE singleton = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?)
}

fn set_relay_state(conn: &Connection, epoch: &str, cursor: i64) -> Result<()> {
    conn.execute(
        "UPDATE sync_relay_state SET epoch = ?1, cursor = ?2, last_error = NULL WHERE singleton = 1",
        params![epoch, cursor],
    )?;
    Ok(())
}

fn mark_known(conn: &Connection, ops: &[Op]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    {
        let mut stmt =
            tx.prepare("INSERT OR IGNORE INTO sync_relay_known_ops (op_id) VALUES (?1)")?;
        for op in ops {
            stmt.execute(params![op.id])?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn known_op_ids(conn: &Connection) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT op_id FROM sync_relay_known_ops")?;
    let rows = stmt
        .query_map([], |row| row.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

fn quarantine(conn: &Connection, id: &str, error: &Error) -> Result<()> {
    conn.execute(
        "INSERT INTO sync_relay_quarantine (blob_id, error, recorded_at_ms)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(blob_id) DO UPDATE SET error = excluded.error, recorded_at_ms = excluded.recorded_at_ms",
        params![id, error.to_string(), crate::current_timestamp_ms()],
    )?;
    Ok(())
}

fn checkpoint_safe(conn: &Connection) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT count(*) = 0 FROM sync_relay_quarantine",
        [],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
fn apply_ciphertext(
    conn: &Connection,
    key: &SyncKey,
    epoch: &str,
    ciphertext: &[u8],
) -> Result<(usize, bool)> {
    let decoded = decode_ciphertext(key, epoch, ciphertext)?;
    if !decoded.externals.is_empty() {
        return Err(Error::Codec("test envelope needs relay assets".into()));
    }
    apply_decoded_ops(conn, decoded.ops)
}

fn decode_ciphertext(key: &SyncKey, epoch: &str, ciphertext: &[u8]) -> Result<Decoded> {
    let envelope: RelayEnvelope = open(key, ciphertext)?;
    // Read existing rooms during upgrade. New envelopes require peers to use
    // the same split replay rule before they can reconcile or checkpoint edits.
    if ![4, 5, 6, 7, PROTOCOL_VERSION, ASSET_ENVELOPE_VERSION].contains(&envelope.v) {
        return Err(Error::Codec(
            "Update required: this sync data uses a newer storage protocol".into(),
        ));
    }
    if envelope.epoch != epoch {
        return Err(Error::Codec(
            "relay blob has incompatible protocol metadata".into(),
        ));
    }
    if envelope.v < ASSET_ENVELOPE_VERSION && !envelope.externals.is_empty() {
        return Err(Error::Codec(
            "relay blob has assets without declaring them".into(),
        ));
    }
    Ok(Decoded {
        ops: envelope.ops,
        externals: envelope.externals,
    })
}

fn apply_decoded_ops(conn: &Connection, ops: Vec<Op>) -> Result<(usize, bool)> {
    let inserted = merge_and_rematerialize(conn, ops.clone())?;
    mark_known(conn, &ops)?;
    Ok((inserted, inserted > 0))
}

fn apply_decoded_batches(
    conn: &Connection,
    ops: Vec<Op>,
    batches: &[&BatchDescriptor],
    epoch: &str,
) -> Result<(usize, bool)> {
    let applied = if ops.is_empty() {
        (0, false)
    } else {
        apply_decoded_ops(conn, ops)?
    };
    for batch in batches {
        conn.execute(
            "DELETE FROM sync_relay_quarantine WHERE blob_id = ?1",
            params![batch.id],
        )?;
    }
    if let Some(batch) = batches.last() {
        set_relay_state(conn, epoch, batch.sequence)?;
    }
    Ok(applied)
}

/// Assets that could not be provided.
#[derive(Default)]
struct AssetShortfall {
    /// Missing from the relay or unreadable: the referring blob is bad.
    failed: HashSet<String>,
    error: Option<Error>,
    /// Beyond this background pass's budget: retry later, blaming nothing.
    deferred: HashSet<String>,
}

/// Literals for `tokens`, from this database where possible and otherwise
/// from the relay. Only transport errors fail outright; an asset that cannot
/// be had is reported in the shortfall.
fn resolve_literals(
    conn: &Connection,
    transport: &Transport<'_>,
    tokens: &HashSet<String>,
    budget: &mut DownloadBudget,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<(HashMap<String, String>, AssetShortfall)> {
    let mut literals = relay_assets::find_local_literals(conn, transport.key, tokens)?;
    let mut shortfall = AssetShortfall::default();
    let remote: Vec<String> = tokens
        .iter()
        .filter(|token| !literals.contains_key(*token))
        .cloned()
        .collect();
    if remote.is_empty() {
        return Ok((literals, shortfall));
    }
    let (missing, sizes) = gate.without_database_lock(|| transport.query_assets(&remote))?;
    if !missing.is_empty() {
        shortfall.error = Some(Error::Codec(format!(
            "relay asset {} is missing",
            missing[0]
        )));
        shortfall.failed.extend(missing);
    }
    let mut fetch = Vec::new();
    for token in remote {
        let Some(&bytes) = sizes.get(&token) else {
            continue;
        };
        let chunks = (bytes as usize).div_ceil(CHECKPOINT_CHUNK_BYTES).max(1);
        if budget.reserve(chunks) {
            transport
                .progress
                .expect((chunks * CHECKPOINT_CHUNK_BYTES) as u64);
            fetch.push((token, bytes));
        } else {
            shortfall.deferred.insert(token);
        }
    }
    let fetched = gate.without_database_lock(|| {
        Ok(fetch
            .into_iter()
            .map(|(token, bytes)| {
                let literal = transport.fetch_asset(&token, bytes);
                (token, literal)
            })
            .collect::<Vec<_>>())
    })?;
    for (token, literal) in fetched {
        match literal {
            Ok(literal) => {
                literals.insert(token, literal);
            }
            Err(error) => {
                shortfall.error.get_or_insert(error);
                shortfall.failed.insert(token);
            }
        }
    }
    Ok((literals, shortfall))
}

/// Restore one envelope's operations, or report why not and whether the
/// reason is only a deferral.
fn rehydrate_decoded(
    mut decoded: Decoded,
    literals: &HashMap<String, String>,
    shortfall: &AssetShortfall,
) -> std::result::Result<Vec<Op>, (Error, bool)> {
    let needs = |set: &HashSet<String>| {
        decoded
            .externals
            .iter()
            .any(|external| set.contains(&external.token))
    };
    if needs(&shortfall.failed) {
        let reason = shortfall
            .error
            .as_ref()
            .map_or_else(|| "unavailable".to_string(), ToString::to_string);
        return Err((Error::Codec(format!("relay asset: {reason}")), false));
    }
    if needs(&shortfall.deferred) {
        return Err((Error::Codec(LARGE_PENDING_SYNC.into()), true));
    }
    relay_assets::rehydrate(&mut decoded.ops, &decoded.externals, literals)
        .map_err(|error| (error, false))?;
    Ok(decoded.ops)
}

fn record_checkpoint_rebuild(conn: &Connection, outcome: &str) {
    let mut stats = crate::metadata_value(conn, CHECKPOINT_REBUILD_STATS)
        .ok()
        .flatten()
        .and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok())
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({}));
    stats[outcome] = (stats[outcome].as_i64().unwrap_or(0) + 1).into();
    if outcome == "mismatched" {
        stats["lastMismatchAtMs"] = crate::current_timestamp_ms().into();
    }
    let _ = crate::set_metadata(conn, CHECKPOINT_REBUILD_STATS, &stats.to_string());
}

/// Rebuild the manifest's new checkpoint from local operations when its
/// header allows. Any problem means "download it", never an error.
fn rebuild_from_header(
    conn: &Connection,
    transport: &Transport<'_>,
    manifest: &Manifest,
    checkpoint: &BlobDescriptor,
    budget: &mut DownloadBudget,
    gate: &mut impl NetworkDatabaseGate,
) -> Option<Op> {
    let sealed = checkpoint.header.as_deref()?;
    let header = data_encoding::BASE64
        .decode(sealed.as_bytes())
        .map_err(|error| Error::Codec(error.to_string()))
        .and_then(|bytes| open::<CheckpointHeader>(transport.key, &bytes));
    let header = match header {
        Ok(header) if header.v == CHECKPOINT_HEADER_VERSION && header.epoch == manifest.epoch => {
            header
        }
        Ok(_) => return None,
        Err(error) => {
            log::warn!("Could not read a relay checkpoint header: {error}");
            return None;
        }
    };
    let tail = Decoded {
        ops: header.tail,
        externals: header.externals,
    };
    let tokens = relay_assets::needed_tokens(&tail.externals);
    let tail = match resolve_literals(conn, transport, &tokens, budget, gate) {
        Ok((literals, shortfall)) => rehydrate_decoded(tail, &literals, &shortfall).ok()?,
        Err(_) => return None,
    };
    match super::rebuild_checkpoint(conn, transport.key, &header.blueprint, &tail) {
        Ok(Rebuild::Matched(op)) => {
            record_checkpoint_rebuild(conn, "rebuilt");
            Some(op)
        }
        Ok(Rebuild::Mismatched) => {
            // This device holds every covered operation yet reached a different
            // state. Take the author's copy, and leave a trace of the drift.
            log::warn!("A rebuilt relay checkpoint did not match its fingerprint; downloading it");
            record_checkpoint_rebuild(conn, "mismatched");
            None
        }
        Ok(Rebuild::Unavailable(reason)) => {
            log::info!("Downloading the relay checkpoint: {reason}");
            None
        }
        Err(error) => {
            log::warn!("Could not rebuild a relay checkpoint; downloading it: {error}");
            None
        }
    }
}

#[cfg(test)]
fn apply_manifest(
    conn: &Connection,
    client: &Client,
    base: &str,
    key: &SyncKey,
    manifest: &Manifest,
    local_epoch: &str,
) -> Result<(usize, bool)> {
    apply_manifest_with_budget(
        conn,
        client,
        base,
        key,
        manifest,
        local_epoch,
        &mut DownloadBudget::unlimited(),
    )
}

#[cfg(test)]
fn apply_manifest_with_budget(
    conn: &Connection,
    client: &Client,
    base: &str,
    key: &SyncKey,
    manifest: &Manifest,
    local_epoch: &str,
    budget: &mut DownloadBudget,
) -> Result<(usize, bool)> {
    let mut transport = Transport::new(client.clone(), base, key, &SyncOptions::foreground(false));
    transport.features = Features::of(manifest);
    apply_manifest_with_budget_and_gate(
        conn,
        &transport,
        manifest,
        local_epoch,
        budget,
        &mut ContinuousDatabaseAccess,
    )
}

fn apply_manifest_with_budget_and_gate(
    conn: &Connection,
    transport: &Transport<'_>,
    manifest: &Manifest,
    local_epoch: &str,
    budget: &mut DownloadBudget,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<(usize, bool)> {
    let mut pulled = 0;
    let mut changed = false;
    if local_epoch != manifest.epoch {
        // Finish the generation this device is on while the relay still has
        // it: with every batch applied, the new checkpoint can be rebuilt.
        if let Some(previous) = manifest
            .previous
            .as_ref()
            .filter(|previous| previous.epoch == local_epoch)
        {
            let cursor = relay_state(conn)?.1;
            match apply_batches(
                conn,
                transport,
                &previous.batches,
                &previous.epoch,
                cursor,
                budget,
                gate,
            ) {
                Ok((count, did_change)) => {
                    pulled += count;
                    changed |= did_change;
                    let cursor = relay_state(conn)?.1;
                    if previous.batches.iter().any(|batch| batch.sequence > cursor) {
                        // The background budget ran out; continue next pass.
                        return Ok((pulled, changed));
                    }
                }
                // The new checkpoint covers these batches; a rebuild will be
                // unavailable and the device downloads it instead.
                Err(error) => log::info!("Could not finish the previous relay generation: {error}"),
            }
        }
    }
    let cursor = if local_epoch == manifest.epoch {
        relay_state(conn)?.1
    } else {
        let mut checkpoint_ops = None;
        if let Some(checkpoint) = &manifest.checkpoint {
            if let Some(op) =
                rebuild_from_header(conn, transport, manifest, checkpoint, budget, gate)
            {
                checkpoint_ops = Some((vec![op], true));
            } else if !budget.reserve(checkpoint.chunks) {
                return Err(Error::Codec(LARGE_PENDING_SYNC.into()));
            }
        }
        conn.execute("DELETE FROM sync_relay_known_ops", [])?;
        conn.execute("DELETE FROM sync_relay_outbox", [])?;
        if let Some(checkpoint) = &manifest.checkpoint {
            let ops = match checkpoint_ops {
                Some((ops, _)) => Ok(ops),
                None => {
                    if checkpoint.header.is_some() {
                        record_checkpoint_rebuild(conn, "downloaded");
                    }
                    download_checkpoint(conn, transport, manifest, checkpoint, budget, gate)
                }
            };
            let applied = ops.and_then(|ops| apply_decoded_ops(conn, ops));
            match applied {
                Ok((count, did_change)) => {
                    pulled += count;
                    changed |= did_change;
                }
                Err(error) => {
                    if !matches!(&error, Error::Codec(message) if message == LARGE_PENDING_SYNC) {
                        quarantine(conn, &checkpoint.id, &error)?;
                    }
                    return Err(error);
                }
            }
        }
        conn.execute("DELETE FROM sync_relay_quarantine", [])?;
        set_relay_state(conn, &manifest.epoch, 0)?;
        0
    };

    let (count, did_change) = apply_batches(
        conn,
        transport,
        &manifest.batches,
        &manifest.epoch,
        cursor,
        budget,
        gate,
    )?;
    Ok((pulled + count, changed || did_change))
}

fn download_checkpoint(
    conn: &Connection,
    transport: &Transport<'_>,
    manifest: &Manifest,
    checkpoint: &BlobDescriptor,
    budget: &mut DownloadBudget,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<Vec<Op>> {
    transport
        .progress
        .expect((checkpoint.chunks * CHECKPOINT_CHUNK_BYTES) as u64);
    let decoded = gate.without_database_lock(|| {
        transport.download_verified("blobs", &checkpoint.id, checkpoint.chunks, |bytes| {
            decode_ciphertext(transport.key, &manifest.epoch, bytes)
        })
    })?;
    let tokens = relay_assets::needed_tokens(&decoded.externals);
    let (literals, shortfall) = resolve_literals(conn, transport, &tokens, budget, gate)?;
    rehydrate_decoded(decoded, &literals, &shortfall).map_err(|(error, _)| error)
}

/// Apply `batches` after `cursor` in order, never acknowledging past a batch
/// that could not be read or restored.
fn apply_batches(
    conn: &Connection,
    transport: &Transport<'_>,
    batches: &[BatchDescriptor],
    epoch: &str,
    cursor: i64,
    budget: &mut DownloadBudget,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<(usize, bool)> {
    let mut pulled = 0;
    let mut changed = false;
    let pending_batches = batches
        .iter()
        .filter(|batch| batch.sequence > cursor)
        .take_while(|batch| budget.reserve(batch.chunks))
        .collect::<Vec<_>>();
    transport.progress.expect(
        pending_batches
            .iter()
            .map(|batch| (batch.chunks * CHECKPOINT_CHUNK_BYTES) as u64)
            .sum(),
    );
    let mut decoded_ops = Vec::new();
    let mut decoded_batches = Vec::new();
    for group in pending_batches.chunks(PARALLEL_BATCH_DOWNLOADS) {
        let downloads = gate.without_database_lock(|| {
            Ok(std::thread::scope(|scope| {
                group
                    .iter()
                    .map(|batch| {
                        scope.spawn(move || {
                            transport
                                .download("blobs", &batch.id, batch.chunks)
                                .map(|(bytes, _)| bytes)
                        })
                    })
                    .collect::<Vec<_>>()
                    .into_iter()
                    .map(|download| {
                        download
                            .join()
                            .unwrap_or_else(|_| {
                                Err(Error::Codec("relay download worker panicked".into()))
                            })
                            .and_then(|ciphertext| {
                                decode_ciphertext(transport.key, epoch, &ciphertext)
                            })
                    })
                    .collect::<Vec<_>>()
            }))
        })?;
        let tokens: HashSet<String> = downloads
            .iter()
            .flatten()
            .flat_map(|decoded| relay_assets::needed_tokens(&decoded.externals))
            .collect();
        let (literals, shortfall) = resolve_literals(conn, transport, &tokens, budget, gate)?;

        for (batch, download) in group.iter().zip(downloads) {
            let restored = download
                .map_err(|error| (error, false))
                .and_then(|decoded| rehydrate_decoded(decoded, &literals, &shortfall));
            match restored {
                Ok(ops) => {
                    decoded_ops.extend(ops);
                    decoded_batches.push(*batch);
                }
                Err((error, deferred)) => {
                    if !decoded_batches.is_empty() {
                        apply_decoded_batches(
                            conn,
                            std::mem::take(&mut decoded_ops),
                            &decoded_batches,
                            epoch,
                        )?;
                    }
                    if !deferred {
                        quarantine(conn, &batch.id, &error)?;
                    }
                    // Never acknowledge past a missing or unreadable batch. Doing
                    // so permanently skipped its operations while later batches
                    // continued to apply, leaving apparently random holes in a
                    // delayed device's state. The next pass must retry this exact
                    // sequence before its cursor can move forward.
                    return Err(error);
                }
            }
        }
    }
    if !decoded_batches.is_empty() {
        let (count, did_change) =
            apply_decoded_batches(conn, decoded_ops, &decoded_batches, epoch)?;
        pulled += count;
        changed |= did_change;
    }
    Ok((pulled, changed))
}

#[cfg(test)]
fn stage_outbox(conn: &Connection, key: &SyncKey, epoch: &str) -> Result<bool> {
    stage_outbox_with_gate(
        conn,
        key,
        epoch,
        Features::default(),
        &mut ContinuousDatabaseAccess,
    )
}

/// One operation ready for a batch: its relay form and the assets it needs.
struct StagedOp {
    op: Op,
    externals: Vec<(usize, String)>,
    tokens: Vec<String>,
}

fn stage_outbox_with_gate(
    conn: &Connection,
    key: &SyncKey,
    epoch: &str,
    features: Features,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<bool> {
    let mut known = known_op_ids(conn)?;
    {
        let mut stmt =
            conn.prepare("SELECT op_ids_json FROM sync_relay_outbox WHERE epoch = ?1")?;
        let rows = stmt
            .query_map(params![epoch], |row| row.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for ids_json in rows {
            let ids: Vec<String> =
                serde_json::from_str(&ids_json).map_err(|error| Error::Codec(error.to_string()))?;
            known.extend(ids);
        }
    }
    let pending = all_ops(conn)?
        .into_iter()
        .filter(|op| !known.contains(&op.id))
        .collect::<Vec<_>>();
    if pending.is_empty() {
        return Ok(false);
    }

    // Encoding happens without the database lock; local edits made meanwhile
    // are not in `pending` and stay eligible for the next pass.
    let encoded = gate.without_database_lock(|| encode_outbox(key, epoch, features, pending))?;
    let Some(rows) = encoded else {
        // A single large operation cannot be split. Promote the complete
        // local state through the chunked checkpoint endpoint instead.
        return Ok(true);
    };
    for row in rows {
        conn.execute(
            "INSERT INTO sync_relay_outbox (batch_id, epoch, ciphertext, op_ids_json, assets_json)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![random_token(), epoch, row.ciphertext, row.ids, row.assets],
        )?;
    }
    Ok(false)
}

struct OutboxRow {
    ciphertext: Vec<u8>,
    ids: String,
    assets: String,
}

/// Seal `pending` into batches, or `None` when one operation is too large
/// for any batch.
fn encode_outbox(
    key: &SyncKey,
    epoch: &str,
    features: Features,
    pending: Vec<Op>,
) -> Result<Option<Vec<OutboxRow>>> {
    let staged = pending.into_iter().map(|op| {
        if !features.assets {
            return StagedOp {
                op,
                externals: Vec::new(),
                tokens: Vec::new(),
            };
        }
        let mut out = relay_assets::externalize(key, std::slice::from_ref(&op));
        StagedOp {
            tokens: out.tokens(),
            externals: out
                .externals
                .into_iter()
                .map(|external| (external.offset, external.token))
                .collect(),
            op: out.ops.remove(0),
        }
    });

    let mut batches: Vec<Vec<StagedOp>> = Vec::new();
    let mut current: Vec<StagedOp> = Vec::new();
    let mut estimated = 0usize;
    let mut current_tokens = HashSet::new();
    for staged_op in staged {
        if staged_op.tokens.len() > MAX_ASSETS_PER_BATCH {
            return Ok(None);
        }
        let size = staged_op.op.payload_json.len()
            + staged_op.op.id.len()
            + staged_op.op.device_id.len()
            + 128;
        let added_tokens = staged_op
            .tokens
            .iter()
            .filter(|token| !current_tokens.contains(*token))
            .count();
        if !current.is_empty()
            && (estimated + size > TARGET_BATCH_PLAINTEXT
                || current_tokens.len() + added_tokens > MAX_ASSETS_PER_BATCH)
        {
            batches.push(std::mem::take(&mut current));
            estimated = 0;
            current_tokens.clear();
        }
        estimated += size;
        current_tokens.extend(staged_op.tokens.iter().cloned());
        current.push(staged_op);
    }
    if !current.is_empty() {
        batches.push(current);
    }

    let mut rows = Vec::with_capacity(batches.len());
    for batch in batches {
        let mut ops = Vec::with_capacity(batch.len());
        let mut externals = Vec::new();
        let mut tokens = std::collections::BTreeSet::new();
        for (index, staged_op) in batch.into_iter().enumerate() {
            externals.extend(
                staged_op
                    .externals
                    .into_iter()
                    .map(|(offset, token)| External {
                        op: index,
                        offset,
                        token,
                    }),
            );
            tokens.extend(staged_op.tokens);
            ops.push(staged_op.op);
        }
        let ids = serde_json::to_string(&ops.iter().map(|op| &op.id).collect::<Vec<_>>())
            .map_err(|error| Error::Codec(error.to_string()))?;
        let ciphertext = seal(key, &RelayEnvelope::new(epoch, ops, externals))?;
        if ciphertext.len() > MAX_BATCH_CIPHERTEXT {
            return Ok(None);
        }
        let assets =
            serde_json::to_string(&tokens).map_err(|error| Error::Codec(error.to_string()))?;
        rows.push(OutboxRow {
            ciphertext,
            ids,
            assets,
        });
    }
    Ok(Some(rows))
}

/// Give the Android debug profile one ordinary encrypted relay batch per
/// synthetic operation without changing production batching thresholds.
#[cfg(all(target_os = "android", debug_assertions))]
pub(crate) fn stage_android_ci_outbox_batches(
    conn: &Connection,
    key: &SyncKey,
    ops: &[Op],
) -> Result<()> {
    ensure_relay_tables(conn)?;
    let epoch = relay_state(conn)?.0;
    for op in ops {
        let batch_id = random_token();
        let ciphertext = seal(
            key,
            &RelayEnvelope::new(&epoch, vec![op.clone()], Vec::new()),
        )?;
        let ids =
            serde_json::to_string(&[&op.id]).map_err(|error| Error::Codec(error.to_string()))?;
        conn.execute(
            "INSERT INTO sync_relay_outbox (batch_id, epoch, ciphertext, op_ids_json)
             VALUES (?1, ?2, ?3, ?4)",
            params![batch_id, epoch, ciphertext, ids],
        )?;
    }
    Ok(())
}

/// Make sure the relay holds every asset in `tokens`, uploading the missing
/// ones from this database. `known_missing` skips the query when the relay
/// already said which are absent.
fn ensure_assets(
    conn: &Connection,
    transport: &Transport<'_>,
    tokens: &[String],
    known_missing: Option<Vec<String>>,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<()> {
    if tokens.is_empty() {
        return Ok(());
    }
    let missing = match known_missing {
        Some(missing) => missing,
        None => {
            gate.without_database_lock(|| transport.query_assets(tokens))?
                .0
        }
    };
    if missing.is_empty() {
        return Ok(());
    }
    let wanted: HashSet<String> = missing.iter().cloned().collect();
    let literals = relay_assets::find_local_literals(conn, transport.key, &wanted)?;
    if let Some(absent) = missing.iter().find(|token| !literals.contains_key(*token)) {
        return Err(Error::Codec(format!(
            "relay asset {absent} is no longer on this device"
        )));
    }
    gate.without_database_lock(|| {
        for token in &missing {
            let ciphertext = relay_assets::seal_asset(transport.key, &literals[token])?;
            transport.upload_asset(token, &ciphertext)?;
        }
        Ok(())
    })
}

#[derive(Deserialize)]
struct MissingAssets {
    #[serde(default)]
    missing: Vec<String>,
}

fn upload_outbox(
    conn: &Connection,
    transport: &Transport<'_>,
    device: &str,
    epoch: &str,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<usize> {
    let rows = {
        let mut stmt = conn.prepare(
            "SELECT batch_id, ciphertext, op_ids_json, assets_json FROM sync_relay_outbox
             WHERE epoch = ?1 ORDER BY rowid",
        )?;
        let rows = stmt
            .query_map(params![epoch], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Vec<u8>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    let mut pushed = 0;
    for (batch_id, ciphertext, ids_json, assets_json) in rows {
        let assets: Vec<String> =
            serde_json::from_str(&assets_json).map_err(|error| Error::Codec(error.to_string()))?;
        ensure_assets(conn, transport, &assets, None, gate)?;
        let push = |gate: &mut _| -> Result<std::result::Result<(), Vec<String>>> {
            NetworkDatabaseGate::without_database_lock(gate, || {
                let mut request = transport
                    .client
                    .post(format!("{}/v3/batches", transport.base))
                    .header("content-type", "application/octet-stream")
                    .header("x-balance-epoch", epoch)
                    .header("x-balance-device", device)
                    .header("x-balance-batch", &batch_id);
                if !assets.is_empty() {
                    request = request.header("x-balance-assets", assets.join(","));
                }
                let response = request
                    .body(ciphertext.clone())
                    .send()
                    .map_err(|error| Error::Codec(format!("relay upload: {error}")))?;
                if response.status() == StatusCode::CONFLICT {
                    return Err(Error::Codec("relay epoch changed during upload".into()));
                }
                if response.status() == StatusCode::FAILED_DEPENDENCY {
                    let missing = response
                        .json::<MissingAssets>()
                        .map(|body| body.missing)
                        .unwrap_or_else(|_| assets.clone());
                    return Ok(Err(missing));
                }
                if !response.status().is_success() {
                    return Err(response_error(response));
                }
                Ok(Ok(()))
            })
        };
        if let Err(missing) = push(gate)? {
            // The relay collected an asset between our query and the push.
            ensure_assets(conn, transport, &assets, Some(missing), gate)?;
            if push(gate)?.is_err() {
                return Err(Error::Codec(
                    "relay is still missing this batch's assets".into(),
                ));
            }
        }
        let ids: Vec<String> =
            serde_json::from_str(&ids_json).map_err(|error| Error::Codec(error.to_string()))?;
        let tx = conn.unchecked_transaction()?;
        {
            let mut mark =
                tx.prepare("INSERT OR IGNORE INTO sync_relay_known_ops (op_id) VALUES (?1)")?;
            for id in &ids {
                mark.execute(params![id])?;
            }
        }
        tx.execute(
            "DELETE FROM sync_relay_outbox WHERE batch_id = ?1",
            params![batch_id],
        )?;
        tx.commit()?;
        pushed += ids.len();
    }
    Ok(pushed)
}

fn commit_checkpoint(
    conn: &Connection,
    transport: &Transport<'_>,
    epoch: &str,
    latest_sequence: i64,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<bool> {
    // Covered operations the relay has not seen yet. A device that rebuilds
    // the checkpoint needs them; everything else it already has.
    let known = known_op_ids(conn)?;
    let tail = all_ops(conn)?
        .into_iter()
        .filter(|op| op.op_type != "replace_full_state" && !known.contains(&op.id))
        .collect::<Vec<_>>();
    let base = super::current_checkpoint_id(conn)?;
    checkpoint_operation_log_preserving_history(conn)?;
    upload_current_checkpoint(conn, transport, epoch, latest_sequence, base, tail, gate)
}

fn upload_current_checkpoint(
    conn: &Connection,
    transport: &Transport<'_>,
    epoch: &str,
    latest_sequence: i64,
    base: Option<String>,
    tail: Vec<Op>,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<bool> {
    let key = transport.key;
    let features = transport.features;
    let new_epoch = random_token();
    let upload_id = random_token();
    let checkpoint_ops = all_ops(conn)?;
    let blueprint = match checkpoint_ops
        .iter()
        .find(|op| op.op_type == "replace_full_state")
    {
        Some(op) if features.headers => Some(CheckpointBlueprint {
            base,
            ..CheckpointBlueprint::describe(key, op)?
        }),
        _ => None,
    };
    let (ciphertext, header, assets) = gate.without_database_lock(|| {
        let mut assets = std::collections::BTreeSet::new();
        let (body_ops, body_externals) = if features.assets {
            let out = relay_assets::externalize(key, &checkpoint_ops);
            assets.extend(out.tokens());
            (out.ops, out.externals)
        } else {
            (checkpoint_ops.clone(), Vec::new())
        };
        let ciphertext = seal(
            key,
            &RelayEnvelope::new(&new_epoch, body_ops, body_externals),
        )?;
        let header = match blueprint {
            Some(blueprint) => {
                let (tail_ops, tail_externals, tail_tokens) = if features.assets {
                    let out = relay_assets::externalize(key, &tail);
                    let tokens = out.tokens();
                    (out.ops, out.externals, tokens)
                } else {
                    (tail.clone(), Vec::new(), Vec::new())
                };
                let sealed = seal(
                    key,
                    &CheckpointHeader {
                        v: CHECKPOINT_HEADER_VERSION,
                        epoch: new_epoch.clone(),
                        based_on_epoch: epoch.to_string(),
                        based_on_sequence: latest_sequence,
                        blueprint,
                        tail: tail_ops,
                        externals: tail_externals,
                    },
                )?;
                (sealed.len() <= MAX_HEADER_CIPHERTEXT).then(|| {
                    assets.extend(tail_tokens);
                    data_encoding::BASE64.encode(&sealed)
                })
            }
            None => None,
        };
        Ok((ciphertext, header, assets.into_iter().collect::<Vec<_>>()))
    })?;
    ensure_assets(conn, transport, &assets, None, gate)?;
    let chunks = ciphertext.len().div_ceil(CHECKPOINT_CHUNK_BYTES);
    let start = CheckpointStart {
        upload_id: &upload_id,
        expected_epoch: epoch,
        expected_latest_sequence: latest_sequence,
        new_epoch: &new_epoch,
        chunks,
        byte_length: ciphertext.len(),
        assets: &assets,
        header: header.as_deref(),
    };
    let started = gate.without_database_lock(|| {
        let response = transport
            .client
            .post(format!("{}/v3/checkpoints/start", transport.base))
            .json(&start)
            .send()
            .map_err(|error| Error::Codec(format!("checkpoint start: {error}")))?;
        if response.status() == StatusCode::CONFLICT {
            return Ok(false);
        }
        if !response.status().is_success() {
            return Err(response_error(response));
        }
        Ok(true)
    })?;
    if !started {
        return Ok(false);
    }
    for (index, chunk) in ciphertext.chunks(CHECKPOINT_CHUNK_BYTES).enumerate() {
        gate.without_database_lock(|| {
            let response = transport
                .client
                .put(format!(
                    "{}/v3/checkpoints/{upload_id}/{index}",
                    transport.base
                ))
                .header("content-type", "application/octet-stream")
                .body(chunk.to_vec())
                .send()
                .map_err(|error| Error::Codec(format!("checkpoint upload: {error}")))?;
            if !response.status().is_success() {
                return Err(response_error(response));
            }
            Ok(())
        })?;
    }
    let commit = CheckpointCommit {
        upload_id: &upload_id,
        expected_epoch: epoch,
        expected_latest_sequence: latest_sequence,
        new_epoch: &new_epoch,
    };
    let send_commit = |gate: &mut _| -> Result<std::result::Result<bool, Vec<String>>> {
        NetworkDatabaseGate::without_database_lock(gate, || {
            let response = transport
                .client
                .post(format!("{}/v3/checkpoints/commit", transport.base))
                .json(&commit)
                .send()
                .map_err(|error| Error::Codec(format!("checkpoint commit: {error}")))?;
            if response.status() == StatusCode::CONFLICT {
                return Ok(Ok(false));
            }
            if response.status() == StatusCode::FAILED_DEPENDENCY {
                let missing = response
                    .json::<MissingAssets>()
                    .map(|body| body.missing)
                    .unwrap_or_else(|_| assets.clone());
                return Ok(Err(missing));
            }
            if !response.status().is_success() {
                return Err(response_error(response));
            }
            Ok(Ok(true))
        })
    };
    let committed = match send_commit(gate)? {
        Ok(committed) => committed,
        Err(missing) => {
            ensure_assets(conn, transport, &assets, Some(missing), gate)?;
            send_commit(gate)?.map_err(|_| {
                Error::Codec("relay is still missing this checkpoint's assets".into())
            })?
        }
    };
    if !committed {
        return Ok(false);
    }
    conn.execute("DELETE FROM sync_relay_known_ops", [])?;
    conn.execute("DELETE FROM sync_relay_outbox", [])?;
    set_relay_state(conn, &new_epoch, 0)?;
    // Local edits can be persisted while checkpoint chunks are in flight. Only
    // operations actually present in the uploaded checkpoint are known; newer
    // ones must remain eligible for the next incremental outbox.
    mark_known(conn, &checkpoint_ops)?;
    Ok(true)
}

pub fn sync_once(
    conn: &Connection,
    relay_url: &str,
    key: &SyncKey,
    options: SyncOptions,
) -> Result<SyncPassResult> {
    let mut gate = ContinuousDatabaseAccess;
    sync_once_with_network_gate(conn, relay_url, key, options, &mut gate)
}

fn ensure_current_outbox_protocol(conn: &Connection) -> Result<()> {
    let version = PROTOCOL_VERSION.to_string();
    // Outbox ciphertext is derived from durable operations. An upgraded client
    // must re-encode unsent envelopes with its current protocol, including a
    // previous upload whose acknowledgement was lost. Operation IDs remain
    // immutable, so re-delivery is safe.
    if crate::metadata_value(conn, "sync_outbox_protocol")
        .map_err(Error::Codec)?
        .as_deref()
        != Some(version.as_str())
    {
        let tx = conn.unchecked_transaction()?;
        tx.execute("DELETE FROM sync_relay_outbox", [])?;
        crate::set_metadata(&tx, "sync_outbox_protocol", &PROTOCOL_VERSION.to_string())
            .map_err(Error::Codec)?;
        tx.commit()?;
    }
    Ok(())
}

pub(crate) fn sync_once_with_network_gate(
    conn: &Connection,
    relay_url: &str,
    key: &SyncKey,
    options: SyncOptions,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<SyncPassResult> {
    ensure_relay_tables(conn)?;
    ensure_current_outbox_protocol(conn)?;
    prune_obsolete_relay_rows(conn)?;
    let result = sync_once_inner(conn, relay_url, key, &options, gate);
    if let Err(error) = &result {
        let _ = conn.execute(
            "UPDATE sync_relay_state SET last_error = ?1 WHERE singleton = 1",
            params![error.to_string()],
        );
    }
    result
}

fn sync_once_inner(
    conn: &Connection,
    relay_url: &str,
    key: &SyncKey,
    options: &SyncOptions,
    gate: &mut impl NetworkDatabaseGate,
) -> Result<SyncPassResult> {
    ensure_relay_tables(conn)?;
    let client = relay_http_client(options)?;
    let base = relay_url.trim_end_matches('/');
    let mut transport = Transport::new(client.clone(), base, key, options);
    if let Some(cache) = &transport.cache {
        cache.prune();
    }
    let device_id = crate::metadata_value(conn, "device_id")
        .map_err(Error::Codec)?
        .unwrap_or_default();
    let device = device_token(key, &device_id);
    let (local_epoch, cursor) = relay_state(conn)?;
    let mut download_budget = DownloadBudget::for_options(options);
    let first = manifest(&client, base, &local_epoch, cursor, gate)?;
    transport.features = Features::of(&first);
    let (first_pulled, first_changed) = apply_manifest_with_budget_and_gate(
        conn,
        &transport,
        &first,
        &local_epoch,
        &mut download_budget,
        gate,
    )?;
    let mut pulled = first_pulled;
    let mut changed = first_changed;
    if relay_state(conn)?.0 != first.epoch {
        // Still catching up on the previous generation; uploads would be
        // refused there, so they wait for the next pass.
        return Ok(SyncPassResult {
            pulled_operations: pulled,
            state_changed: changed,
            epoch: local_epoch,
            latest_sequence: relay_state(conn)?.1,
            ..SyncPassResult::default()
        });
    }

    // A hard generation limit can reject further deltas. Compact immediately
    // after pulling when the manifest asks, before attempting an upload; the
    // checkpoint already includes every local pending operation.
    if options.allow_checkpoint
        && checkpoint_safe(conn)?
        && (first.compact_recommended || options.force_checkpoint)
        && commit_checkpoint(conn, &transport, &first.epoch, first.latest_sequence, gate)?
    {
        let (epoch, latest_sequence) = relay_state(conn)?;
        conn.execute(
            "UPDATE sync_relay_state SET last_success_ms = ?1, last_error = NULL WHERE singleton = 1",
            params![crate::current_timestamp_ms()],
        )?;
        return Ok(SyncPassResult {
            pulled_operations: pulled,
            pushed_operations: 0,
            state_changed: changed,
            checkpoint_committed: true,
            epoch,
            latest_sequence,
        });
    }

    let active_epoch = relay_state(conn)?.0;
    if stage_outbox_with_gate(conn, key, &active_epoch, transport.features, gate)? {
        let latest_sequence = relay_state(conn)?.1;
        if !options.allow_checkpoint {
            return Err(Error::Codec(
                "one incremental operation is too large and checkpoint promotion is disabled"
                    .into(),
            ));
        }
        if !checkpoint_safe(conn)? {
            return Err(Error::Codec(
                "a quarantined relay batch prevents safe checkpoint promotion; sync another device to compact it".into(),
            ));
        }
        if commit_checkpoint(conn, &transport, &active_epoch, latest_sequence, gate)? {
            let (epoch, latest_sequence) = relay_state(conn)?;
            conn.execute(
                "UPDATE sync_relay_state SET last_success_ms = ?1, last_error = NULL WHERE singleton = 1",
                params![crate::current_timestamp_ms()],
            )?;
            return Ok(SyncPassResult {
                pulled_operations: pulled,
                pushed_operations: 0,
                state_changed: changed,
                checkpoint_committed: true,
                epoch,
                latest_sequence,
            });
        }
        return Err(Error::Codec(
            "relay changed while uploading a large checkpoint; retry sync".into(),
        ));
    }
    let pushed = upload_outbox(conn, &transport, &device, &active_epoch, gate)?;

    let cursor = relay_state(conn)?.1;
    let second = manifest(&client, base, &active_epoch, cursor, gate)?;
    let (second_pulled, second_changed) = apply_manifest_with_budget_and_gate(
        conn,
        &transport,
        &second,
        &active_epoch,
        &mut download_budget,
        gate,
    )?;
    pulled += second_pulled;
    changed |= second_changed;

    let checkpoint_committed = options.allow_checkpoint
        && checkpoint_safe(conn)?
        && (second.compact_recommended || options.force_checkpoint)
        && commit_checkpoint(
            conn,
            &transport,
            &second.epoch,
            second.latest_sequence,
            gate,
        )?;
    let (epoch, latest_sequence) = relay_state(conn)?;
    conn.execute(
        "UPDATE sync_relay_state SET last_success_ms = ?1, last_error = NULL WHERE singleton = 1",
        params![crate::current_timestamp_ms()],
    )?;
    Ok(SyncPassResult {
        pulled_operations: pulled,
        pushed_operations: pushed,
        state_changed: changed,
        checkpoint_committed,
        epoch,
        latest_sequence,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::RngCore;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn relay_database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE operations (
                   id TEXT PRIMARY KEY,
                   device_id TEXT NOT NULL,
                   sequence INTEGER NOT NULL,
                   type TEXT NOT NULL,
                   timestamp TEXT NOT NULL,
                   payload_json TEXT NOT NULL
                 );
                 CREATE TABLE history_entries (
                   id TEXT PRIMARY KEY,
                   operation_id TEXT NOT NULL UNIQUE,
                   device_id TEXT NOT NULL,
                   sequence INTEGER NOT NULL,
                   undo_operation_json TEXT NOT NULL,
                   redo_operation_json TEXT NOT NULL,
                   undone INTEGER NOT NULL DEFAULT 0,
                   created_at_ms INTEGER NOT NULL,
                   updated_at_ms INTEGER NOT NULL
                 );",
            )
            .unwrap();
        ensure_relay_tables(&connection).unwrap();
        connection
    }

    fn insert_op(connection: &Connection, id: &str, payload: &str) {
        connection
            .execute(
                "INSERT INTO operations (id, device_id, sequence, type, timestamp, payload_json)
                 VALUES (?1, 'device-A', 1, 'test', '2026-08-01T00:00:00Z', ?2)",
                params![id, payload],
            )
            .unwrap();
    }

    #[test]
    fn edits_during_outbox_encoding_remain_pending_for_the_next_pass() {
        struct EditingGate<'a> {
            connection: &'a Connection,
            yielded: bool,
        }
        impl NetworkDatabaseGate for EditingGate<'_> {
            fn without_database_lock<T>(&mut self, task: impl FnOnce() -> Result<T>) -> Result<T> {
                assert!(!self.yielded);
                self.yielded = true;
                // Simulate a local write after sync releases database access.
                insert_op(self.connection, "edit-during-encoding", "{}");
                task()
            }
        }
        let connection = relay_database();
        let key = SyncKey::generate();
        insert_op(&connection, "captured-edit", "{}");
        let mut gate = EditingGate {
            connection: &connection,
            yielded: false,
        };
        assert!(!stage_outbox_with_gate(
            &connection,
            &key,
            "epoch-1",
            Features::default(),
            &mut gate
        )
        .unwrap());
        assert!(gate.yielded);
        let staged: String = connection
            .query_row("SELECT op_ids_json FROM sync_relay_outbox", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&staged).unwrap(),
            vec!["captured-edit"]
        );
        assert!(!stage_outbox(&connection, &key, "epoch-1").unwrap());
        let mut stmt = connection
            .prepare("SELECT ciphertext FROM sync_relay_outbox")
            .unwrap();
        let mut ids = stmt
            .query_map([], |row| row.get::<_, Vec<u8>>(0))
            .unwrap()
            .flat_map(|row| {
                decode_ciphertext(&key, "epoch-1", &row.unwrap())
                    .unwrap()
                    .ops
            })
            .map(|op| op.id)
            .collect::<Vec<_>>();
        ids.sort();
        assert_eq!(ids, vec!["captured-edit", "edit-during-encoding"]);
    }

    #[test]
    fn relay_rejects_retired_envelope_protocols() {
        let connection = relay_database();
        let key = SyncKey::generate();
        let ciphertext = seal(
            &key,
            &RelayEnvelope {
                externals: Vec::new(),
                v: 3,
                epoch: "epoch-1".into(),
                ops: Vec::new(),
            },
        )
        .unwrap();

        let error = apply_ciphertext(&connection, &key, "epoch-1", &ciphertext).unwrap_err();
        assert!(error.to_string().contains("Update required"));
    }

    #[test]
    fn background_download_can_make_progress_on_one_large_image_checkpoint() {
        let mut budget = DownloadBudget::for_options(&SyncOptions::background());
        assert!(budget.reserve(BACKGROUND_MAX_DOWNLOAD_CHUNKS * 3));
        assert!(!budget.reserve(1));
    }

    #[test]
    fn a_background_pass_admits_one_item_that_could_never_fit_even_after_small_ones() {
        let mut budget = DownloadBudget::for_options(&SyncOptions::background());
        assert!(budget.reserve(10));
        // Small enough for a later pass: wait for it.
        assert!(!budget.reserve(BACKGROUND_MAX_DOWNLOAD_CHUNKS - 1));
        // Too large for any pass: admit it once.
        assert!(budget.reserve(BACKGROUND_MAX_DOWNLOAD_CHUNKS + 1));
        assert!(!budget.reserve(BACKGROUND_MAX_DOWNLOAD_CHUNKS + 1));
        assert!(!budget.reserve(1));
    }

    #[test]
    fn deferred_assets_never_count_as_a_bad_blob_but_missing_ones_do() {
        let key = SyncKey::generate();
        let literal = "x".repeat(relay_assets::MIN_ASSET_LITERAL + 1);
        let op = Op {
            id: "op".into(),
            device_id: "device-A".into(),
            sequence: 1,
            op_type: "test".into(),
            timestamp: "2026-08-01T00:00:00Z".into(),
            payload_json: serde_json::json!({ "image": literal }).to_string(),
        };
        let out = relay_assets::externalize(&key, std::slice::from_ref(&op));
        let token = out.tokens()[0].clone();
        let decoded = || Decoded {
            ops: out.ops.clone(),
            externals: out.externals.clone(),
        };

        let deferred = AssetShortfall {
            deferred: HashSet::from([token.clone()]),
            ..AssetShortfall::default()
        };
        let (error, is_deferred) =
            rehydrate_decoded(decoded(), &HashMap::new(), &deferred).unwrap_err();
        assert!(is_deferred);
        assert_eq!(
            error.to_string(),
            Error::Codec(LARGE_PENDING_SYNC.into()).to_string()
        );

        let failed = AssetShortfall {
            failed: HashSet::from([token.clone()]),
            error: Some(Error::Codec("gone".into())),
            ..AssetShortfall::default()
        };
        let (error, is_deferred) =
            rehydrate_decoded(decoded(), &HashMap::new(), &failed).unwrap_err();
        assert!(!is_deferred);
        assert!(error.to_string().contains("gone"));

        let restored = rehydrate_decoded(
            decoded(),
            &HashMap::from([(token, out.literals.values().next().unwrap().clone())]),
            &AssetShortfall::default(),
        )
        .unwrap();
        assert_eq!(restored, vec![op]);
    }

    #[test]
    fn the_download_cache_keeps_recent_chunks_and_prunes_old_ones() {
        let root = std::env::temp_dir().join(format!(
            "balance-cache-{}-{}",
            std::process::id(),
            random_token()
        ));
        let cache = DownloadCache { root: root.clone() };
        let fresh = cache.directory("https://relay", "blobs", "fresh");
        let stale = cache.directory("https://relay", "blobs", "stale");
        assert_ne!(
            fresh,
            cache.directory("https://other-relay", "blobs", "fresh")
        );
        DownloadCache::write(&fresh, 0, b"chunk");
        DownloadCache::write(&stale, 0, b"chunk");
        let old = SystemTime::now() - DOWNLOAD_CACHE_MAX_AGE - Duration::from_secs(60);
        std::fs::File::options()
            .write(true)
            .open(&stale)
            .and_then(|file| file.set_modified(old))
            .or_else(|_| std::fs::File::open(&stale).and_then(|file| file.set_modified(old)))
            .unwrap();
        cache.prune();
        assert_eq!(
            DownloadCache::read(&fresh, 0).as_deref(),
            Some(&b"chunk"[..])
        );
        assert!(!stale.exists());
        assert!(!fresh.join("0.partial").exists());
        DownloadCache::discard(&fresh);
        assert!(DownloadCache::read(&fresh, 0).is_none());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn foreground_joiner_has_an_unlimited_download_budget() {
        let foreground_joiner = SyncOptions::foreground(false);
        let mut budget = DownloadBudget::for_options(&foreground_joiner);

        assert!(!foreground_joiner.allow_checkpoint);
        assert!(budget.reserve(BACKGROUND_MAX_DOWNLOAD_CHUNKS + 1));
    }

    #[test]
    fn background_poll_does_not_budget_an_already_applied_checkpoint() {
        let connection = relay_database();
        connection
            .execute(
                "UPDATE sync_relay_state SET epoch = 'epoch-1', cursor = 4 WHERE singleton = 1",
                [],
            )
            .unwrap();
        let manifest = Manifest {
            epoch: "epoch-1".into(),
            latest_sequence: 4,
            checkpoint: Some(BlobDescriptor {
                id: "already-applied-large-checkpoint".into(),
                chunks: BACKGROUND_MAX_DOWNLOAD_CHUNKS + 1,
                ..Default::default()
            }),
            batches: Vec::new(),
            compact_recommended: false,
            ..Default::default()
        };
        let mut budget = DownloadBudget::for_options(&SyncOptions::background());

        assert_eq!(
            apply_manifest_with_budget(
                &connection,
                &Client::new(),
                "http://127.0.0.1:1",
                &SyncKey::generate(),
                &manifest,
                "epoch-1",
                &mut budget,
            )
            .unwrap(),
            (0, false)
        );
        assert_eq!(
            budget.remaining_chunks,
            Some(BACKGROUND_MAX_DOWNLOAD_CHUNKS)
        );
    }

    #[test]
    fn foreground_relay_requests_time_out_without_waiting_for_a_stalled_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0_u8; 2048];
            let _ = stream.read(&mut request).unwrap();
            std::thread::sleep(Duration::from_millis(250));
        });
        let timeout = Duration::from_millis(40);
        let client = relay_http_client_with_timeouts(timeout, timeout).unwrap();
        let started = std::time::Instant::now();

        let error = client
            .get(format!("http://{address}/stalled"))
            .send()
            .unwrap_err();
        let elapsed = started.elapsed();
        server.join().unwrap();

        assert!(error.is_timeout(), "expected a timeout, got {error}");
        assert!(
            elapsed < Duration::from_millis(200),
            "stalled request exceeded its timeout budget: {elapsed:?}"
        );
        assert!(FOREGROUND_REQUEST_TIMEOUT < BACKGROUND_REQUEST_TIMEOUT);
    }

    #[test]
    fn obsolete_relay_rows_are_pruned_after_operation_compaction() {
        let connection = relay_database();
        insert_op(&connection, "live-op", "{}");
        for id in ["live-op", "compacted-op"] {
            connection
                .execute(
                    "INSERT INTO sync_relay_known_ops (op_id) VALUES (?1)",
                    params![id],
                )
                .unwrap();
        }
        connection
            .execute(
                "INSERT INTO sync_relay_outbox (batch_id, epoch, ciphertext, op_ids_json)
                 VALUES ('live-batch', 'epoch-1', x'01', '[\"live-op\"]'),
                        ('stale-batch', 'epoch-1', x'02', '[\"compacted-op\"]')",
                [],
            )
            .unwrap();

        assert_eq!(prune_obsolete_relay_rows(&connection).unwrap(), (1, 1));
        assert_eq!(
            connection
                .query_row("SELECT op_id FROM sync_relay_known_ops", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap(),
            "live-op"
        );
        assert_eq!(
            connection
                .query_row("SELECT batch_id FROM sync_relay_outbox", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap(),
            "live-batch"
        );
    }

    #[test]
    fn a_failed_batch_is_not_acknowledged_past_the_cursor() {
        let connection = relay_database();
        connection
            .execute(
                "UPDATE sync_relay_state SET epoch = 'epoch-1', cursor = 0 WHERE singleton = 1",
                [],
            )
            .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0_u8; 2048];
            let length = stream.read(&mut request).unwrap();
            assert!(
                String::from_utf8_lossy(&request[..length])
                    .starts_with("GET /v3/blobs/missing-batch/0 "),
                "client requested the expected missing batch"
            );
            let body = br#"{"error":"temporarily unavailable"}"#;
            write!(
                stream,
                "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .unwrap();
            stream.write_all(body).unwrap();
        });

        let manifest = Manifest {
            epoch: "epoch-1".into(),
            latest_sequence: 1,
            checkpoint: None,
            batches: vec![BatchDescriptor {
                id: "missing-batch".into(),
                sequence: 1,
                chunks: 1,
            }],
            compact_recommended: false,
            ..Default::default()
        };
        let client = Client::builder().build().unwrap();
        let key = SyncKey::generate();

        let error = apply_manifest(
            &connection,
            &client,
            &format!("http://{address}"),
            &key,
            &manifest,
            "epoch-1",
        )
        .unwrap_err();
        server.join().unwrap();

        assert!(error.to_string().contains("503 Service Unavailable"));
        assert_eq!(
            relay_state(&connection).unwrap(),
            ("epoch-1".into(), 0),
            "a failed batch must remain behind the cursor so the next sync retries it"
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM sync_relay_quarantine", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            1
        );

        let ciphertext = seal(
            &key,
            &RelayEnvelope {
                externals: Vec::new(),
                v: PROTOCOL_VERSION,
                epoch: "epoch-1".into(),
                ops: Vec::new(),
            },
        )
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let retry_address = listener.local_addr().unwrap();
        let retry_server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0_u8; 2048];
            let length = stream.read(&mut request).unwrap();
            assert!(
                String::from_utf8_lossy(&request[..length])
                    .starts_with("GET /v3/blobs/missing-batch/0 "),
                "the next pass retries the same batch"
            );
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                ciphertext.len()
            )
            .unwrap();
            stream.write_all(&ciphertext).unwrap();
        });

        assert_eq!(
            apply_manifest(
                &connection,
                &client,
                &format!("http://{retry_address}"),
                &key,
                &manifest,
                "epoch-1",
            )
            .unwrap(),
            (0, false)
        );
        retry_server.join().unwrap();
        assert_eq!(
            relay_state(&connection).unwrap(),
            ("epoch-1".into(), 1),
            "the cursor advances after the retried batch succeeds"
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM sync_relay_quarantine", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            0,
            "a successful retry clears its quarantine record"
        );
    }

    #[test]
    fn protocol_upgrade_reencodes_cached_outbox_without_changing_operations() {
        let conn = relay_database();
        conn.execute_batch("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        let key = SyncKey::generate();
        insert_op(&conn, "cached-edit", "{}");
        let operations = all_ops(&conn).unwrap();
        let legacy = seal(
            &key,
            &RelayEnvelope {
                externals: Vec::new(),
                v: 6,
                epoch: "epoch-1".into(),
                ops: operations.clone(),
            },
        )
        .unwrap();
        conn.execute("INSERT INTO sync_relay_outbox (batch_id, epoch, ciphertext, op_ids_json) VALUES ('old', 'epoch-1', ?1, '[\"cached-edit\"]')", params![legacy]).unwrap();
        crate::set_metadata(&conn, "sync_outbox_protocol", "6").unwrap();
        ensure_current_outbox_protocol(&conn).unwrap();
        assert_eq!(all_ops(&conn).unwrap(), operations);
        stage_outbox(&conn, &key, "epoch-1").unwrap();
        let ciphertext: Vec<u8> = conn
            .query_row("SELECT ciphertext FROM sync_relay_outbox", [], |r| r.get(0))
            .unwrap();
        let envelope: RelayEnvelope = open(&key, &ciphertext).unwrap();
        assert_eq!(envelope.v, PROTOCOL_VERSION);
        assert_eq!(envelope.ops, operations);
        ensure_current_outbox_protocol(&conn).unwrap();
        let unchanged: Vec<u8> = conn
            .query_row("SELECT ciphertext FROM sync_relay_outbox", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            ciphertext, unchanged,
            "ordinary retries retain the durable envelope"
        );
    }

    #[test]
    fn protocol_upgrade_reads_existing_envelopes_but_rejects_future_rules() {
        let key = SyncKey::generate();
        for version in [
            4,
            5,
            6,
            7,
            PROTOCOL_VERSION,
            ASSET_ENVELOPE_VERSION,
            ASSET_ENVELOPE_VERSION + 1,
        ] {
            let bytes = seal(
                &key,
                &RelayEnvelope {
                    externals: Vec::new(),
                    v: version,
                    epoch: "upgrade".into(),
                    ops: vec![],
                },
            )
            .unwrap();
            let result = decode_ciphertext(&key, "upgrade", &bytes);
            assert_eq!(
                result.is_ok(),
                version <= ASSET_ENVELOPE_VERSION,
                "version {version}"
            );
        }
    }

    #[test]
    fn durable_outbox_does_not_restage_operations_while_an_ack_is_pending() {
        let connection = relay_database();
        insert_op(&connection, "op-1", "{}");
        let key = SyncKey::generate();

        assert!(!stage_outbox(&connection, &key, "epoch-1").unwrap());
        assert!(!stage_outbox(&connection, &key, "epoch-1").unwrap());
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM sync_relay_outbox", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            1,
        );
    }

    #[test]
    fn a_single_large_operation_requests_chunked_checkpoint_promotion() {
        let connection = relay_database();
        let mut random = vec![0u8; 800 * 1024];
        rand::rngs::OsRng.fill_bytes(&mut random);
        insert_op(&connection, "large-op", &super::super::hex(&random));

        assert!(stage_outbox(&connection, &SyncKey::generate(), "epoch-1").unwrap());
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM sync_relay_outbox", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            0,
        );
    }

    #[test]
    fn delayed_parallel_download_failures_never_skip_a_cursor_sequence() {
        const BATCHES: usize = PARALLEL_BATCH_DOWNLOADS * 2 + 1;
        for seed in [1_u64, 17, 991] {
            for failed_sequence in 1..=BATCHES {
                let connection = relay_database();
                set_relay_state(&connection, "epoch-1", 0).unwrap();
                let key = SyncKey::generate();
                let ciphertext = seal(
                    &key,
                    &RelayEnvelope {
                        externals: Vec::new(),
                        v: PROTOCOL_VERSION,
                        epoch: "epoch-1".into(),
                        ops: Vec::new(),
                    },
                )
                .unwrap();
                let wrong_epoch = seal(
                    &key,
                    &RelayEnvelope {
                        externals: Vec::new(),
                        v: PROTOCOL_VERSION,
                        epoch: "stale-epoch".into(),
                        ops: Vec::new(),
                    },
                )
                .unwrap();
                let manifest = Manifest {
                    epoch: "epoch-1".into(),
                    latest_sequence: BATCHES as i64,
                    checkpoint: None,
                    batches: (1..=BATCHES)
                        .map(|sequence| BatchDescriptor {
                            id: format!("batch-{sequence}"),
                            sequence: sequence as i64,
                            chunks: 1,
                        })
                        .collect(),
                    compact_recommended: false,
                    ..Default::default()
                };
                for retry in [false, true] {
                    let cursor = relay_state(&connection).unwrap().1 as usize;
                    let requests = if retry {
                        BATCHES - cursor
                    } else {
                        failed_sequence
                            .div_ceil(PARALLEL_BATCH_DOWNLOADS)
                            .saturating_mul(PARALLEL_BATCH_DOWNLOADS)
                            .min(BATCHES)
                    };
                    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                    let address = listener.local_addr().unwrap();
                    let ciphertext = ciphertext.clone();
                    let wrong_epoch = wrong_epoch.clone();
                    let server = std::thread::spawn(move || {
                        std::thread::scope(|scope| {
                            for _ in 0..requests {
                                let (mut stream, _) = listener.accept().unwrap();
                                let ciphertext = &ciphertext;
                                let wrong_epoch = &wrong_epoch;
                                scope.spawn(move || {
                                    let mut request = [0_u8; 2048];
                                    let length = stream.read(&mut request).unwrap();
                                    let request = String::from_utf8_lossy(&request[..length]);
                                    let sequence: usize = request.split("/batch-").nth(1)
                                        .unwrap().split('/').next().unwrap().parse().unwrap();
                                    // A deterministic seeded delay makes HTTP completion order
                                    // differ from manifest order, including across group edges.
                                    let delay = (sequence as u64).wrapping_mul(6364136223846793005)
                                        .wrapping_add(seed) % 5;
                                    std::thread::sleep(Duration::from_millis(delay));
                                    let failed = !retry && sequence == failed_sequence;
                                    let status = if failed && seed == 1 { "503 Service Unavailable" } else { "200 OK" };
                                    let bytes = if failed {
                                        match seed {
                                            991 => wrong_epoch.as_slice(),
                                            _ => b"unavailable or corrupted ciphertext".as_slice(),
                                        }
                                    } else { ciphertext.as_slice() };
                                    write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
                                    stream.write_all(bytes).unwrap();
                                });
                            }
                        });
                    });
                    let result = apply_manifest(
                        &connection,
                        &Client::new(),
                        &format!("http://{address}"),
                        &key,
                        &manifest,
                        "epoch-1",
                    );
                    server.join().unwrap();
                    if retry {
                        result.unwrap();
                        assert_eq!(relay_state(&connection).unwrap().1, BATCHES as i64);
                        assert!(checkpoint_safe(&connection).unwrap());
                    } else {
                        assert!(
                            result.is_err(),
                            "seed {seed}, failed sequence {failed_sequence}"
                        );
                        assert_eq!(
                            relay_state(&connection).unwrap().1,
                            failed_sequence as i64 - 1,
                            "seed {seed}: later successful parallel downloads must not hide a hole"
                        );
                        assert!(!checkpoint_safe(&connection).unwrap());
                    }
                }
            }
        }
    }

    #[test]
    fn partial_pull_can_change_task_before_error_then_retry_reports_no_change() {
        use serde_json::json;
        let mut connection = Connection::open_in_memory().unwrap();
        crate::initialize_database(&connection).unwrap();
        let fixture = json!({
            "schemaVersion": 1, "deviceId": "desktop", "localSequence": 0,
            "historyRevision": 0, "activePlanDate": "2026-09-05",
            "templates": [],
            "listTemplates": [], "lists": [], "metrics": [], "metricEntries": [],
            "notes": [], "operations": [],
            "plans": [{
                "id": "plan", "date": "2026-09-05", "title": "Synthetic day",
                "dailyReminder": "", "generatedFromTemplateId": null,
                "createdAt": "2026-09-05T00:00:00Z",
                "items": [{"id": "task", "text": "Synthetic task", "html": "Synthetic task",
                    "done": false, "startMinutes": null, "endMinutes": null, "children": []}]
            }]
        });
        crate::replace_app_state(&mut connection, &fixture).unwrap();
        super::super::enable_primary(&connection).unwrap();
        ensure_relay_tables(&connection).unwrap();
        set_relay_state(&connection, "epoch-1", 0).unwrap();
        mark_known(&connection, &all_ops(&connection).unwrap()).unwrap();
        let completion = Op {
            id: "phone-completion".into(),
            device_id: "phone".into(),
            sequence: 1,
            op_type: "patch_plan_item".into(),
            timestamp: "2026-09-05T12:00:00Z".into(),
            payload_json: json!({"planId": "plan", "itemId": "task", "patch": {"done": true}})
                .to_string(),
        };
        let key = SyncKey::generate();
        let completion_blob = seal(
            &key,
            &RelayEnvelope {
                externals: Vec::new(),
                v: PROTOCOL_VERSION,
                epoch: "epoch-1".into(),
                ops: vec![completion],
            },
        )
        .unwrap();
        let empty_blob = seal(
            &key,
            &RelayEnvelope {
                externals: Vec::new(),
                v: PROTOCOL_VERSION,
                epoch: "epoch-1".into(),
                ops: vec![],
            },
        )
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut fail_once = true;
            for _ in 0..6 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0_u8; 2048];
                let length = stream.read(&mut request).unwrap();
                let request = String::from_utf8_lossy(&request[..length]);
                let path = request.split_whitespace().nth(1).unwrap();
                let (status, bytes) = if path.starts_with("/v3/manifest?") {
                    let cursor: i64 = path.split("after=").nth(1).unwrap().parse().unwrap();
                    let batches: Vec<_> = (1..=2).filter(|sequence| *sequence > cursor)
                        .map(|sequence| json!({"id": format!("batch-{sequence}"), "sequence": sequence, "chunks": 1})).collect();
                    (
                        "200 OK",
                        serde_json::to_vec(&json!({"epoch": "epoch-1", "latestSequence": 2,
                        "checkpoint": null, "batches": batches, "compactRecommended": false}))
                        .unwrap(),
                    )
                } else if path == "/v3/blobs/batch-1/0" {
                    ("200 OK", completion_blob.clone())
                } else if path == "/v3/blobs/batch-2/0" && fail_once {
                    fail_once = false;
                    ("503 Service Unavailable", b"retry later".to_vec())
                } else {
                    assert_eq!(path, "/v3/blobs/batch-2/0");
                    ("200 OK", empty_blob.clone())
                };
                write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
                stream.write_all(&bytes).unwrap();
            }
        });
        let before = crate::read_app_state_from_database(&connection)
            .unwrap()
            .unwrap();
        assert_eq!(before["plans"][0]["items"][0]["done"], false);
        let first = sync_once(
            &connection,
            &format!("http://{address}"),
            &key,
            SyncOptions::foreground(false),
        );
        let error = first.unwrap_err();
        assert!(error.to_string().contains("503"), "{error}");
        let after_error = crate::read_app_state_from_database(&connection)
            .unwrap()
            .unwrap();
        assert_eq!(
            after_error["plans"][0]["items"][0]["done"], true,
            "successful earlier batch already changed the task despite the failed pass"
        );
        assert_eq!(relay_state(&connection).unwrap().1, 1);
        let retry = sync_once(
            &connection,
            &format!("http://{address}"),
            &key,
            SyncOptions::foreground(false),
        )
        .unwrap();
        server.join().unwrap();
        assert!(
            !retry.state_changed,
            "retry cannot report changes committed by the failed pass"
        );
        assert_eq!(retry.pulled_operations, 0);
        assert_eq!(relay_state(&connection).unwrap().1, 2);
        assert_eq!(
            crate::read_app_state_from_database(&connection)
                .unwrap()
                .unwrap()["plans"][0]["items"][0]["done"],
            true
        );
        // Callers must refresh after an error: refreshing only when a later
        // successful pass says state_changed leaves the old unchecked UI stale.
    }
}
